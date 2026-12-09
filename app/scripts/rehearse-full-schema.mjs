import { readdir, readFile } from 'node:fs/promises';
import { basename, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
const pgliteBase = process.env.PGLITE_MODULE_BASE;
const { PGlite } = await import(pgliteBase ? new URL('dist/index.js', pgliteBase).href
  : '@electric-sql/pglite');
import assert from 'node:assert/strict';
const { uuid_ossp } = await import(pgliteBase ? new URL('dist/contrib/uuid_ossp.js', pgliteBase).href
  : '@electric-sql/pglite/contrib/uuid_ossp');
const { pg_trgm } = await import(pgliteBase ? new URL('dist/contrib/pg_trgm.js', pgliteBase).href
  : '@electric-sql/pglite/contrib/pg_trgm');
import { buildNoncardPayperRequest, dispatchNoncardPayper } from
  '../../supabase/functions/_shared/payper/noncard.ts';
import { buildCreatePayperInvoice } from '../../supabase/functions/_shared/payper/provider.ts';
import { mapDailyJournalBatch } from '../../supabase/functions/_shared/rivhit-journal/daily.ts';
import { buildAtomicPosSql } from '../../scripts/payments/build-standalone-pos-atomic.mjs';

const directory = fileURLToPath(new URL('../../supabase/migrations/', import.meta.url));
const optional = process.argv.slice(2).filter(arg => arg.endsWith('.sql')).map(arg => resolve(arg));
const db = new PGlite({ extensions: { 'uuid-ossp': uuid_ossp, pg_trgm } });
let current = 'Supabase bootstrap';
try {
  await db.exec(`
    CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
    CREATE SCHEMA extensions;
    CREATE FUNCTION extensions.uuid_generate_v4() RETURNS uuid LANGUAGE sql VOLATILE AS
      'SELECT pg_catalog.gen_random_uuid()';
    CREATE SCHEMA auth;
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS
      'SELECT nullif(current_setting(''app.test_uid'',true),'''')::uuid';
    CREATE FUNCTION auth.role() RETURNS text LANGUAGE sql STABLE AS
      'SELECT current_setting(''app.test_role'',true)';
    CREATE TABLE auth.users(id uuid PRIMARY KEY, email text, raw_user_meta_data jsonb DEFAULT '{}'::jsonb);
    CREATE SCHEMA storage;
    CREATE TABLE storage.buckets(id text PRIMARY KEY, name text, public boolean,
      file_size_limit bigint, allowed_mime_types text[]);
    CREATE TABLE storage.objects(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),bucket_id text);
    ALTER TABLE storage.objects ENABLE ROW LEVEL SECURITY;
    SELECT set_config('app.test_role','service_role',false);
  `);
  const files = (await readdir(directory)).filter(name => name.endsWith('.sql'));
  const migrations = [...files.map(name => resolve(directory, name)), ...optional]
    .sort((left, right) => basename(left).localeCompare(basename(right), 'en'));
  const physicalIncluded = migrations.some(filename =>
    basename(filename) === '202611150002_physical_order_collection.sql');
  const hostedIncluded = migrations.some(filename =>
    basename(filename) === '202611150004_physical_hosted_emv.sql');
  const directIncluded = migrations.some(filename =>
    basename(filename) === '202611160006_direct_j4_first_response.sql');
  const atomicPos = process.env.REHEARSE_ATOMIC_POS === '1';
  const posNames = ['202611230007_standalone_noncard_uncertainty_guard.sql',
    '202611230008_standalone_pos_verified_site.sql'];
  for (const filename of migrations) {
    current = basename(filename);
    if (atomicPos && posNames.includes(current)) continue;
    if (current === '202611230001_verified_sale_source_only.sql') {
      // Mirror the browser/server grants observed in Production before the patch.
      await db.exec('GRANT INSERT ON public.sales TO authenticated, service_role');
    }
    await db.exec((await readFile(filename, 'utf8')).replace(/^\uFEFF/, ''));
  }
  if (atomicPos) {
    current = 'atomic POS 007/008 rollback rehearsal on current full schema';
    const interruptedSql = await readFile(new URL(
      '../../scripts/payments/standalone-pos-interrupted-poststate.sql', import.meta.url), 'utf8');
    const interruptedRow = (await db.query(interruptedSql)).rows[0];
    assert.equal(interruptedRow.migration_007_function_absent, true);
    assert.equal(interruptedRow.migration_008_function_absent, true);
    assert.equal(interruptedRow.pos_site_columns_absent, true);
    assert.equal(interruptedRow.migration_triggers_absent, true);
    const atomicBundle = await buildAtomicPosSql({ includeProductionGates:false });
    assert.equal((atomicBundle.match(/^BEGIN;\s*$/gm) ?? []).length,1);
    assert.equal((atomicBundle.match(/^COMMIT;\s*$/gm) ?? []).length,1);
    const failingBundle = atomicBundle.replace(/\nCOMMIT;\s*$/,
      () => "\nDO $$ BEGIN RAISE EXCEPTION 'forced_atomic_rollback'; END $$;\nCOMMIT;");
    let forcedRollback = false;
    try {
      await db.exec(failingBundle);
    } catch (error) {
      forcedRollback = /forced_atomic_rollback/.test(error.message);
      await db.exec('ROLLBACK');
      if (!forcedRollback) {
        console.error('Atomic SQL around error:',failingBundle.slice(
          Number(error.position || 0)-180,Number(error.position || 0)+120));
        throw error;
      }
    }
    assert.equal(forcedRollback, true, 'the injected failure must abort before commit');
    const absent = (await db.query(`SELECT
      to_regprocedure('public.guard_standalone_checkout_request()') IS NULL AS guard_absent,
      to_regprocedure('public.verified_standalone_product_site(jsonb)') IS NULL AS site_absent,
      NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public'
        AND table_name='payment_transactions' AND column_name='pos_site') AS column_absent,
      to_regprocedure('public.guard_physical_collection_role()') IS NOT NULL AS instructor_preserved,
      to_regprocedure('public.freeze_pos_catalog_site_resolution()') IS NOT NULL AS rivhit_preserved`)).rows[0];
    assert.deepEqual(absent, {guard_absent:true,site_absent:true,column_absent:true,
      instructor_preserved:true,rivhit_preserved:true});
    await db.exec(atomicBundle);
    await db.exec(await readFile(new URL('../../scripts/payments/standalone-pos-postcheck.sql',
      import.meta.url), 'utf8'));
    const rollbackFile = new URL('../../supabase/rollbacks/202611230007_008_standalone_pos_before_first_sale.sql',
      import.meta.url);
    const rollbackSql = await readFile(rollbackFile, 'utf8');
    const rollbackProduct = '00000000-0000-4000-8000-000000000281';
    const rollbackPayment = '00000000-0000-4000-8000-000000000282';
    await db.exec('BEGIN');
    await db.query(`INSERT INTO public.products(id,name,price,site,status)
      VALUES ($1,'Synthetic rollback product',10,'עכו','פעיל')`,[rollbackProduct]);
    await db.query(`INSERT INTO public.payment_transactions
      (id,provider,operation,amount,currency,status,idempotency_key,checkout_snapshot)
      VALUES ($1,'manual_cash','payment',10,'ILS','initiated',$2,$3::jsonb)`,
    [rollbackPayment,'noncard-00000000-0000-4000-8000-000000000283',
      JSON.stringify({schema_version:1,items:[{id:rollbackProduct,name:'Synthetic rollback product',
        qty:1,customPrice:10}],site:'עכו'})]);
    assert.equal((await db.query('SELECT pos_site FROM public.payment_transactions WHERE id=$1',
      [rollbackPayment])).rows[0].pos_site,'עכו');
    let refusedDataLoss = false;
    const guardBlock = rollbackSql.slice(rollbackSql.indexOf('DO $rollback$'),
      rollbackSql.indexOf('DROP TRIGGER'));
    try { await db.exec(guardBlock); }
    catch (error) {
      refusedDataLoss = /site-frozen payment or sale exists/.test(error.message);
      await db.exec('ROLLBACK');
    }
    assert.equal(refusedDataLoss,true,'schema inverse must preserve post-release payment data');
    await db.exec(rollbackSql);
    assert.equal((await db.query(`SELECT to_regprocedure(
      'public.guard_standalone_checkout_request()') IS NULL AS absent`)).rows[0].absent,true);
    await db.exec(atomicBundle);
  }
  current = 'Anat reference and disabled daily journal gates';
  assert.equal((await db.query(`SELECT count(*)::int AS groups
    FROM public.rivhit_accountant_account_groups`)).rows[0].groups, 0,
  'real chart-of-accounts values must never be published in the public repository');
  const siteGroups = (await db.query(`SELECT count(*)::int AS total,
    count(*) FILTER (WHERE approved)::int AS verified,
    count(*) FILTER (WHERE NOT approved)::int AS awaiting_management
    FROM public.rivhit_accounting_site_groups`)).rows[0];
  assert.deepEqual(siteGroups,{ total:7,verified:6,awaiting_management:1 });
  assert.deepEqual((await db.query(`SELECT site,accountant_sort_code,approved
    FROM public.rivhit_accounting_site_groups
    WHERE site IN ('פודטראק','שטח','ויה פרטה') ORDER BY site`)).rows,
  [{ site:'ויה פרטה',accountant_sort_code:116,approved:true },
    { site:'פודטראק',accountant_sort_code:107,approved:true },
    { site:'שטח',accountant_sort_code:116,approved:false }]);
  current = 'Via Ferrata POS-only product classification';
  await db.exec('BEGIN');
  try {
    const viaProduct='00000000-0000-4000-8000-000000000201';
    const fieldProduct='00000000-0000-4000-8000-000000000202';
    const foodtruckProduct='00000000-0000-4000-8000-000000000204';
    const unknownProduct='00000000-0000-4000-8000-000000000205';
    await db.query(`INSERT INTO public.products(id,name,price,site)
      VALUES ($1,'Synthetic Via Ferrata',10,'ויה פרטה'),
        ($2,'Synthetic other Field',10,'שטח'),
        ($3,'Synthetic Foodtruck',10,'פודטראק'),
        ($4,'Synthetic unclassified',10,NULL)`,
    [viaProduct,fieldProduct,foodtruckProduct,unknownProduct]);
    const snapshot = id => JSON.stringify({ schema_version:1,
      items:[{ id,name:'Synthetic POS line',qty:1,customPrice:10 }],site:'ויה פרטה' });
    const viaPayment='00000000-0000-4000-8000-000000000203';
    await db.query(`INSERT INTO public.payment_transactions
      (id,provider,operation,amount,currency,status,idempotency_key,checkout_snapshot)
      VALUES ($1,'manual_cash','payment',10,'ILS','initiated','via-pos-synthetic', $2::jsonb)`,
    [viaPayment,snapshot(viaProduct)]);
    assert.deepEqual((await db.query(`SELECT checkout_snapshot->>'site' AS site,
      pos_catalog_site_resolved AS resolved
      FROM public.payment_transactions WHERE id=$1`,[viaPayment])).rows[0],
    {site:'ויה פרטה',resolved:true});
    assert.equal((await db.query(`SELECT public.rivhit_source_activity_site_resolved(
      $1::uuid,'ויה פרטה') AS resolved`,[viaPayment])).rows[0].resolved,true);
    await db.query(`UPDATE public.products SET site='שטח' WHERE id=$1`,[viaProduct]);
    assert.equal((await db.query(`SELECT public.rivhit_source_activity_site_resolved(
      $1::uuid,'ויה פרטה') AS resolved`,[viaPayment])).rows[0].resolved,true,
    'later catalog edits must not reclassify the saved POS payment');
    await db.query(`UPDATE public.products SET site='ויה פרטה' WHERE id=$1`,[viaProduct]);
    const unknownPayment='00000000-0000-4000-8000-000000000206';
    await db.query(`INSERT INTO public.payment_transactions
      (id,provider,operation,amount,currency,status,idempotency_key,checkout_snapshot)
      VALUES ($1,'manual_cash','payment',10,'ILS','initiated','unclassified-pos-synthetic',$2::jsonb)`,
    [unknownPayment,JSON.stringify({schema_version:1,site:'פודטראק',items:[
      {id:unknownProduct,name:'Unclassified',qty:1,customPrice:10},
    ]})]);
    assert.equal((await db.query(`SELECT public.rivhit_source_activity_site_resolved(
      $1::uuid,'פודטראק') AS resolved`,[unknownPayment])).rows[0].resolved,false,
    'unclassified products remain payable but never auto-post');
    const foodtruckPayment='00000000-0000-4000-8000-000000000207';
    await db.query(`INSERT INTO public.payment_transactions
      (id,provider,operation,amount,currency,status,idempotency_key,checkout_snapshot)
      VALUES ($1,'manual_cash','payment',10,'ILS','initiated','foodtruck-pos-synthetic',$2::jsonb)`,
    [foodtruckPayment,JSON.stringify({schema_version:1,site:'פודטראק',items:[
      {id:foodtruckProduct,name:'Foodtruck',qty:1,customPrice:10},
    ]})]);
    assert.equal((await db.query(`SELECT public.rivhit_source_activity_site_resolved(
      $1::uuid,'פודטראק') AS resolved`,[foodtruckPayment])).rows[0].resolved,true,
    'Foodtruck evidence remains separate from Barko');
    for (const [id,key] of [[fieldProduct,'via-other-field'],
      ['00000000-0000-4000-8000-000000000299','via-unknown-item']]) {
      await db.exec('SAVEPOINT invalid_via');
      let rejected=false;
      try { await db.query(`INSERT INTO public.payment_transactions
        (provider,operation,amount,currency,status,idempotency_key,checkout_snapshot)
        VALUES ('manual_cash','payment',10,'ILS','initiated',$1,$2::jsonb)`,
      [key,snapshot(id)]); }
      catch (error) { rejected=/accounting_site_mismatch/.test(error.message); }
      assert.equal(rejected,true,'only catalog-verified Via Ferrata POS lines may use this site');
      await db.exec('ROLLBACK TO SAVEPOINT invalid_via');
    }
    await db.exec('SAVEPOINT mixed_via');
    let mixedRejected=false;
    try { await db.query(`INSERT INTO public.payment_transactions
      (provider,operation,amount,currency,status,idempotency_key,checkout_snapshot)
      VALUES ('manual_cash','payment',20,'ILS','initiated','via-mixed-field',$1::jsonb)`,
    [JSON.stringify({ schema_version:1,site:'ויה פרטה',items:[
      {id:viaProduct,name:'Via',qty:1,customPrice:10},
      {id:fieldProduct,name:'Other Field',qty:1,customPrice:10},
    ]})]); }
    catch (error) { mixedRejected=/accounting_site_mismatch/.test(error.message); }
    assert.equal(mixedRejected,true,'mixed Field carts must not post as Via Ferrata');
    await db.exec('ROLLBACK TO SAVEPOINT mixed_via');
    await db.exec('SAVEPOINT foodtruck_as_park');
    let foodtruckAsParkRejected=false;
    try { await db.query(`INSERT INTO public.payment_transactions
      (provider,operation,amount,currency,status,idempotency_key,checkout_snapshot)
      VALUES ('manual_cash','payment',10,'ILS','initiated','foodtruck-as-park',$1::jsonb)`,
    [JSON.stringify({ schema_version:1,site:'טבריה',items:[
      {id:foodtruckProduct,name:'Foodtruck',qty:1,customPrice:10},
    ]})]); }
    catch (error) { foodtruckAsParkRejected=/accounting_site_mismatch/.test(error.message); }
    assert.equal(foodtruckAsParkRejected,true,'Foodtruck cannot use Barko accounting');
    await db.exec('ROLLBACK TO SAVEPOINT foodtruck_as_park');
  } finally { await db.exec('ROLLBACK'); }
  if (process.env.ANAT_PRIVATE_SEED) {
    await db.exec(await readFile(resolve(process.env.ANAT_PRIVATE_SEED), 'utf8'));
    const accountant = (await db.query(`SELECT count(*)::int AS groups,
      count(*) FILTER (WHERE sort_code=118)::int AS nof_code
      FROM public.rivhit_accountant_account_groups`)).rows[0];
    assert.deepEqual(accountant, { groups: 6, nof_code: 1 });
  }
  const journalControl = (await db.query(`SELECT capture_enabled,posting_enabled,
    posting_cadence FROM public.rivhit_journal_control WHERE singleton`)).rows[0];
  assert.deepEqual(journalControl, { capture_enabled: false,
    posting_enabled: false, posting_cadence: 'manual' });
  assert.equal((await db.query(`SELECT count(*)::int AS count
    FROM public.rivhit_daily_journal_batches`)).rows[0].count, 0);
  let disabledDailyStage = false;
  try {
    await db.query(`SELECT public.stage_rivhit_daily_batch(
      '00000000-0000-4000-8000-000000009999'::uuid,DATE '2026-11-24',
      ARRAY['00000000-0000-4000-8000-000000000001'::uuid],
      'v1-${'a'.repeat(64)}','{}'::jsonb,'${'b'.repeat(64)}',0)`);
  } catch (error) { disabledDailyStage = /rivhit_daily_batch_invalid/.test(error.message); }
  assert.equal(disabledDailyStage, true, 'daily staging must remain disabled');
  current = 'verified sale source grants';
  const saleGrants = (await db.query(`SELECT
    has_table_privilege('authenticated','public.sales','INSERT') AS browser_insert,
    has_table_privilege('service_role','public.sales','INSERT') AS server_insert,
    has_function_privilege('authenticated',
      'public.complete_manual_order_payment(uuid,text,uuid,jsonb)','EXECUTE') AS legacy_rpc`)).rows[0];
  assert.deepEqual(saleGrants, { browser_insert: false, server_insert: true, legacy_rpc: false },
    'direct browser sale and legacy paid-order RPC must be closed; verified server finalizers stay available');
  const salesBeforeBypass = (await db.query('SELECT count(*)::int AS count FROM public.sales')).rows[0].count;
  let directCreditDenied = false;
  try {
    await db.exec('SET ROLE authenticated');
    await db.query(`INSERT INTO public.sales(items,total,method)
      VALUES ('[]'::jsonb,1,'אשראי')`);
  } catch (error) {
    directCreditDenied = /permission denied/.test(error.message);
  } finally {
    await db.exec('RESET ROLE');
  }
  assert.equal(directCreditDenied, true,
    'a direct authenticated SQL/PostgREST sale insert must be denied before any receipt is written');
  assert.equal((await db.query('SELECT count(*)::int AS count FROM public.sales')).rows[0].count,
    salesBeforeBypass, 'the denied request must not create a sale');
  let directLegacyDenied = false;
  try {
    await db.exec('SET ROLE authenticated');
    await db.query(`SELECT public.complete_manual_order_payment(
      '00000000-0000-4000-8000-000000000001'::uuid,'מזומן',
      '00000000-0000-4000-8000-000000000002'::uuid,'{}'::jsonb)`);
  } catch (error) {
    directLegacyDenied = /permission denied/.test(error.message);
  } finally {
    await db.exec('RESET ROLE');
  }
  assert.equal(directLegacyDenied, true,
    'a direct authenticated legacy paid-order RPC call must be denied');
  current = 'landing lead ingestion with customer classification';
  const leadKey = 'a'.repeat(64);
  const leadResult = (await db.query(`SELECT public.ingest_landing_lead($1,$2,$3,$4::jsonb) AS result`,
    ['customer-type-rehearsal', leadKey, 'b'.repeat(64), JSON.stringify({
      source: 'landing_page', fullName: 'Synthetic Lead', phone: '0501234567',
      attribution: { pagePath: '/', pageUrl: 'https://example.invalid/' },
    })])).rows[0].result;
  assert.equal(leadResult.created, true, 'the landing lead RPC must still insert a lead');
  const leadType = (await db.query('SELECT customer_type FROM public.leads WHERE id=$1',
    [leadResult.leadId])).rows[0].customer_type;
  assert.equal(leadType, null, 'landing leads must remain unclassified unless explicitly classified');
  current = 'read-only optional-customer production preflight';
  await db.exec(await readFile(new URL('../../scripts/orders/optional-customer-production-preflight.sql',
    import.meta.url), 'utf8'));
  current = 'order collection on full schema';
  const cashier = '00000000-0000-4000-8000-000000000001';
  const activity = '00000000-0000-4000-8000-000000000002';
  const order = '00000000-0000-4000-8000-000000000003';
  const requestKey = '00000000-0000-4000-8000-000000000004';
  const customer = '00000000-0000-4000-8000-000000000006';
  await db.query('INSERT INTO auth.users(id,email) VALUES($1,$2)', [cashier, 'cashier@example.invalid']);
  await db.query("UPDATE public.profiles SET role='cashier' WHERE id=$1", [cashier]);
  await db.query("INSERT INTO public.activities(id,name,price_per_person,site) VALUES($1,'Group activity',1000,'עכו')", [activity]);
  let activitySiteRejected = false;
  try { await db.query("INSERT INTO public.activities(name,price_per_person) VALUES('Unclassified test',10)"); }
  catch (error) { activitySiteRejected = /activity_site_required/.test(error.message); }
  assert.equal(activitySiteRejected, true, 'new activities require an authoritative site');
  let mismatchedOrderRejected = false;
  try { await db.query(`INSERT INTO public.orders(activity_id,activity_date,site,num_participants,
    price_per_person) VALUES($1,current_date,'טבריה',1,1000)`, [activity]); }
  catch (error) { mismatchedOrderRejected = /order_activity_site_mismatch/.test(error.message); }
  assert.equal(mismatchedOrderRejected, true, 'new orders cannot change activity revenue site');
  current = 'optional order customer details';
  const customerColumns = (await db.query(`SELECT attname,attnotnull FROM pg_attribute
    WHERE attrelid='public.orders'::regclass AND attname IN ('client_name','client_phone')
    AND NOT attisdropped ORDER BY attname`)).rows;
  assert.deepEqual(customerColumns, [
    { attname: 'client_name', attnotnull: false },
    { attname: 'client_phone', attnotnull: false },
  ]);
  const guestOrder = '00000000-0000-4000-8000-000000000100';
  await db.query(`INSERT INTO public.orders(id,activity_id,activity_date,num_participants,
    price_per_person,total_price,site) VALUES($1,$2,current_date,1,1000,1000,'עכו')`, [guestOrder, activity]);
  assert.deepEqual((await db.query(`SELECT client_name,client_phone,client_email,customer_id
    FROM public.orders WHERE id=$1`, [guestOrder])).rows[0],
    { client_name: null, client_phone: null, client_email: null, customer_id: null });
  await db.query(`UPDATE public.orders SET client_name='Guest Name',client_phone='0500000000'
    WHERE id=$1`, [guestOrder]);
  assert.deepEqual((await db.query(`SELECT client_name,client_phone,client_email,customer_id
    FROM public.orders WHERE id=$1`, [guestOrder])).rows[0],
    { client_name: 'Guest Name', client_phone: '0500000000', client_email: null, customer_id: null });
  current = 'order collection on full schema';
  await db.query(`INSERT INTO public.orders(id,client_name,client_phone,client_email,organization,
    activity_id,activity_date,num_participants,price_per_person,payment_status,site)
    VALUES($1,'Test Group','0500000000','billing@example.invalid','Test Group',
      $2,current_date,1,1000,'לא שולם','עכו')`, [order, activity]);
  await db.query("SELECT set_config('app.test_uid',$1,false)", [cashier]);
  await db.query(`INSERT INTO public.customers(id,customer_kind,customer_type,display_name,contact_name,phone,email,
    organization_name,vat_applicable,billing_name,billing_company_id,billing_accounting_email)
    VALUES($1,'organization','גפ״ן','Test Group','Group Contact','0500000000',
    'billing@example.invalid','Test Group',true,'Test Group','123456789','')`, [customer]);
  await db.query('SELECT public.link_order_customer($1,$2,0)', [order, customer]);
  const originalType = (await db.query(`SELECT c.customer_kind,c.customer_type,
    s.customer_type AS order_type FROM public.customers c JOIN public.orders o ON o.customer_id=c.id
    JOIN public.customer_snapshots s ON s.id=o.customer_snapshot_id WHERE o.id=$1`, [order])).rows[0];
  assert.deepEqual(originalType, { customer_kind: 'organization', customer_type: 'גפ״ן', order_type: 'גפ״ן' });
  await db.query(`UPDATE public.customers SET customer_type='חברה' WHERE id=$1`, [customer]);
  const frozenType = (await db.query(`SELECT c.customer_type,s.customer_type AS order_type
    FROM public.customers c JOIN public.orders o ON o.customer_id=c.id
    JOIN public.customer_snapshots s ON s.id=o.customer_snapshot_id WHERE o.id=$1`, [order])).rows[0];
  assert.deepEqual(frozenType, { customer_type: 'חברה', order_type: 'גפ״ן' },
    'changing the card must not reclassify an existing order');
  const version = (await db.query('SELECT version FROM public.customers WHERE id=$1', [customer])).rows[0].version;
  const savedCustomer = (await db.query(`SELECT (public.save_customer(
    jsonb_build_object('customer_kind','organization','customer_type','סוכן/מפיק',
      'display_name','Test Group','vat_applicable',true),$1,$2)).customer_type AS type`,
    [customer, version])).rows[0];
  assert.equal(savedCustomer.type, 'סוכן/מפיק', 'the existing customer RPC must accept the new type');
  assert.equal((await db.query(`SELECT s.customer_type AS type FROM public.orders o
    JOIN public.customer_snapshots s ON s.id=o.customer_snapshot_id WHERE o.id=$1`, [order])).rows[0].type,
    'גפ״ן', 'customer RPC edits must not change the order snapshot');
  const initial = (await db.query('SELECT public.get_payper_order_collection($1,$2) AS value',
    [cashier, order])).rows[0].value;
  assert.equal(initial.balanceMinor, 100000);
  current = 'signed contact completion remains private and idempotent';
  const signatureRevision = '00000000-0000-4000-8000-000000000201';
  const signatureRequest = '00000000-0000-4000-8000-000000000202';
  const snapshotId = (await db.query('SELECT customer_snapshot_id FROM public.orders WHERE id=$1', [order])).rows[0].customer_snapshot_id;
  await db.query(`INSERT INTO public.order_confirmation_revisions
    (id,order_id,revision_number,snapshot,source_version,token_hash,status,created_by,expires_at,
     revision_hash,unsigned_path,unsigned_hash,signed_path,signed_hash,request_id,full_name,strokes,signed_at)
    VALUES($1,$2,1,$3::jsonb,'synthetic',$4,'signing',$5,now()+interval '7 days',
     $6,$7,$8,$9,$10,$11,'Synthetic Signer','[[{"x":0,"y":0},{"x":1,"y":1}]]'::jsonb,now())`,
    [signatureRevision,order,JSON.stringify({data:{customer_snapshot_id:snapshotId}}),
      'a'.repeat(64),cashier,'b'.repeat(64),signatureRevision+'/unsigned.pdf',
      'c'.repeat(64),signatureRevision+'/signed.pdf','d'.repeat(64),signatureRequest]);
  const completion = {phone:'0501234567'};
  const recorded = (await db.query('SELECT public.record_order_signature_response($1,$2,$3::jsonb) AS result',
    [signatureRevision,signatureRequest,JSON.stringify(completion)])).rows[0].result;
  assert.deepEqual(recorded, {recorded:true,leadLinkStatus:'unmatched'});
  assert.equal((await db.query('SELECT completed_at FROM public.order_signature_responses WHERE revision_id=$1',
    [signatureRevision])).rows[0].completed_at,null,'a claimed but unfinished signature stays hidden');
  await db.query("UPDATE public.order_confirmation_revisions SET status='signed' WHERE id=$1",[signatureRevision]);
  await db.query('SELECT public.record_order_signature_response($1,$2,$3::jsonb)',
    [signatureRevision,signatureRequest,JSON.stringify(completion)]);
  assert.ok((await db.query('SELECT completed_at FROM public.order_signature_responses WHERE revision_id=$1',
    [signatureRevision])).rows[0].completed_at,'only the finished signature exposes contact evidence');
  assert.deepEqual((await db.query('SELECT customer_id,lead_id,details FROM public.order_signature_responses WHERE revision_id=$1',
    [signatureRevision])).rows[0],{customer_id:customer,lead_id:null,details:completion});
  assert.equal((await db.query('SELECT count(*)::int AS n FROM public.order_signature_responses WHERE revision_id=$1',
    [signatureRevision])).rows[0].n,1);
  let responseConflict = false;
  try {await db.query('SELECT public.record_order_signature_response($1,$2,$3::jsonb)',
    [signatureRevision,signatureRequest,JSON.stringify({phone:'0509999999'})]);}
  catch(error){responseConflict=/revision_conflict/.test(error.message);}
  assert.equal(responseConflict,true,'a replay cannot rewrite signed contact evidence');
  const responsePrivileges=(await db.query(`SELECT
    has_table_privilege('authenticated','public.order_signature_responses','INSERT') AS browser_insert,
    has_function_privilege('authenticated','public.record_order_signature_response(uuid,uuid,jsonb)','EXECUTE') AS browser_rpc`)).rows[0];
  assert.deepEqual(responsePrivileges,{browser_insert:false,browser_rpc:false});
  current = 'order collection on full schema';
  const outsider = '00000000-0000-4000-8000-000000000008';
  let forbidden = false;
  try { await db.query('SELECT public.get_payper_order_collection($1,$2)', [outsider, order]); }
  catch (error) { forbidden = /order_collection_forbidden/.test(error.message); }
  assert.equal(forbidden, true, 'an actor without an application profile cannot read collection');
  await db.query('INSERT INTO auth.users(id,email) VALUES($1,$2)', [outsider, 'instructor@example.invalid']);
  await db.query("UPDATE public.profiles SET role='instructor' WHERE id=$1", [outsider]);
  const operations = '00000000-0000-4000-8000-000000000009';
  const admin = '00000000-0000-4000-8000-000000000099';
  for (const [id, role] of [[operations, 'operations'], [admin, 'admin']]) {
    await db.query('INSERT INTO auth.users(id,email) VALUES($1,$2)', [id, `${role}@example.invalid`]);
    await db.query('UPDATE public.profiles SET role=$2 WHERE id=$1', [id, role]);
  }
  current = 'physical collection role guard on combined schema';
  const fakePhysicalIntent = actorId => db.query(`INSERT INTO public.physical_payment_intents
    (payment_id,request_key,created_by,workstation_code,register_number,
     terminal_number,amount_minor,checkout_snapshot,billing_snapshot)
    VALUES(gen_random_uuid(),gen_random_uuid(),$1,'GENERAL','004',
      '2814926015',100,'{}'::jsonb,
      '{"kind":"organization","name":"Guard test","identity":"123456789","email":"guard@example.invalid","vatApplicable":true}'::jsonb)`,
  [actorId]);
  for (const [id, role, expected] of [
    [outsider, 'instructor', '42501'], [operations, 'operations', '42501'],
    [cashier, 'cashier', '23503'], [admin, 'admin', '23503'],
  ]) {
    let error;
    try { await fakePhysicalIntent(id); } catch (caught) { error = caught; }
    assert.equal(error?.code, expected,
      `${role} must ${expected === '42501' ? 'be denied by the trigger' : 'pass the role guard'} under service authority`);
  }
  const physicalRpcPrivileges = (await db.query(`SELECT
    has_function_privilege('authenticated',
      'public.reserve_physical_order_payment(uuid,uuid,text,uuid,integer)','EXECUTE') AS browser,
    has_function_privilege('service_role',
      'public.reserve_physical_order_payment(uuid,uuid,text,uuid,integer)','EXECUTE') AS server`)).rows[0];
  assert.deepEqual(physicalRpcPrivileges, { browser: false, server: true });
  current = 'order collection on full schema';
  const instructorView = (await db.query('SELECT public.get_payper_order_collection($1,$2) AS value',
    [outsider, order])).rows[0].value;
  assert.equal(instructorView.orderId, order, 'current physical role policy permits read-only status');
  const billing = { kind: 'organization', name: 'Test Group', identity: '123456789', email: 'billing@example.invalid' };
  const savedBilling = (await db.query('SELECT public.get_payper_billing_defaults($1,$2) AS value',
    [order, cashier])).rows[0].value;
  assert.deepEqual(savedBilling, billing,
    'a blank optional accounting email must use the linked customer contact email');
  current = 'digital order eligibility and immutable invoice source';
  const digitalOrder = '00000000-0000-4000-8000-000000000010';
  await db.query('UPDATE public.payper_dispatch_control SET activation_cutoff_utc=statement_timestamp() WHERE singleton');
  await db.query(`INSERT INTO public.orders(id,client_name,client_phone,client_email,organization,
    activity_id,activity_date,num_participants,price_per_person,payment_status,site)
    VALUES($1,'Test Group','0500000000','billing@example.invalid','Test Group',
      $2,current_date,1,1000,'לא שולם','עכו')`, [digitalOrder, activity]);
  await db.query('SELECT public.link_order_customer($1,$2,0)', [digitalOrder, customer]);
  const linkedDigitalBilling = (await db.query(
    'SELECT public.get_payper_billing_defaults($1,$2) AS value',
    [digitalOrder, cashier])).rows[0].value;
  assert.deepEqual(linkedDigitalBilling, billing);
  const issues = (await db.query('SELECT public.digital_order_payment_issues($1,$2,$3) AS value',
    [digitalOrder, cashier, JSON.stringify(linkedDigitalBilling)])).rows[0].value;
  assert.deepEqual(issues, []);
  const missing = (await db.query('SELECT public.digital_order_payment_issues($1,$2,$3) AS value',
    [digitalOrder, cashier, JSON.stringify({ ...billing, identity: '', email: '' })])).rows[0].value;
  assert.ok(missing.includes('billing_identity_required'));
  assert.ok(missing.includes('billing_email_required'));
  let blocked = false;
  try { await db.query('SELECT public.reserve_pelecard_live_order($1,$2,100000,NULL,$3)',
    [digitalOrder, cashier, JSON.stringify({ ...billing, identity: '' })]); }
  catch (error) { blocked = /digital_order_not_eligible/.test(error.message); }
  assert.equal(blocked, true, 'direct reservation must reject incomplete billing');
  assert.equal((await db.query('SELECT count(*)::int AS n FROM public.payment_transactions WHERE order_id=$1',
    [digitalOrder])).rows[0].n, 0);
  const digital = (await db.query('SELECT public.reserve_pelecard_live_order($1,$2,100000,NULL,$3) AS value',
    [digitalOrder, cashier, JSON.stringify(linkedDigitalBilling)])).rows[0].value;
  assert.equal(digital.created, true);
  const frozen = (await db.query(`SELECT p.amount,p.checkout_snapshot,b.billing_name,b.billing_identity,
    b.billing_email,b.vat_applicable FROM public.payment_transactions p
    JOIN public.payper_payment_billing_snapshots b ON b.payment_id=p.id WHERE p.id=$1`,
    [digital.id])).rows[0];
  assert.equal(Number(frozen.amount), 1000);
  assert.match(frozen.checkout_snapshot.items[0].name, /Group activity/);
  assert.equal(frozen.checkout_snapshot.items[0].customPrice, 1000);
  assert.equal(frozen.billing_name, billing.name);
  assert.equal(frozen.billing_identity, billing.identity);
  assert.equal(frozen.billing_email, billing.email);
  assert.equal(frozen.vat_applicable, true);
  const hostedId = '00000000-0000-4000-8000-000000000011';
  const hostedUrl = `https://gateway20.pelecard.biz/PaymentGW?transactionId=${hostedId}`;
  const claimed = (await db.query('SELECT * FROM public.claim_pelecard_live_init($1)', [digital.id])).rows;
  assert.equal(claimed.length, 1);
  assert.equal(claimed[0].amount_minor, 100000);
  await db.query('SELECT public.persist_pelecard_live_adapter_session($1,$2,$3,$4)',
    [digital.id, hostedId, 'mock-confirmation', hostedUrl]);
  await db.query("SELECT public.observe_pelecard_live_attempt($1,'usable','000','000',true)", [digital.id]);
  await db.query("SELECT public.finalize_pelecard_live($1,$2,'mock-approval','000',1000,'ILS')",
    [digital.id, hostedId]);
  const finalized = (await db.query('SELECT status,sale_id FROM public.payment_transactions WHERE id=$1',
    [digital.id])).rows[0];
  assert.equal(finalized.status, 'succeeded');
  assert.ok(finalized.sale_id);
  assert.equal((await db.query('SELECT count(*)::int AS n FROM public.sales WHERE order_id=$1',
    [digitalOrder])).rows[0].n, 1);
  assert.equal((await db.query('SELECT count(*)::int AS n FROM public.payper_document_ledger WHERE payment_id=$1',
    [digital.id])).rows[0].n, 1);
  const invoiceFacts = (await db.query('SELECT public.freeze_payper_source($1) AS value',
    [digital.id])).rows[0].value;
  assert.equal(invoiceFacts.billing.billing_company_id, billing.identity);
  assert.equal(invoiceFacts.checkoutSnapshot.items[0].customPrice, 1000);
  const invoiceRequest = buildCreatePayperInvoice({
    paymentId: invoiceFacts.paymentId, pelecardTransactionId: invoiceFacts.pelecardTransactionId,
    amount: Number(invoiceFacts.amount), currency: invoiceFacts.currency,
    paymentCreatedAt: invoiceFacts.paymentCreatedAt, verifiedAt: invoiceFacts.verifiedAt,
    activationCutoffUtc: invoiceFacts.activationCutoffUtc,
    orderId: invoiceFacts.orderId, orderNumber: invoiceFacts.orderNumber,
    customerKind: invoiceFacts.customerKind, checkoutSnapshot: invoiceFacts.checkoutSnapshot,
    billing: invoiceFacts.billing,
  }, '123456', { terminalNumber: 'TEST', user: 'TEST', password: 'TEST' }, { sendByMail: true });
  assert.equal(invoiceRequest.PayperParameters.typeDocument, 'Invoice-Receipt');
  assert.equal(invoiceRequest.PayperParameters.DataPayper.invoice_lines[0].price_per_unit, '100000');
  assert.equal(invoiceRequest.PayperParameters.DataPayper.document_no_vat, 'false');
  await db.query("SELECT public.finalize_pelecard_live($1,$2,'mock-approval','000',1000,'ILS')",
    [digital.id, hostedId]);
  assert.equal((await db.query('SELECT count(*)::int AS n FROM public.sales WHERE order_id=$1',
    [digitalOrder])).rows[0].n, 1);
  current = 'cash order collection on full schema';
  let mismatchedBillingBlocked = false;
  try { await db.query(`SELECT public.record_payper_order_collection(
    $1,gen_random_uuid(),$2,'cash',100000,NULL,$3,'invoice-receipt',NULL)`,
    [cashier, order, JSON.stringify({ ...billing, name: 'Wrong Customer' })]); }
  catch (error) { mismatchedBillingBlocked = /order_billing_review_required/.test(error.message); }
  assert.equal(mismatchedBillingBlocked, true, 'cash direct API must use the frozen customer billing');
  assert.equal((await db.query('SELECT count(*)::int AS n FROM public.sales WHERE order_id=$1',
    [order])).rows[0].n, 0);
  const collected = (await db.query(`SELECT public.record_payper_order_collection(
    $1,$2,$3,'cash',100000,NULL,$4,'invoice-receipt',NULL) AS value`,
    [cashier, requestKey, order, JSON.stringify(billing)])).rows[0].value;
  assert.equal(collected.created, true);
  assert.equal(collected.balanceMinor, 0);
  const duplicate = (await db.query(`SELECT public.record_payper_order_collection(
    $1,$2,$3,'cash',100000,NULL,$4,'invoice-receipt',NULL) AS value`,
    [cashier, requestKey, order, JSON.stringify(billing)])).rows[0].value;
  assert.equal(duplicate.created, false);
  assert.equal(duplicate.paymentId, collected.paymentId);
  current = 'provider-mocked cash Invoice-Receipt';
  const facts = (await db.query(`SELECT n.method,n.document_type,n.reference_document_id,
    n.check_details,n.billing,n.amount_minor,s.items,s.discount,s.receipt_number,s.sale_date,
    l.source_facts
    FROM public.payper_noncard_payments n JOIN public.sales s ON s.id=n.sale_id
    JOIN public.payper_document_ledger l ON l.payment_id=n.payment_id
    WHERE n.payment_id=$1`, [collected.paymentId])).rows[0];
  const cashRequest = buildNoncardPayperRequest({ amountMinor: facts.amount_minor,
    method: facts.method, documentType: facts.document_type,
    referenceDocumentId: facts.reference_document_id,
    receiptNumber: facts.receipt_number, paidDate: facts.sale_date.toISOString().slice(0, 10),
    items: facts.items, discount: facts.discount, billing: facts.billing,
    vatApplicable: facts.source_facts.vatApplicable, check: facts.check_details },
  { terminalNumber: 'TEST', user: 'TEST', password: 'TEST' });
  assert.equal(cashRequest.trxRecordId, '');
  assert.equal(cashRequest.Uid, '');
  assert.equal(cashRequest.PayperParameters.typeDocument, 'Invoice-Receipt');
  assert.deepEqual(cashRequest.PayperParameters.DataPayper.receipt_lines.map(line =>
    ({ payment_type: line.payment_type, amount: line.amount })),
  [{ payment_type: 'Cash', amount: '100000' }]);
  await db.query('SELECT public.reserve_check_payper_dispatch($1)', [collected.paymentId]);
  let providerPosts = 0;
  const outcome = await dispatchNoncardPayper(cashRequest, async (_url, options) => {
    providerPosts += 1;
    assert.equal(JSON.parse(options.body).PayperParameters.DataPayper.send_by_mail, 'true');
    return new Response(JSON.stringify({ StatusCode: '000', PayperData: {
      InvoiceStatus: 'Success', InvoiceNumber: '2001',
      InvoiceLink: 'https://app.payper.co.il/public/invoice_show/2001',
    } }), { status: 200 });
  });
  assert.equal(outcome.state, 'succeeded');
  await db.query(`SELECT public.record_check_payper_outcome(
    $1,'succeeded',$2,$3,NULL,true,'000','Success',NULL)`,
  [collected.paymentId, outcome.documentNumber, outcome.documentUrl]);
  assert.equal(providerPosts, 1);
  const issued = (await db.query(`SELECT state,document_number,document_url
    FROM public.payper_document_ledger WHERE payment_id=$1`, [collected.paymentId])).rows[0];
  assert.deepEqual(issued, { state: 'succeeded', document_number: '2001',
    document_url: 'https://app.payper.co.il/public/invoice_show/2001' });
  let redispatchRejected = false;
  try { await db.query('SELECT public.reserve_check_payper_dispatch($1)', [collected.paymentId]); }
  catch (error) { redispatchRejected = /check_payper_dispatch_fence/.test(error.message); }
  assert.equal(redispatchRejected, true);
  const afterIssuance = (await db.query(`SELECT public.record_payper_order_collection(
    $1,$2,$3,'cash',100000,NULL,$4,'invoice-receipt',NULL) AS value`,
    [cashier, requestKey, order, JSON.stringify(billing)])).rows[0].value;
  assert.equal(afterIssuance.created, false);
  assert.equal(afterIssuance.paymentId, collected.paymentId);
  const settled = (await db.query('SELECT public.get_payper_order_collection($1,$2) AS value',
    [cashier, order])).rows[0].value;
  assert.equal(settled.balanceMinor, 0);
  assert.equal((await db.query('SELECT count(*)::int AS n FROM public.sales WHERE order_id=$1', [order])).rows[0].n, 1);
  assert.equal((await db.query('SELECT count(*)::int AS n FROM public.payment_transactions WHERE order_id=$1', [order])).rows[0].n, 1);
  assert.equal((await db.query('SELECT count(*)::int AS n FROM public.payper_document_ledger WHERE order_id=$1', [order])).rows[0].n, 1);
  assert.equal((await db.query(`SELECT count(*)::int AS n FROM public.accounting_events
    WHERE source_type='payment_transaction' AND source_id=$1`, [collected.paymentId])).rows[0].n, 1);
  assert.equal((await db.query('SELECT state FROM public.payper_document_ledger WHERE order_id=$1', [order])).rows[0].state, 'succeeded');
  let rejected = false;
  try {
    await db.query(`SELECT public.record_payper_order_collection(
      $1,gen_random_uuid(),$2,'cash',100000,NULL,$3,'invoice-receipt',NULL)`,
      [cashier, order, JSON.stringify(billing)]);
  } catch (error) { rejected = /order_balance_mismatch|order_accounting_review_required/.test(error.message); }
  assert.equal(rejected, true, 'second full-balance collection must fail');
  const unknownVatOrder = '00000000-0000-4000-8000-000000000009';
  await db.query(`INSERT INTO public.orders(id,client_name,client_phone,client_email,organization,
    activity_id,activity_date,num_participants,price_per_person,payment_status,site)
    VALUES($1,'Legacy Group','0500000000','billing@example.invalid','Test Group',
      $2,current_date,1,1000,'לא שולם','עכו')`, [unknownVatOrder, activity]);
  const vatIssues = (await db.query('SELECT public.digital_order_payment_issues($1,$2,$3) AS value',
    [unknownVatOrder, cashier, JSON.stringify(billing)])).rows[0].value;
  assert.ok(vatIssues.includes('vat_required'));
  let vatReservationBlocked = false;
  try { await db.query('SELECT public.reserve_pelecard_live_order($1,$2,100000,NULL,$3)',
    [unknownVatOrder, cashier, JSON.stringify(billing)]); }
  catch (error) { vatReservationBlocked = /digital_order_not_eligible/.test(error.message); }
  assert.equal(vatReservationBlocked, true, 'missing VAT must block direct hosted reservation');
  let cashVatBlocked = false;
  try { await db.query(`SELECT public.record_payper_order_collection(
    $1,gen_random_uuid(),$2,'cash',100000,NULL,$3,'invoice-receipt',NULL)`,
    [cashier, unknownVatOrder, JSON.stringify(billing)]); }
  catch (error) { cashVatBlocked = /order_billing_or_vat_review_required/.test(error.message); }
  assert.equal(cashVatBlocked, true, 'missing VAT must block payment and sale');
  assert.equal((await db.query('SELECT count(*)::int AS n FROM public.sales WHERE order_id=$1',
    [unknownVatOrder])).rows[0].n, 0);
  if (physicalIncluded) {
    current = 'physical balance reservation on combined schema';
    const physicalOrder = '00000000-0000-4000-8000-000000000005';
    const priorPayment = '00000000-0000-4000-8000-000000000007';
    const tiberiasActivity = (await db.query(`INSERT INTO public.activities(name,price_per_person,site)
      VALUES('Tiberias test activity',1000,'טבריה') RETURNING id`)).rows[0].id;
    await db.query(`INSERT INTO public.orders(id,client_name,client_phone,client_email,organization,
      activity_id,activity_date,num_participants,price_per_person,payment_status,site)
      VALUES($1,'Group Contact','0500000000','billing@example.invalid','Test Group',
        $2,current_date,1,1000,'לא שולם','טבריה')`, [physicalOrder, tiberiasActivity]);
    await db.query('SELECT public.link_order_customer($1,$2,0)', [physicalOrder, customer]);
    await db.query(`INSERT INTO public.payment_transactions(id,provider,operation,order_id,amount,currency,
      status,idempotency_key,checkout_snapshot,created_by)
      VALUES($1,'manual_cash','payment',$2,400,'ILS','succeeded','noncard-historical-fixture',
      '{"schema_version":1,"items":[]}'::jsonb,$3)`, [priorPayment, physicalOrder, cashier]);
    const priorSale = (await db.query(`INSERT INTO public.sales(items,total,method,order_id,
      payment_transaction_id,created_by) VALUES('[]'::jsonb,400,'מזומן',$1,$2,$3)
      RETURNING id`, [physicalOrder, priorPayment, cashier])).rows[0].id;
    await db.query('UPDATE public.payment_transactions SET sale_id=$1 WHERE id=$2', [priorSale, priorPayment]);
    await db.query(`INSERT INTO public.payper_noncard_payments(payment_id,sale_id,order_id,request_key,
      actor_id,method,clearance_status,document_type,billing,amount_minor)
      VALUES($1,$2,$3,gen_random_uuid(),$4,'cash','not_applicable','invoice-receipt',$5,40000)`,
      [priorPayment, priorSale, physicalOrder, cashier, JSON.stringify(billing)]);
    await db.query("UPDATE public.orders SET payment_status='שולם חלקית' WHERE id=$1", [physicalOrder]);
    const partialIssues = (await db.query('SELECT public.digital_order_payment_issues($1,$2,$3) AS value',
      [physicalOrder, cashier, JSON.stringify(billing)])).rows[0].value;
    assert.ok(partialIssues.includes('digital_partial_unsupported'));
    let fullHostedRejected = false;
    try { await db.query('SELECT public.reserve_pelecard_live_order($1,$2,100000,NULL,$3)',
      [physicalOrder, cashier, JSON.stringify(billing)]); }
    catch (error) { fullHostedRejected = /digital_order_not_eligible/.test(error.message); }
    assert.equal(fullHostedRejected, true, 'digital checkout cannot charge the original total after a partial payment');
    // Exercise the new site-bound CT20 path without using unverified N86/003
    // or taking the existing 004 register lock needed by the hosted fixture.
    await db.query("INSERT INTO public.cash_registers(code,name,active) VALUES('TEST_005','Test 005',true)");
    await db.query("UPDATE public.physical_terminal_devices SET enabled=true,cash_register_code='TEST_005' WHERE register_number='005'");
    let hostedRejected = false;
    try {
      await db.query(`INSERT INTO public.payment_transactions(provider,operation,order_id,amount,
        currency,status,idempotency_key,checkout_snapshot,created_by)
        VALUES('pelecard','payment',$1,600,'ILS','initiated','hosted-overcharge-fixture',
          '{"schema_version":1,"items":[]}'::jsonb,$2)`, [physicalOrder, cashier]);
    } catch (error) { hostedRejected = /hosted_partial_balance_unsupported/.test(error.message); }
    assert.equal(hostedRejected, true, 'hosted full-total flow must remain blocked after partial cash');
    let overpayRejected = false;
    try {
      await db.query(`SELECT public.reserve_physical_order_payment(
          $1,gen_random_uuid(),'TEST_005',$2,60100)`, [cashier, physicalOrder]);
    } catch (error) { overpayRejected = /physical_order_balance_mismatch/.test(error.message); }
    assert.equal(overpayRejected, true, 'physical reservation must enforce remaining balance');
    for (const [id, role] of [[operations, 'operations'], [outsider, 'instructor']]) {
      let code, detail;
      try {
        await db.query(`SELECT public.reserve_physical_order_payment(
          $1,gen_random_uuid(),'TEST_005',$2,60000)`, [id, physicalOrder]);
      } catch (error) { code = error.code; }
      assert.equal(code, '42501', `${role} cannot bypass the collection guard via the service RPC`);
    }
    const physicalKey = (await db.query('SELECT gen_random_uuid() AS id')).rows[0].id;
    const physical = (await db.query(`SELECT public.reserve_physical_order_payment(
      $1,$3,'TEST_005',$2,60000) AS value`, [cashier, physicalOrder, physicalKey])).rows[0].value;
    assert.equal(physical.amountMinor, 60000);
    const physicalBilling = (await db.query(
      'SELECT billing_snapshot FROM public.physical_payment_intents WHERE payment_id=$1',
      [physical.paymentId])).rows[0].billing_snapshot;
    assert.equal(physicalBilling.email, billing.email,
      'physical EMV must use the saved contact email when accounting email is blank');
    await db.query('SELECT public.cancel_physical_reserved($1,$2)',[cashier, physicalKey]);
    if (hostedIncluded) {
      current = 'hosted EMV exact payment and document association on combined schema';
      const hostedOrder = '00000000-0000-4000-8000-000000000012';
      await db.query(`INSERT INTO public.orders(id,client_name,client_phone,client_email,organization,
        activity_id,activity_date,num_participants,price_per_person,payment_status,site)
        VALUES($1,'Synthetic Hosted','0500000000','billing@example.invalid','Test Group',
          $2,current_date,1,1000,'לא שולם','עכו')`, [hostedOrder, activity]);
      await db.query('SELECT public.link_order_customer($1,$2,0)', [hostedOrder, customer]);
      await db.query("UPDATE public.physical_terminal_devices SET enabled=false,cash_register_code=NULL WHERE register_number='003'");
      await db.query("UPDATE public.physical_terminal_devices SET enabled=true,cash_register_code='GENERAL' WHERE register_number='004'");
      const pending = (await db.query(`SELECT public.reserve_physical_order_payment(
        $1,gen_random_uuid(),'GENERAL',$2,100000) AS value`, [cashier, hostedOrder])).rows[0].value;
      assert.equal((await db.query('SELECT public.claim_physical_hosted_init($1) AS value',
        [pending.paymentId])).rows[0].value, true);
      const hostedId = '11111111-1111-4111-8111-111111111111';
      const redirect = `https://gateway21.pelecard.biz/PaymentGW?transactionId=${hostedId}`;
      await db.query('SELECT public.persist_physical_hosted_session($1,$2,$3,$4)',
        [pending.paymentId, hostedId, 'synthetic-confirmation', redirect]);
      await db.query(`SELECT public.observe_physical_result($1,$2::jsonb)`, [pending.paymentId,
        JSON.stringify({ status: 'approved', intentId: pending.paymentId,
          merchantTerminal: '2814926015', register: '004', amountMinor: 100000,
          transactionId: '12345', approvalId: '123456', uid: 'uid123' })]);
      const completed = (await db.query('SELECT public.finalize_physical_payment($1) AS value',
        [pending.paymentId])).rows[0].value;
      assert.equal(completed.state, 'succeeded');
      const officialUrl = 'https://app.payper.co.il/public/invoice_show/595170';
      const record = 'SELECT public.record_physical_hosted_document($1,$2,$3,$4) AS value';
      assert.equal((await db.query(record, [pending.paymentId, '595170', officialUrl, '595170']))
        .rows[0].value, true);
      assert.equal((await db.query(record, [pending.paymentId, '595170', officialUrl, '595170']))
        .rows[0].value, true);
      assert.equal((await db.query('SELECT count(*)::int AS n FROM public.payper_document_ledger WHERE payment_id=$1 AND state=$2',
        [pending.paymentId, 'succeeded'])).rows[0].n, 1);
      if (directIncluded) {
        current = 'direct J4 first response and invoice association on combined schema';
        const directOrder = '00000000-0000-4000-8000-000000000016';
        await db.query(`INSERT INTO public.orders(id,client_name,client_phone,client_email,organization,
          activity_id,activity_date,num_participants,price_per_person,payment_status,site)
          VALUES($1,'Synthetic Direct','0500000000','billing@example.invalid','Test Group',
            $2,current_date,1,15,'לא שולם','עכו')`, [directOrder, activity]);
        await db.query('SELECT public.link_order_customer($1,$2,0)', [directOrder, customer]);
        const direct = (await db.query(`SELECT public.reserve_physical_order_payment(
          $1,gen_random_uuid(),'GENERAL',$2,1500) AS value`, [cashier, directOrder])).rows[0].value;
        assert.equal((await db.query('SELECT public.claim_physical_dispatch($1) AS value',
          [direct.paymentId])).rows[0].value, true);
        assert.equal((await db.query('SELECT public.claim_physical_dispatch($1) AS value',
          [direct.paymentId])).rows[0].value, false);
        assert.equal((await db.query('SELECT public.list_physical_worker_intents() AS value'))
          .rows[0].value.some(row => row.paymentId === direct.paymentId), false,
        'overlapping cron must not inspect an in-flight J4 call');
        const source = (await db.query('SELECT public.get_physical_direct_source($1) AS value',
          [direct.paymentId])).rows[0].value;
        assert.equal(source.amountMinor, 1500);
        assert.equal(source.register, '004');
        const evidence = { payment: { transactionId: '12346', amountMinor: 1500 },
          document: { state: 'succeeded', status: 'Success', number: '200005',
            url: 'https://app.payper.co.il/public/invoice_show/595171',
            systemId: '595171', documentId: '551' } };
        let cardLeakBlocked = false;
        try {
          await db.query('SELECT public.record_physical_first_response($1,$2::jsonb)',
            [direct.paymentId, JSON.stringify({ ...evidence, pan: 'synthetic' })]);
        } catch (error) { cardLeakBlocked = /physical_first_response_invalid/.test(error.message); }
        assert.equal(cardLeakBlocked, true, 'first response must reject unknown card fields');
        assert.equal((await db.query('SELECT public.record_physical_first_response($1,$2::jsonb) AS value',
          [direct.paymentId, JSON.stringify(evidence)])).rows[0].value, true);
        assert.equal((await db.query('SELECT public.record_physical_first_response($1,$2::jsonb) AS value',
          [direct.paymentId, JSON.stringify(evidence)])).rows[0].value, true);
        let changedResponseBlocked = false;
        try {
          await db.query('SELECT public.record_physical_first_response($1,$2::jsonb)',
            [direct.paymentId, JSON.stringify({ ...evidence, payment: {
              ...evidence.payment, transactionId: '99999' } })]);
        } catch (error) { changedResponseBlocked = /physical_first_response_conflict/.test(error.message); }
        assert.equal(changedResponseBlocked, true, 'first provider response must be immutable');
        const saved = (await db.query('SELECT public.get_physical_worker_intent($1) AS value',
          [direct.paymentId])).rows[0].value;
        assert.equal(saved.firstResponse.document.number, '200005');
        await db.query('SELECT public.observe_physical_result($1,$2::jsonb)', [direct.paymentId,
          JSON.stringify({ status: 'approved', intentId: direct.paymentId,
            merchantTerminal: '2814926015', register: '004', amountMinor: 1500,
            transactionId: '12346', approvalId: 'auth-direct-1', uid: 'uid-direct-1' })]);
        const final = (await db.query('SELECT public.finalize_physical_payment($1) AS value',
          [direct.paymentId])).rows[0].value;
        assert.equal(final.orderId, directOrder);
        assert.equal((await db.query(`SELECT verified_amount_minor AS amount
          FROM public.physical_payment_intents WHERE payment_id=$1`,
          [direct.paymentId])).rows[0].amount, 1500);
        assert.equal((await db.query('SELECT public.list_physical_worker_intents() AS value'))
          .rows[0].value.some(row => row.paymentId === direct.paymentId && row.state === 'succeeded'),
        true, 'worker must recover interrupted invoice association');
        assert.equal((await db.query('SELECT public.record_physical_direct_document($1) AS value',
          [direct.paymentId])).rows[0].value, true);
        assert.equal((await db.query('SELECT public.record_physical_direct_document($1) AS value',
          [direct.paymentId])).rows[0].value, true);
        const document = (await db.query(`SELECT document_number,physical_document_id,state
          FROM public.payper_document_ledger WHERE payment_id=$1`, [direct.paymentId])).rows[0];
        assert.deepEqual(document, { document_number: '200005', physical_document_id: '551',
          state: 'succeeded' });
      }
    }
  }
  current = 'read-only order financial badges on full schema';
  const badgeOrder = '00000000-0000-4000-8000-000000000091';
  await db.query(`INSERT INTO public.orders(id,client_name,client_phone,client_email,
    activity_id,activity_date,num_participants,price_per_person,payment_status,site)
    VALUES($1,'Badge fixture','0500000000','badge@example.invalid',$2,current_date,1,1000,'לא שולם','עכו')`,
  [badgeOrder, activity]);
  const badge = async () => {
    await db.query("SELECT set_config('app.test_role','authenticated',false)");
    await db.query("SELECT set_config('app.test_uid',$1,false)", [cashier]);
    try { return (await db.query('SELECT public.get_order_financial_badges(ARRAY[$1::uuid]) AS value',
      [badgeOrder])).rows[0].value[0]; }
    finally { await db.query("SELECT set_config('app.test_role','service_role',false)"); }
  };
  assert.equal((await badge()).state, 'unpaid');
  const badgePayment = '00000000-0000-4000-8000-000000000092';
  await db.query(`INSERT INTO public.payment_transactions(id,provider,operation,order_id,amount,
    currency,status,idempotency_key,checkout_snapshot,created_by)
    VALUES($1,'manual_cash','payment',$2,400,'ILS','succeeded','badge-partial',
      '{"schema_version":1,"items":[]}'::jsonb,$3)`, [badgePayment, badgeOrder, cashier]);
  const badgeSale = (await db.query(`INSERT INTO public.sales(items,total,method,order_id,
    payment_transaction_id,created_by) VALUES('[]'::jsonb,400,'מזומן',$1,$2,$3)
    RETURNING id`, [badgeOrder, badgePayment, cashier])).rows[0].id;
  await db.query('UPDATE public.payment_transactions SET sale_id=$1 WHERE id=$2',
    [badgeSale, badgePayment]);
  assert.equal((await badge()).state, 'partial',
    'a stale unpaid order label cannot hide the verified remaining balance');
  await db.query("UPDATE public.orders SET payment_status='שולם חלקית' WHERE id=$1", [badgeOrder]);
  assert.deepEqual(await badge(), { orderId: badgeOrder, state: 'partial',
    totalMinor: 100000, paidMinor: 40000, balanceMinor: 60000 });
  const uncertainBadgePayment = '00000000-0000-4000-8000-000000000093';
  await db.query(`INSERT INTO public.payment_transactions(id,provider,operation,order_id,amount,
    currency,status,idempotency_key,checkout_snapshot,created_by)
    VALUES($1,'pelecard','payment',$2,600,'ILS','initiated','badge-uncertain',
      '{"schema_version":1,"items":[]}'::jsonb,$3)`, [uncertainBadgePayment, badgeOrder, cashier]);
  assert.equal((await badge()).state, 'review', 'an initiated charge must block collection');
  await db.query("UPDATE public.payment_transactions SET status='failed' WHERE id=$1",
    [uncertainBadgePayment]);
  assert.equal((await badge()).state, 'partial');
  const balancePayment = '00000000-0000-4000-8000-000000000094';
  await db.query(`INSERT INTO public.payment_transactions(id,provider,operation,order_id,amount,
    currency,status,idempotency_key,checkout_snapshot,created_by)
    VALUES($1,'manual_cash','payment',$2,600,'ILS','succeeded','badge-balance',
      '{"schema_version":1,"items":[]}'::jsonb,$3)`, [balancePayment, badgeOrder, cashier]);
  const balanceSale = (await db.query(`INSERT INTO public.sales(items,total,method,order_id,
    payment_transaction_id,created_by) VALUES('[]'::jsonb,600,'מזומן',$1,$2,$3)
    RETURNING id`, [badgeOrder, balancePayment, cashier])).rows[0].id;
  await db.query('UPDATE public.payment_transactions SET sale_id=$1 WHERE id=$2',
    [balanceSale, balancePayment]);
  await db.query("UPDATE public.orders SET payment_status='לא שולם' WHERE id=$1", [badgeOrder]);
  assert.equal((await badge()).state, 'paid',
    'a verified zero balance must display paid despite the stale order label');
  await db.query("UPDATE public.orders SET payment_status='פלאקארד' WHERE id=$1", [badgeOrder]);
  assert.equal((await badge()).state, 'paid');
  await db.query(`INSERT INTO public.payment_transactions(provider,operation,order_id,
    parent_transaction_id,amount,currency,status,idempotency_key,checkout_snapshot,created_by)
    VALUES('manual_cash','refund',$1,$2,600,'ILS','refunded','badge-refund',
      '{"schema_version":1,"items":[]}'::jsonb,$3)`, [badgeOrder, balancePayment, cashier]);
  assert.equal((await badge()).state, 'partial', 'completed refunds determine the outstanding balance');
  await db.query("UPDATE public.orders SET payment_status='שולם חלקית' WHERE id=$1", [badgeOrder]);
  assert.deepEqual(await badge(), { orderId: badgeOrder, state: 'partial',
    totalMinor: 100000, paidMinor: 40000, balanceMinor: 60000 });
  await db.query(`INSERT INTO public.payment_transactions(provider,operation,order_id,
    parent_transaction_id,amount,currency,status,idempotency_key,checkout_snapshot,created_by)
    VALUES('manual_cash','void',$1,$2,400,'ILS','voided','badge-void',
      '{"schema_version":1,"items":[]}'::jsonb,$3)`, [badgeOrder, badgePayment, cashier]);
  assert.equal((await badge()).state, 'unpaid', 'completed voids determine the outstanding balance');
  await db.query("UPDATE public.orders SET payment_status='לא שולם' WHERE id=$1", [badgeOrder]);
  assert.deepEqual(await badge(), { orderId: badgeOrder, state: 'unpaid',
    totalMinor: 100000, paidMinor: 0, balanceMinor: 100000 });
  await db.query("SELECT set_config('app.test_role','authenticated',false)");
  await db.query("SELECT set_config('app.test_uid',$1,false)", [cashier]);
  let oversizedBadgeQueryBlocked = false;
  try { await db.query('SELECT public.get_order_financial_badges(array_fill($1::uuid,ARRAY[101]))',
    [badgeOrder]); }
  catch (error) { oversizedBadgeQueryBlocked = /order_financial_badges_invalid/.test(error.message); }
  assert.equal(oversizedBadgeQueryBlocked, true);
  await db.query("SELECT set_config('app.test_role','anon',false)");
  let anonymousBadgeQueryBlocked = false;
  try { await db.query('SELECT public.get_order_financial_badges(ARRAY[$1::uuid])', [badgeOrder]); }
  catch (error) { anonymousBadgeQueryBlocked = /order_financial_badges_forbidden/.test(error.message); }
  assert.equal(anonymousBadgeQueryBlocked, true);
  const unrelatedInstructor = '00000000-0000-4000-8000-000000000095';
  await db.query("SELECT set_config('app.test_role','service_role',false)");
  await db.query('INSERT INTO auth.users(id,email) VALUES($1,$2)',
    [unrelatedInstructor, 'unrelated-instructor@example.invalid']);
  await db.query("SELECT set_config('app.test_role','authenticated',false)");
  await db.query("SELECT set_config('app.test_uid',$1,false)", [unrelatedInstructor]);
  assert.deepEqual((await db.query('SELECT public.get_order_financial_badges(ARRAY[$1::uuid]) AS value',
    [badgeOrder])).rows[0].value, [],
  'an instructor cannot inspect the amount or payment state of another order');
  await db.query("SELECT set_config('app.test_role','service_role',false)");
  if (files.some(name => name.includes('rivhit_journal_outbox_disabled'))) {
    const gate = (await db.query(`SELECT capture_enabled,posting_enabled,cutover_at
      FROM public.rivhit_journal_control`)).rows[0];
    assert.deepEqual(gate, { capture_enabled: false, posting_enabled: false,
      cutover_at: null },
    'the prepared journal migration must remain incapable of posting');
    assert.equal((await db.query('SELECT count(*)::int AS n FROM public.rivhit_journal_approved_mappings')).rows[0].n, 0,
      'no financial mapping may be approved in the preparation migration');
    assert.equal((await db.query('SELECT count(*)::int AS n FROM public.rivhit_journal_sources')).rows[0].n, 0,
      'existing and rehearsal Payper documents must not be captured retroactively');
    let disabledStageRejected = false;
    let disabledStageError = '';
    try {
      await db.query(`SELECT public.stage_rivhit_journal_entry(
        '00000000-0000-4000-8000-000000000001'::uuid,'gross','v1-test','test',
        '{}'::jsonb,'0000000000000000000000000000000000000000000000000000000000000000',0)`);
    } catch (error) { disabledStageError = error.message; disabledStageRejected = /rivhit_journal_mapping_disabled/.test(error.message); }
    assert.equal(disabledStageRejected, true, `unapproved journal mapping must be rejected: ${disabledStageError}`);
    let disabledReserveRejected = false;
    try {
      await db.query(`SELECT public.reserve_rivhit_journal_entry(
        '00000000-0000-4000-8000-000000000001'::uuid)`);
    } catch (error) { disabledReserveRejected = /rivhit_journal_posting_disabled/.test(error.message); }
    assert.equal(disabledReserveRejected, true, 'journal posting must be rejected in the database');
    const privileges = (await db.query(`SELECT
      has_function_privilege('authenticated',
        'public.reserve_rivhit_journal_entry(uuid)','EXECUTE') AS user_can_reserve,
      has_function_privilege('anon',
        'public.stage_rivhit_journal_entry(uuid,text,text,text,jsonb,text,numeric)','EXECUTE') AS anon_can_stage`)).rows[0];
    assert.deepEqual(privileges, { user_can_reserve: false, anon_can_stage: false },
      'only the service role may use journal transitions');
  }
  current = 'standalone cash site and uncertainty on full schema';
  const siteProduct = '00000000-0000-4000-8000-000000000096';
  const siteRequest = '00000000-0000-4000-8000-000000000097';
  await db.query("INSERT INTO public.products(id,name,price,site) VALUES($1,'Test product',1,'עכו')",
    [siteProduct]);
  const siteCart = JSON.stringify([{ kind: 'product', id: siteProduct, qty: 1 }]);
  const siteBilling = JSON.stringify({ kind: 'person', name: 'Test Customer',
    identity: '123456782', email: 'test@example.invalid' });
  const collectSite = `SELECT public.record_payper_noncard_sale($1,$2,'cash',$3,NULL,NULL,
    $4,'invoice-receipt',NULL,100) AS result`;
  const siteSale = (await db.query(collectSite, [cashier, siteRequest, siteCart, siteBilling])).rows[0].result;
  assert.equal(siteSale.created, true);
  assert.deepEqual((await db.query(`SELECT p.pos_site AS payment_site,s.pos_site AS sale_site,
    l.source_facts->>'site' AS document_site
    FROM public.payment_transactions p JOIN public.sales s ON s.id=p.sale_id
    JOIN public.payper_document_ledger l ON l.payment_id=p.id WHERE p.id=$1`,
  [siteSale.paymentId])).rows[0], { payment_site: 'עכו', sale_site: 'עכו', document_site: 'עכו' });
  assert.equal((await db.query(collectSite, [cashier, siteRequest, siteCart, siteBilling])).rows[0].result.created,
    false, 'the original request key returns the same sale');
  const independentSale = (await db.query(collectSite,
    [cashier, '00000000-0000-4000-8000-000000000098', siteCart,
      siteBilling])).rows[0].result;
  assert.equal(independentSale.created, true,
    'a separate checkout key must not inherit an old document hold');
  current = 'hosted checkout must scope unresolved attempts to the same cart';
  const independentCashier = '00000000-0000-4000-8000-000000000103';
  const otherSiteProduct = '00000000-0000-4000-8000-000000000100';
  await db.query('INSERT INTO auth.users(id,email) VALUES($1,$2)',
    [independentCashier, 'independent@example.invalid']);
  await db.query("UPDATE public.profiles SET role='cashier' WHERE id=$1", [independentCashier]);
  await db.query("INSERT INTO public.products(id,name,price,site) VALUES($1,'Other test product',1,'עכו')",
    [otherSiteProduct]);
  const reserveHosted = `SELECT public.reserve_pos_pelecard($1,$2,$3,NULL,$4) AS result`;
  const frozenBilling = JSON.stringify({ kind: 'person', name: 'Test Customer',
    identity: '123456782', email: 'test@example.invalid' });
  const firstHostedCart = JSON.stringify([{ id: siteProduct, kind: 'product', qty: 1 }]);
  const otherHostedCart = JSON.stringify([{ id: otherSiteProduct, kind: 'product', qty: 1 }]);
  const firstHostedKey = '00000000-0000-4000-8000-000000000101';
  const firstHosted = (await db.query(reserveHosted,
    [independentCashier, firstHostedKey, firstHostedCart, frozenBilling])).rows[0].result;
  assert.equal(firstHosted.created, true);
  assert.equal((await db.query(reserveHosted,
    [independentCashier, firstHostedKey, firstHostedCart, frozenBilling])).rows[0].result.created,
    false, 'the original request key must recover only its original attempt');
  const secondHosted = (await db.query(reserveHosted,
    [independentCashier, '00000000-0000-4000-8000-000000000102', otherHostedCart,
      frozenBilling])).rows[0].result;
  assert.equal(secondHosted.created, true, 'an unrelated cart must not inherit the first hold');
  let sameCheckoutBlocked = false;
  try {
    await db.query(collectSite, [independentCashier, firstHostedKey, firstHostedCart,
      frozenBilling]);
  } catch (error) { sameCheckoutBlocked = /pos_payment_in_progress/.test(error.message); }
  assert.equal(sameCheckoutBlocked, true,
    'switching to cash with the same checkout key cannot bypass an unresolved card attempt');
  current = 'read-only standalone Production preflight query compatibility';
  await db.exec(await readFile(new URL('../../scripts/payments/standalone-pos-site-preflight.sql',
    import.meta.url), 'utf8'));
  await db.exec(await readFile(new URL('../../scripts/payments/standalone-pos-unresolved-details.sql',
    import.meta.url), 'utf8'));
  current = 'standalone site privilege and trigger gates';
  const siteSecurity = (await db.query(`SELECT
    has_function_privilege('anon',
      'public.verified_standalone_product_site(jsonb)','EXECUTE') AS anon_site_execute,
    has_function_privilege('authenticated',
      'public.verified_standalone_product_site(jsonb)','EXECUTE') AS staff_site_execute,
    has_function_privilege('authenticated',
      'public.freeze_standalone_payment_site()','EXECUTE') AS staff_freeze_execute,
    (SELECT count(*)::int FROM pg_trigger WHERE tgname IN
      ('guard_standalone_checkout_noncard','guard_standalone_checkout_hosted',
       'guard_standalone_checkout_physical','freeze_standalone_payment_site',
       'copy_standalone_sale_site','copy_standalone_payper_site',
       'zz_protect_standalone_payment_site','zz_protect_standalone_sale_site')
       AND tgenabled='O') AS enabled_triggers`)).rows[0];
  assert.deepEqual(siteSecurity, { anon_site_execute: false, staff_site_execute: false,
    staff_freeze_execute: false, enabled_triggers: 8 });
  current = 'monthly financial report authorization and completed-payment totals';
  await db.query("SELECT set_config('app.test_uid',$1,false)", [cashier]);
  await db.query("UPDATE public.profiles SET role='cashier' WHERE id=$1", [cashier]);
  let reportForbidden = false;
  try {
    await db.query('SELECT * FROM public.monthly_payment_report($1,$2)',
      [new Date().getFullYear(), new Date().getMonth() + 1]);
  } catch (error) { reportForbidden = /admin_required/.test(error.message); }
  assert.equal(reportForbidden, true, 'cashier must not read financial monthly report');
  let dailyReconciliationForbidden = false;
  try { await db.query('SELECT * FROM public.rivhit_daily_reconciliation($1::date)',
    ['2026-11-24']); }
  catch (error) { dailyReconciliationForbidden = /admin_required/.test(error.message); }
  assert.equal(dailyReconciliationForbidden,true,
    'cashier must not read daily accounting reconciliation');
  await db.query("UPDATE public.profiles SET role='admin' WHERE id=$1", [cashier]);
  assert.ok(Array.isArray((await db.query(
    'SELECT * FROM public.rivhit_daily_reconciliation($1::date)',
    ['2026-11-24'])).rows),'admin must read daily accounting reconciliation');
  const reportRows = (await db.query('SELECT * FROM public.monthly_payment_report($1,$2)',
    [new Date().getFullYear(), new Date().getMonth() + 1])).rows;
  assert.ok(reportRows.some(row => Number(row.completed_count) > 0),
    'report must include provider-verified synthetic payments');
  assert.ok(reportRows.every(row => Number(row.refund_count) >= 0));
  assert.equal((await db.query('SELECT public.rivhit_journal_posting_window_open() AS open'))
    .rows[0].open, false, 'journal dispatch must remain disabled');
  assert.equal((await db.query('SELECT count(*)::int AS count FROM public.rivhit_journal_approved_mappings WHERE enabled'))
    .rows[0].count, 0, 'no accounting mapping may become active during preparation');
  const dailyPrivileges = (await db.query(`SELECT
    has_function_privilege('authenticated',
      'public.stage_rivhit_daily_batch(uuid,date,uuid[],text,jsonb,text,numeric)','EXECUTE') AS user_can_stage,
    has_function_privilege('authenticated',
      'public.defer_rivhit_daily_sources(uuid[],text)','EXECUTE') AS user_can_defer,
    has_function_privilege('service_role',
      'public.stage_rivhit_journal_entry(uuid,text,text,text,jsonb,text,numeric)','EXECUTE') AS old_per_document_stage`)).rows[0];
  assert.deepEqual(dailyPrivileges,{ user_can_stage:false,user_can_defer:false,
    old_per_document_stage:false },
    'daily staging must be service-only and old per-document staging unavailable');

  current = 'Anat reference account guards on isolated synthetic approval';
  await db.exec('BEGIN');
  try {
    await db.exec(`INSERT INTO public.rivhit_accountant_account_groups
      (sort_code,group_name,revenue_account,cash_account,cheque_account,
        card_account,vat_rate_basis_points,source_row)
      VALUES (901,'synthetic-only',201,301,302,303,1800,1)`);
    await db.exec(`UPDATE public.rivhit_accounting_site_groups
      SET accountant_sort_code=901 WHERE site='נוף הגליל'`);
    await db.query(`INSERT INTO public.rivhit_journal_approved_mappings
      (provider,site,mapping_version,enabled)
      VALUES ('manual_cash','קפה אקסטרים',$1,false)`,
    [`v1-${'b'.repeat(64)}`]);
    await db.exec('SAVEPOINT unapproved_site');
    let unapprovedSiteRejected = false;
    try { await db.query(`INSERT INTO public.rivhit_journal_approved_mappings
      (provider,site,mapping_version,sort_code,debit_account,credit_account,
        vat_rate_basis_points,accountant_sort_code,enabled)
      VALUES ('manual_cash','פודטראק',$1,901,301,201,1800,901,true)`,
    [`v1-${'c'.repeat(64)}`]); }
    catch (error) { unapprovedSiteRejected = /rivhit_accounting_site_unapproved/.test(error.message); }
    assert.equal(unapprovedSiteRejected,true,'ambiguous site may not be activated');
    await db.exec('ROLLBACK TO SAVEPOINT unapproved_site');
    await db.query(`INSERT INTO public.rivhit_journal_approved_mappings
      (provider,site,mapping_version,sort_code,debit_account,credit_account,
        vat_rate_basis_points,accountant_sort_code,enabled)
      VALUES ('pelecard','נוף הגליל',$1,901,303,201,1800,901,true)`,
    [`v1-${'a'.repeat(64)}`]);
    await db.exec('SAVEPOINT invalid_account');
    let wrongAccountRejected = false;
    try { await db.exec(`UPDATE public.rivhit_journal_approved_mappings
      SET debit_account=304 WHERE provider='pelecard' AND site='נוף הגליל'`); }
    catch (error) { wrongAccountRejected = /rivhit_accountant_mapping_mismatch/.test(error.message); }
    assert.equal(wrongAccountRejected, true, 'wrong site/payment account must fail closed');
    await db.exec('ROLLBACK TO SAVEPOINT invalid_account');
  } finally { await db.exec('ROLLBACK'); }

  current = 'synthetic daily batch atomic claim and duplicate prevention';
  await db.exec('BEGIN');
  try {
    // Local rehearsal opens the clock window only inside this disposable DB.
    await db.exec('ALTER TABLE public.rivhit_journal_control DROP CONSTRAINT rivhit_daily_close_time');
    await db.exec(`UPDATE public.rivhit_journal_control SET capture_enabled=true,
      posting_cadence='daily',posting_time_israel='00:00',
      cutover_at=pg_catalog.clock_timestamp()-INTERVAL '2 days' WHERE singleton`);
    await db.exec(`INSERT INTO public.rivhit_accountant_account_groups
      (sort_code,group_name,revenue_account,cash_account,cheque_account,
        card_account,vat_rate_basis_points,source_row)
      VALUES (901,'synthetic-only',201,301,302,303,1800,1)`);
    await db.exec(`UPDATE public.rivhit_accounting_site_groups
      SET accountant_sort_code=901 WHERE site='עכו'`);
    const sourceRow = (await db.query(`INSERT INTO public.rivhit_journal_sources
      (payper_ledger_id,payment_id,sale_id,payper_document_number,
        payper_document_url,source_facts,captured_at)
      SELECT l.id,p.id,p.sale_id,l.document_number,l.document_url,
        jsonb_build_object('provider',p.provider,'site',p.checkout_snapshot->>'site',
          'amount',p.amount,'currency',p.currency,'vatApplicable',true,
          'receiptNumber',s.receipt_number),
        pg_catalog.clock_timestamp()
      FROM public.payper_document_ledger l
      JOIN public.payment_transactions p ON p.id=l.payment_id
      JOIN public.sales s ON s.id=p.sale_id WHERE p.id=$1
      RETURNING id,payper_document_number,source_facts,captured_at`,
    [collected.paymentId])).rows[0];
    assert.equal(sourceRow.source_facts.site, 'עכו');
    assert.equal((await db.query(`SELECT defer_reason FROM public.rivhit_journal_sources
      WHERE id=$1`,[sourceRow.id])).rows[0].defer_reason,null,
    'a document finalized after the run starts must remain eligible today');
    assert.equal((await db.query(`SELECT public.rivhit_source_activity_site_resolved(
      $1::uuid,'עכו') AS resolved`,[collected.paymentId])).rows[0].resolved,true);
    await db.query(`UPDATE public.activities SET site='טבריה' WHERE id=$1`,[activity]);
    assert.equal((await db.query(`SELECT public.rivhit_source_activity_site_resolved(
      $1::uuid,'עכו') AS resolved`,[collected.paymentId])).rows[0].resolved,false,
    'a changed or shared catalog activity cannot silently change the saved journal site');
    await db.query(`UPDATE public.activities SET site='עכו' WHERE id=$1`,[activity]);
    const localParts = new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Asia/Jerusalem',year: 'numeric',month: '2-digit',day: '2-digit',
    }).formatToParts(new Date());
    const part = key => localParts.find(item => item.type === key).value;
    const postingDay = `${part('year')}-${part('month')}-${part('day')}`;
    const eligible = (await db.query(`SELECT id FROM public.rivhit_daily_eligible_sources(
      $1::date,501) WHERE id=$2`,[postingDay,sourceRow.id])).rows;
    assert.equal(eligible.length,1,'database cutoff must include eligible finalized sources');
    await db.query(`UPDATE public.rivhit_journal_sources SET captured_at=
      (($1::date+TIME '23:59') AT TIME ZONE 'Asia/Jerusalem') WHERE id=$2`,
    [postingDay,sourceRow.id]);
    assert.equal((await db.query(`SELECT count(*)::int AS n
      FROM public.rivhit_daily_eligible_sources($1::date,501) WHERE id=$2`,
    [postingDay,sourceRow.id])).rows[0].n,1,
    'documents finalized at 23:59 must remain eligible for same-day catch-up');
    await db.query(`UPDATE public.rivhit_journal_sources SET captured_at=$1
      WHERE id=$2`,[sourceRow.captured_at,sourceRow.id]);
    const deferred = (await db.query(`SELECT public.defer_rivhit_daily_sources(
      ARRAY[$1::uuid],'source_evidence_incomplete') AS n`,[sourceRow.id])).rows[0].n;
    assert.equal(deferred,1);
    assert.equal((await db.query(`SELECT defer_reason FROM public.rivhit_journal_sources
      WHERE id=$1`,[sourceRow.id])).rows[0].defer_reason,'source_evidence_incomplete');
    await db.query(`UPDATE public.rivhit_journal_sources
      SET next_mapping_check_at=pg_catalog.clock_timestamp() WHERE id=$1`,[sourceRow.id]);
    const syntheticMapping = { version: 'synthetic',provider: 'manual_cash',site: 'עכו',
      sortCode: 901,debitAccount: 301,creditAccount: 201,
      vatRateBasisPoints: 1800,accountingDate: 'capture_israel_date' };
    const batch = await mapDailyJournalBatch([{
      id: sourceRow.id,payper_document_number: sourceRow.payper_document_number,
      source_facts: sourceRow.source_facts,captured_at: sourceRow.captured_at.toISOString(),
    }],syntheticMapping,'00000000-0000-4000-8000-000000009999',postingDay);
    await db.query(`INSERT INTO public.rivhit_journal_approved_mappings
      (provider,site,mapping_version,sort_code,debit_account,credit_account,
        vat_rate_basis_points,accountant_sort_code,enabled)
      VALUES ('manual_cash','עכו',$1,901,301,201,1800,901,true)`,
    [batch.mappingVersion]);
    const staged = (await db.query(`SELECT public.stage_rivhit_daily_batch(
      $1::uuid,$2::date,$3::uuid[],$4,$5::jsonb,$6,$7) AS id`,
    [batch.batchId,batch.postingDay,batch.sourceIds,batch.mappingVersion,
      JSON.stringify(batch.draft),batch.payloadHash,batch.expectedVat])).rows[0].id;
    assert.ok(staged);
    assert.equal((await db.query(`SELECT count(*)::int AS n FROM public.rivhit_daily_journal_members
      WHERE batch_id=$1`,[batch.batchId])).rows[0].n,1);
    await db.exec('SAVEPOINT additional_daily_group');
    await db.query(`INSERT INTO public.rivhit_daily_journal_batches
      (id,posting_day,provider,site,mapping_version,source_count,gross_amount,vat_amount)
      VALUES ('00000000-0000-4000-8000-000000009998',$1,'manual_cash','עכו',$2,1,1,0)`,
    [postingDay,batch.mappingVersion]);
    await db.exec('ROLLBACK TO SAVEPOINT additional_daily_group');
    await db.exec('SAVEPOINT duplicate_daily');
    let duplicateStageDenied = false;
    try { await db.query(`SELECT public.stage_rivhit_daily_batch(
      $1::uuid,$2::date,$3::uuid[],$4,$5::jsonb,$6,$7)`,
    [batch.batchId,batch.postingDay,batch.sourceIds,batch.mappingVersion,
      JSON.stringify(batch.draft),batch.payloadHash,batch.expectedVat]); }
    catch (error) { duplicateStageDenied = /rivhit_daily_source_not_ready/.test(error.message); }
    assert.equal(duplicateStageDenied,true);
    await db.exec('ROLLBACK TO SAVEPOINT duplicate_daily');
    await db.exec(`UPDATE public.rivhit_journal_control SET posting_enabled=true WHERE singleton`);
    await db.exec('SAVEPOINT missed_daily_deadline');
    await db.exec('ALTER TABLE public.rivhit_daily_journal_batches DISABLE TRIGGER trg_protect_rivhit_daily_batches');
    await db.query(`UPDATE public.rivhit_daily_journal_batches SET posting_day=$1::date-1
      WHERE id=$2`,[postingDay,batch.batchId]);
    await db.exec('ALTER TABLE public.rivhit_daily_journal_batches ENABLE TRIGGER trg_protect_rivhit_daily_batches');
    let lateReservationDenied = false;
    try { await db.query(`SELECT public.reserve_rivhit_journal_entry($1::uuid)`,[staged]); }
    catch (error) { lateReservationDenied = /rivhit_daily_deadline_missed/.test(error.message); }
    assert.equal(lateReservationDenied,true,
      'a previous-day batch must remain blocked rather than silently post late');
    await db.exec('ROLLBACK TO SAVEPOINT missed_daily_deadline');
    const claim = (await db.query(`SELECT public.reserve_rivhit_journal_entry($1::uuid) AS value`,
      [staged])).rows[0].value;
    assert.equal(claim.id,staged);
    assert.equal((await db.query(`SELECT public.reserve_rivhit_journal_entry($1::uuid) AS value`,
      [staged])).rows[0].value,null,'second trigger delivery must not reserve twice');
  } finally { await db.exec('ROLLBACK'); }

  current = 'disabled walk-in POS and one-shot local cash rehearsal';
  const walkinState = (await db.query(`SELECT enabled,customer_system_id FROM public.payper_walkin_control
    WHERE singleton`)).rows[0];
  assert.deepEqual(walkinState,{ enabled:false,customer_system_id:null },
    'a new Payper walk-in route must install disabled');
  const walkinGrants=(await db.query(`SELECT has_function_privilege('authenticated',
    'public.record_pos_walkin_cash_sale(uuid,uuid,jsonb,jsonb,integer,text)','EXECUTE') AS cash,
    has_function_privilege('authenticated',
    'public.reserve_pos_walkin_pelecard(uuid,uuid,jsonb,jsonb,text)','EXECUTE') AS card`)).rows[0];
  assert.deepEqual(walkinGrants,{cash:false,card:false},
    'the browser cannot invoke either walk-in payment RPC');
  await db.exec('BEGIN');
  try {
    const walkinKey = '00000000-0000-4000-8000-000000007777';
    const walkinCardKey = '00000000-0000-4000-8000-000000007778';
    const walkinProduct = '00000000-0000-4000-8000-000000007776';
    await db.query(`INSERT INTO public.products(id,name,price,site)
      VALUES($1,'Walk-in test product',1000,'עכו')`,[walkinProduct]);
    const lines = JSON.stringify([{kind:'product',id:walkinProduct,qty:1}]);
    const customersBefore=(await db.query('SELECT count(*)::int AS count FROM public.customers')).rows[0].count;
    await db.exec('SAVEPOINT walkin_disabled');
    let disabled = false;
    try { await db.query(`SELECT public.record_pos_walkin_cash_sale($1,$2,$3::jsonb,NULL,100000,'עכו')`,
      [cashier,walkinKey,lines]); }
    catch(error){ disabled=/walkin_disabled/.test(error.message); }
    assert.equal(disabled,true,'cash must not be recorded before activation');
    await db.exec('ROLLBACK TO SAVEPOINT walkin_disabled');
    await db.query(`UPDATE public.payper_walkin_control SET enabled=true,
      customer_system_id=244923,activated_at=clock_timestamp()-interval '1 minute' WHERE singleton`);
    await db.exec('SAVEPOINT walkin_site_required');
    let siteRequired=false;
    try { await db.query(`SELECT public.record_pos_walkin_cash_sale(
      $1,$2,$3::jsonb,NULL,100000,NULL)`,[cashier,walkinKey,lines]); }
    catch(error){ siteRequired=/accounting_site_invalid/.test(error.message); }
    assert.equal(siteRequired,true,'cash sale needs a valid accounting site');
    await db.exec('ROLLBACK TO SAVEPOINT walkin_site_required');
    await db.exec('SAVEPOINT walkin_amount_required');
    let amountRequired=false;
    try { await db.query(`SELECT public.record_pos_walkin_cash_sale(
      $1,$2,$3::jsonb,NULL,NULL,'עכו')`,[cashier,walkinKey,lines]); }
    catch(error){ amountRequired=/sale_amount_mismatch/.test(error.message); }
    assert.equal(amountRequired,true,'cash sale needs an exact client amount');
    await db.exec('ROLLBACK TO SAVEPOINT walkin_amount_required');
    const first=(await db.query(`SELECT public.record_pos_walkin_cash_sale(
      $1,$2,$3::jsonb,NULL,100000,'עכו') AS value`,[cashier,walkinKey,lines])).rows[0].value;
    const second=(await db.query(`SELECT public.record_pos_walkin_cash_sale(
      $1,$2,$3::jsonb,NULL,100000,'עכו') AS value`,[cashier,walkinKey,lines])).rows[0].value;
    assert.equal(first.created,true);
    assert.equal(second.created,false);
    assert.equal(second.saleId,first.saleId);
    const frozen=(await db.query(`SELECT p.status,p.provider,p.order_id,l.state,
      l.source_facts->>'customerSystemId' AS payper_customer
      FROM public.payment_transactions p JOIN public.sales s ON s.id=p.sale_id
      JOIN public.payper_document_ledger l ON l.payment_id=p.id WHERE p.id=$1`,
    [first.paymentId])).rows[0];
    assert.equal(frozen.status,'succeeded');assert.equal(frozen.provider,'manual_cash');
    assert.equal(frozen.order_id,null);
    assert.equal((await db.query('SELECT count(*)::int AS count FROM public.customers')).rows[0].count,
      customersBefore,'cash sale must not create a CRM customer');
    assert.equal(frozen.state,'source_frozen');assert.equal(frozen.payper_customer,'244923');
    await db.query(`SELECT public.reserve_check_payper_dispatch($1)`,[first.paymentId]);
    await db.exec('SAVEPOINT walkin_duplicate');
    let duplicateBlocked=false;
    try { await db.query(`SELECT public.reserve_check_payper_dispatch($1)`,[first.paymentId]); }
    catch(error){ duplicateBlocked=/check_payper_dispatch_fence/.test(error.message); }
    assert.equal(duplicateBlocked,true,'document POST may be reserved only once');
    await db.exec('ROLLBACK TO SAVEPOINT walkin_duplicate');
    await db.query(`SELECT public.record_walkin_payper_outcome($1,'succeeded','200123',
      3650001,'https://app.payper.co.il/public/invoice_show/3650001',NULL)`,[first.paymentId]);
    const documented=(await db.query(`SELECT state,document_number,document_system_id,
      document_url FROM public.payper_document_ledger WHERE payment_id=$1`,[first.paymentId])).rows[0];
    assert.equal(documented.state,'succeeded');
    assert.equal(documented.document_number,'200123');
    assert.equal(documented.document_system_id,3650001);
    assert.match(documented.document_url,/^https:\/\/app\.payper\.co\.il\/public\/invoice_show\//);
    await db.exec('SAVEPOINT walkin_instructor');
    await db.query("UPDATE public.profiles SET role='instructor' WHERE id=$1",[cashier]);
    let instructorDenied=false;
    try { await db.query(`SELECT public.record_pos_walkin_cash_sale($1,$2,$3::jsonb,
      NULL,100000,'עכו')`,[cashier,'00000000-0000-4000-8000-000000007779',lines]); }
    catch(error){ instructorDenied=/cash_sale_forbidden/.test(error.message); }
    assert.equal(instructorDenied,true,'an instructor cannot record cash');
    await db.exec('ROLLBACK TO SAVEPOINT walkin_instructor');
    const card=(await db.query(`SELECT public.reserve_pos_walkin_pelecard(
      $1,$2,$3::jsonb,NULL,'עכו') AS value`,[cashier,walkinCardKey,lines])).rows[0].value;
    assert.equal(card.created,true);
    assert.equal((await db.query(`SELECT count(*)::int AS count FROM public.pos_walkin_payments
      WHERE payment_id=$1`,[card.paymentId])).rows[0].count,1);
    const hostedId='00000000-0000-4000-8000-000000007780';
    await db.query(`SELECT public.claim_pos_pelecard_init($1)`,[card.paymentId]);
    await db.query(`SELECT public.persist_pos_pelecard_session($1,$2,'mock-confirmation',$3)`,
      [card.paymentId,hostedId,`https://gateway20.pelecard.biz/PaymentGW?transactionId=${hostedId}`]);
    await db.query(`SELECT public.observe_pos_pelecard($1,'usable','000','000',true)`,
      [card.paymentId]);
    await db.query(`SELECT public.finalize_pos_pelecard($1,'mock-approval')`,[card.paymentId]);
    const cardLedger=(await db.query(`SELECT l.state,l.reconciliation_code FROM public.payper_document_ledger l
      WHERE l.payment_id=$1`,[card.paymentId])).rows[0];
    assert.deepEqual(cardLedger,{state:'eligible',reconciliation_code:null},
      'a locally verified card payment must enter the direct Payper path');
    const cardSource=(await db.query(`SELECT public.freeze_walkin_payper_source($1) AS value`,
      [card.paymentId])).rows[0].value;
    assert.equal(cardSource.method,'card');
    assert.equal(cardSource.customerSystemId,244923);
    assert.equal(cardSource.approvalId,'mock-approval');
  } finally { await db.exec('ROLLBACK'); }

  current = 'physical walk-in reservation and role fences on combined schema';
  await db.exec('BEGIN');
  try {
    const productId = '00000000-0000-4000-8000-000000008881';
    const requestKey = '00000000-0000-4000-8000-000000008882';
    const cart = JSON.stringify({ schema_version: 1, site: 'עכו', sale_date: '2026-12-06',
      linked_order_info: null, items: [{ id: productId, name: 'Synthetic walk-in', qty: 1,
        customPrice: 1 }], discount: null });
    await db.query(`INSERT INTO public.products(id,name,price,site,status)
      VALUES ($1,'Synthetic walk-in',1,'עכו','פעיל')`, [productId]);
    await db.exec(`UPDATE public.physical_terminal_devices SET enabled=false,cash_register_code=NULL
      WHERE register_number='003';
      UPDATE public.physical_terminal_devices SET enabled=true,cash_register_code='GENERAL'
      WHERE register_number='004';`);
    const reserve = (actorId, key) => db.query(`SELECT public.reserve_physical_walkin_payment(
      $1,$2,'GENERAL',100,$3::jsonb) AS value`, [actorId, key, cart]);
    let blocked = false;
    await db.exec('SAVEPOINT walkin_disabled');
    try { await reserve(cashier, requestKey); }
    catch (error) { blocked = /physical_walkin_disabled/.test(error.message); }
    await db.exec('ROLLBACK TO SAVEPOINT walkin_disabled');
    assert.equal(blocked, true, 'walk-in card is disabled by default at the database');
    await db.exec(`UPDATE public.payper_walkin_control SET enabled=true,
      customer_system_id=244923,activated_at=clock_timestamp()-interval '1 hour' WHERE singleton;
      UPDATE public.physical_walkin_control SET enabled=true,
      activated_at=clock_timestamp()-interval '1 hour' WHERE singleton;`);
    for (const actorId of [operations, outsider]) {
      let code, detail;
      await db.exec('SAVEPOINT walkin_role');
      try { await reserve(actorId, '00000000-0000-4000-8000-000000008883'); }
      catch (error) { code = error.code; detail = error.message; }
      await db.exec('ROLLBACK TO SAVEPOINT walkin_role');
      assert.equal(code, '42501', `non-collecting roles cannot reserve through service authority: ${detail}`);
    }
    const payment = (await reserve(cashier, requestKey)).rows[0].value;
    const repeated = (await reserve(cashier, requestKey)).rows[0].value;
    assert.equal(payment.paymentId, repeated.paymentId, 'same request keeps one payment');
    assert.equal((await db.query(`SELECT count(*)::int AS n FROM public.physical_walkin_payments
      WHERE payment_id=$1 AND customer_system_id=244923`, [payment.paymentId])).rows[0].n, 1);
    assert.equal((await db.query(`SELECT billing_snapshot FROM public.physical_payment_intents
      WHERE payment_id=$1`, [payment.paymentId])).rows[0].billing_snapshot.kind, undefined,
    'walk-in intent stores no invented buyer identity');
    assert.equal((await db.query(`SELECT public.claim_physical_dispatch($1) AS claimed`,
      [payment.paymentId])).rows[0].claimed, true);
    assert.equal((await db.query(`SELECT public.claim_physical_dispatch($1) AS claimed`,
      [payment.paymentId])).rows[0].claimed, false, 'J4 dispatch is one-shot');
    const providerResult = JSON.stringify({ status: 'approved', intentId: payment.paymentId,
      merchantTerminal: '2814926015', register: '004', amountMinor: 100,
      transactionId: '8899001122', approvalId: '887766', uid: 'walkinuid8899' });
    await db.query('SELECT public.observe_physical_result($1,$2::jsonb)',
      [payment.paymentId, providerResult]);
    const completed = (await db.query('SELECT public.finalize_physical_payment($1) AS value',
      [payment.paymentId])).rows[0].value;
    assert.equal(completed.state, 'succeeded');
    assert.equal((await db.query(`SELECT count(*)::int AS n FROM public.sales
      WHERE payment_transaction_id=$1`, [payment.paymentId])).rows[0].n, 1);
    assert.deepEqual((await db.query(`SELECT state,reconciliation_code FROM public.payper_document_ledger
      WHERE payment_id=$1`, [payment.paymentId])).rows[0],
    { state: 'eligible', reconciliation_code: null },
    'verified physical sale creates exactly one Payper obligation');
    await db.exec('SAVEPOINT wrapper_document');
    let wrapperBlocked = false;
    try { await db.query(`UPDATE public.payper_document_ledger
      SET physical_document_system_id='1234' WHERE payment_id=$1`, [payment.paymentId]); }
    catch (error) { wrapperBlocked = /physical_walkin_duplicate_document_route/.test(error.message); }
    await db.exec('ROLLBACK TO SAVEPOINT wrapper_document');
    assert.equal(wrapperBlocked, true, 'Pelecard wrapper cannot attach a second document');
    assert.equal((await db.query(`SELECT public.finalize_physical_payment($1) AS value`,
      [payment.paymentId])).rows[0].value.saleId, completed.saleId,
    'repeated finalization must return the same sale');
    const source = (await db.query(`SELECT public.freeze_physical_walkin_payper_source($1) AS value`,
      [payment.paymentId])).rows[0].value;
    assert.equal(source.customerSystemId, 244923);
    assert.equal(source.method, 'card');
    assert.equal(source.amountMinor, 100);
    assert.equal(source.pelecardTransactionId, '8899001122');
    assert.equal((await db.query(`SELECT state FROM public.payper_document_ledger
      WHERE payment_id=$1`, [payment.paymentId])).rows[0].state, 'source_frozen');
    await db.exec(`UPDATE public.payper_dispatch_control SET enabled=true,
      dispatch_mode='continuous' WHERE singleton`);
    const reservation = (await db.query(`SELECT public.reserve_payper_dispatch($1,$2) AS value`,
      [payment.paymentId, '8899001122'])).rows[0].value;
    assert.ok(reservation, 'document dispatch is reserved once for the verified payment');
    await db.query(`SELECT public.record_physical_walkin_payper_outcome(
      $1,'reconciliation_required',NULL,NULL,NULL,'payper_direct_response_uncertain')`,
    [payment.paymentId]);
    assert.equal((await db.query(`SELECT state FROM public.payper_document_ledger
      WHERE payment_id=$1`, [payment.paymentId])).rows[0].state, 'reconciliation_required');
    await db.exec('SAVEPOINT repeat_document');
    let retryBlocked = false;
    try { await db.query(`SELECT public.reserve_payper_dispatch($1,$2)`,
      [payment.paymentId, '8899001122']); }
    catch { retryBlocked = true; }
    await db.exec('ROLLBACK TO SAVEPOINT repeat_document');
    assert.equal(retryBlocked, true, 'uncertain Payper response cannot dispatch a second document');
    const privileges = (await db.query(`SELECT
      has_function_privilege('authenticated',
        'public.reserve_physical_walkin_payment(uuid,uuid,text,integer,jsonb)','EXECUTE') AS browser,
      has_function_privilege('service_role',
        'public.reserve_physical_walkin_payment(uuid,uuid,text,integer,jsonb)','EXECUTE') AS server`)).rows[0];
    assert.deepEqual(privileges, { browser: false, server: true });
  } finally { await db.exec('ROLLBACK'); }

  current = 'physical standalone accounting derives from CT20 workstation';
  await db.exec('BEGIN');
  try {
    await db.exec(`INSERT INTO public.cash_registers(code,name,active)
      VALUES ('STATION_006','Station 006',true);
      UPDATE public.physical_terminal_devices SET enabled=false WHERE register_number='005';
      UPDATE public.physical_terminal_devices SET enabled=true,cash_register_code='GENERAL' WHERE register_number='004';
      UPDATE public.physical_terminal_devices SET enabled=true,cash_register_code='TEST_005' WHERE register_number='005';
      UPDATE public.physical_terminal_devices SET enabled=true,cash_register_code='STATION_006' WHERE register_number='006';
      UPDATE public.payper_walkin_control SET enabled=true,customer_system_id=244923,activated_at=clock_timestamp()-interval '1 hour' WHERE singleton;
      UPDATE public.physical_walkin_control SET enabled=true,activated_at=clock_timestamp()-interval '1 hour' WHERE singleton;`);
    const [productId, activityId] = ['00000000-0000-4000-8000-000000008901','00000000-0000-4000-8000-000000008902'];
    await db.query(`INSERT INTO public.products(id,name,price,site,status)
      VALUES($1,'Mixed station product',4,'פודטראק','פעיל')`, [productId]);
    await db.query(`INSERT INTO public.activities(id,name,price_per_person,site,status)
      VALUES($1,'Mixed station activity',7,'עכו','פעיל')`, [activityId]);
    const cart = {schema_version:1,items:[
      {id:productId,name:'Mixed station product',qty:1,customPrice:4},
      {id:activityId,name:'Mixed station activity',qty:1,customPrice:7}],discount:null,
      sale_date:new Date().toISOString().slice(0,10),linked_order_info:null};
    const customer = {kind:'person',name:'Synthetic Customer',identity:'123456782',
      email:'billing@example.invalid',vatApplicable:true};
    const reserve = async (workstation, snapshot, details, isGeneral, requestKey, actor=cashier) =>
      (await db.query(`SELECT public.reserve_physical_station_payment(
        $1,coalesce($2::uuid,gen_random_uuid()),$3,1100,$4::jsonb,$5::jsonb,$6) AS value`,
      [actor,requestKey??null,workstation,JSON.stringify(snapshot),JSON.stringify(details),isGeneral])).rows[0].value;
    const rejected = async (operation, reason) => {
      await db.exec('SAVEPOINT station_rejection');
      try { await assert.rejects(operation,reason); }
      finally { await db.exec('ROLLBACK TO SAVEPOINT station_rejection'); }
    };
    await rejected(()=>reserve('STATION_006',{...cart,site:'פודטראק'},{},true),/physical_site_mismatch/);
    await rejected(()=>reserve('STATION_006',cart,{},true,null,operations),/physical_collection_forbidden/);
    const stationPrivileges = (await db.query(`SELECT has_function_privilege('authenticated',
      'public.reserve_physical_station_payment(uuid,uuid,text,integer,jsonb,jsonb,boolean)','EXECUTE') AS browser,
      has_function_privilege('service_role',
      'public.reserve_physical_station_payment(uuid,uuid,text,integer,jsonb,jsonb,boolean)','EXECUTE') AS server`)).rows[0];
    assert.deepEqual(stationPrivileges,{browser:false,server:true});
    for (const [register, workstation, expectedSite] of [
      ['004','GENERAL','עכו'],['005','TEST_005','טבריה'],['006','STATION_006','קפה אקסטרים'],
    ]) {
      for (const walkin of [false,true]) {
        const requestKey = (await db.query('SELECT gen_random_uuid() AS id')).rows[0].id;
        const details = walkin ? {} : customer;
        const payment = await reserve(workstation,cart,details,walkin,requestKey);
        assert.equal(payment.registerNumber,register);
        assert.equal((await reserve(workstation,cart,details,walkin,requestKey)).paymentId,payment.paymentId);
        await rejected(()=>reserve(workstation==='GENERAL'?'STATION_006':'GENERAL',
          cart,details,walkin,requestKey),/physical_request_conflict/);
        const source = (await db.query(`SELECT pos_site,checkout_snapshot->>'site' AS site,
          pos_catalog_site_resolved FROM public.payment_transactions WHERE id=$1`,[payment.paymentId])).rows[0];
        assert.deepEqual(source,{pos_site:expectedSite,site:expectedSite,pos_catalog_site_resolved:true});
        const reserved = await db.query('SELECT public.claim_physical_dispatch($1) AS claimed',[payment.paymentId]);
        assert.equal(reserved.rows[0].claimed,true);
        assert.equal((await db.query('SELECT public.claim_physical_dispatch($1) AS claimed',
          [payment.paymentId])).rows[0].claimed,false);
        const mockId = `889900${register}${walkin ? 1 : 0}`;
        const docId = `987${register}`;
        if (!walkin) {
          await db.query('SELECT public.record_physical_first_response($1,$2::jsonb)',[payment.paymentId,JSON.stringify({
            payment:{transactionId:mockId,amountMinor:1100},
            document:{state:'succeeded',status:'Success',number:docId,url:`https://app.payper.co.il/public/invoice_show/${docId}`,
              systemId:docId,documentId:docId},
          })]);
        }
        await db.query('SELECT public.observe_physical_result($1,$2::jsonb)',[payment.paymentId,JSON.stringify({
          status:'approved',intentId:payment.paymentId,merchantTerminal:'2814926015',register,amountMinor:1100,
          transactionId:mockId,approvalId:mockId,uid:`synthetic${mockId}`})]);
        const final = (await db.query('SELECT public.finalize_physical_payment($1) AS value',[payment.paymentId])).rows[0].value;
        assert.equal(final.state,'succeeded');
        assert.deepEqual((await db.query('SELECT pos_site FROM public.sales WHERE id=$1',[final.saleId])).rows,
          [{pos_site:expectedSite}]);
        if (walkin) {
          await db.query('SELECT public.freeze_physical_walkin_payper_source($1)',[payment.paymentId]);
          assert.deepEqual((await db.query(`SELECT source_facts->>'site' AS site,
              source_facts->>'customerSystemId' AS customer FROM public.payper_document_ledger WHERE payment_id=$1`,
            [payment.paymentId])).rows,[{site:expectedSite,customer:'244923'}]);
        } else {
          await db.query('SELECT public.record_physical_direct_document($1)',[payment.paymentId]);
          assert.deepEqual((await db.query(`SELECT state,document_number FROM public.payper_document_ledger
            WHERE payment_id=$1`,[payment.paymentId])).rows,[{state:'succeeded',document_number:docId}]);
        }
      }
    }
  } finally { await db.exec('ROLLBACK'); }

  const installed = (await db.query(`SELECT count(*)::int AS tables FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
    WHERE n.nspname='public' AND c.relkind='r'`)).rows[0].tables;
  const functions = (await db.query(`SELECT count(*)::int AS functions FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
    WHERE n.nspname='public'`)).rows[0].functions;
  const policies = (await db.query(`SELECT count(*)::int AS policies FROM pg_policies WHERE schemaname='public'`)).rows[0].policies;
  const triggers = (await db.query(`SELECT count(*)::int AS triggers FROM pg_trigger t JOIN pg_class c ON c.oid=t.tgrelid
    JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND NOT t.tgisinternal`)).rows[0].triggers;
  const { constraints, unvalidated } = (await db.query(`SELECT count(*)::int AS constraints,
    count(*) FILTER (WHERE NOT c.convalidated)::int AS unvalidated
    FROM pg_constraint c JOIN pg_namespace n ON n.oid=c.connamespace
    WHERE n.nspname='public'`)).rows[0];
  assert.equal(unvalidated, 0, 'all application constraints must validate');
  console.log(JSON.stringify({ migrations: files.length, optional: optional.length,
    tables: installed, functions, policies, triggers, constraints, unvalidated,
    digitalOrderMockApproval: 'passed',
    cashOrderCollection: 'passed',
    physicalRemainingBalance: physicalIncluded ? 'passed' : 'not_requested',
    hostedDocumentAssociation: hostedIncluded ? 'passed' : 'not_requested',
    directFirstResponse: directIncluded ? 'passed' : 'not_requested' }));
  if (process.env.AUDIT_CATALOG_NAMES === '1') {
    const names = (await db.query(`SELECT c.relname FROM pg_class c
      JOIN pg_namespace n ON n.oid=c.relnamespace
      WHERE n.nspname='public' AND c.relkind='r' ORDER BY c.relname`)).rows.map(row => row.relname);
    const functionSignatures = (await db.query(`SELECT p.oid::regprocedure::text AS signature
      FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
      WHERE n.nspname='public' ORDER BY signature`)).rows.map(row => row.signature);
    const criticalFunctionHashes = (await db.query(`SELECT p.oid::regprocedure::text AS signature,
      md5(p.prosrc) AS hash,
      md5(regexp_replace(p.prosrc,'[[:space:]]+','','g')) AS compact_hash
      FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
      WHERE n.nspname='public' AND p.proname IN
      ('payment_checkout_snapshot_is_safe','record_payper_dispatch_outcome_v2',
       'hold_payper_source','reserve_pelecard_order_payment','finalize_pelecard_payment',
       'finalize_physical_payment','guard_check_general_register','guard_order_customer_snapshot')
      ORDER BY signature`)).rows;
    const policyNames = (await db.query(`SELECT tablename||'.'||policyname AS name
      FROM pg_policies WHERE schemaname='public' ORDER BY name`)).rows.map(row => row.name);
    const triggerNames = (await db.query(`SELECT c.relname||'.'||t.tgname AS name
      FROM pg_trigger t JOIN pg_class c ON c.oid=t.tgrelid
      JOIN pg_namespace n ON n.oid=c.relnamespace
      WHERE n.nspname='public' AND NOT t.tgisinternal ORDER BY name`)).rows.map(row => row.name);
    console.log(JSON.stringify({ tableNames: names, functionSignatures,
      criticalFunctionHashes, policyNames, triggerNames }));
  }
} catch (error) {
  console.error(`Full-schema rehearsal failed at ${current}: ${error.message}`,
    error.position ? `position=${error.position}` : '');
  process.exitCode = 1;
} finally {
  await db.close();
}
