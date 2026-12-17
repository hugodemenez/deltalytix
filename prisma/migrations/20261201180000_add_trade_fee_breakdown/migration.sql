-- Additive, nullable: existing Trade rows stay NULL and keep their commission.
ALTER TABLE "Trade" ADD COLUMN "feeBreakdown" JSONB;
