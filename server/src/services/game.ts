/**
 * Game actions against the database. Every action that changes a player runs
 * in one transaction holding a row lock on that player, so simultaneous
 * requests (rapid taps) run one after another and can never double-spend.
 *
 * Idle production has three stages:
 *   produced (computed from the clock) → stored (uncollected) → banked (spendable)
 * Only banked resources can be spent. A purchase moves produced → stored at
 * the old rate, so a new upgrade never pays out retroactively. Collect moves
 * everything into banked.
 *
 * Combat: normal stages clear automatically over time (auto-push) and bosses
 * are fought on request. Every action, including GET /state, first settles
 * auto-push under the lock, so it always works from the current stage.
 *
 * Raids: the same settle step regenerates torches and expires a raid that ran
 * past its deadline (src/services/raidActions.ts has the raid endpoints).
 */
import { randomInt } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import { COMBAT } from "../config/combat.js";
import { RAIDS, tutorialProgress } from "../config/raids.js";
import {
  ITEMS,
  ITEM_TYPES,
  ITEM_UPGRADE,
  RARITIES,
  SLOTS,
  SLOT_KEYS,
  STATS,
  type ItemKey,
  type RarityKey,
  type SlotKey,
} from "../config/items.js";
import { RESOURCE_KEYS, type ResourceKey } from "../config/resources.js";
import {
  UPGRADES,
  UPGRADE_KEYS,
  type UpgradeDefinition,
  type UpgradeKey,
} from "../config/upgrades.js";
import { ApiError } from "../lib/errors.js";
import {
  computeEarnings,
  incomePerSecond,
  offlineCapSeconds,
  upgradeCost,
  zeroAmounts,
  type Amounts,
  type Earnings,
  type Levels,
} from "./economy.js";
import {
  autoAdvance,
  enemiesFor,
  fight,
  goldFor,
  heroStats,
  itemSellValue,
  itemUpgradeCost,
  itemValue,
  rollLoot,
  slotFor,
  statOf,
  statusAfter,
  type ItemLike,
  type Rng,
} from "./combat.js";
import { ensurePlayerRows, type Db } from "./players.js";
import { nextTorchAt, settleTorches } from "./raids.js";

/** Server-side randomness for loot. */
const serverRng: Rng = () => randomInt(0, 2 ** 48 - 1) / 2 ** 48;

interface Item extends ItemLike {
  id: string;
  slot: SlotKey | null;
}

export interface Snapshot {
  lastCollectedAt: Date;
  storedSeconds: number;
  /** Banked (spendable). */
  resources: Amounts;
  /** Uncollected, already locked in. */
  stored: Amounts;
  levels: Levels;
  /** Highest stage cleared. */
  stage: number;
  combatAt: Date;
  items: Item[];
  /** Torch regeneration clock (the torch count itself is resources.torches). */
  torchesAt: Date;
  dungeonNumber: number;
  /** Tutorial raids cleared so far (RAIDS.npc.tutorialKeys). */
  tutorialsCleared: number;
  /** The player's unexpired active raid, if any. */
  activeRaidId: string | null;
}

async function loadSnapshot(db: Db, playerId: string): Promise<Snapshot> {
  await db.$queryRaw`SELECT id FROM "Player" WHERE id = ${playerId} FOR UPDATE`;
  const player = await db.player.findUniqueOrThrow({
    where: { id: playerId },
    include: { resources: true, upgrades: true, items: { orderBy: { createdAt: "desc" } } },
  });

  const resources = zeroAmounts();
  const stored = zeroAmounts();
  for (const r of player.resources) {
    if ((RESOURCE_KEYS as string[]).includes(r.key)) {
      resources[r.key as ResourceKey] = r.amount;
      stored[r.key as ResourceKey] = r.stored;
    }
  }
  const levels = Object.fromEntries(UPGRADE_KEYS.map((k) => [k, 0])) as Levels;
  for (const u of player.upgrades) {
    if (Object.hasOwn(UPGRADES, u.key)) levels[u.key as UpgradeKey] = u.level;
  }
  return {
    lastCollectedAt: player.lastCollectedAt,
    storedSeconds: player.storedSeconds,
    resources,
    stored,
    levels,
    stage: player.stage,
    combatAt: player.combatAt,
    torchesAt: player.torchesAt,
    dungeonNumber: player.dungeonNumber,
    tutorialsCleared: player.tutorialsCleared,
    activeRaidId: null,
    // Items whose key, rarity or slot left the config are ignored, not deleted.
    items: player.items
      .filter((i) => Object.hasOwn(ITEMS, i.key) && Object.hasOwn(RARITIES, i.rarity))
      .map((i) => ({
        id: i.id,
        key: i.key as ItemKey,
        rarity: i.rarity as RarityKey,
        power: i.power,
        level: i.level,
        slot: i.slot !== null && Object.hasOwn(SLOTS, i.slot) ? (i.slot as SlotKey) : null,
      })),
  };
}

export const equippedOf = (snap: Snapshot) => snap.items.filter((i) => i.slot !== null);

function itemJson(item: Item, snap: Snapshot) {
  const cost = itemUpgradeCost(item);
  const stat = statOf(item.key);
  return {
    id: item.id,
    key: item.key,
    name: ITEMS[item.key].name,
    type: ITEMS[item.key].type,
    typeName: ITEM_TYPES[ITEMS[item.key].type].name,
    rarity: item.rarity,
    rarityName: RARITIES[item.rarity].name,
    stat,
    statName: STATS[stat],
    value: itemValue(item),
    level: item.level,
    maxLevel: RARITIES[item.rarity].maxLevel,
    slot: item.slot,
    upgradeCost:
      cost === null ? null : { resource: ITEM_UPGRADE.costResource, amount: cost.toString() },
    canAfford: cost !== null && snap.resources[ITEM_UPGRADE.costResource] >= cost,
    sellValue: { resource: ITEM_UPGRADE.costResource, amount: itemSellValue(item).toString() },
  };
}

/** Adds a dropped item to the player's bag. */
async function giveItem(db: Db, playerId: string, snap: Snapshot, drop: Omit<ItemLike, "level">) {
  const row = await db.playerItem.create({ data: { playerId, ...drop } });
  const item: Item = { ...drop, id: row.id, level: 0, slot: null };
  snap.items.unshift(item);
  return item;
}

/** Adds `amount` (may be negative) to a banked resource. Caller must hold the lock. */
export async function addResource(
  db: Db,
  playerId: string,
  snap: Snapshot,
  key: ResourceKey,
  amount: bigint,
) {
  if (amount === 0n) return;
  await db.playerResource.update({
    where: { playerId_key: { playerId, key } },
    data: { amount: { increment: amount } },
  });
  snap.resources[key] += amount;
}

const addGold = (db: Db, playerId: string, snap: Snapshot, amount: bigint) =>
  addResource(db, playerId, snap, "gold", amount);

// A type, not an interface, so it fits Prisma's JSON input type.
export type Defender = {
  name: string;
  defenseLevel: number;
};

/** The defender of a stored raid, as shown in start and finish responses. */
export const defenderOf = (raid: { defenderName: string; defenseLevel: number }): Defender => ({
  name: raid.defenderName,
  defenseLevel: raid.defenseLevel,
});

/**
 * The failed result stored for a raid the server didn't accept: "expired" (ran past
 * its deadline), "late" (finished too long after the run would have ended) or
 * "rejected" (claimed more play time than had passed).
 */
export function failedRaidResult(
  maxHealth: number,
  defender: Defender,
  reason: "expired" | "late" | "rejected",
  endTick: number | null = null,
  checksumMismatchTick: number | null = null,
) {
  return {
    defender,
    outcome: "failed",
    reason,
    tier: "failed",
    pct: 0,
    remainingHealth: null,
    maxHealth,
    endTick,
    rewards: { gold: "0", glimmerite: "0" },
    checksumMismatchTick,
  };
}

/**
 * Regenerates torches up to `now` and expires the player's active raid if it was
 * overdue at `expiryNow`, or was made for another simulation version (the
 * current sim can't replay it). Caller must hold the lock.
 */
async function settleRaidsLocked(
  db: Db,
  playerId: string,
  snap: Snapshot,
  now: Date,
  expiryNow: Date,
) {
  const torches = settleTorches(
    { torches: snap.resources.torches, torchesAt: snap.torchesAt },
    now,
  );
  if (torches.torches !== snap.resources.torches) {
    await addResource(db, playerId, snap, "torches", torches.torches - snap.resources.torches);
  }
  if (torches.torchesAt.getTime() !== snap.torchesAt.getTime()) {
    snap.torchesAt = torches.torchesAt;
    await db.player.update({ where: { id: playerId }, data: { torchesAt: snap.torchesAt } });
  }

  const active = await db.raid.findFirst({
    where: { attackerId: playerId, status: "active" },
    select: {
      id: true,
      expiresAt: true,
      raiderMaxHealth: true,
      simVersion: true,
      defenderName: true,
      defenseLevel: true,
    },
  });
  if (active && (expiryNow > active.expiresAt || active.simVersion < RAIDS.simVersion)) {
    await db.raid.update({
      where: { id: active.id },
      data: {
        status: "expired",
        rewardTier: "failed",
        result: failedRaidResult(active.raiderMaxHealth, defenderOf(active), "expired"),
      },
    });
    snap.activeRaidId = null;
  } else {
    snap.activeRaidId = active?.id ?? null;
  }
}

/**
 * Locks the player, loads it, and applies auto-push progress, torches and raid
 * expiry up to `now`. A raid finish passes its arrival time as `expiryNow`, so a
 * slow replay can't push a run that arrived in time past its deadline.
 */
export async function lockAndSettle(
  db: Db,
  playerId: string,
  now: Date,
  rng: Rng = serverRng,
  expiryNow: Date = now,
): Promise<Snapshot> {
  const snap = await loadSnapshot(db, playerId);
  await settleRaidsLocked(db, playerId, snap, now, expiryNow);
  const advance = autoAdvance(snap.stage, snap.combatAt, now, heroStats(equippedOf(snap)));

  for (const stage of advance.cleared) {
    await addGold(db, playerId, snap, goldFor(stage));
    const drop = rollLoot(stage, rng);
    if (drop) await giveItem(db, playerId, snap, drop);
  }
  if (advance.stage !== snap.stage || advance.combatAt.getTime() !== snap.combatAt.getTime()) {
    snap.stage = advance.stage;
    snap.combatAt = advance.combatAt;
    await db.player.update({
      where: { id: playerId },
      data: { stage: snap.stage, combatAt: snap.combatAt },
    });
  }
  return snap;
}

const str = (amounts: Amounts) =>
  Object.fromEntries(RESOURCE_KEYS.map((k) => [k, amounts[k].toString()]));

function produced(snap: Snapshot, now: Date): Earnings {
  return computeEarnings(
    snap.lastCollectedAt,
    now,
    incomePerSecond(snap.levels),
    offlineCapSeconds(snap.levels),
    snap.storedSeconds,
  );
}

/** Everything uncollected: stored plus newly produced. */
function pendingOf(snap: Snapshot, now: Date) {
  const fresh = produced(snap, now);
  const amounts = zeroAmounts();
  for (const k of RESOURCE_KEYS) amounts[k] = snap.stored[k] + fresh.amounts[k];
  return { seconds: snap.storedSeconds + fresh.seconds, capped: fresh.capped, amounts };
}

function combatJson(snap: Snapshot) {
  const status = statusAfter(snap.stage, heroStats(equippedOf(snap)));
  const nextClearAt =
    status === "advancing"
      ? new Date(snap.combatAt.getTime() + COMBAT.secondsPerStage * 1000).toISOString()
      : null;
  return {
    stage: snap.stage,
    nextStage: snap.stage + 1,
    status,
    bossEvery: COMBAT.bossEvery,
    secondsPerStage: COMBAT.secondsPerStage,
    nextClearAt,
    enemies: enemiesFor(snap.stage + 1),
  };
}

/** The full state the Unity client renders from. */
export function buildState(snap: Snapshot, now: Date) {
  const pending = pendingOf(snap, now);

  return {
    serverTime: now.toISOString(),
    lastCollectedAt: snap.lastCollectedAt.toISOString(),
    resources: str(snap.resources),
    incomePerSecond: str(incomePerSecond(snap.levels)),
    offlineCapSeconds: offlineCapSeconds(snap.levels),
    pending: { seconds: pending.seconds, capped: pending.capped, amounts: str(pending.amounts) },
    hero: heroStats(equippedOf(snap)),
    combat: combatJson(snap),
    slots: SLOT_KEYS.map((key) => ({
      key,
      name: SLOTS[key].name,
      type: SLOTS[key].type,
      itemId: snap.items.find((i) => i.slot === key)?.id ?? null,
    })),
    items: snap.items.map((i) => itemJson(i, snap)),
    upgrades: UPGRADE_KEYS.map((key) => {
      const def: UpgradeDefinition = UPGRADES[key];
      const level = snap.levels[key];
      const cost = upgradeCost(def, level);
      return {
        key,
        name: def.name,
        description: def.description,
        level,
        maxLevel: def.maxLevel,
        nextCost: cost === null ? null : { resource: def.costResource, amount: cost.toString() },
        // Banked only: uncollected gold can't be spent.
        canAfford: cost !== null && snap.resources[def.costResource] >= cost,
      };
    }),
    raids: {
      maxTorches: RAIDS.maxTorches,
      torchRegenSeconds: RAIDS.torchRegenSeconds,
      nextTorchAt:
        nextTorchAt({
          torches: snap.resources.torches,
          torchesAt: snap.torchesAt,
        })?.toISOString() ?? null,
      activeRaidId: snap.activeRaidId,
      tutorial: tutorialProgress(snap.tutorialsCleared),
    },
  };
}

export type GameState = ReturnType<typeof buildState>;

/** Moves newly produced resources into storage at the current rate. Caller must hold the lock. */
async function storeProducedLocked(db: Db, playerId: string, snap: Snapshot, now: Date) {
  const fresh = produced(snap, now);
  for (const key of RESOURCE_KEYS) {
    const amount = fresh.amounts[key];
    if (amount === 0n) continue;
    await db.playerResource.update({
      where: { playerId_key: { playerId, key } },
      data: { stored: { increment: amount } },
    });
    snap.stored[key] += amount;
  }
  snap.storedSeconds += fresh.seconds;
  snap.lastCollectedAt = fresh.nextCollectedAt;
  await db.player.update({
    where: { id: playerId },
    data: { lastCollectedAt: snap.lastCollectedAt, storedSeconds: snap.storedSeconds },
  });
  return fresh;
}

export async function getState(
  prisma: PrismaClient,
  playerId: string,
  now = new Date(),
  rng = serverRng,
) {
  await ensurePlayerRows(prisma, playerId);
  return prisma.$transaction(async (tx) =>
    buildState(await lockAndSettle(tx, playerId, now, rng), now),
  );
}

export async function collect(
  prisma: PrismaClient,
  playerId: string,
  now = new Date(),
  rng = serverRng,
) {
  await ensurePlayerRows(prisma, playerId);
  return prisma.$transaction(async (tx) => {
    const snap = await lockAndSettle(tx, playerId, now, rng);
    const fresh = await storeProducedLocked(tx, playerId, snap, now);
    const seconds = snap.storedSeconds;
    const earned = { ...snap.stored };

    // Bank everything in storage and empty it.
    for (const key of RESOURCE_KEYS) {
      if (earned[key] === 0n) continue;
      await tx.playerResource.update({
        where: { playerId_key: { playerId, key } },
        data: { amount: { increment: earned[key] }, stored: 0n },
      });
      snap.resources[key] += earned[key];
      snap.stored[key] = 0n;
    }
    snap.storedSeconds = 0;
    await tx.player.update({ where: { id: playerId }, data: { storedSeconds: 0 } });

    return {
      earned: { seconds, capped: fresh.capped, amounts: str(earned) },
      state: buildState(snap, now),
    };
  });
}

export async function buyUpgrade(
  prisma: PrismaClient,
  playerId: string,
  key: string,
  now = new Date(),
  rng = serverRng,
) {
  if (!Object.hasOwn(UPGRADES, key)) {
    throw new ApiError(400, "UNKNOWN_UPGRADE", `No upgrade called "${key}"`);
  }
  const upgradeKey = key as UpgradeKey;
  const def: UpgradeDefinition = UPGRADES[upgradeKey];

  await ensurePlayerRows(prisma, playerId);
  return prisma.$transaction(async (tx) => {
    const snap = await lockAndSettle(tx, playerId, now, rng);

    const level = snap.levels[upgradeKey];
    const cost = upgradeCost(def, level);
    if (cost === null) {
      throw new ApiError(409, "MAX_LEVEL", `${def.name} is already at its maximum level`);
    }
    // Only banked resources count: the player must collect first.
    if (snap.resources[def.costResource] < cost) {
      throw new ApiError(
        409,
        "INSUFFICIENT_FUNDS",
        `${def.name} costs ${cost} ${def.costResource}; you have ${snap.resources[def.costResource]} collected`,
      );
    }

    // Lock in production so far at the old rate before the upgrade changes it.
    await storeProducedLocked(tx, playerId, snap, now);

    await tx.playerResource.update({
      where: { playerId_key: { playerId, key: def.costResource } },
      data: { amount: { decrement: cost } },
    });
    await tx.playerUpgrade.update({
      where: { playerId_key: { playerId, key: upgradeKey } },
      data: { level: { increment: 1 } },
    });
    snap.resources[def.costResource] -= cost;
    snap.levels[upgradeKey] += 1;

    return {
      upgrade: { key: upgradeKey, level: snap.levels[upgradeKey], paid: cost.toString() },
      state: buildState(snap, now),
    };
  });
}

/** Fights the boss at the current checkpoint. A loss changes nothing. */
export async function fightBoss(
  prisma: PrismaClient,
  playerId: string,
  now = new Date(),
  rng = serverRng,
) {
  await ensurePlayerRows(prisma, playerId);
  return prisma.$transaction(async (tx) => {
    const snap = await lockAndSettle(tx, playerId, now, rng);
    const stage = snap.stage + 1;
    const hero = heroStats(equippedOf(snap));
    if (statusAfter(snap.stage, hero) !== "boss") {
      throw new ApiError(409, "NOT_AT_BOSS", `Stage ${stage} is not a boss; it clears on its own`);
    }

    const enemies = enemiesFor(stage);
    const result = fight(hero, enemies);
    let gold = 0n;
    let item: Item | null = null;
    if (result.won) {
      gold = goldFor(stage);
      await addGold(tx, playerId, snap, gold);
      const drop = rollLoot(stage, rng);
      if (drop) item = await giveItem(tx, playerId, snap, drop);
      snap.stage = stage;
      snap.combatAt = now;
      await tx.player.update({ where: { id: playerId }, data: { stage, combatAt: now } });
    }

    return {
      fight: { stage, won: result.won, hero, enemies, attacks: result.attacks },
      rewards: {
        gold: gold.toString(),
        item: item === null ? null : itemJson(item, snap),
      },
      state: buildState(snap, now),
    };
  });
}

/** Runs `action` on one of the player's items under the lock, then returns the new state. */
async function withItem(
  prisma: PrismaClient,
  playerId: string,
  itemId: string,
  now: Date,
  rng: Rng,
  action: (tx: Db, snap: Snapshot, item: Item) => Promise<void>,
) {
  await ensurePlayerRows(prisma, playerId);
  return prisma.$transaction(async (tx) => {
    const snap = await lockAndSettle(tx, playerId, now, rng);
    const item = snap.items.find((i) => i.id === itemId);
    if (!item) throw new ApiError(404, "ITEM_NOT_FOUND", "You don't have that item");
    await action(tx, snap, item);
    return { state: buildState(snap, now) };
  });
}

/** Equips an item into a free matching slot, or swaps out the weakest matching one. */
export const equipItem = (
  prisma: PrismaClient,
  playerId: string,
  itemId: string,
  now = new Date(),
  rng = serverRng,
) =>
  withItem(prisma, playerId, itemId, now, rng, async (tx, snap, item) => {
    if (item.slot !== null) return;
    const slot = slotFor(item.key, Object.fromEntries(equippedOf(snap).map((i) => [i.slot, i])));
    const current = snap.items.find((i) => i.slot === slot);
    if (current) {
      await tx.playerItem.update({ where: { id: current.id }, data: { slot: null } });
      current.slot = null;
    }
    await tx.playerItem.update({ where: { id: item.id }, data: { slot } });
    item.slot = slot;
  });

/** Moves an equipped item back to the bag, leaving its slot empty. */
export const unequipItem = (
  prisma: PrismaClient,
  playerId: string,
  itemId: string,
  now = new Date(),
  rng = serverRng,
) =>
  withItem(prisma, playerId, itemId, now, rng, async (tx, _snap, item) => {
    if (item.slot === null) return;
    await tx.playerItem.update({ where: { id: item.id }, data: { slot: null } });
    item.slot = null;
  });

export const upgradeItem = (
  prisma: PrismaClient,
  playerId: string,
  itemId: string,
  now = new Date(),
  rng = serverRng,
) =>
  withItem(prisma, playerId, itemId, now, rng, async (tx, snap, item) => {
    const cost = itemUpgradeCost(item);
    const name = ITEMS[item.key].name;
    if (cost === null)
      throw new ApiError(409, "MAX_LEVEL", `${name} is already at its maximum level`);
    const resource = ITEM_UPGRADE.costResource;
    if (snap.resources[resource] < cost) {
      throw new ApiError(
        409,
        "INSUFFICIENT_FUNDS",
        `Upgrading ${name} costs ${cost} ${resource}; you have ${snap.resources[resource]} collected`,
      );
    }
    await addGold(tx, playerId, snap, -cost);
    await tx.playerItem.update({ where: { id: item.id }, data: { level: { increment: 1 } } });
    item.level += 1;
  });

export const sellItem = (
  prisma: PrismaClient,
  playerId: string,
  itemId: string,
  now = new Date(),
  rng = serverRng,
) =>
  withItem(prisma, playerId, itemId, now, rng, async (tx, snap, item) => {
    if (item.slot !== null) {
      throw new ApiError(409, "ITEM_EQUIPPED", "Equip something else in that slot before selling");
    }
    await tx.playerItem.delete({ where: { id: item.id } });
    snap.items.splice(snap.items.indexOf(item), 1);
    await addGold(tx, playerId, snap, itemSellValue(item));
  });
