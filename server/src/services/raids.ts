/**
 * Pure raid math: no database, no clock, no child processes. Unit-tested.
 */
import { DEFENDER_NAMES } from "../config/defenders.js";
import { RAIDS, type Tier } from "../config/raids.js";

const periodMs = RAIDS.torchRegenSeconds * 1000;

export interface Torches {
  torches: bigint;
  torchesAt: Date;
}

/**
 * Lazy torch regeneration: below the max, one torch per period since
 * `torchesAt`, which advances by whole periods so partial progress is kept.
 * At or above the max nothing changes (`torchesAt` then means nothing).
 * A clock that appears to go backwards adds nothing.
 */
export function settleTorches(current: Torches, now: Date): Torches {
  const max = BigInt(RAIDS.maxTorches);
  if (current.torches >= max) return current;
  const periods = Math.floor((now.getTime() - current.torchesAt.getTime()) / periodMs);
  if (periods <= 0) return current;
  const gained = BigInt(periods) < max - current.torches ? BigInt(periods) : max - current.torches;
  return {
    torches: current.torches + gained,
    torchesAt: new Date(current.torchesAt.getTime() + Number(gained) * periodMs),
  };
}

/** Spends one (already settled) torch. Spending from full starts the regen clock now. */
export function spendTorch(current: Torches, now: Date): Torches {
  if (current.torches < 1n) throw new Error("No torch to spend");
  const full = current.torches >= BigInt(RAIDS.maxTorches);
  return { torches: current.torches - 1n, torchesAt: full ? now : current.torchesAt };
}

/** When the next torch arrives, or null when full. */
export function nextTorchAt(current: Torches): Date | null {
  if (current.torches >= BigInt(RAIDS.maxTorches)) return null;
  return new Date(current.torchesAt.getTime() + periodMs);
}

export interface RaidRewards {
  gold: bigint;
  glimmerite: bigint;
}

/** Full-clear rewards of an NPC raid: minted gold worth `goldMinutes` of the raider's income. */
export function npcStakes(goldIncomePerSecond: bigint): RaidRewards {
  return {
    gold: goldIncomePerSecond * 60n * BigInt(RAIDS.npc.goldMinutes),
    glimmerite: RAIDS.npc.glimmerite,
  };
}

/**
 * The reward tier of a replayed run (PHASE6.md §3.2): full 66–100%, clear 33–65%,
 * scraped for any health left below that, failed on death or timeout.
 */
export function tierFor(outcome: "cleared" | "failed", pct: number, remainingHealth: number): Tier {
  if (outcome !== "cleared" || remainingHealth <= 0) return "failed";
  if (pct >= 66) return "full";
  if (pct >= 33) return "clear";
  return "scraped";
}

/** What a tier pays out of the full-clear stakes. Glimmerite is all-or-nothing (+1 per win). */
export function rewardsFor(stakes: RaidRewards, tier: Tier): RaidRewards {
  const percent = BigInt(RAIDS.tierPercent[tier]);
  return {
    gold: (stakes.gold * percent) / 100n,
    glimmerite: tier === "failed" ? 0n : stakes.glimmerite,
  };
}

/**
 * The first tick where the client's checksums differ from the replay's, over
 * the common prefix; null if they agree. Checksum i is taken after tick (i+1)×60−1.
 */
export function checksumMismatchTick(client: number[], replay: number[]): number | null {
  const n = Math.min(client.length, replay.length);
  for (let i = 0; i < n; i++) {
    if (client[i] !== replay[i]) return (i + 1) * RAIDS.checksumEvery - 1;
  }
  return null;
}

/** True if `ticks` are strictly increasing (so at most one input per tick). */
export function strictlyIncreasing(ticks: number[]): boolean {
  for (let i = 1; i < ticks.length; i++) if (ticks[i]! <= ticks[i - 1]!) return false;
  return true;
}

/** True if the replay claims more game time than real time since start allows. */
export function fasterThanRealTime(endTick: number, startedAt: Date, now: Date): boolean {
  return playedMs(endTick) > now.getTime() - startedAt.getTime() + RAIDS.finishSlackSeconds * 1000;
}

/**
 * True when the finish arrived more than `lateSlackSeconds` after the preview plus
 * the replayed run would have ended: the run wasn't played once in real time.
 */
export function tooSlow(endTick: number, startedAt: Date, now: Date): boolean {
  return now.getTime() - startedAt.getTime() > playedMs(endTick) + RAIDS.lateSlackSeconds * 1000;
}

/** Real time a run of `endTick` ticks takes on the client, preview included. */
const playedMs = (endTick: number) =>
  RAIDS.previewSeconds * 1000 + (endTick * 1000) / RAIDS.ticksPerSecond;

/** The simulation rejects a max health above this. */
export const MAX_RAIDER_HEALTH = 10_000_000;

/** Clamps a hero's health to what the simulation accepts: an integer in [1, MAX_RAIDER_HEALTH]. */
export function raiderMaxHealth(heroHealth: number): number {
  if (Number.isNaN(heroHealth)) return 1;
  return Math.min(MAX_RAIDER_HEALTH, Math.max(1, Math.floor(heroHealth)));
}

/**
 * A player-style handle for an NPC dungeon's defender, the same for the same
 * seed: a first part and a second part from config, and sometimes a number.
 */
export function defenderName(seed: number): string {
  const { first, second, numberPercent, maxNumber } = DEFENDER_NAMES;
  // Mix the seed so nearby seeds give unrelated names (32-bit integer hash).
  let h = seed >>> 0;
  h = Math.imul(h ^ (h >>> 16), 0x45d9f3b) >>> 0;
  h = Math.imul(h ^ (h >>> 16), 0x45d9f3b) >>> 0;
  h = (h ^ (h >>> 16)) >>> 0;
  const a = first[h % first.length]!;
  h = Math.floor(h / first.length);
  const b = second[h % second.length]!;
  h = Math.floor(h / second.length);
  const withNumber = h % 100 < numberPercent;
  h = Math.floor(h / 100);
  return withNumber ? `${a}${b}${(h % maxNumber) + 1}` : `${a}${b}`;
}
