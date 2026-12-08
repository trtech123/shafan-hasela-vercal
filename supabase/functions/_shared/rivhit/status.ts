export const REQUEST_REFERENCE =
  "shafan:daily:c4a9a83f-b71c-4536-9e18-93417abdc208";

type Operation = "all" | "last";

function safeMessage(value: unknown, secret: string): string | null {
  if (typeof value !== "string" || !value.trim()) return null;
  const withoutSecret = secret ? value.slice(0, 500).split(secret).join("[REDACTED]")
    : value.slice(0, 500);
  return withoutSecret
    .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, "[REDACTED_EMAIL]")
    .replace(/[A-Za-z0-9_-]{24,}/g, "[REDACTED_ID]")
    .slice(0, 300);
}

function messageFields(value: unknown, secret: string) {
  let parsed = value;
  if (typeof parsed === "string") {
    try { parsed = JSON.parse(parsed); } catch { return { clientMessage: null, debugMessage: null }; }
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed))
    return { clientMessage: null, debugMessage: null };
  const obj = parsed as Record<string, unknown>;
  return {
    clientMessage: safeMessage(obj.client_message, secret),
    debugMessage: safeMessage(obj.debug_message, secret),
  };
}

function integer(value: unknown): number | null {
  const parsed = typeof value === "number" ? value
    : typeof value === "string" && /^-?\d+$/.test(value) ? Number(value) : NaN;
  return Number.isSafeInteger(parsed) ? parsed : null;
}

function extract(value: unknown, depth = 0): {
  errorCode: number | null;
  year: number | null;
  month: number | null;
  line: number | null;
} {
  const empty = { errorCode: null, year: null, month: null, line: null };
  if (depth > 3) return empty;
  if (typeof value === "string") {
    try { return extract(JSON.parse(value), depth + 1); }
    catch {
      const tag = (name: string) => integer(
        new RegExp(`<${name}>(-?\\d+)</${name}>`).exec(value)?.[1],
      );
      return {
        errorCode: tag("error_code"), year: tag("year"),
        month: tag("month"), line: tag("line"),
      };
    }
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) return empty;
  const obj = value as Record<string, unknown>;
  const data = extract(obj.data ?? obj.response, depth + 1);
  return {
    errorCode: integer(obj.error_code) ?? data.errorCode,
    year: integer(obj.year) ?? data.year,
    month: integer(obj.month) ?? data.month,
    line: integer(obj.line) ?? data.line,
  };
}

export function summarizeStatus(raw: unknown, operation: Operation, secret = "") {
  if (!raw || typeof raw !== "object" || Array.isArray(raw))
    throw new Error("invalid_provider_envelope");
  const response = raw as Record<string, unknown>;
  const data = response.data;
  const records = operation === "all"
    ? Array.isArray(data) ? data : []
    : data === null || data === undefined ? [] : [data];
  return {
    operation,
    providerErrorCode: integer(response.error_code),
    ...messageFields(response, secret),
    dataCount: records.length,
    dataShapeValid: operation === "all" ? Array.isArray(data) :
      (typeof data === "string" || data === null),
    records: records.slice(0, 20).map((record) => {
      const fields = extract(record);
      return {
        ...fields,
        ...messageFields(record, secret),
        referenceMatched: typeof record === "string"
          && record.includes(REQUEST_REFERENCE),
        parseable: Object.values(fields).some((v) => v !== null),
      };
    }),
    truncated: records.length > 20,
  };
}
