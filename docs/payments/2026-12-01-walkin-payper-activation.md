# Walk-in Payper activation, 1 December 2026

Production remains disabled for general-customer collection. Identified-customer routes and Rivhit are outside this release.

## Verified provider contract and read-only probes

The live [Payper API documentation](https://payperapis.docs.apiary.io/#reference/generate-documents/create-invoice-receipt/create-invoice-receipt) describes `POST /api/generate_invoice_receipt` with `customer_system_id` as the system ID of an existing customer, alternatively to buyer identity. `send_by_mail` defaults to false and requires a customer email only when true. A successful result carries `document_id`, `document_system_id`, and `document_link`. This verifies the documented request shape, not this merchant account's authorization or actual card linkage.

Two Payper API operations are read-only in effect despite using HTTP POST; neither generates a document:

- `POST https://app.payper.co.il/api/get_customer_details` with `api_user` and `system_id: "244923"` returns `customer_system_id`, name and contact details. See [Get customer details](https://payperapis.docs.apiary.io/#reference/customers/get-customer-details/get-customer-details).
- `POST https://app.payper.co.il/api/customer_invoices` with `api_user`, `system_id: "244923"`, and `from_date` in `dd-mm-yyyy` returns the existing invoice list. See [Get customer invoices](https://payperapis.docs.apiary.io/#reference/customers/get-customer-invoices-from-given-date/get-customer-invoices). Capture a pre-pilot baseline and compare it with the single pilot document after issuance.

Both calls require the existing `API_KEY` header and an allowed source IP. Never send credentials to a browser console, chat, audit log, or unapproved origin. The documented API setup requires an IP on the allowed list; Supabase Edge Functions have no stable outbound IP, so the merchant-specific approved network path remains to be confirmed before calling Payper from Production.

## Provider/account confirmation required before activation

Ask Payper support for written confirmation, for the existing Shafan HaSela account and credentials (do not send the credentials):

1. Confirm that the documented `customer_system_id: 244923` request will attach the official Invoice-Receipt to customer card 244923 for this merchant account, without buyer identity or email.
2. Confirm that the existing API user/key are authorized for document generation and the two read-only customer operations. Identify the approved source IP or network path for Supabase Edge Functions; do not create a new key unless Payper requires it.
3. Confirm a read-only way to reconcile an uncertain document-generation response by `order_id` or document ID, without issuing again. `customer_invoices` can check the card's invoice history, but the contract does not establish that it is a definitive transaction-status lookup.

The Pelecard/Payper wrapper used by the cash pilot sends the walk-in name, but not `customer_system_id`. A database marker of 244923 does not establish the provider-side link. The direct API request carries that ID and is the only route this candidate permits for broad cashier activation.

## Controlled cash acceptance

The existing pilot fence permits one cash sale only: active `טרופית` at `פודטראק`, original ₪4, general discount ₪3, final ₪1. It requires an authorized pilot actor, cash actually received, and transaction-specific approval before collection. The fixed request key prevents a second pilot sale after an uncertain response.

Before the attempt, confirm the cart, site, role, provider route, account card 244923, and absence of an existing pilot payment or unresolved document. After one approved attempt, compare the sale, cash payment, amount, Payper document number and URL, and card 244923 in the Payper portal. Open and print the official document through the receipt link. Do not retry an uncertain issuance.

After Payper confirms the merchant account and approved network path, use only the direct route for the pilot. Set `PAYPER_WALKIN_CASH_GENERAL_ACCESS_ENABLED=false` during the single-actor pilot. Only after its sale, payment, and provider card linkage reconcile may an approved release set that separate broad-access flag to `true` and verify ordinary cashier and admin access and instructor denial at the Edge Function and RPC. Credit requires a separate approved live transaction and Pelecard/Payper reconciliation before its UI and server gates are enabled for regular use.
