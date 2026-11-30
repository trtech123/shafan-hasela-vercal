import type { PayperDispatchOutcome } from "./outcome.ts";

/** The wrapper's printed number differs from the Payper URL's system ID. */
export function walkinWrapperOutcome(outcome: PayperDispatchOutcome) {
  if (outcome.state === "succeeded") {
    try {
      const url = new URL(outcome.documentUrl);
      const systemId = Number(url.pathname.split("/").at(-1));
      if (url.protocol === "https:" && ["app.payper.co.il", "payper.co.il"].includes(url.hostname)
        && !url.username && !url.password && !url.port && !url.hash
        && /^\/(?:app\/)?public\/invoice_show\/[1-9][0-9]*$/.test(url.pathname)
        && Number.isSafeInteger(systemId) && systemId > 0)
        return { state: "succeeded" as const, documentNumber: outcome.documentNumber,
          documentSystemId: systemId, documentUrl: outcome.documentUrl, code: null };
    } catch { /* An issued document with missing evidence needs reconciliation. */ }
  }
  return { state: "reconciliation_required" as const, documentNumber: null,
    documentSystemId: null, documentUrl: null,
    code: outcome.state === "reconciliation_required" ? outcome.safeCode ?? "provider_response_uncertain"
      : "provider_response_uncertain" };
}
