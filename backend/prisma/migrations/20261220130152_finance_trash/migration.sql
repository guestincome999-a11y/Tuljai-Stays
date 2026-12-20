BEGIN;
CREATE TABLE public.finance_trash (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  lodge_id UUID NOT NULL REFERENCES lodges(id) ON DELETE RESTRICT,
  booking_id UUID UNIQUE REFERENCES bookings(id) ON DELETE RESTRICT,
  revenue_settlement_id UUID UNIQUE REFERENCES lodge_revenue_settlements(id) ON DELETE RESTRICT,
  previous_deleted_at TIMESTAMP(3),
  reason TEXT NOT NULL CHECK(length(trim(reason))>=8),
  archived_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  restored_at TIMESTAMPTZ,
  archived_by_user_id UUID REFERENCES users(id) ON DELETE RESTRICT,
  restored_by_user_id UUID REFERENCES users(id) ON DELETE RESTRICT,
  CHECK(num_nonnulls(booking_id,revenue_settlement_id)=1)
);
CREATE INDEX finance_trash_active_lodge_idx ON public.finance_trash(lodge_id,archived_at) WHERE restored_at IS NULL;
ALTER TABLE public.finance_trash ENABLE ROW LEVEL SECURITY;
CREATE VIEW public.active_lodge_revenue_settlements WITH (security_invoker=true) AS
SELECT s.* FROM public.lodge_revenue_settlements s WHERE NOT EXISTS(
  SELECT 1 FROM public.finance_trash t WHERE t.revenue_settlement_id=s.id AND t.restored_at IS NULL);
CREATE OR REPLACE VIEW public.lodge_booking_financials WITH (security_invoker=true) AS
WITH totals AS (
  SELECT booking_id,
    COALESCE(SUM(amount_paise) FILTER(WHERE kind='ONLINE_RECEIPT'),0)::bigint AS online_paise,
    COALESCE(SUM(amount_paise) FILTER(WHERE kind='OFFLINE_RECEIPT'),0)::bigint AS offline_paise,
    COALESCE(SUM(amount_paise) FILTER(WHERE kind='COMMISSION'),0)::bigint AS commission_paise,
    COALESCE(SUM(amount_paise) FILTER(WHERE kind='COMMISSION_REVERSAL'),0)::bigint AS reversal_paise,
    COALESCE(SUM(amount_paise) FILTER(WHERE kind='COMMISSION_RECEIVED'),0)::bigint AS commission_received_paise,
    COALESCE(SUM(amount_paise) FILTER(WHERE kind='REFUND'),0)::bigint AS refund_paise,
    COALESCE(SUM(CASE WHEN kind='ADJUSTMENT_DEBIT' THEN amount_paise WHEN kind='ADJUSTMENT_CREDIT' THEN -amount_paise ELSE 0 END),0)::bigint AS adjustment_paise,
    COALESCE(SUM(amount_paise) FILTER(WHERE kind='REVENUE_SETTLEMENT'),0)::bigint AS settled_paise
  FROM lodge_financial_entries GROUP BY booking_id
), positions AS (
  SELECT b.id AS booking_id,b.lodge_id,b.created_at,b.status,b.payment_status,
    (public.tuljai_commission_is_eligible(b.status::text,b.payment_status::text) AND b.deleted_at IS NULL) AS eligible,
    ROUND(COALESCE(b.total_amount,0)*100)::bigint AS generated_paise,
    CASE WHEN public.tuljai_commission_is_eligible(b.status::text,b.payment_status::text) AND b.deleted_at IS NULL THEN ROUND(COALESCE(b.total_amount,0)*100)::bigint ELSE 0 END AS eligible_generated_paise,
    COALESCE(t.online_paise,0) AS online_paise,COALESCE(t.offline_paise,0) AS offline_paise,
    COALESCE(t.commission_paise,0) AS commission_paise,COALESCE(t.reversal_paise,0) AS reversal_paise,
    COALESCE(t.commission_received_paise,0) AS deducted_paise,COALESCE(t.refund_paise,0) AS refund_paise,
    COALESCE(t.settled_paise,0) AS settled_paise,COALESCE(t.adjustment_paise,0) AS adjustment_paise,
    CASE WHEN public.tuljai_commission_is_eligible(b.status::text,b.payment_status::text) AND b.deleted_at IS NULL THEN GREATEST(COALESCE(t.commission_paise-t.reversal_paise-t.commission_received_paise,0),0) ELSE 0 END::bigint AS pending_paise,
    CASE WHEN public.tuljai_commission_is_eligible(b.status::text,b.payment_status::text) AND b.deleted_at IS NULL
      THEN COALESCE(t.online_paise,0) ELSE 0 END::bigint AS gross_paise,
    COALESCE((SELECT SUM(ROUND(a.amount*100)) FROM lodge_commission_settlement_allocations a
      JOIN lodge_commission_settlements s ON s.id=a.settlement_id
      JOIN lodge_commission_ledger l ON l.id=a.ledger_id
      WHERE l.booking_id=b.id AND s.payment_method='REVENUE_OFFSET'),0)::bigint AS offset_paise
  FROM bookings b LEFT JOIN totals t ON t.booking_id=b.id
)
SELECT p.booking_id,p.lodge_id,p.created_at,p.status,p.payment_status,p.generated_paise,p.online_paise,p.offline_paise,
  p.eligible_generated_paise,p.eligible,
  p.commission_paise,p.reversal_paise,p.deducted_paise,p.refund_paise,p.settled_paise,p.pending_paise,p.gross_paise,
  p.offset_paise,p.adjustment_paise,
  (p.gross_paise-CASE WHEN p.gross_paise>0 THEN p.refund_paise+p.pending_paise+p.offset_paise ELSE 0 END
    +CASE WHEN p.gross_paise=0 THEN GREATEST(p.deducted_paise-p.offset_paise-(p.commission_paise-p.reversal_paise),0) ELSE 0 END
    -p.settled_paise-p.adjustment_paise)::bigint AS payable_paise
FROM positions p WHERE NOT EXISTS(SELECT 1 FROM public.finance_trash t WHERE t.booking_id=p.booking_id AND t.restored_at IS NULL);

CREATE OR REPLACE FUNCTION public.tuljai_guard_revenue_allocation() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE bid UUID; sid UUID; due BIGINT; budget BIGINT; used BIGINT;
BEGIN
  SELECT lodge_id INTO bid FROM bookings WHERE id=NEW.booking_id FOR UPDATE;
  SELECT lodge_id,ROUND(amount*100)::bigint INTO sid,budget FROM lodge_revenue_settlements WHERE id=NEW.settlement_id FOR UPDATE;
  SELECT payable_paise INTO due FROM lodge_booking_financials WHERE booking_id=NEW.booking_id;
  SELECT COALESCE(SUM(amount_paise),0) INTO used FROM lodge_revenue_settlement_allocations WHERE settlement_id=NEW.settlement_id;
  IF due IS NULL OR NOT EXISTS(SELECT 1 FROM active_lodge_revenue_settlements WHERE id=NEW.settlement_id)
    OR bid IS DISTINCT FROM sid OR NEW.amount_paise>due OR used+NEW.amount_paise>budget THEN
    RAISE EXCEPTION 'Revenue allocation exceeds an active verified balance or targets a trashed record.';
  END IF;
  RETURN NEW;
END;
$$;
DO $$ DECLARE role_name TEXT; BEGIN
  FOREACH role_name IN ARRAY ARRAY['anon','authenticated'] LOOP
    IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname=role_name) THEN
      EXECUTE format('REVOKE ALL ON public.finance_trash,public.active_lodge_revenue_settlements,public.lodge_booking_financials FROM %I',role_name);
    END IF;
  END LOOP;
END $$;
COMMIT;
