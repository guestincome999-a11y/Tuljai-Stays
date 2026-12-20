ALTER TABLE bookings ADD COLUMN payment_snapshot JSONB;
ALTER TABLE booking_locks ADD COLUMN payment_snapshot JSONB;

-- Reuse SystemSetting and the existing receipt/refund/commission tables.
INSERT INTO system_settings (id, key, value, is_public, description, created_at, updated_at)
SELECT gen_random_uuid(), 'payment_configuration', jsonb_build_object(
  'fullOnlineEnabled', COALESCE((SELECT (value #>> '{}')::boolean FROM system_settings WHERE key='enable_online_payments'), false),
  'payAtLodgeEnabled', true,
  'partialBookingEnabled', false,
  'partialBookingAdvanceAmount', 500,
  'partialBookingNonRefundable', true,
  'paymentPolicyText', 'The booking advance paid to confirm your reservation is non-refundable. In case of cancellation by the pilgrim, the advance amount will not be refunded. The remaining booking balance is payable directly at the lodge upon arrival.',
  'paymentPolicyVersion', 1,
  'configurationVersion', 1,
  'updatedAt', CURRENT_TIMESTAMP,
  'updatedBy', NULL
), true, 'Central payment modes and partial advance policy', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP
ON CONFLICT (key) DO NOTHING;

-- Apply the existing commission policy to the original booking value once
-- an advance is verified. Its booking-unique ledger row survives final collection.
CREATE OR REPLACE FUNCTION public.tuljai_commission_is_eligible(p_status text, p_payment_status text)
RETURNS boolean LANGUAGE sql IMMUTABLE AS $$
  SELECT (p_payment_status IN ('FULLY_PAID','ADVANCE_PAID') AND p_status NOT IN ('CANCELLED','REJECTED','EXPIRED'))
    OR (p_payment_status='PAY_AT_LODGE' AND p_status IN ('CHECKED_IN','CHECKED_OUT','COMPLETED'));
$$;

-- Extend the existing atomic payment/inventory/outbox commit; keep late-capture protection.
CREATE OR REPLACE FUNCTION commit_prepaid_booking(
  p_lock_code text, p_user uuid, p_order text, p_payment text,
  p_amount integer, p_currency text, p_details jsonb, p_commission numeric
) RETURNS TABLE(booking_id uuid, created_now boolean, snapshot jsonb)
LANGUAGE plpgsql SECURITY INVOKER SET search_path = public AS $$
DECLARE
  h booking_locks%ROWTYPE;
  l lodges%ROWTYPE;
  rt room_types%ROWTYPE;
  i payment_intents%ROWTYPE;
  chosen uuid;
  result_id uuid;
  code text;
BEGIN
  SELECT * INTO h FROM booking_locks WHERE lock_code=p_lock_code
    AND pilgrim_user_id=p_user AND provider_order_id=p_order;
  IF NOT FOUND OR h.order_amount IS NULL THEN
    RAISE EXCEPTION 'PAYMENT_HOLD_MISMATCH' USING ERRCODE='P0001';
  END IF;
  -- Same ordering as every other inventory writer: lodge shared, room type exclusive.
  PERFORM id FROM lodges WHERE id=h.lodge_id FOR SHARE;
  SELECT * INTO rt FROM room_types WHERE id=h.room_type_id FOR UPDATE;
  SELECT * INTO h FROM booking_locks WHERE id=h.id FOR UPDATE;
  SELECT b.id INTO result_id FROM bookings b WHERE b.source_lock_id=h.id;
  IF FOUND THEN
    IF NOT EXISTS (SELECT 1 FROM payment_collections c WHERE c.booking_id=result_id
      AND c.provider_order_id=p_order AND c.provider_payment_id=p_payment) THEN
      RAISE EXCEPTION 'PAYMENT_REFERENCE_MISMATCH' USING ERRCODE='P0001';
    END IF;
    RETURN QUERY SELECT result_id,false,prepaid_booking_snapshot(result_id,p_user);
    RETURN;
  END IF;
  SELECT * INTO l FROM lodges WHERE id=h.lodge_id;
  SELECT * INTO i FROM payment_intents WHERE provider_order_id=p_order
    AND pilgrim_user_id=p_user AND lock_code=p_lock_code FOR UPDATE;
  IF NOT FOUND OR i.guest_details IS DISTINCT FROM p_details THEN
    RAISE EXCEPTION 'GUEST_DETAILS_NOT_PREPARED' USING ERRCODE='P0001';
  END IF;
  IF i.status='REFUNDED' OR i.last_error='LATE_CAPTURE_REFUND_PENDING' THEN
    RAISE EXCEPTION 'PAYMENT_ALREADY_REFUNDED' USING ERRCODE='P0001';
  END IF;
  IF p_currency<>'INR' OR p_amount<>round(h.order_amount*100) THEN
    RAISE EXCEPTION 'PAYMENT_AMOUNT_MISMATCH' USING ERRCODE='P0001';
  END IF;
  IF h.payment_snapshot IS NOT NULL THEN
    IF h.payment_snapshot->>'mode' IS DISTINCT FROM p_details->>'paymentMethod'
      OR (h.payment_snapshot->>'onlineAmount')::numeric IS DISTINCT FROM h.order_amount
      OR (h.payment_snapshot->>'totalAmount')::numeric <> h.order_amount+(h.payment_snapshot->>'lodgeAmount')::numeric THEN
      RAISE EXCEPTION 'PAYMENT_AMOUNT_MISMATCH' USING ERRCODE='P0001';
    END IF;
    IF h.payment_snapshot->>'mode'='PARTIAL' AND (
      h.payment_snapshot->>'policyAcceptedAt' IS NULL
      OR h.payment_snapshot->>'policyAcceptedBy' IS DISTINCT FROM p_user::text
      OR (h.payment_snapshot->>'lodgeAmount')::numeric<=0
      OR h.order_amount<=0
      OR p_details->>'partialPolicyAccepted' IS DISTINCT FROM 'true'
      OR p_details->>'paymentPolicyVersion' IS DISTINCT FROM h.payment_snapshot->'configuration'->>'paymentPolicyVersion') THEN
      RAISE EXCEPTION 'PAYMENT_AMOUNT_MISMATCH' USING ERRCODE='P0001';
    END IF;
  END IF;
  IF h.status<>'ACTIVE' AND h.check_out_date<=(CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Kolkata')::date THEN
    RAISE EXCEPTION 'RESERVATION_DATES_PASSED' USING ERRCODE='P0001';
  END IF;
  IF NOT l.is_active OR l.deleted_at IS NOT NULL OR l.status<>'VERIFIED'
    OR l.verification_status<>'VERIFIED' OR NOT rt.is_active OR rt.deleted_at IS NOT NULL
    OR (p_details->>'numberOfAdults')::integer>rt.capacity_adults
    OR (p_details->>'numberOfChildren')::integer>rt.capacity_children THEN
    RAISE EXCEPTION 'ROOM_UNAVAILABLE_AFTER_PAYMENT' USING ERRCODE='P0001';
  END IF;
  IF EXISTS (SELECT 1 FROM bookings b WHERE b.pilgrim_user_id=p_user
    AND b.lodge_id=h.lodge_id AND b.room_type_id=h.room_type_id
    AND b.check_in_date=h.check_in_date AND b.check_out_date=h.check_out_date
    AND b.source_lock_id<>h.id AND b.created_at>=h.created_at
    AND b.status IN ('ACCEPTED','QR_GENERATED','CHECKED_IN') AND b.payment_status IN ('FULLY_PAID','ADVANCE_PAID')) THEN
    RAISE EXCEPTION 'PAYMENT_OBLIGATION_ALREADY_CONFIRMED' USING ERRCODE='P0001';
  END IF;
  -- If protection was released by an older expiry path, other active type-level
  -- holds also consume capacity. Active protected holds already own their slot.
  IF h.status<>'ACTIVE' OR (h.expires_at<=CURRENT_TIMESTAMP AND NOT h.payment_protected) THEN
    IF (SELECT count(*) FROM rooms r WHERE r.lodge_id=h.lodge_id AND r.room_type_id=h.room_type_id
      AND r.deleted_at IS NULL AND r.is_active AND r.status NOT IN ('OCCUPIED','MAINTENANCE','BLOCKED')
      AND NOT EXISTS (SELECT 1 FROM room_availability a WHERE a.room_id=r.id
        AND a.date>=h.check_in_date AND a.date<h.check_out_date AND a.status<>'AVAILABLE')
      AND NOT EXISTS (SELECT 1 FROM booking_locks x WHERE x.room_id=r.id AND x.id<>h.id
        AND x.status='ACTIVE' AND (x.expires_at>CURRENT_TIMESTAMP OR x.payment_protected)
        AND x.check_in_date<h.check_out_date AND x.check_out_date>h.check_in_date)
      AND NOT EXISTS (SELECT 1 FROM bookings b WHERE b.room_id=r.id AND b.deleted_at IS NULL
        AND b.status IN ('PENDING_OWNER_APPROVAL','ACCEPTED','QR_GENERATED','CHECKED_IN')
        AND b.check_in_date<h.check_out_date AND b.check_out_date>h.check_in_date))
      <= (SELECT count(*) FROM booking_locks x WHERE x.id<>h.id AND x.room_type_id=h.room_type_id
        AND x.room_id IS NULL AND x.status='ACTIVE' AND (x.expires_at>CURRENT_TIMESTAMP OR x.payment_protected)
        AND x.check_in_date<h.check_out_date AND x.check_out_date>h.check_in_date)
        + (SELECT count(*) FROM bookings b WHERE b.room_type_id=h.room_type_id AND b.room_id IS NULL
          AND b.deleted_at IS NULL AND b.status IN ('PENDING_OWNER_APPROVAL','ACCEPTED','QR_GENERATED','CHECKED_IN')
          AND b.check_in_date<h.check_out_date AND b.check_out_date>h.check_in_date) THEN
      RAISE EXCEPTION 'ROOM_UNAVAILABLE_AFTER_PAYMENT' USING ERRCODE='P0001';
    END IF;
  END IF;
  IF h.status NOT IN ('ACTIVE','EXPIRED','RELEASED') THEN
    RAISE EXCEPTION 'PAYMENT_HOLD_CONSUMED' USING ERRCODE='P0001';
  END IF;
  SELECT r.id INTO chosen FROM rooms r WHERE r.lodge_id=h.lodge_id AND r.room_type_id=h.room_type_id
    AND r.deleted_at IS NULL AND r.is_active AND r.status NOT IN ('OCCUPIED','MAINTENANCE','BLOCKED')
    AND NOT EXISTS (SELECT 1 FROM room_availability a WHERE a.room_id=r.id
      AND a.date>=h.check_in_date AND a.date<h.check_out_date AND a.status<>'AVAILABLE')
    AND NOT EXISTS (SELECT 1 FROM booking_locks x WHERE x.room_id=r.id AND x.id<>h.id
      AND x.status='ACTIVE' AND (x.expires_at>CURRENT_TIMESTAMP OR x.payment_protected)
      AND x.check_in_date<h.check_out_date AND x.check_out_date>h.check_in_date)
    AND NOT EXISTS (SELECT 1 FROM bookings b WHERE b.room_id=r.id AND b.deleted_at IS NULL
      AND b.status IN ('PENDING_OWNER_APPROVAL','ACCEPTED','QR_GENERATED','CHECKED_IN')
      AND b.check_in_date<h.check_out_date AND b.check_out_date>h.check_in_date)
    ORDER BY r.id LIMIT 1 FOR UPDATE SKIP LOCKED;
  IF chosen IS NULL THEN
    RAISE EXCEPTION 'ROOM_UNAVAILABLE_AFTER_PAYMENT' USING ERRCODE='P0001';
  END IF;
  result_id:=gen_random_uuid();
  -- Longer random suffix avoids a separate pre-insert uniqueness query.
  code:='TJS-'||extract(year FROM CURRENT_TIMESTAMP)::text||'-'||upper(substr(replace(result_id::text,'-',''),1,12));
  INSERT INTO bookings(id,booking_code,source_lock_id,pilgrim_user_id,lodge_id,room_type_id,room_id,
    city_id,status,guest_name,guest_phone,guest_email,guest_address,number_of_adults,number_of_children,
    total_guests,check_in_date,check_out_date,checkout_date_flexible,special_request,total_amount,advance_amount,balance_amount,payment_snapshot,
    commission_amount,payment_status,accepted_by_user_id,updated_at)
  VALUES(result_id,code,h.id,p_user,h.lodge_id,h.room_type_id,chosen,l.city_id,'ACCEPTED',
    p_details->>'guestName',p_details->>'guestPhone',p_details->>'guestEmail',p_details->>'guestAddress',
    (p_details->>'numberOfAdults')::integer,(p_details->>'numberOfChildren')::integer,
    (p_details->>'numberOfAdults')::integer+(p_details->>'numberOfChildren')::integer,
    h.check_in_date,h.check_out_date,coalesce((p_details->>'checkoutDateFlexible')::boolean,false),
    p_details->>'specialRequest',coalesce((h.payment_snapshot->>'totalAmount')::numeric,h.order_amount),
    CASE WHEN h.payment_snapshot->>'mode'='PARTIAL' THEN h.order_amount END,
    coalesce((h.payment_snapshot->>'lodgeAmount')::numeric,0),h.payment_snapshot,p_commission,
    CASE WHEN h.payment_snapshot->>'mode'='PARTIAL' THEN 'ADVANCE_PAID'::"PaymentStatus" ELSE 'FULLY_PAID'::"PaymentStatus" END,p_user,CURRENT_TIMESTAMP);
  INSERT INTO booking_guests(id,booking_id,full_name,phone,id_proof_storage_path,id_proof_original_name,
    id_proof_mime_type,id_proof_size_bytes,is_primary_guest,updated_at)
  VALUES(gen_random_uuid(),result_id,p_details->>'guestName',p_details->>'guestPhone',
    p_details->>'guestIdProofStoragePath',p_details->>'guestIdProofOriginalName',
    p_details->>'guestIdProofMimeType',(p_details->>'guestIdProofSizeBytes')::integer,true,CURRENT_TIMESTAMP);
  UPDATE rooms SET status='CONFIRMED',updated_at=CURRENT_TIMESTAMP WHERE id=chosen;
  UPDATE booking_locks SET status='CONSUMED',payment_protected=false,updated_at=CURRENT_TIMESTAMP WHERE id=h.id;
  INSERT INTO room_status_history(id,room_id,from_status,to_status,reason,booking_id,actor_user_id)
    VALUES(gen_random_uuid(),chosen,'AVAILABLE','CONFIRMED','BOOKING_ACCEPTED',result_id,p_user);
  INSERT INTO booking_history(id,booking_id,to_status,action,actor_user_id,notes,updated_at)
    VALUES(gen_random_uuid(),result_id,'ACCEPTED','BOOKING_CREATED',p_user,
      'Created directly as accepted after a successful prepaid Razorpay payment',CURRENT_TIMESTAMP);
  INSERT INTO payment_collections(booking_id,method,provider,amount,status,provider_order_id,
    provider_payment_id,provider_reference,paid_at)
    VALUES(result_id,'ONLINE','RAZORPAY',h.order_amount,'PAID',p_order,p_payment,p_order,CURRENT_TIMESTAMP);
  UPDATE payment_intents SET booking_id=result_id,provider_payment_id=p_payment,status='CONFIRMED',
    guest_details=NULL,last_error=NULL,updated_at=CURRENT_TIMESTAMP WHERE provider_order_id=p_order;
  INSERT INTO audit_logs(id,action,actor_user_id,entity_id,entity_type,updated_at)
    VALUES(gen_random_uuid(),'BOOKING_CREATED',p_user,result_id,'booking',CURRENT_TIMESTAMP);
  INSERT INTO booking_delivery_jobs(id,booking_id,type,recipient,status,last_error,updated_at)
    VALUES(gen_random_uuid(),result_id,'CONFIRMATION_EVENTS',NULL,'PENDING',NULL,CURRENT_TIMESTAMP),
      (gen_random_uuid(),result_id,'CONFIRMATION_EMAIL',p_details->>'guestEmail',
        CASE WHEN nullif(p_details->>'guestEmail','') IS NULL THEN 'SKIPPED' ELSE 'PENDING' END,
        CASE WHEN nullif(p_details->>'guestEmail','') IS NULL THEN 'NO_RECIPIENT' END,CURRENT_TIMESTAMP);
  RETURN QUERY SELECT result_id,true,prepaid_booking_snapshot(result_id,p_user);
END $$;
