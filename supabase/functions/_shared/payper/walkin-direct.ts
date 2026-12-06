/** Payper's native API, separate from Pelecard's CreatePayperInvoice wrapper. */
export const WALKIN_PAYPER_URL = "https://app.payper.co.il/api/generate_invoice_receipt";

type Item = { name: string; qty: number; customPrice: number };
export type WalkinSource = { method: "card" | "cash"; paymentId: string; saleId: string; receiptNumber: string;
  amountMinor: number; paidDate: string; approvalId: string; items: Item[];
  discount: unknown; vatApplicable: boolean };
type Config = { apiKey: string; apiUser: string; customerSystemId: number };

const safeText = (value: unknown, max = 200): value is string =>
  typeof value === "string" && value.trim() === value && value.length > 0 && value.length <= max
  && !/[\x00-\x1f\x7f]/.test(value);
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const minor = (value: number): number => {
  const cents = Math.round(value * 100);
  if (!Number.isSafeInteger(cents) || cents <= 0 || Math.abs(value * 100 - cents) > 1e-7)
    throw new Error("walkin_items_invalid");
  return cents;
};
const money = (cents: number) => cents / 100;
const date = (value: string) => {
  const parsed = new Date(`${value}T00:00:00Z`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || Number.isNaN(parsed.getTime()) ||
    parsed.toISOString().slice(0, 10) !== value)
    throw new Error("walkin_payment_unverified");
  return `${value.slice(8, 10)}-${value.slice(5, 7)}-${value.slice(0, 4)}`;
};

export function buildWalkinInvoiceReceipt(source: WalkinSource, config: Config) {
  if (!Number.isSafeInteger(config.customerSystemId) || config.customerSystemId <= 0)
    throw new Error("walkin_customer_unconfigured");
  if (!safeText(config.apiUser, 320)) throw new Error("walkin_api_unconfigured");
  if (!uuid.test(source.paymentId) || !uuid.test(source.saleId)
    || !safeText(source.receiptNumber, 100) || !["card", "cash"].includes(source.method)
    || (source.method === "card" && !safeText(source.approvalId, 100))
    || (source.method === "cash" && source.approvalId !== "")
    || !Number.isSafeInteger(source.amountMinor) || source.amountMinor <= 0)
    throw new Error("walkin_payment_unverified");
  if (source.vatApplicable !== true) throw new Error("walkin_vat_review_required");
  if (!Array.isArray(source.items) || source.items.length < 1 || source.items.length > 100)
    throw new Error("walkin_items_invalid");
  let subtotal = 0;
  let invoiceLines = source.items.map(item => {
    if (!safeText(item.name) || !Number.isSafeInteger(item.qty) || item.qty < 1 || item.qty > 1000)
      throw new Error("walkin_items_invalid");
    const priceMinor = minor(item.customPrice);
    subtotal += priceMinor * item.qty;
    if (!Number.isSafeInteger(subtotal)) throw new Error("walkin_items_invalid");
    return { description: item.name, quantity: item.qty, price_per_unit: money(priceMinor), include_vat: true };
  });
  if (source.discount != null) {
    const discount = source.discount as Record<string, unknown>;
    if (!discount || typeof discount !== "object" || Array.isArray(discount)
      || !["fixed", "percentage"].includes(String(discount.mode))
      || !Number.isFinite(discount.value) || Number(discount.value) <= 0
      || minor(Number(discount.original_total)) !== subtotal
      || minor(Number(discount.final_total)) !== source.amountMinor)
      throw new Error("walkin_amount_mismatch");
    const deduction = discount.mode === "fixed" ? minor(Number(discount.value))
      : Math.round(subtotal * Number(discount.value) / 100);
    if (subtotal - deduction !== source.amountMinor) throw new Error("walkin_amount_mismatch");
    const description = source.items.map(item => item.name).join(", ");
    if (!safeText(description)) throw new Error("walkin_items_invalid");
    invoiceLines = [{ description, quantity: 1, price_per_unit: money(source.amountMinor), include_vat: true }];
  } else if (subtotal !== source.amountMinor) throw new Error("walkin_amount_mismatch");
  return { api_user: config.apiUser, customer_system_id: config.customerSystemId,
    order_id: source.saleId, document_subject: source.receiptNumber, document_lang: "hb",
    document_no_vat: false, document_rounded: false, send_by_mail: false,
    invoice_lines: invoiceLines, receipt_lines: source.method === "cash"
      ? [{ payment_type: "Cash", date: date(source.paidDate), amount: money(source.amountMinor) }]
      : [{ payment_type: "Cc", date: date(source.paidDate), amount: money(source.amountMinor),
        proof_number: source.approvalId }] };
}

function officialUrl(value: unknown): value is string {
  if (typeof value !== "string") return false;
  try {
    const url = new URL(value);
    return url.protocol === "https:" && url.hostname === "app.payper.co.il"
      && !url.username && !url.password && !url.port && !url.hash
      && /^\/public\/invoice_show\/[1-9][0-9]*$/.test(url.pathname);
  } catch { return false; }
}

export type WalkinOutcome = { state: "succeeded"; documentNumber: string;
  documentSystemId: number; documentUrl: string; automaticRetryAllowed: false }
  | { state: "reconciliation_required"; safeCode: string; automaticRetryAllowed: false };

/** Caller must durably claim this payment once before invoking the provider. */
export async function dispatchWalkinInvoiceReceipt(body: ReturnType<typeof buildWalkinInvoiceReceipt>,
  options: Config & { reservationId: string; enabled: boolean; fetcher?: typeof fetch }): Promise<WalkinOutcome> {
  if (!options.enabled) throw new Error("walkin_dispatch_disabled");
  if (!safeText(options.reservationId, 100)) throw new Error("walkin_reservation_required");
  if (!safeText(options.apiKey, 200) || !safeText(options.apiUser, 320)
    || body.customer_system_id !== options.customerSystemId || body.api_user !== options.apiUser)
    throw new Error("walkin_api_unconfigured");
  try {
    const response = await (options.fetcher ?? fetch)(WALKIN_PAYPER_URL, { method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json", API_KEY: options.apiKey },
      body: JSON.stringify(body), redirect: "error", signal: AbortSignal.timeout(15_000) });
    const raw = await response.text();
    if (raw.length > 65_536) throw new Error("walkin_response_too_large");
    const result = JSON.parse(raw) as Record<string, unknown>;
    if (response.ok && String(result.result) === "200"
      && typeof result.document_id === "string" && /^[0-9]+(?:-[0-9]+)?$/.test(result.document_id)
      && Number.isSafeInteger(result.document_system_id) && Number(result.document_system_id) > 0
      && officialUrl(result.document_link))
      return { state: "succeeded", documentNumber: result.document_id,
        documentSystemId: result.document_system_id as number, documentUrl: result.document_link,
        automaticRetryAllowed: false };
    const providerCode = typeof result.result === "string" || typeof result.result === "number"
      ? String(result.result) : "";
    const safeCode = !response.ok || providerCode !== "200"
      ? `payper_direct_http_${response.status}_result_${/^[0-9]{1,6}$/.test(providerCode) ? providerCode : "other"}`
      : typeof result.document_id !== "string" || !/^[0-9]+(?:-[0-9]+)?$/.test(result.document_id)
      ? `payper_direct_http_${response.status}_invalid_document_number`
      : !Number.isSafeInteger(result.document_system_id) || Number(result.document_system_id) <= 0
      ? `payper_direct_http_${response.status}_invalid_document_system_id`
      : `payper_direct_http_${response.status}_invalid_document_url`;
    return { state: "reconciliation_required", safeCode,
      automaticRetryAllowed: false };
  } catch {
    return { state: "reconciliation_required", safeCode: "payper_direct_transport_uncertain",
      automaticRetryAllowed: false };
  }
}
