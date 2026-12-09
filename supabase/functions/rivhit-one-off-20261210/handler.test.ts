import {
  BATCH_ID,
  createOneOffHandler,
  ENTRY_ID,
  shortReferenceDraft,
  type OneOffDependencies,
} from "./handler.ts";
import type { RivhitJournalReportRow } from "../_shared/rivhit/types.ts";
import { processRivhitJournal } from "../_shared/rivhit-journal/processor.ts";

function assert(value: unknown, message: string): asserts value {
  if (!value) throw new Error(message);
}

const atWindow = new Date("2026-12-10T21:01:00Z");
const entry = {
  id: ENTRY_ID,
  expectedVat: 0.15,
  draft: {
    sort_code: 107,
    customer_id_debit: 51929,
    customer_id_credit: 51932,
    amount: 1,
    reference_date: "03122026",
    reference1: BATCH_ID,
    reference2: `SF-${BATCH_ID}`,
    request_reference: `shafan:daily:${BATCH_ID}`,
  },
};
function fixture(overrides: Partial<OneOffDependencies> = {}) {
  const calls = { claim: 0, process: 0, finish: [] as string[] };
  const deps: OneOffDependencies = {
    now: () => atWindow,
    verifySecret: async (secret) => secret === "x".repeat(32),
    configured: () => true,
    runState: async () => "dispatched",
    entry: async () => entry,
    reports: async () => [],
    claim: async () => {
      calls.claim++;
      return true;
    },
    process: async () => {
      calls.process++;
      return "verified";
    },
    finish: async (result, detail) => {
      calls.finish.push(`${result}:${detail}`);
      return true;
    },
    ...overrides,
  };
  const send = (operation: string, secret = "x".repeat(32)) =>
    createOneOffHandler(deps)(
      new Request("https://example.invalid", {
        method: "POST",
        headers: { "x-rivhit-one-off-secret": secret },
        body: JSON.stringify({ operation }),
      }),
    );
  return { calls, send };
}

Deno.test("probe is authenticated and never claims or posts", async () => {
  const f = fixture();
  assert((await f.send("probe")).status === 200, "probe failed");
  assert(
    (await f.send("probe", "bad")).status === 401,
    "invalid secret accepted",
  );
  assert(
    f.calls.claim === 0 && f.calls.process === 0,
    "probe caused financial action",
  );
});

Deno.test("wrong date and missing dispatch reject before claiming", async () => {
  const date = fixture({ now: () => new Date("2026-12-10T20:59:00Z") });
  assert((await date.send("run")).status === 403, "early run accepted");
  const state = fixture({ runState: async () => "verified" });
  assert((await state.send("run")).status === 409, "second run accepted");
  assert(date.calls.claim === 0 && state.calls.claim === 0, "guard claimed");
});

Deno.test("existing Rivhit reference blocks transmission and closes", async () => {
  const existing = {
    journal_id: 7,
    journal_year: 2026,
    journal_month: 12,
    debit_customer_id: 51929,
    credit_customer_id: 51932,
    sort_code: 107,
    reference1: BATCH_ID,
    reference2: `SF-${BATCH_ID}`,
    reference_date: "03/12/2026",
    total_amount: 1,
    total_vat: 0.15,
    total_without_vat: 0.85,
  };
  const f = fixture({
    reports: async (date) =>
      date === "03122026" ? [existing as RivhitJournalReportRow] : [],
  });
  assert((await f.send("run")).status === 409, "overlap accepted");
  assert(f.calls.claim === 0 && f.calls.process === 0, "overlap posted");
  assert(
    f.calls.finish[0] === "existing_match:provider_overlap",
    "overlap not recorded",
  );
});

Deno.test("exact authorized entry posts once and closes", async () => {
  const f = fixture();
  const response = await f.send("run");
  assert(response.status === 200, "verified result not returned");
  assert(f.calls.claim === 1 && f.calls.process === 1, "wrong attempt count");
  assert(
    f.calls.finish[0] === "verified:provider_readback_verified",
    "closure missing",
  );
});

Deno.test("same account and amount on another date conservatively blocks", async () => {
  const f = fixture({
    reports: async (date) =>
      date === "07122026"
        ? [{
          journal_id: 9,
          journal_year: 2026,
          journal_month: 12,
          debit_customer_id: 51929,
          credit_customer_id: 51932,
          sort_code: 107,
          reference1: null,
          reference2: null,
          reference_date: "07/12/2026",
          total_amount: 1,
          total_vat: 0.15,
          total_without_vat: 0.85,
        }]
        : [],
  });
  assert(
    (await f.send("run")).status === 409,
    "possible manual overlap accepted",
  );
  assert(f.calls.process === 0, "possible overlap posted");
  assert(
    f.calls.finish[0] === "preflight_blocked:provider_overlap",
    "overlap not held",
  );
});

Deno.test("preflight also checks reports through the new release day", async () => {
  const checked: string[] = [];
  const f = fixture({
    reports: async (date) => {
      checked.push(date);
      return date === "10122026"
        ? [{
          journal_id: 10,
          journal_year: 2026,
          journal_month: 12,
          debit_customer_id: 51929,
          credit_customer_id: 51932,
          sort_code: 107,
          reference1: BATCH_ID,
          reference2: `SF-${BATCH_ID}`,
          reference_date: "03/12/2026",
          total_amount: 1,
          total_vat: 0.15,
          total_without_vat: 0.85,
        }] as RivhitJournalReportRow[]
        : [];
    },
  });
  assert((await f.send("run")).status === 409, "late overlap accepted");
  assert(checked.includes("09122026") && checked.includes("10122026"),
    "recent reports were skipped");
  assert(f.calls.claim === 0 && f.calls.process === 0, "late overlap posted");
});

Deno.test("uncertain outcome never triggers another attempt", async () => {
  const f = fixture({
    process: async () => {
      throw new Error("timeout");
    },
  });
  assert((await f.send("run")).status === 409, "uncertain result not blocked");
  assert(f.calls.claim === 1, "claim count wrong");
  assert(
    f.calls.finish[0] === "uncertain:execution_error_after_claim",
    "uncertainty not recorded",
  );
});

Deno.test("the approved draft uses short provider references without rewriting the original", () => {
  const corrected = shortReferenceDraft(entry);
  assert(corrected.reference1 === "200010", "incorrect Payper reference");
  assert(corrected.reference2 === "RCP-1052", "incorrect sale reference");
  assert(corrected.request_reference === "SF200010", "incorrect request reference");
  const { reference1, reference2, request_reference, ...financial } = corrected;
  const { reference1: originalFirst, reference2: originalSecond,
    request_reference: originalRequest, ...originalFinancial } = entry.draft;
  assert(JSON.stringify(financial) === JSON.stringify(originalFinancial), "financial fields changed");
  assert(originalFirst === BATCH_ID && originalSecond === `SF-${BATCH_ID}`
    && originalRequest === `shafan:daily:${BATCH_ID}`, "original link changed");
  let rejected = false;
  try { shortReferenceDraft({ ...entry, draft: { ...entry.draft, amount: 2 } }); }
  catch { rejected = true; }
  assert(rejected, "different entry payload accepted");
});

Deno.test("a short reference overlap blocks even without matching amounts or VAT", async () => {
  const f = fixture({
    reports: async () => [{
      journal_id: 11, journal_year: 2026, journal_month: 12, sort_code: 1,
      debit_customer_id: 1, credit_customer_id: 2,
      reference1: "200010", reference2: null, reference_date: "10/12/2026",
      total_amount: 2, total_vat: null, total_without_vat: null,
    }],
  });
  assert((await f.send("run")).status === 409, "short reference overlap accepted");
  assert(f.calls.claim === 0 && f.calls.process === 0, "short overlap posted");
});

Deno.test("processor sends one short draft and verifies the matching provider report", async () => {
  let sends = 0;
  let verified = 0;
  const result = await processRivhitJournal(ENTRY_ID, {
    store: {
      claim: async () => ({ ...entry, draft: shortReferenceDraft(entry) }),
      reserve: async () => true,
      recordResponse: async () => {},
      verify: async (_id, row) => { verified = row.journal_id; },
      hold: async () => { throw new Error("matching read-back was held"); },
    },
    provider: {
      addJournal: async (draft) => {
        sends++;
        assert(draft.request_reference === "SF200010", "wrong outbound reference");
        return { year: 2026, month: 12, line: 42 };
      },
      journalsReport: async () => sends === 0 ? [] : [{
        journal_id: 42, journal_year: 2026, journal_month: 12,
        sort_code: 107, debit_customer_id: 51929, credit_customer_id: 51932,
        reference1: "200010", reference2: "RCP-1052", reference_date: "03/12/2026",
        total_amount: 1, total_vat: 0.15, total_without_vat: 0.85,
      }],
    },
  });
  assert(result === "verified" && sends === 1 && verified === 42, "wrong dispatch result");
});
