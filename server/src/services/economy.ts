/**
 * Pure game math: no database, no clock. Everything here is unit-tested.
 */
import { RESOURCE_KEYS, type ResourceKey } from "../config/resources.js";
import {
  BASE_OFFLINE_CAP_SECONDS,
  UPGRADES,
  UPGRADE_KEYS,
  type UpgradeDefinition,
  type UpgradeKey,
} from "../config/upgrades.js";

export type Levels = Record<UpgradeKey, number>;
export type Amounts = Record<ResourceKey, bigint>;

export function zeroAmounts(): Amounts {
  return Object.fromEntries(RESOURCE_KEYS.map((k) => [k, 0n])) as Amounts;
}

/** Cost of going from `level` to `level + 1`, or null if it can't be bought. */
export function upgradeCost(def: UpgradeDefinition, level: number): bigint | null {
  if (def.maxLevel !== null && level >= def.maxLevel) return null;
  const raw = Math.floor(def.baseCost * Math.pow(def.costGrowth, level));
  if (!Number.isFinite(raw)) return null;
  return BigInt(raw);
}

export function incomePerSecond(levels: Levels): Amounts {
  const income = zeroAmounts();
  for (const key of UPGRADE_KEYS) {
    const effect: UpgradeDefinition["effect"] = UPGRADES[key].effect;
    if (effect.type === "incomePerSecond") {
      income[effect.resource] += BigInt(effect.perLevel) * BigInt(levels[key]);
    }
  }
  return income;
}

export function offlineCapSeconds(levels: Levels): number {
  let cap = BASE_OFFLINE_CAP_SECONDS;
  for (const key of UPGRADE_KEYS) {
    const effect: UpgradeDefinition["effect"] = UPGRADES[key].effect;
    if (effect.type === "offlineCapSeconds") cap += effect.perLevel * levels[key];
  }
  return cap;
}

export interface Earnings {
  /** Newly produced seconds since lastCollectedAt that fit under the cap. */
  seconds: number;
  /** True if storage is full and some elapsed time produced nothing. */
  capped: boolean;
  /** Newly produced amounts (not including anything already stored). */
  amounts: Amounts;
  /** What lastCollectedAt should become once these earnings are stored or banked. */
  nextCollectedAt: Date;
}

/**
 * Idle production between lastCollectedAt and `now`.
 *
 * `storedSeconds` is production already sitting in storage (locked in by an
 * earlier purchase); it uses up part of the cap. Only whole seconds count;
 * the leftover fraction carries over. Time beyond the cap is discarded.
 * A clock that appears to go backwards produces nothing.
 */
export function computeEarnings(
  lastCollectedAt: Date,
  now: Date,
  income: Amounts,
  capSeconds: number,
  storedSeconds = 0,
): Earnings {
  const elapsedMs = Math.max(0, now.getTime() - lastCollectedAt.getTime());
  const elapsedSeconds = Math.floor(elapsedMs / 1000);
  const room = Math.max(0, capSeconds - storedSeconds);
  const capped = elapsedSeconds > room;
  const seconds = Math.min(elapsedSeconds, room);

  const amounts = zeroAmounts();
  for (const key of RESOURCE_KEYS) amounts[key] = income[key] * BigInt(seconds);

  const nextCollectedAt = capped
    ? now
    : new Date(lastCollectedAt.getTime() + elapsedSeconds * 1000);

  return { seconds, capped, amounts, nextCollectedAt };
}
