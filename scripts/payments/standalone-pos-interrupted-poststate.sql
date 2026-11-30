-- Read-only audit after the interrupted atomic 007/008 attempt.
-- The PowerShell wrapper starts BEGIN READ ONLY and ends with ROLLBACK.
WITH gates AS (
  SELECT
    pg_catalog.to_regprocedure('public.guard_standalone_checkout_request()') IS NULL
      AS migration_007_function_absent,
    pg_catalog.to_regprocedure('public.verified_standalone_product_site(jsonb)') IS NULL
      AS migration_008_function_absent,
    NOT EXISTS (SELECT 1 FROM information_schema.columns
      WHERE table_schema='public' AND table_name IN ('sales','payment_transactions')
        AND column_name='pos_site') AS pos_site_columns_absent,
    NOT EXISTS (SELECT 1 FROM pg_catalog.pg_trigger t
      JOIN pg_catalog.pg_class c ON c.oid=t.tgrelid
      JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
      WHERE n.nspname='public' AND t.tgname IN (
        'guard_standalone_checkout_noncard','guard_standalone_checkout_hosted',
        'guard_standalone_checkout_physical','freeze_standalone_payment_site',
        'copy_standalone_sale_site','copy_standalone_payper_site',
        'zz_protect_standalone_payment_site','zz_protect_standalone_sale_site'))
      AS migration_triggers_absent,
    pg_catalog.to_regprocedure('public.guard_physical_collection_role()') IS NOT NULL
      AS instructor_guard_preserved,
    pg_catalog.to_regprocedure('public.freeze_pos_catalog_site_resolution()') IS NOT NULL
      AS rivhit_guard_preserved,
    (SELECT count(*) FROM public.orders) AS orders,
    (SELECT count(*) FROM public.sales) AS sales,
    (SELECT count(*) FROM public.payment_transactions) AS payments,
    (SELECT count(*) FROM public.payper_document_ledger) AS payper_documents,
    (SELECT count(*) FROM public.payment_transactions p
      LEFT JOIN public.payper_document_ledger d ON d.payment_id=p.id
      WHERE p.order_id IS NULL AND p.provider='pelecard' AND p.operation='payment'
        AND (p.idempotency_key LIKE 'pos-%' OR p.idempotency_key LIKE 'physical-%')
        AND (p.status IN ('initiated','pending_provider','timed_out')
          OR (p.status='succeeded' AND d.state IS DISTINCT FROM 'succeeded')))
      AS historical_exceptions,
    (SELECT count(*) FROM public.physical_payment_intents
      WHERE state IN ('reserved','dispatching','pending','uncertain','approved'))
      AS unresolved_physical,
    (SELECT count(*) FROM public.orders WHERE created_at >= '2026-11-29 17:33:37+00'::timestamptz
      OR updated_at >= '2026-11-29 17:33:37+00'::timestamptz)
    + (SELECT count(*) FROM public.sales WHERE created_at >= '2026-11-29 17:33:37+00'::timestamptz
      OR updated_at >= '2026-11-29 17:33:37+00'::timestamptz)
    + (SELECT count(*) FROM public.payment_transactions
      WHERE created_at >= '2026-11-29 17:33:37+00'::timestamptz
        OR updated_at >= '2026-11-29 17:33:37+00'::timestamptz)
    + (SELECT count(*) FROM public.payper_document_ledger
      WHERE created_at >= '2026-11-29 17:33:37+00'::timestamptz
        OR updated_at >= '2026-11-29 17:33:37+00'::timestamptz)
    + (SELECT count(*) FROM public.physical_payment_intents
      WHERE created_at >= '2026-11-29 17:33:37+00'::timestamptz
        OR updated_at >= '2026-11-29 17:33:37+00'::timestamptz)
      AS financial_rows_after_backup
)
SELECT pg_catalog.clock_timestamp() AS checked_at, gates.*,
  CASE WHEN migration_007_function_absent AND migration_008_function_absent
    AND pos_site_columns_absent AND migration_triggers_absent
    AND instructor_guard_preserved AND rivhit_guard_preserved
    AND orders=35 AND sales=43 AND payments=30 AND payper_documents=11
    AND historical_exceptions=16 AND unresolved_physical=0
    AND financial_rows_after_backup=0
    THEN 'PASS: interrupted transaction left no committed POS migration or financial drift'
    ELSE 'STOP: inspect poststate before any retry' END AS poststate
FROM gates;
