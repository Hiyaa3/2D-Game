import { readFileSync, readdirSync } from "node:fs";
import { isDeepStrictEqual } from "node:util";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { DEFENDER_NAMES } from "../src/config/defenders.js";
import { RAIDS } from "../src/config/raids.js";
import { TRAPS, TRAP_KEYS, trapDamage } from "../src/config/traps.js";
import { createLimiter } from "../src/lib/limiter.js";
import { ApiError } from "../src/lib/errors.js";
import { SHARED_DIR, npcSnapshot } from "../src/services/simCli.js";
import {
  checksumMismatchTick,
  defenderName,
  fasterThanRealTime,
  tooSlow,
  nextTorchAt,
  npcStakes,
  raiderMaxHealth,
  rewardsFor,
  settleTorches,
  spendTorch,
  strictlyIncreasing,
  tierFor,
} from "../src/services/raids.js";

const t0 = new Date("2026-01-01T00:00:00.000Z");
const at = (seconds: number) => new Date(t0.getTime() + seconds * 1000);
const period = RAIDS.torchRegenSeconds;

describe("trap config", () => {
  it("has all 10 traps, with only the 6.1 contact traps and 6.2 wall guns enabled", () => {
    expect(TRAP_KEYS).toHaveLength(10);
    expect(TRAP_KEYS.filter((k) => TRAPS[k].enabled).sort()).toEqual([
      "oreStamper",
      "rebarSpikes",
      "rivetGun",
      "steamVent",
      "tripleNailer",
    ]);
  });

  it("grows damage by 1.12 per level, rounded down", () => {
    expect(trapDamage("rebarSpikes", 1)).toBe(20);
    expect(trapDamage("rebarSpikes", 2)).toBe(22); // 22.4
    expect(trapDamage("rebarSpikes", 5)).toBe(31); // 20 × 1.12^4 = 31.47
    expect(trapDamage("rivetGun", 1)).toBe(12);
    expect(trapDamage("tripleNailer", 1)).toBe(10);
    expect(trapDamage("seekerLamp", 3)).toBe(31); // 25 × 1.2544 = 31.36
  });

  it("caps damage at 1,000,000,000 so it stays a safe int32, even when the math overflows", () => {
    expect(trapDamage("rebarSpikes", 150)).toBe(431_037_815); // 20 × 1.12^149, under the cap
    expect(trapDamage("rebarSpikes", 200)).toBe(1_000_000_000); // ≈ 1.2e11, capped
    expect(trapDamage("rebarSpikes", 100_000)).toBe(1_000_000_000); // Infinity
    expect(Number.isInteger(trapDamage("tripleNailer", 10_000))).toBe(true);
  });
});

describe("torches", () => {
  it("regenerates one per period below the max, keeping partial progress", () => {
    const s = settleTorches({ torches: 2n, torchesAt: t0 }, at(period * 2 + 100));
    expect(s.torches).toBe(4n);
    expect(s.torchesAt).toEqual(at(period * 2));
    expect(nextTorchAt(s)).toEqual(at(period * 3));
  });

  it("changes nothing before a full period", () => {
    const s = { torches: 2n, torchesAt: t0 };
    expect(settleTorches(s, at(period - 1))).toBe(s);
  });

  it("stops at the max", () => {
    const s = settleTorches({ torches: 3n, torchesAt: t0 }, at(period * 10));
    expect(s.torches).toBe(BigInt(RAIDS.maxTorches));
    expect(nextTorchAt(s)).toBeNull();
  });

  it("ignores a clock that goes backwards", () => {
    const s = { torches: 1n, torchesAt: t0 };
    expect(settleTorches(s, at(-period * 3))).toBe(s);
  });

  it("restarts the clock when spending from full, and not otherwise", () => {
    const full = { torches: BigInt(RAIDS.maxTorches), torchesAt: t0 };
    const spent = spendTorch(full, at(5000));
    expect(spent).toEqual({ torches: BigInt(RAIDS.maxTorches - 1), torchesAt: at(5000) });
    expect(nextTorchAt(spent)).toEqual(at(5000 + period));

    const partial = spendTorch({ torches: 3n, torchesAt: t0 }, at(5000));
    expect(partial).toEqual({ torches: 2n, torchesAt: t0 });
    expect(() => spendTorch({ torches: 0n, torchesAt: t0 }, t0)).toThrow();
  });
});

describe("NPC rewards", () => {
  it("stakes 20 minutes of gold income and 1 glimmerite", () => {
    expect(npcStakes(1n)).toEqual({ gold: 1200n, glimmerite: 1n });
    expect(npcStakes(7n)).toEqual({ gold: 8400n, glimmerite: 1n });
  });

  it("pays the tier's percent of the gold, rounded down, and glimmerite on any clear", () => {
    const stakes = { gold: 1001n, glimmerite: 1n };
    expect(rewardsFor(stakes, "full")).toEqual({ gold: 1001n, glimmerite: 1n });
    expect(rewardsFor(stakes, "clear")).toEqual({ gold: 500n, glimmerite: 1n });
    expect(rewardsFor(stakes, "scraped")).toEqual({ gold: 250n, glimmerite: 1n });
    expect(rewardsFor(stakes, "failed")).toEqual({ gold: 0n, glimmerite: 0n });
  });
});

describe("checksums and input checks", () => {
  it("finds the first mismatching tick over the common prefix", () => {
    expect(checksumMismatchTick([1, 2, 3], [1, 2, 3])).toBeNull();
    expect(checksumMismatchTick([1, 2], [1, 2, 3, 4])).toBeNull();
    expect(checksumMismatchTick([], [1])).toBeNull();
    expect(checksumMismatchTick([9, 2, 3], [1, 2, 3])).toBe(59);
    expect(checksumMismatchTick([1, 2, 9, 9], [1, 2, 3])).toBe(179);
  });

  it("requires strictly increasing ticks", () => {
    expect(strictlyIncreasing([])).toBe(true);
    expect(strictlyIncreasing([0, 5, 6])).toBe(true);
    expect(strictlyIncreasing([0, 5, 5])).toBe(false);
    expect(strictlyIncreasing([3, 2])).toBe(false);
  });

  it("rejects replays longer than real time plus slack", () => {
    const slack = RAIDS.finishSlackSeconds;
    // 600 ticks = 10 s of play, after the preview.
    const played = RAIDS.previewSeconds + 10;
    expect(fasterThanRealTime(600, t0, at(played - slack))).toBe(false);
    expect(fasterThanRealTime(600, t0, at(played - slack - 0.001))).toBe(true);
    expect(fasterThanRealTime(600, t0, at(60))).toBe(false);
  });

  it("flags finishes that arrive long after the run would have ended", () => {
    const played = RAIDS.previewSeconds + 10;
    expect(tooSlow(600, t0, at(played))).toBe(false);
    expect(tooSlow(600, t0, at(played + RAIDS.lateSlackSeconds))).toBe(false);
    expect(tooSlow(600, t0, at(played + RAIDS.lateSlackSeconds + 0.001))).toBe(true);
    // A full-length run arriving at expiry is never late before it expires.
    expect(tooSlow(RAIDS.maxTicks, t0, at(RAIDS.raidSeconds))).toBe(false);
  });

  it("clamps max health to [1, 10,000,000]", () => {
    expect(raiderMaxHealth(156.9)).toBe(156);
    expect(raiderMaxHealth(0)).toBe(1);
    expect(raiderMaxHealth(10_000_000)).toBe(10_000_000);
    expect(raiderMaxHealth(10_000_001)).toBe(10_000_000);
    expect(raiderMaxHealth(1e12)).toBe(10_000_000);
    expect(raiderMaxHealth(Infinity)).toBe(10_000_000);
    expect(raiderMaxHealth(-Infinity)).toBe(1);
    expect(raiderMaxHealth(NaN)).toBe(1);
  });
});

describe("tierFor", () => {
  it("uses the 66 / 33 / any-health boundaries, and fails on death or timeout", () => {
    expect(tierFor("cleared", 100, 156)).toBe("full");
    expect(tierFor("cleared", 66, 66)).toBe("full");
    expect(tierFor("cleared", 65, 65)).toBe("clear");
    expect(tierFor("cleared", 33, 33)).toBe("clear");
    expect(tierFor("cleared", 32, 32)).toBe("scraped");
    expect(tierFor("cleared", 1, 1)).toBe("scraped");
    expect(tierFor("cleared", 0, 1)).toBe("scraped"); // 1 of 200: any health left
    expect(tierFor("cleared", 0, 0)).toBe("failed");
    expect(tierFor("failed", 100, 100)).toBe("failed"); // out of time
  });
});

describe("createLimiter", () => {
  const deferred = () => {
    let resolve!: () => void;
    const promise = new Promise<void>((r) => (resolve = r));
    return { promise, resolve };
  };

  it("runs at most maxRunning at once, queues the rest, and rejects with BUSY when full", async () => {
    const limiter = createLimiter(2, 1);
    const gates = [deferred(), deferred(), deferred()];
    let active = 0;
    let peak = 0;
    const task = (i: number) => async () => {
      active += 1;
      peak = Math.max(peak, active);
      await gates[i]!.promise;
      active -= 1;
      return i;
    };

    const runs = [0, 1, 2].map((i) => limiter.run(task(i)));
    await Promise.resolve();
    expect(limiter.running).toBe(2);
    expect(limiter.queued).toBe(1);
    const busy = limiter.run(async () => 99);
    await expect(busy).rejects.toBeInstanceOf(ApiError);
    await expect(busy).rejects.toMatchObject({ statusCode: 503, code: "BUSY" });

    gates[0]!.resolve();
    await runs[0];
    await new Promise((r) => setTimeout(r, 0));
    expect(limiter.running).toBe(2); // the queued task took the freed slot
    expect(limiter.queued).toBe(0);
    gates[1]!.resolve();
    gates[2]!.resolve();
    expect(await Promise.all(runs)).toEqual([0, 1, 2]);
    expect(peak).toBe(2);
    expect(limiter.running).toBe(0);
  });

  it("frees the slot when a task throws", async () => {
    const limiter = createLimiter(1, 0);
    await expect(limiter.run(async () => Promise.reject(new Error("boom")))).rejects.toThrow(
      "boom",
    );
    expect(await limiter.run(async () => 7)).toBe(7);
  });
});

describe("defenderName", () => {
  const seeds = Array.from({ length: 2000 }, (_, i) => i * 2_147_483 + 1);
  const pattern = new RegExp(
    `^(${DEFENDER_NAMES.first.join("|")})(${DEFENDER_NAMES.second.join("|")})([1-9][0-9]?)?$`,
  );

  it("is the same for the same seed", () => {
    for (const seed of [1, 42, 2 ** 32 - 1]) expect(defenderName(seed)).toBe(defenderName(seed));
    expect(defenderName(123_456_789)).toBe(defenderName(123_456_789));
  });

  it("joins a first and second part from the list, with an optional 1-99", () => {
    for (const seed of seeds) {
      const name = defenderName(seed);
      expect(name).toMatch(pattern);
      expect(name.length).toBeGreaterThanOrEqual(5);
      expect(name.length).toBeLessThanOrEqual(20);
    }
  });

  it("varies: many distinct names, and some with and some without numbers", () => {
    const names = seeds.map(defenderName);
    expect(new Set(names).size).toBeGreaterThan(1000);
    expect(defenderName(1)).not.toBe(defenderName(2));
    const withNumber = names.filter((n) => /\d$/.test(n)).length;
    expect(withNumber).toBeGreaterThan(seeds.length * 0.3);
    expect(withNumber).toBeLessThan(seeds.length * 0.8);
  });
});

describe("npcSnapshot", () => {
  // Catches drift between shared/npc, traps.ts and the fixtures the sim is tested on.
  const fixturesDir = path.join(SHARED_DIR, "fixtures");
  const fixtures = readdirSync(fixturesDir)
    .filter((f) => f.endsWith(".json"))
    .sort()
    .map((f) => JSON.parse(readFileSync(path.join(fixturesDir, f), "utf8")));
  const clearingFixturesFor = (layoutKey: string, trapLevel: number) => {
    const snapshot = npcSnapshot(layoutKey, trapLevel);
    return fixtures.filter(
      (f) => f.expect.tier !== "failed" && isDeepStrictEqual(f.snapshot, snapshot),
    );
  };

  it("builds v2 snapshots", () => {
    expect(npcSnapshot("npc-1", 1).simVersion).toBe(3);
  });

  it("matches the dungeon in the clean-full-clear fixture", () => {
    const fixture = JSON.parse(
      readFileSync(path.join(fixturesDir, "03-clean-full-clear.json"), "utf8"),
    );
    expect(npcSnapshot("npc-1", 1)).toEqual(fixture.snapshot);
  });

  it.each(RAIDS.npc.tutorialKeys)("matches a fixture that clears %s", (key) => {
    expect(clearingFixturesFor(key, RAIDS.npc.tutorialTrapLevel).length).toBeGreaterThan(0);
  });
});
