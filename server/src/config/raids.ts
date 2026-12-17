/**
 * Dungeon raid numbers (PHASE6.md §3, §6, §7). Tune balance here.
 * Slices 6.1–6.2: raids against NPC dungeons only (three tutorials first).
 */
export const RAIDS = {
  /** Torches regenerate 1 per torchRegenSeconds, up to maxTorches. */
  maxTorches: 5,
  torchRegenSeconds: 45 * 60,
  /** The client shows the dungeon for this long before the run starts. */
  previewSeconds: 3,
  /**
   * A finish may arrive at most this long after the preview plus the replayed run
   * (network retries, frame hitches). Later, it's settled as failed ("late"), so a
   * modified client can't quietly retry the run locally and send only its best try.
   */
  lateSlackSeconds: 20,
  /** A raid not finished this long after it starts is a failure: preview + 90 s run + late slack. */
  raidSeconds: 3 + 90 + 20,
  /** 90 s at 60 ticks/s: the simulation's time limit. Input ticks are 0..maxTicks−1. */
  maxTicks: 5400,
  ticksPerSecond: 60,
  /** The client sends one checksum every this many ticks. */
  checksumEvery: 60,
  /** About 11 presses a second over a full 90 s raid. */
  maxInputs: 1024,
  /** A finish is settled as failed ("rejected") if preview + replay is longer than the real time since start plus this. */
  finishSlackSeconds: 3,
  /** Version of the shared simulation the snapshots are made for. */
  simVersion: 3,
  npc: {
    /** Full-clear gold: this many minutes of the raider's own gold income (newly minted). */
    goldMinutes: 20,
    /** Glimmerite for any clear tier. */
    glimmerite: 1n,
    /** Trap level of NPC dungeons, by dungeon number. */
    trapLevelByDungeon: { 1: 1 } as Record<number, number>,
    /** NPC layouts in shared/npc/<key>.json. */
    layoutKeys: ["npc-1"],
    /** A player's first raids use these layouts in order; clearing one moves to the next. */
    tutorialKeys: ["tutorial-1", "tutorial-2", "tutorial-3"],
    /** Trap level of the tutorial layouts. */
    tutorialTrapLevel: 1,
  },
  /** Reward multiplier per tier, in percent (PHASE6.md §3.2). */
  tierPercent: { full: 100, clear: 50, scraped: 25, failed: 0 },
} as const;

export type Tier = keyof typeof RAIDS.tierPercent;

export const TIERS = Object.keys(RAIDS.tierPercent) as Tier[];

/** NPC trap level for a dungeon number; falls back to the highest configured one below it. */
export function npcTrapLevel(dungeonNumber: number): number {
  const table = RAIDS.npc.trapLevelByDungeon;
  const known = Object.keys(table)
    .map(Number)
    .filter((n) => n <= dungeonNumber)
    .sort((a, b) => b - a);
  return known.length > 0 ? table[known[0]!]! : 1;
}

/** The tutorial step (1-based) a player with `tutorialsCleared` is on, or null when done. */
export function tutorialProgress(tutorialsCleared: number): { step: number; total: number } | null {
  const total = RAIDS.npc.tutorialKeys.length;
  // Clamped so a bad stored value can't index outside tutorialKeys. Adding a 4th tutorial later would
  // send players who cleared 3 back into it; gate on a version if that ever happens.
  const cleared = Math.max(0, tutorialsCleared);
  return cleared < total ? { step: cleared + 1, total } : null;
}
