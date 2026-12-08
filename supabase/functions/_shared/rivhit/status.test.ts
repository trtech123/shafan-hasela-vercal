import { REQUEST_REFERENCE, summarizeStatus } from "./status.ts";

Deno.test("summarizes a status response without exposing nested secrets", () => {
  const value = summarizeStatus({ error_code: 0, data: [JSON.stringify({
    error_code: -107, request_reference: REQUEST_REFERENCE,
    api_token: "secret", client_message: "private customer",
    data: { year: 2026, month: 12, line: 42 },
  })] }, "all");
  if (value.providerErrorCode !== 0 || value.dataCount !== 1
    || value.records[0].errorCode !== -107
    || value.records[0].year !== 2026 || value.records[0].line !== 42
    || !value.records[0].referenceMatched
    || JSON.stringify(value).includes("secret")
    || JSON.stringify(value).includes("private customer")) {
    throw new Error("status summary leaked data or lost journal fields");
  }
});

Deno.test("empty last-request result remains inconclusive", () => {
  const value = summarizeStatus({ error_code: 0, data: null }, "last");
  if (value.dataCount !== 0 || value.records.length !== 0)
    throw new Error("empty status was treated as evidence");
});
