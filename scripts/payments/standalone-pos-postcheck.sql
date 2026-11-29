-- Read-only verification after standalone POS migrations 007 and 008.
-- This release is pinned to the Production physical backup at 2026-11-29 17:33:37 UTC.

SELECT 'installed_objects' AS check_name,
  pg_catalog.to_regprocedure('public.guard_standalone_checkout_request()') IS NOT NULL
    AS checkout_guard_exists,
  pg_catalog.to_regprocedure('public.verified_standalone_product_site(jsonb)') IS NOT NULL
    AS site_verifier_exists,
  EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public'
    AND table_name='sales' AND column_name='pos_site') AS sale_site_exists,
  EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public'
    AND table_name='payment_transactions' AND column_name='pos_site') AS payment_site_exists;

SELECT 'installed_triggers' AS check_name, t.tgname,
  c.relname AS table_name, t.tgenabled
FROM pg_catalog.pg_trigger t
JOIN pg_catalog.pg_class c ON c.oid=t.tgrelid
JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
WHERE n.nspname='public' AND t.tgname IN (
  'guard_standalone_checkout_noncard','guard_standalone_checkout_hosted',
  'guard_standalone_checkout_physical','freeze_standalone_payment_site',
  'copy_standalone_sale_site','copy_standalone_payper_site',
  'zz_protect_standalone_payment_site','zz_protect_standalone_sale_site')
ORDER BY t.tgname;

SELECT 'permissions' AS check_name,
  NOT has_function_privilege('anon','public.guard_standalone_checkout_request()','EXECUTE')
    AS anon_guard_denied,
  NOT has_function_privilege('authenticated','public.guard_standalone_checkout_request()','EXECUTE')
    AS authenticated_guard_denied,
  NOT has_function_privilege('anon','public.verified_standalone_product_site(jsonb)','EXECUTE')
    AS anon_site_denied,
  NOT has_function_privilege('authenticated','public.verified_standalone_product_site(jsonb)','EXECUTE')
    AS authenticated_site_denied,
  NOT EXISTS (SELECT 1 FROM pg_catalog.pg_class c
    JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
    WHERE n.nspname='public' AND c.relname IN
      ('sales','payment_transactions','payper_noncard_payments',
       'payper_document_ledger','physical_payment_intents')
      AND NOT c.relrowsecurity) AS financial_rls_enabled;

SELECT 'historical_rows' AS check_name,
  (SELECT count(*) FROM public.sales
    WHERE created_at <= '2026-11-29 17:33:37+00'::timestamptz
      AND pos_site IS NOT NULL) AS older_sales_with_new_site,
  (SELECT count(*) FROM public.payment_transactions
    WHERE created_at <= '2026-11-29 17:33:37+00'::timestamptz
      AND pos_site IS NOT NULL) AS older_payments_with_new_site,
  (SELECT count(*) FROM public.orders) AS orders,
  (SELECT count(*) FROM public.sales) AS sales,
  (SELECT count(*) FROM public.payment_transactions) AS payments,
  (SELECT count(*) FROM public.payper_document_ledger) AS payper_rows;

SELECT 'terminal' AS check_name,
  (SELECT count(*) FROM public.physical_payment_intents
    WHERE state IN ('reserved','dispatching','pending','uncertain','approved'))
    AS unresolved_terminal_intents,
  EXISTS (SELECT 1 FROM pg_catalog.pg_index i
    JOIN pg_catalog.pg_class c ON c.oid=i.indexrelid
    WHERE c.relname='physical_one_unresolved_per_register'
      AND i.indisunique AND i.indisvalid) AS terminal_lock_valid;

DO $postcheck$
BEGIN
  IF pg_catalog.to_regprocedure('public.guard_standalone_checkout_request()') IS NULL
    OR pg_catalog.to_regprocedure('public.verified_standalone_product_site(jsonb)') IS NULL
    OR (SELECT count(*) FROM pg_catalog.pg_trigger WHERE tgname IN (
      'guard_standalone_checkout_noncard','guard_standalone_checkout_hosted',
      'guard_standalone_checkout_physical','freeze_standalone_payment_site',
      'copy_standalone_sale_site','copy_standalone_payper_site',
      'zz_protect_standalone_payment_site','zz_protect_standalone_sale_site')
      AND tgenabled='O') <> 8
    OR has_function_privilege('authenticated',
      'public.guard_standalone_checkout_request()','EXECUTE')
    OR has_function_privilege('authenticated',
      'public.verified_standalone_product_site(jsonb)','EXECUTE')
    OR EXISTS (SELECT 1 FROM public.sales
      WHERE created_at <= '2026-11-29 17:33:37+00'::timestamptz
        AND pos_site IS NOT NULL)
    OR EXISTS (SELECT 1 FROM public.payment_transactions
      WHERE created_at <= '2026-11-29 17:33:37+00'::timestamptz
        AND pos_site IS NOT NULL)
    OR EXISTS (SELECT 1 FROM public.physical_payment_intents
      WHERE state IN ('reserved','dispatching','pending','uncertain','approved')) THEN
    RAISE EXCEPTION 'STOP: committed POS migration postcheck failed; do not deploy application';
  END IF;
  RAISE NOTICE 'PASS: committed POS migration postcheck';
END $postcheck$;
