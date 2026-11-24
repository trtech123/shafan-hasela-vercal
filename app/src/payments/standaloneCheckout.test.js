import { describe, expect, test } from 'vitest';
import { clearStandaloneCheckoutPointer, standaloneCheckoutRequestKey,
  standalonePendingKeyForActor } from './standaloneCheckout';

const actor = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const first = '11111111-1111-4111-8111-111111111111';
const next = '22222222-2222-4222-8222-222222222222';
const cart = { lines: [{ kind: 'product', id: first, qty: 1 }], discount: null };

describe('one checkout identity across standalone tenders', () => {
  test('recovers the same key for cash, hosted, or physical after refresh', () => {
    const saved = JSON.stringify({ actorId: actor, cart: JSON.stringify(cart), requestKey: first });
    expect(standaloneCheckoutRequestKey(actor, cart, saved, null, () => next)).toBe(first);
    expect(standaloneCheckoutRequestKey(actor, cart, null, saved, () => next)).toBe(first);
  });

  test('an explicitly different cart receives a new key', () => {
    const saved = JSON.stringify({ actorId: actor, cart: JSON.stringify(cart), requestKey: first });
    const other = { ...cart, lines: [{ ...cart.lines[0], qty: 2 }] };
    expect(standaloneCheckoutRequestKey(actor, other, saved, null, () => next)).toBe(next);
  });

  test('another cashier cannot inherit the old key', () => {
    const saved = JSON.stringify({ actorId: actor, cart: JSON.stringify(cart), requestKey: first });
    expect(standaloneCheckoutRequestKey(next, cart, saved, null, () => next)).toBe(next);
    expect(standalonePendingKeyForActor(actor)).toContain(actor);
  });

  test('an old result cannot clear a newer checkout pointer', () => {
    const values = new Map();
    const storage = { getItem: key => values.get(key) ?? null,
      removeItem: key => values.delete(key) };
    const pointer = standalonePendingKeyForActor(actor);
    values.set(pointer, JSON.stringify({ actorId: actor, cart: JSON.stringify(cart),
      requestKey: next }));
    clearStandaloneCheckoutPointer(storage, actor, first);
    expect(values.has(pointer)).toBe(true);
    clearStandaloneCheckoutPointer(storage, actor, next);
    expect(values.has(pointer)).toBe(false);
  });
});
