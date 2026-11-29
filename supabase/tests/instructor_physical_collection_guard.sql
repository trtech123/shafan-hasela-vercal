-- Run on an isolated database after migration 202611290002.
-- All candidate inserts are rolled back; no provider or worker is called.
BEGIN;
DO $test$
DECLARE actor_id uuid; actor_role text; state text; observed_state text;
BEGIN
  FOREACH actor_role IN ARRAY ARRAY['instructor', 'admin', 'operations', 'cashier'] LOOP
    SELECT id INTO actor_id FROM public.profiles WHERE role::text = actor_role LIMIT 1;
    IF actor_id IS NULL THEN
      RAISE EXCEPTION 'test_role_missing: %', actor_role;
    END IF;
    observed_state := NULL;
    BEGIN
      INSERT INTO public.physical_payment_intents (
        payment_id, request_key, created_by, workstation_code, register_number,
        terminal_number, amount_minor, checkout_snapshot, billing_snapshot
      ) VALUES (
        gen_random_uuid(), gen_random_uuid(), actor_id, 'TEST_UNASSIGNED', '004',
        '2814926015', 100, '{}'::jsonb,
        '{"kind":"organization","name":"Guard test","identity":"123456789","email":"guard@example.invalid","vatApplicable":true}'::jsonb
      );
    EXCEPTION WHEN OTHERS THEN
      GET STACKED DIAGNOSTICS observed_state = RETURNED_SQLSTATE;
    END;
    IF actor_role IN ('instructor', 'operations') AND observed_state IS DISTINCT FROM '42501' THEN
      RAISE EXCEPTION 'unauthorized_reservation_not_blocked: %, %', actor_role, observed_state;
    END IF;
    IF actor_role IN ('admin', 'cashier') AND observed_state IS DISTINCT FROM '23503' THEN
      RAISE EXCEPTION 'staff_role_blocked_before_foreign_key: %, %', actor_role, observed_state;
    END IF;
  END LOOP;
END;
$test$;
ROLLBACK;
