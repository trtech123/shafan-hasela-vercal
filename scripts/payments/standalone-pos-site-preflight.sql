-- Production preflight for POS migrations 202611230007 and 202611230008.
-- SELECT only. Do not run the migrations based on an incomplete result.

SELECT 'current_customer_migration' AS check_name,
  EXISTS (SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'customers'
      AND column_name = 'customer_type') AS customer_type_column_exists,
  EXISTS (SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'customer_snapshots'
      AND column_name = 'customer_type') AS snapshot_type_column_exists,
  pg_catalog.to_regprocedure('public.freeze_order_customer_type()') IS NOT NULL
    AS customer_type_trigger_function_exists,
  pg_catalog.to_regclass('supabase_migrations.schema_migrations') IS NOT NULL
    AS migration_history_exists;

SELECT 'objects' AS check_name,
  pg_catalog.to_regclass('public.sales') IS NOT NULL AS sales_exists,
  pg_catalog.to_regclass('public.payment_transactions') IS NOT NULL AS payments_exists,
  pg_catalog.to_regclass('public.products') IS NOT NULL AS products_exists,
  pg_catalog.to_regclass('public.payper_noncard_payments') IS NOT NULL AS noncard_exists,
  pg_catalog.to_regclass('public.payper_document_ledger') IS NOT NULL AS payper_ledger_exists,
  pg_catalog.to_regclass('public.profiles') IS NOT NULL AS profiles_exists;

SELECT 'required_columns' AS check_name, table_name, column_name, data_type
FROM information_schema.columns
WHERE table_schema = 'public'
  AND ((table_name = 'sales' AND column_name IN
    ('id','order_id','created_by','method','items','payment_transaction_id','pos_site'))
    OR (table_name = 'payment_transactions' AND column_name IN
    ('id','order_id','sale_id','created_by','provider','operation','status',
      'idempotency_key','checkout_snapshot','pos_site'))
    OR (table_name = 'products' AND column_name IN ('id','site','status'))
    OR (table_name = 'payper_noncard_payments' AND column_name IN
      ('actor_id','order_id','payment_id','sale_id','request_key'))
    OR (table_name = 'payper_document_ledger' AND column_name IN
      ('payment_id','state','source_facts'))
    OR (table_name = 'profiles' AND column_name = 'id'))
ORDER BY table_name, column_name;

SELECT 'new_objects_absent' AS check_name,
  NOT EXISTS (SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'sales' AND column_name = 'pos_site')
    AS sale_site_column_absent,
  NOT EXISTS (SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'payment_transactions' AND column_name = 'pos_site')
    AS payment_site_column_absent,
  pg_catalog.to_regprocedure('public.guard_standalone_checkout_request()') IS NULL AS guard_absent,
  pg_catalog.to_regprocedure('public.verified_standalone_product_site(jsonb)') IS NULL AS site_function_absent,
  NOT EXISTS (SELECT 1 FROM pg_catalog.pg_trigger
    WHERE tgname IN ('guard_standalone_checkout_noncard',
      'guard_standalone_checkout_hosted','guard_standalone_checkout_physical',
      'freeze_standalone_payment_site','copy_standalone_sale_site',
      'copy_standalone_payper_site')) AS new_triggers_absent;

-- The application baseline changed after the backup. Distinguish an app-only
-- deployment from any Rivhit database migration before applying POS patches.
SELECT 'rivhit_schema_after_backup' AS check_name,
  pg_catalog.to_regprocedure('public.reserve_pos_pelecard_with_site(uuid,uuid,jsonb,jsonb,jsonb,text)') IS NOT NULL
    AS site_aware_pos_rpc_present,
  pg_catalog.to_regprocedure('public.monthly_payment_report(integer,integer,text,text)') IS NOT NULL
    AS monthly_report_rpc_present,
  EXISTS (SELECT 1 FROM information_schema.columns
    WHERE table_schema='public' AND table_name='activities' AND column_name='site')
    AS activity_site_column_present,
  pg_catalog.to_regclass('public.rivhit_daily_journal_batches') IS NOT NULL
    AS daily_batches_table_present,
  pg_catalog.to_regclass('public.rivhit_accountant_account_groups') IS NOT NULL
    AS accountant_groups_table_present,
  pg_catalog.to_regprocedure('public.get_revenue_report(date,date,text,text)') IS NOT NULL
    AS revenue_report_rpc_present;

SELECT 'unresolved_standalone_noncard' AS check_name,
  count(*) AS payments,
  count(DISTINCT n.actor_id) AS cashiers
FROM public.payper_noncard_payments n
LEFT JOIN public.payper_document_ledger d ON d.payment_id = n.payment_id
WHERE n.order_id IS NULL AND d.state IS DISTINCT FROM 'succeeded';

SELECT 'unresolved_standalone_pelecard' AS check_name,
  count(*) AS payments,
  count(DISTINCT p.created_by) AS cashiers
FROM public.payment_transactions p
LEFT JOIN public.payper_document_ledger d ON d.payment_id = p.id
WHERE p.order_id IS NULL AND p.provider = 'pelecard' AND p.operation = 'payment'
  AND (p.idempotency_key LIKE 'pos-%' OR p.idempotency_key LIKE 'physical-%')
  AND (p.status IN ('initiated','pending_provider','timed_out')
    OR (p.status = 'succeeded' AND d.state IS DISTINCT FROM 'succeeded'));

SELECT DISTINCT 'affected_cashier_identity' AS check_name,
  p.created_by AS actor_id, pr.full_name, pr.role, u.email AS login_email
FROM public.payment_transactions p
JOIN public.profiles pr ON pr.id = p.created_by
LEFT JOIN auth.users u ON u.id = p.created_by
LEFT JOIN public.payper_document_ledger d ON d.payment_id = p.id
WHERE p.order_id IS NULL AND p.provider = 'pelecard' AND p.operation = 'payment'
  AND (p.idempotency_key LIKE 'pos-%' OR p.idempotency_key LIKE 'physical-%')
  AND (p.status IN ('initiated','pending_provider','timed_out')
    OR (p.status = 'succeeded' AND d.state IS DISTINCT FROM 'succeeded'))
ORDER BY full_name;

SELECT 'approved_document_exception' AS check_name,
  p.id AS payment_id, p.provider_transaction_id, p.amount,
  s.receipt_number, d.state AS document_state, d.reconciliation_code,
  d.document_number, d.provider_trx_record_id, d.document_origin
FROM public.payment_transactions p
JOIN public.sales s ON s.id = p.sale_id
JOIN public.payper_document_ledger d ON d.payment_id = p.id
WHERE p.order_id IS NULL AND p.provider = 'pelecard' AND p.operation = 'payment'
  AND p.status = 'succeeded' AND d.state IS DISTINCT FROM 'succeeded'
ORDER BY p.created_at;

SELECT 'active_product_sites' AS check_name,
  coalesce(site, '<NULL>') AS catalog_site, count(*) AS products
FROM public.products WHERE status = 'פעיל'
GROUP BY site ORDER BY catalog_site;

SELECT 'legacy_standalone_sale_writers' AS check_name,
  grantee, privilege_type
FROM information_schema.role_table_grants
WHERE table_schema = 'public' AND table_name = 'sales'
  AND privilege_type IN ('INSERT','UPDATE')
ORDER BY grantee, privilege_type;

SELECT 'security_and_terminal' AS check_name,
  NOT EXISTS (SELECT 1 FROM pg_catalog.pg_class c
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relname IN
      ('sales','payment_transactions','payper_noncard_payments','payper_document_ledger',
       'physical_payment_intents') AND NOT c.relrowsecurity) AS rls_enabled,
  EXISTS (SELECT 1 FROM public.physical_terminal_devices
    WHERE register_number = '004' AND model = 'CT20' AND enabled
      AND cash_register_code = 'GENERAL') AS ct20_assignment,
  (SELECT count(*) FROM public.physical_payment_intents
    WHERE state IN ('reserved','dispatching','pending','uncertain','approved'))
    AS unresolved_terminal_intents,
  EXISTS (SELECT 1 FROM pg_catalog.pg_index i
    JOIN pg_catalog.pg_class c ON c.oid = i.indexrelid
    WHERE c.relname = 'physical_one_unresolved_per_register'
      AND i.indisunique AND i.indisvalid) AS terminal_unique_lock;

SELECT 'backup_drift' AS check_name,
  pg_catalog.clock_timestamp() AT TIME ZONE 'UTC' AS observed_utc,
  (SELECT count(*) FROM public.orders) AS orders,
  (SELECT count(*) FROM public.sales) AS sales,
  (SELECT count(*) FROM public.payment_transactions) AS payments,
  (SELECT count(*) FROM public.payper_document_ledger) AS payper_rows,
  (SELECT count(*) FROM public.orders
    WHERE created_at > '2026-11-29 17:33:37+00'::timestamptz
      OR updated_at > '2026-11-29 17:33:37+00'::timestamptz)
  + (SELECT count(*) FROM public.sales
    WHERE created_at > '2026-11-29 17:33:37+00'::timestamptz
      OR updated_at > '2026-11-29 17:33:37+00'::timestamptz)
  + (SELECT count(*) FROM public.payment_transactions
    WHERE created_at > '2026-11-29 17:33:37+00'::timestamptz
      OR updated_at > '2026-11-29 17:33:37+00'::timestamptz)
  + (SELECT count(*) FROM public.payper_document_ledger
    WHERE created_at > '2026-11-29 17:33:37+00'::timestamptz
      OR updated_at > '2026-11-29 17:33:37+00'::timestamptz)
  + (SELECT count(*) FROM public.physical_payment_intents
    WHERE created_at > '2026-11-29 17:33:37+00'::timestamptz
      OR updated_at > '2026-11-29 17:33:37+00'::timestamptz)
    AS financial_rows_changed_since_backup_start;
