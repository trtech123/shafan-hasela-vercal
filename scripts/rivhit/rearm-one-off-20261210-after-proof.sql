-- NOT APPROVED FOR EXECUTION. Use only after written Rivhit confirmation that
-- the 2026-12-08 AddJournal request created no journal, a fresh report check,
-- and separate authorization for this exact rearm and 2026-12-10 attempt.
-- Replace the case marker with the supplier's real support case reference.
BEGIN;
DO $$
DECLARE
  v_support_case text := 'RIVHIT_SUPPORT_CASE_REQUIRED';
  v_changed integer;
BEGIN
  IF v_support_case = 'RIVHIT_SUPPORT_CASE_REQUIRED'
    OR v_support_case !~ '^[A-Za-z0-9_-]{4,80}$' THEN
    RAISE EXCEPTION 'provider_absence_evidence_required' USING ERRCODE='42501';
  END IF;
  PERFORM 1 FROM public.rivhit_journal_control WHERE singleton
    AND capture_enabled AND NOT posting_enabled
    AND cutover_at='2026-12-01 01:00:00+00'::timestamptz FOR UPDATE;
  IF NOT FOUND
    OR NOT EXISTS (SELECT 1 FROM public.rivhit_one_off_20261208
      WHERE singleton AND state='uncertain' AND net_request_id=91156)
    OR EXISTS (SELECT 1 FROM public.rivhit_late_single_batch_release)
    OR EXISTS (SELECT 1 FROM public.rivhit_one_off_20261210) THEN
    RAISE EXCEPTION 'one_off_rearm_precondition_failed' USING ERRCODE='42501';
  END IF;
  UPDATE public.rivhit_journal_entries e SET status='ready',
    dispatch_reserved_at=NULL, hold_reason=NULL,
    next_reconciliation_check_at=NULL,
    reconciliation_evidence=coalesce(e.reconciliation_evidence,'{}'::jsonb)
      || pg_catalog.jsonb_build_object(
        'prior_uncertain_attempt','2026-12-08T21:00:09Z',
        'provider_absence_case',v_support_case,
        'one_off_provider_references',pg_catalog.jsonb_build_object(
          'reference1','200010','reference2','RCP-1052','request_reference','SF200010'),
        'rearm_day','2026-12-10')
  WHERE e.id='2ffe6e64-c46e-4393-b4ef-931a2c6d9dd6'::uuid
    AND e.batch_id='c4a9a83f-b71c-4536-9e18-93417abdc208'::uuid
    AND e.status='reconciliation_required'
    AND e.hold_reason='provider_outcome_uncertain'
    AND e.dispatch_reserved_at='2026-12-08 21:00:09.92422+00'::timestamptz
    AND e.provider_year IS NULL AND e.provider_month IS NULL
    AND e.provider_line IS NULL AND e.report_journal_id IS NULL
    AND e.response_saved_at IS NULL
    AND e.request_reference='shafan:daily:c4a9a83f-b71c-4536-9e18-93417abdc208'
    AND e.payload_hash='5037c397568ce37830133eb8a0cc70c1eb1f33176b2d7c97e006a3982ba60857';
  GET DIAGNOSTICS v_changed=ROW_COUNT;
  IF v_changed<>1 THEN
    RAISE EXCEPTION 'one_off_rearm_changed_source' USING ERRCODE='42501';
  END IF;
END $$;
COMMIT;
