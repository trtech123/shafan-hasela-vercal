import { createClient } from "npm:@supabase/supabase-js@2.106.1";
import { RivhitClient } from "../_shared/rivhit/client.ts";
import { SupabaseRivhitJournalStore } from "../_shared/rivhit-journal/repository.ts";
import { runPilot } from "./handler.ts";

const url = Deno.env.get("SUPABASE_URL") ?? "";
const anonKey = Deno.env.get("SUPABASE_ANON_KEY") ?? "";
const token = Deno.env.get("RIVHIT_API_TOKEN") ?? "";
const json = (status: number, result: string) => Response.json({ result }, {
  status, headers: { "Cache-Control": "no-store" },
});

Deno.serve(async req => {
  if (req.method !== "POST") return json(405, "method_not_allowed");
  const authorization = req.headers.get("Authorization");
  if (!url || !anonKey || !authorization?.startsWith("Bearer "))
    return json(401, "authentication_required");
  const db = createClient(url, anonKey, {
    global: { headers: { Authorization: authorization } },
    auth: { persistSession: false, autoRefreshToken: false },
  });
  // Both the Edge gateway and PostgREST validate the caller token. This
  // read-only RPC is granted only to service_role and checks auth.role().
  const { error: unauthorized } = await db.rpc("rivhit_journal_overdue_counts");
  if (unauthorized) return json(401, "authentication_required");
  const body = await req.text();
  if (body === '{"operation":"probe"}') return json(200, "non_sending_probe");
  if (body !== '{"operation":"run"}') return json(400, "invalid_request");
  if (!token) return json(503, "provider_configuration_missing");
  const store = new SupabaseRivhitJournalStore(db);
  const provider = new RivhitClient({ apiToken: token, timeoutMs: 12_000 });
  let deadline = 0;
  try {
    const result = await runPilot({
      store: {
        claim: store.claim.bind(store),
        reserve: async () => {
          const { data, error } = await db.rpc("reserve_rivhit_pilot_200013");
          if (error) throw new Error("reservation_failed");
          deadline = typeof data === "string" ? Date.parse(data) : 0;
          return deadline > Date.now();
        },
        recordResponse: store.recordResponse.bind(store),
        verify: store.verify.bind(store),
        hold: store.hold.bind(store),
      },
      provider: {
        journalsReport: date => provider.journalsReport(date),
        addJournal: draft => {
          if (Date.now() >= deadline) throw new Error("pilot_expired");
          return provider.addJournal(draft);
        },
      },
    });
    return json(result === "verified" ? 200 : 409, result);
  } catch {
    return json(409, "pilot_stopped");
  }
});
