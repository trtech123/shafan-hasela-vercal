-- Future-only POS classification following Nurit's explicit site decisions.
-- No historical sale, payment, order or journal is reclassified.
BEGIN;

DO $$ BEGIN
  IF pg_catalog.to_regclass('public.rivhit_accounting_site_groups') IS NULL
    OR pg_catalog.to_regprocedure('public.reserve_pos_pelecard_with_site(uuid,uuid,jsonb,jsonb,jsonb,text)') IS NULL
    OR pg_catalog.to_regprocedure('public.record_payper_noncard_sale_with_site(uuid,uuid,text,jsonb,jsonb,jsonb,jsonb,text,text,integer,text)') IS NULL
  THEN RAISE EXCEPTION 'rivhit_site_clarification_baseline_missing' USING ERRCODE='23514'; END IF;
END $$;

-- Foodtruck remains its own accounting group, independent of Barko.
UPDATE public.rivhit_accounting_site_groups
  SET approved=true,evidence='nurit_foodtruck_separate_from_barko_20261129'
  WHERE site='פודטראק' AND accountant_sort_code=107;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.rivhit_accounting_site_groups
    WHERE site='פודטראק' AND accountant_sort_code=107 AND approved)
  THEN RAISE EXCEPTION 'foodtruck_accounting_group_missing' USING ERRCODE='23514'; END IF;
END $$;
-- Generic Field remains blocked. Only the distinct POS Via Ferrata site is approved.
UPDATE public.rivhit_accounting_site_groups
  SET approved=false,evidence='nurit_field_not_all_via_ferrata_20261129'
  WHERE site='שטח';
ALTER TABLE public.rivhit_accounting_site_groups
  DROP CONSTRAINT rivhit_accounting_site_groups_site_check,
  ADD CONSTRAINT rivhit_accounting_site_groups_site_check CHECK (site IN ('עכו','טבריה','נוף הגליל','שטח','פודטראק','קפה אקסטרים','ויה פרטה'));
INSERT INTO public.rivhit_accounting_site_groups
  (site,accountant_sort_code,evidence,approved) VALUES
  ('ויה פרטה',116,'nurit_pos_product_site_via_ferrata_20261129',true);
ALTER TABLE public.rivhit_journal_approved_mappings
  DROP CONSTRAINT rivhit_journal_approved_mappings_site_check,
  ADD CONSTRAINT rivhit_journal_approved_mappings_site_check CHECK (site IN ('עכו','טבריה','נוף הגליל','שטח','פודטראק','קפה אקסטרים','ויה פרטה'));

ALTER TABLE public.payment_transactions
  DROP CONSTRAINT payment_transactions_checkout_snapshot_check;
ALTER TABLE public.payment_transactions
  ADD CONSTRAINT payment_transactions_checkout_snapshot_check CHECK (
    pg_catalog.jsonb_typeof(checkout_snapshot)='object'
    AND (NOT checkout_snapshot ? 'site' OR
      (pg_catalog.jsonb_typeof(checkout_snapshot->'site')='string'
       AND checkout_snapshot->>'site' IN
         ('עכו','טבריה','נוף הגליל','שטח','פודטראק','קפה אקסטרים','ויה פרטה')))
    AND (public.payment_checkout_snapshot_is_safe(checkout_snapshot-'site') OR
      (provider='pelecard' AND operation='payment' AND order_id IS NOT NULL
       AND idempotency_key LIKE 'physical-%' AND checkout_snapshot ? 'source_order'
       AND public.payment_checkout_snapshot_is_safe(checkout_snapshot-'site'-'source_order')
       AND public.physical_order_source_is_safe(checkout_snapshot->'source_order')
       AND checkout_snapshot #>> '{source_order,orderId}'=order_id::text
       AND (checkout_snapshot #>> '{source_order,collected}')::numeric=amount)));

CREATE OR REPLACE FUNCTION public.freeze_payment_accounting_site() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE site_value text;
BEGIN
  IF coalesce(auth.role(),'') <> 'service_role' OR NEW.operation <> 'payment'
    OR NEW.checkout_snapshot IS NULL OR pg_catalog.jsonb_typeof(NEW.checkout_snapshot) <> 'object'
  THEN RETURN NEW; END IF;

  IF NEW.order_id IS NOT NULL THEN
    SELECT o.site INTO site_value FROM public.orders o WHERE o.id=NEW.order_id;
  ELSE
    site_value := nullif(pg_catalog.current_setting('shafan.accounting_site',true),'');
    IF site_value IS NULL THEN site_value := NEW.checkout_snapshot->>'site'; END IF;
  END IF;
  IF site_value IS NULL THEN RETURN NEW; END IF;
  IF site_value NOT IN ('עכו','טבריה','נוף הגליל','שטח','פודטראק','קפה אקסטרים','ויה פרטה')
    OR (NEW.checkout_snapshot ? 'site' AND NEW.checkout_snapshot->>'site' IS DISTINCT FROM site_value)
  THEN RAISE EXCEPTION 'accounting_site_invalid' USING ERRCODE='23514'; END IF;
  NEW.checkout_snapshot := pg_catalog.jsonb_set(NEW.checkout_snapshot,'{site}',pg_catalog.to_jsonb(site_value),true);
  RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION public.reserve_pos_pelecard_with_site(
  p_actor_id uuid,p_request_key uuid,p_lines jsonb,p_discount jsonb,p_billing jsonb,p_site text
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE result jsonb; stored_site text;
BEGIN
  IF coalesce(auth.role(),'') <> 'service_role' THEN
    RAISE EXCEPTION 'service_role_required' USING ERRCODE='42501'; END IF;
  IF p_site IS NULL OR p_site NOT IN ('עכו','טבריה','נוף הגליל','שטח','פודטראק','קפה אקסטרים','ויה פרטה') THEN
    RAISE EXCEPTION 'accounting_site_invalid' USING ERRCODE='23514'; END IF;
  PERFORM pg_catalog.set_config('shafan.accounting_site',p_site,true);
  result := public.reserve_pos_pelecard(p_actor_id,p_request_key,p_lines,p_discount,p_billing - 'site');
  PERFORM pg_catalog.set_config('shafan.accounting_site','',true);
  SELECT p.checkout_snapshot->>'site' INTO stored_site FROM public.payment_transactions p
    WHERE p.id=(result->>'paymentId')::uuid;
  IF stored_site IS DISTINCT FROM p_site THEN
    RAISE EXCEPTION 'request_key_conflict' USING ERRCODE='23514'; END IF;
  RETURN result;
END $$;

CREATE OR REPLACE FUNCTION public.record_payper_noncard_sale_with_site(
  p_actor_id uuid,p_request_key uuid,p_method text,p_lines jsonb,p_discount jsonb,
  p_check jsonb,p_billing jsonb,p_document_type text,p_reference_document_id text,
  p_expected_minor integer,p_site text
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE result jsonb; stored_site text;
BEGIN
  IF coalesce(auth.role(),'') <> 'service_role' THEN
    RAISE EXCEPTION 'service_role_required' USING ERRCODE='42501'; END IF;
  IF p_site IS NULL OR p_site NOT IN ('עכו','טבריה','נוף הגליל','שטח','פודטראק','קפה אקסטרים','ויה פרטה') THEN
    RAISE EXCEPTION 'accounting_site_invalid' USING ERRCODE='23514'; END IF;
  PERFORM pg_catalog.set_config('shafan.accounting_site',p_site,true);
  result := public.record_payper_noncard_sale(p_actor_id,p_request_key,p_method,p_lines,
    p_discount,p_check,p_billing - 'site',p_document_type,p_reference_document_id,p_expected_minor);
  PERFORM pg_catalog.set_config('shafan.accounting_site','',true);
  SELECT p.checkout_snapshot->>'site' INTO stored_site FROM public.payment_transactions p
    WHERE p.id=(result->>'paymentId')::uuid;
  IF stored_site IS DISTINCT FROM p_site THEN
    RAISE EXCEPTION 'request_key_conflict' USING ERRCODE='23514'; END IF;
  RETURN result;
END $$;

CREATE OR REPLACE FUNCTION public.freeze_rivhit_source_site() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE site_value text;
BEGIN
  SELECT p.checkout_snapshot->>'site' INTO site_value
    FROM public.payment_transactions p WHERE p.id=NEW.payment_id;
  IF site_value NOT IN ('עכו','טבריה','נוף הגליל','שטח','פודטראק','קפה אקסטרים','ויה פרטה')
    THEN site_value := NULL; END IF;
  NEW.source_facts := NEW.source_facts || pg_catalog.jsonb_build_object('site',site_value);
  RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION public.validate_pos_accounting_site() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE site_value text;
BEGIN
  IF NEW.operation<>'payment' OR NEW.order_id IS NOT NULL THEN RETURN NEW; END IF;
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

-- Freeze the catalog classification at payment creation. An unclassified
-- product can still be sold, but its document cannot be auto-posted later.
ALTER TABLE public.payment_transactions
  ADD COLUMN pos_catalog_site_resolved boolean;
CREATE FUNCTION public.freeze_pos_catalog_site_resolution() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE sale_site text;
BEGIN
  IF NEW.operation<>'payment' OR NEW.order_id IS NOT NULL THEN RETURN NEW; END IF;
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
CREATE TRIGGER trg_freeze_pos_catalog_site_resolution BEFORE INSERT
  ON public.payment_transactions FOR EACH ROW
  EXECUTE FUNCTION public.freeze_pos_catalog_site_resolution();
REVOKE ALL ON FUNCTION public.freeze_pos_catalog_site_resolution()
  FROM PUBLIC,anon,authenticated,service_role;
CREATE FUNCTION public.protect_pos_catalog_site_resolution() RETURNS trigger
LANGUAGE plpgsql SET search_path='' AS $$
BEGIN
  IF NEW.pos_catalog_site_resolved IS DISTINCT FROM OLD.pos_catalog_site_resolved THEN
    RAISE EXCEPTION 'pos_catalog_site_immutable' USING ERRCODE='42501'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER trg_protect_pos_catalog_site_resolution BEFORE UPDATE OF pos_catalog_site_resolved
  ON public.payment_transactions FOR EACH ROW
  EXECUTE FUNCTION public.protect_pos_catalog_site_resolution();
REVOKE ALL ON FUNCTION public.protect_pos_catalog_site_resolution()
  FROM PUBLIC,anon,authenticated,service_role;

CREATE OR REPLACE FUNCTION public.rivhit_source_activity_site_resolved(
  p_payment_id uuid,p_site text) RETURNS boolean
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $$
DECLARE payment public.payment_transactions%ROWTYPE;
  ord public.orders%ROWTYPE;
  line jsonb;
BEGIN
  IF coalesce(auth.role(),'')<>'service_role' THEN
    RAISE EXCEPTION 'service_role_required' USING ERRCODE='42501'; END IF;
  SELECT * INTO payment FROM public.payment_transactions WHERE id=p_payment_id;
  IF payment.id IS NULL OR p_site IS NULL THEN RETURN false; END IF;
  IF payment.order_id IS NULL AND payment.pos_catalog_site_resolved IS NOT NULL THEN
    RETURN payment.pos_catalog_site_resolved
      AND payment.checkout_snapshot->>'site'=p_site;
  END IF;
  IF payment.order_id IS NOT NULL THEN
    SELECT * INTO ord FROM public.orders WHERE id=payment.order_id;
    IF ord.id IS NULL THEN RETURN false; END IF;
    IF ord.activity_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.activities a
      WHERE a.id=ord.activity_id AND a.site=p_site) THEN RETURN false; END IF;
    IF pg_catalog.jsonb_typeof(ord.quotation_snapshot->'selected_activities')='array' THEN
      FOR line IN SELECT value FROM pg_catalog.jsonb_array_elements(
        ord.quotation_snapshot->'selected_activities') LOOP
        IF line->>'item_type'='activity' AND line->>'activity_id' IS NOT NULL
          AND NOT EXISTS (SELECT 1 FROM public.activities a
            WHERE a.id::text=line->>'activity_id' AND a.site=p_site)
        THEN RETURN false; END IF;
      END LOOP;
    END IF;
  ELSIF EXISTS (SELECT 1 FROM pg_catalog.jsonb_array_elements(
      CASE WHEN pg_catalog.jsonb_typeof(payment.checkout_snapshot->'items')='array'
        THEN payment.checkout_snapshot->'items' ELSE '[]'::jsonb END) item
      JOIN public.activities a ON a.id::text=item.value->>'id'
      WHERE a.site IS DISTINCT FROM p_site) THEN RETURN false;
  END IF;
  RETURN true;
END $$;

CREATE OR REPLACE FUNCTION public.monthly_payment_report(
  p_year integer,p_month integer,p_site text DEFAULT NULL,p_register text DEFAULT NULL
) RETURNS TABLE (
  day date,site text,register_number text,payment_method text,
  completed_count bigint,gross_amount numeric,refund_count bigint,refund_amount numeric,
  issued_document_count bigint
) LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE month_start date; month_end date;
BEGIN
  IF auth.uid() IS NULL OR NOT EXISTS (SELECT 1 FROM public.profiles u
    WHERE u.id=auth.uid() AND u.role::text='admin') THEN
    RAISE EXCEPTION 'admin_required' USING ERRCODE='42501'; END IF;
  IF p_year NOT BETWEEN 2020 AND 2100 OR p_month NOT BETWEEN 1 AND 12
    OR (p_site IS NOT NULL AND p_site NOT IN
      ('עכו','טבריה','נוף הגליל','שטח','פודטראק','קפה אקסטרים','ויה פרטה'))
    OR (p_register IS NOT NULL AND p_register NOT IN ('003','004','005','006',''))
  THEN RAISE EXCEPTION 'report_filter_invalid' USING ERRCODE='22023'; END IF;
  month_start:=pg_catalog.make_date(p_year,p_month,1);
  month_end:=(month_start + INTERVAL '1 month')::date;
  RETURN QUERY
  WITH facts AS (
    SELECT p.id,p.operation,p.amount,
      CASE WHEN p.operation='refund' THEN p.updated_at
        ELSE coalesce(p.verified_at,p.updated_at) END AS completed_at,
      CASE WHEN p.operation='refund' THEN parent.provider ELSE p.provider END AS provider,
      CASE WHEN p.operation='refund' THEN parent.checkout_snapshot->>'site'
        ELSE p.checkout_snapshot->>'site' END AS saved_site,
      CASE WHEN p.operation='refund' THEN parent.id ELSE p.id END AS original_payment_id
    FROM public.payment_transactions p
    LEFT JOIN public.payment_transactions parent ON parent.id=p.parent_transaction_id
    WHERE (p.operation='payment' AND p.status='succeeded' AND p.sale_id IS NOT NULL
        AND p.currency='ILS')
      OR (p.operation='refund' AND p.status='refunded' AND parent.status='succeeded'
        AND parent.sale_id IS NOT NULL AND p.currency='ILS' AND parent.currency='ILS')
  ), scoped AS (
    SELECT (f.completed_at AT TIME ZONE 'Asia/Jerusalem')::date AS local_day,
      coalesce(nullif(f.saved_site,''),'לא ידוע') AS saved_site,
      coalesce(i.register_number,'') AS register_id,
      CASE f.provider WHEN 'pelecard' THEN 'אשראי'
        WHEN 'manual_cash' THEN 'מזומן' WHEN 'manual_check' THEN 'צ׳ק'
        ELSE 'אחר' END AS method,
      f.operation,f.amount,
      CASE WHEN f.operation='payment' THEN (SELECT count(*)
        FROM public.payper_document_ledger l
        WHERE l.payment_id=f.id AND l.state='succeeded') ELSE 0 END AS issued_document_count
    FROM facts f LEFT JOIN public.physical_payment_intents i
      ON i.payment_id=f.original_payment_id
    WHERE f.completed_at >= (month_start::timestamp AT TIME ZONE 'Asia/Jerusalem')
      AND f.completed_at < (month_end::timestamp AT TIME ZONE 'Asia/Jerusalem')
  )
  SELECT s.local_day,s.saved_site,s.register_id,s.method,
    count(*) FILTER (WHERE s.operation='payment')::bigint,
    coalesce(sum(s.amount) FILTER (WHERE s.operation='payment'),0),
    count(*) FILTER (WHERE s.operation='refund')::bigint,
    coalesce(sum(s.amount) FILTER (WHERE s.operation='refund'),0),
    sum(s.issued_document_count)::bigint
  FROM scoped s
  WHERE (p_site IS NULL OR s.saved_site=p_site)
    AND (p_register IS NULL OR s.register_id=p_register)
  GROUP BY s.local_day,s.saved_site,s.register_id,s.method
  ORDER BY s.local_day,s.saved_site,s.register_id,s.method;
END $$;

CREATE OR REPLACE FUNCTION public.monthly_identified_payers(
  p_year integer,p_month integer,p_site text DEFAULT NULL,p_register text DEFAULT NULL
) RETURNS TABLE (identified_customers bigint,unidentified_payments bigint)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE month_start date; month_end date;
BEGIN
  IF auth.uid() IS NULL OR NOT EXISTS (SELECT 1 FROM public.profiles u
    WHERE u.id=auth.uid() AND u.role::text='admin') THEN
    RAISE EXCEPTION 'admin_required' USING ERRCODE='42501'; END IF;
  IF p_year NOT BETWEEN 2020 AND 2100 OR p_month NOT BETWEEN 1 AND 12
    OR (p_site IS NOT NULL AND p_site NOT IN
      ('עכו','טבריה','נוף הגליל','שטח','פודטראק','קפה אקסטרים','ויה פרטה'))
    OR (p_register IS NOT NULL AND p_register NOT IN ('003','004','005','006',''))
  THEN RAISE EXCEPTION 'report_filter_invalid' USING ERRCODE='22023'; END IF;
  month_start:=pg_catalog.make_date(p_year,p_month,1);
  month_end:=(month_start + INTERVAL '1 month')::date;
  RETURN QUERY SELECT count(DISTINCT cs.customer_id)::bigint,
    count(*) FILTER (WHERE cs.customer_id IS NULL)::bigint
    FROM public.payment_transactions p
    LEFT JOIN public.payper_payment_billing_snapshots b ON b.payment_id=p.id
    LEFT JOIN public.customer_snapshots cs ON cs.id=b.source_customer_snapshot_id
    LEFT JOIN public.physical_payment_intents i ON i.payment_id=p.id
    WHERE p.operation='payment' AND p.status='succeeded' AND p.sale_id IS NOT NULL
      AND p.currency='ILS'
      AND coalesce(p.verified_at,p.updated_at) >=
        (month_start::timestamp AT TIME ZONE 'Asia/Jerusalem')
      AND coalesce(p.verified_at,p.updated_at) <
        (month_end::timestamp AT TIME ZONE 'Asia/Jerusalem')
      AND (p_site IS NULL OR coalesce(nullif(p.checkout_snapshot->>'site',''),'לא ידוע')=p_site)
      AND (p_register IS NULL OR coalesce(i.register_number,'')=p_register);
END $$;

COMMIT;
