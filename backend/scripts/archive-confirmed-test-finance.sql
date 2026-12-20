-- Explicit, user-confirmed record IDs only. Source payments/journal entries are retained.
-- Set tuljai.trash_lodge_id, tuljai.trash_booking_ids and tuljai.trash_payout_ids
-- on the same connection. This script never initiates a payment or refund.
DO $$
DECLARE
  selected_lodge UUID := NULLIF(current_setting('tuljai.trash_lodge_id',true),'')::uuid;
  booking_ids JSONB := COALESCE(NULLIF(current_setting('tuljai.trash_booking_ids',true),''),'[]')::jsonb;
  payout_ids JSONB := COALESCE(NULLIF(current_setting('tuljai.trash_payout_ids',true),''),'[]')::jsonb;
  source_id UUID; source_booking public.bookings%ROWTYPE; source_payout public.lodge_revenue_settlements%ROWTYPE;
  trash_id UUID; reason TEXT := 'User-confirmed test data causing financial reconciliation alerts';
BEGIN
  IF selected_lodge IS NULL OR jsonb_typeof(booking_ids)<>'array' OR jsonb_typeof(payout_ids)<>'array'
    OR jsonb_array_length(booking_ids)+jsonb_array_length(payout_ids)=0 THEN
    RAISE EXCEPTION 'Provide the exact confirmed lodge and test record IDs.';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('lodge-finance:'||selected_lodge,0));
  PERFORM id FROM public.bookings WHERE lodge_id=selected_lodge ORDER BY id FOR UPDATE;
  FOR source_id IN SELECT value::uuid FROM jsonb_array_elements_text(booking_ids) LOOP
    SELECT * INTO STRICT source_booking FROM public.bookings WHERE id=source_id AND lodge_id=selected_lodge;
    IF EXISTS(SELECT 1 FROM public.finance_trash WHERE booking_id=source_id AND restored_at IS NULL) THEN CONTINUE; END IF;
    IF source_booking.status::text IN ('CHECKED_IN','PENDING_OWNER_APPROVAL') OR EXISTS(
      SELECT 1 FROM public.lodge_commission_ledger WHERE booking_id=source_id AND status='OUTSTANDING') THEN
      RAISE EXCEPTION 'Active stays or outstanding charges need a separate review before archiving.';
    END IF;
    INSERT INTO public.finance_trash(lodge_id,booking_id,previous_deleted_at,reason)
      VALUES(selected_lodge,source_id,source_booking.deleted_at,reason) RETURNING id INTO trash_id;
    UPDATE public.bookings SET deleted_at=CURRENT_TIMESTAMP,updated_at=CURRENT_TIMESTAMP WHERE id=source_id;
    INSERT INTO public.audit_logs(id,action,entity_type,entity_id,metadata,created_at,updated_at)
      VALUES(gen_random_uuid(),'TEST_FINANCE_ARCHIVED','finance_trash',trash_id,
        jsonb_build_object('lodgeId',selected_lodge,'bookingId',source_id,'reason',reason),CURRENT_TIMESTAMP,CURRENT_TIMESTAMP);
  END LOOP;
  FOR source_id IN SELECT value::uuid FROM jsonb_array_elements_text(payout_ids) LOOP
    SELECT * INTO STRICT source_payout FROM public.lodge_revenue_settlements WHERE id=source_id AND lodge_id=selected_lodge FOR UPDATE;
    IF EXISTS(SELECT 1 FROM public.finance_trash WHERE revenue_settlement_id=source_id AND restored_at IS NULL) THEN CONTINUE; END IF;
    IF source_payout.commission_settlement_id IS NOT NULL OR source_payout.commission_deducted<>0 OR EXISTS(
      SELECT 1 FROM public.lodge_revenue_settlement_allocations WHERE settlement_id=source_id) THEN
      RAISE EXCEPTION 'This payout has linked allocations; archive requires a separate review.';
    END IF;
    INSERT INTO public.finance_trash(lodge_id,revenue_settlement_id,reason)
      VALUES(selected_lodge,source_id,reason) RETURNING id INTO trash_id;
    INSERT INTO public.audit_logs(id,action,entity_type,entity_id,metadata,created_at,updated_at)
      VALUES(gen_random_uuid(),'TEST_FINANCE_ARCHIVED','finance_trash',trash_id,
        jsonb_build_object('lodgeId',selected_lodge,'payoutId',source_id,'reference',source_payout.reference,'reason',reason),CURRENT_TIMESTAMP,CURRENT_TIMESTAMP);
  END LOOP;
END;
$$;
