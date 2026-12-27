BEGIN;

CREATE TABLE public.owner_settlement_accounts (
  owner_user_id UUID PRIMARY KEY REFERENCES public.users(id) ON DELETE CASCADE,
  revision UUID NOT NULL UNIQUE,
  encrypted_details TEXT NOT NULL,
  updated_at TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
ALTER TABLE public.owner_settlement_accounts ENABLE ROW LEVEL SECURITY;

CREATE TYPE public."RevenueSettlementStatus" AS ENUM ('PENDING', 'PROCESSING', 'PAID', 'FAILED', 'REVERSED');

ALTER TABLE public.lodge_revenue_settlements
  ADD COLUMN status public."RevenueSettlementStatus" NOT NULL DEFAULT 'PAID',
  ADD COLUMN destination_owner_id UUID,
  ADD COLUMN account_revision UUID,
  ADD COLUMN destination_snapshot TEXT,
  ADD COLUMN masked_upi_id TEXT,
  ADD COLUMN provider_payout_id TEXT,
  ADD CONSTRAINT revenue_settlement_destination_check CHECK (
    num_nonnulls(destination_owner_id, account_revision, destination_snapshot) IN (0, 3)
  ),
  ADD CONSTRAINT revenue_settlement_unpaid_commission_check CHECK (
    status = 'PAID' OR (commission_settlement_id IS NULL AND commission_deducted = 0)
  );

-- Legacy rows may already share references. Preserve them and enforce uniqueness on new records.
-- The service also checks historical references under the same transaction lock.
CREATE UNIQUE INDEX revenue_settlement_manual_reference_idx
  ON public.lodge_revenue_settlements (upper(btrim(reference)))
  WHERE account_revision IS NOT NULL AND reference IS NOT NULL
    AND payment_method IN ('BANK_TRANSFER', 'UPI');
CREATE UNIQUE INDEX revenue_settlement_provider_payout_idx
  ON public.lodge_revenue_settlements (provider_payout_id)
  WHERE provider_payout_id IS NOT NULL;
CREATE INDEX revenue_settlement_outstanding_payout_idx
  ON public.lodge_revenue_settlements (destination_owner_id)
  WHERE status IN ('PENDING', 'PROCESSING');

-- Accounting and its existing allocation guard use paid, non-trashed settlements.
-- Keep the old view's columns and the table's immutable-record trigger.
CREATE OR REPLACE VIEW public.active_lodge_revenue_settlements WITH (security_invoker=true) AS
SELECT s.id, s.lodge_id, s.amount, s.commission_deducted, s.commission_settlement_id,
  s.idempotency_key, s.payment_method, s.reference, s.notes, s.settled_by_user_id,
  s.settled_at, s.created_at, s.bank_name, s.account_last4
FROM public.lodge_revenue_settlements s
WHERE s.status = 'PAID' AND NOT EXISTS (
  SELECT 1 FROM public.finance_trash t WHERE t.revenue_settlement_id=s.id AND t.restored_at IS NULL
);

CREATE VIEW public.lodge_revenue_settlement_history WITH (security_invoker=true) AS
SELECT s.id, s.lodge_id, s.amount, s.commission_deducted, s.commission_settlement_id,
  s.payment_method, s.reference, s.notes, s.settled_by_user_id, s.settled_at, s.created_at,
  s.bank_name, s.account_last4, s.status, s.destination_owner_id, s.masked_upi_id, s.provider_payout_id
FROM public.lodge_revenue_settlements s
WHERE NOT EXISTS (
  SELECT 1 FROM public.finance_trash t WHERE t.revenue_settlement_id=s.id AND t.restored_at IS NULL
);

REVOKE ALL ON public.owner_settlement_accounts, public.lodge_revenue_settlement_history FROM PUBLIC;
DO $$ DECLARE role_name TEXT; BEGIN
  FOREACH role_name IN ARRAY ARRAY['anon','authenticated'] LOOP
    IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname=role_name) THEN
      EXECUTE format('REVOKE ALL ON public.owner_settlement_accounts,public.lodge_revenue_settlement_history,public.lodge_revenue_settlements FROM %I',role_name);
    END IF;
  END LOOP;
END $$;
COMMIT;
