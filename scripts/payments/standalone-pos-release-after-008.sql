-- Verify the site guard and historical financial state before application deploy.
DO $gate$
BEGIN
  IF pg_catalog.to_regprocedure('public.verified_standalone_product_site(jsonb)') IS NULL
    OR (SELECT count(*) FROM information_schema.columns WHERE table_schema='public'
      AND ((table_name='sales' AND column_name='pos_site')
        OR (table_name='payment_transactions' AND column_name='pos_site'))) <> 2
    OR (SELECT count(*) FROM pg_catalog.pg_trigger WHERE tgname IN
      ('guard_standalone_checkout_noncard','guard_standalone_checkout_hosted',
       'guard_standalone_checkout_physical','freeze_standalone_payment_site',
       'copy_standalone_sale_site','copy_standalone_payper_site',
       'zz_protect_standalone_payment_site','zz_protect_standalone_sale_site')
      AND tgenabled='O') <> 8
    OR has_function_privilege('anon','public.verified_standalone_product_site(jsonb)','EXECUTE')
    OR has_function_privilege('authenticated','public.verified_standalone_product_site(jsonb)','EXECUTE')
    OR EXISTS (SELECT 1 FROM public.sales WHERE pos_site IS NOT NULL)
    OR EXISTS (SELECT 1 FROM public.payment_transactions WHERE pos_site IS NOT NULL)
    OR (SELECT count(*) FROM public.orders) <> 33
    OR (SELECT count(*) FROM public.sales) <> 43
    OR (SELECT count(*) FROM public.payment_transactions) <> 30
    OR (SELECT count(*) FROM public.payper_document_ledger) <> 11
    OR NOT EXISTS (SELECT 1 FROM public.orders
      WHERE id='e3a04b5a-27bb-4b53-860b-8883123aa653'::uuid
        AND order_number='ORD-1066' AND total_price=9750.00
        AND status='ממתין לאישור' AND payment_status='צ''ק')
    OR EXISTS (SELECT 1 FROM public.sales
      WHERE order_id='e3a04b5a-27bb-4b53-860b-8883123aa653'::uuid)
    OR EXISTS (SELECT 1 FROM public.payment_transactions
      WHERE order_id='e3a04b5a-27bb-4b53-860b-8883123aa653'::uuid)
    OR EXISTS (SELECT 1 FROM public.payper_document_ledger
      WHERE order_id='e3a04b5a-27bb-4b53-860b-8883123aa653'::uuid) THEN
    RAISE EXCEPTION 'STOP: migration 008 postcondition failed; do not deploy application';
  END IF;
  RAISE NOTICE 'PASS: migration 008 site freeze, permissions and unchanged historical finance';
END $gate$;
SELECT 'PASS: migration 008 site freeze, permissions and unchanged historical finance' AS release_gate;
