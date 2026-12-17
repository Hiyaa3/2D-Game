import "dotenv/config";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { buildApp } from "../src/app.js";
import { RAIDS, npcTrapLevel } from "../src/config/raids.js";
import { defenderName } from "../src/services/raids.js";
import { trapDamage } from "../src/config/traps.js";
import { SHARED_DIR, SIM_CLI_DLL, npcSnapshot, type ReplayResult } from "../src/services/simCli.js";

const fixturesDir = path.join(SHARED_DIR, "fixtures");

interface Fixture {
  name: string;
  snapshot: object;
  seed: number;
  maxHealth: number;
  inputs: { tick: number; action: number }[];
  expect: { tier: string; endTick: number; remainingHealth: number; checksums: number[] };
}

const loadFixtures = (): Fixture[] =>
  readdirSync(fixturesDir)
    .filter((f) => f.endsWith(".json"))
    .sort()
    .map((f) => JSON.parse(readFileSync(path.join(fixturesDir, f), "utf8")));

/** A fixture that clears the room (any tier above failed). */
const winningFixture = () => {
  const fixture = loadFixtures().find((f) => f.expect.tier !== "failed");
  if (!fixture) throw new Error(`No winning fixture in ${fixturesDir}`);
  return fixture;
};

describe("sim-cli", () => {
  it("passes every conformance fixture", () => {
    // execFileSync throws on a non-zero exit code.
    const out = execFileSync("dotnet", [SIM_CLI_DLL, "fixtures", fixturesDir], {
      encoding: "utf8",
    });
    expect(out.trim().length).toBeGreaterThan(0);
  });
});

describe("NPC raids", () => {
  let app: FastifyInstance;
  const deviceIds: string[] = [];

  beforeAll(async () => {
    app = await buildApp({ logger: false });
  });

  afterAll(async () => {
    if (!app) return;
    await app.prisma.player.deleteMany({ where: { deviceId: { in: deviceIds } } });
    await app.close();
  });

  async function newPlayer() {
    const deviceId = `test-${randomUUID()}`;
    deviceIds.push(deviceId);
    const res = await app.inject({ method: "POST", url: "/auth/guest", payload: { deviceId } });
    const { token, player } = res.json();
    const call = (method: "GET" | "POST", url: string, payload?: object) =>
      app.inject({ method, url, payload, headers: { authorization: `Bearer ${token}` } });
    return { id: player.id as string, call };
  }

  const setResource = (playerId: string, key: string, amount: bigint) =>
    app.prisma.playerResource.update({
      where: { playerId_key: { playerId, key } },
      data: { amount },
    });

  /** Starts a raid and rewrites it to replay `fixture`, started `secondsAgo` seconds ago. */
  async function startFixtureRaid(
    call: Awaited<ReturnType<typeof newPlayer>>["call"],
    fixture: Fixture,
    secondsAgo: number,
  ) {
    const start = (await call("POST", "/raids/start")).json();
    await app.prisma.raid.update({
      where: { id: start.raid.id },
      data: {
        snapshot: fixture.snapshot,
        seed: BigInt(fixture.seed),
        raiderMaxHealth: fixture.maxHealth,
        startedAt: new Date(Date.now() - secondsAgo * 1000),
      },
    });
    return start;
  }

  /** Seconds a real client takes to play `fixture`: the preview, the run, and a little latency. */
  const playedSeconds = (fixture: Fixture) =>
    RAIDS.previewSeconds + fixture.expect.endTick / RAIDS.ticksPerSecond + 2;

  const finishBody = (fixture: Fixture) => ({
    inputs: fixture.inputs,
    checksums: fixture.expect.checksums,
  });

  it("requires a token", async () => {
    for (const url of ["/raids/start", "/raids/x/finish"]) {
      expect((await app.inject({ method: "POST", url })).statusCode).toBe(401);
    }
  });

  it("shows torches and raid info in /state", async () => {
    const { call } = await newPlayer();
    const state = (await call("GET", "/state")).json();
    expect(state.resources).toMatchObject({ torches: "5", glimmerite: "0" });
    expect(state.incomePerSecond).toMatchObject({ torches: "0", glimmerite: "0" });
    expect(state.raids).toEqual({
      maxTorches: RAIDS.maxTorches,
      torchRegenSeconds: RAIDS.torchRegenSeconds,
      nextTorchAt: null,
      activeRaidId: null,
      tutorial: { step: 1, total: 3 },
    });
  });

  it("starts a raid: pays a torch and returns the first tutorial's snapshot, seed and stakes", async () => {
    const { call } = await newPlayer();
    const before = (await call("GET", "/state")).json();
    const res = await call("POST", "/raids/start");
    expect(res.statusCode).toBe(200);
    const { raid, state } = res.json();

    expect(raid.kind).toBe("npc");
    expect(raid.tutorial).toEqual({ step: 1, total: 3 });
    expect(raid.defender).toEqual({
      name: defenderName(raid.seed),
      defenseLevel: RAIDS.npc.tutorialTrapLevel,
    });
    const row = await app.prisma.raid.findUniqueOrThrow({ where: { id: raid.id } });
    expect(row).toMatchObject({
      defenderName: raid.defender.name,
      defenseLevel: raid.defender.defenseLevel,
    });
    expect(Number.isInteger(raid.seed) && raid.seed > 0 && raid.seed < 2 ** 32).toBe(true);
    expect(raid.maxHealth).toBe(Math.floor(before.hero.health));
    expect(raid.stakes).toEqual({ gold: String(60 * RAIDS.npc.goldMinutes), glimmerite: "1" });
    const msLeft = new Date(raid.expiresAt).getTime() - Date.now();
    expect(msLeft).toBeGreaterThan((RAIDS.raidSeconds - 10) * 1000);
    expect(msLeft).toBeLessThanOrEqual(RAIDS.raidSeconds * 1000);

    const { snapshot } = raid;
    expect(snapshot.simVersion).toBe(RAIDS.simVersion);
    expect(snapshot).toEqual(npcSnapshot("tutorial-1", RAIDS.npc.tutorialTrapLevel));
    expect(snapshot.rooms.length).toBeGreaterThan(0);
    for (const trap of snapshot.traps) {
      expect(trap.damage).toBe(trapDamage(trap.type, 1));
    }

    expect(state.resources.torches).toBe("4");
    expect(state.raids.activeRaidId).toBe(raid.id);
    const nextTorch = new Date(state.raids.nextTorchAt).getTime() - Date.now();
    expect(nextTorch).toBeGreaterThan((RAIDS.torchRegenSeconds - 10) * 1000);
  });

  it("allows one active raid at a time", async () => {
    const { call } = await newPlayer();
    await call("POST", "/raids/start");
    const res = await call("POST", "/raids/start");
    expect(res.statusCode).toBe(409);
    expect(res.json().error.code).toBe("RAID_ACTIVE");
    expect((await call("GET", "/state")).json().resources.torches).toBe("4");
  });

  it("refuses to start without torches", async () => {
    const { id, call } = await newPlayer();
    await setResource(id, "torches", 0n);
    await app.prisma.player.update({ where: { id }, data: { torchesAt: new Date() } });
    const res = await call("POST", "/raids/start");
    expect(res.statusCode).toBe(409);
    expect(res.json().error.code).toBe("NO_TORCHES");
  });

  it("regenerates torches over time", async () => {
    const { id, call } = await newPlayer();
    await setResource(id, "torches", 1n);
    const torchesAt = new Date(Date.now() - (RAIDS.torchRegenSeconds * 2 + 60) * 1000);
    await app.prisma.player.update({ where: { id }, data: { torchesAt } });
    const state = (await call("GET", "/state")).json();
    expect(state.resources.torches).toBe("3");
    expect(new Date(state.raids.nextTorchAt).getTime()).toBe(
      torchesAt.getTime() + RAIDS.torchRegenSeconds * 3 * 1000,
    );
  });

  it("expires an overdue raid as a failure when the next one starts", async () => {
    const { call } = await newPlayer();
    const first = (await call("POST", "/raids/start")).json().raid;
    await app.prisma.raid.update({
      where: { id: first.id },
      data: { expiresAt: new Date(Date.now() - 1000) },
    });
    const res = await call("POST", "/raids/start");
    expect(res.statusCode).toBe(200);
    expect(res.json().state.resources.torches).toBe("3");

    const old = await app.prisma.raid.findUniqueOrThrow({ where: { id: first.id } });
    expect(old.status).toBe("expired");
    expect(old.result).toMatchObject({ outcome: "failed", tier: "failed" });
  });

  it("validates finish bodies", async () => {
    const { call } = await newPlayer();
    const { raid } = (await call("POST", "/raids/start")).json();
    const url = `/raids/${raid.id}/finish`;
    const bad = [
      {},
      { inputs: [] },
      { inputs: [{ tick: 5400, action: 1 }], checksums: [] },
      { inputs: [{ tick: -1, action: 1 }], checksums: [] },
      { inputs: [{ tick: 3, action: 0 }], checksums: [] },
      { inputs: [{ tick: 3, action: 3 }], checksums: [] },
      { inputs: [{ tick: 3.5, action: 1 }], checksums: [] },
      { inputs: [], checksums: [2 ** 32] },
      { inputs: [], checksums: Array(91).fill(0) },
      {
        inputs: Array.from({ length: RAIDS.maxInputs + 1 }, (_, i) => ({ tick: i, action: 1 })),
        checksums: [],
      },
      {
        inputs: [
          { tick: 10, action: 1 },
          { tick: 10, action: 1 },
        ],
        checksums: [],
      },
      {
        inputs: [
          { tick: 10, action: 1 },
          { tick: 9, action: 1 },
        ],
        checksums: [],
      },
    ];
    for (const payload of bad) {
      const res = await call("POST", url, payload);
      expect(res.statusCode, JSON.stringify(payload)).toBe(400);
      expect(res.json().error.code).toBe("INVALID_REQUEST");
    }
  });

  it("hides other players' raids", async () => {
    const owner = await newPlayer();
    const other = await newPlayer();
    const { raid } = (await owner.call("POST", "/raids/start")).json();
    for (const url of [`/raids/${raid.id}/finish`, `/raids/${randomUUID()}/finish`]) {
      const res = await other.call("POST", url, { inputs: [], checksums: [] });
      expect(res.statusCode).toBe(404);
      expect(res.json().error.code).toBe("RAID_NOT_FOUND");
    }
  });

  it("settles a finish faster than real time as failed, so the raid can't be retried", async () => {
    const fixture = winningFixture();
    const { call } = await newPlayer();
    const { raid } = await startFixtureRaid(call, fixture, 0);
    const res = await call("POST", `/raids/${raid.id}/finish`, finishBody(fixture));
    expect(res.statusCode).toBe(200);
    expect(res.json().result).toMatchObject({
      outcome: "failed",
      reason: "rejected",
      tier: "failed",
      endTick: fixture.expect.endTick,
      rewards: { gold: "0", glimmerite: "0" },
    });
    expect(res.json().state.raids.activeRaidId).toBeNull();
    const row = await app.prisma.raid.findUniqueOrThrow({ where: { id: raid.id } });
    expect(row).toMatchObject({ status: "lost", rewardTier: "failed" });

    // Waiting and sending again returns the stored failure.
    await app.prisma.raid.update({
      where: { id: raid.id },
      data: { startedAt: new Date(Date.now() - playedSeconds(fixture) * 1000) },
    });
    const again = await call("POST", `/raids/${raid.id}/finish`, finishBody(fixture));
    expect(again.json().result.reason).toBe("rejected");
  });

  it("settles a finish that arrives long after the run would have ended as late", async () => {
    const fixture = winningFixture();
    const { call } = await newPlayer();
    const late = RAIDS.previewSeconds + fixture.expect.endTick / RAIDS.ticksPerSecond;
    const { raid } = await startFixtureRaid(call, fixture, late + RAIDS.lateSlackSeconds + 1);
    const res = await call("POST", `/raids/${raid.id}/finish`, finishBody(fixture));
    expect(res.statusCode).toBe(200);
    expect(res.json().result).toMatchObject({
      outcome: "failed",
      reason: "late",
      tier: "failed",
      rewards: { gold: "0", glimmerite: "0" },
    });
    expect(res.json().state.resources.glimmerite).toBe("0");
    const row = await app.prisma.raid.findUniqueOrThrow({ where: { id: raid.id } });
    expect(row).toMatchObject({ status: "lost", rewardTier: "failed" });
  });

  it("accepts a finish just inside the late slack", async () => {
    const fixture = winningFixture();
    const { call } = await newPlayer();
    const played = RAIDS.previewSeconds + fixture.expect.endTick / RAIDS.ticksPerSecond;
    const { raid } = await startFixtureRaid(call, fixture, played + RAIDS.lateSlackSeconds - 2);
    const res = await call("POST", `/raids/${raid.id}/finish`, finishBody(fixture));
    expect(res.json().result).toMatchObject({ outcome: "cleared", tier: fixture.expect.tier });
  });

  it("accepts up to maxInputs inputs", async () => {
    const { call } = await newPlayer();
    const { raid } = (await call("POST", "/raids/start")).json();
    await app.prisma.raid.update({
      where: { id: raid.id },
      data: { startedAt: new Date(Date.now() - (RAIDS.raidSeconds - 5) * 1000) },
    });
    const inputs = Array.from({ length: RAIDS.maxInputs }, (_, i) => ({ tick: i * 5, action: 1 }));
    const res = await call("POST", `/raids/${raid.id}/finish`, { inputs, checksums: [] });
    expect(res.statusCode).toBe(200);
  });

  it("pays gold and glimmerite for a winning run, and retrying returns the same result", async () => {
    const fixture = winningFixture();
    const { call } = await newPlayer();
    const { raid, state: before } = await startFixtureRaid(call, fixture, playedSeconds(fixture));

    const res = await call("POST", `/raids/${raid.id}/finish`, finishBody(fixture));
    expect(res.statusCode).toBe(200);
    const { result, state } = res.json();
    const percent = RAIDS.tierPercent[fixture.expect.tier as keyof typeof RAIDS.tierPercent];
    const gold = (BigInt(raid.stakes.gold) * BigInt(percent)) / 100n;
    expect(result).toEqual({
      defender: raid.defender,
      outcome: "cleared",
      reason: "exit",
      tier: fixture.expect.tier,
      pct: Math.floor((fixture.expect.remainingHealth * 100) / fixture.maxHealth),
      remainingHealth: fixture.expect.remainingHealth,
      maxHealth: fixture.maxHealth,
      endTick: fixture.expect.endTick,
      rewards: { gold: gold.toString(), glimmerite: "1" },
      checksumMismatchTick: null,
    });
    expect(BigInt(state.resources.gold)).toBe(BigInt(before.resources.gold) + gold);
    expect(state.resources.glimmerite).toBe("1");
    expect(state.raids.activeRaidId).toBeNull();

    const row = await app.prisma.raid.findUniqueOrThrow({ where: { id: raid.id } });
    expect(row).toMatchObject({
      status: "won",
      rewardTier: fixture.expect.tier,
      endTick: fixture.expect.endTick,
    });

    // A retry (even with different inputs) returns the stored result and pays nothing more.
    const again = await call("POST", `/raids/${raid.id}/finish`, { inputs: [], checksums: [] });
    expect(again.statusCode).toBe(200);
    expect(again.json().result).toEqual(result);
    expect(again.json().state.resources.glimmerite).toBe("1");
  });

  it("reports where the client's checksums diverged", async () => {
    const fixture = winningFixture();
    const { call } = await newPlayer();
    const { raid } = await startFixtureRaid(call, fixture, playedSeconds(fixture));
    const checksums = [...fixture.expect.checksums];
    checksums[1] = (checksums[1]! + 1) % 2 ** 32;
    const res = await call("POST", `/raids/${raid.id}/finish`, {
      inputs: fixture.inputs,
      checksums,
    });
    expect(res.json().result.checksumMismatchTick).toBe(2 * 60 - 1);
    // Stored on the raid too, so divergent clients can be found.
    const row = await app.prisma.raid.findUniqueOrThrow({ where: { id: raid.id } });
    expect(row.checksumMismatchTick).toBe(2 * 60 - 1);
  });

  it("records a failed run as lost, paying nothing", async () => {
    const fixture = loadFixtures().find((f) => f.expect.tier === "failed");
    if (!fixture) throw new Error(`No failing fixture in ${fixturesDir}`);
    const { call } = await newPlayer();
    const { raid } = await startFixtureRaid(call, fixture, playedSeconds(fixture));
    const res = await call("POST", `/raids/${raid.id}/finish`, finishBody(fixture));
    expect(res.statusCode).toBe(200);
    const { result, state } = res.json();
    expect(result).toMatchObject({
      outcome: "failed",
      tier: "failed",
      endTick: fixture.expect.endTick,
      rewards: { gold: "0", glimmerite: "0" },
    });
    expect(state.resources.glimmerite).toBe("0");
    const row = await app.prisma.raid.findUniqueOrThrow({ where: { id: raid.id } });
    expect(row.status).toBe("lost");
  });

  it("pays nothing for a raid finished after it expired", async () => {
    const fixture = winningFixture();
    const { call } = await newPlayer();
    const { raid } = await startFixtureRaid(call, fixture, playedSeconds(fixture));
    await app.prisma.raid.update({
      where: { id: raid.id },
      data: { expiresAt: new Date(Date.now() - 1000) },
    });
    const res = await call("POST", `/raids/${raid.id}/finish`, finishBody(fixture));
    expect(res.statusCode).toBe(200);
    const { result, state } = res.json();
    expect(result).toMatchObject({
      defender: raid.defender,
      outcome: "failed",
      reason: "expired",
      tier: "failed",
      rewards: { gold: "0", glimmerite: "0" },
    });
    expect(state.resources.glimmerite).toBe("0");
    const row = await app.prisma.raid.findUniqueOrThrow({ where: { id: raid.id } });
    expect(row.status).toBe("expired");
  });
});

describe("NPC raids with a stand-in replayer", () => {
  let app: FastifyInstance;
  const deviceIds: string[] = [];
  let calls = 0;
  let behaviour: () => Promise<ReplayResult>;

  beforeAll(async () => {
    app = await buildApp({
      logger: false,
      replay: async () => {
        calls += 1;
        return behaviour();
      },
    });
  });

  afterAll(async () => {
    if (!app) return;
    await app.prisma.player.deleteMany({ where: { deviceId: { in: deviceIds } } });
    await app.close();
  });

  async function newPlayer() {
    const deviceId = `test-${randomUUID()}`;
    deviceIds.push(deviceId);
    const { token, player } = (
      await app.inject({ method: "POST", url: "/auth/guest", payload: { deviceId } })
    ).json();
    const call = (method: "GET" | "POST", url: string, payload?: object) =>
      app.inject({ method, url, payload, headers: { authorization: `Bearer ${token}` } });
    return { id: player.id as string, call };
  }

  async function newPlayerWithRaid() {
    const { id, call } = await newPlayer();
    const { raid } = (await call("POST", "/raids/start")).json();
    await backdate(raid.id);
    return { id, call, raid };
  }

  /** Moves a raid's start back by the preview plus the stand-in runs' 1 s, plus a little. */
  const backdate = (raidId: string) =>
    app.prisma.raid.update({
      where: { id: raidId },
      data: { startedAt: new Date(Date.now() - (RAIDS.previewSeconds + 2) * 1000) },
    });

  const tutorialsCleared = async (id: string) =>
    (await app.prisma.player.findUniqueOrThrow({ where: { id } })).tutorialsCleared;

  const layoutOf = async (raidId: string) =>
    (await app.prisma.raid.findUniqueOrThrow({ where: { id: raidId } })).layoutKey;

  const failedRun: ReplayResult = {
    outcome: "failed",
    reason: "health",
    remainingHealth: 0,
    maxHealth: 100,
    pct: 0,
    tier: "failed",
    endTick: 60,
    checksums: [1],
  };

  // 1 s of play; newPlayerWithRaid backdates the raid so it is never faster than real time.
  const clear = (tier: ReplayResult["tier"]): ReplayResult => ({
    outcome: "cleared",
    reason: "exit",
    remainingHealth: 100,
    maxHealth: 100,
    pct: 100,
    tier,
    endTick: 60,
    checksums: [1],
  });

  it("shares one replay between concurrent finishes of the same raid", async () => {
    calls = 0;
    behaviour = () => new Promise((r) => setTimeout(() => r(clear("full")), 100));
    const { id, call, raid } = await newPlayerWithRaid();
    const body = { inputs: [{ tick: 10, action: 1 }], checksums: [1] };
    const responses = await Promise.all(
      Array.from({ length: 5 }, () => call("POST", `/raids/${raid.id}/finish`, body)),
    );
    expect(calls).toBe(1);
    expect(responses.map((r) => r.statusCode)).toEqual([200, 200, 200, 200, 200]);
    const results = responses.map((r) => r.json().result);
    for (const result of results) expect(result).toEqual(results[0]);
    expect(results[0]).toMatchObject({
      defender: raid.defender,
      tier: "full",
      rewards: { glimmerite: "1" },
    });
    expect((await call("GET", "/state")).json().resources.glimmerite).toBe("1");
    expect(await tutorialsCleared(id)).toBe(1); // advanced exactly once
  });

  it("derives the tier itself instead of trusting the replayer's label", async () => {
    behaviour = async () => clear("failed");
    const { call, raid } = await newPlayerWithRaid();
    const res = await call("POST", `/raids/${raid.id}/finish`, { inputs: [], checksums: [] });
    expect(res.json().result).toMatchObject({ tier: "full", rewards: { glimmerite: "1" } });
  });

  it("returns 500 when the replay fails, leaving the raid active and resources untouched", async () => {
    behaviour = async () => {
      throw new Error("sim-cli exploded");
    };
    const { call, raid } = await newPlayerWithRaid();
    const before = (await call("GET", "/state")).json();
    const res = await call("POST", `/raids/${raid.id}/finish`, { inputs: [], checksums: [] });
    expect(res.statusCode).toBe(500);
    expect(res.json().error.code).toBe("INTERNAL");

    const row = await app.prisma.raid.findUniqueOrThrow({ where: { id: raid.id } });
    expect(row.status).toBe("active");
    const after = (await call("GET", "/state")).json();
    expect(after.resources).toEqual(before.resources);
    expect(after.raids.activeRaidId).toBe(raid.id);
  });

  it("runs the three tutorials in order, advancing only on a clear, then npc-1", async () => {
    behaviour = async () => clear("scraped");
    const { id, call } = await newPlayer();
    expect((await call("GET", "/state")).json().raids.tutorial).toEqual({ step: 1, total: 3 });

    for (let step = 1; step <= 3; step++) {
      const { raid, state } = (await call("POST", "/raids/start")).json();
      expect(raid.kind).toBe("npc");
      expect(raid.tutorial).toEqual({ step, total: 3 });
      expect(state.raids.tutorial).toEqual({ step, total: 3 });
      expect(await layoutOf(raid.id)).toBe(`tutorial-${step}`);
      await backdate(raid.id);
      const res = await call("POST", `/raids/${raid.id}/finish`, { inputs: [], checksums: [] });
      expect(res.statusCode).toBe(200);
      expect(res.json().state.raids.tutorial).toEqual(
        step < 3 ? { step: step + 1, total: 3 } : null,
      );
      expect(await tutorialsCleared(id)).toBe(step);
    }

    const { raid, state } = (await call("POST", "/raids/start")).json();
    expect(raid.tutorial).toBeNull();
    expect(raid.defender).toEqual({ name: defenderName(raid.seed), defenseLevel: npcTrapLevel(1) });
    expect(state.raids.tutorial).toBeNull();
    expect(await layoutOf(raid.id)).toBe("npc-1");
    await call("POST", `/raids/${raid.id}/finish`, { inputs: [], checksums: [] });
    expect(await tutorialsCleared(id)).toBe(3);
  });

  it("picks the tutorial from tutorialsCleared, and npc-1 once all are cleared", async () => {
    for (const [cleared, layout] of [
      [1, "tutorial-2"],
      [2, "tutorial-3"],
      [3, "npc-1"],
    ] as const) {
      const { id, call } = await newPlayer();
      await app.prisma.player.update({ where: { id }, data: { tutorialsCleared: cleared } });
      const { raid } = (await call("POST", "/raids/start")).json();
      expect(await layoutOf(raid.id)).toBe(layout);
    }
  });

  it("repeats a failed or expired tutorial", async () => {
    behaviour = async () => failedRun;
    const { id, call, raid } = await newPlayerWithRaid();
    const res = await call("POST", `/raids/${raid.id}/finish`, { inputs: [], checksums: [] });
    expect(res.json().result).toMatchObject({ tier: "failed" });
    expect(res.json().state.raids.tutorial).toEqual({ step: 1, total: 3 });
    expect(await tutorialsCleared(id)).toBe(0);

    const second = (await call("POST", "/raids/start")).json().raid;
    expect(await layoutOf(second.id)).toBe("tutorial-1");
    await app.prisma.raid.update({
      where: { id: second.id },
      data: { expiresAt: new Date(Date.now() - 1000) },
    });
    const third = (await call("POST", "/raids/start")).json().raid;
    expect(await layoutOf(third.id)).toBe("tutorial-1");
    expect(await tutorialsCleared(id)).toBe(0);
  });

  it("advances once, even when the finish is retried", async () => {
    behaviour = async () => clear("full");
    const { id, call, raid } = await newPlayerWithRaid();
    const body = { inputs: [], checksums: [] };
    await call("POST", `/raids/${raid.id}/finish`, body);
    const again = await call("POST", `/raids/${raid.id}/finish`, body);
    expect(again.statusCode).toBe(200);
    expect(again.json().state.raids.tutorial).toEqual({ step: 2, total: 3 });
    expect(await tutorialsCleared(id)).toBe(1);
  });

  it("doesn't advance for clearing a tutorial the player is already past", async () => {
    behaviour = async () => clear("full");
    const { id, call, raid } = await newPlayerWithRaid(); // tutorial-1
    await app.prisma.player.update({ where: { id }, data: { tutorialsCleared: 2 } });
    await call("POST", `/raids/${raid.id}/finish`, { inputs: [], checksums: [] });
    expect(await tutorialsCleared(id)).toBe(2);
  });

  it("accepts parry inputs (action 2)", async () => {
    behaviour = async () => clear("full");
    const { call, raid } = await newPlayerWithRaid();
    const res = await call("POST", `/raids/${raid.id}/finish`, {
      inputs: [
        { tick: 10, action: 1 },
        { tick: 30, action: 2 },
      ],
      checksums: [1],
    });
    expect(res.statusCode).toBe(200);
    const row = await app.prisma.raid.findUniqueOrThrow({ where: { id: raid.id } });
    expect(row.inputs).toEqual([
      { tick: 10, action: 1 },
      { tick: 30, action: 2 },
    ]);
  });

  it("expires an active raid from an older sim version instead of replaying it", async () => {
    calls = 0;
    behaviour = async () => clear("full");
    const { id, call, raid } = await newPlayerWithRaid();
    await app.prisma.raid.update({ where: { id: raid.id }, data: { simVersion: 1 } });
    const res = await call("POST", `/raids/${raid.id}/finish`, { inputs: [], checksums: [] });
    expect(res.statusCode).toBe(200);
    expect(calls).toBe(0);
    expect(res.json().result).toMatchObject({
      defender: raid.defender,
      outcome: "failed",
      reason: "expired",
      tier: "failed",
      rewards: { gold: "0", glimmerite: "0" },
    });
    expect(res.json().state.raids.activeRaidId).toBeNull();
    expect(res.json().state.resources.glimmerite).toBe("0");
    const row = await app.prisma.raid.findUniqueOrThrow({ where: { id: raid.id } });
    expect(row.status).toBe("expired");
    expect(await tutorialsCleared(id)).toBe(0);

    // The settle step does the same, so the old raid never blocks a new one.
    const other = await newPlayerWithRaid();
    await app.prisma.raid.update({ where: { id: other.raid.id }, data: { simVersion: 1 } });
    const state = (await other.call("GET", "/state")).json();
    expect(state.raids.activeRaidId).toBeNull();
    const old = await app.prisma.raid.findUniqueOrThrow({ where: { id: other.raid.id } });
    expect(old.status).toBe("expired");
    expect((await other.call("POST", "/raids/start")).statusCode).toBe(200);
  });
});
