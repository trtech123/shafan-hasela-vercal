# Walk-in Payper activation, 1 December 2026

Production remains disabled for general-customer collection. Identified-customer routes and Rivhit are outside this release.

## Provider confirmation required before activation

Ask Payper support for written confirmation, for the existing Shafan HaSela account and credentials (do not send the credentials):

1. Does `POST /api/generate_invoice_receipt` with `customer_system_id: 244923`, no buyer identity or email, and `send_by_mail: false` issue an official Invoice-Receipt linked to customer card 244923? Which response fields identify the document and its public view/print URL?
2. Are the existing API user/key authorized for this endpoint? Is an outbound IP allowlist mandatory? If so, what approved connection option is available for Supabase Edge Functions, which have no fixed outbound IP?
3. Is there a read-only endpoint or merchant-portal view to confirm the customer-card association and to reconcile an uncertain response by `order_id` or document ID without issuing again?

The Pelecard/Payper wrapper used by the cash pilot sends the walk-in name, but not `customer_system_id`. A database marker of 244923 does not establish the provider-side link. The direct API request carries that ID and is the only route this candidate permits for broad cashier activation.

## Controlled cash acceptance

The existing pilot fence permits one cash sale only: active `טרופית` at `פודטראק`, original ₪4, general discount ₪3, final ₪1. It requires an authorized pilot actor, cash actually received, and transaction-specific approval before collection. The fixed request key prevents a second pilot sale after an uncertain response.

Before the attempt, confirm the cart, site, role, provider route, account card 244923, and absence of an existing pilot payment or unresolved document. After one approved attempt, compare the sale, cash payment, amount, Payper document number and URL, and card 244923 in the Payper portal. Open and print the official document through the receipt link. Do not retry an uncertain issuance.

After provider linkage is independently verified, configure the direct route and the customer-link verification flag. Keep `PAYPER_WALKIN_CASH_GENERAL_ACCESS_ENABLED=false` during the single-actor pilot. Only after its sale, payment, and provider card linkage reconcile may an approved release set that separate broad-access flag to `true` and verify ordinary cashier and admin access and instructor denial at the Edge Function and RPC. Credit requires a separate approved live transaction and Pelecard/Payper reconciliation before its UI and server gates are enabled for regular use.
