# Walk-in POS without personal billing details — verified contract boundary

Production UI base: Vercel deployment `dpl_9bA3knYBdymBCToPGcUDSHE4gdiK`, source commit `78f466f873296772725d7efa0e3306aa13185d51`. This branch makes no payment, schema, flag, or Production change.

## What the official APIs actually support

- [Payper's direct Generate Invoice-Receipt API](https://payperapis.docs.apiary.io/#reference/generate-documents/create-receipt/create-invoice-receipt) documents `customer_unique_id` or `customer_mail` as conditional identifiers and `customer_system_id` as an alternative for an **existing Payper customer**. It requires `customer_name` when it creates a new customer. `send_by_mail` defaults to false and requires an email when true. A successful response carries `document_id`, `document_system_id`, and `document_link`. This could support a *pre-existing, accountant-approved* Payper walk-in account without asking the shopper for personal details. The docs do not establish that one already exists for this merchant or that using it is approved.
- [Pelecard's CreatePayperInvoice wrapper](https://docs.pelecard.com/documentation/create-payper-invoice-api/) is the API the current cashier integrations call. Its `DataPayper` contract marks `customer_name` required and either `customer_mail` or `customer_unique_id` conditionally required (the latter condition can depend on Payper settings). It does not document `customer_system_id`. The current verified cash and card request examples use personal/organization identity and email. Do not transplant the direct Payper API's `customer_system_id` field into the Pelecard wrapper.
- The existing receipt screen can open and print a saved official `documentUrl` when the Payper ledger reports success. It also offers a separate internal sale printout; that is **not** the accounting document. A no-email cashier path would need to present the official link to the cashier, preserve it in the ledger, and never imply that Payper emailed it.

## Current application boundaries

- Standalone `sales` already have no required customer FK. The cart already supports no linked order and creates no customer card.
- `PaymentScreen.jsx`, `payperBilling.js`, `pelecard-pos-payment/pos-handler.ts`, `reserve_pos_pelecard` / `freeze_payper_source` in `202611020001_pos_pelecard_intents.sql`, `reserve_payper_noncard_sale` in `202611150001_payper_check_payments.sql`, and both Payper serializers currently require identified billing. This prevents an anonymous payment from being finalized without a supported document source. The existing request key and Payper ledger guard duplicate charges and documents.
- The direct Payper API uses different authentication (`API_KEY`, `api_user`, and an allowlisted IP) from the merchant's current Pelecard wrapper credentials. A switch to it is a new integration and cannot be treated as a request-field change.

## Decision and activation conditions

No anonymous POS collection implementation is safe to enable from the verified evidence alone. Either obtain a provider-confirmed wrapper payload for an approved Payper walk-in account with no shopper identity/email, or establish and verify the direct Payper API integration and the real `customer_system_id` of an accountant-approved generic account. Confirm which sale types and amounts qualify with the accountant, including any identification threshold. Do not invent an identity, use another person's record, or create a placeholder customer in the application's `customers` table.

When the route is verified, implement it as a separate POS-only mode behind a default-off server flag. Preserve the current identified-billing path and all order/business billing requirements. Before enabling it, test cash and hosted Pelecard separately, server-side payment verification, sale and document link persistence, cashier/admin authorization, no instructor access, official-link printing, retries/uncertain provider results, and one payment/one document per request key. No provider charge or document request is part of this investigation.
