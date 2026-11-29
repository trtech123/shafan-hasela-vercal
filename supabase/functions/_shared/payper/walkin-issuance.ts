import { buildWalkinInvoiceReceipt, dispatchWalkinInvoiceReceipt,
  type WalkinOutcome, type WalkinSource } from "./walkin-direct.ts";

type Frozen = WalkinSource & { customerSystemId: number; pelecardTransactionId: string };
type Config = { apiKey: string; apiUser: string; customerSystemId: number };

/** The existing Payper ledger enforces one dispatch reservation per payment. */
export async function issueWalkinDocument(paymentId: string, deps: {
  freeze(id: string): Promise<Frozen>;
  lookup(hostedId: string, amountMinor: number): Promise<string>;
  reserve(id: string, recordId: string): Promise<string>;
  dispatch(body: ReturnType<typeof buildWalkinInvoiceReceipt>, options: Config & {
    reservationId: string; enabled: boolean }): Promise<WalkinOutcome>;
  record(id: string, outcome: WalkinOutcome): Promise<void>;
  config: Config;
}): Promise<WalkinOutcome> {
  const facts = await deps.freeze(paymentId);
  if (!facts || facts.method !== "card" || facts.paymentId !== paymentId ||
    facts.customerSystemId !== deps.config.customerSystemId)
    throw new Error("walkin_customer_mismatch");
  const body = buildWalkinInvoiceReceipt(facts, deps.config);
  const recordId = await deps.lookup(facts.pelecardTransactionId, facts.amountMinor);
  const reservationId = await deps.reserve(paymentId, recordId);
  let outcome: WalkinOutcome;
  try {
    outcome = await deps.dispatch(body, { ...deps.config, reservationId, enabled: true });
  } catch {
    outcome = { state: "reconciliation_required", safeCode: "payper_direct_transport_uncertain",
      automaticRetryAllowed: false };
  }
  await deps.record(paymentId, outcome);
  return outcome;
}

export { dispatchWalkinInvoiceReceipt };
