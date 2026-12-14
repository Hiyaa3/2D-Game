/**
 * Every resource in the game. Add an entry here to add a new resource;
 * no database migration is needed.
 *
 * Only upgrade effects produce income (src/config/upgrades.ts), so resources
 * like torches and glimmerite are never produced by idle time.
 */
export const RESOURCES = {
  gold: { name: "Gold", startingAmount: 0n },
  gems: { name: "Gems", startingAmount: 10n },
  /** Raid energy: 1 per raid, regenerates over time (src/config/raids.ts). */
  torches: { name: "Torches", startingAmount: 5n },
  /** Dungeon currency, earned from raids. */
  glimmerite: { name: "Glimmerite", startingAmount: 0n },
} as const satisfies Record<string, { name: string; startingAmount: bigint }>;

export type ResourceKey = keyof typeof RESOURCES;

export const RESOURCE_KEYS = Object.keys(RESOURCES) as ResourceKey[];
