-- The watchdog secret stays in Vault. Only the service-role Edge function may
-- retrieve its SHA-256 digest for constant-time comparison with the request.
BEGIN;

CREATE FUNCTION public.rivhit_watchdog_secret_hash() RETURNS text
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE result text;
BEGIN
  IF auth.role() <> 'service_role' THEN
    RAISE EXCEPTION 'service_role_required' USING ERRCODE='42501';
  END IF;
  SELECT pg_catalog.encode(extensions.digest(v.decrypted_secret, 'sha256'), 'hex')
    INTO result
    FROM vault.decrypted_secrets v
    WHERE v.name='rivhit_alert_watchdog_secret';
  IF result IS NULL OR result !~ '^[0-9a-f]{64}$' THEN
    RAISE EXCEPTION 'watchdog_secret_unavailable' USING ERRCODE='22023';
  END IF;
  RETURN result;
END $$;

REVOKE ALL ON FUNCTION public.rivhit_watchdog_secret_hash()
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.rivhit_watchdog_secret_hash() TO service_role;

COMMIT;
