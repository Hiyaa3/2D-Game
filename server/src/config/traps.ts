/**
 * Dungeon traps (PHASE6.md §4). Levels raise damage per hit only:
 * damage(level) = floor(baseDamage × damageGrowth^(level − 1)).
 *
 * `enabled` marks the types the raid simulation supports so far; later
 * slices flip it on as the simulation learns each trap.
 */
export interface TrapDefinition {
  name: string;
  kind: "contact" | "projectile";
  baseDamage: number;
  damageGrowth: number;
  enabled: boolean;
}

const GROWTH = 1.12;

export const TRAPS = {
  rebarSpikes: {
    name: "Rebar Spikes",
    kind: "contact",
    baseDamage: 20,
    damageGrowth: GROWTH,
    enabled: true,
  },
  oreStamper: {
    name: "Ore Stamper",
    kind: "contact",
    baseDamage: 20,
    damageGrowth: GROWTH,
    enabled: true,
  },
  cartSaw: {
    name: "Cart Saw",
    kind: "contact",
    baseDamage: 20,
    damageGrowth: GROWTH,
    enabled: false,
  },
  steamVent: {
    name: "Steam Vent",
    kind: "contact",
    baseDamage: 20,
    damageGrowth: GROWTH,
    enabled: true,
  },
  crumblePlank: {
    name: "Crumble Plank",
    kind: "contact",
    baseDamage: 20,
    damageGrowth: GROWTH,
    enabled: false,
  },
  rivetGun: {
    name: "Rivet Gun",
    kind: "projectile",
    baseDamage: 12,
    damageGrowth: GROWTH,
    enabled: true,
  },
  tripleNailer: {
    name: "Triple Nailer",
    kind: "projectile",
    baseDamage: 10,
    damageGrowth: GROWTH,
    enabled: true,
  },
  ricochetOrb: {
    name: "Ricochet Orb",
    kind: "projectile",
    baseDamage: 18,
    damageGrowth: GROWTH,
    enabled: false,
  },
  seekerLamp: {
    name: "Seeker Lamp",
    kind: "projectile",
    baseDamage: 25,
    damageGrowth: GROWTH,
    enabled: false,
  },
  oreDropper: {
    name: "Ore Dropper",
    kind: "projectile",
    baseDamage: 22,
    damageGrowth: GROWTH,
    enabled: false,
  },
} as const satisfies Record<string, TrapDefinition>;

export type TrapKey = keyof typeof TRAPS;

export const TRAP_KEYS = Object.keys(TRAPS) as TrapKey[];

export const isTrapKey = (key: string): key is TrapKey => Object.hasOwn(TRAPS, key);

/** Damage per hit is capped here so it stays a safe int32 for the simulation. */
export const MAX_TRAP_DAMAGE = 1_000_000_000;

/** Damage per hit of a trap at `level` (1 or higher), at most MAX_TRAP_DAMAGE. */
export function trapDamage(key: TrapKey, level: number): number {
  const def: TrapDefinition = TRAPS[key];
  const raw = Math.floor(def.baseDamage * Math.pow(def.damageGrowth, Math.max(1, level) - 1));
  return Number.isFinite(raw) ? Math.min(MAX_TRAP_DAMAGE, raw) : MAX_TRAP_DAMAGE;
}
