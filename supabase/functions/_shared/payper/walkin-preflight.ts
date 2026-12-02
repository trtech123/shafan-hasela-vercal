const url = "https://app.payper.co.il/api/get_customer_details";

/** A service-role invocation is limited to the exact read-only diagnostic action. */
export const servicePreflightAllowed = (body: Record<string, unknown>, token: string, serviceKey: string) =>
  !!serviceKey && token === serviceKey && Object.keys(body).length === 1 &&
  body.action === "walkin_provider_preflight";

/** Read-only provider check from the same Edge network path as document issuance. */
export async function checkWalkinCustomer(config: { apiKey: string; apiUser: string },
  fetcher: typeof fetch = fetch): Promise<{ reachable: boolean; customerMatched: boolean }> {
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
    return { reachable: true, customerMatched: String(body.result) === "200" &&
      String(body.customer_system_id) === "244923" };
  } catch {
    return { reachable: false, customerMatched: false };
  }
}
