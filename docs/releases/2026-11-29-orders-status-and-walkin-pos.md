# Orders status display and anonymous POS preflight

## Release base

The Production Vercel alias `shafan-hasela-vercal.vercel.app` resolved on 29 November 2026 to READY deployment `dpl_7cP5iA1Wop6gTTbvdDd4V2NHzTfA`, source `331ea1d734830d62c789b4959cb6820ad23d5cb3`. This branch starts at that commit and contains none of the separate field collection candidates.

## Orders table

`orders.status` is an order workflow label. `get_order_financial_badges` derives payment state from verified transactions. The table rendered both in adjacent columns; an order with legacy status `שולם` and a verified paid payment therefore showed the same business fact twice. The mobile card also rendered both. `OrderStateSummary` now uses one responsive area, suppresses only the redundant legacy `שולם` when the verified summary is `paid`, and labels both values when they differ. No database status is changed. Signature status is not affected.

## Standalone POS without identified billing

Standalone POS already supports no linked order and no customer card, and `sales` does not require a customer reference. That is distinct from **no invoice billing details**. Current cashier dialogs require billing name, nine digit identity and email. More importantly, the server validates those fields before a Pelecard reservation (`pelecard-pos-payment/pos-handler.ts`), the POS SQL Payper source gates require them (`202611020001_pos_pelecard_intents.sql`), and cash/check collection requires them in both the RPC (`202611150001_payper_check_payments.sql`) and document serializer (`_shared/payper/noncard.ts`). The card document serializer requires name and identity too (`_shared/payper/provider.ts`). Removing only the UI fields would either fail before payment or create an unresolved financial/document state.

The [official Payper site](https://payper.co.il/marketing/article/חשבונית_ירוקה_למסעדות) describes casual customer invoice-receipts, but the [public Apiary page](https://payperapis.docs.apiary.io/) exposes only a JavaScript-disabled shell to our read-only documentation tools. Existing successful request examples and tests all include identified billing; none prove an anonymous API payload, whether blank `customer_unique_id` is accepted, or how a document is delivered without email. No placeholder identity, fake customer record, speculative API call, or provider charge was introduced.

**POS walk-in release gate:** obtain a merchant-specific verified Payper/Pelecard payload and response for an anonymous invoice-receipt (including empty/missing identity and email), and accounting approval of which sale types and amount limits qualify. Then implement the optional billing mode across cashier UI, server validation, SQL source freeze and Payper serializer in one gated release; test cash and hosted card success, provider uncertainty, idempotency, receipt status, and documents. Until then the current identified-billing path remains intact, and this branch's order display fix can release alone.
