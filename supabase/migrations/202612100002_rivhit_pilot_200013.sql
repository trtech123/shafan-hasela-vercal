BEGIN;

CREATE TABLE public.rivhit_pilot_200013 (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  armed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  expires_at timestamptz NOT NULL,
  claimed_at timestamptz,
  claim_xid bigint,
  CHECK (expires_at > armed_at AND expires_at <= armed_at + interval '5 minutes')
);
ALTER TABLE public.rivhit_pilot_200013 ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.rivhit_pilot_200013 FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION public.reserve_rivhit_pilot_200013() RETURNS timestamptz
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE
  deadline timestamptz;
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION 'service_role_required' USING ERRCODE='42501';
  END IF;
  PERFORM 1 FROM public.rivhit_journal_control WHERE singleton
    AND capture_enabled AND NOT posting_enabled
    AND cutover_at='2026-12-01 01:00:00+00'::timestamptz FOR UPDATE;
  IF NOT FOUND OR EXISTS (SELECT 1 FROM public.rivhit_late_single_batch_release) THEN
    RETURN NULL;
  END IF;
  UPDATE public.rivhit_pilot_200013 SET claimed_at=clock_timestamp(),claim_xid=txid_current()
    WHERE singleton AND claimed_at IS NULL AND clock_timestamp() < expires_at
    RETURNING expires_at INTO deadline;
  IF deadline IS NULL THEN RETURN NULL; END IF;
  UPDATE public.rivhit_journal_entries e SET status='reserved',
    dispatch_reserved_at=clock_timestamp(),
    next_reconciliation_check_at=clock_timestamp()+interval '2 minutes'
  FROM public.rivhit_daily_journal_batches b, public.rivhit_daily_journal_members m,
    public.rivhit_journal_sources s, public.payper_document_ledger l,
    public.payment_transactions p
  WHERE e.id='b1bb6f73-c063-4ba9-bba8-dad7a8cb1f7a' AND e.status='ready'
    AND e.dispatch_reserved_at IS NULL AND e.provider_year IS NULL
    AND e.provider_month IS NULL AND e.provider_line IS NULL AND e.report_journal_id IS NULL
    AND e.response_saved_at IS NULL
    AND e.payload_hash='80bed9bb1da903f458758be9c10c88d5886df14e230b2d50035f6ea8835ff20e'
    AND e.expected_vat=0.15 AND e.batch_id=b.id
    AND b.id='4e1e5b33-46d3-4e62-8b0b-620bd3338d09' AND b.posting_day=date '2026-12-09'
    AND b.site='פודטראק' AND b.provider='pelecard'
    AND b.source_count=1 AND b.gross_amount=1 AND b.vat_amount=0.15
    AND m.batch_id=b.id AND s.id=m.source_id AND s.id=e.source_id
    AND s.payper_document_number='200013'
    AND s.source_facts->>'receiptNumber'='RCP-1055'
    AND l.id=s.payper_ledger_id AND l.state='succeeded' AND l.document_origin='automatic'
    AND p.id=s.payment_id AND p.status='succeeded' AND p.operation='payment';
  IF NOT FOUND THEN RAISE EXCEPTION 'pilot_source_mismatch' USING ERRCODE='42501'; END IF;
  RETURN deadline;
END $$;
REVOKE ALL ON FUNCTION public.reserve_rivhit_pilot_200013() FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.reserve_rivhit_pilot_200013() TO service_role;

CREATE OR REPLACE FUNCTION public.enforce_rivhit_approved_mapping()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE b public.rivhit_daily_journal_batches%ROWTYPE;
  m public.rivhit_journal_approved_mappings%ROWTYPE;
  v_pilot boolean := false;
BEGIN
  IF TG_OP='UPDATE' THEN
    v_pilot := NEW.id='b1bb6f73-c063-4ba9-bba8-dad7a8cb1f7a'::uuid
      AND NEW.batch_id='4e1e5b33-46d3-4e62-8b0b-620bd3338d09'::uuid
      AND EXISTS (SELECT 1 FROM public.rivhit_pilot_200013 x
        WHERE x.singleton AND x.claim_xid=txid_current()
          AND x.claimed_at IS NOT NULL AND clock_timestamp()<x.expires_at);
    IF NEW.status='reserved' AND OLD.status='ready'
      AND NOT v_pilot AND NOT public.rivhit_journal_posting_window_open() THEN
      RAISE EXCEPTION 'rivhit_journal_posting_schedule_closed' USING ERRCODE='42501'; END IF;
    IF NEW.status<>'reserved' OR OLD.status<>'ready' THEN RETURN NEW; END IF;
  END IF;
  IF NEW.batch_id IS NULL OR NEW.entry_key<>'daily' THEN
    RAISE EXCEPTION 'rivhit_daily_batch_required' USING ERRCODE='42501'; END IF;
  SELECT * INTO b FROM public.rivhit_daily_journal_batches WHERE id=NEW.batch_id;
  IF TG_OP='UPDATE' THEN
    IF EXISTS (SELECT 1 FROM public.rivhit_late_single_batch_release) THEN
      IF NOT public.rivhit_late_single_batch_allowed(
        b.id,NEW.id,pg_catalog.clock_timestamp()) THEN
        RAISE EXCEPTION 'rivhit_single_batch_release_restricted' USING ERRCODE='42501'; END IF;
    ELSIF NOT v_pilot AND b.posting_day IS DISTINCT FROM
      (pg_catalog.clock_timestamp() AT TIME ZONE 'Asia/Jerusalem')::date THEN
      RAISE EXCEPTION 'rivhit_daily_deadline_missed' USING ERRCODE='42501'; END IF;
  END IF;
  SELECT * INTO m FROM public.rivhit_journal_approved_mappings a
    WHERE a.provider=b.provider AND a.site=b.site
      AND a.mapping_version=b.mapping_version AND a.enabled;
  IF NOT FOUND OR NEW.mapping_version IS DISTINCT FROM b.mapping_version
    OR NEW.request_payload->>'sort_code' IS DISTINCT FROM m.sort_code::text
    OR NEW.request_payload->>'customer_id_debit' IS DISTINCT FROM m.debit_account::text
    OR NEW.request_payload->>'customer_id_credit' IS DISTINCT FROM m.credit_account::text
    OR NEW.request_payload->>'project_id' IS DISTINCT FROM m.project_id::text
    OR (NEW.request_payload->>'amount')::numeric IS DISTINCT FROM b.gross_amount
    OR NEW.expected_vat IS DISTINCT FROM b.vat_amount
    OR b.source_count IS DISTINCT FROM (SELECT count(*)::integer
      FROM public.rivhit_daily_journal_members x WHERE x.batch_id=b.id)
  THEN RAISE EXCEPTION 'rivhit_daily_mapping_not_approved' USING ERRCODE='42501'; END IF;
  RETURN NEW;
END $$;

COMMIT;
