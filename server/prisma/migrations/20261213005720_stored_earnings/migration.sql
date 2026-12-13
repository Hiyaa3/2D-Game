-- AlterTable
ALTER TABLE "Player" ADD COLUMN     "storedSeconds" INTEGER NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE "PlayerResource" ADD COLUMN     "stored" BIGINT NOT NULL DEFAULT 0;
