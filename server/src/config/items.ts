/**
 * Gear. Add an item, rarity or slot here; no database migration is needed.
 */

export const STATS = { attack: "Attack", health: "Health" } as const;
export type StatKey = keyof typeof STATS;

/** `base` is the stat an average roll gives at stage 0. */
export const ITEM_TYPES = {
  weapon: { name: "Weapon", stat: "attack", base: 5 },
  armor: { name: "Armor", stat: "health", base: 40 },
  ring: { name: "Ring", stat: "attack", base: 3 },
  accessory: { name: "Accessory", stat: "health", base: 25 },
} as const satisfies Record<string, { name: string; stat: StatKey; base: number }>;
export type ItemTypeKey = keyof typeof ITEM_TYPES;

/** Equipment slots, in display order. Each holds one item of `type`. */
export const SLOTS = {
  weapon: { name: "Weapon", type: "weapon" },
  armor: { name: "Armor", type: "armor" },
  ring1: { name: "Ring", type: "ring" },
  ring2: { name: "Ring", type: "ring" },
  accessory1: { name: "Accessory", type: "accessory" },
  accessory2: { name: "Accessory", type: "accessory" },
} as const satisfies Record<string, { name: string; type: ItemTypeKey }>;
export type SlotKey = keyof typeof SLOTS;
export const SLOT_KEYS = Object.keys(SLOTS) as SlotKey[];

/**
 * A dropped item's power is base × roll × stageGrowth^stage, with roll picked
 * evenly between minRoll and maxRoll. `weight` is the relative drop chance.
 */
export const RARITIES = {
  common: { name: "Common", weight: 70, minRoll: 0.8, maxRoll: 1.0, maxLevel: 10 },
  rare: { name: "Rare", weight: 22, minRoll: 1.1, maxRoll: 1.4, maxLevel: 20 },
  epic: { name: "Epic", weight: 7, minRoll: 1.5, maxRoll: 1.9, maxLevel: 30 },
  legendary: { name: "Legendary", weight: 1, minRoll: 2.0, maxRoll: 2.6, maxLevel: 40 },
} as const satisfies Record<
  string,
  { name: string; weight: number; minRoll: number; maxRoll: number; maxLevel: number }
>;
export type RarityKey = keyof typeof RARITIES;
export const RARITY_KEYS = Object.keys(RARITIES) as RarityKey[];

export const ITEMS = {
  minersPick: { name: "Miner's Pick", type: "weapon" },
  oreHammer: { name: "Ore Hammer", type: "weapon" },
  leatherApron: { name: "Leather Apron", type: "armor" },
  ironboundVest: { name: "Ironbound Vest", type: "armor" },
  copperBand: { name: "Copper Band", type: "ring" },
  quartzRing: { name: "Quartz Ring", type: "ring" },
  lanternCharm: { name: "Lantern Charm", type: "accessory" },
  canaryWhistle: { name: "Canary Whistle", type: "accessory" },
} as const satisfies Record<string, { name: string; type: ItemTypeKey }>;
export type ItemKey = keyof typeof ITEMS;
export const ITEM_KEYS = Object.keys(ITEMS) as ItemKey[];

/**
 * Leveling an item with gold. Stat = floor(power × (1 + bonusPerLevel × level)).
 * Cost of the next level = floor(power × costPerPower × costGrowth^level).
 * Selling gives floor(power × sellPerPower) gold, plus upgradeRefund of the
 * gold spent leveling the item, so upgraded items sell for more.
 */
export const ITEM_UPGRADE = {
  costResource: "gold",
  bonusPerLevel: 0.1,
  costPerPower: 5,
  costGrowth: 1.2,
  sellPerPower: 2,
  upgradeRefund: 0.5,
} as const;
