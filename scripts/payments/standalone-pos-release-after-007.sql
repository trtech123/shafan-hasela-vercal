-- Stop before 008 if the checkout-identity guard did not install correctly.
DO $gate$
BEGIN
  IF pg_catalog.to_regprocedure('public.guard_standalone_checkout_request()') IS NULL
    OR (SELECT count(*) FROM pg_catalog.pg_trigger WHERE tgname IN
      ('guard_standalone_checkout_noncard','guard_standalone_checkout_hosted',
       'guard_standalone_checkout_physical') AND tgenabled='O') <> 3
    OR has_function_privilege('anon','public.guard_standalone_checkout_request()','EXECUTE')
    OR has_function_privilege('authenticated','public.guard_standalone_checkout_request()','EXECUTE')
    OR (SELECT count(*) FROM public.orders) <> 33
    OR (SELECT count(*) FROM public.sales) <> 43
    OR (SELECT count(*) FROM public.payment_transactions) <> 30
    OR (SELECT count(*) FROM public.payper_document_ledger) <> 11 THEN
    RAISE EXCEPTION 'STOP: migration 007 postcondition failed; do not apply 008';
  END IF;
  RAISE NOTICE 'PASS: migration 007 guard, permissions and financial counts';
END $gate$;
SELECT 'PASS: migration 007 guard, permissions and financial counts' AS release_gate;
