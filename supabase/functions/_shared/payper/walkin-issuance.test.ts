import { describe, expect, it, vi } from "vitest";
import { issueWalkinDocument } from "./walkin-issuance.ts";

const paymentId = "11111111-1111-4111-8111-111111111111";
const facts = { method: "card" as const, paymentId, saleId: "22222222-2222-4222-8222-222222222222",
  receiptNumber: "RCP-42", amountMinor: 100, paidDate: "2026-11-29", approvalId: "123456",
  items: [{ name: "מים", qty: 1, customPrice: 1 }], discount: null, vatApplicable: true,
  customerSystemId: 244923, pelecardTransactionId: "hosted-123" };
function setup() {
  const freeze = vi.fn(async () => facts);
  const lookup = vi.fn(async () => "987654321");
  const reserve = vi.fn(async () => "reservation-1");
  const dispatch = vi.fn(async () => ({ state: "succeeded" as const, documentNumber: "200123",
    documentSystemId: 3650001,
    documentUrl: "https://app.payper.co.il/public/invoice_show/3650001",
    automaticRetryAllowed: false as const }));
  const record = vi.fn(async () => {});
  const deps = { freeze, lookup, reserve, dispatch, record,
    config: { apiKey: "test-private-key", apiUser: "test@example.org", customerSystemId: 244923 } };
  return { deps, freeze, lookup, reserve, dispatch, record };
}
describe("walk-in document one-shot orchestration", () => {
  it("freezes verified sale facts, looks up Pelecard record, claims once, then POSTs", async () => {
    const s = setup();
    await issueWalkinDocument(paymentId, s.deps);
    expect(s.freeze).toHaveBeenCalledExactlyOnceWith(paymentId);
    expect(s.lookup).toHaveBeenCalledExactlyOnceWith("hosted-123", 100);
    expect(s.reserve).toHaveBeenCalledExactlyOnceWith(paymentId, "987654321");
    expect(s.dispatch).toHaveBeenCalledTimes(1);
    expect(s.record).toHaveBeenCalledTimes(1);
    expect(s.reserve.mock.invocationCallOrder[0]).toBeLessThan(s.dispatch.mock.invocationCallOrder[0]);
  });
  it("never POSTs if the DB claim fails or customer ID differs", async () => {
    const s = setup();s.reserve.mockRejectedValueOnce(new Error("already_reserved"));
    await expect(issueWalkinDocument(paymentId, s.deps)).rejects.toThrow("already_reserved");
    expect(s.dispatch).not.toHaveBeenCalled();
    s.freeze.mockResolvedValueOnce({ ...facts, customerSystemId: 999 });
    await expect(issueWalkinDocument(paymentId, s.deps)).rejects.toThrow("walkin_customer_mismatch");
    expect(s.dispatch).not.toHaveBeenCalled();
  });
  it("records uncertainty and never issues a second document after provider failure", async () => {
    const s = setup();s.dispatch.mockResolvedValueOnce({ state: "reconciliation_required",
      safeCode: "payper_direct_transport_uncertain", automaticRetryAllowed: false });
    await issueWalkinDocument(paymentId, s.deps);
    expect(s.record).toHaveBeenCalledWith(paymentId, expect.objectContaining({
      state: "reconciliation_required", automaticRetryAllowed: false }));
  });
});
