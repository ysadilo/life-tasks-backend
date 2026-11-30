-- AlterTable
ALTER TABLE "Task" ADD COLUMN     "skippedDates" TIMESTAMP(3)[] DEFAULT ARRAY[]::TIMESTAMP(3)[];
