-- The payment code expires unpaid attempts with status EXPIRED, but the constraint rejected it,
-- so unpaid attempts stayed PENDING forever and were re-checked endlessly. Idempotent: production
-- already received this change directly.
ALTER TABLE "payment_intents" DROP CONSTRAINT IF EXISTS "payment_intents_status_check";
ALTER TABLE "payment_intents"
  ADD CONSTRAINT "payment_intents_status_check"
  CHECK ("status" IN ('PENDING', 'CONFIRMED', 'RECOVERY_REQUIRED', 'FAILED', 'EXPIRED'));
