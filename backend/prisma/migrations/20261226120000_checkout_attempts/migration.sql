BEGIN;

ALTER TABLE payment_intents
  ADD COLUMN payment_snapshot jsonb,
  ADD COLUMN checkout_request_key text,
  ADD COLUMN order_request_reference text,
  ADD COLUMN superseded_at timestamp(3),
  ADD COLUMN verified_at timestamp(3);
UPDATE payment_intents i SET payment_snapshot=h.payment_snapshot
FROM booking_locks h WHERE h.lock_code=i.lock_code AND h.provider_order_id=i.provider_order_id
  AND h.payment_snapshot IS NOT NULL;
DROP INDEX payment_intents_lock_code_key;
CREATE UNIQUE INDEX payment_intents_lock_code_checkout_request_key_key
  ON payment_intents(lock_code, checkout_request_key);
CREATE UNIQUE INDEX payment_intents_order_request_reference_key
  ON payment_intents(order_request_reference);
CREATE INDEX payment_intents_lock_code_created_at_idx ON payment_intents(lock_code, created_at DESC);

CREATE TABLE checkout_requests (
  pilgrim_user_id uuid NOT NULL,
  key text NOT NULL,
  lock_code text NOT NULL,
  online_order_id text,
  partial_order_id text,
  created_at timestamp(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (pilgrim_user_id, key)
);

ALTER TABLE checkout_requests ENABLE ROW LEVEL SECURITY;
DO $$ DECLARE role_name text; BEGIN
  FOREACH role_name IN ARRAY ARRAY['anon','authenticated'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname=role_name) THEN
      EXECUTE format('REVOKE ALL ON checkout_requests FROM %I', role_name);
    END IF;
  END LOOP;
END $$;

-- Keep the newest live reservation per pilgrim. Financial records and legacy
-- order references remain available for verified late capture and refund.
UPDATE booking_locks SET status='EXPIRED', payment_protected=false, updated_at=CURRENT_TIMESTAMP
  WHERE status='ACTIVE' AND expires_at<=timezone('UTC',CURRENT_TIMESTAMP);
WITH ranked AS (
  SELECT id, row_number() OVER (
    PARTITION BY pilgrim_user_id ORDER BY payment_protected DESC, created_at DESC, id DESC
  ) AS position
  FROM booking_locks WHERE status='ACTIVE' AND pilgrim_user_id IS NOT NULL
)
UPDATE booking_locks h SET status='RELEASED', payment_protected=false, updated_at=CURRENT_TIMESTAMP
FROM ranked WHERE ranked.id=h.id AND ranked.position>1;
CREATE INDEX booking_locks_active_room_type_idx
  ON booking_locks(room_type_id, check_in_date, check_out_date, expires_at)
  WHERE status='ACTIVE' AND room_id IS NULL;
CREATE UNIQUE INDEX booking_locks_one_active_pilgrim_idx
  ON booking_locks(pilgrim_user_id) WHERE status='ACTIVE' AND pilgrim_user_id IS NOT NULL;

-- Reserve inventory, bind the request key and audit the change in one database call.
CREATE FUNCTION acquire_checkout_hold(
  p_user uuid, p_lodge uuid, p_type uuid, p_in date, p_out date,
  p_key text, p_new_code text, p_ttl integer
) RETURNS TABLE(hold jsonb, inventory_ms double precision, error_code text)
LANGUAGE plpgsql SECURITY INVOKER SET search_path=public AS $$
DECLARE
  existing booking_locks%ROWTYPE;
  active_hold booking_locks%ROWTYPE;
  started timestamptz;
  available bigint;
  current_time_utc timestamp;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('payment:'||p_user::text,0));
  current_time_utc := timezone('UTC',clock_timestamp());
  IF p_key IS NOT NULL THEN
    SELECT h.* INTO existing FROM checkout_requests q JOIN booking_locks h ON h.lock_code=q.lock_code
      WHERE q.pilgrim_user_id=p_user AND q.key=p_key;
    IF NOT FOUND THEN
      SELECT h.* INTO existing FROM booking_locks h WHERE h.pilgrim_user_id=p_user AND h.checkout_attempt_key=p_key;
    END IF;
    IF FOUND THEN
      IF (existing.lodge_id,existing.room_type_id,existing.check_in_date,existing.check_out_date)
        IS DISTINCT FROM (p_lodge,p_type,p_in,p_out) THEN
        RETURN QUERY SELECT NULL::jsonb, 0::double precision, 'KEY_MISMATCH'::text; RETURN;
      END IF;
      IF existing.status<>'CONSUMED' AND (existing.status<>'ACTIVE' OR existing.expires_at<=current_time_utc) THEN
        RETURN QUERY SELECT NULL::jsonb, 0::double precision, 'EXPIRED'::text; RETURN;
      END IF;
      RETURN QUERY SELECT to_jsonb(existing), 0::double precision, NULL::text;
      RETURN;
    END IF;
  END IF;

  PERFORM id FROM lodges WHERE id=p_lodge AND is_active AND deleted_at IS NULL
    AND status='VERIFIED' AND verification_status='VERIFIED' FOR SHARE;
  IF NOT FOUND THEN RETURN QUERY SELECT NULL::jsonb, 0::double precision, 'ROOM_UNAVAILABLE'::text; RETURN; END IF;
  PERFORM id FROM room_types WHERE id=p_type AND lodge_id=p_lodge AND is_active AND deleted_at IS NULL FOR UPDATE;
  IF NOT FOUND THEN RETURN QUERY SELECT NULL::jsonb, 0::double precision, 'ROOM_UNAVAILABLE'::text; RETURN; END IF;
  current_time_utc := timezone('UTC',clock_timestamp());
  SELECT h.* INTO active_hold FROM booking_locks h WHERE h.pilgrim_user_id=p_user AND h.status='ACTIVE';

  IF active_hold.expires_at>current_time_utc AND
    (active_hold.lodge_id,active_hold.room_type_id,active_hold.check_in_date,active_hold.check_out_date)
    IS NOT DISTINCT FROM (p_lodge,p_type,p_in,p_out) THEN
    existing := active_hold;
    inventory_ms := 0;
  ELSE
    -- Older clients created an unpaid booking before opening Razorpay. Its
    -- financial attempt remains recoverable when the same pilgrim starts anew.
    WITH expired AS (
      UPDATE bookings b SET status='EXPIRED',updated_at=current_time_utc
      WHERE b.pilgrim_user_id=p_user AND b.lodge_id=p_lodge AND b.room_type_id=p_type
        AND b.check_in_date<p_out AND b.check_out_date>p_in AND b.deleted_at IS NULL
        AND b.status='PENDING_OWNER_APPROVAL' AND b.payment_status IN ('PENDING','FAILED')
        AND b.room_id IS NULL
        AND EXISTS (SELECT 1 FROM payment_collections c WHERE c.booking_id=b.id
          AND c.method='ONLINE' AND c.provider='RAZORPAY' AND c.status IN ('PENDING','FAILED'))
        AND NOT EXISTS (SELECT 1 FROM payment_collections c WHERE c.booking_id=b.id
          AND c.status IN ('PAID','REFUNDED'))
      RETURNING b.id
    )
    INSERT INTO booking_history(id,booking_id,from_status,to_status,action,actor_user_id,notes,updated_at)
      SELECT gen_random_uuid(),id,'PENDING_OWNER_APPROVAL','EXPIRED','BOOKING_EXPIRED',p_user,
        'Provisional reservation replaced by a new checkout',current_time_utc FROM expired;
    IF EXISTS (SELECT 1 FROM bookings b WHERE b.pilgrim_user_id=p_user AND b.lodge_id=p_lodge
      AND b.room_type_id=p_type AND b.check_in_date=p_in AND b.check_out_date=p_out AND b.deleted_at IS NULL
      AND b.status IN ('PENDING_OWNER_APPROVAL','ACCEPTED','QR_GENERATED','CHECKED_IN')) THEN
      RETURN QUERY SELECT NULL::jsonb, 0::double precision, 'ALREADY_BOOKED'::text; RETURN;
    END IF;
    started := clock_timestamp();
    SELECT count(*) INTO available FROM rooms r WHERE r.lodge_id=p_lodge AND r.room_type_id=p_type
      AND r.deleted_at IS NULL AND r.is_active AND r.status NOT IN ('OCCUPIED','MAINTENANCE','BLOCKED')
      AND NOT EXISTS (SELECT 1 FROM room_availability a WHERE a.room_id=r.id
        AND a.date>=p_in AND a.date<p_out AND a.status<>'AVAILABLE')
      AND NOT EXISTS (SELECT 1 FROM booking_locks h WHERE h.room_id=r.id AND h.id IS DISTINCT FROM active_hold.id
        AND h.status='ACTIVE' AND h.expires_at>current_time_utc AND h.check_in_date<p_out AND h.check_out_date>p_in)
      AND NOT EXISTS (SELECT 1 FROM bookings b WHERE b.room_id=r.id AND b.deleted_at IS NULL
        AND b.status IN ('PENDING_OWNER_APPROVAL','ACCEPTED','QR_GENERATED','CHECKED_IN')
        AND b.check_in_date<p_out AND b.check_out_date>p_in);
    available := available - (SELECT count(*) FROM booking_locks h WHERE h.room_type_id=p_type
      AND h.room_id IS NULL AND h.id IS DISTINCT FROM active_hold.id AND h.status='ACTIVE'
      AND h.expires_at>current_time_utc AND h.check_in_date<p_out AND h.check_out_date>p_in)
      - (SELECT count(*) FROM bookings b WHERE b.room_type_id=p_type AND b.room_id IS NULL
      AND b.deleted_at IS NULL AND b.status IN ('PENDING_OWNER_APPROVAL','ACCEPTED','QR_GENERATED','CHECKED_IN')
      AND b.check_in_date<p_out AND b.check_out_date>p_in);
    inventory_ms := extract(epoch FROM clock_timestamp()-started)*1000;
    IF available<1 THEN RETURN QUERY SELECT NULL::jsonb, inventory_ms, 'INVENTORY_CONFLICT'::text; RETURN; END IF;

    UPDATE booking_locks h SET
      status=CASE WHEN h.expires_at<=current_time_utc THEN 'EXPIRED'::"BookingLockStatus" ELSE 'RELEASED'::"BookingLockStatus" END,
      payment_protected=false,updated_at=current_time_utc
      WHERE h.id=active_hold.id AND h.pilgrim_user_id=p_user AND h.status='ACTIVE';
    INSERT INTO booking_locks(id,lock_code,pilgrim_user_id,lodge_id,room_type_id,check_in_date,check_out_date,
      expires_at,checkout_attempt_key,created_at,updated_at)
      VALUES(gen_random_uuid(),p_new_code,p_user,p_lodge,p_type,p_in,p_out,
        current_time_utc+make_interval(secs=>p_ttl),p_key,current_time_utc,current_time_utc)
      RETURNING * INTO existing;
    INSERT INTO audit_logs(id,action,actor_user_id,entity_id,entity_type,metadata,updated_at)
      VALUES(gen_random_uuid(),'BOOKING_LOCK_CREATED',p_user,existing.id,'booking_lock',
        jsonb_build_object('expiresAt',existing.expires_at),current_time_utc);
  END IF;
  IF p_key IS NOT NULL THEN
    INSERT INTO checkout_requests (pilgrim_user_id,key,lock_code,created_at)
      VALUES(p_user,p_key,existing.lock_code,current_time_utc);
  END IF;
  RETURN QUERY SELECT to_jsonb(existing), inventory_ms, NULL::text;
END $$;
REVOKE EXECUTE ON FUNCTION acquire_checkout_hold(uuid,uuid,uuid,date,date,text,text,integer) FROM PUBLIC;
DO $$ DECLARE role_name text; BEGIN
  FOREACH role_name IN ARRAY ARRAY['anon','authenticated'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname=role_name) THEN
      EXECUTE format('REVOKE EXECUTE ON FUNCTION acquire_checkout_hold(uuid,uuid,uuid,date,date,text,text,integer) FROM %I',role_name);
    END IF;
  END LOOP;
END $$;

-- Record a provider order once. Gateway I/O takes place outside this lock.
CREATE FUNCTION bind_checkout_order(
  p_lock uuid, p_user uuid, p_order text, p_amount numeric, p_currency text,
  p_snapshot jsonb, p_request_key text, p_reference text, p_hold_seconds integer
) RETURNS TABLE(reference_number text, expires_at timestamp(3))
LANGUAGE plpgsql SECURITY INVOKER SET search_path=public AS $$
DECLARE
  h booking_locks%ROWTYPE;
  saved_reference text;
  current_time_utc timestamp;
  new_expiry timestamp;
BEGIN
  SELECT * INTO h FROM booking_locks WHERE id=p_lock AND pilgrim_user_id=p_user;
  IF NOT FOUND THEN RETURN; END IF;
  PERFORM id FROM lodges WHERE id=h.lodge_id AND is_active AND deleted_at IS NULL
    AND status='VERIFIED' AND verification_status='VERIFIED' FOR SHARE;
  IF NOT FOUND THEN RETURN; END IF;
  PERFORM id FROM room_types WHERE id=h.room_type_id AND is_active AND deleted_at IS NULL FOR UPDATE;
  IF NOT FOUND THEN RETURN; END IF;
  SELECT * INTO h FROM booking_locks WHERE id=p_lock FOR UPDATE;
  current_time_utc := timezone('UTC',clock_timestamp());
  IF h.status<>'ACTIVE' OR h.expires_at<=current_time_utc THEN RETURN; END IF;

  SELECT i.reference_number INTO saved_reference FROM payment_intents i
    WHERE i.provider_order_id=p_order AND i.lock_code=h.lock_code;
  IF FOUND THEN
    IF p_request_key IS NOT NULL THEN
      UPDATE checkout_requests SET
        online_order_id=CASE WHEN p_snapshot->>'mode'='ONLINE' THEN coalesce(online_order_id,p_order) ELSE online_order_id END,
        partial_order_id=CASE WHEN p_snapshot->>'mode'='PARTIAL' THEN coalesce(partial_order_id,p_order) ELSE partial_order_id END
      WHERE pilgrim_user_id=p_user AND key=split_part(p_request_key,':',1) AND lock_code=h.lock_code;
    END IF;
    RETURN QUERY SELECT saved_reference,h.expires_at;
    RETURN;
  END IF;

  new_expiry := greatest(h.expires_at,h.created_at+make_interval(secs=>p_hold_seconds));
  IF new_expiry>h.expires_at THEN
    UPDATE booking_locks SET expires_at=new_expiry,updated_at=current_time_utc WHERE id=h.id;
  END IF;
  INSERT INTO payment_intents AS i (id,lock_code,pilgrim_user_id,provider_order_id,amount,currency,
    payment_snapshot,checkout_request_key,order_request_reference,next_check_at,created_at,updated_at)
  VALUES (gen_random_uuid(),h.lock_code,p_user,p_order,p_amount,p_currency,
    p_snapshot,p_request_key,p_reference,current_time_utc,current_time_utc,current_time_utc)
  RETURNING i.reference_number INTO saved_reference;
  UPDATE payment_intents i SET superseded_at=current_time_utc,updated_at=current_time_utc
    WHERE i.lock_code=h.lock_code AND i.provider_order_id<>p_order AND i.superseded_at IS NULL
    AND i.status IN ('PENDING','RECOVERY_REQUIRED');
  IF p_request_key IS NOT NULL THEN
    UPDATE checkout_requests SET
      online_order_id=CASE WHEN p_snapshot->>'mode'='ONLINE' THEN coalesce(online_order_id,p_order) ELSE online_order_id END,
      partial_order_id=CASE WHEN p_snapshot->>'mode'='PARTIAL' THEN coalesce(partial_order_id,p_order) ELSE partial_order_id END
    WHERE pilgrim_user_id=p_user AND key=split_part(p_request_key,':',1) AND lock_code=h.lock_code;
  END IF;
  RETURN QUERY SELECT saved_reference,new_expiry;
END $$;
REVOKE EXECUTE ON FUNCTION bind_checkout_order(uuid,uuid,text,numeric,text,jsonb,text,text,integer) FROM PUBLIC;
DO $$ DECLARE role_name text; BEGIN
  FOREACH role_name IN ARRAY ARRAY['anon','authenticated'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname=role_name) THEN
      EXECUTE format('REVOKE EXECUTE ON FUNCTION bind_checkout_order(uuid,uuid,text,numeric,text,jsonb,text,text,integer) FROM %I',role_name);
    END IF;
  END LOOP;
END $$;

-- Keep the existing booking, inventory and receipt transaction and function privileges.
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
    AND pilgrim_user_id=p_user;
  IF NOT FOUND THEN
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
  -- Legacy orders retain their original lock snapshot. New orders own their terms.
  IF i.payment_snapshot IS NULL AND h.provider_order_id IS DISTINCT FROM p_order THEN
    RAISE EXCEPTION 'PAYMENT_HOLD_MISMATCH' USING ERRCODE='P0001';
  END IF;
  h.payment_snapshot := coalesce(i.payment_snapshot, h.payment_snapshot);
  h.order_amount := i.amount;
  IF p_currency IS DISTINCT FROM i.currency OR p_currency<>'INR' OR p_amount<>round(i.amount*100) THEN
    RAISE EXCEPTION 'PAYMENT_AMOUNT_MISMATCH' USING ERRCODE='P0001';
  END IF;
  IF h.payment_snapshot IS NOT NULL THEN
    IF h.payment_snapshot->>'mode' IS DISTINCT FROM p_details->>'paymentMethod'
      OR (h.payment_snapshot->>'onlineAmount')::numeric IS DISTINCT FROM h.order_amount
      OR (h.payment_snapshot->>'totalAmount')::numeric <> h.order_amount+(h.payment_snapshot->>'lodgeAmount')::numeric THEN
      RAISE EXCEPTION 'PAYMENT_AMOUNT_MISMATCH' USING ERRCODE='P0001';
    END IF;
    IF h.payment_snapshot->>'mode'='PARTIAL' THEN
      IF (h.payment_snapshot->>'lodgeAmount')::numeric IS NULL
        OR (h.payment_snapshot->>'lodgeAmount')::numeric<=0
        OR h.order_amount<=0
        OR h.payment_snapshot->'configuration'->>'paymentPolicyVersion' IS NULL
        OR p_details->>'paymentPolicyVersion' IS DISTINCT FROM h.payment_snapshot->'configuration'->>'paymentPolicyVersion' THEN
        RAISE EXCEPTION 'PAYMENT_AMOUNT_MISMATCH' USING ERRCODE='P0001';
      END IF;
      -- Only older clients supply checkbox evidence. Never create an acceptance
      -- timestamp or attribute a checkbox action to a guest who paid directly.
      IF p_details ? 'partialPolicyAccepted' THEN
        IF p_details->'partialPolicyAccepted' IS DISTINCT FROM 'true'::jsonb
          OR h.payment_snapshot->>'policyAcceptedAt' IS NULL
          OR h.payment_snapshot->>'policyAcceptedBy' IS DISTINCT FROM p_user::text THEN
          RAISE EXCEPTION 'PAYMENT_AMOUNT_MISMATCH' USING ERRCODE='P0001';
        END IF;
      ELSE
        h.payment_snapshot := h.payment_snapshot || '{"policySource":"TERMS_AND_CONDITIONS"}'::jsonb;
      END IF;
    END IF;
  END IF;
  IF h.check_out_date<=(CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Kolkata')::date THEN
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
    AND b.source_lock_id IS DISTINCT FROM h.id AND b.deleted_at IS NULL
    AND b.status IN ('PENDING_OWNER_APPROVAL','ACCEPTED','QR_GENERATED','CHECKED_IN')) THEN
    RAISE EXCEPTION 'PAYMENT_OBLIGATION_ALREADY_CONFIRMED' USING ERRCODE='P0001';
  END IF;
  IF EXISTS (SELECT 1 FROM booking_locks x WHERE x.id<>h.id AND x.pilgrim_user_id=p_user
    AND x.lodge_id=h.lodge_id AND x.room_type_id=h.room_type_id
    AND x.check_in_date=h.check_in_date AND x.check_out_date=h.check_out_date
    AND x.status='ACTIVE' AND x.expires_at>timezone('UTC',CURRENT_TIMESTAMP)) THEN
    RAISE EXCEPTION 'PAYMENT_OBLIGATION_ALREADY_CONFIRMED' USING ERRCODE='P0001';
  END IF;
  -- Check capacity under the room-type lock, including any newer checkout.
  IF h.room_id IS NULL OR h.status<>'ACTIVE' OR h.expires_at<=timezone('UTC',CURRENT_TIMESTAMP) THEN
    IF (SELECT count(*) FROM rooms r WHERE r.lodge_id=h.lodge_id AND r.room_type_id=h.room_type_id
      AND r.deleted_at IS NULL AND r.is_active AND r.status NOT IN ('OCCUPIED','MAINTENANCE','BLOCKED')
      AND NOT EXISTS (SELECT 1 FROM room_availability a WHERE a.room_id=r.id
        AND a.date>=h.check_in_date AND a.date<h.check_out_date AND a.status<>'AVAILABLE')
      AND NOT EXISTS (SELECT 1 FROM booking_locks x WHERE x.room_id=r.id AND x.id<>h.id
        AND x.status='ACTIVE' AND x.expires_at>timezone('UTC',CURRENT_TIMESTAMP)
        AND x.check_in_date<h.check_out_date AND x.check_out_date>h.check_in_date)
      AND NOT EXISTS (SELECT 1 FROM bookings b WHERE b.room_id=r.id AND b.deleted_at IS NULL
        AND b.status IN ('PENDING_OWNER_APPROVAL','ACCEPTED','QR_GENERATED','CHECKED_IN')
        AND b.check_in_date<h.check_out_date AND b.check_out_date>h.check_in_date))
      <= (SELECT count(*) FROM booking_locks x WHERE x.id<>h.id AND x.room_type_id=h.room_type_id
        AND x.room_id IS NULL AND x.status='ACTIVE' AND x.expires_at>timezone('UTC',CURRENT_TIMESTAMP)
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
      AND x.status='ACTIVE' AND x.expires_at>timezone('UTC',CURRENT_TIMESTAMP)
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
  UPDATE booking_locks SET status='CONSUMED',payment_protected=false,updated_at=CURRENT_TIMESTAMP WHERE id=h.id;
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
  INSERT INTO room_status_history(id,room_id,from_status,to_status,reason,booking_id,actor_user_id)
    VALUES(gen_random_uuid(),chosen,'AVAILABLE','CONFIRMED','BOOKING_ACCEPTED',result_id,p_user);
  INSERT INTO booking_history(id,booking_id,to_status,action,actor_user_id,notes,updated_at)
    VALUES(gen_random_uuid(),result_id,'ACCEPTED','BOOKING_CREATED',p_user,
      'Created directly as accepted after a successful prepaid Razorpay payment',CURRENT_TIMESTAMP);
  INSERT INTO payment_collections(booking_id,method,provider,amount,status,provider_order_id,
    provider_payment_id,provider_reference,paid_at)
    VALUES(result_id,'ONLINE','RAZORPAY',h.order_amount,'PAID',p_order,p_payment,p_order,CURRENT_TIMESTAMP);
  UPDATE payment_intents SET booking_id=result_id,provider_payment_id=p_payment,status='CONFIRMED',
    guest_details=NULL,last_error=NULL,verified_at=CURRENT_TIMESTAMP,updated_at=CURRENT_TIMESTAMP WHERE provider_order_id=p_order;
  INSERT INTO audit_logs(id,action,actor_user_id,entity_id,entity_type,updated_at)
    VALUES(gen_random_uuid(),'BOOKING_CREATED',p_user,result_id,'booking',CURRENT_TIMESTAMP);
  INSERT INTO booking_delivery_jobs(id,booking_id,type,recipient,status,last_error,updated_at)
    VALUES(gen_random_uuid(),result_id,'CONFIRMATION_EVENTS',NULL,'PENDING',NULL,CURRENT_TIMESTAMP),
      (gen_random_uuid(),result_id,'CONFIRMATION_EMAIL',p_details->>'guestEmail',
        CASE WHEN nullif(p_details->>'guestEmail','') IS NULL THEN 'SKIPPED' ELSE 'PENDING' END,
        CASE WHEN nullif(p_details->>'guestEmail','') IS NULL THEN 'NO_RECIPIENT' END,CURRENT_TIMESTAMP);
  RETURN QUERY SELECT result_id,true,prepaid_booking_snapshot(result_id,p_user);
END $$;

COMMIT;
