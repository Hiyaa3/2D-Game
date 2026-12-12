/**
 * Every resource in the game. Add an entry here to add a new resource;
 * no database migration is needed.
 */
export const RESOURCES = {
  gold: { name: "Gold", startingAmount: 0n },
  gems: { name: "Gems", startingAmount: 10n },
} as const satisfies Record<string, { name: string; startingAmount: bigint }>;

export type ResourceKey = keyof typeof RESOURCES;

export const RESOURCE_KEYS = Object.keys(RESOURCES) as ResourceKey[];
