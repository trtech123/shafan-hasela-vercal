import { describe, expect, test } from "vitest";
import { walkinCashAllowed } from "./walkin-capability.ts";

const actor = "11111111-1111-4111-8111-111111111111";
const ready: Record<string, string> = {
  PAYPER_WALKIN_ENABLED: "true",
  PAYPER_WALKIN_CASH_ENABLED: "true",
  PAYPER_DIRECT_API_KEY: "key",
  PAYPER_DIRECT_API_USER: "api-user",
};
const enabled = (values: Record<string, string>) =>
  walkinCashAllowed(actor, name => values[name]);

describe("walk-in cash server gate", () => {
  test("allows cash independently of the card switch", () => {
    expect(enabled(ready)).toBe(true);
    expect(enabled({ ...ready, PAYPER_WALKIN_CARD_ENABLED: "false" })).toBe(true);
    expect(enabled({ ...ready, PAYPER_NONCARD_COLLECTION_ENABLED: "false" })).toBe(true);
  });
  test.each([
    "PAYPER_WALKIN_ENABLED", "PAYPER_WALKIN_CASH_ENABLED",
    "PAYPER_DIRECT_API_KEY",
    "PAYPER_DIRECT_API_USER",
  ])("refuses cash before a sale when %s is missing", name => {
    const config = { ...ready };
    delete config[name];
    expect(enabled(config)).toBe(false);
  });
  test("honors the selected actor without admitting another cashier", () => {
    expect(enabled({ ...ready, PAYPER_NONCARD_TEST_ACTOR_ID: actor })).toBe(true);
    expect(enabled({ ...ready,
      PAYPER_NONCARD_TEST_ACTOR_ID: "22222222-2222-4222-8222-222222222222" })).toBe(false);
  });
});
