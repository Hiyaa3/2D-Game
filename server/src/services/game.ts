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
 */
import type { PrismaClient } from "@prisma/client";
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
import { ensurePlayerRows, type Db } from "./players.js";

interface Snapshot {
  lastCollectedAt: Date;
  storedSeconds: number;
  /** Banked (spendable). */
  resources: Amounts;
  /** Uncollected, already locked in. */
  stored: Amounts;
  levels: Levels;
}

async function loadSnapshot(db: Db, playerId: string, lock: boolean): Promise<Snapshot> {
  if (lock) await db.$queryRaw`SELECT id FROM "Player" WHERE id = ${playerId} FOR UPDATE`;
  const player = await db.player.findUniqueOrThrow({
    where: { id: playerId },
    include: { resources: true, upgrades: true },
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
  };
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

/** The full state the Unity client renders from. */
function buildState(snap: Snapshot, now: Date) {
  const pending = pendingOf(snap, now);

  return {
    serverTime: now.toISOString(),
    lastCollectedAt: snap.lastCollectedAt.toISOString(),
    resources: str(snap.resources),
    incomePerSecond: str(incomePerSecond(snap.levels)),
    offlineCapSeconds: offlineCapSeconds(snap.levels),
    pending: { seconds: pending.seconds, capped: pending.capped, amounts: str(pending.amounts) },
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

export async function getState(prisma: PrismaClient, playerId: string, now = new Date()) {
  await ensurePlayerRows(prisma, playerId);
  return buildState(await loadSnapshot(prisma, playerId, false), now);
}

export async function collect(prisma: PrismaClient, playerId: string, now = new Date()) {
  await ensurePlayerRows(prisma, playerId);
  return prisma.$transaction(async (tx) => {
    const snap = await loadSnapshot(tx, playerId, true);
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
) {
  if (!Object.hasOwn(UPGRADES, key)) {
    throw new ApiError(400, "UNKNOWN_UPGRADE", `No upgrade called "${key}"`);
  }
  const upgradeKey = key as UpgradeKey;
  const def: UpgradeDefinition = UPGRADES[upgradeKey];

  await ensurePlayerRows(prisma, playerId);
  return prisma.$transaction(async (tx) => {
    const snap = await loadSnapshot(tx, playerId, true);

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
