BEGIN;

-- Separate provider identifiers preserve the immutable source and original draft.
CREATE TABLE public.rivhit_daily_provider_references (
  entry_id uuid PRIMARY KEY REFERENCES public.rivhit_journal_entries(id) ON DELETE RESTRICT,
  number integer GENERATED ALWAYS AS IDENTITY (START WITH 800000 MAXVALUE 999999 NO CYCLE) UNIQUE,
  CHECK (number BETWEEN 800000 AND 999999)
);
ALTER TABLE public.rivhit_daily_provider_references ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.rivhit_daily_provider_references FROM PUBLIC, anon, authenticated, service_role;
CREATE POLICY rivhit_provider_ref_server_read ON public.rivhit_daily_provider_references
  FOR SELECT TO service_role USING (true);
GRANT SELECT ON public.rivhit_daily_provider_references TO service_role;

CREATE FUNCTION public.allocate_rivhit_daily_provider_reference(p_entry_id uuid)
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE result integer;
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION 'service_role_required' USING ERRCODE='42501';
  END IF;
  IF NOT public.rivhit_journal_posting_window_open()
    OR EXISTS (SELECT 1 FROM public.rivhit_late_single_batch_release)
  THEN RETURN NULL; END IF;
  PERFORM 1 FROM public.rivhit_journal_entries e
    JOIN public.rivhit_daily_journal_batches b ON b.id=e.batch_id
    WHERE e.id=p_entry_id AND e.entry_key='daily' AND e.status='ready'
      AND e.dispatch_reserved_at IS NULL
      AND b.posting_day=(clock_timestamp() AT TIME ZONE 'Asia/Jerusalem')::date
    FOR UPDATE OF e;
  IF NOT FOUND THEN RETURN NULL; END IF;
  SELECT number INTO result FROM public.rivhit_daily_provider_references WHERE entry_id=p_entry_id;
  IF FOUND THEN RETURN result; END IF;
  INSERT INTO public.rivhit_daily_provider_references (entry_id) VALUES (p_entry_id)
    RETURNING number INTO result;
  RETURN result;
END $$;
REVOKE ALL ON FUNCTION public.allocate_rivhit_daily_provider_reference(uuid)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.allocate_rivhit_daily_provider_reference(uuid) TO service_role;

COMMIT;
