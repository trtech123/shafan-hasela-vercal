-- Run only after 202612010001 and 202612010002, watchdog deployment,
-- and secure installation of the narrow random secret in Vault under
-- rivhit_alert_watchdog_secret. The Edge function reads only its digest.
SELECT cron.schedule('rivhit-alert-watchdog', '*/5 * * * *', $job$
  SELECT net.http_post(
    url := 'https://divzxsynczeifkpnpupl.supabase.co/functions/v1/rivhit-alert-watchdog',
    headers := pg_catalog.jsonb_build_object(
      'Content-Type', 'application/json',
      'x-rivhit-watchdog-secret',
      (SELECT decrypted_secret FROM vault.decrypted_secrets
        WHERE name='rivhit_alert_watchdog_secret')),
    body := '{"operation":"scan"}'::jsonb,
    timeout_milliseconds := 15000);
$job$);
