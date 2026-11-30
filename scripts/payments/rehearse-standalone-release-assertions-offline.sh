#!/bin/sh
# Run only inside a no-network, read-only container with tmpfs /work.
set -eu
export PGHOST=/work PGUSER=restore_admin

test "$(awk 'NR>1 && $2=="00000000" { n++ } END { print n+0 }' /proc/net/route)" = 0
test ! -e /mnt/c
initdb -D /work/data --username=restore_admin --auth=trust --no-instructions >/work/initdb.log 2>&1
pg_ctl -D /work/data -l /work/server.log -o "-c listen_addresses='' -c unix_socket_directories=/work -c shared_preload_libraries=pg_cron,pg_net -c cron.launch_active_jobs=off -c cron.database_name=postgres -c pg_net.database_name=postgres" start >/work/start.log 2>&1
sed -E 's/ GRANTED BY (supabase_admin|postgres);/;/' /inbox/roles.sql > /work/roles-local.sql
psql -d postgres -v ON_ERROR_STOP=1 -f /work/roles-local.sql >/work/roles.log 2>&1
pg_restore -d postgres --exit-on-error /inbox/database.dump >/work/restore.log 2>&1
echo 'PASS: current EFS-staged Production dump restored without network'

for gate in /before.sql /migration007.sql /after007.sql /migration008.sql /after008.sql; do
  if ! psql -d postgres -v ON_ERROR_STOP=1 -f "$gate" >/work/gate.log 2>&1; then
    echo "FAIL: $gate"
    tail -n 12 /work/gate.log
    exit 1
  fi
  echo "PASS: $gate"
done
pg_ctl -D /work/data stop -m immediate >/dev/null 2>&1
echo 'PASS: current-backup release preconditions, migrations and postconditions rehearsed offline'
