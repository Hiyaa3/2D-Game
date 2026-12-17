-- AlterTable
ALTER TABLE "Raid" ADD COLUMN     "checksumMismatchTick" INTEGER;

-- CreateIndex
CREATE INDEX "Raid_checksumMismatchTick_idx" ON "Raid"("checksumMismatchTick");
