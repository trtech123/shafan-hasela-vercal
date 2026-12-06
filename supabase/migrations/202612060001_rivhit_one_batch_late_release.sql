-- Preparation only. No release row is created and posting stays disabled.
-- An explicit DBA release may authorize one older-day batch for one Israel
-- 23:00-23:30 window. Without that row, the original date guard is unchanged.
BEGIN;

CREATE TABLE public.rivhit_late_single_batch_release (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  batch_id uuid NOT NULL UNIQUE REFERENCES public.rivhit_daily_journal_batches(id) ON DELETE RESTRICT
    CHECK (batch_id = 'c4a9a83f-b71c-4536-9e18-93417abdc208'::uuid),
  entry_id uuid NOT NULL UNIQUE REFERENCES public.rivhit_journal_entries(id) ON DELETE RESTRICT
    CHECK (entry_id = '2ffe6e64-c46e-4393-b4ef-931a2c6d9dd6'::uuid),
  release_day date NOT NULL,
  created_at timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp()
);
ALTER TABLE public.rivhit_late_single_batch_release ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.rivhit_late_single_batch_release
  FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION public.rivhit_late_single_batch_allowed(
  p_batch_id uuid, p_entry_id uuid, p_at timestamptz
) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.rivhit_late_single_batch_release r
    JOIN public.rivhit_daily_journal_batches b ON b.id=r.batch_id
    JOIN public.rivhit_journal_entries e ON e.id=r.entry_id
    WHERE r.singleton AND r.batch_id=p_batch_id
      AND r.entry_id=p_entry_id AND e.batch_id=b.id AND e.status='ready'
      AND r.release_day=(p_at AT TIME ZONE 'Asia/Jerusalem')::date
      AND b.posting_day<r.release_day
      AND (p_at AT TIME ZONE 'Asia/Jerusalem')::time>=TIME '23:00'
      AND (p_at AT TIME ZONE 'Asia/Jerusalem')::time<TIME '23:30'
  )
$$;
REVOKE ALL ON FUNCTION public.rivhit_late_single_batch_allowed(uuid,uuid,timestamptz)
  FROM PUBLIC, anon, authenticated, service_role;

-- Keep every existing schedule, mapping and membership check. The single
-- release row is exclusive: while present it blocks reservation of all other
-- entries, including same-day entries, until posting is disabled and the row
-- is deliberately removed. A reserved/uncertain result cannot be resent.
CREATE OR REPLACE FUNCTION public.enforce_rivhit_approved_mapping()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE b public.rivhit_daily_journal_batches%ROWTYPE;
  m public.rivhit_journal_approved_mappings%ROWTYPE;
BEGIN
  IF TG_OP='UPDATE' THEN
    IF NEW.status='reserved' AND OLD.status='ready'
      AND NOT public.rivhit_journal_posting_window_open() THEN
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
    ELSIF b.posting_day IS DISTINCT FROM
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
