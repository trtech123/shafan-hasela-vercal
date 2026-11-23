#!/bin/sh
# Runs only inside the pinned Supabase PostgreSQL container with --network none.
set -eu
export PGHOST=/work
export PGUSER=restore_admin

test "$(awk 'NR>1 && $2=="00000000" { n++ } END { print n+0 }' /proc/net/route)" = 0
test ! -e /mnt/c
echo 'PASS: no default network route or Windows mount'

echo 'Enter the archive passphrase at the hidden 7-Zip prompt. Do not paste it into chat.'
stty -echo
trap 'stty echo' EXIT
/ubuntu-ld --library-path /ubuntu-libs /sevenzip x -t7z -mmt=1 -o/work /inbox/backup.7z
stty echo
trap - EXIT
printf '%s\n' \
  '18484916FF2CB270787A05DBD3078EF0B20BF8E602D10BE3268F1F445B876C90  /work/roles.sql' \
  'E41AC374F1F608060F8124B9C6971BAE760DC63E8E7211171385F31DD16D1C07  /work/database.dump' \
  | sha256sum -c -
echo 'PASS: encrypted archive contents match the EFS staging SHA-256 values'

initdb -D /work/data --username=restore_admin --auth=trust --no-instructions >/work/initdb.log 2>&1
pg_ctl -D /work/data -l /work/server.log -o "-c listen_addresses='' -c unix_socket_directories=/work -c shared_preload_libraries=pg_cron,pg_net -c cron.launch_active_jobs=off -c cron.database_name=shafan_restore -c pg_net.database_name=shafan_restore" start >/work/start.log 2>&1

# The local bootstrap superuser cannot replay Supabase's original GRANTED BY
# attribution. Adapt grantor attribution only in tmpfs; keep memberships and
# role options intact. The original archive is never modified.
sed -E 's/ GRANTED BY (supabase_admin|postgres);/;/' /work/roles.sql > /work/roles-local.sql
if ! psql -d postgres -v ON_ERROR_STOP=1 -f /work/roles-local.sql >/work/roles.log 2>&1; then
  echo 'FAIL: global roles restore'
  grep -m 2 -E '^psql:.*ERROR:|^ERROR:' /work/roles.log || true
  exit 1
fi
echo 'PASS: roles, memberships and role settings restored; grantor attribution adapted locally'

createdb -O postgres shafan_restore
if ! pg_restore -d shafan_restore --exit-on-error /work/database.dump >/work/restore.log 2>&1; then
  echo 'FAIL: full database restore'
  grep -m 2 -A 4 -E '^pg_restore: error:' /work/restore.log || true
  exit 1
fi
echo 'PASS: full database restore with zero ignored errors'

summary=$(psql -d shafan_restore -At -v ON_ERROR_STOP=1 -c "SELECT (SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND c.relkind='r'), (SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND c.relkind='r' AND c.relrowsecurity), (SELECT count(*) FROM pg_policies WHERE schemaname='public'), (SELECT count(*) FROM pg_trigger t JOIN pg_class c ON c.oid=t.tgrelid JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND NOT t.tgisinternal), (SELECT count(*) FROM public.orders), (SELECT count(*) FROM public.sales), (SELECT count(*) FROM public.payment_transactions), (SELECT count(*) FROM public.payper_document_ledger), (SELECT count(*) FROM public.physical_payment_intents), (SELECT count(*) FROM public.physical_terminal_devices);")
echo "public tables|RLS tables|policies|triggers|orders|sales|payments|Payper ledger|intents|devices: $summary"
test "$summary" = '89|89|145|132|32|43|30|11|3|4'

checks=$(psql -d shafan_restore -At -v ON_ERROR_STOP=1 -c "WITH o AS (SELECT id,total_price FROM public.orders WHERE order_number='ORD-1062'), p AS (SELECT * FROM public.payment_transactions WHERE id='833db2d6-18b1-4d66-bbcd-4360b95a315c'), net AS (SELECT coalesce(sum(CASE WHEN operation='payment' AND status='succeeded' THEN amount WHEN operation='refund' AND status='refunded' THEN -amount WHEN operation='void' AND status='voided' THEN -amount ELSE 0 END),0) AS paid FROM public.payment_transactions WHERE order_id=(SELECT id FROM o)) SELECT (SELECT total_price FROM o)=(SELECT paid FROM net), (SELECT count(*)=1 FROM p JOIN o ON p.order_id=o.id WHERE p.status='succeeded' AND p.amount=1), (SELECT count(*)=1 FROM p JOIN public.sales s ON s.id=p.sale_id WHERE s.receipt_number='RCP-1048'), (SELECT count(*)=1 FROM p JOIN public.payper_document_ledger l ON l.payment_id=p.id AND l.sale_id=p.sale_id JOIN o ON o.id=l.order_id WHERE l.state='succeeded' AND l.document_number='200006'), NOT has_table_privilege('anon','public.payment_transactions','SELECT'), NOT EXISTS(SELECT 1 FROM pg_constraint c JOIN pg_namespace n ON n.oid=c.connamespace WHERE n.nspname='public' AND c.contype='f' AND NOT c.convalidated);")
echo "balance|payment|sale|invoice|anon denial|valid foreign keys: $checks"
test "$checks" = 't|t|t|t|t|t'
echo 'PASS: financial links, balance, table permissions, RLS and triggers match the expected backup'

# Replay the post-backup sale-source security patch and current Production
# source's customer classification, then rehearse the two proposed POS migrations.
for migration in /security.sql /customer.sql /uncertainty.sql /site.sql; do
  if ! psql -d shafan_restore -v ON_ERROR_STOP=1 -f "$migration" >>/work/migrations.log 2>&1; then
    echo "FAIL: offline migration rehearsal at $migration"
    grep -m 2 -E '^psql:.*ERROR:|^ERROR:' /work/migrations.log || true
    exit 1
  fi
done

post=$(psql -d shafan_restore -At -v ON_ERROR_STOP=1 -c "SELECT
  (SELECT count(*) FROM public.orders),
  (SELECT count(*) FROM public.sales),
  (SELECT count(*) FROM public.payment_transactions),
  (SELECT count(*) FROM public.payper_document_ledger),
  (SELECT count(*) FROM public.sales WHERE pos_site IS NOT NULL),
  (SELECT count(*) FROM public.payment_transactions WHERE pos_site IS NOT NULL),
  NOT has_table_privilege('authenticated','public.sales','INSERT'),
  NOT has_function_privilege('authenticated',
    'public.complete_manual_order_payment(uuid,text,uuid,jsonb)','EXECUTE'),
  (SELECT count(*) FROM information_schema.columns WHERE table_schema='public'
    AND ((table_name='customers' AND column_name='customer_type')
      OR (table_name='customer_snapshots' AND column_name='customer_type'))),
  (SELECT count(*) FROM pg_trigger WHERE tgname IN
    ('guard_standalone_noncard_uncertainty','freeze_standalone_payment_site',
     'copy_standalone_sale_site','copy_standalone_payper_site',
     'zz_protect_standalone_payment_site','zz_protect_standalone_sale_site')
     AND tgenabled='O');")
echo "orders|sales|payments|Payper|old sale sites|old payment sites|sale grant closed|RPC closed|customer columns|new triggers: $post"
test "$post" = '32|43|30|11|0|0|t|t|2|6'
echo 'PASS: real-backup migrations applied offline; historical financial rows unchanged'
pg_ctl -D /work/data stop -m immediate >/dev/null 2>&1
