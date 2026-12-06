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
  const migration = await readFile(new URL(
    '../../supabase/migrations/202612060001_rivhit_one_batch_late_release.sql',
    import.meta.url), 'utf8');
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
  const allowed = async (batch, entry, at) => (await db.query(
    'SELECT rivhit_late_single_batch_allowed($1,$2,$3) AS allowed',
    [batch, entry, at])).rows[0].allowed;
  const reserve = async entry => db.query(`UPDATE rivhit_journal_entries
    SET status='reserved' WHERE id=$1 AND status='ready' RETURNING id`, [entry]);
  const rejects = async (entry, reason) => {
    await assert.rejects(reserve(entry), error => error.message.includes(reason));
    assert.equal((await db.query('SELECT status FROM rivhit_journal_entries WHERE id=$1',
      [entry])).rows[0].status, 'ready');
  };

  for (const role of ['anon', 'authenticated', 'service_role']) {
    assert.equal((await db.query(`SELECT has_table_privilege($1,
      'public.rivhit_late_single_batch_release','INSERT') AS allowed`, [role]))
      .rows[0].allowed, false);
  }
  assert.equal(await allowed(oldBatch, oldEntry, testTime), false);
  await rejects(oldEntry, 'rivhit_daily_deadline_missed');
  await db.exec(`INSERT INTO rivhit_late_single_batch_release
    (batch_id,entry_id,release_day) VALUES ('${oldBatch}','${oldEntry}','2026-12-06')`);
  await assert.rejects(db.exec(`INSERT INTO rivhit_late_single_batch_release
    (batch_id,entry_id,release_day) VALUES ('${currentBatch}','${currentEntry}','2026-12-06')`));
  await db.exec('DELETE FROM rivhit_late_single_batch_release');
  await assert.rejects(db.exec(`INSERT INTO rivhit_late_single_batch_release
    (batch_id,entry_id,release_day) VALUES ('${currentBatch}','${currentEntry}','2026-12-06')`));
  await db.exec(`INSERT INTO rivhit_late_single_batch_release
    (batch_id,entry_id,release_day) VALUES ('${oldBatch}','${oldEntry}','2026-12-06')`);
  assert.equal(await allowed(oldBatch, oldEntry, testTime), true);
  assert.equal(await allowed(oldBatch, currentEntry, testTime), false);
  assert.equal(await allowed(oldBatch, oldEntry, '2026-12-06T20:59:59Z'), false);
  assert.equal(await allowed(oldBatch, oldEntry, '2026-12-06T21:30:00Z'), false);
  assert.equal(await allowed(oldBatch, oldEntry, '2026-12-07T21:15:00Z'), false);
  await rejects(currentEntry, 'rivhit_single_batch_release_restricted');
  await db.exec(`SELECT set_config('app.test_now','2026-12-06T21:30:00Z',false)`);
  await rejects(oldEntry, 'rivhit_single_batch_release_restricted');
  await db.exec(`SELECT set_config('app.test_now','${testTime}',false)`);
  await db.exec(`SELECT set_config('app.test_posting_open','false',false)`);
  await rejects(oldEntry, 'rivhit_journal_posting_schedule_closed');
  await db.exec(`SELECT set_config('app.test_posting_open','true',false)`);
  assert.equal((await reserve(oldEntry)).rows.length, 1);
  assert.equal((await reserve(oldEntry)).rows.length, 0); // durable claim prevents retry
  await db.exec(`SELECT set_config('app.test_now','2026-12-07T21:15:00Z',false)`);
  await rejects(currentEntry, 'rivhit_single_batch_release_restricted');
  await db.exec(`DELETE FROM rivhit_late_single_batch_release`);
  await db.exec(`SELECT set_config('app.test_now','${testTime}',false)`);
  assert.equal((await reserve(currentEntry)).rows.length, 1);
  console.log('PASS: one prior-day batch only, protected window, exclusive claim, no retry');
} finally {
  await db.close();
}
