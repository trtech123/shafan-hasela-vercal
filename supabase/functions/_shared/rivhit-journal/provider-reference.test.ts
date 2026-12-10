import { withDailyProviderReference } from "./provider-reference.ts";

Deno.test("daily wire references are short, stable and leave the saved draft intact", () => {
  const original = { sort_code: 107, customer_id_debit: 51928, customer_id_credit: 51932,
    amount: 1, reference_date: "09122026", reference1: "original-batch",
    reference2: "SF-original-batch", request_reference: "shafan:daily:original-batch" };
  const wire = withDailyProviderReference(original, 800001);
  if (wire.reference1 !== "800001" || wire.reference2 !== "SD800001"
    || wire.request_reference !== "SD800001" || original.reference1 !== "original-batch"
    || wire.amount !== original.amount || wire.reference_date !== original.reference_date
    || wire.customer_id_debit !== original.customer_id_debit
    || wire.customer_id_credit !== original.customer_id_credit
    || wire.sort_code !== original.sort_code) throw new Error("daily references changed the source");
  if (withDailyProviderReference(original, 800002).request_reference === wire.request_reference)
    throw new Error("different allocations share a request reference");
  for (const bad of [799999, 1000000, null, "800001"]) {
    let rejected = false;
    try { withDailyProviderReference(original, bad); } catch { rejected = true; }
    if (!rejected) throw new Error("invalid provider reference accepted");
  }
});
