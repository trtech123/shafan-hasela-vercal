import { processRivhitJournal } from "../_shared/rivhit-journal/processor.ts";
import type { RivhitJournalReportRow } from "../_shared/rivhit/types.ts";

export const ENTRY = "b1bb6f73-c063-4ba9-bba8-dad7a8cb1f7a";
const BATCH = "4e1e5b33-46d3-4e62-8b0b-620bd3338d09";
type Dependencies = Parameters<typeof processRivhitJournal>[1];

function overlap(row: RivhitJournalReportRow): boolean {
  const refs = ["200013", "RCP-1055", BATCH, `SF-${BATCH}`];
  return refs.includes(row.reference1?.trim() ?? "")
    || refs.includes(row.reference2?.trim() ?? "")
    || (row.debit_customer_id === 51928 && row.credit_customer_id === 51932
      && Math.abs(Math.round(row.total_amount * 100)) === 100);
}

export async function runPilot(deps: Dependencies) {
  const original = await deps.store.claim(ENTRY);
  const draft = original?.draft;
  if (!original || original.id !== ENTRY || original.expectedVat !== 0.15
    || !draft || draft.reference_date !== "09122026" || draft.amount !== 1
    || draft.sort_code !== 107 || draft.customer_id_debit !== 51928
    || draft.customer_id_credit !== 51932 || draft.reference1 !== BATCH
    || draft.reference2 !== `SF-${BATCH}`
    || draft.request_reference !== `shafan:daily:${BATCH}`) return "entry_unavailable";

  const reports = await Promise.all(["09122026", "10122026"].map(deps.provider.journalsReport));
  if (reports.some(rows => rows.some(overlap))) return "provider_overlap";
  const shortDraft = { ...draft, reference1: "200013", reference2: "RCP-1055",
    request_reference: "SF200013" };
  let dispatched = false;
  return processRivhitJournal(ENTRY, {
    store: { claim: async () => ({ ...original, draft: shortDraft }),
      reserve: deps.store.reserve, hold: deps.store.hold, verify: deps.store.verify,
      recordResponse: deps.store.recordResponse },
    provider: {
      addJournal: async payload => {
        dispatched = true;
        return deps.provider.addJournal(payload);
      },
      journalsReport: async date => {
        const rows = await deps.provider.journalsReport(date);
        if (!dispatched && rows.some(overlap)) throw new Error("pilot_overlap");
        return rows;
      },
    },
  });
}
