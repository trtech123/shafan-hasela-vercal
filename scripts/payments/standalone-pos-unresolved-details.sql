-- Follow-up to the 16 aggregate unresolved standalone Pelecard rows.
-- SELECT only. No provider calls and no payment state changes.

SELECT 'unresolved_attempt' AS check_name,
  p.id AS payment_id, p.created_at AS started_at, p.updated_at AS last_change_at,
  p.created_by AS actor_id, pr.full_name AS actor_name, pr.role AS actor_role,
  p.idempotency_key,
  p.amount, p.status AS payment_status, p.verified_at,
  p.provider_session_id, p.provider_transaction_id, p.approval_id,
  p.provider_status_code, p.failure_code,
  i.request_key AS hosted_request_key, i.transaction_id AS hosted_transaction_id,
  i.hosted_state, i.last_lookup_status, i.last_transaction_status,
  i.correlation_valid,
  f.request_key AS physical_request_key, f.register_number,
  f.state AS physical_intent_state, f.provider_transaction_id AS physical_transaction_id,
  f.provider_uid AS physical_uid,
  s.id AS sale_id, s.receipt_number,
  d.state AS document_state, d.document_number,
  (SELECT count(*) FROM public.payment_transactions child
    WHERE child.parent_transaction_id = p.id AND child.operation IN ('refund','void'))
    AS reversal_or_refund_records,
  (SELECT count(*) FROM public.payment_transactions other
    WHERE other.id <> p.id AND other.provider_transaction_id = p.provider_transaction_id
      AND p.provider_transaction_id IS NOT NULL) AS duplicate_provider_ids
FROM public.payment_transactions p
LEFT JOIN public.profiles pr ON pr.id = p.created_by
LEFT JOIN public.pos_pelecard_intents i ON i.payment_id = p.id
LEFT JOIN public.physical_payment_intents f ON f.payment_id = p.id
LEFT JOIN public.sales s ON s.id = p.sale_id
LEFT JOIN public.payper_document_ledger d ON d.payment_id = p.id
WHERE p.order_id IS NULL AND p.provider = 'pelecard' AND p.operation = 'payment'
  AND (p.idempotency_key LIKE 'pos-%' OR p.idempotency_key LIKE 'physical-%')
  AND (p.status IN ('initiated','pending_provider','timed_out')
    OR (p.status = 'succeeded' AND d.state IS DISTINCT FROM 'succeeded'))
ORDER BY p.created_at, p.id;

SELECT 'unresolved_by_actor' AS check_name,
  p.created_by AS actor_id, pr.full_name AS actor_name, pr.role AS actor_role,
  CASE WHEN p.idempotency_key LIKE 'pos-%' THEN 'hosted_pos'
       WHEN p.idempotency_key LIKE 'physical-%' THEN 'physical_pos'
       ELSE 'other' END AS route,
  p.status AS payment_status, coalesce(d.state, '<NO_LEDGER>') AS document_state,
  count(*) AS attempts, min(p.created_at) AS first_attempt,
  max(p.created_at) AS last_attempt,
  sum(p.amount) AS total_amount
FROM public.payment_transactions p
LEFT JOIN public.profiles pr ON pr.id = p.created_by
LEFT JOIN public.payper_document_ledger d ON d.payment_id = p.id
WHERE p.order_id IS NULL AND p.provider = 'pelecard' AND p.operation = 'payment'
  AND (p.idempotency_key LIKE 'pos-%' OR p.idempotency_key LIKE 'physical-%')
  AND (p.status IN ('initiated','pending_provider','timed_out')
    OR (p.status = 'succeeded' AND d.state IS DISTINCT FROM 'succeeded'))
GROUP BY p.created_by,pr.full_name,pr.role,route,p.status,d.state
ORDER BY actor_name,route,p.status,document_state;

SELECT 'unresolved_intent_overlap' AS check_name,
  count(*) FILTER (WHERE i.payment_id IS NOT NULL) AS hosted_intents,
  count(*) FILTER (WHERE f.payment_id IS NOT NULL) AS physical_intents,
  count(*) FILTER (WHERE i.payment_id IS NULL AND f.payment_id IS NULL) AS missing_intents
FROM public.payment_transactions p
LEFT JOIN public.pos_pelecard_intents i ON i.payment_id = p.id
LEFT JOIN public.physical_payment_intents f ON f.payment_id = p.id
LEFT JOIN public.payper_document_ledger d ON d.payment_id = p.id
WHERE p.order_id IS NULL AND p.provider = 'pelecard' AND p.operation = 'payment'
  AND (p.idempotency_key LIKE 'pos-%' OR p.idempotency_key LIKE 'physical-%')
  AND (p.status IN ('initiated','pending_provider','timed_out')
    OR (p.status = 'succeeded' AND d.state IS DISTINCT FROM 'succeeded'));

SELECT 'sales_update_policies' AS check_name,
  policyname,cmd,roles,qual,with_check
FROM pg_catalog.pg_policies
WHERE schemaname = 'public' AND tablename = 'sales' AND cmd IN ('UPDATE','ALL')
ORDER BY policyname;

SELECT 'backup_security_patch' AS check_name,
  NOT pg_catalog.has_table_privilege('authenticated','public.sales','INSERT')
    AS browser_sale_insert_closed,
  NOT pg_catalog.has_function_privilege('authenticated',
    'public.complete_manual_order_payment(uuid,text,uuid,jsonb)','EXECUTE')
    AS legacy_paid_rpc_closed,
  pg_catalog.to_regprocedure('public.guard_standalone_checkout_request()') IS NULL
    AS new_uncertainty_guard_absent;
