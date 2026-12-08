-- One authorised journal, one scheduled attempt on 2026-12-10. No posting is
-- enabled by this migration. The existing global daily-date guard remains.
BEGIN;

CREATE TABLE public.rivhit_one_off_20261210 (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  batch_id uuid NOT NULL CHECK (batch_id='c4a9a83f-b71c-4536-9e18-93417abdc208'::uuid),
  entry_id uuid NOT NULL CHECK (entry_id='2ffe6e64-c46e-4393-b4ef-931a2c6d9dd6'::uuid),
  scheduled_day date NOT NULL CHECK (scheduled_day=DATE '2026-12-10'),
  state text NOT NULL CHECK (state IN ('scheduled','dispatched','claimed',
    'verified','existing_match','preflight_blocked','uncertain',
    'reconciliation_required','failed','expired')),
  dispatched_at timestamptz,
  claimed_at timestamptz,
  finished_at timestamptz,
  net_request_id bigint,
  probe_request_id bigint,
  result_detail text CHECK (pg_catalog.length(result_detail)<=200),
  created_at timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp()
);
ALTER TABLE public.rivhit_one_off_20261210 ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.rivhit_one_off_20261210 FROM PUBLIC, anon, authenticated, service_role;
CREATE POLICY rivhit_one_off_admin_read ON public.rivhit_one_off_20261210
  FOR SELECT TO authenticated USING (EXISTS (SELECT 1 FROM public.profiles p
    WHERE p.id=auth.uid() AND p.role::text='admin'));
GRANT SELECT ON public.rivhit_one_off_20261210 TO authenticated, service_role;

CREATE FUNCTION public.rivhit_one_off_20261210_secret_hash() RETURNS text
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $$
DECLARE result text;
BEGIN
  IF auth.role()<>'service_role' THEN
    RAISE EXCEPTION 'service_role_required' USING ERRCODE='42501'; END IF;
  SELECT pg_catalog.encode(extensions.digest(v.decrypted_secret,'sha256'),'hex')
    INTO result FROM vault.decrypted_secrets v
    WHERE v.name='rivhit_one_off_20261210_secret';
  IF result IS NULL OR result !~ '^[0-9a-f]{64}$' THEN
    RAISE EXCEPTION 'one_off_secret_unavailable' USING ERRCODE='22023'; END IF;
  RETURN result;
END $$;
REVOKE ALL ON FUNCTION public.rivhit_one_off_20261210_secret_hash()
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.rivhit_one_off_20261210_secret_hash() TO service_role;

CREATE FUNCTION public.rivhit_one_off_20261210_claim() RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE
  v_local timestamp := pg_catalog.clock_timestamp() AT TIME ZONE 'Asia/Jerusalem';
  v_run public.rivhit_one_off_20261210%ROWTYPE;
  v_control public.rivhit_journal_control%ROWTYPE;
  v_entry public.rivhit_journal_entries%ROWTYPE;
  v_batch public.rivhit_daily_journal_batches%ROWTYPE;
BEGIN
  IF auth.role()<>'service_role' THEN
    RAISE EXCEPTION 'service_role_required' USING ERRCODE='42501'; END IF;
  IF v_local::date<>DATE '2026-12-10' OR v_local::time<TIME '23:00'
    OR v_local::time>=TIME '23:20' THEN RETURN false; END IF;
  SELECT * INTO v_run FROM public.rivhit_one_off_20261210
    WHERE singleton FOR UPDATE;
  IF NOT FOUND OR v_run.state<>'dispatched' OR v_run.net_request_id IS NULL
    THEN RETURN false; END IF;
  SELECT * INTO v_control FROM public.rivhit_journal_control
    WHERE singleton FOR UPDATE;
  SELECT * INTO v_entry FROM public.rivhit_journal_entries
    WHERE id='2ffe6e64-c46e-4393-b4ef-931a2c6d9dd6'::uuid FOR UPDATE;
  SELECT * INTO v_batch FROM public.rivhit_daily_journal_batches
    WHERE id='c4a9a83f-b71c-4536-9e18-93417abdc208'::uuid FOR UPDATE;
  IF v_control.singleton IS DISTINCT FROM true
    OR v_control.capture_enabled IS DISTINCT FROM true
    OR v_control.posting_enabled IS DISTINCT FROM false
    OR v_control.cutover_at IS DISTINCT FROM '2026-12-01 01:00:00+00'::timestamptz
    OR v_entry.id IS NULL OR v_entry.status<>'ready'
    OR v_entry.batch_id IS DISTINCT FROM v_batch.id
    OR v_entry.entry_key<>'daily'
    OR v_entry.dispatch_reserved_at IS NOT NULL
    OR v_entry.provider_year IS NOT NULL OR v_entry.provider_month IS NOT NULL
    OR v_entry.provider_line IS NOT NULL OR v_entry.report_journal_id IS NOT NULL
    OR v_entry.request_reference IS DISTINCT FROM
      'shafan:daily:c4a9a83f-b71c-4536-9e18-93417abdc208'
    OR v_entry.payload_hash IS DISTINCT FROM
      '5037c397568ce37830133eb8a0cc70c1eb1f33176b2d7c97e006a3982ba60857'
    OR v_entry.request_payload->>'reference_date' IS DISTINCT FROM '03122026'
    OR v_entry.request_payload->>'reference1' IS DISTINCT FROM
      'c4a9a83f-b71c-4536-9e18-93417abdc208'
    OR v_entry.request_payload->>'reference2' IS DISTINCT FROM
      'SF-c4a9a83f-b71c-4536-9e18-93417abdc208'
    OR v_entry.request_payload->>'amount' IS DISTINCT FROM '1'
    OR v_entry.request_payload->>'sort_code' IS DISTINCT FROM '107'
    OR v_entry.request_payload->>'customer_id_debit' IS DISTINCT FROM '51929'
    OR v_entry.request_payload->>'customer_id_credit' IS DISTINCT FROM '51932'
    OR v_entry.expected_vat IS DISTINCT FROM 0.15
    OR v_batch.posting_day IS DISTINCT FROM DATE '2026-12-03'
    OR v_batch.provider IS DISTINCT FROM 'manual_cash'
    OR v_batch.site IS DISTINCT FROM 'פודטראק'
    OR v_batch.gross_amount IS DISTINCT FROM 1
    OR v_batch.vat_amount IS DISTINCT FROM 0.15
    OR v_batch.source_count IS DISTINCT FROM 1
    OR v_entry.mapping_version IS DISTINCT FROM v_batch.mapping_version
    OR (SELECT count(*) FROM public.rivhit_journal_entries WHERE status='ready')<>1
    OR (SELECT count(*) FROM public.rivhit_daily_journal_members
      WHERE batch_id=v_batch.id AND source_id='2473cada-66b7-4fb6-84b5-9a503f97ffec'::uuid)<>1
    OR (SELECT count(*) FROM public.rivhit_daily_journal_members
      WHERE batch_id=v_batch.id)<>1
    OR NOT EXISTS (SELECT 1 FROM public.rivhit_journal_sources s
      WHERE s.id='2473cada-66b7-4fb6-84b5-9a503f97ffec'::uuid
        AND s.payper_document_number='200010'
        AND s.payment_id='6eaf389d-2bc1-4c5a-af07-bb5eecc75c50'::uuid
        AND s.sale_id='971a2c6b-c528-42f4-922c-ccda1f136e30'::uuid
        AND s.source_facts->>'amount'='1.00'
        AND s.source_facts->>'provider'='manual_cash'
        AND s.source_facts->>'site'='פודטראק')
    OR NOT EXISTS (SELECT 1 FROM public.rivhit_journal_approved_mappings m
      WHERE m.provider=v_batch.provider AND m.site=v_batch.site
        AND m.mapping_version=v_batch.mapping_version AND m.enabled
        AND m.sort_code=107 AND m.debit_account=51929
        AND m.credit_account=51932 AND m.vat_rate_basis_points=1800)
    OR EXISTS (SELECT 1 FROM public.rivhit_late_single_batch_release)
  THEN RETURN false; END IF;
  INSERT INTO public.rivhit_late_single_batch_release
    (batch_id,entry_id,release_day) VALUES (v_batch.id,v_entry.id,DATE '2026-12-10');
  UPDATE public.rivhit_journal_control SET posting_enabled=true WHERE singleton;
  UPDATE public.rivhit_one_off_20261210 SET state='claimed',claimed_at=pg_catalog.clock_timestamp()
    WHERE singleton;
  RETURN true;
END $$;
REVOKE ALL ON FUNCTION public.rivhit_one_off_20261210_claim()
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.rivhit_one_off_20261210_claim() TO service_role;

CREATE FUNCTION public.rivhit_one_off_20261210_finish(p_result text,p_detail text DEFAULT NULL)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE v_state text;
BEGIN
  IF auth.role()<>'service_role' THEN
    RAISE EXCEPTION 'service_role_required' USING ERRCODE='42501'; END IF;
  IF p_result NOT IN ('verified','existing_match','preflight_blocked',
    'uncertain','reconciliation_required','failed')
    OR pg_catalog.length(p_detail)>200 THEN
    RAISE EXCEPTION 'one_off_result_invalid' USING ERRCODE='22023'; END IF;
  SELECT state INTO v_state FROM public.rivhit_one_off_20261210
    WHERE singleton FOR UPDATE;
  IF v_state NOT IN ('dispatched','claimed') THEN RETURN false; END IF;
  PERFORM 1 FROM public.rivhit_journal_control WHERE singleton FOR UPDATE;
  UPDATE public.rivhit_journal_control SET posting_enabled=false
    WHERE singleton AND posting_enabled=true AND v_state='claimed';
  DELETE FROM public.rivhit_late_single_batch_release
    WHERE batch_id='c4a9a83f-b71c-4536-9e18-93417abdc208'::uuid
      AND entry_id='2ffe6e64-c46e-4393-b4ef-931a2c6d9dd6'::uuid;
  UPDATE public.rivhit_one_off_20261210 SET state=p_result,
    finished_at=pg_catalog.clock_timestamp(),result_detail=p_detail WHERE singleton;
  RETURN true;
END $$;
REVOKE ALL ON FUNCTION public.rivhit_one_off_20261210_finish(text,text)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.rivhit_one_off_20261210_finish(text,text) TO service_role;

CREATE FUNCTION public.rivhit_one_off_20261210_cron_tick() RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE
  v_local timestamp := pg_catalog.clock_timestamp() AT TIME ZONE 'Asia/Jerusalem';
  v_state text;
  v_secret text;
  v_request bigint;
BEGIN
  SELECT state INTO v_state FROM public.rivhit_one_off_20261210
    WHERE singleton FOR UPDATE;
  IF NOT FOUND THEN RETURN; END IF;
  IF v_local>=TIMESTAMP '2026-12-10 23:30:00' THEN
    PERFORM 1 FROM public.rivhit_journal_control WHERE singleton FOR UPDATE;
    UPDATE public.rivhit_journal_control SET posting_enabled=false
      WHERE singleton AND posting_enabled=true AND v_state='claimed';
    DELETE FROM public.rivhit_late_single_batch_release
      WHERE batch_id='c4a9a83f-b71c-4536-9e18-93417abdc208'::uuid;
    UPDATE public.rivhit_one_off_20261210 SET state='expired',
      finished_at=pg_catalog.clock_timestamp(),
      result_detail='window_expired_without_verified_result'
      WHERE singleton AND state IN ('scheduled','dispatched','claimed');
    BEGIN
      PERFORM cron.unschedule('rivhit-one-off-20261210');
    EXCEPTION WHEN OTHERS THEN NULL; END;
    RETURN;
  END IF;
  IF v_local::date<>DATE '2026-12-10' OR v_local::time<TIME '23:00'
    OR v_local::time>=TIME '23:20' OR v_state<>'scheduled' THEN RETURN; END IF;
  SELECT decrypted_secret INTO v_secret FROM vault.decrypted_secrets
    WHERE name='rivhit_one_off_20261210_secret';
  IF v_secret IS NULL THEN
    UPDATE public.rivhit_one_off_20261210 SET state='failed',
      finished_at=pg_catalog.clock_timestamp(),result_detail='cron_secret_unavailable'
      WHERE singleton;
    RETURN;
  END IF;
  UPDATE public.rivhit_one_off_20261210 SET state='dispatched',
    dispatched_at=pg_catalog.clock_timestamp() WHERE singleton;
  BEGIN
    SELECT net.http_post(
      url:='https://divzxsynczeifkpnpupl.supabase.co/functions/v1/rivhit-one-off-20261210',
      headers:=pg_catalog.jsonb_build_object('Content-Type','application/json',
        'x-rivhit-one-off-secret',v_secret),
      body:='{"operation":"run"}'::jsonb,
      timeout_milliseconds:=45000) INTO v_request;
  EXCEPTION WHEN OTHERS THEN
    UPDATE public.rivhit_one_off_20261210 SET state='failed',
      finished_at=pg_catalog.clock_timestamp(),result_detail='cron_dispatch_failed'
      WHERE singleton;
    RETURN;
  END;
  IF v_request IS NULL THEN
    UPDATE public.rivhit_one_off_20261210 SET state='failed',
      finished_at=pg_catalog.clock_timestamp(),result_detail='cron_dispatch_unconfirmed'
      WHERE singleton;
    RETURN;
  END IF;
  UPDATE public.rivhit_one_off_20261210 SET net_request_id=v_request WHERE singleton;
END $$;
REVOKE ALL ON FUNCTION public.rivhit_one_off_20261210_cron_tick()
  FROM PUBLIC, anon, authenticated, service_role;

-- A separate expiry job survives dispatch-route errors. Even if pg_cron itself
-- is unavailable, the existing reservation guard and Edge time fence both
-- reject transmission outside the authorized window.
CREATE FUNCTION public.rivhit_one_off_20261210_expire() RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE v_local timestamp := pg_catalog.clock_timestamp() AT TIME ZONE 'Asia/Jerusalem';
  v_state text;
BEGIN
  IF v_local<TIMESTAMP '2026-12-10 23:30:00' THEN RETURN; END IF;
  SELECT state INTO v_state FROM public.rivhit_one_off_20261210
    WHERE singleton FOR UPDATE;
  IF FOUND THEN
    PERFORM 1 FROM public.rivhit_journal_control WHERE singleton FOR UPDATE;
    UPDATE public.rivhit_journal_control SET posting_enabled=false
      WHERE singleton AND posting_enabled=true AND v_state='claimed';
    DELETE FROM public.rivhit_late_single_batch_release
      WHERE batch_id='c4a9a83f-b71c-4536-9e18-93417abdc208'::uuid;
    UPDATE public.rivhit_one_off_20261210 SET state='expired',
      finished_at=pg_catalog.clock_timestamp(),
      result_detail='window_expired_without_verified_result'
      WHERE singleton AND state IN ('scheduled','dispatched','claimed');
  END IF;
  BEGIN
    PERFORM cron.unschedule('rivhit-one-off-20261210');
  EXCEPTION WHEN OTHERS THEN NULL; END;
  BEGIN
    PERFORM cron.unschedule('rivhit-one-off-expire-20261210');
  EXCEPTION WHEN OTHERS THEN NULL; END;
END $$;
REVOKE ALL ON FUNCTION public.rivhit_one_off_20261210_expire()
  FROM PUBLIC, anon, authenticated, service_role;

COMMIT;
