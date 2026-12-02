DROP INDEX "payment_intents_booking_id_key";
CREATE INDEX "payment_intents_booking_id_idx" ON "payment_intents"("booking_id");
