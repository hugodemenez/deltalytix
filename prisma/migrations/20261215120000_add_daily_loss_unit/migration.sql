-- CreateEnum
CREATE TYPE "public"."DailyLossUnit" AS ENUM ('amount', 'percent');

-- AlterTable
ALTER TABLE "public"."Account" ADD COLUMN     "dailyLossUnit" "public"."DailyLossUnit" NOT NULL DEFAULT 'amount';
