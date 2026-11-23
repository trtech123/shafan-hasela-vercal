-- Serialize standalone non-card collection by cashier. A second sale must not
-- be recorded while the first Payper document has an unresolved outcome.
-- Order collections keep their independent balance and intent fences.
BEGIN;

CREATE FUNCTION public.guard_standalone_noncard_uncertainty() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF NEW.order_id IS NOT NULL OR NEW.method NOT IN ('מזומן', 'צ''ק') THEN
    RETURN NEW;
  END IF;
  -- The row lock also serializes simultaneous inserts by the same cashier.
  PERFORM 1 FROM public.profiles WHERE id = NEW.created_by FOR UPDATE;
  IF EXISTS (
    SELECT 1
    FROM public.payper_noncard_payments n
    JOIN public.sales s ON s.id = n.sale_id
    LEFT JOIN public.payper_document_ledger d ON d.payment_id = n.payment_id
    WHERE n.actor_id = NEW.created_by
      AND n.order_id IS NULL
      AND d.state IS DISTINCT FROM 'succeeded'
  ) THEN
    RAISE EXCEPTION 'standalone_document_unresolved' USING ERRCODE = '23514';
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
  RETURN NEW;
END $$;

REVOKE ALL ON FUNCTION public.guard_standalone_noncard_uncertainty()
  FROM PUBLIC, anon, authenticated, service_role;
CREATE TRIGGER guard_standalone_noncard_uncertainty
BEFORE INSERT ON public.sales
FOR EACH ROW EXECUTE FUNCTION public.guard_standalone_noncard_uncertainty();

COMMIT;
