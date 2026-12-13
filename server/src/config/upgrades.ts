import type { ResourceKey } from "./resources.js";

/** How long idle earnings build up while away, before any Vault levels. */
export const BASE_OFFLINE_CAP_SECONDS = 8 * 60 * 60;

export type UpgradeEffect =
  /** Adds `perLevel` of `resource` per second for each level. */
  | { type: "incomePerSecond"; resource: ResourceKey; perLevel: number }
  /** Adds `perLevel` seconds to the offline earnings cap for each level. */
  | { type: "offlineCapSeconds"; perLevel: number };

export interface UpgradeDefinition {
  name: string;
  description: string;
  costResource: ResourceKey;
  /** Cost to buy the next level from level L is floor(baseCost × costGrowth^L). */
  baseCost: number;
  costGrowth: number;
  /** Level a new player starts at. */
  startingLevel: number;
  /** null means no limit. */
  maxLevel: number | null;
  effect: UpgradeEffect;
}

/**
 * Every upgrade in the game. Add an entry here to add a new upgrade;
 * no database migration is needed.
 */
export const UPGRADES = {
  goldMine: {
    name: "Gold Mine",
    description: "+1 gold per second per level",
    costResource: "gold",
    baseCost: 10,
    costGrowth: 1.15,
    startingLevel: 1,
    maxLevel: null,
    effect: { type: "incomePerSecond", resource: "gold", perLevel: 1 },
  },
  vault: {
    name: "Vault",
    description: "+30 minutes of offline earnings per level",
    costResource: "gold",
    baseCost: 100,
    costGrowth: 1.5,
    startingLevel: 0,
    maxLevel: 20,
    effect: { type: "offlineCapSeconds", perLevel: 30 * 60 },
  },
} as const satisfies Record<string, UpgradeDefinition>;

export type UpgradeKey = keyof typeof UPGRADES;

export const UPGRADE_KEYS = Object.keys(UPGRADES) as UpgradeKey[];

export function isUpgradeKey(key: string): key is UpgradeKey {
  return Object.hasOwn(UPGRADES, key);
}
