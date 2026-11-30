import { readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';

const payments = fileURLToPath(new URL('.', import.meta.url));
const root = resolve(payments, '../..');
const read = async path => readFile(resolve(root, path), 'utf8');
const unwrap = (sql, name) => {
  if ((sql.match(/^BEGIN;\s*$/gm) ?? []).length !== 1 ||
      (sql.match(/^COMMIT;\s*$/gm) ?? []).length !== 1) {
    throw new Error(`${name}: expected exactly one BEGIN and one COMMIT`);
  }
  return sql.replace(/^BEGIN;\s*$/m, '').replace(/^COMMIT;\s*$/m, '');
};

const financialDigestSql = `
CREATE TEMP TABLE release_financial_baseline (
  relation_name text PRIMARY KEY, digest text NOT NULL
) ON COMMIT DROP;
DO $baseline$
DECLARE relation_name text; row_digest text;
BEGIN
  FOREACH relation_name IN ARRAY ARRAY[
    'public.orders','public.sales','public.payment_transactions',
    'public.payper_document_ledger','public.payper_noncard_payments',
    'public.pos_pelecard_intents','public.physical_payment_intents'] LOOP
    EXECUTE pg_catalog.format(
      'SELECT pg_catalog.md5(coalesce(pg_catalog.string_agg((to_jsonb(t)-%L)::text, %L ORDER BY (to_jsonb(t)-%L)::text), %L)) FROM %s t',
      'pos_site','|','pos_site','',relation_name) INTO row_digest;
    INSERT INTO pg_temp.release_financial_baseline VALUES (relation_name,row_digest);
  END LOOP;
END $baseline$;
`;
const verifyDigestSql = `
DO $verify$
DECLARE baseline record; current_digest text;
BEGIN
  FOR baseline IN SELECT * FROM pg_temp.release_financial_baseline LOOP
    EXECUTE pg_catalog.format(
      'SELECT pg_catalog.md5(coalesce(pg_catalog.string_agg((to_jsonb(t)-%L)::text, %L ORDER BY (to_jsonb(t)-%L)::text), %L)) FROM %s t',
      'pos_site','|','pos_site','',baseline.relation_name) INTO current_digest;
    IF current_digest IS DISTINCT FROM baseline.digest THEN
      RAISE EXCEPTION 'STOP: historical financial rows changed in %', baseline.relation_name;
    END IF;
  END LOOP;
  RAISE NOTICE 'PASS: seven historical financial tables unchanged';
END $verify$;
`;

export async function buildAtomicPosSql({ includeProductionGates = true } = {}) {
  const before = await read('scripts/payments/standalone-pos-release-preconditions.sql');
  const after007 = await read('scripts/payments/standalone-pos-release-after-007.sql');
  const after008 = await read('scripts/payments/standalone-pos-release-after-008.sql');
  const migration007 = unwrap(await read(
    'supabase/migrations/202611230007_standalone_noncard_uncertainty_guard.sql'), '007');
  const migration008 = unwrap(await read(
    'supabase/migrations/202611230008_standalone_pos_verified_site.sql'), '008');
  return [
    '-- Generated from the reviewed 007/008 sources. Do not edit this output.\n',
    'BEGIN;\nSET LOCAL lock_timeout = \'5s\';\nSET LOCAL statement_timeout = \'2min\';\n',
    `LOCK TABLE public.orders, public.sales, public.payment_transactions,
      public.payper_document_ledger, public.payper_noncard_payments,
      public.pos_pelecard_intents, public.physical_payment_intents,
      public.products IN SHARE ROW EXCLUSIVE MODE;\n`,
    financialDigestSql, includeProductionGates ? before : '', migration007,
    includeProductionGates ? after007 : '', migration008,
    includeProductionGates ? after008 : '', verifyDigestSql, 'COMMIT;\n',
  ].join('\n');
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.argv.length !== 3) throw new Error('Pass one output path outside Git');
  const output = resolve(process.argv[2]);
  await writeFile(output, await buildAtomicPosSql(), { flag: 'wx', mode: 0o600 });
  process.stdout.write(`Atomic SQL prepared: ${output}\n`);
}
