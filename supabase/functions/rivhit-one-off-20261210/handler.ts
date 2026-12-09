import {
  type ClaimedJournal,
  sameEntry,
} from "../_shared/rivhit-journal/processor.ts";
import type { RivhitJournalReportRow } from "../_shared/rivhit/types.ts";

export const ENTRY_ID = "2ffe6e64-c46e-4393-b4ef-931a2c6d9dd6";
export const BATCH_ID = "c4a9a83f-b71c-4536-9e18-93417abdc208";
const PROVIDER_REFERENCES = {
  reference1: "200010",
  reference2: "RCP-1052",
  request_reference: "SF200010",
};
const REPORT_DATES = [
  "03122026",
  "04122026",
  "05122026",
  "06122026",
  "07122026",
  "08122026",
  "09122026",
  "10122026",
];

export type RunResult =
  | "verified"
  | "existing_match"
  | "preflight_blocked"
  | "uncertain"
  | "reconciliation_required"
  | "failed";

export interface OneOffDependencies {
  now(): Date;
  verifySecret(secret: string): Promise<boolean>;
  configured(): boolean;
  runState(): Promise<string | null>;
  entry(): Promise<ClaimedJournal | null>;
  reports(date: string): Promise<RivhitJournalReportRow[]>;
  claim(): Promise<boolean>;
  process(): Promise<string>;
  finish(result: RunResult, detail: string): Promise<boolean>;
}

export function withinRunWindow(now: Date): boolean {
  const local = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Jerusalem",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(now);
  const get = (type: string) => local.find((part) => part.type === type)?.value;
  return `${get("year")}-${get("month")}-${get("day")}` === "2026-12-10" &&
    `${get("hour")}:${get("minute")}` >= "23:00" &&
    `${get("hour")}:${get("minute")}` < "23:20";
}

function json(status: number, body: Record<string, unknown>): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json",
      "Cache-Control": "no-store",
    },
  });
}

function exactEntry(claim: ClaimedJournal | null): claim is ClaimedJournal {
  const d = claim?.draft;
  return claim?.id === ENTRY_ID && claim.expectedVat === 0.15 &&
    d?.request_reference === `shafan:daily:${BATCH_ID}` &&
    d.reference1 === BATCH_ID && d.reference2 === `SF-${BATCH_ID}` &&
    d.reference_date === "03122026" && d.amount === 1 &&
    d.sort_code === 107 && d.customer_id_debit === 51929 &&
    d.customer_id_credit === 51932;
}

export function shortReferenceDraft(claim: ClaimedJournal) {
  if (!exactEntry(claim)) throw new Error("one_off_entry_mismatch");
  return { ...claim.draft, ...PROVIDER_REFERENCES };
}

function overlapping(
  rows: RivhitJournalReportRow[],
  claim: ClaimedJournal,
): boolean {
  const d = claim.draft;
  const references = [d.reference1, d.reference2,
    PROVIDER_REFERENCES.reference1, PROVIDER_REFERENCES.reference2];
  return rows.some((row) =>
    references.includes(row.reference1?.trim() ?? "") ||
    references.includes(row.reference2?.trim() ?? "") ||
    (row.sort_code === d.sort_code &&
      row.debit_customer_id === d.customer_id_debit &&
      row.credit_customer_id === d.customer_id_credit &&
      Math.abs(Math.round(row.total_amount * 100)) === 100)
  );
}

export function createOneOffHandler(deps: OneOffDependencies) {
  return async (request: Request): Promise<Response> => {
    if (request.method !== "POST") {
      return json(405, { error: "method_not_allowed" });
    }
    const secret = request.headers.get("x-rivhit-one-off-secret") ?? "";
    if (
      secret.length < 32 || secret.length > 256 ||
      !await deps.verifySecret(secret)
    ) {
      return json(401, { error: "authentication_required" });
    }
    let body: unknown;
    try {
      body = await request.json();
    } catch {
      return json(400, { error: "invalid_request" });
    }
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      return json(400, { error: "invalid_request" });
    }
    const operation = (body as Record<string, unknown>).operation;
    if (operation === "probe") {
      return json(deps.configured() ? 200 : 503, {
        status: deps.configured() ? "ready" : "configuration_missing",
        posting: false,
      });
    }
    if (operation !== "run") return json(400, { error: "invalid_request" });
    if (!withinRunWindow(deps.now())) {
      return json(403, { error: "window_closed" });
    }
    if (!deps.configured()) {
      return json(503, { error: "configuration_missing" });
    }
    if (await deps.runState() !== "dispatched") {
      return json(409, { error: "already_dispatched_or_closed" });
    }

    let claimed = false;
    let result: RunResult = "uncertain";
    let detail = "unexpected_failure";
    try {
      const entry = await deps.entry();
      if (!exactEntry(entry)) {
        result = "preflight_blocked";
        detail = "entry_mismatch";
      } else {
        const reports = await Promise.all(
          REPORT_DATES.map((date) => deps.reports(date)),
        );
        const rows = reports.flat();
        if (overlapping(rows, entry)) {
          result = rows.filter((row) => sameEntry(row, entry)).length === 1
            ? "existing_match"
            : "preflight_blocked";
          detail = "provider_overlap";
        } else if (!withinRunWindow(deps.now())) {
          result = "preflight_blocked";
          detail = "window_closed_after_readback";
        } else if (!await deps.claim()) {
          result = "preflight_blocked";
          detail = "database_claim_rejected";
        } else {
          claimed = true;
          const processed = await deps.process();
          result = processed === "verified"
            ? "verified"
            : processed === "existing_match"
            ? "existing_match"
            : processed === "uncertain"
            ? "uncertain"
            : processed === "reconciliation_required"
            ? "reconciliation_required"
            : "failed";
          detail = processed === "verified"
            ? "provider_readback_verified"
            : processed;
        }
      }
    } catch {
      result = claimed ? "uncertain" : "preflight_blocked";
      detail = claimed
        ? "execution_error_after_claim"
        : "provider_preflight_unavailable";
    }
    try {
      const closed = await deps.finish(result, detail);
      if (!closed) {
        return json(500, { error: "safety_closure_unconfirmed", result });
      }
    } catch {
      return json(500, { error: "safety_closure_unconfirmed", result });
    }
    return json(result === "verified" ? 200 : 409, { result, detail });
  };
}
