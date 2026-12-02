import { describe, expect, test, vi } from "vitest";
import { checkWalkinCustomer, servicePreflightAllowed } from "./walkin-preflight.ts";

test("service key can invoke only the exact read-only probe", () => {
  const url = "https://divzxsynczeifkpnpupl.supabase.co";
  const jwt = (claims: Record<string, unknown>) => `header.${btoa(JSON.stringify(claims))}.signature`;
  const claims = { iss: "supabase", role: "service_role", ref: "divzxsynczeifkpnpupl", exp: 2000 };
  expect(servicePreflightAllowed({ action: "walkin_provider_preflight" }, jwt(claims), url, 1000))
    .toBe(true);
  expect(servicePreflightAllowed({ action: "collect" }, jwt(claims), url, 1000)).toBe(false);
  expect(servicePreflightAllowed({ action: "walkin_provider_preflight", amount: 1 }, jwt(claims), url, 1000))
    .toBe(false);
  expect(servicePreflightAllowed({ action: "walkin_provider_preflight" }, jwt({ ...claims,
    role: "anon" }), url, 1000)).toBe(false);
  expect(servicePreflightAllowed({ action: "walkin_provider_preflight" }, jwt({ ...claims,
    ref: "other" }), url, 1000)).toBe(false);
  expect(servicePreflightAllowed({ action: "walkin_provider_preflight" }, jwt(claims), url, 3000))
    .toBe(false);
});

describe("walk-in Payper read-only preflight", () => {
  test("calls only customer details with the existing credentials and returns no customer data", async () => {
    const fetcher = vi.fn(async (_url: string, options: RequestInit) => {
      expect(_url).toBe("https://app.payper.co.il/api/get_customer_details");
      expect(options.method).toBe("POST");
      expect(JSON.parse(String(options.body))).toEqual({ api_user: "existing-user", system_id: "244923" });
      return new Response(JSON.stringify({ result: "200", customer_system_id: "244923",
        name: "לקוחות מזדמנים" }), { status: 200 });
    });
    expect(await checkWalkinCustomer({ apiKey: "existing-key", apiUser: "existing-user" },
      fetcher as typeof fetch)).toEqual({ reachable: true, customerMatched: true,
        providerResult: "200", responseFields: ["result", "customer_system_id", "name"],
        rejectionClass: "none" });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
  test("fails closed on a different card, missing credentials or provider error", async () => {
    const wrong = vi.fn(async () => new Response(JSON.stringify({ result: "200",
      customer_system_id: "1" }), { status: 200 }));
    const error = vi.fn(async () => new Response("Unauthorized", { status: 401 }));
    expect(await checkWalkinCustomer({ apiKey: "key", apiUser: "user" }, wrong as typeof fetch))
      .toEqual({ reachable: true, customerMatched: false, providerResult: "200",
        responseFields: ["result", "customer_system_id"], rejectionClass: "none" });
    expect(await checkWalkinCustomer({ apiKey: "key", apiUser: "user" }, error as typeof fetch))
      .toEqual({ reachable: false, customerMatched: false });
    expect(await checkWalkinCustomer({ apiKey: "", apiUser: "user" }, wrong as typeof fetch))
      .toEqual({ reachable: false, customerMatched: false });
    expect(wrong).toHaveBeenCalledTimes(1);
  });
  test("reports only safe diagnostic metadata for a provider rejection", async () => {
    const rejected = vi.fn(async () => new Response(JSON.stringify({ result: "401",
      description: "IP address is not allowed; private@example.invalid",
      customer_email: "private@example.invalid" }), { status: 200 }));
    expect(await checkWalkinCustomer({ apiKey: "key", apiUser: "user" }, rejected as typeof fetch))
      .toEqual({ reachable: true, customerMatched: false, providerResult: "401",
        responseFields: ["result", "description", "customer_email"], rejectionClass: "ip_restricted" });
  });
});
