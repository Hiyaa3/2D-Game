-- AlterTable
ALTER TABLE "Raid" ADD COLUMN     "defenderName" TEXT NOT NULL DEFAULT 'Rival',
ADD COLUMN     "defenseLevel" INTEGER NOT NULL DEFAULT 1;
