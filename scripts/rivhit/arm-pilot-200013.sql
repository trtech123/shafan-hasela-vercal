INSERT INTO public.rivhit_pilot_200013 (armed_at,expires_at)
SELECT t.at,t.at+interval '4 minutes'
FROM (SELECT clock_timestamp() AS at) t
WHERE (t.at AT TIME ZONE 'Asia/Jerusalem')::date=date '2026-12-10'
  AND EXISTS (SELECT 1 FROM public.rivhit_journal_control
    WHERE singleton AND capture_enabled AND NOT posting_enabled)
  AND NOT EXISTS (SELECT 1 FROM public.rivhit_late_single_batch_release)
  AND EXISTS (SELECT 1 FROM public.rivhit_journal_entries
    WHERE id='b1bb6f73-c063-4ba9-bba8-dad7a8cb1f7a'
      AND batch_id='4e1e5b33-46d3-4e62-8b0b-620bd3338d09'
      AND status='ready' AND dispatch_reserved_at IS NULL AND provider_line IS NULL
      AND payload_hash='80bed9bb1da903f458758be9c10c88d5886df14e230b2d50035f6ea8835ff20e')
RETURNING expires_at;
