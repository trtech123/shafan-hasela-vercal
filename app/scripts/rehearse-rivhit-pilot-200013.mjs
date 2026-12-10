import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';

const db = new PGlite();
const oldBatch = 'c4a9a83f-b71c-4536-9e18-93417abdc208';
const currentBatch = '00000000-0000-4000-8000-000000000002';
const oldEntry = '2ffe6e64-c46e-4393-b4ef-931a2c6d9dd6';
const currentEntry = '00000000-0000-4000-8000-000000000012';
const payload = JSON.stringify({ sort_code: 107, customer_id_debit: 51929,
  customer_id_credit: 51932, amount: 1 });
const testTime = '2026-12-06T21:15:00Z'; // 23:15 in Israel

try {
  await db.exec(`
    CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
    CREATE TABLE rivhit_daily_journal_batches (
      id uuid PRIMARY KEY, posting_day date NOT NULL, provider text NOT NULL,
      site text NOT NULL, mapping_version text NOT NULL,
      source_count integer NOT NULL, gross_amount numeric NOT NULL, vat_amount numeric NOT NULL);
    CREATE TABLE rivhit_journal_entries (
      id uuid PRIMARY KEY, batch_id uuid REFERENCES rivhit_daily_journal_batches(id),
      status text NOT NULL, entry_key text NOT NULL, mapping_version text NOT NULL,
      request_payload jsonb NOT NULL, expected_vat numeric NOT NULL);
    CREATE TABLE rivhit_journal_approved_mappings (
      provider text, site text, mapping_version text, enabled boolean,
      sort_code integer, debit_account integer, credit_account integer, project_id integer);
    CREATE TABLE rivhit_daily_journal_members (batch_id uuid, source_id uuid);
    CREATE FUNCTION rivhit_journal_posting_window_open() RETURNS boolean
      LANGUAGE sql AS $$ SELECT current_setting('app.test_posting_open',true)::boolean $$;
    SELECT set_config('app.test_now','${testTime}',false);
    SELECT set_config('app.test_posting_open','true',false);
  `);
  const migration = await readFile(new URL('../../supabase/migrations/202612060001_rivhit_one_batch_late_release.sql',import.meta.url), 'utf8');
  // The only test substitution is the clock. Production uses clock_timestamp().
  await db.exec(migration.replaceAll('pg_catalog.clock_timestamp()',
    "current_setting('app.test_now')::timestamptz"));
  await db.exec(`
    CREATE TRIGGER enforce_mapping BEFORE INSERT OR UPDATE ON rivhit_journal_entries
      FOR EACH ROW EXECUTE FUNCTION enforce_rivhit_approved_mapping();
    INSERT INTO rivhit_journal_approved_mappings VALUES
      ('manual_cash','פודטראק','approved',true,107,51929,51932,NULL);
    INSERT INTO rivhit_daily_journal_batches VALUES
      ('${oldBatch}','2026-12-03','manual_cash','פודטראק','approved',1,1,0.15),
      ('${currentBatch}','2026-12-06','manual_cash','פודטראק','approved',1,1,0.15);
    INSERT INTO rivhit_daily_journal_members VALUES
      ('${oldBatch}','00000000-0000-4000-8000-000000000101'),
      ('${currentBatch}','00000000-0000-4000-8000-000000000102');
    INSERT INTO rivhit_journal_entries VALUES
      ('${oldEntry}','${oldBatch}','ready','daily','approved','${payload}',0.15),
      ('${currentEntry}','${currentBatch}','ready','daily','approved','${payload}',0.15);
  `);

  await db.exec(`
    CREATE SCHEMA auth;
    CREATE FUNCTION auth.role() RETURNS text LANGUAGE sql AS $$ SELECT current_setting('app.role',true) $$;
    SELECT set_config('app.role','service_role',false);
    CREATE TABLE rivhit_journal_control(singleton boolean,capture_enabled boolean,posting_enabled boolean,cutover_at timestamptz);
    INSERT INTO rivhit_journal_control VALUES (true,true,false,'2026-12-01 01:00+00');
    CREATE TABLE rivhit_journal_sources(id uuid,payper_ledger_id uuid,payment_id uuid,payper_document_number text,source_facts jsonb);
    CREATE TABLE payper_document_ledger(id uuid,state text,document_origin text);
    CREATE TABLE payment_transactions(id uuid,status text,operation text);
    ALTER TABLE rivhit_journal_entries ADD COLUMN source_id uuid, ADD COLUMN dispatch_reserved_at timestamptz,
      ADD COLUMN next_reconciliation_check_at timestamptz, ADD COLUMN provider_year int, ADD COLUMN provider_month int,
      ADD COLUMN provider_line int, ADD COLUMN report_journal_id int, ADD COLUMN response_saved_at timestamptz,
      ADD COLUMN payload_hash text;
    SELECT set_config('app.test_posting_open','false',false);
    INSERT INTO rivhit_journal_approved_mappings VALUES ('pelecard','פודטראק','approved',true,107,51928,51932,NULL);
    INSERT INTO rivhit_daily_journal_batches VALUES ('4e1e5b33-46d3-4e62-8b0b-620bd3338d09','2026-12-09','pelecard','פודטראק','approved',1,1,0.15);
    INSERT INTO rivhit_daily_journal_members VALUES ('4e1e5b33-46d3-4e62-8b0b-620bd3338d09','00000000-0000-4000-8000-000000000101');
    INSERT INTO rivhit_journal_sources VALUES ('00000000-0000-4000-8000-000000000101','00000000-0000-4000-8000-000000000102','00000000-0000-4000-8000-000000000103','200013','{"receiptNumber":"RCP-1055"}');
    INSERT INTO payper_document_ledger VALUES ('00000000-0000-4000-8000-000000000102','succeeded','automatic');
    INSERT INTO payment_transactions VALUES ('00000000-0000-4000-8000-000000000103','succeeded','payment');
    INSERT INTO rivhit_journal_entries (id,batch_id,status,entry_key,mapping_version,request_payload,expected_vat,source_id,payload_hash) VALUES
      ('b1bb6f73-c063-4ba9-bba8-dad7a8cb1f7a','4e1e5b33-46d3-4e62-8b0b-620bd3338d09','ready','daily','approved',
        '{"sort_code":107,"customer_id_debit":51928,"customer_id_credit":51932,"amount":1}',0.15,
        '00000000-0000-4000-8000-000000000101','80bed9bb1da903f458758be9c10c88d5886df14e230b2d50035f6ea8835ff20e');
  `);
  await db.exec(await readFile(new URL('../../supabase/migrations/202612100002_rivhit_pilot_200013.sql',import.meta.url),'utf8'));
  const reservePilot = async () => (await db.query('select reserve_rivhit_pilot_200013() as deadline')).rows[0].deadline;
  assert.equal(await reservePilot(), null);
  await db.exec("insert into rivhit_pilot_200013 (armed_at,expires_at) values (clock_timestamp()-interval '5 minutes',clock_timestamp()-interval '1 second')");
  assert.equal(await reservePilot(), null);
  await db.exec("delete from rivhit_pilot_200013; insert into rivhit_pilot_200013 (expires_at) values (clock_timestamp()+interval '4 minutes')");
  await db.exec("select set_config('app.role','authenticated',false)");
  await assert.rejects(reservePilot,/service_role_required/);
  await db.exec("select set_config('app.role','service_role',false)");
  await assert.rejects(db.query("update rivhit_journal_entries set status='reserved' where id=$1",[oldEntry]),/schedule_closed/);
  await assert.rejects(db.query("update rivhit_journal_entries set status='reserved' where id=$1",['b1bb6f73-c063-4ba9-bba8-dad7a8cb1f7a']),/schedule_closed/);
  assert.ok(await reservePilot());
  assert.equal(await reservePilot(), null);
  assert.equal((await db.query("select posting_enabled from rivhit_journal_control")).rows[0].posting_enabled,false);
  assert.equal((await db.query("select count(*)::int as n from rivhit_journal_entries where status='reserved'")).rows[0].n,1);
  console.log('PASS: unarmed and expired blocked, role enforced, direct reservation blocked, exactly one scoped claim, global flag off');
  await db.exec(await readFile(new URL('../../supabase/migrations/202612100003_rivhit_daily_provider_references.sql',import.meta.url),'utf8'));
  const allocate = async entry => (await db.query(
    'select allocate_rivhit_daily_provider_reference($1) as ref',[entry])).rows[0].ref;
  assert.equal(await allocate(currentEntry), null);
  await db.exec("SELECT set_config('app.test_posting_open','true',false)");
  assert.equal(await allocate(oldEntry), null);
  await db.exec("UPDATE rivhit_daily_journal_batches SET posting_day=(clock_timestamp() AT TIME ZONE 'Asia/Jerusalem')::date");
  assert.equal(await allocate(currentEntry),800000);
  assert.equal(await allocate(currentEntry),800000);
  assert.equal(await allocate(oldEntry),800001);
  await db.exec("SELECT set_config('app.role','authenticated',false)");
  await assert.rejects(allocate(currentEntry),/service_role_required/);
  console.log('PASS: daily references are unique, idempotent, current-day only and allocated only by the worker');
} finally { await db.close(); }
