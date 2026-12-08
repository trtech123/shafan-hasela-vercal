import { createClient } from "npm:@supabase/supabase-js@2.106.1";
import { createStatusHandler, REQUEST_REFERENCE } from "./handler.ts";

const url = Deno.env.get("SUPABASE_URL") ?? "";
const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
const rivhitToken = Deno.env.get("RIVHIT_API_TOKEN") ?? "";
const db = createClient(url, serviceKey, {
  auth: { persistSession: false, autoRefreshToken: false },
});

const handler = createStatusHandler({
  async verifySecret(supplied) {
    if (!serviceKey || !url || !rivhitToken) return false;
    const { data, error } = await db.rpc("rivhit_one_off_secret_hash");
    if (error || typeof data !== "string" || !/^[0-9a-f]{64}$/.test(data))
      return false;
    const actual = new Uint8Array(await crypto.subtle.digest(
      "SHA-256", new TextEncoder().encode(supplied),
    ));
    const expected = Uint8Array.from(data.match(/../g) ?? [],
      (hex) => parseInt(hex, 16));
    let mismatch = 0;
    for (let i = 0; i < actual.length; i++) mismatch |= actual[i] ^ expected[i];
    return mismatch === 0;
  },
  async read(operation) {
    const method = operation === "all" ? "Status.AllRequests" :
      "Status.LastRequest";
    const response = await fetch(
      `https://api.rivhit.co.il/online/RivhitOnlineAPI.svc/${method}/JSON`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          api_token: rivhitToken,
          request_reference: REQUEST_REFERENCE,
        }),
        signal: AbortSignal.timeout(12_000),
      },
    );
    const raw = await response.text();
    if (raw.length > 200_000) throw new Error("status_response_too_large");
    return { httpStatus: response.status, body: JSON.parse(raw) };
  },
});

Deno.serve(handler);
