const url = "https://app.payper.co.il/api/get_customer_details";

/** JWT signature is verified by the Supabase gateway before this role check. */
export function servicePreflightAllowed(body: Record<string, unknown>, token: string,
  supabaseUrl: string, nowSeconds = Math.floor(Date.now() / 1000)): boolean {
  if (Object.keys(body).length !== 1 || body.action !== "walkin_provider_preflight") return false;
  try {
    const host = new URL(supabaseUrl).hostname;
    const ref = host.match(/^([a-z]{20})\.supabase\.co$/)?.[1];
    const parts = token.split(".");
    if (!ref || parts.length !== 3) return false;
    const claims = JSON.parse(atob(parts[1].replace(/-/g, "+").replace(/_/g, "/"))) as
      Record<string, unknown>;
    return claims.iss === "supabase" && claims.role === "service_role" &&
      claims.ref === ref && Number.isSafeInteger(claims.exp) && Number(claims.exp) > nowSeconds;
  } catch { return false; }
}

/** Read-only provider check from the same Edge network path as document issuance. */
export async function checkWalkinCustomer(config: { apiKey: string; apiUser: string },
  fetcher: typeof fetch = fetch): Promise<{ reachable: boolean; customerMatched: boolean;
    providerResult?: string; responseFields?: string[]; rejectionClass?: string }> {
  if (!config.apiKey?.trim() || !config.apiUser?.trim())
    return { reachable: false, customerMatched: false };
  try {
    const response = await fetcher(url, { method: "POST", redirect: "error",
      headers: { "Content-Type": "application/json", Accept: "application/json", API_KEY: config.apiKey },
      body: JSON.stringify({ api_user: config.apiUser, system_id: "244923" }),
      signal: AbortSignal.timeout(10_000) });
    const raw = await response.text();
    if (!response.ok || raw.length > 16_384) return { reachable: false, customerMatched: false };
    const body = JSON.parse(raw) as Record<string, unknown>;
    const providerResult = String(body.result ?? "");
    const description = typeof body.description === "string" ? body.description.toLowerCase() : "";
    const rejectionClass = /\bip\b|כתובת|אייפי/.test(description) ? "ip_restricted"
      : /api|key|user|auth|מפתח|משתמש|הרשא/.test(description) ? "credentials_or_permission"
      : /לקוח|customer/.test(description) ? "customer_lookup" : "other";
    return { reachable: true, customerMatched: providerResult === "200" &&
      String(body.customer_system_id) === "244923",
      providerResult: /^[A-Za-z0-9_-]{1,24}$/.test(providerResult) ? providerResult : "unrecognized",
      responseFields: Object.keys(body).filter(key => /^[a-z_]{1,40}$/.test(key)).slice(0, 16),
      rejectionClass: providerResult === "200" ? "none" : rejectionClass };
  } catch {
    return { reachable: false, customerMatched: false };
  }
}
