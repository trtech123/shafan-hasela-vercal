-- Future physical POS payments must retain the catalog-verified site in both
-- the immutable payment column and its accounting snapshot before reservation.
BEGIN;

DO $$ BEGIN
  IF pg_catalog.to_regprocedure('public.verified_standalone_product_site(jsonb)') IS NULL
    OR NOT EXISTS (SELECT 1 FROM pg_catalog.pg_trigger
      WHERE tgrelid='public.payment_transactions'::regclass
        AND tgname='freeze_standalone_payment_site' AND tgenabled='O')
    OR NOT EXISTS (SELECT 1 FROM information_schema.columns
      WHERE table_schema='public' AND table_name='payment_transactions'
        AND column_name='pos_site')
  THEN RAISE EXCEPTION 'physical_pos_site_baseline_missing' USING ERRCODE='23514'; END IF;
END $$;

CREATE FUNCTION public.guard_physical_pos_site_match() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN
  IF NEW.pos_site IS NULL OR NEW.pos_site IS DISTINCT FROM NEW.checkout_snapshot->>'site' THEN
    RAISE EXCEPTION 'physical_pos_site_mismatch' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.guard_physical_pos_site_match()
  FROM PUBLIC, anon, authenticated, service_role;
CREATE TRIGGER zz_guard_physical_pos_site_match
  BEFORE INSERT ON public.payment_transactions
  FOR EACH ROW WHEN (NEW.order_id IS NULL AND NEW.provider='pelecard'
    AND NEW.idempotency_key LIKE 'physical-%')
  EXECUTE FUNCTION public.guard_physical_pos_site_match();

COMMIT;
