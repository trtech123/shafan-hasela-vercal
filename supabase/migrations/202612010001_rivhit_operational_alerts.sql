-- Independent Rivhit watchdog state. No payment, invoice or journal writes.
BEGIN;

CREATE TABLE public.rivhit_worker_heartbeat (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  last_success_at timestamptz NOT NULL,
  last_result jsonb NOT NULL CHECK (jsonb_typeof(last_result) = 'object')
);
ALTER TABLE public.rivhit_worker_heartbeat ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.rivhit_worker_heartbeat FROM PUBLIC, anon, authenticated, service_role;
CREATE POLICY rivhit_worker_heartbeat_admin_read ON public.rivhit_worker_heartbeat
  FOR SELECT TO authenticated USING (EXISTS (
    SELECT 1 FROM public.profiles p WHERE p.id=auth.uid() AND p.role::text='admin'));
GRANT SELECT ON public.rivhit_worker_heartbeat TO authenticated, service_role;
GRANT INSERT, UPDATE ON public.rivhit_worker_heartbeat TO service_role;

CREATE TABLE public.rivhit_operational_alerts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  kind text NOT NULL CHECK (kind IN
    ('cron_stopped','unclassified_source','batch_delayed','posting_uncertain',
     'reconciliation_failed','capture_missing','watchdog_incomplete','delivery_test')),
  incident_key text NOT NULL CHECK (length(incident_key) BETWEEN 1 AND 160),
  detail jsonb NOT NULL CHECK (jsonb_typeof(detail) = 'object'),
  delivery_state text NOT NULL DEFAULT 'reserved'
    CHECK (delivery_state IN ('reserved','sent','uncertain')),
  reserved_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  sent_at timestamptz,
  provider_message_id text,
  UNIQUE (kind, incident_key)
);
ALTER TABLE public.rivhit_operational_alerts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.rivhit_operational_alerts FROM PUBLIC, anon, authenticated, service_role;
CREATE POLICY rivhit_operational_alerts_admin_read ON public.rivhit_operational_alerts
  FOR SELECT TO authenticated USING (EXISTS (
    SELECT 1 FROM public.profiles p WHERE p.id=auth.uid() AND p.role::text='admin'));
GRANT SELECT ON public.rivhit_operational_alerts TO authenticated, service_role;
GRANT INSERT, UPDATE ON public.rivhit_operational_alerts TO service_role;

-- A bounded, read-only snapshot for the independent watchdog. Every list is
-- capped; its total count is also returned so truncation becomes an alert.
CREATE FUNCTION public.rivhit_monitor_snapshot() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE c public.rivhit_journal_control%ROWTYPE;
  local_now timestamp := pg_catalog.clock_timestamp() AT TIME ZONE 'Asia/Jerusalem';
BEGIN
  IF auth.role() <> 'service_role' THEN
    RAISE EXCEPTION 'service_role_required' USING ERRCODE='42501'; END IF;
  SELECT * INTO c FROM public.rivhit_journal_control WHERE singleton;
  IF NOT FOUND OR c.cutover_at IS NULL THEN
    RAISE EXCEPTION 'journal_control_unavailable' USING ERRCODE='22023'; END IF;
  RETURN pg_catalog.jsonb_build_object(
    'captureEnabled', c.capture_enabled,
    'postingEnabled', c.posting_enabled,
    'cutoverAt', c.cutover_at,
    'localDay', local_now::date,
    'localTime', local_now::time,
    'lastHeartbeatAt', (SELECT h.last_success_at FROM public.rivhit_worker_heartbeat h WHERE h.singleton),
    'unclassified', (
      SELECT pg_catalog.jsonb_build_object('count', count(*),
        'ids', coalesce(pg_catalog.jsonb_agg(id ORDER BY id) FILTER (WHERE ordinal <= 20), '[]'::jsonb))
      FROM (SELECT s.id, row_number() OVER (ORDER BY s.id) ordinal
        FROM public.rivhit_journal_sources s
        LEFT JOIN public.rivhit_journal_approved_mappings m
          ON m.site=s.source_facts->>'site' AND m.provider=s.source_facts->>'provider'
        WHERE s.captured_at>=c.cutover_at AND (
          s.defer_reason IS NOT NULL OR m.site IS NULL OR NOT m.enabled
          OR s.source_facts->>'activitySiteResolved'='false')) q),
    'missingCapture', (
      SELECT pg_catalog.jsonb_build_object('count', count(*),
        'ids', coalesce(pg_catalog.jsonb_agg(id ORDER BY id) FILTER (WHERE ordinal <= 20), '[]'::jsonb))
      FROM (SELECT l.id, row_number() OVER (ORDER BY l.id) ordinal
        FROM public.payper_document_ledger l
        JOIN public.payment_transactions p ON p.id=l.payment_id
        WHERE p.created_at>=c.cutover_at AND l.updated_at>=c.cutover_at
          AND l.state='succeeded' AND l.document_origin='automatic'
          AND l.document_number IS NOT NULL AND l.document_url IS NOT NULL
          AND p.operation='payment' AND p.status='succeeded'
          AND p.sale_id IS NOT NULL AND p.provider IN ('pelecard','manual_cash','manual_check')
          AND NOT EXISTS (SELECT 1 FROM public.rivhit_journal_sources s
            WHERE s.payper_ledger_id=l.id)) q),
    'batchDelayed', (
      SELECT pg_catalog.jsonb_build_object('count', count(*),
        'ids', coalesce(pg_catalog.jsonb_agg(id ORDER BY id) FILTER (WHERE ordinal <= 20), '[]'::jsonb))
      FROM (SELECT s.id, row_number() OVER (ORDER BY s.id) ordinal
        FROM public.rivhit_journal_sources s
        WHERE s.captured_at>=c.cutover_at
          AND ((s.captured_at AT TIME ZONE 'Asia/Jerusalem')::date < local_now::date
            OR (local_now::time >= TIME '23:30:00' AND
              (s.captured_at AT TIME ZONE 'Asia/Jerusalem')::date=local_now::date))
          AND NOT EXISTS (SELECT 1 FROM public.rivhit_daily_journal_members mem
            WHERE mem.source_id=s.id)) q),
    'postingUncertain', (
      SELECT pg_catalog.jsonb_build_object('count', count(*),
        'ids', coalesce(pg_catalog.jsonb_agg(id ORDER BY id) FILTER (WHERE ordinal <= 20), '[]'::jsonb))
      FROM (SELECT e.id, row_number() OVER (ORDER BY e.id) ordinal
        FROM public.rivhit_journal_entries e
        WHERE e.status IN ('reserved','response_saved','reconciliation_required')
          AND e.created_at < pg_catalog.clock_timestamp()-INTERVAL '5 minutes') q),
    'reconciliationFailed', (
      SELECT pg_catalog.jsonb_build_object('count', count(*),
        'ids', coalesce(pg_catalog.jsonb_agg(id ORDER BY id) FILTER (WHERE ordinal <= 20), '[]'::jsonb))
      FROM (SELECT b.id, row_number() OVER (ORDER BY b.id) ordinal
        FROM public.rivhit_daily_journal_batches b
        JOIN public.rivhit_journal_entries e ON e.batch_id=b.id
        WHERE e.status='verified' AND (
          b.gross_amount IS DISTINCT FROM CASE
            WHEN e.request_payload->>'amount' ~ '^[0-9]+(\.[0-9]{1,2})?$'
              THEN (e.request_payload->>'amount')::numeric ELSE NULL END
          OR b.vat_amount IS DISTINCT FROM e.expected_vat
          OR b.source_count IS DISTINCT FROM
            (SELECT count(*) FROM public.rivhit_daily_journal_members mem WHERE mem.batch_id=b.id))) q)
  );
END $$;
REVOKE ALL ON FUNCTION public.rivhit_monitor_snapshot() FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.rivhit_monitor_snapshot() TO service_role;

COMMIT;
