import { RivhitClient, RivhitError } from "./client.ts";

const draft = {
  sort_code: 107,
  customer_id_debit: 51929,
  customer_id_credit: 51932,
  reference_date: "03122026",
  amount: 1,
  reference1: "batch-1",
  reference2: "SF-batch-1",
  request_reference: "shafan:daily:batch-1",
};

for (const body of ["null", "[]"]) {
  Deno.test(`an invalid AddJournal envelope ${body} stays uncertain without retry`, async () => {
    let calls = 0;
    const client = new RivhitClient({
      apiToken: "test-token",
      fetchImpl: async () => {
        calls++;
        return new Response(body, { status: 200 });
      },
    });
    let failure: unknown;
    try {
      await client.addJournal(draft);
    } catch (error) {
      failure = error;
    }
    if (!(failure instanceof RivhitError)
      || failure.failureKind !== "invalid_response"
      || !failure.reconciliationRequired
      || failure.httpStatus !== 200
      || calls !== 1) {
      throw new Error("Invalid envelope was not held for one-shot reconciliation");
    }
  });
}
