/**
 * Pure combat and gear math: no database, no clock. Randomness comes in as
 * an `Rng` so tests can fix it. Everything here is unit-tested.
 */
import { COMBAT } from "../config/combat.js";
import {
  ITEMS,
  ITEM_KEYS,
  ITEM_TYPES,
  ITEM_UPGRADE,
  RARITIES,
  RARITY_KEYS,
  SLOTS,
  SLOT_KEYS,
  type ItemKey,
  type RarityKey,
  type SlotKey,
  type StatKey,
} from "../config/items.js";

/** Returns a number in [0, 1). */
export type Rng = () => number;

export type Stats = Record<StatKey, number>;
export interface Fighter extends Stats {
  name: string;
}

export interface ItemLike {
  key: ItemKey;
  rarity: RarityKey;
  /** Stat at level 0, fixed when the item dropped. */
  power: number;
  level: number;
}

const growth = (stage: number) => Math.pow(COMBAT.stageGrowth, stage);

export const isBossStage = (stage: number) => stage > 0 && stage % COMBAT.bossEvery === 0;

/** The enemies of a stage, one per wave. A boss stage is a single boss. */
export function enemiesFor(stage: number): Fighter[] {
  const g = growth(stage);
  if (isBossStage(stage)) {
    const index = (stage / COMBAT.bossEvery - 1) % COMBAT.bossNames.length;
    return [
      {
        name: COMBAT.bossNames[index]!,
        attack: Math.floor(COMBAT.enemy.attack * COMBAT.boss.attackMult * g),
        health: Math.floor(COMBAT.enemy.health * COMBAT.boss.healthMult * g),
      },
    ];
  }
  return Array.from({ length: COMBAT.wavesPerStage }, (_, wave) => ({
    name: COMBAT.enemyNames[(stage + wave) % COMBAT.enemyNames.length]!,
    attack: Math.floor(COMBAT.enemy.attack * g),
    health: Math.floor(COMBAT.enemy.health * g),
  }));
}

export interface Attack {
  wave: number;
  by: "hero" | "enemy";
  damage: number;
  heroHealth: number;
  enemyHealth: number;
}

/**
 * Hero against each enemy in turn; the hero strikes first and keeps the
 * health left over between waves. Fully deterministic.
 */
export function fight(hero: Stats, enemies: Fighter[]): { won: boolean; attacks: Attack[] } {
  const attacks: Attack[] = [];
  let heroHealth = hero.health;
  for (let wave = 0; wave < enemies.length; wave++) {
    const enemy = enemies[wave]!;
    let enemyHealth = enemy.health;
    for (;;) {
      if (attacks.length >= COMBAT.maxAttacks) return { won: false, attacks };
      enemyHealth = Math.max(0, enemyHealth - hero.attack);
      attacks.push({ wave, by: "hero", damage: hero.attack, heroHealth, enemyHealth });
      if (enemyHealth === 0) break;
      heroHealth = Math.max(0, heroHealth - enemy.attack);
      attacks.push({ wave, by: "enemy", damage: enemy.attack, heroHealth, enemyHealth });
      if (heroHealth === 0) return { won: false, attacks };
    }
  }
  return { won: true, attacks };
}

export const canClear = (hero: Stats, stage: number) => fight(hero, enemiesFor(stage)).won;

export type CombatStatus = "advancing" | "boss" | "stuck";

/** What happens with the stage after `stage` (the highest one cleared). */
export function statusAfter(stage: number, hero: Stats): CombatStatus {
  const next = stage + 1;
  if (isBossStage(next)) return "boss";
  return canClear(hero, next) ? "advancing" : "stuck";
}

/**
 * Auto-push: one normal stage per `secondsPerStage` since `combatAt`, until a
 * boss or a stage the hero would lose. Time spent blocked is not banked, so
 * getting stronger later never clears stages retroactively.
 */
export function autoAdvance(stage: number, combatAt: Date, now: Date, hero: Stats) {
  const stepMs = COMBAT.secondsPerStage * 1000;
  let steps = Math.floor((now.getTime() - combatAt.getTime()) / stepMs);
  const cleared: number[] = [];
  let status = statusAfter(stage, hero);
  while (steps > 0 && status === "advancing") {
    stage += 1;
    cleared.push(stage);
    steps -= 1;
    status = statusAfter(stage, hero);
  }
  const nextCombatAt =
    status === "advancing" ? new Date(combatAt.getTime() + cleared.length * stepMs) : now;
  return { stage, combatAt: nextCombatAt, cleared, status };
}

export function goldFor(stage: number): bigint {
  const base = Math.floor(COMBAT.goldPerStage * growth(stage));
  return BigInt(isBossStage(stage) ? base * COMBAT.bossGoldMult : base);
}

/** A random drop for clearing `stage`, or null. Bosses always drop. */
export function rollLoot(stage: number, rng: Rng): Omit<ItemLike, "level"> | null {
  if (!isBossStage(stage) && rng() >= COMBAT.dropChance) return null;
  const key = ITEM_KEYS[Math.floor(rng() * ITEM_KEYS.length)]!;

  const totalWeight = RARITY_KEYS.reduce((sum, r) => sum + RARITIES[r].weight, 0);
  let pick = rng() * totalWeight;
  let rarity = RARITY_KEYS[0]!;
  for (const r of RARITY_KEYS) {
    rarity = r;
    pick -= RARITIES[r].weight;
    if (pick < 0) break;
  }

  const { minRoll, maxRoll } = RARITIES[rarity];
  const roll = minRoll + rng() * (maxRoll - minRoll);
  const power = Math.max(1, Math.round(ITEM_TYPES[ITEMS[key].type].base * roll * growth(stage)));
  return { key, rarity, power };
}

export const statOf = (key: ItemKey): StatKey => ITEM_TYPES[ITEMS[key].type].stat;

export const itemValue = (item: ItemLike) =>
  Math.floor(item.power * (1 + ITEM_UPGRADE.bonusPerLevel * item.level));

const levelCost = (power: number, level: number) =>
  Math.floor(power * ITEM_UPGRADE.costPerPower * Math.pow(ITEM_UPGRADE.costGrowth, level));

/** Gold to level the item up once, or null at its rarity's max level. */
export function itemUpgradeCost(item: ItemLike): bigint | null {
  if (item.level >= RARITIES[item.rarity].maxLevel) return null;
  const raw = levelCost(item.power, item.level);
  return Number.isFinite(raw) ? BigInt(raw) : null;
}

/** Base price plus a share of the gold spent upgrading the item. */
export function itemSellValue(item: ItemLike): bigint {
  let spent = 0;
  for (let level = 0; level < item.level; level++) spent += levelCost(item.power, level);
  return BigInt(
    Math.floor(item.power * ITEM_UPGRADE.sellPerPower + spent * ITEM_UPGRADE.upgradeRefund),
  );
}

export function heroStats(equipped: ItemLike[]): Stats {
  const stats: Stats = { ...COMBAT.hero };
  for (const item of equipped) stats[statOf(item.key)] += itemValue(item);
  return stats;
}

/** The slot an item goes into: a free matching slot, else the weakest matching one. */
export function slotFor(key: ItemKey, equipped: Partial<Record<SlotKey, ItemLike>>): SlotKey {
  const matching = SLOT_KEYS.filter((s) => SLOTS[s].type === ITEMS[key].type);
  const free = matching.find((s) => !equipped[s]);
  if (free) return free;
  return matching.reduce((weakest, s) =>
    itemValue(equipped[s]!) < itemValue(equipped[weakest]!) ? s : weakest,
  );
}
