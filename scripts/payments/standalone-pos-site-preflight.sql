-- Production preflight for migrations 202611230006 and 202611230007.
-- SELECT only. Do not run the migrations based on an incomplete result.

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
  pg_catalog.to_regprocedure('public.guard_standalone_noncard_uncertainty()') IS NULL AS guard_absent,
  pg_catalog.to_regprocedure('public.verified_standalone_product_site(jsonb)') IS NULL AS site_function_absent,
  NOT EXISTS (SELECT 1 FROM pg_catalog.pg_trigger
    WHERE tgname IN ('guard_standalone_noncard_uncertainty',
      'freeze_standalone_payment_site','copy_standalone_sale_site',
      'copy_standalone_payper_site')) AS new_triggers_absent;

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
