-- Card-present walk-in obligations reuse the Payper walk-in invoice builder and
-- the existing one-document ledger. This migration does not enable the route.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '2min';

CREATE TABLE public.physical_walkin_control (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  enabled boolean NOT NULL DEFAULT false,
  customer_system_id bigint NOT NULL DEFAULT 244923 CHECK (customer_system_id = 244923),
  activated_at timestamptz,
  CHECK (NOT enabled OR activated_at IS NOT NULL)
);
INSERT INTO public.physical_walkin_control(singleton) VALUES (true);
ALTER TABLE public.physical_walkin_control ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.physical_walkin_control FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON public.physical_walkin_control TO service_role;

CREATE TABLE public.physical_walkin_payments (
  request_key uuid PRIMARY KEY,
  payment_id uuid UNIQUE REFERENCES public.physical_payment_intents(payment_id) ON DELETE RESTRICT,
  created_by uuid NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
  customer_system_id bigint NOT NULL CHECK (customer_system_id = 244923),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
ALTER TABLE public.physical_walkin_payments ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.physical_walkin_payments FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON public.physical_walkin_payments TO service_role;

-- The dedicated reservation inserts a private marker before the existing
-- physical intent, so the immutable billing trigger can recognize this route.
-- No other caller can write the marker or bypass identified billing.
CREATE OR REPLACE FUNCTION public.guard_physical_billing_before_reservation()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE billing jsonb := NEW.billing_snapshot;
BEGIN
  IF billing = '{}'::jsonb AND NEW.route = 'direct' AND EXISTS(
    SELECT 1 FROM public.physical_walkin_payments w
    WHERE w.request_key = NEW.request_key AND w.created_by = NEW.created_by
      AND w.payment_id IS NULL AND w.customer_system_id = 244923
  ) THEN RETURN NEW; END IF;
  IF billing->>'kind' NOT IN ('person','organization') OR
    coalesce(length(btrim(billing->>'name')),0) NOT BETWEEN 1 AND 200 OR
    coalesce(billing->>'identity','') !~ '^[0-9]{9}$' OR
    billing->>'identity'='000000000' OR
    (billing->>'kind'='person' AND
      NOT public.payper_valid_person_identity(billing->>'identity')) OR
    coalesce(billing->>'email','') !~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$' OR
    jsonb_typeof(billing->'vatApplicable') IS DISTINCT FROM 'boolean'
  THEN RAISE EXCEPTION 'physical_billing_or_vat_review_required' USING ERRCODE='23514'; END IF;
  RETURN NEW;
END $$;

CREATE FUNCTION public.reserve_physical_walkin_payment(
  p_actor_id uuid, p_request_key uuid, p_workstation_code text,
  p_amount_minor integer, p_checkout_snapshot jsonb
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE control_row public.physical_walkin_control%ROWTYPE;
  walkin_control public.payper_walkin_control%ROWTYPE;
  existing public.physical_payment_intents%ROWTYPE;
  marker public.physical_walkin_payments%ROWTYPE;
  reserved jsonb;
BEGIN
  IF coalesce(auth.role(), '') <> 'service_role' THEN
    RAISE EXCEPTION 'service_role_required' USING ERRCODE = '42501'; END IF;
  SELECT * INTO control_row FROM public.physical_walkin_control WHERE singleton FOR SHARE;
  SELECT * INTO walkin_control FROM public.payper_walkin_control WHERE singleton FOR SHARE;
  IF NOT control_row.enabled OR control_row.activated_at IS NULL OR
    NOT walkin_control.enabled OR walkin_control.customer_system_id <> 244923 OR
    control_row.customer_system_id <> walkin_control.customer_system_id
  THEN RAISE EXCEPTION 'physical_walkin_disabled' USING ERRCODE = '42501'; END IF;
  SELECT * INTO existing FROM public.physical_payment_intents
    WHERE request_key = p_request_key FOR UPDATE;
  IF FOUND THEN
    SELECT * INTO marker FROM public.physical_walkin_payments
      WHERE payment_id = existing.payment_id;
    IF marker.payment_id IS NULL OR marker.created_by IS DISTINCT FROM p_actor_id OR
      marker.request_key IS DISTINCT FROM p_request_key OR
      existing.workstation_code IS DISTINCT FROM p_workstation_code OR
      existing.amount_minor IS DISTINCT FROM p_amount_minor OR
      existing.checkout_snapshot IS DISTINCT FROM p_checkout_snapshot OR
      existing.billing_snapshot IS DISTINCT FROM '{}'::jsonb
    THEN RAISE EXCEPTION 'physical_request_conflict' USING ERRCODE = '23514'; END IF;
    RETURN jsonb_build_object('paymentId', existing.payment_id, 'state', existing.state,
      'registerNumber', existing.register_number);
  END IF;
  -- The existing physical reservation reprices every catalog line, checks the
  -- assigned register, and creates one immutable payment/intent. Empty billing
  -- creates no CRM customer and supplies no invented identity or email.
  INSERT INTO public.physical_walkin_payments(request_key,created_by,customer_system_id)
  VALUES (p_request_key,p_actor_id,control_row.customer_system_id);
  reserved := public.reserve_physical_payment(p_actor_id, p_request_key,
    p_workstation_code, p_amount_minor, p_checkout_snapshot, '{}'::jsonb);
  UPDATE public.physical_walkin_payments SET payment_id=(reserved->>'paymentId')::uuid
  WHERE request_key=p_request_key AND payment_id IS NULL;
  RETURN reserved;
END $$;
REVOKE ALL ON FUNCTION public.reserve_physical_walkin_payment(uuid,uuid,text,integer,jsonb)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.reserve_physical_walkin_payment(uuid,uuid,text,integer,jsonb)
  TO service_role;

-- The physical ledger hold is inserted by capture_physical_payper_hold. Only
-- verified card-present facts can make this marked obligation dispatchable.
CREATE FUNCTION public.capture_physical_walkin_payper() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE i public.physical_payment_intents%ROWTYPE;
  marker public.physical_walkin_payments%ROWTYPE;
  control_row public.physical_walkin_control%ROWTYPE;
BEGIN
  IF NEW.status <> 'succeeded' OR NEW.sale_id IS NULL OR NEW.order_id IS NOT NULL OR
    NEW.provider IS DISTINCT FROM 'pelecard' OR NEW.operation IS DISTINCT FROM 'payment' OR
    NEW.verified_at IS NULL OR NEW.approval_id IS NULL OR NEW.provider_transaction_id IS NULL OR
    (TG_OP = 'UPDATE' AND OLD.status = 'succeeded') THEN RETURN NEW; END IF;
  SELECT * INTO marker FROM public.physical_walkin_payments WHERE payment_id = NEW.id;
  IF NOT FOUND THEN RETURN NEW; END IF;
  SELECT * INTO i FROM public.physical_payment_intents WHERE payment_id = NEW.id;
  SELECT * INTO control_row FROM public.physical_walkin_control WHERE singleton;
  IF NOT control_row.enabled OR control_row.activated_at IS NULL OR
    marker.customer_system_id IS DISTINCT FROM control_row.customer_system_id OR
    NEW.created_at < control_row.activated_at OR NEW.verified_at < control_row.activated_at OR
    i.state <> 'approved' OR i.provider_uid IS NULL OR
    i.approval_id IS DISTINCT FROM NEW.approval_id OR
    i.provider_transaction_id IS DISTINCT FROM NEW.provider_transaction_id OR
    i.amount_minor IS DISTINCT FROM (NEW.amount * 100)::integer
  THEN RAISE EXCEPTION 'physical_walkin_source_invalid' USING ERRCODE = '23514'; END IF;
  UPDATE public.payper_document_ledger SET state = 'eligible', reconciliation_code = NULL,
    updated_at = clock_timestamp()
  WHERE payment_id = NEW.id AND sale_id = NEW.sale_id AND order_id IS NULL
    AND state = 'source_blocked' AND reconciliation_code = 'physical_provider_confirmation_required';
  IF NOT FOUND THEN RAISE EXCEPTION 'physical_walkin_ledger_unavailable'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER trg_capture_physical_walkin_payper
  AFTER UPDATE OF status ON public.payment_transactions
  FOR EACH ROW EXECUTE FUNCTION public.capture_physical_walkin_payper();
REVOKE ALL ON FUNCTION public.capture_physical_walkin_payper()
  FROM PUBLIC, anon, authenticated, service_role;

-- A J4 invoice must never be associated with this direct-Payper obligation.
-- An unexpected provider-side document instead requires human reconciliation.
CREATE FUNCTION public.guard_physical_walkin_wrapper_document() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF NEW.physical_document_system_id IS NOT NULL AND EXISTS(
    SELECT 1 FROM public.physical_walkin_payments WHERE payment_id=NEW.payment_id)
  THEN RAISE EXCEPTION 'physical_walkin_duplicate_document_route'
    USING ERRCODE='23514'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER guard_physical_walkin_wrapper_document
  BEFORE UPDATE OF physical_document_system_id ON public.payper_document_ledger
  FOR EACH ROW EXECUTE FUNCTION public.guard_physical_walkin_wrapper_document();
REVOKE ALL ON FUNCTION public.guard_physical_walkin_wrapper_document()
  FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.get_physical_worker_intent(p_payment_id uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE i public.physical_payment_intents%ROWTYPE; doc_state text; is_walkin boolean;
BEGIN
  IF coalesce(auth.role(), '') <> 'service_role' THEN
    RAISE EXCEPTION 'service_role_required' USING ERRCODE = '42501'; END IF;
  SELECT * INTO i FROM public.physical_payment_intents WHERE payment_id = p_payment_id;
  IF NOT FOUND THEN RETURN NULL; END IF;
  SELECT state INTO doc_state FROM public.payper_document_ledger WHERE payment_id = p_payment_id;
  SELECT EXISTS(SELECT 1 FROM public.physical_walkin_payments WHERE payment_id = p_payment_id)
    INTO is_walkin;
  RETURN jsonb_build_object('id', i.payment_id, 'state', i.state, 'route', i.route,
    'register', i.register_number, 'amountMinor', i.amount_minor,
    'verifiedAmountMinor', i.verified_amount_minor, 'walkin', is_walkin,
    'merchantTerminal', i.terminal_number, 'transactionId', i.provider_transaction_id,
    'uid', i.provider_uid, 'saleId', i.sale_id, 'firstResponse', i.first_response,
    'documentState', doc_state, 'hostedTransactionId', i.hosted_transaction_id,
    'hostedConfirmationKey', i.hosted_confirmation_key,
    'hostedRedirectUrl', i.hosted_redirect_url);
END $$;

CREATE FUNCTION public.freeze_physical_walkin_payper_source(p_payment_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE l public.payper_document_ledger%ROWTYPE; p public.payment_transactions%ROWTYPE;
  s public.sales%ROWTYPE; i public.physical_payment_intents%ROWTYPE;
  marker public.physical_walkin_payments%ROWTYPE;
  control_row public.physical_walkin_control%ROWTYPE;
  walkin_control public.payper_walkin_control%ROWTYPE;
  cutoff timestamptz; facts jsonb;
BEGIN
  IF coalesce(auth.role(), '') <> 'service_role' THEN
    RAISE EXCEPTION 'service_role_required' USING ERRCODE = '42501'; END IF;
  SELECT * INTO l FROM public.payper_document_ledger WHERE payment_id = p_payment_id FOR UPDATE;
  SELECT * INTO p FROM public.payment_transactions WHERE id = p_payment_id;
  SELECT * INTO s FROM public.sales WHERE id = p.sale_id;
  SELECT * INTO i FROM public.physical_payment_intents WHERE payment_id = p_payment_id;
  SELECT * INTO marker FROM public.physical_walkin_payments WHERE payment_id = p_payment_id;
  SELECT * INTO control_row FROM public.physical_walkin_control WHERE singleton;
  SELECT * INTO walkin_control FROM public.payper_walkin_control WHERE singleton;
  cutoff := public.payper_effective_cutoff();
  IF l.state IS DISTINCT FROM 'eligible' OR NOT control_row.enabled OR
    NOT walkin_control.enabled OR control_row.customer_system_id <> 244923 OR
    walkin_control.customer_system_id <> 244923 OR marker.customer_system_id <> 244923 OR
    control_row.activated_at IS NULL OR cutoff IS NULL OR
    p.created_at < control_row.activated_at OR p.verified_at < control_row.activated_at OR
    p.created_at < cutoff OR p.verified_at < cutoff OR
    p.status IS DISTINCT FROM 'succeeded' OR p.provider IS DISTINCT FROM 'pelecard' OR
    p.operation IS DISTINCT FROM 'payment' OR p.currency IS DISTINCT FROM 'ILS' OR
    p.order_id IS NOT NULL OR p.sale_id IS DISTINCT FROM s.id OR
    s.order_id IS NOT NULL OR s.payment_transaction_id IS DISTINCT FROM p.id OR
    s.total IS DISTINCT FROM p.amount OR l.sale_id IS DISTINCT FROM s.id OR
    i.state IS DISTINCT FROM 'succeeded' OR i.route IS DISTINCT FROM 'direct' OR
    i.sale_id IS DISTINCT FROM s.id OR i.provider_uid IS NULL OR
    i.provider_transaction_id IS DISTINCT FROM p.provider_transaction_id OR
    i.approval_id IS DISTINCT FROM p.approval_id OR
    i.amount_minor IS DISTINCT FROM (p.amount * 100)::integer OR
    i.first_response->'document'->>'state' = 'succeeded' OR
    p.checkout_snapshot->'items' IS DISTINCT FROM s.items OR
    pg_catalog.jsonb_typeof(s.items) <> 'array' OR pg_catalog.jsonb_array_length(s.items) = 0 OR
    p.provider_transaction_id !~ '^[1-9][0-9]{0,19}$'
  THEN RAISE EXCEPTION 'physical_walkin_source_unavailable'; END IF;
  facts := pg_catalog.jsonb_build_object('method','card','paymentId',p.id,'saleId',s.id,
    'receiptNumber',s.receipt_number,'amountMinor',(p.amount * 100)::integer,
    'paidDate',s.sale_date,'approvalId',p.approval_id,'items',s.items,
    'discount',s.discount,'vatApplicable',true,'customerSystemId',244923,
    'pelecardTransactionId',p.provider_transaction_id);
  UPDATE public.payper_document_ledger SET state = 'source_frozen', source_facts = facts,
    source_frozen_at = clock_timestamp(), updated_at = clock_timestamp() WHERE id = l.id;
  RETURN facts;
END $$;
REVOKE ALL ON FUNCTION public.freeze_physical_walkin_payper_source(uuid)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.freeze_physical_walkin_payper_source(uuid) TO service_role;

CREATE FUNCTION public.record_physical_walkin_payper_outcome(
  p_payment_id uuid, p_state text, p_document_number text,
  p_document_system_id bigint, p_document_url text, p_code text
) RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE l public.payper_document_ledger%ROWTYPE;
BEGIN
  IF coalesce(auth.role(), '') <> 'service_role' THEN
    RAISE EXCEPTION 'service_role_required' USING ERRCODE = '42501'; END IF;
  SELECT * INTO l FROM public.payper_document_ledger WHERE payment_id = p_payment_id FOR UPDATE;
  IF l.state IS DISTINCT FROM 'dispatch_reserved' OR NOT EXISTS(
    SELECT 1 FROM public.physical_walkin_payments WHERE payment_id = p_payment_id)
  THEN RAISE EXCEPTION 'physical_walkin_outcome_fence'; END IF;
  IF p_state = 'succeeded' THEN
    IF p_document_number IS NULL OR p_document_number !~ '^[0-9]+(-[0-9]+)?$' OR
      p_document_system_id IS NULL OR p_document_system_id <= 0 OR
      p_document_url IS NULL OR
      p_document_url !~ '^https://app\.payper\.co\.il/public/invoice_show/[1-9][0-9]*(\?[^#]*)?$'
    THEN RAISE EXCEPTION 'walkin_document_evidence_required'; END IF;
    UPDATE public.payper_document_ledger SET state = 'succeeded',
      document_number = p_document_number, document_system_id = p_document_system_id,
      document_url = p_document_url, updated_at = clock_timestamp() WHERE id = l.id;
  ELSIF p_state = 'reconciliation_required' THEN
    IF p_code IS NULL OR p_code !~ '^[a-z0-9_]{1,80}$'
    THEN RAISE EXCEPTION 'walkin_safe_code_required'; END IF;
    UPDATE public.payper_document_ledger SET state = 'reconciliation_required',
      reconciliation_code = p_code, updated_at = clock_timestamp() WHERE id = l.id;
  ELSE RAISE EXCEPTION 'walkin_outcome_invalid'; END IF;
  UPDATE public.accounting_events SET status = CASE WHEN p_state='succeeded'
    THEN 'succeeded' ELSE 'reconciliation_required' END,
    updated_at=pg_catalog.clock_timestamp()
  WHERE source_type='payment_transaction' AND source_id=p_payment_id::text
    AND purpose='noncard_payment' AND accounting_provider='payper';
  RETURN p_state;
END $$;
REVOKE ALL ON FUNCTION public.record_physical_walkin_payper_outcome(uuid,text,text,bigint,text,text)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.record_physical_walkin_payper_outcome(uuid,text,text,bigint,text,text)
  TO service_role;

COMMIT;
