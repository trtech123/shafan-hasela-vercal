import { readFileSync } from 'node:fs';
import { describe, expect, test } from 'vitest';
import { PGlite } from '@electric-sql/pglite';

const migration = readFileSync(new URL('../../../../supabase/migrations/202612070001_physical_terminal_accounting_site.sql', import.meta.url), 'utf8');
const actor = '11111111-1111-4111-8111-111111111111';
const payment = '22222222-2222-4222-8222-222222222222';
const order = '44444444-4444-4444-8444-444444444444';

async function isolatedDatabase() {
  const db = new PGlite();
  await db.exec(`
    CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
    CREATE SCHEMA auth;
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql AS $$SELECT '${actor}'::uuid$$;
    CREATE FUNCTION public.is_admin() RETURNS boolean LANGUAGE sql AS $$SELECT current_setting('test.is_admin',true)='yes'$$;
    SELECT set_config('test.is_admin','yes',false);
    CREATE TABLE public.cash_registers(code text PRIMARY KEY,active boolean NOT NULL);
    INSERT INTO public.cash_registers VALUES ('GENERAL',true),('AKKO_CAFE',true),('TIBERIAS_PARK',true);
    CREATE TABLE public.physical_terminal_devices(
      register_number text PRIMARY KEY,model text NOT NULL,label text NOT NULL,
      enabled boolean NOT NULL,cash_register_code text,updated_at timestamptz,updated_by uuid);
    INSERT INTO public.physical_terminal_devices(register_number,model,label,enabled,cash_register_code)
      VALUES ('003','N86','Tiberias Food Truck',false,NULL),
             ('004','CT20','Existing',true,'GENERAL'),('005','CT20','Tiberias Park',false,NULL),
             ('006','CT20','Acre Cafe',false,NULL);
    CREATE TABLE public.orders(id uuid PRIMARY KEY,site text NOT NULL);
    CREATE TABLE public.payment_transactions(
      id uuid PRIMARY KEY,checkout_snapshot jsonb NOT NULL,order_id uuid);
    CREATE TABLE public.physical_payment_intents(
      payment_id uuid,register_number text,workstation_code text,
      checkout_snapshot jsonb NOT NULL,state text NOT NULL);
    CREATE FUNCTION public.list_physical_terminal_settings() RETURNS jsonb
      LANGUAGE sql AS $$SELECT '[]'::jsonb$$;
  `);
  await db.exec(migration);
  return db;
}

describe('physical terminal accounting site migration', () => {
  test('preserves 004 while blocking a new CT20 without a verified site', async () => {
    const db = await isolatedDatabase();
    try {
      const settings = await db.query('SELECT public.list_physical_terminal_settings() AS value');
      expect(settings.rows[0].value.find(row => row.registerNumber === '004').accountingSite).toBeNull();
      expect(settings.rows[0].value.find(row => row.registerNumber === '003').serialNumber).toBe('N860W0Y7512');
      expect(settings.rows[0].value.find(row => row.registerNumber === '003').accountingSite).toBe('פודטראק');
      expect(settings.rows[0].value.find(row => row.registerNumber === '004').serialNumber).toBe('CT20P122138');
      expect(settings.rows[0].value.find(row => row.registerNumber === '005').serialNumber).toBe('CT20P122136');
      expect(settings.rows[0].value.find(row => row.registerNumber === '005').accountingSite).toBe('טבריה');
      expect(settings.rows[0].value.find(row => row.registerNumber === '006').serialNumber).toBe('CT20P122133');
      expect(settings.rows[0].value.find(row => row.registerNumber === '006').accountingSite).toBe('קפה אקסטרים');
      await expect(db.query("UPDATE public.physical_terminal_devices SET serial_number='CT20P122133' WHERE register_number='005'"))
        .rejects.toThrow();
      await expect(db.query("SELECT public.save_physical_terminal_setting_with_site('005','Tiberias Park',false,'TIBERIAS_PARK','עכו')"))
        .rejects.toThrow(/physical_site_mismatch/);
      await expect(db.query("UPDATE public.physical_terminal_devices SET accounting_site='עכו' WHERE register_number='005'"))
        .rejects.toThrow();
      const inactive = await db.query("SELECT enabled,cash_register_code FROM public.physical_terminal_devices WHERE register_number='005'");
      expect(inactive.rows[0]).toEqual({ enabled: false, cash_register_code: null });
      await expect(db.query("UPDATE public.physical_terminal_devices SET enabled=true,cash_register_code='TIBERIAS_PARK' WHERE register_number='003'"))
        .rejects.toThrow();
      const existing = await db.query("SELECT enabled,cash_register_code FROM public.physical_terminal_devices WHERE register_number='004'");
      expect(existing.rows[0]).toEqual({ enabled: true, cash_register_code: 'GENERAL' });
    } finally { await db.close(); }
  });

  test('accepts only admin site assignment and rejects mismatched device/payment site', async () => {
    const db = await isolatedDatabase();
    try {
      await db.query("SELECT set_config('test.is_admin','no',false)");
      await expect(db.query("SELECT public.save_physical_terminal_setting_with_site('006','Acre Cafe',true,'AKKO_CAFE','קפה אקסטרים')"))
        .rejects.toThrow(/administrator_required/);
      await db.query("SELECT set_config('test.is_admin','yes',false)");
      await db.query("SELECT public.save_physical_terminal_setting_with_site('006','Acre Cafe',true,'AKKO_CAFE','קפה אקסטרים')");
      await db.query('INSERT INTO public.payment_transactions(id,checkout_snapshot) VALUES ($1,$2)', [payment, JSON.stringify({ site: 'עכו' })]);
      await expect(db.query('INSERT INTO public.physical_payment_intents VALUES ($1,$2,$3,$4,$5)',
        [payment, '006', 'AKKO_CAFE', JSON.stringify({ site: 'עכו' }), 'reserved']))
        .rejects.toThrow(/physical_site_mismatch/);
      await db.query('UPDATE public.payment_transactions SET checkout_snapshot=$1 WHERE id=$2',
        [JSON.stringify({ site: 'קפה אקסטרים' }), payment]);
      await db.query('INSERT INTO public.physical_payment_intents VALUES ($1,$2,$3,$4,$5)',
        [payment, '006', 'AKKO_CAFE', JSON.stringify({ site: 'קפה אקסטרים' }), 'reserved']);
      await expect(db.query("UPDATE public.physical_terminal_devices SET accounting_site='עכו' WHERE register_number='006'"))
        .rejects.toThrow(/physical_assignment_in_use/);
      await expect(db.query('INSERT INTO public.physical_payment_intents VALUES ($1,$2,$3,$4,$5)',
        ['33333333-3333-4333-8333-333333333333', '006', 'GENERAL', JSON.stringify({ site: 'קפה אקסטרים' }), 'reserved']))
        .rejects.toThrow(/physical_assignment_mismatch/);
    } finally { await db.close(); }
  });

  test('retains the existing 004 reservation contract and checks order site from the payment snapshot', async () => {
    const db = await isolatedDatabase();
    try {
      await db.query('INSERT INTO public.payment_transactions(id,checkout_snapshot) VALUES ($1,$2)',
        [payment, JSON.stringify({ site: 'עכו' })]);
      await db.query('INSERT INTO public.physical_payment_intents VALUES ($1,$2,$3,$4,$5)',
        [payment, '004', 'GENERAL', JSON.stringify({ source_order: { orderId: 'existing' } }), 'reserved']);
      const saved = await db.query('SELECT register_number,workstation_code FROM public.physical_payment_intents');
      expect(saved.rows).toEqual([{ register_number: '004', workstation_code: 'GENERAL' }]);
    } finally { await db.close(); }
  });

  test('uses the locked order site when an existing-order snapshot has no top-level site', async () => {
    const db = await isolatedDatabase();
    try {
      await db.query("SELECT public.save_physical_terminal_setting_with_site('005','Tiberias Park',true,'TIBERIAS_PARK','טבריה')");
      await db.query('INSERT INTO public.orders VALUES ($1,$2)', [order, 'טבריה']);
      await db.query('INSERT INTO public.payment_transactions(id,checkout_snapshot,order_id) VALUES ($1,$2,$3)',
        [payment, JSON.stringify({ source_order: { orderId: order } }), order]);
      await db.query('INSERT INTO public.physical_payment_intents VALUES ($1,$2,$3,$4,$5)',
        [payment, '005', 'TIBERIAS_PARK', JSON.stringify({ source_order: { orderId: order } }), 'reserved']);
      await db.query("UPDATE public.orders SET site='עכו' WHERE id=$1", [order]);
      await expect(db.query('INSERT INTO public.physical_payment_intents VALUES ($1,$2,$3,$4,$5)',
        [payment, '005', 'TIBERIAS_PARK', JSON.stringify({ source_order: { orderId: order } }), 'reserved']))
        .rejects.toThrow(/physical_site_mismatch/);
    } finally { await db.close(); }
  });
});
