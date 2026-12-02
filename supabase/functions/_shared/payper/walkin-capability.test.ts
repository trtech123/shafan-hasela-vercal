import { describe, expect, test } from "vitest";
import { walkinCardAllowed, walkinCashAllowed, walkinCashBroadAllowed, walkinCashCollectionAllowed,
  walkinCashRoute } from "./walkin-capability.ts";
import { noncardCollectionAllowed } from "./noncard.ts";

const actor = "11111111-1111-4111-8111-111111111111";
const ready: Record<string, string> = {
  PAYPER_WALKIN_CONNECTIVITY_VERIFIED: "true",
  PAYPER_WALKIN_ENABLED: "true",
  PAYPER_WALKIN_CASH_ENABLED: "true",
  PAYPER_WALKIN_TEST_ACTOR_ID: actor,
  PAYPER_WALKIN_CASH_DIRECT_ENABLED: "true",
  PAYPER_DIRECT_API_KEY: "key",
  PAYPER_DIRECT_API_USER: "api-user",
};
const enabled = (values: Record<string, string>) =>
  walkinCashAllowed(actor, name => values[name]);

test('walk-in card requires an isolated pilot or verified broad-access gate', () => {
  const card = { ...ready, PAYPER_WALKIN_CARD_ENABLED: 'true' };
  const allowed = (values: Record<string, string>, id = actor) =>
    walkinCardAllowed(id, name => values[name]);
  expect(allowed(card)).toBe(false);
  expect(allowed({ ...card, PAYPER_WALKIN_CONNECTIVITY_VERIFIED: 'false',
    PAYPER_WALKIN_CARD_PILOT_ENABLED: 'true' })).toBe(false);
  expect(allowed({ ...card, PAYPER_WALKIN_CARD_PILOT_ENABLED: 'true' })).toBe(true);
  expect(allowed({ ...card, PAYPER_WALKIN_CARD_PILOT_ENABLED: 'true' },
    '22222222-2222-4222-8222-222222222222')).toBe(false);
  expect(allowed({ ...card, PAYPER_WALKIN_CARD_GENERAL_ACCESS_ENABLED: 'true' })).toBe(false);
  expect(allowed({ ...card, PAYPER_WALKIN_CARD_GENERAL_ACCESS_ENABLED: 'true',
    PAYPER_WALKIN_CUSTOMER_LINK_VERIFIED: 'true' },
    '22222222-2222-4222-8222-222222222222')).toBe(true);
  expect(allowed({ ...card, PAYPER_WALKIN_CARD_PILOT_ENABLED: 'true', PAYPER_DIRECT_API_KEY: '' }))
    .toBe(false);
});

describe("walk-in cash server gate", () => {
  test("allows cash independently of the card switch", () => {
    expect(enabled(ready)).toBe(true);
    expect(enabled({ ...ready, PAYPER_WALKIN_CARD_ENABLED: "false" })).toBe(true);
    expect(enabled({ ...ready, PAYPER_NONCARD_COLLECTION_ENABLED: "false" })).toBe(true);
  });
  test.each([
    "PAYPER_WALKIN_CONNECTIVITY_VERIFIED", "PAYPER_WALKIN_ENABLED", "PAYPER_WALKIN_CASH_ENABLED",
    "PAYPER_DIRECT_API_KEY",
    "PAYPER_DIRECT_API_USER",
    "PAYPER_WALKIN_CASH_DIRECT_ENABLED",
  ])("refuses cash before a sale when %s is missing", name => {
    const config = { ...ready };
    delete config[name];
    expect(enabled(config)).toBe(false);
  });
  test("allows only one expressly selected document route", () => {
    const wrapper = { ...ready, PAYPER_WALKIN_CASH_DIRECT_ENABLED: "false",
      PAYPER_WALKIN_CASH_WRAPPER_ENABLED: "true", PAYPER_DIRECT_API_KEY: "",
      PAYPER_DIRECT_API_USER: "" };
    expect(walkinCashRoute(actor, name => wrapper[name])).toBe("wrapper");
    expect(walkinCashRoute(actor, name => ready[name])).toBe("direct");
    expect(enabled({ ...ready, PAYPER_WALKIN_CASH_WRAPPER_ENABLED: "true" })).toBe(false);
    expect(enabled({ ...ready, PAYPER_DIRECT_API_KEY: "",
      PAYPER_WALKIN_CASH_WRAPPER_ENABLED: "true" })).toBe(false);
    expect(enabled({ ...ready, PAYPER_WALKIN_CASH_DIRECT_ENABLED: "false" })).toBe(false);
  });
  test("honors the selected actor without admitting another cashier", () => {
    expect(enabled({ ...ready, PAYPER_WALKIN_TEST_ACTOR_ID: actor })).toBe(true);
    expect(enabled({ ...ready,
      PAYPER_WALKIN_TEST_ACTOR_ID: "22222222-2222-4222-8222-222222222222" })).toBe(false);
    const noActor = { ...ready };
    delete noActor.PAYPER_WALKIN_TEST_ACTOR_ID;
    expect(enabled(noActor)).toBe(false);
    expect(enabled({ ...ready, PAYPER_WALKIN_TEST_ACTOR_ID: "admin1" })).toBe(false);
  });
  test("verified direct route admits another authorized cashier without a pilot actor", () => {
    const config = { ...ready, PAYPER_WALKIN_CUSTOMER_LINK_VERIFIED: "true",
      PAYPER_WALKIN_CASH_GENERAL_ACCESS_ENABLED: "true" };
    delete config.PAYPER_WALKIN_TEST_ACTOR_ID;
    expect(walkinCashRoute("22222222-2222-4222-8222-222222222222",
      name => config[name])).toBe("direct");
    expect(walkinCashBroadAllowed(name => config[name])).toBe(true);
    expect(walkinCashCollectionAllowed("22222222-2222-4222-8222-222222222222",
      name => config[name])).toBe(true);
  });
  test("customer-link verification alone cannot end the single-actor pilot", () => {
    const config = { ...ready, PAYPER_WALKIN_CUSTOMER_LINK_VERIFIED: "true" };
    expect(walkinCashRoute("22222222-2222-4222-8222-222222222222",
      name => config[name])).toBe(null);
    expect(walkinCashBroadAllowed(name => config[name])).toBe(false);
    expect(walkinCashCollectionAllowed(actor, name => config[name])).toBe(false);
  });
  test("the pilot actor still needs the pilot flag before any cash record", () => {
    expect(walkinCashCollectionAllowed(actor, name => ready[name])).toBe(false);
    const pilot = { ...ready, PAYPER_WALKIN_PILOT_ENABLED: "true" };
    expect(walkinCashCollectionAllowed(actor, name => pilot[name])).toBe(true);
    expect(walkinCashCollectionAllowed("22222222-2222-4222-8222-222222222222",
      name => pilot[name])).toBe(false);
  });
  test("verified route never broadens the unproven wrapper", () => {
    const config = { ...ready, PAYPER_WALKIN_CUSTOMER_LINK_VERIFIED: "true",
      PAYPER_WALKIN_CASH_GENERAL_ACCESS_ENABLED: "true", PAYPER_WALKIN_CASH_DIRECT_ENABLED: "false",
      PAYPER_WALKIN_CASH_WRAPPER_ENABLED: "true" };
    expect(walkinCashRoute("22222222-2222-4222-8222-222222222222",
      name => config[name])).toBe(null);
  });
  test("pilot actor restriction does not block identified cash collection", () => {
    const config = { ...ready, PAYPER_WALKIN_TEST_ACTOR_ID: actor,
      PAYPER_NONCARD_COLLECTION_ENABLED: "true", PAYPER_CASH_DISPATCH_ENABLED: "true" };
    expect(noncardCollectionAllowed("cash", "22222222-2222-4222-8222-222222222222",
      name => config[name])).toBe(true);
  });
});
