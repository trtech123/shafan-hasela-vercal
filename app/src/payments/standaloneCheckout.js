import { validOrderId } from './orderPayments';

export const standalonePendingKeyForActor = actorId => validOrderId(actorId)
  ? `shafan.standaloneCheckout.v1.${actorId}` : null;

export function standaloneCheckoutRequestKey(actorId, cart, savedRaw, legacyRaw,
  create = () => crypto.randomUUID()) {
  if (!validOrderId(actorId)) return null;
  const identity = JSON.stringify(cart);
  for (const raw of [savedRaw, legacyRaw]) {
    try {
      const saved = JSON.parse(raw || 'null');
      if (saved?.actorId === actorId && saved.cart === identity &&
        validOrderId(saved.requestKey)) return saved.requestKey;
    } catch { /* A stale pointer cannot identify this checkout. */ }
  }
  return create();
}

export function clearStandaloneCheckoutPointer(storage, actorId, requestKey) {
  const pointer = standalonePendingKeyForActor(actorId);
  if (!pointer || !validOrderId(requestKey)) return;
  try {
    if (JSON.parse(storage.getItem(pointer) || 'null')?.requestKey === requestKey)
      storage.removeItem(pointer);
  } catch { /* Keep an invalid pointer for operator inspection. */ }
}
