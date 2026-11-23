-- Freeze a product-catalog site before any new standalone provider dispatch.
-- Historical payments remain nullable so their existing recovery path works.
BEGIN;

ALTER TABLE public.payment_transactions ADD COLUMN pos_site text
  CHECK (pos_site IN ('עכו', 'טבריה', 'פודטראק', 'קפה אקסטרים'));
ALTER TABLE public.sales ADD COLUMN pos_site text
  CHECK (pos_site IN ('עכו', 'טבריה', 'פודטראק', 'קפה אקסטרים'));

CREATE FUNCTION public.verified_standalone_product_site(p_items jsonb) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE line jsonb; line_id uuid; line_site text; verified_site text;
BEGIN
  IF pg_catalog.jsonb_typeof(p_items) <> 'array'
    OR pg_catalog.jsonb_array_length(p_items) NOT BETWEEN 1 AND 100 THEN
    RAISE EXCEPTION 'pos_site_unverified' USING ERRCODE = '23514';
  END IF;
  FOR line IN SELECT value FROM pg_catalog.jsonb_array_elements(p_items) LOOP
    IF pg_catalog.jsonb_typeof(line) <> 'object'
      OR coalesce(line->>'id', '') !~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' THEN
      RAISE EXCEPTION 'pos_site_unverified' USING ERRCODE = '23514';
    END IF;
    line_id := (line->>'id')::uuid;
    SELECT site INTO line_site FROM public.products
      WHERE id = line_id AND status = 'פעיל' FOR SHARE;
    IF line_site IS NULL OR line_site NOT IN ('עכו', 'טבריה', 'פודטראק', 'קפה אקסטרים')
      OR (verified_site IS NOT NULL AND verified_site IS DISTINCT FROM line_site) THEN
      RAISE EXCEPTION 'pos_site_unverified' USING ERRCODE = '23514';
    END IF;
    verified_site := line_site;
  END LOOP;
  RETURN verified_site;
END $$;
REVOKE ALL ON FUNCTION public.verified_standalone_product_site(jsonb)
  FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION public.freeze_standalone_payment_site() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE sale_site text;
BEGIN
  IF NEW.order_id IS NOT NULL OR NEW.operation IS DISTINCT FROM 'payment' OR
    NOT ((NEW.provider = 'pelecard' AND
      (NEW.idempotency_key LIKE 'pos-%' OR NEW.idempotency_key LIKE 'physical-%'))
      OR (NEW.provider IN ('manual_cash', 'manual_check') AND
        NEW.idempotency_key LIKE 'noncard-%')) THEN
    RETURN NEW;
  END IF;
  -- Use the same cashier row lock as the non-card sale guard. This closes the
  -- cross-method race before a hosted or physical provider call is possible.
  PERFORM 1 FROM public.profiles WHERE id = NEW.created_by FOR UPDATE;
  IF EXISTS (
    SELECT 1 FROM public.payper_noncard_payments n
    LEFT JOIN public.payper_document_ledger d ON d.payment_id = n.payment_id
    WHERE n.actor_id = NEW.created_by AND n.order_id IS NULL
      AND d.state IS DISTINCT FROM 'succeeded'
  ) THEN
    RAISE EXCEPTION 'standalone_payment_unresolved' USING ERRCODE = '23514';
  END IF;
  IF EXISTS (
    SELECT 1 FROM public.payment_transactions p
    LEFT JOIN public.payper_document_ledger d ON d.payment_id = p.id
    WHERE p.created_by = NEW.created_by AND p.order_id IS NULL
      AND p.provider = 'pelecard' AND p.operation = 'payment'
      AND (p.idempotency_key LIKE 'pos-%' OR p.idempotency_key LIKE 'physical-%')
      AND (p.status IN ('initiated', 'pending_provider', 'timed_out')
        OR (p.status = 'succeeded' AND d.state IS DISTINCT FROM 'succeeded'))
  ) THEN
    RAISE EXCEPTION 'standalone_payment_unresolved' USING ERRCODE = '23514';
  END IF;
  NEW.pos_site := public.verified_standalone_product_site(NEW.checkout_snapshot->'items');
  IF NEW.sale_id IS NOT NULL THEN
    SELECT public.verified_standalone_product_site(s.items) INTO sale_site
      FROM public.sales s WHERE s.id = NEW.sale_id FOR UPDATE;
    IF sale_site IS DISTINCT FROM NEW.pos_site THEN
      RAISE EXCEPTION 'pos_site_mismatch' USING ERRCODE = '23514';
    END IF;
    UPDATE public.sales SET pos_site = NEW.pos_site WHERE id = NEW.sale_id;
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.freeze_standalone_payment_site()
  FROM PUBLIC, anon, authenticated, service_role;
CREATE TRIGGER freeze_standalone_payment_site BEFORE INSERT ON public.payment_transactions
  FOR EACH ROW EXECUTE FUNCTION public.freeze_standalone_payment_site();

CREATE FUNCTION public.copy_standalone_sale_site() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE payment_site text;
BEGIN
  IF NEW.order_id IS NULL AND NEW.payment_transaction_id IS NOT NULL THEN
    SELECT pos_site INTO payment_site FROM public.payment_transactions
      WHERE id = NEW.payment_transaction_id;
    IF payment_site IS NOT NULL THEN NEW.pos_site := payment_site; END IF;
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.copy_standalone_sale_site()
  FROM PUBLIC, anon, authenticated, service_role;
CREATE TRIGGER copy_standalone_sale_site BEFORE INSERT OR UPDATE OF payment_transaction_id
  ON public.sales FOR EACH ROW EXECUTE FUNCTION public.copy_standalone_sale_site();

CREATE FUNCTION public.copy_standalone_payper_site() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE payment_site text;
BEGIN
  IF NEW.order_id IS NULL AND pg_catalog.jsonb_typeof(NEW.source_facts) = 'object' THEN
    SELECT pos_site INTO payment_site FROM public.payment_transactions
      WHERE id = NEW.payment_id;
    IF payment_site IS NOT NULL THEN
      IF NEW.source_facts ? 'site' AND NEW.source_facts->>'site' IS DISTINCT FROM payment_site THEN
        RAISE EXCEPTION 'pos_site_mismatch' USING ERRCODE = '23514';
      END IF;
      NEW.source_facts := NEW.source_facts || pg_catalog.jsonb_build_object('site', payment_site);
    END IF;
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.copy_standalone_payper_site()
  FROM PUBLIC, anon, authenticated, service_role;
CREATE TRIGGER copy_standalone_payper_site BEFORE INSERT OR UPDATE OF source_facts
  ON public.payper_document_ledger FOR EACH ROW EXECUTE FUNCTION public.copy_standalone_payper_site();

CREATE FUNCTION public.protect_standalone_payment_site() RETURNS trigger
LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  IF NEW.pos_site IS DISTINCT FROM OLD.pos_site THEN
    RAISE EXCEPTION 'pos_site_immutable' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.protect_standalone_payment_site()
  FROM PUBLIC, anon, authenticated, service_role;
CREATE TRIGGER zz_protect_standalone_payment_site BEFORE UPDATE ON public.payment_transactions
  FOR EACH ROW EXECUTE FUNCTION public.protect_standalone_payment_site();

CREATE FUNCTION public.protect_standalone_sale_site() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF NEW.pos_site IS DISTINCT FROM OLD.pos_site THEN
    IF OLD.pos_site IS NOT NULL OR NEW.pos_site IS DISTINCT FROM
      public.verified_standalone_product_site(NEW.items) THEN
      RAISE EXCEPTION 'pos_site_immutable' USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.protect_standalone_sale_site()
  FROM PUBLIC, anon, authenticated, service_role;
CREATE TRIGGER zz_protect_standalone_sale_site BEFORE UPDATE ON public.sales
  FOR EACH ROW EXECUTE FUNCTION public.protect_standalone_sale_site();

COMMIT;
