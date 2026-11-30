-- Recheck the reviewed Production baseline immediately before migrations 007/008.
-- This file contains assertions only; it never changes financial rows.
DO $gate$
DECLARE
  changed_rows bigint;
BEGIN
  IF pg_catalog.current_database() <> 'postgres' OR pg_catalog.pg_is_in_recovery() THEN
    RAISE EXCEPTION 'STOP: unexpected database or standby';
  END IF;
  IF pg_catalog.to_regclass('public.sales') IS NULL
    OR pg_catalog.to_regclass('public.payment_transactions') IS NULL
    OR pg_catalog.to_regclass('public.products') IS NULL
    OR pg_catalog.to_regclass('public.payper_noncard_payments') IS NULL
    OR pg_catalog.to_regclass('public.payper_document_ledger') IS NULL
    OR pg_catalog.to_regclass('public.pos_pelecard_intents') IS NULL
    OR pg_catalog.to_regclass('public.physical_payment_intents') IS NULL THEN
    RAISE EXCEPTION 'STOP: required Production table missing';
  END IF;
  IF pg_catalog.to_regprocedure('public.guard_physical_collection_role()') IS NULL
    OR has_function_privilege('anon','public.guard_physical_collection_role()','EXECUTE')
    OR has_function_privilege('authenticated','public.guard_physical_collection_role()','EXECUTE')
    OR NOT EXISTS (SELECT 1 FROM pg_catalog.pg_trigger
      WHERE tgrelid='public.physical_payment_intents'::regclass
        AND tgname='guard_physical_collection_role'
        AND NOT tgisinternal AND tgenabled='O') THEN
    RAISE EXCEPTION 'STOP: instructor physical-payment RPC guard is not installed';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns
      WHERE table_schema='public' AND table_name='customers' AND column_name='customer_type')
    OR NOT EXISTS (SELECT 1 FROM information_schema.columns
      WHERE table_schema='public' AND table_name='customer_snapshots' AND column_name='customer_type')
    OR pg_catalog.to_regprocedure('public.freeze_order_customer_type()') IS NULL THEN
    RAISE EXCEPTION 'STOP: Production customer migration incomplete';
  END IF;
  IF pg_catalog.to_regclass('public.order_signature_responses') IS NULL
    OR pg_catalog.to_regprocedure('public.record_order_signature_response(uuid,uuid,jsonb)') IS NULL
    OR NOT EXISTS (SELECT 1 FROM pg_catalog.pg_class
      WHERE oid=pg_catalog.to_regclass('public.order_signature_responses')
        AND relrowsecurity)
    OR has_function_privilege('authenticated',
      'public.record_order_signature_response(uuid,uuid,jsonb)','EXECUTE') THEN
    RAISE EXCEPTION 'STOP: live signature schema or permissions differ from merged Production source';
  END IF;
  IF pg_catalog.to_regprocedure('public.guard_standalone_checkout_request()') IS NOT NULL
    OR pg_catalog.to_regprocedure('public.verified_standalone_product_site(jsonb)') IS NOT NULL
    OR EXISTS (SELECT 1 FROM information_schema.columns
      WHERE table_schema='public' AND table_name='sales' AND column_name='pos_site')
    OR EXISTS (SELECT 1 FROM information_schema.columns
      WHERE table_schema='public' AND table_name='payment_transactions' AND column_name='pos_site') THEN
    RAISE EXCEPTION 'STOP: POS migration is already installed or partially installed';
  END IF;
  IF pg_catalog.to_regprocedure('public.reserve_pos_pelecard_with_site(uuid,uuid,jsonb,jsonb,jsonb,text)') IS NULL
    OR pg_catalog.to_regprocedure('public.freeze_pos_catalog_site_resolution()') IS NULL
    OR NOT EXISTS (SELECT 1 FROM information_schema.columns
      WHERE table_schema='public' AND table_name='payment_transactions'
        AND column_name='pos_catalog_site_resolved')
    OR pg_catalog.to_regprocedure('public.monthly_payment_report(integer,integer,text,text)') IS NULL
    OR NOT EXISTS (SELECT 1 FROM information_schema.columns
      WHERE table_schema='public' AND table_name='activities' AND column_name='site')
    OR pg_catalog.to_regclass('public.rivhit_daily_journal_batches') IS NULL
    OR pg_catalog.to_regclass('public.rivhit_accountant_account_groups') IS NULL
    OR pg_catalog.to_regprocedure('public.get_revenue_report(date,date,text,text)') IS NULL THEN
    RAISE EXCEPTION 'STOP: latest Production accounting schema is incomplete';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_class c
    JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
    WHERE n.nspname='public' AND c.relname IN
      ('sales','payment_transactions','payper_noncard_payments',
       'payper_document_ledger','physical_payment_intents') AND NOT c.relrowsecurity) THEN
    RAISE EXCEPTION 'STOP: financial RLS disabled';
  END IF;
  IF has_table_privilege('anon','public.sales','INSERT')
    OR has_table_privilege('authenticated','public.sales','INSERT')
    OR has_function_privilege('authenticated',
      'public.complete_manual_order_payment(uuid,text,uuid,jsonb)','EXECUTE') THEN
    RAISE EXCEPTION 'STOP: legacy browser financial writer reopened';
  END IF;
  IF (SELECT count(*) FROM public.orders) <> 35
    OR (SELECT count(*) FROM public.sales) <> 43
    OR (SELECT count(*) FROM public.payment_transactions) <> 30
    OR (SELECT count(*) FROM public.payper_document_ledger) <> 11 THEN
    RAISE EXCEPTION 'STOP: financial row counts changed since restored backup';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.orders o
      WHERE o.id='e3a04b5a-27bb-4b53-860b-8883123aa653'::uuid
        AND o.order_number='ORD-1066' AND o.total_price=9750.00
        AND o.status='ממתין לאישור' AND o.payment_status='צ''ק')
    OR EXISTS (SELECT 1 FROM public.sales
      WHERE order_id='e3a04b5a-27bb-4b53-860b-8883123aa653'::uuid)
    OR EXISTS (SELECT 1 FROM public.payment_transactions
      WHERE order_id='e3a04b5a-27bb-4b53-860b-8883123aa653'::uuid)
    OR EXISTS (SELECT 1 FROM public.payper_document_ledger
      WHERE order_id='e3a04b5a-27bb-4b53-860b-8883123aa653'::uuid) THEN
    RAISE EXCEPTION 'STOP: ORD-1066 differs from the reviewed backup';
  END IF;
  SELECT
    (SELECT count(*) FROM public.orders WHERE created_at >= '2026-11-29 17:33:37+00'::timestamptz
      OR updated_at >= '2026-11-29 17:33:37+00'::timestamptz)
    + (SELECT count(*) FROM public.sales WHERE created_at >= '2026-11-29 17:33:37+00'::timestamptz
      OR updated_at >= '2026-11-29 17:33:37+00'::timestamptz)
    + (SELECT count(*) FROM public.payment_transactions WHERE created_at >= '2026-11-29 17:33:37+00'::timestamptz
      OR updated_at >= '2026-11-29 17:33:37+00'::timestamptz)
    + (SELECT count(*) FROM public.payper_document_ledger WHERE created_at >= '2026-11-29 17:33:37+00'::timestamptz
      OR updated_at >= '2026-11-29 17:33:37+00'::timestamptz)
    + (SELECT count(*) FROM public.physical_payment_intents WHERE created_at >= '2026-11-29 17:33:37+00'::timestamptz
      OR updated_at >= '2026-11-29 17:33:37+00'::timestamptz)
    INTO changed_rows;
  IF changed_rows <> 0 THEN RAISE EXCEPTION 'STOP: financial rows changed after backup start'; END IF;
  IF (SELECT count(*) FROM public.payment_transactions p
      LEFT JOIN public.payper_document_ledger d ON d.payment_id=p.id
      WHERE p.order_id IS NULL AND p.provider='pelecard' AND p.operation='payment'
        AND (p.idempotency_key LIKE 'pos-%' OR p.idempotency_key LIKE 'physical-%')
        AND (p.status IN ('initiated','pending_provider','timed_out')
          OR (p.status='succeeded' AND d.state IS DISTINCT FROM 'succeeded'))) <> 16 THEN
    RAISE EXCEPTION 'STOP: historical unresolved Pelecard attempt count changed';
  END IF;
  IF EXISTS (SELECT 1 FROM public.physical_payment_intents
      WHERE state IN ('reserved','dispatching','pending','uncertain','approved')) THEN
    RAISE EXCEPTION 'STOP: terminal intent unresolved';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.physical_terminal_devices
      WHERE register_number='004' AND model='CT20' AND enabled
        AND cash_register_code='GENERAL')
    OR NOT EXISTS (SELECT 1 FROM pg_catalog.pg_index i
      JOIN pg_catalog.pg_class c ON c.oid=i.indexrelid
      WHERE c.relname='physical_one_unresolved_per_register'
        AND i.indisunique AND i.indisvalid) THEN
    RAISE EXCEPTION 'STOP: CT20 assignment or terminal lock changed';
  END IF;
  RAISE NOTICE 'PASS: fresh Production preconditions, historical counts and backup drift';
END $gate$;
SELECT 'PASS: fresh Production preconditions, historical counts and backup drift' AS release_gate;
