import { describe, expect, it } from "vitest";
import { pilotCashAllowed, pilotCashRequestKey, pilotCashSaleMatches } from "./walkin-pilot.ts";

const actor = "11111111-1111-4111-8111-111111111111";
const product = { id: "22222222-2222-4222-8222-222222222222", name: "טרופית",
  price: 4, site: "פודטראק", status: "פעיל" };
const sale = { method: "cash", orderId: null, amountMinor: 100, site: "פודטראק",
  billing: { kind: "walkin" }, documentType: "invoice-receipt", referenceDocumentId: null,
  lines: [{ kind: "product", id: product.id, qty: 1 }],
  discount: { type: "הנחה כללית", mode: "fixed", value: 3 } };
const config = { PAYPER_WALKIN_PILOT_ENABLED: "true", PAYPER_WALKIN_TEST_ACTOR_ID: actor };

describe("one-shot general-customer cash pilot", () => {
  it("requires the verified auth subject and an explicit server switch", () => {
    expect(pilotCashAllowed(actor, name => config[name as keyof typeof config])).toBe(true);
    expect(pilotCashAllowed("33333333-3333-4333-8333-333333333333",
      name => config[name as keyof typeof config])).toBe(false);
    expect(pilotCashAllowed(actor, () => undefined)).toBe(false);
    expect(pilotCashAllowed(actor, name => name === "PAYPER_WALKIN_TEST_ACTOR_ID" ? "admin1" : "true"))
      .toBe(false);
  });
  it("accepts only one active Tropit at Foodtruck, ₪4 less a fixed ₪3 discount", () => {
    expect(pilotCashSaleMatches(sale, product)).toBe(true);
    for (const changed of [
      { ...sale, amountMinor: 101 }, { ...sale, site: "עכו" },
      { ...sale, lines: [{ ...sale.lines[0], qty: 2 }] },
      { ...sale, discount: { ...sale.discount, value: 2 } },
      { ...sale, discount: { ...sale.discount, mode: "percentage" } },
      { ...sale, billing: { kind: "person" } },
      { ...sale, orderId: product.id }, { ...sale, method: "check" },
    ]) expect(pilotCashSaleMatches(changed, product)).toBe(false);
    for (const changed of [
      { ...product, price: 3.99 }, { ...product, site: "עכו" },
      { ...product, name: "אחר" }, { ...product, status: "לא פעיל" },
    ]) expect(pilotCashSaleMatches(sale, changed)).toBe(false);
  });
  it("uses a single server-owned idempotency key across browser retry keys", () => {
    expect(pilotCashRequestKey()).toMatch(/^[0-9a-f-]{36}$/);
    expect(pilotCashRequestKey()).toBe(pilotCashRequestKey());
    expect(pilotCashRequestKey()).not.toBe("44444444-4444-4444-8444-444444444444");
  });
});
