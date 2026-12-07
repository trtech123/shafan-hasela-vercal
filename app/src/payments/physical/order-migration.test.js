import { readFileSync } from 'node:fs';
import { describe, expect, test } from 'vitest';

const migration = readFileSync(new URL('../../../../supabase/migrations/202611150002_physical_order_collection.sql', import.meta.url), 'utf8');
const compatibility = readFileSync(new URL('../../../../supabase/migrations/202611150003_physical_order_collection_compat.sql', import.meta.url), 'utf8');
const fullBalance = readFileSync(new URL('../../../../supabase/migrations/202612010001_ct20_order_full_balance.sql', import.meta.url), 'utf8');
const siteGuard = readFileSync(new URL('../../../../supabase/migrations/202612070001_physical_terminal_accounting_site.sql', import.meta.url), 'utf8');

test('new device site is enforced in the database before a physical intent is reserved', () => {
  expect(siteGuard).toMatch(/ADD COLUMN accounting_site text/);
  expect(siteGuard).toMatch(/register_number='004' OR NOT enabled OR accounting_site IS NOT NULL/);
  expect(siteGuard).toMatch(/CREATE TRIGGER .*physical_intent_site/);
  expect(siteGuard).toMatch(/NEW\.checkout_snapshot->>'site'/);
  expect(siteGuard).toMatch(/SELECT o\.site INTO payment_site FROM public\.orders/);
  expect(siteGuard).toMatch(/NEW\.workstation_code/);
  expect(siteGuard).toMatch(/NEW\.register_number/);
  expect(siteGuard).toMatch(/IF NEW\.register_number='004' THEN RETURN NEW/);
  expect(siteGuard).toMatch(/physical_site_mismatch/);
  expect(siteGuard).toMatch(/auth\.uid\(\).*public\.is_admin\(\)/s);
});

describe('CT20 existing-order full-balance guard', () => {
  test('rechecks the locked live order and ledger balance for every actor', () => {
    expect(fullBalance).toMatch(/FROM public\.orders WHERE id=p_order_id FOR UPDATE/);
    expect(fullBalance).toMatch(/paid:=paid\+legacy_paid; balance:=o\.total_price-paid/);
    expect(fullBalance).toMatch(/IF balance<=0 OR amount<>balance/);
    expect(fullBalance).not.toMatch(/role::text<>'admin'|role::text='cashier'/);
  });
  test('keeps request-key recovery and restricts the change to order reservation', () => {
    expect(fullBalance).toMatch(/IF FOUND THEN[\s\S]*?physical_request_conflict[\s\S]*?RETURN jsonb_build_object/);
    expect(fullBalance).toMatch(/CREATE OR REPLACE FUNCTION public\.reserve_physical_order_payment/);
    expect(fullBalance).not.toMatch(/CREATE OR REPLACE FUNCTION public\.reserve_physical_payment/);
    expect(fullBalance).not.toMatch(/UPDATE public\.(orders|payment_transactions|sales)/);
  });
});

describe('physical order collection migration contract', () => {
  test('locks the saved order and checks its ledger balance before J4 reservation', () => {
    expect(migration).toMatch(/CREATE FUNCTION public\.reserve_physical_order_payment/);
    expect(migration).toMatch(/FROM public\.orders WHERE id=p_order_id FOR UPDATE/);
    expect(migration).toMatch(/p_amount_minor::numeric\/100>balance/);
    expect(migration).toMatch(/INSERT INTO public\.payment_transactions\([\s\S]*?order_id/);
  });
  test('links the verified sale and blocked document to the existing order', () => {
    expect(migration).toMatch(/CREATE OR REPLACE FUNCTION public\.finalize_physical_payment/);
    expect(migration).toMatch(/SET payment_status=CASE WHEN/);
    expect(migration).toMatch(/VALUES\(NEW\.id,NEW\.order_id,NEW\.sale_id,'source_blocked'/);
    expect(migration).not.toMatch(/CreatePayperInvoice|DebitRegularType/);
  });
  test('allows only a correlated physical reservation past the hosted partial guard', () => {
    expect(migration).toMatch(/CREATE OR REPLACE FUNCTION public\.guard_hosted_after_noncard_partial/);
    expect(migration).toMatch(/NEW\.idempotency_key='physical-'\|\|NEW\.id::text/);
    expect(migration).toMatch(/NEW\.checkout_snapshot->'source_order'->>'orderId'=NEW\.order_id::text/);
  });
  test('blocks ambiguous legacy links and settled order statuses', () => {
    expect(migration).toMatch(/s\.linked_order_info->>'order_number'=o\.order_number/);
    expect(migration).toMatch(/t\.checkout_snapshot->'linked_order_info'->>'order_number'=o\.order_number/);
    expect(migration).toMatch(/o\.payment_status NOT IN \('לא שולם','שולם חלקית'\)/);
  });
  test('blocks a terminal request when an order has an existing accounting document', () => {
    expect(migration).toMatch(/physical_order_document_review_required/);
    expect(migration).toMatch(/FROM public\.accounting_documents doc/);
    expect(migration).toMatch(/l\.state IN \('dispatch_reserved','reconciliation_required'\)/);
  });
  test('matches an already issued physical document after verified approval', () => {
    expect(migration).toMatch(/CREATE OR REPLACE FUNCTION public\.record_physical_payper_manual_document/);
    expect(migration).toMatch(/p_issued_at < p\.created_at/);
    expect(migration).toMatch(/i\.provider_transaction_id IS DISTINCT FROM p\.provider_transaction_id/);
    expect(migration).toMatch(/'providerIssuedAutomatically',true/);
    expect(migration).not.toMatch(/p_issued_at < p\.verified_at/);
  });
  test('compatibility migration retains the exact physical reservation guard', () => {
    expect(compatibility).toMatch(/NEW\.idempotency_key='physical-'\|\|NEW\.id::text/);
    expect(compatibility).toMatch(/NEW\.checkout_snapshot->'source_order'->>'orderId'=NEW\.order_id::text/);
    expect(compatibility).toMatch(/\) IS NOT TRUE/);
  });
});
