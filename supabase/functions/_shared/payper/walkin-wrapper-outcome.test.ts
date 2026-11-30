import { describe, expect, it } from "vitest";
import { walkinWrapperOutcome } from "./walkin-wrapper-outcome.ts";

describe("walk-in wrapper accounting evidence", () => {
  it("keeps printed number and Payper system ID distinct", () => {
    expect(walkinWrapperOutcome({ state: "succeeded", documentNumber: "200005",
      documentUrl: "https://app.payper.co.il/public/invoice_show/3634323?ak=opaqueproviderkey123",
      automaticRetryAllowed: false })).toMatchObject({ state: "succeeded",
      documentNumber: "200005", documentSystemId: 3634323 });
  });
  it("holds a success response with an unsupported document URL", () => {
    expect(walkinWrapperOutcome({ state: "succeeded", documentNumber: "200005",
      documentUrl: "https://elsewhere.example/public/invoice_show/3634323",
      automaticRetryAllowed: false })).toMatchObject({ state: "reconciliation_required",
      documentNumber: null, code: "provider_response_uncertain" });
  });
  it("accepts the documented alternate Payper public link", () => {
    expect(walkinWrapperOutcome({ state: "succeeded", documentNumber: "200005",
      documentUrl: "https://payper.co.il/app/public/invoice_show/3634323",
      automaticRetryAllowed: false })).toMatchObject({ state: "succeeded",
      documentSystemId: 3634323 });
  });
  it("preserves safe failure code without an automatic retry", () => {
    expect(walkinWrapperOutcome({ state: "reconciliation_required", safeCode: "provider_http_error",
      automaticRetryAllowed: false })).toMatchObject({ state: "reconciliation_required",
      code: "provider_http_error" });
  });
});
