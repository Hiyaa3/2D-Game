import { Prisma, type PrismaClient } from "@prisma/client";
import { RESOURCES, RESOURCE_KEYS } from "../config/resources.js";

/**
 * Finds the player for a device, or creates one with starting resources.
 * Safe to call twice at once for the same device: one request creates,
 * the other finds the result.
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

/** Gives a player any resource added to the config after they signed up. */
export async function ensureResourceRows(prisma: PrismaClient, playerId: string): Promise<void> {
  await prisma.playerResource.createMany({
    data: RESOURCE_KEYS.map((key) => ({ playerId, key, amount: RESOURCES[key].startingAmount })),
    skipDuplicates: true,
  });
}

export async function getProfile(prisma: PrismaClient, playerId: string) {
  const player = await prisma.player.findUniqueOrThrow({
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
