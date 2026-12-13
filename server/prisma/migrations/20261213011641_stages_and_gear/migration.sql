-- AlterTable
ALTER TABLE "Player" ADD COLUMN     "combatAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
ADD COLUMN     "stage" INTEGER NOT NULL DEFAULT 0;

-- CreateTable
CREATE TABLE "PlayerItem" (
    "id" TEXT NOT NULL,
    "playerId" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "rarity" TEXT NOT NULL,
    "power" DOUBLE PRECISION NOT NULL,
    "level" INTEGER NOT NULL DEFAULT 0,
    "slot" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PlayerItem_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "PlayerItem_playerId_idx" ON "PlayerItem"("playerId");

-- CreateIndex
CREATE UNIQUE INDEX "PlayerItem_playerId_slot_key" ON "PlayerItem"("playerId", "slot");

-- AddForeignKey
ALTER TABLE "PlayerItem" ADD CONSTRAINT "PlayerItem_playerId_fkey" FOREIGN KEY ("playerId") REFERENCES "Player"("id") ON DELETE CASCADE ON UPDATE CASCADE;
