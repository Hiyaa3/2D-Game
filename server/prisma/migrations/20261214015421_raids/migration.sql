-- AlterTable
ALTER TABLE "Player" ADD COLUMN     "dungeonNumber" INTEGER NOT NULL DEFAULT 1,
ADD COLUMN     "torchesAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;

-- CreateTable
CREATE TABLE "Raid" (
    "id" TEXT NOT NULL,
    "attackerId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "layoutKey" TEXT NOT NULL,
    "snapshot" JSONB NOT NULL,
    "raiderMaxHealth" INTEGER NOT NULL,
    "seed" BIGINT NOT NULL,
    "simVersion" INTEGER NOT NULL,
    "stakes" JSONB NOT NULL,
    "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "status" TEXT NOT NULL,
    "inputs" JSONB,
    "checksums" JSONB,
    "endTick" INTEGER,
    "remainingHealth" INTEGER,
    "rewardTier" TEXT,
    "result" JSONB,

    CONSTRAINT "Raid_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "Raid_attackerId_status_idx" ON "Raid"("attackerId", "status");

-- AddForeignKey
ALTER TABLE "Raid" ADD CONSTRAINT "Raid_attackerId_fkey" FOREIGN KEY ("attackerId") REFERENCES "Player"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- One active raid per attacker. Written by hand: Prisma can't express partial indexes.
-- (A later `prisma migrate dev` may propose dropping this index; remove that line from its SQL.)
CREATE UNIQUE INDEX "Raid_one_active_per_attacker" ON "Raid"("attackerId") WHERE status = 'active';
