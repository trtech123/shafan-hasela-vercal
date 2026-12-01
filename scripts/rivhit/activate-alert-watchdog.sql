-- Run only after 202612010001, rivhit-alert-watchdog deployment, and secure
-- installation of the same narrow random secret in Supabase Edge and Vault
-- under the name rivhit_alert_watchdog_secret. Never paste the secret here.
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
