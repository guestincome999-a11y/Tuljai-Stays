-- Allow admins to mark a payment attempt as FAILED.
ALTER TABLE "payment_intents" DROP CONSTRAINT "payment_intents_status_check";
ALTER TABLE "payment_intents"
  ADD CONSTRAINT "payment_intents_status_check"
  CHECK ("status" IN ('PENDING', 'CONFIRMED', 'RECOVERY_REQUIRED', 'FAILED'));
