-- Disable only the alert watchdog; leave Rivhit capture and batching intact.
SELECT cron.unschedule('rivhit-alert-watchdog');
