-- Execute only after the dedicated Edge function has been deployed and
-- the exact Production journal, mapping and current Rivhit report rechecked.
-- Generates the dedicated secret inside Vault; never displays its value.
BEGIN;
DO $$
DECLARE
  local_now timestamp := pg_catalog.clock_timestamp() AT TIME ZONE 'Asia/Jerusalem';
  v_secret_id uuid;
  v_job_id bigint;
  v_expiry_job_id bigint;
  v_probe_id bigint;
BEGIN
  IF local_now::date <> DATE '2026-12-10' OR local_now::time >= TIME '23:00'
    THEN RAISE EXCEPTION 'one_off_schedule_too_late' USING ERRCODE='42501'; END IF;
  IF EXISTS (SELECT 1 FROM public.rivhit_one_off_20261210)
    OR EXISTS (SELECT 1 FROM public.rivhit_late_single_batch_release)
    OR EXISTS (SELECT 1 FROM cron.job WHERE jobname IN
      ('rivhit-one-off-20261210','rivhit-one-off-expire-20261210'))
    OR EXISTS (SELECT 1 FROM vault.decrypted_secrets
      WHERE name='rivhit_one_off_20261210_secret')
    THEN RAISE EXCEPTION 'one_off_schedule_already_exists' USING ERRCODE='23505'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.rivhit_journal_control
      WHERE singleton AND capture_enabled AND NOT posting_enabled
        AND cutover_at='2026-12-01 01:00:00+00'::timestamptz)
    OR NOT EXISTS (SELECT 1 FROM public.rivhit_journal_entries e
      JOIN public.rivhit_daily_journal_batches b ON b.id=e.batch_id
      WHERE e.id='2ffe6e64-c46e-4393-b4ef-931a2c6d9dd6'::uuid
        AND e.status='ready' AND e.dispatch_reserved_at IS NULL
        AND e.batch_id='c4a9a83f-b71c-4536-9e18-93417abdc208'::uuid
        AND e.payload_hash='5037c397568ce37830133eb8a0cc70c1eb1f33176b2d7c97e006a3982ba60857'
        AND e.expected_vat=0.15 AND b.source_count=1 AND b.gross_amount=1
        AND b.vat_amount=0.15 AND b.site='פודטראק' AND b.provider='manual_cash')
    THEN RAISE EXCEPTION 'one_off_source_changed' USING ERRCODE='42501'; END IF;

  SELECT vault.create_secret(pg_catalog.encode(extensions.gen_random_bytes(32),'hex'),
    'rivhit_one_off_20261210_secret', 'One-off Rivhit journal 2026-12-10') INTO v_secret_id;
  IF v_secret_id IS NULL THEN RAISE EXCEPTION 'one_off_secret_creation_failed'; END IF;

  INSERT INTO public.rivhit_one_off_20261210
    (singleton,batch_id,entry_id,scheduled_day,state)
    VALUES (true,'c4a9a83f-b71c-4536-9e18-93417abdc208',
      '2ffe6e64-c46e-4393-b4ef-931a2c6d9dd6',DATE '2026-12-10','scheduled');
  SELECT cron.schedule('rivhit-one-off-20261210','* * * * *',
    'SELECT public.rivhit_one_off_20261210_cron_tick()') INTO v_job_id;
  IF v_job_id IS NULL THEN RAISE EXCEPTION 'one_off_cron_creation_failed'; END IF;
  SELECT cron.schedule('rivhit-one-off-expire-20261210','* * * * *',
    'SELECT public.rivhit_one_off_20261210_expire()') INTO v_expiry_job_id;
  IF v_expiry_job_id IS NULL THEN RAISE EXCEPTION 'one_off_expiry_creation_failed'; END IF;

  -- A non-sending connectivity probe through the same Vault secret and Edge
  -- route. This request never calls Rivhit AddJournal or opens financial gates.
  SELECT net.http_post(
    url:='https://divzxsynczeifkpnpupl.supabase.co/functions/v1/rivhit-one-off-20261210',
    headers:=pg_catalog.jsonb_build_object('Content-Type','application/json',
      'x-rivhit-one-off-secret',(SELECT decrypted_secret
        FROM vault.decrypted_secrets WHERE name='rivhit_one_off_20261210_secret')),
    body:='{"operation":"probe"}'::jsonb,
    timeout_milliseconds:=10000) INTO v_probe_id;
  UPDATE public.rivhit_one_off_20261210 SET probe_request_id=v_probe_id WHERE singleton;
END $$;
COMMIT;
