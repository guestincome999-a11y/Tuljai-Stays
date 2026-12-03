-- Admin manual resolution of online payment attempts (mark paid / failed / bank pending).
-- Additive and nullable only: existing rows and running code are unaffected.
ALTER TABLE "payment_intents"
  ADD COLUMN "resolution" TEXT,
  ADD COLUMN "resolution_reference" TEXT,
  ADD COLUMN "resolution_reason" TEXT,
  ADD COLUMN "resolved_by_user_id" UUID,
  ADD COLUMN "resolved_at" TIMESTAMPTZ,
  ADD COLUMN "bank_pending_until" TIMESTAMPTZ;

CREATE INDEX "payment_intents_created_at_idx" ON "payment_intents"("created_at" DESC);
CREATE INDEX "payment_intents_pilgrim_created_idx" ON "payment_intents"("pilgrim_user_id", "created_at" DESC);
