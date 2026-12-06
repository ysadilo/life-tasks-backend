-- AlterTable
ALTER TABLE "Task" ADD COLUMN     "recurrenceDays" INTEGER[] DEFAULT ARRAY[]::INTEGER[];
