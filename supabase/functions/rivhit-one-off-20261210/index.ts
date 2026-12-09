import { createClient } from "npm:@supabase/supabase-js@2.106.1";
import { RivhitClient } from "../_shared/rivhit/client.ts";
import { processRivhitJournal } from "../_shared/rivhit-journal/processor.ts";
import { SupabaseRivhitJournalStore } from "../_shared/rivhit-journal/repository.ts";
import { createOneOffHandler, ENTRY_ID, shortReferenceDraft, withinRunWindow } from "./handler.ts";
import type {
  RivhitJournalDraft,
  RivhitJournalReportRow,
  RivhitJournalResult,
} from "../_shared/rivhit/types.ts";

const url = Deno.env.get("SUPABASE_URL") ?? "";
const service = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
const token = Deno.env.get("RIVHIT_API_TOKEN") ?? "";
const db = createClient(url, service, {
  auth: { persistSession: false, autoRefreshToken: false },
});
const provider = token
  ? new RivhitClient({ apiToken: token, timeoutMs: 12_000 })
  : null;

class OneOffJournalStore extends SupabaseRivhitJournalStore {
  override async claim(id: string) {
    if (id !== ENTRY_ID) return null;
    const entry = await super.claim(id);
    return entry && { ...entry, draft: shortReferenceDraft(entry) };
  }
}

async function rpcBoolean(name: string): Promise<boolean> {
  const { data, error } = await db.rpc(name);
  if (error || typeof data !== "boolean") {
    throw new Error("one_off_database_unavailable");
  }
  return data;
}

const handler = createOneOffHandler({
  now: () => new Date(),
  configured: () => !!url && !!service && !!provider,
  async verifySecret(supplied) {
    if (!service) return false;
    const { data, error } = await db.rpc("rivhit_one_off_20261210_secret_hash");
    if (error || typeof data !== "string" || !/^[0-9a-f]{64}$/.test(data)) {
      return false;
    }
    const actual = new Uint8Array(
      await crypto.subtle.digest("SHA-256", new TextEncoder().encode(supplied)),
    );
    const expected = Uint8Array.from(
      data.match(/../g) ?? [],
      (hex) => parseInt(hex, 16),
    );
    let mismatch = 0;
    for (let i = 0; i < actual.length; i++) mismatch |= actual[i] ^ expected[i];
    return mismatch === 0;
  },
  async runState() {
    const { data, error } = await db.from("rivhit_one_off_20261210")
      .select("state").eq("singleton", true).maybeSingle();
    if (error) throw new Error("one_off_state_unavailable");
    return data?.state ?? null;
  },
  async entry() {
    const store = new SupabaseRivhitJournalStore(db);
    return store.claim(ENTRY_ID);
  },
  async reports(date) {
    if (!provider) throw new Error("provider_unavailable");
    return provider.journalsReport(date);
  },
  claim: () => rpcBoolean("rivhit_one_off_20261210_claim"),
  async process() {
    if (!provider) throw new Error("provider_unavailable");
    const guardedProvider = {
      journalsReport: (date: string): Promise<RivhitJournalReportRow[]> =>
        provider.journalsReport(date),
      addJournal: (draft: RivhitJournalDraft): Promise<RivhitJournalResult> => {
        if (!withinRunWindow(new Date())) {
          throw new Error("one_off_window_closed");
        }
        return provider.addJournal(draft);
      },
    };
    return processRivhitJournal(ENTRY_ID, {
      store: new OneOffJournalStore(db),
      provider: guardedProvider,
    });
  },
  async finish(result, detail) {
    const { data, error } = await db.rpc("rivhit_one_off_20261210_finish", {
      p_result: result,
      p_detail: detail,
    });
    if (error || typeof data !== "boolean") {
      throw new Error("one_off_closure_failed");
    }
    return data;
  },
});

Deno.serve(handler);
