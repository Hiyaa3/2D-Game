import { Prisma, type PrismaClient } from "@prisma/client";
import { RESOURCES, RESOURCE_KEYS } from "../config/resources.js";
import { UPGRADES, UPGRADE_KEYS } from "../config/upgrades.js";

export type Db = PrismaClient | Prisma.TransactionClient;

/**
 * Finds the player for a device, or creates one with starting resources and
 * upgrades. Safe to call twice at once for the same device: one request
 * creates, the other finds the result.
 */
export async function findOrCreateGuest(prisma: PrismaClient, deviceId: string) {
  const existing = await prisma.player.findUnique({ where: { deviceId } });
  if (existing) return { player: existing, created: false };

  try {
    const player = await prisma.player.create({
      data: {
        deviceId,
        resources: {
          create: RESOURCE_KEYS.map((key) => ({ key, amount: RESOURCES[key].startingAmount })),
        },
        upgrades: {
          create: UPGRADE_KEYS.map((key) => ({ key, level: UPGRADES[key].startingLevel })),
        },
      },
    });
    return { player, created: true };
  } catch (err) {
    // Another request created this device's player first.
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") {
      const player = await prisma.player.findUniqueOrThrow({ where: { deviceId } });
      return { player, created: false };
    }
    throw err;
  }
}

/**
 * Gives a player any resource or upgrade added to the config after they
 * signed up, at its starting amount or level. Existing rows are untouched.
 */
export async function ensurePlayerRows(db: Db, playerId: string): Promise<void> {
  await db.playerResource.createMany({
    data: RESOURCE_KEYS.map((key) => ({ playerId, key, amount: RESOURCES[key].startingAmount })),
    skipDuplicates: true,
  });
  await db.playerUpgrade.createMany({
    data: UPGRADE_KEYS.map((key) => ({ playerId, key, level: UPGRADES[key].startingLevel })),
    skipDuplicates: true,
  });
}

export async function getProfile(db: Db, playerId: string) {
  const player = await db.player.findUniqueOrThrow({
    where: { id: playerId },
    include: { resources: { orderBy: { key: "asc" } } },
  });
  return {
    id: player.id,
    displayName: player.displayName,
    createdAt: player.createdAt,
    resources: Object.fromEntries(player.resources.map((r) => [r.key, r.amount])),
  };
}
