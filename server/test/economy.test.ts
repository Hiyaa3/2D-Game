import { describe, expect, it } from "vitest";
import { BASE_OFFLINE_CAP_SECONDS, UPGRADES } from "../src/config/upgrades.js";
import {
  computeEarnings,
  incomePerSecond,
  offlineCapSeconds,
  upgradeCost,
  zeroAmounts,
} from "../src/services/economy.js";

const t0 = new Date("2026-01-01T00:00:00.000Z");
const at = (ms: number) => new Date(t0.getTime() + ms);
const goldIncome = (n: bigint) => ({ ...zeroAmounts(), gold: n });

describe("upgradeCost", () => {
  it("grows by costGrowth each level", () => {
    expect(upgradeCost(UPGRADES.goldMine, 0)).toBe(10n);
    expect(upgradeCost(UPGRADES.goldMine, 1)).toBe(11n); // 11.5 floored
    expect(upgradeCost(UPGRADES.goldMine, 10)).toBe(40n); // 10 × 1.15^10 = 40.45
    expect(upgradeCost(UPGRADES.vault, 0)).toBe(100n);
    expect(upgradeCost(UPGRADES.vault, 2)).toBe(225n);
  });

  it("returns null at max level", () => {
    expect(upgradeCost(UPGRADES.vault, 19)).not.toBeNull();
    expect(upgradeCost(UPGRADES.vault, 20)).toBeNull();
  });

  it("returns null when the cost overflows", () => {
    expect(upgradeCost(UPGRADES.goldMine, 100_000)).toBeNull();
  });
});

describe("incomePerSecond and offlineCapSeconds", () => {
  it("adds up levels", () => {
    expect(incomePerSecond({ goldMine: 5, vault: 3 }).gold).toBe(5n);
    expect(incomePerSecond({ goldMine: 0, vault: 3 }).gold).toBe(0n);
    expect(offlineCapSeconds({ goldMine: 5, vault: 0 })).toBe(BASE_OFFLINE_CAP_SECONDS);
    expect(offlineCapSeconds({ goldMine: 5, vault: 2 })).toBe(BASE_OFFLINE_CAP_SECONDS + 3600);
  });
});

describe("computeEarnings", () => {
  it("pays income × whole seconds", () => {
    const e = computeEarnings(t0, at(100_000), goldIncome(3n), 1000);
    expect(e.seconds).toBe(100);
    expect(e.amounts.gold).toBe(300n);
    expect(e.capped).toBe(false);
  });

  it("carries the leftover fraction of a second to the next collect", () => {
    const e = computeEarnings(t0, at(2_750), goldIncome(1n), 1000);
    expect(e.amounts.gold).toBe(2n);
    expect(e.nextCollectedAt).toEqual(at(2_000));

    // 0.75s left over + 0.5s more = 1 more whole second
    const next = computeEarnings(e.nextCollectedAt, at(3_250), goldIncome(1n), 1000);
    expect(next.amounts.gold).toBe(1n);
  });

  it("stops at the offline cap and discards the rest", () => {
    const e = computeEarnings(t0, at(5_000_000), goldIncome(2n), 3600);
    expect(e.seconds).toBe(3600);
    expect(e.amounts.gold).toBe(7200n);
    expect(e.capped).toBe(true);
    expect(e.nextCollectedAt).toEqual(at(5_000_000));
  });

  it("counts already-stored seconds toward the cap", () => {
    const e = computeEarnings(t0, at(1_000_000), goldIncome(1n), 3600, 3500);
    expect(e.seconds).toBe(100);
    expect(e.capped).toBe(true);

    const full = computeEarnings(t0, at(5_000), goldIncome(1n), 3600, 3600);
    expect(full.seconds).toBe(0);
    expect(full.amounts.gold).toBe(0n);
  });

  it("earns nothing if the clock goes backwards", () => {
    const e = computeEarnings(at(10_000), t0, goldIncome(5n), 3600);
    expect(e.amounts.gold).toBe(0n);
    expect(e.nextCollectedAt).toEqual(at(10_000));
  });
});
