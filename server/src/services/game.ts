/**
 * Game actions against the database. Every action that changes a player runs
 * in one transaction holding a row lock on that player, so simultaneous
 * requests (rapid taps) run one after another and can never double-spend.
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
  type Levels,
} from "./economy.js";
import { ensurePlayerRows, type Db } from "./players.js";

interface Snapshot {
  lastCollectedAt: Date;
  resources: Amounts;
  levels: Levels;
}

async function loadSnapshot(db: Db, playerId: string, lock: boolean): Promise<Snapshot> {
  if (lock) await db.$queryRaw`SELECT id FROM "Player" WHERE id = ${playerId} FOR UPDATE`;
  const player = await db.player.findUniqueOrThrow({
    where: { id: playerId },
    include: { resources: true, upgrades: true },
  });

  const resources = zeroAmounts();
  for (const r of player.resources) {
    if ((RESOURCE_KEYS as string[]).includes(r.key)) resources[r.key as ResourceKey] = r.amount;
  }
  const levels = Object.fromEntries(UPGRADE_KEYS.map((k) => [k, 0])) as Levels;
  for (const u of player.upgrades) {
    if (Object.hasOwn(UPGRADES, u.key)) levels[u.key as UpgradeKey] = u.level;
  }
  return { lastCollectedAt: player.lastCollectedAt, resources, levels };
}

const str = (amounts: Amounts) =>
  Object.fromEntries(RESOURCE_KEYS.map((k) => [k, amounts[k].toString()]));

/** The full state the Unity client renders from. */
function buildState(snap: Snapshot, now: Date) {
  const income = incomePerSecond(snap.levels);
  const cap = offlineCapSeconds(snap.levels);
  const pending = computeEarnings(snap.lastCollectedAt, now, income, cap);

  return {
    serverTime: now.toISOString(),
    lastCollectedAt: snap.lastCollectedAt.toISOString(),
    resources: str(snap.resources),
    incomePerSecond: str(income),
    offlineCapSeconds: cap,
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
        canAfford: cost !== null && snap.resources[def.costResource] >= cost,
      };
    }),
  };
}

export type GameState = ReturnType<typeof buildState>;

/** Adds pending earnings to the snapshot and saves them. Caller must hold the lock. */
async function collectLocked(db: Db, playerId: string, snap: Snapshot, now: Date) {
  const earnings = computeEarnings(
    snap.lastCollectedAt,
    now,
    incomePerSecond(snap.levels),
    offlineCapSeconds(snap.levels),
  );

  for (const key of RESOURCE_KEYS) {
    const amount = earnings.amounts[key];
    if (amount === 0n) continue;
    await db.playerResource.update({
      where: { playerId_key: { playerId, key } },
      data: { amount: { increment: amount } },
    });
    snap.resources[key] += amount;
  }
  await db.player.update({
    where: { id: playerId },
    data: { lastCollectedAt: earnings.nextCollectedAt },
  });
  snap.lastCollectedAt = earnings.nextCollectedAt;
  return earnings;
}

export async function getState(prisma: PrismaClient, playerId: string, now = new Date()) {
  await ensurePlayerRows(prisma, playerId);
  return buildState(await loadSnapshot(prisma, playerId, false), now);
}

export async function collect(prisma: PrismaClient, playerId: string, now = new Date()) {
  await ensurePlayerRows(prisma, playerId);
  return prisma.$transaction(async (tx) => {
    const snap = await loadSnapshot(tx, playerId, true);
    const earnings = await collectLocked(tx, playerId, snap, now);
    return {
      earned: {
        seconds: earnings.seconds,
        capped: earnings.capped,
        amounts: str(earnings.amounts),
      },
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
    // Collect first, so gold earned up to this moment can pay for the upgrade.
    // If the purchase then fails, the whole transaction rolls back, collect included.
    await collectLocked(tx, playerId, snap, now);

    const level = snap.levels[upgradeKey];
    const cost = upgradeCost(def, level);
    if (cost === null) {
      throw new ApiError(409, "MAX_LEVEL", `${def.name} is already at its maximum level`);
    }
    if (snap.resources[def.costResource] < cost) {
      throw new ApiError(
        409,
        "INSUFFICIENT_FUNDS",
        `${def.name} costs ${cost} ${def.costResource}; you have ${snap.resources[def.costResource]}`,
      );
    }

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
