# Walk-in Payper activation, 1 December 2026

Production remains disabled for general-customer collection. Identified-customer routes and Rivhit are outside this release.

Payper has now confirmed for this merchant that `customer_system_id=244923` links the document to the existing general-customer card, identity/email are optional, `send_by_mail=false` is supported, both line arrays are required, and the response provides the official document link and identifiers. API module, production mode, and an approved source IP remain required. This confirmation resolves the request-format question but does not prove that the currently deployed Edge Function has a permitted outbound IP or that the merchant credentials can call the API. The browser session did not allow a read-only portal inspection on 1 December; no API operation was invoked and no document was created.

At the 1 December check the production alias pointed to `dpl_C3ZnhzeCfqdTNHS6sUymLvRTF85Y`. Raw SHA-1 hashes of the deployed source matched this branch's `CashRegister.jsx`, Payper issuance worker, Pelecard POS handler, walk-in migration, and Rivhit cron source. The deployed `payper-noncard-collection/index.ts` matched this branch's pre-change base exactly; its only candidate changes are the walk-in cash gates. Recheck the alias and concurrent work immediately before any deployment.

Later on 1 December, CT20 release `8fb3c0b593ef17e5f4926e4825b5e10b2adc9e63` became Production deployment `dpl_H7MNDU9tyctMhm1vYmbLa3saSzri`, with migration `202612010001_ct20_order_full_balance.sql`. The integration branch `codex/pos-walkin-ct20-integration-20261201` is based on that commit and cherry-picks the four walk-in commits without conflicts. The original walk-in branch and commit identities remain intact. Recheck the live alias again before activation because concurrent releases may continue.

## Verified provider contract and read-only probes

The live [Payper API documentation](https://payperapis.docs.apiary.io/#reference/generate-documents/create-invoice-receipt/create-invoice-receipt) describes `POST /api/generate_invoice_receipt` with `customer_system_id` as the system ID of an existing customer, alternatively to buyer identity. `send_by_mail` defaults to false and requires a customer email only when true. A successful result carries `document_id`, `document_system_id`, and `document_link`. This verifies the documented request shape, not this merchant account's authorization or actual card linkage.

Two Payper API operations are read-only in effect despite using HTTP POST; neither generates a document:

- `POST https://app.payper.co.il/api/get_customer_details` with `api_user` and `system_id: "244923"` returns `customer_system_id`, name and contact details. See [Get customer details](https://payperapis.docs.apiary.io/#reference/customers/get-customer-details/get-customer-details).
- `POST https://app.payper.co.il/api/customer_invoices` with `api_user`, `system_id: "244923"`, and `from_date` in `dd-mm-yyyy` returns the existing invoice list. See [Get customer invoices](https://payperapis.docs.apiary.io/#reference/customers/get-customer-invoices-from-given-date/get-customer-invoices). Capture a pre-pilot baseline and compare it with the single pilot document after issuance.

Both calls require the existing `API_KEY` header and an allowed source IP. Never send credentials to a browser console, chat, audit log, or unapproved origin. The documented API setup requires an IP on the allowed list; Supabase Edge Functions have no stable outbound IP, so the merchant-specific approved network path remains to be confirmed before calling Payper from Production.

## Merchant connection checks before activation

The following checks still need actual merchant-account evidence, without logging credentials:

1. Verify that the existing API user/key can call `get_customer_details` for card 244923 and `customer_invoices`, from the same approved outbound path that will generate documents. Confirm API module active and sandbox disabled in the merchant configuration.
2. Identify the existing approved source IP or network path for the Production Edge Function. Supabase Edge has no stable outbound IP. Keep the direct route disabled until a stable approved path is demonstrated; do not replace an IP allowlist with `**`.
3. For an uncertain generation response, inspect the card's invoice list and merchant portal by `order_id`/sale reference before any new issuance. The provider offers no native idempotency key; the local ledger permanently blocks automatic retry after dispatch.

The card candidate now has an independent `PAYPER_WALKIN_CARD_PILOT_ENABLED` actor gate and `PAYPER_WALKIN_CARD_GENERAL_ACCESS_ENABLED` broad gate. The latter also requires `PAYPER_WALKIN_CUSTOMER_LINK_VERIFIED=true`; the front end additionally requires `VITE_POS_WALKIN_CARD_ENABLED=true` and a positive server capability. Cash and card broad gates are separate. Leave every new flag false until its own live acceptance succeeds.

The existing `payper-noncard-collection` Edge Function has an admin-only `walkin_provider_preflight` action. It calls only Payper's read-only `get_customer_details` endpoint from the real Edge network path, using existing secrets, and returns only `reachable` and `customerMatched`. It creates no invoice, payment, or customer. A successful result is a required connectivity check, not proof that document issuance has succeeded; the one-time live cash pilot remains necessary before broad cash activation. Do not run the probe until this function version is deployed in an exclusive release window. A failed result leaves every walk-in collection gate off.

The Pelecard/Payper wrapper used by the cash pilot sends the walk-in name, but not `customer_system_id`. A database marker of 244923 does not establish the provider-side link. The direct API request carries that ID and is the only route this candidate permits for broad cashier activation.

## Configuration prepared, not applied

For the single cash pilot, only after Payper confirms the merchant account and network path: keep `PAYPER_WALKIN_CARD_ENABLED=false` and `PAYPER_WALKIN_CASH_GENERAL_ACCESS_ENABLED=false`; use the direct route with `PAYPER_WALKIN_CASH_DIRECT_ENABLED=true` and `PAYPER_WALKIN_CASH_WRAPPER_ENABLED=false`. Require valid existing `PAYPER_DIRECT_API_KEY` and `PAYPER_DIRECT_API_USER`, `PAYPER_WALKIN_ENABLED=true`, `PAYPER_WALKIN_CASH_ENABLED=true`, `PAYPER_WALKIN_PILOT_ENABLED=true`, and `PAYPER_WALKIN_TEST_ACTOR_ID` equal to the verified administrator performing the discounted pilot. Set the database control to `customer_system_id=244923` only after a fresh read-only preflight; its enabled state and activation timestamp are financial gates, so apply them in the controlled activation window. The pilot UI needs `VITE_POS_WALKIN_CASH_ENABLED=true` and `VITE_POS_WALKIN_CASH_PILOT_ENABLED=true` in a coordinated application deployment. Keep the customer-link verification and broad-access flags false until the provider-side document is observed on card 244923.

After a successful single pilot, turn off the pilot flag, set the customer-link verification and broad cash-access flags, and deploy the matching UI flag in an exclusive release window. The Edge Function role gate and database RPC allow `admin`/`cashier` only; `authenticated` users cannot execute the RPC directly. Verify this again against the live schema and with an ordinary cashier session before routine use. Do not enable general-customer card flags until its own authorized live test passes.

## Controlled cash acceptance

The existing pilot fence permits one cash sale only: active `טרופית` at `פודטראק`, original ₪4, general discount ₪3, final ₪1. It requires an authorized pilot actor, cash actually received, and transaction-specific approval before collection. The fixed request key prevents a second pilot sale after an uncertain response.

Before the attempt, confirm the cart, site, role, provider route, account card 244923, and absence of an existing pilot payment or unresolved document. After one approved attempt, compare the sale, cash payment, amount, Payper document number and URL, and card 244923 in the Payper portal. Open and print the official document through the receipt link. Do not retry an uncertain issuance.

After Payper confirms the merchant account and approved network path, use only the direct route for the pilot. Set `PAYPER_WALKIN_CASH_GENERAL_ACCESS_ENABLED=false` during the single-actor pilot. Only after its sale, payment, and provider card linkage reconcile may an approved release set that separate broad-access flag to `true` and verify ordinary cashier and admin access and instructor denial at the Edge Function and RPC. Credit requires a separate approved live transaction and Pelecard/Payper reconciliation before its UI and server gates are enabled for regular use.
