import { ENTRY, runPilot } from "./handler.ts";
import type { RivhitJournalReportRow } from "../_shared/rivhit/types.ts";

const batch = "4e1e5b33-46d3-4e62-8b0b-620bd3338d09";
const draft = { reference1: batch, reference2: `SF-${batch}`,
  request_reference: `shafan:daily:${batch}`, reference_date: "09122026",
  amount: 1, sort_code: 107, customer_id_debit: 51928, customer_id_credit: 51932 };
const row = { journal_id: 42, journal_year: 2026, journal_month: 12,
  reference1: "200013", reference2: "RCP-1055", reference_date: "09/12/2026",
  total_amount: 1, total_vat: 0.15, total_without_vat: 0.85, sort_code: 107,
  debit_customer_id: 51928, credit_customer_id: 51932 };

function assert(condition: unknown, reason: string): asserts condition {
  if (!condition) throw new Error(reason);
}

function fixture(existing: RivhitJournalReportRow[] = []) {
  const state = { attempts: 0, verified: 0, reservations: 0 };
  const deps = {
    store: {
      claim: async () => ({ id: ENTRY, draft, expectedVat: 0.15 }),
      reserve: async () => ++state.reservations === 1,
      recordResponse: async () => {},
      verify: async () => { state.verified++; },
      hold: async () => {},
    },
    provider: {
      addJournal: async (posted: typeof draft) => {
        state.attempts++;
        assert(posted.reference1 === "200013" && posted.reference2 === "RCP-1055"
          && posted.request_reference === "SF200013", "incorrect references");
        return { year: 2026, month: 12, line: 42 };
      },
      journalsReport: async () => state.attempts ? [row] : existing,
    },
  };
  return { state, deps };
}

Deno.test("one send is reconciled with the short references and a replay is blocked", async () => {
  const { state, deps } = fixture();
  assert(await runPilot(deps) === "verified", "did not verify");
  assert(await runPilot(deps) === "provider_overlap", "overlap missed");
  assert(state.attempts === 1 && state.verified === 1 && state.reservations === 1, "unexpected counts");
});

Deno.test("old reference, short reference or same accounts and amount block the pilot", async () => {
  for (const match of [row, { ...row, reference1: batch },
    { ...row, reference1: null, reference2: null, total_vat: null }]) {
    const { state, deps } = fixture([match]);
    assert(await runPilot(deps) === "provider_overlap", "overlap missed");
    assert(state.attempts === 0 && state.reservations === 0, "overlap reached reservation");
  }
});

Deno.test("uncertain response does not re-send even when read-back is empty", async () => {
  const { state, deps } = fixture();
  deps.provider.addJournal = async () => { state.attempts++; throw new Error("timeout"); };
  deps.provider.journalsReport = async () => [];
  assert(await runPilot(deps) === "uncertain", "uncertainty lost");
  assert(await runPilot(deps) === "already_claimed", "replay not blocked");
  assert(state.attempts === 1, "retried an uncertain result");
});
