# Standalone POS release and historical attempt audit

## Production baseline and read-only evidence

- On 24 November 2026, the Production alias resolved to READY deployment `dpl_85q5oaUvY93f4UZD9WYeyHrEvq7B`, Git `1beb28c03d8e686c411ebad61a89dced382773fe`. The isolated payment branch includes that commit and its customer-classification changes. The customer migration `202611230006_customer_business_types.sql` is present in Production: both columns and its trigger function were observed.
- The TLS `verify-full`, read-only PostgreSQL audit at `C:\Users\nadav\AppData\Local\ShafanHasela\ProductionBackups\standalone-pos-preflight-20261124T132120Z.txt` found all required existing tables and columns. Neither proposed POS migration is present. RLS is enabled on the checked financial tables. CT20 register 004 is assigned to `GENERAL`, with zero unresolved physical intents and a valid unique register lock. The browser sale INSERT and the legacy paid-order RPC are closed. The detailed audit found no `sales` UPDATE RLS policy, despite the old UPDATE grants. No financial row timestamp changed since the 23 November 14:12:03 UTC logical backup start; counts remain 32 orders, 43 sales, 30 payments and 11 Payper ledger rows. One active עכו product was added after the older catalog snapshot. The older archive does not include the customer schema change, so a new encrypted logical backup and isolated restore are required before migration.
- The 16-attempt audit at `C:\Users\nadav\AppData\Local\ShafanHasela\ProductionBackups\standalone-pos-unresolved-20261124T125540Z.txt` identified 12 attempts for `admin1@test.com` and four for `cashier@test.com`, all hosted Pelecard POS, none CT20. The owner confirmed that Nurit uses both accounts. No database provider transaction ID is duplicated, and no local refund/void child record exists. These database checks do not replace provider confirmation of the final outcome.
- A new encrypted logical archive was created at `C:\Users\nadav\AppData\Local\ShafanHasela\PortableEncryptedBackups\production-20261124T132522Z.7z`, outside Git and OneDrive. Its SHA-256 is `D95DA4500947940EF03A8E7F4E448F5C4B101E3C4EDB52ACD13B95A7F0F2FA9F`; the EFS staging contains `roles.sql` and `database.dump`. The isolated, network-free restoration and migration rehearsal remain a release gate until their final PASS result is recorded. Archive integrity alone does not prove restorable financial data or roles.

## Six approved payments with unresolved Payper documents

| Payment | Amount | Sale | Ledger state | Reconciliation code | Provider document transaction |
| --- | ---: | --- | --- | --- | --- |
| `28b4786f-e722-40ae-9661-f3e805fc71bf` | ₪3.00 | RCP-1020 | `source_blocked` | `pre_dispatch_review_required` | none stored |
| `ddaa1d92-cef2-48be-b2b4-29e553a142a3` | ₪4.00 | RCP-1021 | `reconciliation_required` | `provider_document_rejected` | `3176264291` |
| `4a108cd6-d769-4d07-a193-0013b21a50ed` | ₪3.00 | RCP-1022 | `reconciliation_required` | `provider_document_rejected` | `3176648579` |
| `d6310784-144d-40e8-b5bd-c891fee63483` | ₪3.00 | RCP-1023 | `reconciliation_required` | `provider_response_uncertain` | `3182043940` |
| `e2f4cb9d-7bf5-4827-92cb-f0b6f6da1c79` | ₪0.15 | RCP-1024 | `source_blocked` | `manual_accounting_hold` | none stored |
| `53f4b390-2319-4822-aac2-308ff4b370a6` | ₪0.55 | RCP-1025 | `source_blocked` | `manual_accounting_hold` | none stored |

All six have `succeeded` payment status and a sale; none has a Payper document number in the internal ledger. Do not issue or resend a document until the Payper portal or provider API confirms whether an official document exists for each provider transaction and sale. The three `source_blocked` rows need their accounting hold reviewed separately. `provider_response_uncertain` especially requires an independent document lookup. No financial record was changed during this investigation.

## Ten attempts without a verified payment outcome

- `initiated`, with no provider session or sale: `a1abafa7-4171-4911-83d9-2b706417d051`, `2a5ebe1a-c84a-42b0-9c8b-7a293858f013`.
- `pending_provider`, with hosted session but no stored provider transaction ID or sale: `68a78d1c-8f79-4646-a5e4-4dfa201d20e8`, `2f937a41-66ea-4915-84d2-4599e77e1fcf`, `0d246cab-829e-420e-84d0-663b40ddb869`, `f4cad285-6a67-4c96-86bf-5e17e3d6bacd`, `222cda88-188a-405b-85ee-050140804db4`, `f7757a18-39f4-46b0-ba2f-d0a2a8e0ee73`, `9d6c8334-44f0-49d0-98b1-75b58fb1ec4f`, `8bed73d2-3d20-4ce2-a47a-b7a866e90ae8`.
- The stored hosted lookups include `expired`, `usable`, `425`, `510` and `301` states. None alone establishes a final no-charge result. Pelecard must be queried by each hosted transaction/session ID to establish whether a charge, reversal or refund exists. No retry, expiry rewrite or manual completion is authorized.

## Narrow duplicate prevention

- The old proposed migrations blocked **every** new standalone checkout by a cashier with any unresolved historical attempt. This would block Nurit on both accounts. They have not been applied.
- The revised `202611230007_standalone_noncard_uncertainty_guard.sql` serializes one checkout UUID across cash, hosted Pelecard and physical CT20. It rejects reuse of that UUID through another tender, including after refresh or by another cashier. Existing same-method request-key idempotency remains intact. A new, explicitly separate checkout has a new UUID and is not held by an old unrelated attempt. A database cannot infer human intent from two different UUIDs and an identical product list, so the cashier UI preserves the original UUID until the existing attempt is reviewed or an explicit new-sale action occurs.
- `202611230008_standalone_pos_verified_site.sql` verifies one canonical product site under catalog row locks before new standalone payment dispatch, freezes it on payment and sale and copies it to Payper source facts. It rejects missing, mixed, activity, `שטח` and `ויה פרטה` carts. Existing order collections bypass this standalone site gate. Historical rows remain unchanged and nullable. Standalone CT20 remains disabled until workstation/site selection is independently validated.
- The application shares the checkout UUID across tender methods, keeps it across refresh and after card approval, and clears it only on explicit new-sale/cancel action. The existing `pos_payment_in_progress` error code is preserved, so no Edge Function update is required for this change. No payment or document may be dispatched from the UI simply because a local button was clicked.

## Release gates and order

1. Confirm the live alias remains on the merged Production base. Run the fresh SELECT-only preflight immediately before release. It must show customer migration present, proposed POS objects absent, matching grants/RLS/locks, and no conflicting financial drift.
2. Create an encrypted logical backup of **current** Production outside Git and OneDrive. Keep EFS staging. Verify its SHA-256 and 7z integrity, then restore the real archive without network access and rehearse migrations 007 and 008 in the isolated database. Prove roles, privileges, RLS, triggers, financial links and counts. Storage objects and external provider settings remain outside this database backup.
3. Apply 007, verify three cross-tender request guards and permissions. Apply 008, verify the nullable site columns, five site triggers, historical counts and unchanged financial rows. Stop and roll back the failing transaction if any assertion fails. Do not remove a protective trigger to make an attempt pass.
4. Deploy only the merged application source after the database gates pass. Keep standalone CT20 and the unapproved tenders disabled. Check the live alias and order-payment, accounting, customer and attendance views read-only.
5. One live hosted-card cart and one live cash cart require separate approval specifying product, site, amount, customer email and actual cash tender. Verify one provider outcome, one sale, one official Payper Invoice-Receipt, linkage, email delivery and reports before declaring either method ready for regular use. Never retry an uncertain attempt or issue another document automatically.

Application rollback must preserve financial records and database evidence. A database rollback may remove only additive triggers/functions and nullable columns after confirming no new row uses `pos_site`; it must not erase a verified site or payment. The six Payper exceptions and ten uncertain attempts are a separate controlled reconciliation workstream.
