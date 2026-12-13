/**
 * Stage progression and combat numbers. Tune balance here.
 *
 * Normal stages clear automatically over time while the hero would win them.
 * Every `bossEvery`-th stage is a boss checkpoint: progress stops until the
 * player fights it (POST /combat/boss).
 */
export const COMBAT = {
  /** Seconds of auto-push per normal stage. */
  secondsPerStage: 20,
  bossEvery: 10,
  wavesPerStage: 3,
  /** Enemy stats, gold rewards and dropped item power grow by this factor per stage. */
  stageGrowth: 1.07,
  hero: { attack: 10, health: 100 },
  /** Stats of one normal enemy at stage 0, before growth. */
  enemy: { attack: 4, health: 30 },
  /** A boss is one enemy with these multipliers (no waves). */
  boss: { attackMult: 2, healthMult: 6 },
  /** Gold for clearing stage s: floor(goldPerStage × stageGrowth^s), × bossGoldMult for bosses. */
  goldPerStage: 20,
  bossGoldMult: 10,
  /** Chance a normal stage drops an item. Bosses always drop one. */
  dropChance: 0.35,
  /** A fight that runs longer than this many attacks is a loss. */
  maxAttacks: 1000,
  enemyNames: ["Cave Rat", "Tunnel Crawler", "Rock Mite", "Dust Bat"],
  bossNames: ["Deep Warden", "Slag Golem", "Ore Wyrm"],
} as const;
