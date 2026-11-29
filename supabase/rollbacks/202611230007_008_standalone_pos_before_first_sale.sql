-- Emergency inverse for POS 007/008 only before the first site-frozen sale.
-- Once a standalone payment has pos_site, keep the additive schema and roll
-- back only the application: deleting that column would lose financial data.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '2min';

LOCK TABLE public.payment_transactions, public.sales,
  public.payper_document_ledger, public.pos_pelecard_intents,
  public.physical_payment_intents, public.payper_noncard_payments
  IN ACCESS EXCLUSIVE MODE;

DO $rollback$
BEGIN
  IF pg_catalog.to_regprocedure('public.guard_standalone_checkout_request()') IS NULL
    OR pg_catalog.to_regprocedure('public.verified_standalone_product_site(jsonb)') IS NULL
    OR NOT EXISTS (SELECT 1 FROM information_schema.columns
      WHERE table_schema='public' AND table_name='payment_transactions'
        AND column_name='pos_site')
    OR NOT EXISTS (SELECT 1 FROM information_schema.columns
      WHERE table_schema='public' AND table_name='sales'
        AND column_name='pos_site') THEN
    RAISE EXCEPTION 'STOP: POS schema is absent or partial';
  END IF;
  IF EXISTS (SELECT 1 FROM public.payment_transactions WHERE pos_site IS NOT NULL)
    OR EXISTS (SELECT 1 FROM public.sales WHERE pos_site IS NOT NULL) THEN
    RAISE EXCEPTION 'STOP: a site-frozen payment or sale exists; preserve the schema and use application rollback';
  END IF;
  IF (SELECT count(*) FROM pg_catalog.pg_trigger
      WHERE tgname IN ('guard_standalone_checkout_noncard',
        'guard_standalone_checkout_hosted','guard_standalone_checkout_physical',
        'freeze_standalone_payment_site','copy_standalone_sale_site',
        'copy_standalone_payper_site','zz_protect_standalone_payment_site',
        'zz_protect_standalone_sale_site') AND tgenabled='O') <> 8 THEN
    RAISE EXCEPTION 'STOP: unexpected POS trigger state';
  END IF;
END $rollback$;

DROP TRIGGER guard_standalone_checkout_noncard ON public.payment_transactions;
DROP TRIGGER guard_standalone_checkout_hosted ON public.pos_pelecard_intents;
DROP TRIGGER guard_standalone_checkout_physical ON public.physical_payment_intents;
DROP TRIGGER freeze_standalone_payment_site ON public.payment_transactions;
DROP TRIGGER copy_standalone_sale_site ON public.sales;
DROP TRIGGER copy_standalone_payper_site ON public.payper_document_ledger;
DROP TRIGGER zz_protect_standalone_payment_site ON public.payment_transactions;
DROP TRIGGER zz_protect_standalone_sale_site ON public.sales;

DROP FUNCTION public.guard_standalone_checkout_request();
DROP FUNCTION public.verified_standalone_product_site(jsonb);
DROP FUNCTION public.freeze_standalone_payment_site();
DROP FUNCTION public.copy_standalone_sale_site();
DROP FUNCTION public.copy_standalone_payper_site();
DROP FUNCTION public.protect_standalone_payment_site();
DROP FUNCTION public.protect_standalone_sale_site();

ALTER TABLE public.sales DROP COLUMN pos_site;
ALTER TABLE public.payment_transactions DROP COLUMN pos_site;

DO $rollback$
BEGIN
  IF pg_catalog.to_regprocedure('public.guard_standalone_checkout_request()') IS NOT NULL
    OR pg_catalog.to_regprocedure('public.verified_standalone_product_site(jsonb)') IS NOT NULL
    OR EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public'
      AND table_name IN ('payment_transactions','sales') AND column_name='pos_site')
    OR pg_catalog.to_regprocedure('public.guard_physical_collection_role()') IS NULL
    OR pg_catalog.to_regprocedure('public.freeze_pos_catalog_site_resolution()') IS NULL
    OR EXISTS (SELECT 1 FROM pg_catalog.pg_class c
      JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
      WHERE n.nspname='public' AND c.relname IN
        ('sales','payment_transactions','payper_document_ledger')
        AND NOT c.relrowsecurity) THEN
    RAISE EXCEPTION 'STOP: inverse postcondition failed';
  END IF;
END $rollback$;
COMMIT;
