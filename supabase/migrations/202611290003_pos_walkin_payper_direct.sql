-- Expand-only, disabled by default. The existing identified POS and order paths
-- remain unchanged. Activate only after verifying the merchant Payper customer,
-- native API credentials, egress allowlist and accountant-approved scope.
BEGIN;

CREATE TABLE public.payper_walkin_control (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  enabled boolean NOT NULL DEFAULT false,
  customer_system_id bigint CHECK (customer_system_id > 0),
  activated_at timestamptz,
  CHECK (NOT enabled OR (customer_system_id IS NOT NULL AND activated_at IS NOT NULL))
);
INSERT INTO public.payper_walkin_control(singleton) VALUES(true);
ALTER TABLE public.payper_walkin_control ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.payper_walkin_control FROM PUBLIC,anon,authenticated,service_role;
GRANT SELECT ON public.payper_walkin_control TO service_role;

CREATE TABLE public.pos_walkin_payments (
  payment_id uuid PRIMARY KEY REFERENCES public.payment_transactions(id) ON DELETE RESTRICT,
  request_key uuid NOT NULL UNIQUE,
  created_by uuid NOT NULL REFERENCES public.profiles(id),
  customer_system_id bigint NOT NULL CHECK (customer_system_id > 0),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
ALTER TABLE public.pos_walkin_payments ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.pos_walkin_payments FROM PUBLIC,anon,authenticated,service_role;
GRANT SELECT ON public.pos_walkin_payments TO service_role;

ALTER TABLE public.payper_document_ledger ADD COLUMN document_system_id bigint
  CHECK (document_system_id > 0);

-- Reuse the verified Pelecard reservation and its catalog/amount/idempotency
-- checks. The old RPC intentionally stores no personal billing for this mode.
CREATE FUNCTION public.reserve_pos_walkin_pelecard(
  p_actor_id uuid,p_request_key uuid,p_lines jsonb,p_discount jsonb,p_site text DEFAULT NULL
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE control_row public.payper_walkin_control%ROWTYPE; reserved jsonb;
  existing public.pos_walkin_payments%ROWTYPE;
BEGIN
  IF coalesce(auth.role(),'')<>'service_role' THEN
    RAISE EXCEPTION 'service_role_required' USING ERRCODE='42501'; END IF;
  SELECT * INTO control_row FROM public.payper_walkin_control WHERE singleton FOR SHARE;
  IF NOT FOUND OR NOT control_row.enabled OR control_row.activated_at IS NULL OR
    control_row.customer_system_id IS NULL
  THEN RAISE EXCEPTION 'walkin_disabled' USING ERRCODE='42501'; END IF;
  IF p_site IS NULL THEN
    reserved:=public.reserve_pos_pelecard(p_actor_id,p_request_key,p_lines,p_discount,
      '{"kind":"walkin"}'::jsonb);
  ELSE
    reserved:=public.reserve_pos_pelecard_with_site(p_actor_id,p_request_key,p_lines,
      p_discount,'{"kind":"walkin"}'::jsonb,p_site);
  END IF;
  SELECT * INTO existing FROM public.pos_walkin_payments WHERE request_key=p_request_key;
  IF existing.payment_id IS NOT NULL THEN
    IF existing.payment_id IS DISTINCT FROM (reserved->>'paymentId')::uuid OR
      existing.created_by IS DISTINCT FROM p_actor_id
    THEN RAISE EXCEPTION 'request_key_conflict' USING ERRCODE='23514'; END IF;
    RETURN reserved;
  END IF;
  IF coalesce((reserved->>'created')::boolean,false) IS DISTINCT FROM true
  THEN RAISE EXCEPTION 'request_key_conflict' USING ERRCODE='23514'; END IF;
  INSERT INTO public.pos_walkin_payments(payment_id,request_key,created_by,customer_system_id)
  VALUES((reserved->>'paymentId')::uuid,p_request_key,p_actor_id,control_row.customer_system_id);
  RETURN reserved;
END $$;
REVOKE ALL ON FUNCTION public.reserve_pos_walkin_pelecard(uuid,uuid,jsonb,jsonb,text)
  FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.reserve_pos_walkin_pelecard(uuid,uuid,jsonb,jsonb,text)
  TO service_role;

-- Runs after trg_capture_pos_payper_payment: the legacy wrapper sees missing
-- billing and blocks itself. Only this marked, verified card payment can move
-- that same ledger obligation to the native Payper document path.
CREATE FUNCTION public.capture_pos_walkin_payper() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE marker public.pos_walkin_payments%ROWTYPE;
  control_row public.payper_walkin_control%ROWTYPE;
BEGIN
  IF NEW.status<>'succeeded' OR NEW.sale_id IS NULL OR NEW.order_id IS NOT NULL OR
    NEW.provider IS DISTINCT FROM 'pelecard' OR NEW.operation IS DISTINCT FROM 'payment' OR
    NEW.verified_at IS NULL OR NEW.approval_id IS NULL OR
    NEW.provider_transaction_id IS NULL OR
    (TG_OP='UPDATE' AND OLD.status='succeeded') THEN RETURN NEW; END IF;
  SELECT * INTO marker FROM public.pos_walkin_payments WHERE payment_id=NEW.id;
  IF NOT FOUND THEN RETURN NEW; END IF;
  SELECT * INTO control_row FROM public.payper_walkin_control WHERE singleton;
  IF NOT control_row.enabled OR NEW.created_at<control_row.activated_at OR
    NEW.verified_at<control_row.activated_at OR
    marker.customer_system_id IS DISTINCT FROM control_row.customer_system_id
  THEN RETURN NEW; END IF;
  UPDATE public.payper_document_ledger SET state='eligible',reconciliation_code=NULL,
    updated_at=clock_timestamp()
  WHERE payment_id=NEW.id AND sale_id=NEW.sale_id AND order_id IS NULL
    AND state='source_blocked' AND reconciliation_code='billing_identity_required';
  IF NOT FOUND THEN RAISE EXCEPTION 'walkin_ledger_unavailable'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER trg_capture_walkin_payper_payment
  AFTER INSERT OR UPDATE OF status ON public.payment_transactions
  FOR EACH ROW EXECUTE FUNCTION public.capture_pos_walkin_payper();
REVOKE ALL ON FUNCTION public.capture_pos_walkin_payper()
  FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION public.freeze_walkin_payper_source(p_payment_id uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE l public.payper_document_ledger%ROWTYPE; p public.payment_transactions%ROWTYPE;
  s public.sales%ROWTYPE; i public.pos_pelecard_intents%ROWTYPE;
  marker public.pos_walkin_payments%ROWTYPE; control_row public.payper_walkin_control%ROWTYPE;
  facts jsonb; cutoff timestamptz;
BEGIN
  IF coalesce(auth.role(),'')<>'service_role' THEN
    RAISE EXCEPTION 'service_role_required' USING ERRCODE='42501'; END IF;
  SELECT * INTO l FROM public.payper_document_ledger WHERE payment_id=p_payment_id FOR UPDATE;
  IF NOT FOUND OR l.state<>'eligible' THEN RAISE EXCEPTION 'walkin_source_unavailable'; END IF;
  SELECT * INTO control_row FROM public.payper_walkin_control WHERE singleton;
  SELECT * INTO marker FROM public.pos_walkin_payments WHERE payment_id=p_payment_id;
  SELECT * INTO p FROM public.payment_transactions WHERE id=p_payment_id;
  SELECT * INTO s FROM public.sales WHERE id=p.sale_id;
  SELECT * INTO i FROM public.pos_pelecard_intents WHERE payment_id=p_payment_id;
  cutoff:=public.payper_effective_cutoff();
  IF NOT control_row.enabled OR control_row.activated_at IS NULL OR
    marker.payment_id IS NULL OR marker.customer_system_id IS DISTINCT FROM control_row.customer_system_id OR
    cutoff IS NULL OR p.created_at<cutoff OR p.verified_at<cutoff OR
    p.created_at<control_row.activated_at OR p.verified_at<control_row.activated_at OR
    p.status IS DISTINCT FROM 'succeeded' OR p.provider IS DISTINCT FROM 'pelecard' OR
    p.operation IS DISTINCT FROM 'payment' OR p.currency IS DISTINCT FROM 'ILS' OR
    p.order_id IS NOT NULL OR p.sale_id IS NULL OR p.verified_at IS NULL OR
    p.approval_id IS NULL OR p.provider_transaction_id IS NULL OR
    p.sale_id IS DISTINCT FROM s.id OR s.order_id IS NOT NULL OR
    s.payment_transaction_id IS DISTINCT FROM p.id OR s.total IS DISTINCT FROM p.amount OR
    l.sale_id IS DISTINCT FROM s.id OR i.amount IS DISTINCT FROM p.amount OR
    p.checkout_snapshot->'items' IS DISTINCT FROM s.items OR
    pg_catalog.jsonb_typeof(s.items)<>'array' OR pg_catalog.jsonb_array_length(s.items)=0 OR
    i.vat_applicable IS DISTINCT FROM true
  THEN RAISE EXCEPTION 'walkin_source_unavailable'; END IF;
  facts:=pg_catalog.jsonb_build_object('method','card','paymentId',p.id,'saleId',s.id,
    'receiptNumber',s.receipt_number,'amountMinor',(p.amount*100)::integer,
    'paidDate',s.sale_date,'approvalId',p.approval_id,'items',s.items,
    'discount',s.discount,'vatApplicable',i.vat_applicable,
    'customerSystemId',marker.customer_system_id,
    'pelecardTransactionId',p.provider_transaction_id);
  UPDATE public.payper_document_ledger SET state='source_frozen',source_facts=facts,
    source_frozen_at=clock_timestamp(),updated_at=clock_timestamp() WHERE id=l.id;
  RETURN facts;
END $$;
REVOKE ALL ON FUNCTION public.freeze_walkin_payper_source(uuid)
  FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.freeze_walkin_payper_source(uuid) TO service_role;

CREATE FUNCTION public.record_walkin_payper_outcome(
  p_payment_id uuid,p_state text,p_document_number text,p_document_system_id bigint,
  p_document_url text,p_code text
) RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE l public.payper_document_ledger%ROWTYPE;
BEGIN
  IF coalesce(auth.role(),'')<>'service_role' THEN
    RAISE EXCEPTION 'service_role_required' USING ERRCODE='42501'; END IF;
  SELECT * INTO l FROM public.payper_document_ledger WHERE payment_id=p_payment_id FOR UPDATE;
  IF NOT FOUND OR l.state<>'dispatch_reserved' OR NOT (
    EXISTS(SELECT 1 FROM public.pos_walkin_payments WHERE payment_id=p_payment_id)
    OR EXISTS(SELECT 1 FROM public.payper_noncard_payments
      WHERE payment_id=p_payment_id AND method='cash' AND billing='{"kind":"walkin"}'::jsonb))
  THEN RAISE EXCEPTION 'walkin_outcome_fence'; END IF;
  IF p_state='succeeded' THEN
    IF p_document_number IS NULL OR p_document_number !~ '^[0-9]+(-[0-9]+)?$' OR
      p_document_system_id IS NULL OR p_document_system_id<=0 OR
      p_document_url IS NULL OR
      p_document_url !~ '^https://app\.payper\.co\.il/public/invoice_show/[1-9][0-9]*(\?[^#]*)?$'
    THEN RAISE EXCEPTION 'walkin_document_evidence_required'; END IF;
    UPDATE public.payper_document_ledger SET state='succeeded',
      document_number=p_document_number,document_system_id=p_document_system_id,
      document_url=p_document_url,updated_at=clock_timestamp() WHERE id=l.id;
  ELSIF p_state='reconciliation_required' THEN
    IF p_code IS NULL OR p_code !~ '^[a-z0-9_]{1,80}$'
    THEN RAISE EXCEPTION 'walkin_safe_code_required'; END IF;
    UPDATE public.payper_document_ledger SET state='reconciliation_required',
      reconciliation_code=p_code,updated_at=clock_timestamp() WHERE id=l.id;
  ELSE RAISE EXCEPTION 'walkin_outcome_invalid'; END IF;
  UPDATE public.accounting_events SET status=CASE WHEN p_state='succeeded' THEN 'succeeded'
    ELSE 'reconciliation_required' END,updated_at=pg_catalog.clock_timestamp()
  WHERE source_type='payment_transaction' AND source_id=p_payment_id::text
    AND purpose='noncard_payment' AND accounting_provider='payper';
  RETURN p_state;
END $$;
REVOKE ALL ON FUNCTION public.record_walkin_payper_outcome(uuid,text,text,bigint,text,text)
  FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.record_walkin_payper_outcome(uuid,text,text,bigint,text,text)
  TO service_role;

-- Cash is recorded once with a frozen catalog cart and an accounting
-- obligation in the same transaction. No CRM customer or invented identity.
CREATE FUNCTION public.record_pos_walkin_cash_sale(
  p_actor_id uuid,p_request_key uuid,p_lines jsonb,p_discount jsonb,
  p_expected_minor integer,p_site text
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE role_name text; existing public.payper_noncard_payments%ROWTYPE;
  control_row public.payper_walkin_control%ROWTYPE;
  line jsonb; item_id uuid; kind text; qty integer; item_name text; unit_price numeric;
  subtotal numeric:=0; deduction numeric:=0; total numeric;
  frozen jsonb:='[]'::jsonb; discount_snapshot jsonb; sale_id uuid;
  payment_id uuid; receipt_number text; paid_on date;
BEGIN
  IF coalesce(auth.role(),'')<>'service_role' THEN
    RAISE EXCEPTION 'service_role_required' USING ERRCODE='42501'; END IF;
  SELECT * INTO control_row FROM public.payper_walkin_control WHERE singleton FOR SHARE;
  IF NOT FOUND OR NOT control_row.enabled OR control_row.customer_system_id IS NULL OR
    control_row.activated_at IS NULL THEN RAISE EXCEPTION 'walkin_disabled'; END IF;
  SELECT role::text INTO role_name FROM public.profiles WHERE id=p_actor_id;
  IF role_name NOT IN ('admin','cashier') OR p_request_key IS NULL
  THEN RAISE EXCEPTION 'cash_sale_forbidden' USING ERRCODE='42501'; END IF;
  IF p_site IS NULL OR p_site NOT IN ('עכו','טבריה','נוף הגליל','שטח','פודטראק','קפה אקסטרים','ויה פרטה')
  THEN RAISE EXCEPTION 'accounting_site_invalid' USING ERRCODE='23514'; END IF;
  SELECT * INTO existing FROM public.payper_noncard_payments WHERE request_key=p_request_key;
  IF FOUND THEN
    IF existing.actor_id IS DISTINCT FROM p_actor_id OR existing.method<>'cash' OR
      existing.billing IS DISTINCT FROM '{"kind":"walkin"}'::jsonb OR
      existing.amount_minor IS DISTINCT FROM p_expected_minor OR
      (SELECT p.checkout_snapshot->>'site' FROM public.payment_transactions p
        WHERE p.id=existing.payment_id) IS DISTINCT FROM p_site
    THEN RAISE EXCEPTION 'request_key_conflict' USING ERRCODE='23514'; END IF;
    RETURN pg_catalog.jsonb_build_object('paymentId',existing.payment_id,'saleId',existing.sale_id,
      'receiptNumber',(SELECT s.receipt_number FROM public.sales s WHERE s.id=existing.sale_id),
      'created',false);
  END IF;
  IF pg_catalog.jsonb_typeof(p_lines)<>'array' OR
    pg_catalog.jsonb_array_length(p_lines) NOT BETWEEN 1 AND 100
  THEN RAISE EXCEPTION 'cart_invalid'; END IF;
  FOR line IN SELECT value FROM pg_catalog.jsonb_array_elements(p_lines) LOOP
    IF pg_catalog.jsonb_typeof(line)<>'object' OR
      (SELECT pg_catalog.array_agg(key ORDER BY key) FROM pg_catalog.jsonb_object_keys(line) key)
        IS DISTINCT FROM ARRAY['id','kind','qty']::text[] OR
      line->>'kind' NOT IN ('service','product') OR
      coalesce(line->>'id','') !~ '^[0-9a-fA-F-]{36}$' OR
      coalesce(line->>'qty','') !~ '^[1-9][0-9]{0,3}$'
    THEN RAISE EXCEPTION 'cart_line_invalid'; END IF;
    item_id:=(line->>'id')::uuid;kind:=line->>'kind';qty:=(line->>'qty')::integer;
    IF qty>1000 OR EXISTS(SELECT 1 FROM pg_catalog.jsonb_array_elements(frozen) prior
      WHERE prior.value->>'id'=item_id::text) THEN RAISE EXCEPTION 'cart_line_invalid'; END IF;
    IF kind='product' THEN
      SELECT nullif(pg_catalog.btrim(name),''),price INTO item_name,unit_price
        FROM public.products WHERE id=item_id AND status='פעיל' FOR SHARE;
    ELSE
      SELECT nullif(pg_catalog.btrim(name),''),price_per_person INTO item_name,unit_price
        FROM public.activities WHERE id=item_id AND status='פעיל' FOR SHARE;
    END IF;
    IF item_name IS NULL OR pg_catalog.length(item_name)>200 OR unit_price IS NULL OR
      unit_price<=0 OR unit_price*100<>pg_catalog.trunc(unit_price*100)
    THEN RAISE EXCEPTION 'catalog_item_unavailable'; END IF;
    subtotal:=subtotal+unit_price*qty;
    IF subtotal*100>2147483647 THEN RAISE EXCEPTION 'cart_amount_invalid'; END IF;
    frozen:=frozen||pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object(
      'id',item_id::text,'name',item_name,'qty',qty,'customPrice',unit_price));
  END LOOP;
  IF p_discount IS NOT NULL AND p_discount<>'null'::jsonb THEN
    IF role_name<>'admin' OR p_discount->>'mode' NOT IN ('fixed','percentage') OR
      p_discount->>'type' NOT IN ('הנחת עובד','הנחת נכה','הנחה כללית') OR
      coalesce(p_discount->>'value','') !~ '^[0-9]{1,8}(\.[0-9]{1,2})?$'
    THEN RAISE EXCEPTION 'discount_invalid'; END IF;
    IF p_discount->>'mode'='fixed' THEN deduction:=(p_discount->>'value')::numeric;
    ELSE
      IF (p_discount->>'value')::numeric>100 THEN RAISE EXCEPTION 'discount_invalid'; END IF;
      deduction:=pg_catalog.round(subtotal*(p_discount->>'value')::numeric/100,2);
    END IF;
    IF deduction<=0 THEN RAISE EXCEPTION 'discount_invalid'; END IF;
    discount_snapshot:=p_discount||pg_catalog.jsonb_build_object('original_total',subtotal,'final_total',subtotal-deduction);
  END IF;
  total:=subtotal-deduction;
  IF total<=0 OR total*100>2147483647 OR
    (total*100)::integer IS DISTINCT FROM p_expected_minor
  THEN RAISE EXCEPTION 'sale_amount_mismatch'; END IF;
  paid_on:=(pg_catalog.clock_timestamp() AT TIME ZONE 'Asia/Jerusalem')::date;
  PERFORM pg_catalog.set_config('shafan.accounting_site',p_site,true);
  INSERT INTO public.sales(items,total,method,payment_details,discount,sale_date,created_by)
  VALUES(frozen,total,'מזומן',NULL,discount_snapshot,paid_on,p_actor_id)
  RETURNING id,sales.receipt_number INTO sale_id,receipt_number;
  payment_id:=pg_catalog.gen_random_uuid();
  INSERT INTO public.payment_transactions(id,provider,operation,sale_id,amount,currency,status,
    idempotency_key,checkout_snapshot,created_by)
  VALUES(payment_id,'manual_cash','payment',sale_id,total,'ILS','succeeded',
    'noncard-'||p_request_key::text,pg_catalog.jsonb_build_object('schema_version',1,'items',frozen,
      'discount',discount_snapshot,'sale_date',paid_on::text),p_actor_id);
  UPDATE public.sales SET payment_transaction_id=payment_id WHERE id=sale_id;
  INSERT INTO public.payper_noncard_payments(payment_id,sale_id,request_key,actor_id,method,
    clearance_status,document_type,reference_document_id,check_details,billing,amount_minor)
  VALUES(payment_id,sale_id,p_request_key,p_actor_id,'cash','not_applicable',
    'invoice-receipt',NULL,NULL,'{"kind":"walkin"}'::jsonb,(total*100)::integer);
  INSERT INTO public.payper_document_ledger(payment_id,order_id,sale_id,state,source_facts,source_frozen_at)
  VALUES(payment_id,NULL,sale_id,'source_frozen',pg_catalog.jsonb_build_object(
    'sourceType','manual_cash','method','cash','paymentId',payment_id,'saleId',sale_id,
    'receiptNumber',receipt_number,'amountMinor',(total*100)::integer,'paidDate',paid_on,
    'approvalId','','items',frozen,'discount',discount_snapshot,'vatApplicable',true,
    'customerSystemId',control_row.customer_system_id),pg_catalog.clock_timestamp());
  INSERT INTO public.accounting_events(source_type,source_id,purpose,accounting_provider,status)
  VALUES('payment_transaction',payment_id::text,'noncard_payment','payper','pending');
  PERFORM pg_catalog.set_config('shafan.accounting_site','',true);
  RETURN pg_catalog.jsonb_build_object('paymentId',payment_id,'saleId',sale_id,
    'receiptNumber',receipt_number,'created',true);
END $$;
REVOKE ALL ON FUNCTION public.record_pos_walkin_cash_sale(uuid,uuid,jsonb,jsonb,integer,text)
  FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.record_pos_walkin_cash_sale(uuid,uuid,jsonb,jsonb,integer,text)
  TO service_role;

COMMIT;
