-- Read-only, no personal information. Investigate rows newer than the restored archive.
-- The caller opens a READ ONLY transaction and writes output to an EFS audit file.
SELECT 'order' AS source, o.id::text AS record_id, o.order_number AS reference,
  o.created_at, o.updated_at, o.status, o.payment_status,
  o.total_price,
  (SELECT count(*) FROM public.sales s WHERE s.order_id = o.id) AS linked_sales,
  (SELECT count(*) FROM public.payment_transactions p WHERE p.order_id = o.id) AS linked_payments,
  (SELECT count(*) FROM public.payper_document_ledger d WHERE d.order_id = o.id) AS linked_documents
FROM public.orders o
WHERE o.created_at > '2026-11-24 21:21:17+00'::timestamptz
   OR o.updated_at > '2026-11-24 21:21:17+00'::timestamptz
ORDER BY o.created_at, o.id;

SELECT 'sale' AS source, s.id::text AS record_id, s.receipt_number AS reference,
  s.order_id, s.created_at, s.updated_at
FROM public.sales s
WHERE s.created_at > '2026-11-24 21:21:17+00'::timestamptz
   OR s.updated_at > '2026-11-24 21:21:17+00'::timestamptz
ORDER BY s.created_at, s.id;

SELECT 'payment' AS source, p.id::text AS record_id, p.order_id,
  p.operation, p.status, p.amount, p.created_at, p.updated_at
FROM public.payment_transactions p
WHERE p.created_at > '2026-11-24 21:21:17+00'::timestamptz
   OR p.updated_at > '2026-11-24 21:21:17+00'::timestamptz
ORDER BY p.created_at, p.id;

SELECT 'payper_ledger' AS source, d.id::text AS record_id, d.order_id,
  d.payment_id, d.state, d.document_number, d.created_at, d.updated_at
FROM public.payper_document_ledger d
WHERE d.created_at > '2026-11-24 21:21:17+00'::timestamptz
   OR d.updated_at > '2026-11-24 21:21:17+00'::timestamptz
ORDER BY d.created_at, d.id;

SELECT 'physical_intent' AS source, i.payment_id::text AS record_id,
  i.register_number, i.state, i.created_at, i.updated_at
FROM public.physical_payment_intents i
WHERE i.created_at > '2026-11-24 21:21:17+00'::timestamptz
   OR i.updated_at > '2026-11-24 21:21:17+00'::timestamptz
ORDER BY i.created_at, i.payment_id;
