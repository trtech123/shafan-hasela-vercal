BEGIN;

DO $$
BEGIN
  IF (clock_timestamp() AT TIME ZONE 'Asia/Jerusalem')::time >= time '23:00'
    OR NOT EXISTS (SELECT 1 FROM public.rivhit_journal_entries
      WHERE id='b1bb6f73-c063-4ba9-bba8-dad7a8cb1f7a'
        AND status='verified' AND provider_year=2026 AND provider_month=12
        AND provider_line=38 AND report_journal_id=38)
    OR NOT EXISTS (SELECT 1 FROM public.rivhit_pilot_200013 WHERE singleton AND claimed_at IS NOT NULL)
    OR EXISTS (SELECT 1 FROM public.rivhit_late_single_batch_release)
    OR (SELECT count(*) FROM public.rivhit_journal_approved_mappings WHERE enabled)<>18
    OR NOT EXISTS (SELECT 1 FROM public.rivhit_worker_heartbeat
      WHERE singleton AND last_success_at>clock_timestamp()-interval '3 minutes')
    OR NOT EXISTS (SELECT 1 FROM cron.job j JOIN cron.job_run_details d ON d.jobid=j.jobid
      WHERE j.jobname='rivhit-alert-watchdog' AND j.active AND d.status='succeeded'
        AND d.end_time>clock_timestamp()-interval '10 minutes')
    OR NOT EXISTS (SELECT 1 FROM public.rivhit_operational_alerts
      WHERE kind='posting_uncertain' AND delivery_state='sent')
  THEN RAISE EXCEPTION 'daily_activation_preflight_failed' USING ERRCODE='42501'; END IF;
  UPDATE public.rivhit_journal_control SET posting_enabled=true
    WHERE singleton AND capture_enabled AND NOT posting_enabled
      AND cutover_at=timestamptz '2026-12-01 01:00:00+00'
      AND posting_cadence='daily' AND posting_time_israel=time '23:00';
  IF NOT FOUND THEN RAISE EXCEPTION 'daily_control_changed' USING ERRCODE='42501'; END IF;
END $$;

SELECT capture_enabled,posting_enabled,posting_time_israel FROM public.rivhit_journal_control WHERE singleton;
COMMIT;
