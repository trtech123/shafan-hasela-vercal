import type { RivhitJournalDraft } from "../rivhit/types.ts";

export function withDailyProviderReference(draft: RivhitJournalDraft, number: unknown): RivhitJournalDraft {
  if (typeof number !== "number" || !Number.isInteger(number) || number < 800000 || number > 999999) {
    throw new Error("journal_provider_reference_invalid");
  }
  return { ...draft, reference1: String(number), reference2: `SD${number}`,
    request_reference: `SD${number}` };
}
