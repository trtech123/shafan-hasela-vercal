import { createStatusHandler, REQUEST_REFERENCE } from "./handler.ts";

function assert(value: unknown): asserts value {
  if (!value) throw new Error("assertion_failed");
}

function fixture(body: unknown, secret = "s".repeat(32)) {
  let calls = 0;
  const handler = createStatusHandler({
    verifySecret: async (value) => value === "s".repeat(32),
    read: async () => {
      calls++;
      return { httpStatus: 200, body: {
        error_code: 0,
        data: [JSON.stringify({
          error_code: -107,
          request_reference: REQUEST_REFERENCE,
          api_token: "private-token",
          client_message: "private customer",
          data: { year: 2026, month: 12, line: 42 },
        })],
      } };
    },
  });
  const send = (value = body) => handler(new Request("https://example.invalid", {
    method: "POST",
    headers: { "x-rivhit-one-off-secret": secret },
    body: JSON.stringify(value),
  }));
  return { send, calls: () => calls };
}

Deno.test("only the fixed authenticated read operation reaches Rivhit", async () => {
  const missing = fixture({ operation: "all" }, "");
  assert((await missing.send()).status === 401 && missing.calls() === 0);
  const invalid = fixture({ operation: "all" }, "bad");
  assert((await invalid.send()).status === 401 && invalid.calls() === 0);
  const disallowed = fixture({ operation: "add_journal" });
  assert((await disallowed.send()).status === 400 && disallowed.calls() === 0);
  const extra = fixture({ operation: "all", request_reference: "other" });
  assert((await extra.send()).status === 400 && extra.calls() === 0);
});

Deno.test("AllRequests returns only safe journal reference fields", async () => {
  const f = fixture({ operation: "all" });
  const response = await f.send();
  const raw = await response.text();
  assert(response.status === 200 && f.calls() === 1);
  assert(!raw.includes("private-token") && !raw.includes("private customer"));
  const result = JSON.parse(raw);
  assert(result.providerErrorCode === 0 && result.dataCount === 1);
  assert(result.records[0].errorCode === -107);
  assert(result.records[0].year === 2026 && result.records[0].month === 12);
  assert(result.records[0].line === 42 && result.records[0].referenceMatched);
});

Deno.test("LastRequest with empty provider data is inconclusive", async () => {
  const handler = createStatusHandler({
    verifySecret: async () => true,
    read: async () => ({ httpStatus: 200, body: { error_code: 0, data: null } }),
  });
  const response = await handler(new Request("https://example.invalid", {
    method: "POST",
    headers: { "x-rivhit-one-off-secret": "s".repeat(32) },
    body: JSON.stringify({ operation: "last" }),
  }));
  const result = await response.json();
  assert(result.dataCount === 0 && result.records.length === 0);
});
