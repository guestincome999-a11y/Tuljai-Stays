BEGIN;

UPDATE system_settings SET value=value || '{"partialCommissionSetOffEnabled":false}'::jsonb
WHERE key='payment_configuration' AND NOT (value ? 'partialCommissionSetOffEnabled');

-- The current setting applies at confirmation. Existing bookings keep their
-- original settlement behavior, identified by the absence of the snapshot flag.
CREATE FUNCTION public.tuljai_snapshot_partial_commission_set_off()
RETURNS trigger LANGUAGE plpgsql SET search_path = public AS $$
DECLARE
  enabled boolean;
BEGIN
  IF NEW.payment_snapshot->>'mode'='PARTIAL' THEN
    SELECT value->'partialCommissionSetOffEnabled'='true'::jsonb INTO enabled
    FROM system_settings WHERE key='payment_configuration';
    NEW.payment_snapshot := NEW.payment_snapshot || jsonb_build_object('commissionSetOffEnabled',COALESCE(enabled,false));
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER snapshot_partial_commission_set_off
BEFORE INSERT ON bookings FOR EACH ROW EXECUTE FUNCTION public.tuljai_snapshot_partial_commission_set_off();

-- The existing immutable commission charge and receipts determine the allocation.
-- Keep actual receipts gross. A set-off is not an additional payment receipt.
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
    (b.payment_snapshot->>'mode' IS NOT DISTINCT FROM 'PARTIAL'
      AND jsonb_typeof(b.payment_snapshot->'commissionSetOffEnabled') IS NOT DISTINCT FROM 'boolean') AS separate_partial_commission,
    COALESCE(b.payment_snapshot->'commissionSetOffEnabled'='true'::jsonb,false) AS set_off_enabled,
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
), allocations AS (
  SELECT positions.*,
    CASE WHEN separate_partial_commission AND set_off_enabled AND eligible
      THEN LEAST(GREATEST(online_paise-refund_paise,0),GREATEST(commission_paise-reversal_paise,0))
      ELSE 0 END::bigint AS partial_set_off_paise
  FROM positions
)
SELECT p.booking_id,p.lodge_id,p.created_at,p.status,p.payment_status,p.generated_paise,p.online_paise,p.offline_paise,
  p.eligible_generated_paise,p.eligible,
  p.commission_paise,p.reversal_paise,(p.deducted_paise+p.partial_set_off_paise)::bigint AS deducted_paise,p.refund_paise,p.settled_paise,
  GREATEST(p.pending_paise-p.partial_set_off_paise,0)::bigint AS pending_paise,p.gross_paise,
  p.offset_paise,p.adjustment_paise,
  (CASE WHEN p.separate_partial_commission AND p.eligible
    THEN GREATEST(p.online_paise-p.refund_paise,0)-p.partial_set_off_paise
    ELSE p.gross_paise-CASE WHEN p.gross_paise>0 THEN p.refund_paise+p.pending_paise+p.offset_paise ELSE 0 END
    +CASE WHEN p.gross_paise=0 THEN GREATEST(p.deducted_paise-p.offset_paise-(p.commission_paise-p.reversal_paise),0) ELSE 0 END END
    -p.settled_paise-p.adjustment_paise)::bigint AS payable_paise,
  p.partial_set_off_paise,p.separate_partial_commission
FROM allocations p WHERE NOT EXISTS(SELECT 1 FROM public.finance_trash t WHERE t.booking_id=p.booking_id AND t.restored_at IS NULL);

CREATE OR REPLACE FUNCTION public.tuljai_guard_commission_allocation() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE led RECORD; st RECORD; ledger_allocated NUMERIC; settlement_allocated NUMERIC; set_off NUMERIC;
BEGIN
  SELECT id,booking_id,lodge_id,status,commission_amount INTO led FROM lodge_commission_ledger WHERE id=NEW.ledger_id FOR UPDATE;
  SELECT id,lodge_id,amount INTO st FROM lodge_commission_settlements WHERE id=NEW.settlement_id FOR UPDATE;
  IF led.status='VOIDED' OR led.lodge_id IS DISTINCT FROM st.lodge_id THEN
    RAISE EXCEPTION 'Cannot allocate to a voided charge or a different lodge.';
  END IF;
  SELECT COALESCE(SUM(amount),0) INTO ledger_allocated FROM lodge_commission_settlement_allocations WHERE ledger_id=NEW.ledger_id AND id<>NEW.id;
  SELECT COALESCE(SUM(amount),0) INTO settlement_allocated FROM lodge_commission_settlement_allocations WHERE settlement_id=NEW.settlement_id AND id<>NEW.id;
  SELECT partial_set_off_paise/100.0 INTO set_off FROM lodge_booking_financials WHERE booking_id=led.booking_id;
  IF set_off IS NULL OR ledger_allocated+NEW.amount+set_off>led.commission_amount OR settlement_allocated+NEW.amount>st.amount THEN
    RAISE EXCEPTION 'Commission allocation exceeds the charge or settlement budget.';
  END IF;
  RETURN NEW;
END;
$$;

COMMIT;
