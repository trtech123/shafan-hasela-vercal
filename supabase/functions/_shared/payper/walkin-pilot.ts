// One fixed key makes the first accounting obligation the only pilot sale,
// even when a second browser/request supplies a fresh request key.
const PILOT_REQUEST_KEY = "8f82c7e9-7dea-4c51-a282-f359ef5b26cf";
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export const pilotCashRequestKey = () => PILOT_REQUEST_KEY;

export function pilotCashAllowed(actorId: string, read: (name: string) => string | undefined) {
  const selectedActor = read("PAYPER_WALKIN_TEST_ACTOR_ID");
  return read("PAYPER_WALKIN_PILOT_ENABLED") === "true" &&
    uuid.test(selectedActor ?? "") && selectedActor === actorId;
}

export function pilotCashSaleMatches(body: Record<string, unknown>, product: Record<string, unknown>) {
  if (body.method !== "cash" || body.orderId != null || body.amountMinor !== 100 ||
    body.site !== "פודטראק" || body.documentType !== "invoice-receipt" ||
    body.referenceDocumentId != null ||
    JSON.stringify(body.billing) !== '{"kind":"walkin"}' ||
    !Array.isArray(body.lines) || body.lines.length !== 1) return false;
  const line = body.lines[0] as Record<string, unknown>;
  const discount = body.discount as Record<string, unknown> | null;
  return !!line && Object.keys(line).sort().join(",") === "id,kind,qty" &&
    line.kind === "product" && uuid.test(String(line.id)) && line.id === product.id &&
    line.qty === 1 && !!discount && !Array.isArray(discount) &&
    Object.keys(discount).sort().join(",") === "mode,type,value" &&
    discount.mode === "fixed" && discount.type === "הנחה כללית" && discount.value === 3 &&
    product.name === "טרופית" && Number(product.price) === 4 &&
    product.site === "פודטראק" && product.status === "פעיל";
}
