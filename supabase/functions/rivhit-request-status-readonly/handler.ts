export const REQUEST_REFERENCE =
  "shafan:daily:c4a9a83f-b71c-4536-9e18-93417abdc208";

type Operation = "all" | "last";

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

export function summarizeStatus(raw: unknown, operation: Operation) {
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
    dataCount: records.length,
    dataShapeValid: operation === "all" ? Array.isArray(data) :
      (typeof data === "string" || data === null),
    records: records.slice(0, 20).map((record) => {
      const fields = extract(record);
      return {
        ...fields,
        referenceMatched: typeof record === "string"
          && record.includes(REQUEST_REFERENCE),
        parseable: Object.values(fields).some((v) => v !== null),
      };
    }),
    truncated: records.length > 20,
  };
}

function json(body: unknown, status: number): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", "cache-control": "no-store" },
  });
}

export function createStatusHandler(deps: {
  verifySecret(secret: string): Promise<boolean>;
  read(operation: Operation): Promise<{ httpStatus: number; body: unknown }>;
}) {
  return async (request: Request): Promise<Response> => {
    if (request.method !== "POST") return json({ error: "method_not_allowed" }, 405);
    const secret = request.headers.get("x-rivhit-one-off-secret") ?? "";
    if (secret.length < 32 || secret.length > 256 || !await deps.verifySecret(secret))
      return json({ error: "authentication_required" }, 401);
    let body: unknown;
    try {
      const raw = await request.text();
      if (raw.length > 80) return json({ error: "invalid_request" }, 400);
      body = JSON.parse(raw);
    } catch { return json({ error: "invalid_request" }, 400); }
    if (!body || typeof body !== "object" || Array.isArray(body)
      || Object.keys(body).length !== 1) return json({ error: "invalid_request" }, 400);
    const operation = (body as Record<string, unknown>).operation;
    if (operation !== "all" && operation !== "last")
      return json({ error: "invalid_request" }, 400);
    try {
      const response = await deps.read(operation);
      return json({ httpStatus: response.httpStatus,
        ...summarizeStatus(response.body, operation) }, 200);
    } catch { return json({ error: "status_read_unavailable" }, 502); }
  };
}
