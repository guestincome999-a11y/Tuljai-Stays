-- Publish schema, source triggers and backfilled financial facts atomically.
BEGIN;

-- Extend the existing commission/payment ledgers. All amounts in this journal are paise.
ALTER TABLE lodge_commission_settlements ADD COLUMN idempotency_key UUID UNIQUE;
CREATE TABLE lodge_financial_entries (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  booking_id UUID NOT NULL REFERENCES bookings(id) ON DELETE RESTRICT,
  kind TEXT NOT NULL CHECK (kind IN ('ONLINE_RECEIPT','OFFLINE_RECEIPT','COMMISSION','COMMISSION_REVERSAL','COMMISSION_RECEIVED','REFUND','REVENUE_SETTLEMENT','RECOVERY_DUE','BOOKING_CANCELLED','ADJUSTMENT_DEBIT','ADJUSTMENT_CREDIT')),
  amount_paise BIGINT NOT NULL CHECK (amount_paise >= 0),
  source_type TEXT NOT NULL,
  source_id UUID NOT NULL,
  original_entry_id UUID REFERENCES lodge_financial_entries(id) ON DELETE RESTRICT,
  idempotency_key TEXT NOT NULL UNIQUE,
  occurred_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);
ALTER TABLE lodge_financial_entries ADD CONSTRAINT financial_entry_booking_identity UNIQUE(id,booking_id);
ALTER TABLE lodge_financial_entries ADD CONSTRAINT financial_original_same_booking FOREIGN KEY(original_entry_id,booking_id) REFERENCES lodge_financial_entries(id,booking_id) ON DELETE RESTRICT;
ALTER TABLE lodge_financial_entries ADD CONSTRAINT financial_original_required CHECK(kind NOT IN ('REFUND','COMMISSION_REVERSAL','COMMISSION_RECEIVED','RECOVERY_DUE','ADJUSTMENT_DEBIT','ADJUSTMENT_CREDIT') OR original_entry_id IS NOT NULL);
CREATE INDEX lodge_financial_entries_booking_idx ON lodge_financial_entries(booking_id, occurred_at);
CREATE UNIQUE INDEX lodge_financial_entries_source_key ON lodge_financial_entries(kind,source_type,source_id);
ALTER TABLE lodge_financial_entries ENABLE ROW LEVEL SECURITY;

CREATE TABLE lodge_revenue_settlement_allocations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  settlement_id UUID NOT NULL REFERENCES lodge_revenue_settlements(id) ON DELETE RESTRICT,
  booking_id UUID NOT NULL REFERENCES bookings(id) ON DELETE RESTRICT,
  amount_paise BIGINT NOT NULL CHECK (amount_paise > 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE(settlement_id, booking_id)
);
CREATE INDEX lodge_revenue_allocations_booking_idx ON lodge_revenue_settlement_allocations(booking_id);
ALTER TABLE lodge_revenue_settlement_allocations ENABLE ROW LEVEL SECURITY;

CREATE FUNCTION public.tuljai_immutable_financial_entry() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Financial history is immutable; append a linked reversal or adjustment.';
END;
$$;
CREATE TRIGGER financial_entries_immutable BEFORE UPDATE OR DELETE ON lodge_financial_entries
FOR EACH ROW EXECUTE FUNCTION public.tuljai_immutable_financial_entry();
CREATE TRIGGER revenue_allocations_immutable BEFORE UPDATE OR DELETE ON lodge_revenue_settlement_allocations
FOR EACH ROW EXECUTE FUNCTION public.tuljai_immutable_financial_entry();
CREATE TRIGGER revenue_settlements_immutable BEFORE UPDATE OR DELETE ON lodge_revenue_settlements
FOR EACH ROW EXECUTE FUNCTION public.tuljai_immutable_financial_entry();

-- Retry-safe capture of existing verified source records. No provider interaction changes.
CREATE TABLE lodge_financial_adjustments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  booking_id UUID NOT NULL REFERENCES bookings(id) ON DELETE RESTRICT,
  original_entry_id UUID NOT NULL,
  FOREIGN KEY(original_entry_id,booking_id) REFERENCES lodge_financial_entries(id,booking_id) ON DELETE RESTRICT,
  idempotency_key UUID NOT NULL UNIQUE,
  direction TEXT NOT NULL CHECK(direction IN ('DEBIT','CREDIT')),
  amount_paise BIGINT NOT NULL CHECK(amount_paise>0),
  reason TEXT NOT NULL CHECK(length(trim(reason))>=5),
  reference TEXT NOT NULL CHECK(length(trim(reference))>0),
  actor_user_id UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);
ALTER TABLE lodge_financial_adjustments ENABLE ROW LEVEL SECURITY;
CREATE INDEX lodge_financial_adjustments_booking_idx ON lodge_financial_adjustments(booking_id);
CREATE TRIGGER financial_adjustments_immutable BEFORE UPDATE OR DELETE ON lodge_financial_adjustments
FOR EACH ROW EXECUTE FUNCTION public.tuljai_immutable_financial_entry();

CREATE FUNCTION public.tuljai_journal_booking(p_booking UUID) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO lodge_financial_entries(booking_id,kind,amount_paise,source_type,source_id,idempotency_key,occurred_at)
  SELECT pc.booking_id, CASE WHEN pc.method='ONLINE' THEN 'ONLINE_RECEIPT' ELSE 'OFFLINE_RECEIPT' END,
    ROUND(pc.amount*100)::bigint,'payment_collection',pc.id,'collection:'||pc.id,COALESCE(pc.paid_at,pc.created_at)
  FROM payment_collections pc WHERE pc.booking_id=p_booking AND
    (pc.status='PAID' OR (pc.status='REFUNDED' AND (pc.provider_payment_id IS NOT NULL OR pc.paid_at IS NOT NULL)))
  ON CONFLICT(idempotency_key) DO NOTHING;

  INSERT INTO lodge_financial_entries(booking_id,kind,amount_paise,source_type,source_id,idempotency_key,occurred_at)
  SELECT l.booking_id,'COMMISSION',ROUND(l.commission_amount*100)::bigint,'commission_ledger',l.id,
    'commission:'||l.id,l.eligible_at FROM lodge_commission_ledger l WHERE l.booking_id=p_booking
  ON CONFLICT(idempotency_key) DO NOTHING;

  INSERT INTO lodge_financial_entries(booking_id,kind,amount_paise,source_type,source_id,original_entry_id,idempotency_key,occurred_at)
  SELECT l.booking_id,'COMMISSION_REVERSAL',e.amount_paise,'commission_ledger',l.id,e.id,
    'commission-reversal:'||l.id,COALESCE(l.voided_at,b.cancelled_at,CURRENT_TIMESTAMP)
  FROM lodge_commission_ledger l JOIN bookings b ON b.id=l.booking_id
  JOIN lodge_financial_entries e ON e.idempotency_key='commission:'||l.id
  WHERE l.booking_id=p_booking AND (l.status='VOIDED' OR b.status::text IN ('CANCELLED','REJECTED','EXPIRED') OR b.deleted_at IS NOT NULL)
  ON CONFLICT(idempotency_key) DO NOTHING;

  INSERT INTO lodge_financial_entries(booking_id,kind,amount_paise,source_type,source_id,original_entry_id,idempotency_key,occurred_at)
  SELECT l.booking_id,'COMMISSION_RECEIVED',ROUND(a.amount*100)::bigint,'commission_allocation',a.id,e.id,
    'commission-allocation:'||a.id,s.settled_at
  FROM lodge_commission_settlement_allocations a JOIN lodge_commission_ledger l ON l.id=a.ledger_id
  JOIN lodge_commission_settlements s ON s.id=a.settlement_id
  JOIN lodge_financial_entries e ON e.idempotency_key='commission:'||l.id WHERE l.booking_id=p_booking
  ON CONFLICT(idempotency_key) DO NOTHING;

  INSERT INTO lodge_financial_entries(booking_id,kind,amount_paise,source_type,source_id,original_entry_id,idempotency_key,occurred_at)
  SELECT r.booking_id,'REFUND',r.amount::bigint,'booking_refund',r.id,e.id,'refund:'||r.id,
    COALESCE(r.processed_at,r.updated_at) FROM booking_refunds r
  JOIN lodge_financial_entries e ON e.idempotency_key='collection:'||r.collection_id
  WHERE r.booking_id=p_booking AND r.status='PROCESSED' AND r.amount>0
  ON CONFLICT(idempotency_key) DO NOTHING;

  INSERT INTO lodge_financial_entries(booking_id,kind,amount_paise,source_type,source_id,idempotency_key,occurred_at)
  SELECT a.booking_id,'REVENUE_SETTLEMENT',a.amount_paise,'revenue_allocation',a.id,
    'revenue-allocation:'||a.id,s.settled_at FROM lodge_revenue_settlement_allocations a
  JOIN lodge_revenue_settlements s ON s.id=a.settlement_id WHERE a.booking_id=p_booking
  ON CONFLICT(idempotency_key) DO NOTHING;
  INSERT INTO lodge_financial_entries(booking_id,kind,amount_paise,source_type,source_id,idempotency_key,occurred_at)
  SELECT b.id,'BOOKING_CANCELLED',0,'booking',b.id,'cancellation:'||b.id,COALESCE(b.cancelled_at,b.updated_at)
  FROM bookings b WHERE b.id=p_booking AND (b.status::text IN ('CANCELLED','REJECTED','EXPIRED') OR b.deleted_at IS NOT NULL)
  ON CONFLICT(idempotency_key) DO NOTHING;

  INSERT INTO lodge_financial_entries(booking_id,kind,amount_paise,source_type,source_id,original_entry_id,idempotency_key,occurred_at)
  SELECT e.booking_id,'RECOVERY_DUE',e.amount_paise,'revenue_allocation',e.source_id,e.id,'recovery:'||e.id,CURRENT_TIMESTAMP
  FROM lodge_financial_entries e JOIN bookings b ON b.id=e.booking_id
  WHERE e.booking_id=p_booking AND e.kind='REVENUE_SETTLEMENT'
    AND (b.status::text IN ('CANCELLED','REJECTED','EXPIRED') OR b.deleted_at IS NOT NULL)
  ON CONFLICT(idempotency_key) DO NOTHING;

  INSERT INTO lodge_financial_entries(booking_id,kind,amount_paise,source_type,source_id,original_entry_id,idempotency_key,occurred_at)
  SELECT a.booking_id,'ADJUSTMENT_'||a.direction,a.amount_paise,'financial_adjustment',a.id,a.original_entry_id,
    'adjustment:'||a.id,a.created_at FROM lodge_financial_adjustments a WHERE a.booking_id=p_booking
  ON CONFLICT(idempotency_key) DO NOTHING;

END;
$$;

CREATE FUNCTION public.tuljai_journal_source() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE bid UUID;
BEGIN
  IF TG_TABLE_NAME='bookings' THEN bid:=NEW.id;
  ELSIF TG_TABLE_NAME='lodge_commission_settlement_allocations' THEN
    SELECT booking_id INTO bid FROM lodge_commission_ledger WHERE id=NEW.ledger_id;
  ELSE bid:=NEW.booking_id;
  END IF;
  PERFORM public.tuljai_journal_booking(bid);
  RETURN NEW;
END;
$$;
CREATE TRIGGER journal_adjustment AFTER INSERT ON lodge_financial_adjustments FOR EACH ROW EXECUTE FUNCTION public.tuljai_journal_source();
CREATE TRIGGER journal_payment AFTER INSERT OR UPDATE ON payment_collections FOR EACH ROW EXECUTE FUNCTION public.tuljai_journal_source();
CREATE TRIGGER journal_refund AFTER INSERT OR UPDATE ON booking_refunds FOR EACH ROW EXECUTE FUNCTION public.tuljai_journal_source();
CREATE TRIGGER journal_commission AFTER INSERT OR UPDATE ON lodge_commission_ledger FOR EACH ROW EXECUTE FUNCTION public.tuljai_journal_source();
CREATE TRIGGER journal_commission_receipt AFTER INSERT ON lodge_commission_settlement_allocations FOR EACH ROW EXECUTE FUNCTION public.tuljai_journal_source();
CREATE TRIGGER journal_revenue_receipt AFTER INSERT ON lodge_revenue_settlement_allocations FOR EACH ROW EXECUTE FUNCTION public.tuljai_journal_source();
CREATE TRIGGER journal_booking AFTER UPDATE OF status,payment_status,deleted_at ON bookings FOR EACH ROW EXECUTE FUNCTION public.tuljai_journal_source();
DO $$ DECLARE row RECORD; BEGIN
  FOR row IN SELECT id FROM bookings LOOP PERFORM public.tuljai_journal_booking(row.id); END LOOP;
END $$;

CREATE VIEW public.lodge_booking_financials WITH (security_invoker=true) AS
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
FROM positions p;

-- A settlement must identify bookings and can never pay a booking twice.
CREATE FUNCTION public.tuljai_guard_revenue_allocation() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE bid UUID; sid UUID; due BIGINT; budget BIGINT; used BIGINT;
BEGIN
  SELECT lodge_id INTO bid FROM bookings WHERE id=NEW.booking_id FOR UPDATE;
  SELECT lodge_id,ROUND(amount*100)::bigint INTO sid,budget FROM lodge_revenue_settlements WHERE id=NEW.settlement_id FOR UPDATE;
  SELECT payable_paise INTO due FROM lodge_booking_financials WHERE booking_id=NEW.booking_id;
  SELECT COALESCE(SUM(amount_paise),0) INTO used FROM lodge_revenue_settlement_allocations WHERE settlement_id=NEW.settlement_id;
  IF bid IS DISTINCT FROM sid OR NEW.amount_paise>due OR used+NEW.amount_paise>budget THEN
    RAISE EXCEPTION 'Revenue allocation exceeds a verified payable balance or crosses lodge ownership.';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER guard_revenue_allocation BEFORE INSERT ON lodge_revenue_settlement_allocations
FOR EACH ROW EXECUTE FUNCTION public.tuljai_guard_revenue_allocation();

CREATE FUNCTION public.tuljai_guard_financial_adjustment() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE original BIGINT; used BIGINT;
BEGIN
  PERFORM id FROM bookings WHERE id=NEW.booking_id FOR UPDATE;
  SELECT amount_paise INTO original FROM lodge_financial_entries WHERE id=NEW.original_entry_id AND booking_id=NEW.booking_id FOR UPDATE;
  SELECT COALESCE(SUM(amount_paise),0) INTO used FROM lodge_financial_adjustments WHERE original_entry_id=NEW.original_entry_id AND direction=NEW.direction;
  IF original IS NULL OR used+NEW.amount_paise>original THEN
    RAISE EXCEPTION 'Adjustment exceeds the original transaction amount.';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER guard_financial_adjustment BEFORE INSERT ON lodge_financial_adjustments
FOR EACH ROW EXECUTE FUNCTION public.tuljai_guard_financial_adjustment();

-- Rules are snapshots. Corrections must be explicit, rather than rewriting the original charge.
CREATE FUNCTION public.tuljai_guard_financial_snapshot() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF ROW(NEW.booking_id,NEW.lodge_id,NEW.base_amount,NEW.commission_amount,NEW.commission_type,NEW.commission_rate_percent,NEW.commission_fixed_amount)
    IS DISTINCT FROM ROW(OLD.booking_id,OLD.lodge_id,OLD.base_amount,OLD.commission_amount,OLD.commission_type,OLD.commission_rate_percent,OLD.commission_fixed_amount) THEN
    RAISE EXCEPTION 'Historical commission snapshots cannot be rewritten.';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER guard_financial_snapshot BEFORE UPDATE ON lodge_commission_ledger FOR EACH ROW EXECUTE FUNCTION public.tuljai_guard_financial_snapshot();

-- Preserve the source evidence behind the journal; statuses/notes may still advance normally.
CREATE TRIGGER commission_allocations_immutable BEFORE UPDATE OR DELETE ON lodge_commission_settlement_allocations
FOR EACH ROW EXECUTE FUNCTION public.tuljai_immutable_financial_entry();
CREATE TRIGGER commission_receipts_immutable BEFORE UPDATE OR DELETE ON lodge_commission_settlements
FOR EACH ROW EXECUTE FUNCTION public.tuljai_immutable_financial_entry();
CREATE TRIGGER commission_charge_no_delete BEFORE DELETE ON lodge_commission_ledger
FOR EACH ROW EXECUTE FUNCTION public.tuljai_immutable_financial_entry();
REVOKE ALL ON lodge_financial_entries,lodge_financial_adjustments,lodge_revenue_settlement_allocations FROM PUBLIC;

-- The same invariant protects Nest mutations and direct inventory writes.
CREATE FUNCTION public.tuljai_inventory_commitment_violation(p_type UUID) RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT EXISTS(
    WITH commitments AS (
      SELECT room_id,check_in_date AS start_date,check_out_date AS end_date FROM bookings
      WHERE room_type_id=p_type AND deleted_at IS NULL
        AND status::text IN ('PENDING_OWNER_APPROVAL','ACCEPTED','QR_GENERATED','CHECKED_IN') AND check_out_date>CURRENT_DATE
      UNION ALL SELECT room_id,check_in_date,check_out_date FROM booking_locks
      WHERE room_type_id=p_type AND status::text='ACTIVE' AND expires_at>CURRENT_TIMESTAMP
    ), dates AS (SELECT DISTINCT GREATEST(start_date,CURRENT_DATE) AS day FROM commitments
      UNION SELECT DISTINCT a.date FROM room_availability a JOIN rooms r ON r.id=a.room_id
        WHERE r.room_type_id=p_type AND a.date>=CURRENT_DATE AND a.status::text<>'AVAILABLE')
    SELECT true AS invalid FROM room_types rt WHERE rt.id=p_type AND (
      ((NOT rt.is_active OR rt.deleted_at IS NOT NULL) AND EXISTS(SELECT 1 FROM commitments))
      OR EXISTS(SELECT 1 FROM commitments c JOIN rooms r ON r.id=c.room_id
        WHERE NOT r.is_active OR r.deleted_at IS NOT NULL OR r.status::text IN ('BLOCKED','MAINTENANCE'))
      OR EXISTS(SELECT 1 FROM commitments c JOIN room_availability a ON a.room_id=c.room_id
        WHERE a.date>=c.start_date AND a.date<c.end_date AND a.status::text<>'AVAILABLE')
      OR EXISTS(SELECT 1 FROM dates d WHERE
        (SELECT COUNT(*) FROM commitments c WHERE c.start_date<=d.day AND c.end_date>d.day)>
        LEAST(rt.total_rooms,(SELECT COUNT(*) FROM rooms r WHERE r.room_type_id=rt.id AND r.is_active AND r.deleted_at IS NULL
          AND r.status::text NOT IN ('BLOCKED','MAINTENANCE')
          AND (r.status::text<>'OCCUPIED' OR EXISTS(SELECT 1 FROM commitments c WHERE c.room_id=r.id AND c.start_date<=d.day AND c.end_date>d.day)) AND NOT EXISTS(SELECT 1 FROM room_availability a
            WHERE a.room_id=r.id AND a.date=d.day AND a.status::text<>'AVAILABLE'))))
    ) LIMIT 1
  );
$$;
CREATE FUNCTION public.tuljai_guard_inventory_commitments() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE tid UUID;
BEGIN
  IF TG_TABLE_NAME='room_types' THEN tid:=NEW.id;
  ELSIF TG_TABLE_NAME='rooms' THEN tid:=NEW.room_type_id;
  ELSE SELECT room_type_id INTO tid FROM rooms WHERE id=NEW.room_id;
  END IF;
  PERFORM l.id FROM lodges l JOIN room_types r ON r.lodge_id=l.id WHERE r.id=tid FOR SHARE OF l;
  PERFORM id FROM room_types WHERE id=tid FOR UPDATE;
  IF public.tuljai_inventory_commitment_violation(tid) THEN
    RAISE EXCEPTION 'Inventory is committed to Tuljai Stays bookings or active payment holds.';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER guard_room_inventory AFTER UPDATE OF status,is_active,deleted_at ON rooms
FOR EACH ROW EXECUTE FUNCTION public.tuljai_guard_inventory_commitments();
CREATE TRIGGER guard_room_type_inventory AFTER UPDATE OF total_rooms,is_active,deleted_at ON room_types
FOR EACH ROW EXECUTE FUNCTION public.tuljai_guard_inventory_commitments();
CREATE TRIGGER guard_manual_inventory AFTER INSERT OR UPDATE ON room_availability
FOR EACH ROW EXECUTE FUNCTION public.tuljai_guard_inventory_commitments();

-- All application data access goes through authenticated Nest endpoints. No Data API bypass.
ALTER TABLE bookings ENABLE ROW LEVEL SECURITY;
ALTER TABLE payment_collections ENABLE ROW LEVEL SECURITY;
ALTER TABLE lodge_commission_ledger ENABLE ROW LEVEL SECURITY;
ALTER TABLE lodge_commission_settlements ENABLE ROW LEVEL SECURITY;
ALTER TABLE lodge_commission_settlement_allocations ENABLE ROW LEVEL SECURITY;
ALTER TABLE lodge_commission_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE room_availability ENABLE ROW LEVEL SECURITY;
DO $$ DECLARE role_name TEXT; BEGIN
  FOREACH role_name IN ARRAY ARRAY['anon','authenticated'] LOOP
    IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname=role_name) THEN
      EXECUTE format('REVOKE ALL ON lodge_financial_adjustments,lodge_financial_entries,lodge_booking_financials,lodge_revenue_settlement_allocations,lodge_revenue_settlements,lodge_commission_ledger,lodge_commission_settlements,lodge_commission_settlement_allocations,lodge_commission_settings,payment_collections,bookings,room_availability FROM %I',role_name);
    END IF;
  END LOOP;
END $$;

CREATE INDEX IF NOT EXISTS bookings_lodge_financial_period_idx ON bookings(lodge_id,created_at,id);

-- Serialize the settlement budget as well as the charge being allocated.
CREATE OR REPLACE FUNCTION public.tuljai_guard_commission_allocation() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE led RECORD; st RECORD; ledger_allocated NUMERIC; settlement_allocated NUMERIC;
BEGIN
  SELECT id,lodge_id,status,commission_amount INTO led FROM lodge_commission_ledger WHERE id=NEW.ledger_id FOR UPDATE;
  SELECT id,lodge_id,amount INTO st FROM lodge_commission_settlements WHERE id=NEW.settlement_id FOR UPDATE;
  IF led.status='VOIDED' OR led.lodge_id IS DISTINCT FROM st.lodge_id THEN
    RAISE EXCEPTION 'Cannot allocate to a voided charge or a different lodge.';
  END IF;
  SELECT COALESCE(SUM(amount),0) INTO ledger_allocated FROM lodge_commission_settlement_allocations WHERE ledger_id=NEW.ledger_id AND id<>NEW.id;
  SELECT COALESCE(SUM(amount),0) INTO settlement_allocated FROM lodge_commission_settlement_allocations WHERE settlement_id=NEW.settlement_id AND id<>NEW.id;
  IF ledger_allocated+NEW.amount>led.commission_amount OR settlement_allocated+NEW.amount>st.amount THEN
    RAISE EXCEPTION 'Commission allocation exceeds the charge or settlement budget.';
  END IF;
  RETURN NEW;
END;
$$;

COMMIT;
