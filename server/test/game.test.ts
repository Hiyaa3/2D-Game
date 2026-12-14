import "dotenv/config";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { buildApp } from "../src/app.js";

describe("idle loop: /state, /collect, /upgrades/buy", () => {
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

  /** Pretend the player last collected `seconds` ago. */
  const rewind = (id: string, seconds: number) =>
    app.prisma.player.update({
      where: { id },
      data: { lastCollectedAt: new Date(Date.now() - seconds * 1000) },
    });

  const setGold = (playerId: string, amount: bigint) =>
    app.prisma.playerResource.update({
      where: { playerId_key: { playerId, key: "gold" } },
      data: { amount },
    });

  it("requires a token", async () => {
    for (const [method, url] of [
      ["GET", "/state"],
      ["POST", "/collect"],
      ["POST", "/upgrades/buy"],
    ] as const) {
      const res = await app.inject({ method, url });
      expect(res.statusCode).toBe(401);
    }
  });

  it("starts a new player with Gold Mine level 1 earning 1 gold/sec", async () => {
    const { call } = await newPlayer();
    const state = (await call("GET", "/state")).json();

    expect(state.resources).toEqual({ gems: "10", gold: "0", glimmerite: "0", torches: "5" });
    expect(state.incomePerSecond.gold).toBe("1");
    expect(state.offlineCapSeconds).toBe(8 * 3600);
    const mine = state.upgrades.find((u: { key: string }) => u.key === "goldMine");
    expect(mine).toMatchObject({ level: 1, nextCost: { resource: "gold", amount: "11" } });
    const vault = state.upgrades.find((u: { key: string }) => u.key === "vault");
    expect(vault).toMatchObject({ level: 0, maxLevel: 20, canAfford: false });
  });

  it("shows pending gold in /state without collecting it", async () => {
    const { id, call } = await newPlayer();
    await rewind(id, 60);

    const first = (await call("GET", "/state")).json();
    expect(Number(first.pending.amounts.gold)).toBeGreaterThanOrEqual(60);
    expect(first.resources.gold).toBe("0");

    const second = (await call("GET", "/state")).json();
    expect(second.resources.gold).toBe("0");
  });

  it("collects idle gold based on the server clock", async () => {
    const { id, call } = await newPlayer();
    await rewind(id, 100);

    const res = await call("POST", "/collect");
    expect(res.statusCode).toBe(200);
    const { earned, state } = res.json();
    const gold = Number(earned.amounts.gold);
    expect(gold).toBeGreaterThanOrEqual(100);
    expect(gold).toBeLessThan(105);
    expect(state.resources.gold).toBe(earned.amounts.gold);

    // Collecting again right away earns (almost) nothing.
    const again = (await call("POST", "/collect")).json();
    expect(Number(again.earned.amounts.gold)).toBeLessThanOrEqual(2);
  });

  it("caps offline earnings at 8 hours", async () => {
    const { id, call } = await newPlayer();
    await rewind(id, 3 * 24 * 3600);

    const { earned } = (await call("POST", "/collect")).json();
    expect(earned.capped).toBe(true);
    expect(earned.amounts.gold).toBe(String(8 * 3600));
  });

  it("buys an upgrade, spends gold, and raises income", async () => {
    const { id, call } = await newPlayer();
    await setGold(id, 50n);

    const res = await call("POST", "/upgrades/buy", { key: "goldMine" });
    expect(res.statusCode).toBe(200);
    const { upgrade, state } = res.json();
    expect(upgrade).toEqual({ key: "goldMine", level: 2, paid: "11" });
    expect(state.resources.gold).toBe("39");
    expect(state.incomePerSecond.gold).toBe("2");
  });

  it("only spends collected gold, not uncollected gold", async () => {
    const { id, call } = await newPlayer();
    await rewind(id, 500); // 0 collected, ~500 uncollected

    const res = await call("POST", "/upgrades/buy", { key: "goldMine" });
    expect(res.statusCode).toBe(409);
    expect(res.json().error.code).toBe("INSUFFICIENT_FUNDS");

    // The uncollected gold is still there, and the button shows as unaffordable.
    const state = (await call("GET", "/state")).json();
    expect(state.resources.gold).toBe("0");
    expect(Number(state.pending.amounts.gold)).toBeGreaterThanOrEqual(500);
    expect(state.upgrades.find((u: { key: string }) => u.key === "goldMine").canAfford).toBe(false);

    // After collecting, it can be bought.
    await call("POST", "/collect");
    const bought = await call("POST", "/upgrades/buy", { key: "goldMine" });
    expect(bought.statusCode).toBe(200);
  });

  it("keeps uncollected gold uncollected after a purchase", async () => {
    const { id, call } = await newPlayer();
    await setGold(id, 11n);
    await rewind(id, 300);

    const { state } = (await call("POST", "/upgrades/buy", { key: "goldMine" })).json();
    expect(state.resources.gold).toBe("0");
    expect(Number(state.pending.amounts.gold)).toBeGreaterThanOrEqual(300);
    expect(Number(state.pending.amounts.gold)).toBeLessThan(305);
  });

  it("doesn't pay a new Gold Mine level for time before it was bought", async () => {
    const { id, call } = await newPlayer();
    await setGold(id, 11n);
    await rewind(id, 1000); // 1000 s at 1 gold/s

    await call("POST", "/upgrades/buy", { key: "goldMine" }); // now 2 gold/s
    const { earned } = (await call("POST", "/collect")).json();
    // ~1000, not ~2000
    expect(Number(earned.amounts.gold)).toBeGreaterThanOrEqual(1000);
    expect(Number(earned.amounts.gold)).toBeLessThan(1005);
  });

  it("doesn't let a new Vault level refill storage that was already full", async () => {
    const { id, call } = await newPlayer();
    await setGold(id, 100n);
    await rewind(id, 3 * 24 * 3600); // storage full: 8 h

    const bought = (await call("POST", "/upgrades/buy", { key: "vault" })).json();
    expect(bought.state.offlineCapSeconds).toBe(8 * 3600 + 1800);
    const { earned } = (await call("POST", "/collect")).json();
    expect(earned.amounts.gold).toBe(String(8 * 3600));
  });

  it("counts stored time toward the cap", async () => {
    const { id, call } = await newPlayer();
    await setGold(id, 1000n);
    await rewind(id, 8 * 3600 - 100); // 100 s of room left

    await call("POST", "/upgrades/buy", { key: "goldMine" }); // locks in ~28,700 at 1/s
    await rewind(id, 1000); // 1000 s more at 2/s, but only ~100 s fits
    const { earned } = (await call("POST", "/collect")).json();
    expect(earned.seconds).toBe(8 * 3600);
    expect(earned.capped).toBe(true);
    const gold = Number(earned.amounts.gold);
    // 28,700 at 1/s + 100 at 2/s = 28,900 (±a second of test timing)
    expect(gold).toBeGreaterThanOrEqual(8 * 3600 + 95);
    expect(gold).toBeLessThanOrEqual(8 * 3600 + 101);
  });

  it("refuses when the player can't afford it, and changes nothing", async () => {
    const { id, call } = await newPlayer();
    await setGold(id, 5n);

    const res = await call("POST", "/upgrades/buy", { key: "vault" });
    expect(res.statusCode).toBe(409);
    expect(res.json().error.code).toBe("INSUFFICIENT_FUNDS");

    const state = (await call("GET", "/state")).json();
    expect(state.resources.gold).toBe("5");
    expect(state.upgrades.find((u: { key: string }) => u.key === "vault").level).toBe(0);
  });

  it("refuses past the max level", async () => {
    const { id, call } = await newPlayer();
    await app.prisma.playerUpgrade.update({
      where: { playerId_key: { playerId: id, key: "vault" } },
      data: { level: 20 },
    });
    await setGold(id, 10n ** 12n);

    const res = await call("POST", "/upgrades/buy", { key: "vault" });
    expect(res.statusCode).toBe(409);
    expect(res.json().error.code).toBe("MAX_LEVEL");
  });

  it("rejects unknown or missing upgrade keys", async () => {
    const { call } = await newPlayer();
    const unknown = await call("POST", "/upgrades/buy", { key: "dragonLair" });
    expect(unknown.statusCode).toBe(400);
    expect(unknown.json().error.code).toBe("UNKNOWN_UPGRADE");

    const proto = await call("POST", "/upgrades/buy", { key: "__proto__" });
    expect(proto.json().error.code).toBe("UNKNOWN_UPGRADE");

    const missing = await call("POST", "/upgrades/buy", {});
    expect(missing.statusCode).toBe(400);
    expect(missing.json().error.code).toBe("INVALID_REQUEST");
  });

  it("never overspends when the same upgrade is bought 10 times at once", async () => {
    const { id, call } = await newPlayer();
    await setGold(id, 100n); // exactly enough for the 100-gold first Vault level

    const results = await Promise.all(
      Array.from({ length: 10 }, () => call("POST", "/upgrades/buy", { key: "vault" })),
    );
    const ok = results.filter((r) => r.statusCode === 200);
    const refused = results.filter((r) => r.statusCode === 409);
    expect(ok.length).toBe(1);
    expect(refused.length).toBe(9);

    const final = (await call("GET", "/state")).json();
    expect(final.upgrades.find((u: { key: string }) => u.key === "vault").level).toBe(1);
    expect(final.resources.gold).toBe("0");
  });

  it("never double-pays when collecting 10 times at once", async () => {
    const { id, call } = await newPlayer();
    await rewind(id, 1000);

    const results = await Promise.all(Array.from({ length: 10 }, () => call("POST", "/collect")));
    expect(results.every((r) => r.statusCode === 200)).toBe(true);
    const total = results.reduce((sum, r) => sum + Number(r.json().earned.amounts.gold), 0);
    expect(total).toBeGreaterThanOrEqual(1000);
    expect(total).toBeLessThan(1010);
  });
});
