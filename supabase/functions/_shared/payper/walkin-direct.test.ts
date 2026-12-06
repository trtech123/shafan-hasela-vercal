import { describe, expect, it, vi } from "vitest";
import { buildWalkinInvoiceReceipt, dispatchWalkinInvoiceReceipt } from "./walkin-direct.ts";

const source = () => ({ method: "card" as const, paymentId: "11111111-1111-4111-8111-111111111111",
  saleId: "22222222-2222-4222-8222-222222222222", receiptNumber: "RCP-42",
  amountMinor: 11800, paidDate: "2026-11-29", approvalId: "123456",
  items: [{ name: "שתייה", qty: 2, customPrice: 59 }], discount: null,
  vatApplicable: true });
const config = { apiKey: "private-test-key", apiUser: "api@example.test", customerSystemId: 244923 };

describe("direct Payper walk-in invoice-receipt", () => {
  it("uses only an existing Payper customer and frozen paid sale; no shopper identity or mail", () => {
    const body = buildWalkinInvoiceReceipt(source(), config);
    expect(body).toMatchObject({ api_user: config.apiUser, customer_system_id: 244923,
      order_id: source().saleId, send_by_mail: false, document_no_vat: false,
      invoice_lines: [{ description: "שתייה", quantity: 2, price_per_unit: 59, include_vat: true }],
      receipt_lines: [{ payment_type: "Cc", amount: 118, date: "29-11-2026", proof_number: "123456" }] });
    expect(JSON.stringify(body)).not.toMatch(/customer_(?:name|mail|unique_id|mobile)/);
  });
  it("uses a single discounted gross line only when the frozen total matches", () => {
    const discounted = { ...source(), amountMinor: 10800, discount: { mode: "fixed", value: 10,
      original_total: 118, final_total: 108 } };
    expect(buildWalkinInvoiceReceipt(discounted, config).invoice_lines).toEqual([
      { description: "שתייה", quantity: 1, price_per_unit: 108, include_vat: true }]);
    expect(() => buildWalkinInvoiceReceipt({ ...discounted, amountMinor: 10799 }, config))
      .toThrow("walkin_amount_mismatch");
  });
  it("records a received cash amount without any card proof or buyer details", () => {
    const cash = buildWalkinInvoiceReceipt({ ...source(), method: 'cash', approvalId: '' }, config);
    expect(cash.receipt_lines).toEqual([{ payment_type: 'Cash', amount: 118, date: '29-11-2026' }]);
  });
  it("rejects an unverified payment, invalid catalog, missing configured customer or VAT ambiguity", () => {
    expect(() => buildWalkinInvoiceReceipt({ ...source(), approvalId: "" }, config))
      .toThrow("walkin_payment_unverified");
    expect(() => buildWalkinInvoiceReceipt({ ...source(), items: [] }, config))
      .toThrow("walkin_items_invalid");
    expect(() => buildWalkinInvoiceReceipt(source(), { ...config, customerSystemId: 0 }))
      .toThrow("walkin_customer_unconfigured");
    expect(() => buildWalkinInvoiceReceipt({ ...source(), vatApplicable: false }, config))
      .toThrow("walkin_vat_review_required");
  });
  it("requires a durable reservation before POST, returns official evidence and never mails", async () => {
    const fetcher = vi.fn(async () => new Response(JSON.stringify({ result: "200", document_id: "200123",
      document_system_id: 3650001, document_link: "https://app.payper.co.il/public/invoice_show/3650001?ak=opaque" }), { status: 200 }));
    const outcome = await dispatchWalkinInvoiceReceipt(buildWalkinInvoiceReceipt(source(), config),
      { ...config, reservationId: "reserved", enabled: true, fetcher });
    expect(outcome).toMatchObject({ state: "succeeded", documentNumber: "200123",
      documentSystemId: 3650001, automaticRetryAllowed: false });
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(fetcher.mock.calls[0][0]).toBe("https://app.payper.co.il/api/generate_invoice_receipt");
    expect(fetcher.mock.calls[0][1].headers.API_KEY).toBe(config.apiKey);
  });
  it("holds ambiguous, malformed and failed provider responses without a second POST", async () => {
    const body = buildWalkinInvoiceReceipt(source(), config);
    const fetcher = vi.fn(async () => new Response(JSON.stringify({ result: "147", description: "duplicate" }), { status: 400 }));
    const outcome = await dispatchWalkinInvoiceReceipt(body,
      { ...config, reservationId: "reserved", enabled: true, fetcher });
    expect(outcome).toMatchObject({ state: "reconciliation_required",
      safeCode: "payper_direct_http_400_result_147", automaticRetryAllowed: false });
    expect(JSON.stringify(outcome)).not.toContain("duplicate");
    expect(fetcher).toHaveBeenCalledTimes(1);
    await expect(dispatchWalkinInvoiceReceipt(body,
      { ...config, reservationId: "", enabled: true, fetcher })).rejects.toThrow("walkin_reservation_required");
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
  it("keeps malformed success evidence as a safe diagnostic without leaking the response", async () => {
    const body = buildWalkinInvoiceReceipt(source(), config);
    const fetcher = vi.fn(async () => new Response(JSON.stringify({ result: "200", document_id: "200123",
      document_system_id: 3650001, document_link: "https://evil.example/secret?key=private" }),
    { status: 200 }));
    const outcome = await dispatchWalkinInvoiceReceipt(body,
      { ...config, reservationId: "reserved", enabled: true, fetcher });
    expect(outcome).toEqual({ state: "reconciliation_required",
      safeCode: "payper_direct_http_200_invalid_document_url", automaticRetryAllowed: false });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
  it("never records untrusted provider error text", async () => {
    const body = buildWalkinInvoiceReceipt(source(), config);
    const fetcher = vi.fn(async () => new Response(JSON.stringify({ result: "key=private", detail: "customer PII" }),
      { status: 403 }));
    const outcome = await dispatchWalkinInvoiceReceipt(body,
      { ...config, reservationId: "reserved", enabled: true, fetcher });
    expect(outcome).toEqual({ state: "reconciliation_required",
      safeCode: "payper_direct_http_403_result_other", automaticRetryAllowed: false });
  });
});
