import { describe, expect, it } from "vitest";
import { COMBAT } from "../src/config/combat.js";
import { RARITIES } from "../src/config/items.js";
import {
  autoAdvance,
  enemiesFor,
  fight,
  heroStats,
  isBossStage,
  itemSellValue,
  itemUpgradeCost,
  rollLoot,
  slotFor,
  type ItemLike,
  type Rng,
} from "../src/services/combat.js";

/** Returns the given numbers in order, then repeats the last one. */
const seq = (...values: number[]): Rng => {
  let i = 0;
  return () => values[Math.min(i++, values.length - 1)]!;
};

const at = (seconds: number) => new Date(Date.UTC(2026, 0, 1) + seconds * 1000);
const strong = { attack: 1e9, health: 1e9 };

describe("stages and fights", () => {
  it("has waves on normal stages and a single boss every bossEvery stages", () => {
    expect(enemiesFor(1)).toHaveLength(COMBAT.wavesPerStage);
    expect(isBossStage(COMBAT.bossEvery)).toBe(true);
    const [boss, ...rest] = enemiesFor(COMBAT.bossEvery);
    expect(rest).toHaveLength(0);
    expect(boss!.health).toBeGreaterThan(enemiesFor(COMBAT.bossEvery - 1)[0]!.health);
  });

  it("lets the hero strike first and carries health across waves", () => {
    const enemies = [
      { name: "a", attack: 3, health: 10 },
      { name: "b", attack: 3, health: 10 },
    ];
    const { won, attacks } = fight({ attack: 5, health: 10 }, enemies);
    expect(won).toBe(true);
    expect(attacks[0]).toMatchObject({ by: "hero", enemyHealth: 5, heroHealth: 10 });
    // Wave a: hit, hit back, kill. Wave b starts at 7 health.
    expect(attacks.find((a) => a.wave === 1)).toMatchObject({ heroHealth: 7 });
    expect(attacks.at(-1)).toMatchObject({ wave: 1, by: "hero", enemyHealth: 0, heroHealth: 4 });
  });

  it("loses when the hero dies or the fight never ends", () => {
    expect(fight({ attack: 1, health: 5 }, [{ name: "x", attack: 10, health: 50 }]).won).toBe(
      false,
    );
    const stalemate = fight({ attack: 0, health: 10 }, [{ name: "x", attack: 0, health: 10 }]);
    expect(stalemate.won).toBe(false);
    expect(stalemate.attacks.length).toBe(COMBAT.maxAttacks);
  });
});

describe("autoAdvance", () => {
  const step = COMBAT.secondsPerStage;

  it("clears one stage per secondsPerStage and keeps the leftover time", () => {
    const r = autoAdvance(0, at(0), at(step * 3 + 5), strong);
    expect(r.cleared).toEqual([1, 2, 3]);
    expect(r.status).toBe("advancing");
    expect(r.combatAt).toEqual(at(step * 3));
  });

  it("stops before a boss and throws away the waiting time", () => {
    const r = autoAdvance(0, at(0), at(step * 100), strong);
    expect(r.stage).toBe(COMBAT.bossEvery - 1);
    expect(r.status).toBe("boss");
    expect(r.combatAt).toEqual(at(step * 100));
  });

  it("stalls on a stage the hero would lose", () => {
    const r = autoAdvance(0, at(0), at(step * 5), { attack: 1, health: 1 });
    expect(r.cleared).toEqual([]);
    expect(r.status).toBe("stuck");
    expect(r.combatAt).toEqual(at(step * 5));
  });

  it("does nothing if the clock goes backwards", () => {
    const r = autoAdvance(3, at(100), at(0), strong);
    expect(r).toMatchObject({ stage: 3, cleared: [], combatAt: at(100) });
  });
});

describe("loot and gear", () => {
  it("drops on normal stages only below dropChance; bosses always drop", () => {
    expect(rollLoot(1, seq(COMBAT.dropChance))).toBeNull();
    expect(rollLoot(1, seq(0))).not.toBeNull();
    expect(rollLoot(COMBAT.bossEvery, seq(0.99))).not.toBeNull();
  });

  it("rolls power inside the rarity's range, scaled by stage", () => {
    // drop, item 0 (a weapon, base 5), rarity roll 0 → common, stat roll at min then max
    const low = rollLoot(0, seq(0, 0, 0, 0))!;
    const high = rollLoot(0, seq(0, 0, 0, 0.999999))!;
    expect(low).toMatchObject({ key: "minersPick", rarity: "common", power: 4 });
    expect(high.power).toBe(5);
    const legendary = rollLoot(0, seq(0, 0, 0.999999, 0))!;
    expect(legendary.rarity).toBe("legendary");
    expect(legendary.power).toBe(Math.round(5 * RARITIES.legendary.minRoll));
    expect(rollLoot(20, seq(0, 0, 0, 0))!.power).toBeGreaterThan(low.power);
  });

  it("adds equipped items to the hero's stats, with levels", () => {
    const pick: ItemLike = { key: "minersPick", rarity: "common", power: 10, level: 5 };
    const apron: ItemLike = { key: "leatherApron", rarity: "common", power: 50, level: 0 };
    expect(heroStats([pick, apron])).toEqual({
      attack: COMBAT.hero.attack + 15,
      health: COMBAT.hero.health + 50,
    });
  });

  it("stops upgrades at the rarity's max level", () => {
    const item: ItemLike = { key: "copperBand", rarity: "common", power: 10, level: 0 };
    expect(itemUpgradeCost(item)).toBe(50n);
    expect(itemUpgradeCost({ ...item, level: RARITIES.common.maxLevel })).toBeNull();
  });

  it("sells for a base price plus half the gold spent on upgrades", () => {
    const item: ItemLike = { key: "copperBand", rarity: "common", power: 10, level: 0 };
    expect(itemSellValue(item)).toBe(20n);
    // Levels 0→1 and 1→2 cost 50 + 60 = 110 gold; half comes back.
    expect(itemSellValue({ ...item, level: 2 })).toBe(20n + 55n);
  });

  it("fills a free ring slot, then replaces the weaker ring", () => {
    const ring = (power: number): ItemLike => ({
      key: "copperBand",
      rarity: "common",
      power,
      level: 0,
    });
    expect(slotFor("copperBand", {})).toBe("ring1");
    expect(slotFor("quartzRing", { ring1: ring(5) })).toBe("ring2");
    expect(slotFor("quartzRing", { ring1: ring(9), ring2: ring(3) })).toBe("ring2");
  });
});
