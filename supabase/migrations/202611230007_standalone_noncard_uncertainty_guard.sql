-- A checkout request UUID is the identity of one standalone purchase.
-- An unresolved old attempt for another UUID does not lock the cashier.
-- Reusing that UUID through a different tender cannot create a second charge.
BEGIN;

CREATE FUNCTION public.guard_standalone_checkout_request() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE checkout_key uuid; route text;
BEGIN
  IF TG_TABLE_NAME = 'payment_transactions' THEN
    IF NEW.order_id IS NOT NULL OR NEW.operation IS DISTINCT FROM 'payment' OR
      NEW.provider NOT IN ('manual_cash','manual_check') OR
      NEW.idempotency_key NOT LIKE 'noncard-%' THEN RETURN NEW; END IF;
    checkout_key := substring(NEW.idempotency_key FROM 9)::uuid;
    route := 'noncard';
  ELSIF TG_TABLE_NAME = 'pos_pelecard_intents' THEN
    checkout_key := NEW.request_key;
    route := 'hosted';
  ELSIF TG_TABLE_NAME = 'physical_payment_intents' THEN
    IF EXISTS (SELECT 1 FROM public.payment_transactions p
      WHERE p.id = NEW.payment_id AND p.order_id IS NOT NULL)
    THEN RETURN NEW; END IF;
    checkout_key := NEW.request_key;
    route := 'physical';
  ELSE
    RAISE EXCEPTION 'unexpected_standalone_checkout_table' USING ERRCODE = '23514';
  END IF;
  IF checkout_key IS NULL THEN
    RAISE EXCEPTION 'standalone_checkout_key_required' USING ERRCODE = '23514';
  END IF;
  -- Serialize all tender routes for this checkout, even across cashiers.
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(checkout_key::text, 61123));
  IF (route <> 'noncard' AND EXISTS (
        SELECT 1 FROM public.payper_noncard_payments n
        WHERE n.order_id IS NULL AND n.request_key = checkout_key))
    OR (route <> 'hosted' AND EXISTS (
        SELECT 1 FROM public.pos_pelecard_intents i
        JOIN public.payment_transactions p ON p.id = i.payment_id
        WHERE i.request_key = checkout_key AND p.order_id IS NULL))
    OR (route <> 'physical' AND EXISTS (
        SELECT 1 FROM public.physical_payment_intents f
        JOIN public.payment_transactions p ON p.id = f.payment_id
        WHERE f.request_key = checkout_key AND p.order_id IS NULL))
  THEN RAISE EXCEPTION 'pos_payment_in_progress' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;

REVOKE ALL ON FUNCTION public.guard_standalone_checkout_request()
  FROM PUBLIC, anon, authenticated, service_role;
CREATE TRIGGER guard_standalone_checkout_noncard
  BEFORE INSERT ON public.payment_transactions
  FOR EACH ROW EXECUTE FUNCTION public.guard_standalone_checkout_request();
CREATE TRIGGER guard_standalone_checkout_hosted
  BEFORE INSERT ON public.pos_pelecard_intents
  FOR EACH ROW EXECUTE FUNCTION public.guard_standalone_checkout_request();
CREATE TRIGGER guard_standalone_checkout_physical
  BEFORE INSERT ON public.physical_payment_intents
  FOR EACH ROW EXECUTE FUNCTION public.guard_standalone_checkout_request();

COMMIT;
