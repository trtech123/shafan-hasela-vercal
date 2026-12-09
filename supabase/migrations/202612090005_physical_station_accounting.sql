-- Shared catalog for new standalone CT20 reservations. Orders and other tenders
-- keep their existing accounting-site rules.
BEGIN;

CREATE FUNCTION public.physical_standalone_station_site(p_workstation text) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE station_site text;
BEGIN
  SELECT CASE WHEN d.register_number='004' THEN 'עכו' ELSE d.accounting_site END
    INTO station_site
  FROM public.physical_terminal_devices d
  JOIN public.cash_registers r ON r.code=d.cash_register_code
  WHERE r.code=p_workstation AND r.active AND d.enabled AND d.model='CT20'
    AND (d.register_number='004'
      OR (d.register_number='005' AND d.accounting_site='טבריה')
      OR (d.register_number='006' AND d.accounting_site='קפה אקסטרים'))
  FOR SHARE OF d,r;
  IF station_site IS NULL THEN
    RAISE EXCEPTION 'physical_register_unassigned' USING ERRCODE='23514';
  END IF;
  RETURN station_site;
END $$;
REVOKE ALL ON FUNCTION public.physical_standalone_station_site(text)
  FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION public.physical_station_site_for_payment(
  p_provider text,p_key text,p_order_id uuid,p_checkout_snapshot jsonb
) RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE workstation text; site_value text;
BEGIN
  workstation:=nullif(pg_catalog.current_setting('shafan.physical_station_workstation',true),'');
  IF workstation IS NULL OR p_provider IS DISTINCT FROM 'pelecard'
    OR p_order_id IS NOT NULL OR p_key NOT LIKE 'physical-%' THEN RETURN NULL; END IF;
  site_value:=public.physical_standalone_station_site(workstation);
  IF p_checkout_snapshot->>'site' IS DISTINCT FROM site_value THEN
    RAISE EXCEPTION 'physical_site_mismatch' USING ERRCODE='23514';
  END IF;
  RETURN site_value;
END $$;
REVOKE ALL ON FUNCTION public.physical_station_site_for_payment(text,text,uuid,jsonb)
  FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION public.reserve_physical_station_payment(
  p_actor_id uuid,p_request_key uuid,p_workstation text,p_amount_minor integer,
  p_checkout_snapshot jsonb,p_billing_snapshot jsonb,p_walkin boolean
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE site_value text; result jsonb; canonical_snapshot jsonb; line jsonb;
  line_id uuid; product_price numeric; activity_price numeric; previous_station text;
BEGIN
  IF coalesce(auth.role(),'')<>'service_role' THEN
    RAISE EXCEPTION 'service_role_required' USING ERRCODE='42501';
  END IF;
  site_value:=public.physical_standalone_station_site(p_workstation);
  IF jsonb_typeof(p_checkout_snapshot) IS DISTINCT FROM 'object' OR
    NOT public.payment_checkout_snapshot_is_safe(p_checkout_snapshot-'site') OR
    jsonb_typeof(p_checkout_snapshot->'items') IS DISTINCT FROM 'array' OR
    jsonb_array_length(p_checkout_snapshot->'items') NOT BETWEEN 1 AND 100 OR
    p_walkin IS NULL THEN
    RAISE EXCEPTION 'physical_snapshot_invalid' USING ERRCODE='23514';
  END IF;
  IF p_checkout_snapshot ? 'site' AND p_checkout_snapshot->>'site' IS DISTINCT FROM site_value THEN
    RAISE EXCEPTION 'physical_site_mismatch' USING ERRCODE='23514';
  END IF;
  canonical_snapshot:=p_checkout_snapshot || jsonb_build_object('site',site_value);
  -- Existing intents are checked against the immutable reservation snapshot,
  -- even if the live catalog has since changed.
  IF NOT EXISTS (SELECT 1 FROM public.physical_payment_intents WHERE request_key=p_request_key) THEN
    FOR line IN SELECT value FROM jsonb_array_elements(canonical_snapshot->'items') LOOP
      line_id:=(line->>'id')::uuid;
      SELECT price INTO product_price FROM public.products
        WHERE id=line_id AND status='פעיל' FOR SHARE;
      SELECT price_per_person INTO activity_price FROM public.activities
        WHERE id=line_id AND status='פעיל' FOR SHARE;
      IF (product_price IS NULL) = (activity_price IS NULL) OR
         coalesce(product_price,activity_price) IS DISTINCT FROM (line->>'customPrice')::numeric THEN
        RAISE EXCEPTION 'physical_catalog_unavailable' USING ERRCODE='23514';
      END IF;
    END LOOP;
  END IF;
  previous_station:=pg_catalog.current_setting('shafan.physical_station_workstation',true);
  PERFORM pg_catalog.set_config('shafan.physical_station_workstation',p_workstation,true);
  IF p_walkin THEN
    IF p_billing_snapshot IS DISTINCT FROM '{}'::jsonb THEN
      RAISE EXCEPTION 'physical_snapshot_invalid' USING ERRCODE='23514';
    END IF;
    result:=public.reserve_physical_walkin_payment(p_actor_id,p_request_key,p_workstation,p_amount_minor,canonical_snapshot);
  ELSE
    result:=public.reserve_physical_payment(p_actor_id,p_request_key,p_workstation,p_amount_minor,
      canonical_snapshot,p_billing_snapshot);
  END IF;
  PERFORM pg_catalog.set_config('shafan.physical_station_workstation',coalesce(previous_station,''),true);
  RETURN result;
END $$;
REVOKE ALL ON FUNCTION public.reserve_physical_station_payment(uuid,uuid,text,integer,jsonb,jsonb,boolean)
  FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.reserve_physical_station_payment(uuid,uuid,text,integer,jsonb,jsonb,boolean)
  TO service_role;


CREATE OR REPLACE FUNCTION public.freeze_standalone_payment_site() RETURNS trigger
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
  NEW.pos_site := public.physical_station_site_for_payment(NEW.provider,NEW.idempotency_key,
    NEW.order_id,NEW.checkout_snapshot);
  IF NEW.pos_site IS NOT NULL THEN
    IF NEW.sale_id IS NOT NULL THEN RAISE EXCEPTION 'physical_site_mismatch' USING ERRCODE='23514'; END IF;
    RETURN NEW;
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

CREATE OR REPLACE FUNCTION public.validate_pos_accounting_site() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE site_value text;
BEGIN
  IF NEW.operation<>'payment' OR NEW.order_id IS NOT NULL THEN RETURN NEW; END IF;
  IF public.physical_station_site_for_payment(NEW.provider,NEW.idempotency_key,
    NEW.order_id,NEW.checkout_snapshot) IS NOT NULL THEN RETURN NEW; END IF;
  site_value:=NEW.checkout_snapshot->>'site';
  IF site_value IS NULL THEN RETURN NEW; END IF;
  -- The POS-only Via Ferrata site requires every saved line to be a
  -- currently active product explicitly classified as Via Ferrata. The
  -- immutable payment snapshot then retains that selected accounting site.
  IF site_value='ויה פרטה' THEN
    IF pg_catalog.jsonb_typeof(NEW.checkout_snapshot->'items')='array'
      AND pg_catalog.jsonb_array_length(NEW.checkout_snapshot->'items')>0
      AND NOT EXISTS (SELECT 1 FROM pg_catalog.jsonb_array_elements(
        NEW.checkout_snapshot->'items') line
        WHERE NOT EXISTS (SELECT 1 FROM public.products product
          WHERE product.id::text=line.value->>'id'
            AND product.site='ויה פרטה' AND product.status='פעיל')
          OR EXISTS (SELECT 1 FROM public.activities a
            WHERE a.id::text=line.value->>'id'))
    THEN RETURN NEW; END IF;
    RAISE EXCEPTION 'accounting_site_mismatch' USING ERRCODE='23514';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_catalog.jsonb_array_elements(
      coalesce(NEW.checkout_snapshot->'items','[]'::jsonb)) line
      JOIN public.activities a ON a.id::text=line.value->>'id'
      WHERE a.site IS NOT NULL AND a.site IS DISTINCT FROM site_value)
    OR EXISTS (SELECT 1 FROM pg_catalog.jsonb_array_elements(
      coalesce(NEW.checkout_snapshot->'items','[]'::jsonb)) line
      JOIN public.products product ON product.id::text=line.value->>'id'
      WHERE product.site IS NOT NULL AND product.site IS DISTINCT FROM site_value)
  THEN RAISE EXCEPTION 'accounting_site_mismatch' USING ERRCODE='23514'; END IF;
  RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION public.freeze_pos_catalog_site_resolution() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE sale_site text;
BEGIN
  IF NEW.operation<>'payment' OR NEW.order_id IS NOT NULL THEN RETURN NEW; END IF;
  IF public.physical_station_site_for_payment(NEW.provider,NEW.idempotency_key,
    NEW.order_id,NEW.checkout_snapshot) IS NOT NULL THEN
    NEW.pos_catalog_site_resolved:=true;
    RETURN NEW;
  END IF;
  sale_site:=NEW.checkout_snapshot->>'site';
  IF sale_site IS NULL
    OR pg_catalog.jsonb_typeof(NEW.checkout_snapshot->'items')<>'array'
  THEN NEW.pos_catalog_site_resolved:=false; RETURN NEW; END IF;
  IF pg_catalog.jsonb_array_length(NEW.checkout_snapshot->'items')=0
  THEN NEW.pos_catalog_site_resolved:=false; RETURN NEW; END IF;
  NEW.pos_catalog_site_resolved:=NOT EXISTS (
    SELECT 1 FROM pg_catalog.jsonb_array_elements(NEW.checkout_snapshot->'items') line
    WHERE (SELECT count(*) FROM public.products p
        WHERE p.id::text=line.value->>'id')
      + (SELECT count(*) FROM public.activities a
        WHERE a.id::text=line.value->>'id') <> 1
      OR NOT (
        EXISTS (SELECT 1 FROM public.products p
          WHERE p.id::text=line.value->>'id' AND p.site=sale_site)
        OR EXISTS (SELECT 1 FROM public.activities a
          WHERE a.id::text=line.value->>'id' AND a.site=sale_site)));
  RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION public.guard_physical_intent_site() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE assigned_site text; assigned_workstation text; device_enabled boolean;
  payment_site text; payment_order_id uuid;
BEGIN
  -- This guard prepares new assignments only. The approved 004 path keeps
  -- its existing reservation and role checks unchanged.
  IF nullif(pg_catalog.current_setting('shafan.physical_station_workstation',true),'') IS NOT NULL THEN
    IF NEW.workstation_code IS DISTINCT FROM
        pg_catalog.current_setting('shafan.physical_station_workstation',true)
      OR NEW.checkout_snapshot->>'site' IS DISTINCT FROM
        public.physical_standalone_station_site(NEW.workstation_code)
      OR NOT EXISTS (SELECT 1 FROM public.physical_terminal_devices d
        WHERE d.cash_register_code=NEW.workstation_code AND d.register_number=NEW.register_number)
    THEN RAISE EXCEPTION 'physical_assignment_mismatch' USING ERRCODE='23514'; END IF;
  END IF;
  IF NEW.register_number='004' THEN RETURN NEW; END IF;
  SELECT d.accounting_site,d.cash_register_code,d.enabled
    INTO assigned_site,assigned_workstation,device_enabled
    FROM public.physical_terminal_devices d WHERE d.register_number=NEW.register_number;
  IF device_enabled IS DISTINCT FROM true OR
     assigned_workstation IS DISTINCT FROM NEW.workstation_code THEN
    RAISE EXCEPTION 'physical_assignment_mismatch' USING ERRCODE='23514';
  END IF;
  IF NEW.register_number<>'004' AND assigned_site IS NULL THEN
    RAISE EXCEPTION 'physical_site_required' USING ERRCODE='23514';
  END IF;
  IF assigned_site IS NOT NULL THEN
    SELECT p.order_id,p.checkout_snapshot->>'site'
      INTO payment_order_id,payment_site
      FROM public.payment_transactions p WHERE p.id=NEW.payment_id;
    -- Existing-order reservations freeze the order ID, but their checkout
    -- snapshot does not contain a top-level site. Use the locked order row.
    IF payment_order_id IS NOT NULL THEN
      SELECT o.site INTO payment_site FROM public.orders o
        WHERE o.id=payment_order_id;
    END IF;
    IF payment_site IS DISTINCT FROM assigned_site OR
       (NEW.checkout_snapshot ? 'site' AND
        NEW.checkout_snapshot->>'site' IS DISTINCT FROM assigned_site) THEN
      RAISE EXCEPTION 'physical_site_mismatch' USING ERRCODE='23514';
    END IF;
  END IF;
  RETURN NEW;
END $$;

-- Identified direct CT20 transactions already supply a verified provider document.
CREATE OR REPLACE FUNCTION public.record_physical_direct_document(p_payment_id uuid)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE i public.physical_payment_intents%ROWTYPE; p public.payment_transactions%ROWTYPE;
  s public.sales%ROWTYPE; l public.payper_document_ledger%ROWTYPE;
  doc jsonb; payment jsonb; num text; link text; system_id text; document_id text;
BEGIN
  IF coalesce(auth.role(),'')<>'service_role' THEN
    RAISE EXCEPTION 'service_role_required' USING ERRCODE='42501'; END IF;
  SELECT * INTO i FROM public.physical_payment_intents WHERE payment_id=p_payment_id FOR UPDATE;
  SELECT * INTO p FROM public.payment_transactions WHERE id=p_payment_id;
  SELECT * INTO l FROM public.payper_document_ledger WHERE payment_id=p_payment_id FOR UPDATE;
  SELECT * INTO s FROM public.sales WHERE id=l.sale_id;
  doc:=i.first_response->'document'; payment:=i.first_response->'payment';
  num:=doc->>'number'; link:=doc->>'url';
  system_id:=doc->>'systemId'; document_id:=doc->>'documentId';
  IF l.state='succeeded' AND l.document_origin='automatic' AND
    l.document_number=num AND l.document_url=link AND
    l.physical_document_system_id IS NOT DISTINCT FROM system_id AND
    l.physical_document_id IS NOT DISTINCT FROM document_id THEN RETURN true; END IF;
  IF i.payment_id IS NULL OR i.route<>'direct' OR i.state<>'succeeded' OR
    i.register_number NOT IN ('004','005','006') OR i.first_response IS NULL OR
    payment->>'transactionId' IS DISTINCT FROM i.provider_transaction_id OR
    payment->>'amountMinor' IS DISTINCT FROM i.amount_minor::text OR
    doc->>'state'<>'succeeded' OR
    doc->>'status' NOT IN ('000','OK','Success') OR
    num IS NULL OR num !~ '^[1-9][0-9]{0,29}$' OR
    link IS NULL OR link !~
      '^https://app\.payper\.co\.il/public/invoice_show/[1-9][0-9]{0,29}(\?ak=[A-Za-z0-9_-]{16,128})?$' OR
    system_id IS NULL OR system_id !~ '^[1-9][0-9]{0,29}$' OR
    split_part(split_part(link,'?',1),'/',6)<>system_id OR
    (document_id IS NOT NULL AND document_id !~ '^[A-Za-z0-9_-]{1,100}$') OR
    p.status<>'succeeded' OR p.provider<>'pelecard' OR p.operation<>'payment' OR
    p.currency<>'ILS' OR p.sale_id IS DISTINCT FROM i.sale_id OR
    p.provider_transaction_id IS DISTINCT FROM i.provider_transaction_id OR
    l.state<>'source_blocked' OR l.reconciliation_code<>'physical_provider_confirmation_required' OR
    l.sale_id IS DISTINCT FROM i.sale_id OR l.order_id IS DISTINCT FROM p.order_id OR
    s.id IS NULL OR s.payment_transaction_id IS DISTINCT FROM p_payment_id OR
    s.total IS DISTINCT FROM p.amount OR p.amount IS DISTINCT FROM i.amount_minor::numeric/100 OR
    EXISTS(SELECT 1 FROM public.accounting_documents d WHERE d.status='succeeded'
      AND d.source_id IN (p_payment_id::text,s.id::text))
  THEN RAISE EXCEPTION 'physical_direct_document_reconciliation_required' USING ERRCODE='23514'; END IF;
  UPDATE public.payper_document_ledger SET state='succeeded',document_origin='automatic',
    source_facts=jsonb_build_object('physicalPaymentId',p_payment_id,
      'providerTransactionId',i.provider_transaction_id,'providerUid',i.provider_uid,
      'firstJ4Response',true,'providerIssuedAutomatically',true),
    source_frozen_at=p.created_at,dispatch_reserved_at=p.verified_at,
    provider_trx_record_id=i.provider_transaction_id,
    document_number=num,document_url=link,physical_document_system_id=system_id,
    physical_document_id=document_id,reconciliation_code=NULL,updated_at=clock_timestamp()
    WHERE payment_id=p_payment_id;
  RETURN true;
END $$;

COMMIT;
