ALTER TABLE payment_intents DROP CONSTRAINT IF EXISTS payment_intents_status_check;
ALTER TABLE payment_intents ADD CONSTRAINT payment_intents_status_check CHECK (status IN ('PENDING','CONFIRMED','RECOVERY_REQUIRED','FAILED','EXPIRED','REFUNDED'));
ALTER TABLE booking_locks ADD COLUMN payment_protected BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE payment_intents ADD COLUMN lease_token TEXT, ADD COLUMN lease_until TIMESTAMP(3);
ALTER TABLE payment_webhook_events ADD COLUMN processed_at TIMESTAMP(3), ADD COLUMN next_check_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, ADD COLUMN attempts INTEGER NOT NULL DEFAULT 0;
CREATE INDEX payment_webhook_events_pending_idx ON payment_webhook_events (next_check_at) WHERE processed_at IS NULL;
-- Earlier admin actions and application expiry are not authoritative gateway decisions.
UPDATE payment_intents SET status='RECOVERY_REQUIRED', last_error='LEGACY_TERMINAL_RECHECK_REQUIRED', next_check_at=CURRENT_TIMESTAMP
WHERE status IN ('FAILED','EXPIRED') AND guest_details IS NOT NULL AND booking_id IS NULL;
-- Existing prepared orders are uncertain until reconciled, even if an older release job ran.
UPDATE booking_locks h SET payment_protected=true, status='ACTIVE'
FROM payment_intents i WHERE i.provider_order_id=h.provider_order_id
AND i.status IN ('PENDING','RECOVERY_REQUIRED') AND (i.guest_details IS NOT NULL OR i.resolution='BANK_PENDING') AND i.booking_id IS NULL;
