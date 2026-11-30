# Standalone POS release and historical attempt audit

## 30 November 2026 verified interruption and newer Production source

The operator's EFS audit `standalone-pos-interrupted-poststate-20261129T235504Z.txt`
was read in full. Its single read-only row at 23:55:17 UTC reports both 007/008
functions, site columns and migration triggers absent; instructor and Rivhit
guards present; 35 orders, 43 sales, 30 payments, 11 Payper documents, 16
historical exceptions, zero unresolved physical intents and zero timestamped
financial rows after the 29 November backup start. The transaction ended with
`ROLLBACK` because the audit itself used a read-only transaction. Thus the
interrupted attempt left no committed POS migration in the checked schema.

The Vercel Production alias subsequently resolved to READY deployment
`dpl_H9dqchmPYydbchm6Lt1vB9KxkoPg`, source
`44e9f72bd767c958fbcf75167cf830e93e6ea6ad` from the separate walk-in
workstream. The isolated POS candidate merges that exact commit on top of the
physical-collection role guard. It preserves the new document visibility and
walk-in code while retaining the checkout request key until an explicit new
sale. Migration `202611290003_pos_walkin_payper_direct.sql` is a separate,
default-disabled feature and is **not** part of the approved 007/008 release.
The combined 124-migration local schema rehearsal applies that migration
before the atomic 007/008 bundle, demonstrating compatibility if it is already
present. Its synthetic walk-in product must have a verified product site;
activity-only walk-in sales remain outside the 007/008 verified-site scope.

The PowerShell 5.1 NOTICE regression fixture passes. The reviewed 007/008
source SHA-256 values still match the apply script's pins. The corrected
runner repeats all Production preconditions inside one transaction and stops
on a nonzero `psql` exit code with `ON_ERROR_STOP=1`. No second Production
migration or application deployment has occurred in this workstream.

On this merged candidate, the complete release suite passed: 11 real Chromium
signature/PDF tests and 1,483 other Vitest tests across 199 files. Lint and
build passed. The atomic 124-migration full-schema rehearsal passed with 97
tables, 357 functions, 150 RLS policies, 157 triggers, 1,412 validated
constraints and zero unvalidated constraints. The only rehearsal adjustment
was to use a synthetic active product with a verified `עכו` site for the
separately disabled walk-in case, matching 008's product-only site rule.

## 30 November 2026 interrupted Production attempt

The first atomic 007/008 attempt stopped in Windows PowerShell 5.1 after a
PostgreSQL `NOTICE` from the in-transaction precondition. The EFS audit
`standalone-pos-release-20261129T234248Z.txt` ends after `BEGIN`, timeout
settings, financial table locks, the temporary baseline table and its digest
block; it contains no `COMMIT`. No local `psql` migration process remains.
This is evidence of interruption, **not** a substitute for a fresh database
poststate query. Do not retry the migration until
`run-standalone-pos-preflight.ps1 -InterruptedPoststate` returns PASS and its
audit shows the 007/008 objects absent, 35/43/30/11 historical counts,
16 historical exceptions, no unresolved physical intent and zero timestamped
financial-row drift since the 29 November physical backup.

The wrapper error was caused by `2>&1` converting native `psql` stderr into a
PowerShell `NativeCommandError` while `$ErrorActionPreference` was `Stop`.
The corrected wrapper uses `Continue` only while collecting the native output,
then restores the prior preference. It preserves `ON_ERROR_STOP=1` and stops
on a missing or nonzero native exit code. A Windows PowerShell 5.1 local
fixture proved a zero-exit NOTICE continues and a simulated SQL-error exit
stops. The full 123-migration schema rehearsal also parsed the read-only
interrupted-state query. No second Production migration attempt has run.

## 30 November 2026 atomic recovery update

The active Production alias moved to READY Vercel deployment
`dpl_GN8HHwdrCn2xBxeeeEdpgEhdcSWG`, created through the CLI from the
physical-collection role worktree at `3963421`. Its deployed CashRegister,
Pelecard POS API and live handler file hashes match that source. The isolated
POS release candidate now merges `3963421` after its original `18fd2d1`
baseline. It retains the newer admin/cashier-only physical collection guard;
shift managers and instructors are not given POS collection access.

The physical Supabase backup from 29 November 17:33:37 UTC has Restore
available. The latest read-only SQL Editor sample on 30 November (Israel)
showed 35 orders, 43 sales, 30 payments, 11 Payper ledger rows, zero unresolved
physical intents, Rivhit and instructor guards present, and both POS migration
functions absent. The backup is a catastrophic fallback only. An in-place
restore would discard later writes; clone restore can start copied Cron or
webhooks before isolation, so neither is the routine rollback for this release.
Storage objects and external provider state are outside the database backup.

`build-standalone-pos-atomic.mjs` now builds one transaction from unchanged
007/008 source hashes. It locks the financial tables, checks the live schema,
permissions, historical counts and post-backup drift, hashes seven financial
tables before and after, verifies both migration postconditions, then commits
once. A failed assertion or connection closure before COMMIT rolls the entire
transaction back. Offline full-schema rehearsal injected a failure immediately
before COMMIT and proved both migrations absent afterward while Rivhit and the
instructor guard remained. The same bundle then applied successfully on the
combined 123-migration schema with no historical financial-row change.

The reviewed inverse in `supabase/rollbacks/202611230007_008_standalone_pos_before_first_sale.sql`
removes only the 007/008 triggers, functions and nullable columns, in one
transaction, **only if both `pos_site` columns have no values**. Offline tests
proved it refuses to remove a site-frozen payment and succeeds before any new
sale. After the first new site-frozen payment, rollback is application-only:
retain the additive database protections and financial data, return the domain
to the prior READY deployment, and investigate. Never run the schema inverse
or a physical restore after new transactions as an automatic recovery step.

The precondition and inverse scripts do not alter historical payment rows.
No new logical backup was requested or created. The remaining release gates
are the final full Vitest run after merging the newly deployed role guard, a
fresh full Production preflight immediately before the atomic transaction,
post-migration verification, and application deployment plus nonfinancial
smoke tests. Earlier NO-GO statements below record historical decisions and
are superseded by this section only when those final gates pass.

## 29 November 2026 current Production recheck

The isolated integration worktree `codex/standalone-pos-live-20261129` starts at
Production commit `18fd2d1d4814c58cd359bfd0407eb4948eafbf2a` and merges
the prepared standalone POS candidate. The only content conflict was the
cashier role check; the resolution retains order collection and permits only
admin/cashier roles for standalone POS. Instructor and shift-manager POS
collection remain unavailable. No Production application deployment was made.

Read-only SQL Editor checks found 35 orders, 43 sales, 30 payment transactions,
11 Payper ledger rows, 16 historical hosted exceptions, and no unresolved CT20
intent. POS migrations 007/008 are absent. The Rivhit catalog-site column and
trigger are present, as are financial RLS and the browser financial-writer
revocations. During the recheck, the separately prepared instructor physical
collection function and trigger appeared in Production; the active Vercel
deployment remained `dpl_6UsEDShN1RCkpjbapZAxRbmYZwHs`. A final release
preflight must confirm the function body, grants, trigger and current state.

Supabase lists a physical backup from 29 November at 17:33:37 UTC with Restore
available. Timestamp checks of orders, sales, payments, Payper ledger and
physical intents found no rows changed after that backup. This is not a proof
against deleted rows or changes without maintained timestamps. The physical
restore has not been rehearsed with outbound effects contained. Supabase's
restore-to-new-project path can start copied Cron/webhook work before the copy
can be isolated; therefore it is not an approved rehearsal for this payment
project. The old 25 November portable archive is superseded. The Production
writer script now stops before any SQL rather than using that archive.

The merged worktree passed lint, build, 11 Chromium PDF/signature tests,
1,456 other Vitest tests, 37 focused POS tests, 17 physical-server authorization
tests, the isolated payment-migration test, and the full 123-migration schema
rehearsal (95 tables, 352 functions, 150 policies, 156 triggers, zero
unvalidated constraints). The new preflight SQL uses the 35-order baseline
and 29 November backup timestamp. The additional Supabase browser check later
confirmed the instructor trigger was enabled, with unchanged 35/43/30/11
counts and no timestamped payment change since the physical backup.

**Release remains NO-GO until a tested, external-effect-safe recovery method
or a separately rehearsed transaction-safe schema rollback is available, and
a final fresh preflight passes immediately before writing.** No charge, cash
sale, Payper document, migration, or new application deployment was made by
this workstream.

## 29 November 2026 recovery decision — no new local backup

The operator elected not to make another local backup or pursue IPv6, SSH tunnels, or new servers. This does not waive the release recovery gate. The latest verified portable archive remains `production-20261125T121600Z.7z` (SHA-256 `C56232330D7760098EF20AF3E2DB59762A023A3E972147E9ECCD6601AAE16F52`). It predates the subsequently observed Rivhit/revenue schema, so its successful offline restore does not prove recovery of today's Production schema. Failed later pg_dump staging files are not backups. The pinned release preflight and apply script must not be used to treat the older archive as current.

The Supabase paid-plan physical-backup mechanism may offer daily restore or restore to a new project, but the current project's latest completed backup and restore point have not been independently verified in this session. An in-place restore replaces later database changes. A physical restore to a new project starts copied `pg_cron`/`pg_net` jobs before they can be disabled; this project has jobs that call payment/document workers, so that path is not an isolated rehearsal without additional containment. Storage objects, Edge Functions, external provider settings, and custom-role passwords are not fully covered by database backups. No physical restore has been rehearsed here.

**NO-GO for POS migrations 007/008 and application deployment until a current, restorable recovery point covering the live schema and financial rows is verified, its external-effect isolation is established, and a fresh read-only Production preflight passes.** The old local archive remains retained. Neither application-only deployment nor removal of the release guards is an approved workaround. If a migration fails, stop before the next migration or app deployment and preserve the SQL audit. Do not restore Production automatically: identify the affected objects and post-backup financial changes first. Existing provider attempts and Payper exceptions remain held; no retry, charge, or document issuance follows from this assessment.

Vercel's live Production alias resolves to READY deployment `dpl_7cP5iA1Wop6gTTbvdDd4V2NHzTfA`, source `331ea1d734830d62c789b4959cb6820ad23d5cb3`. This and Rivhit source `96acbeef8eed8023a81901b6bcb3bb64d363ff4e` are ancestors of the clean POS integration branch at `c600c00f086d48eca06a9762454304ee20f9d592`; no merge conflict or overwrite is present. Local 29 November checks passed lint, build, isolated migration tests, the 121-migration full-schema rehearsal (95 tables, 349 functions, 150 policies, 153 triggers, zero unvalidated constraints), and 28 focused POS tests. The fresh full Vitest run did not complete in this environment; Chromium PDF tests failed to launch under the restricted runner and a second permitted run stalled. The prior full-suite PASS predates this assessment and is retained as historical evidence, not a fresh result. Direct Supabase browser access was unavailable, so no current physical-backup inventory or fresh Production SQL preflight was verified. These test/access limits independently prevent a release claim.

## Production baseline and read-only evidence

- A later `pg_dump` connection closed with `SSL SYSCALL error: EOF detected` while copying `cron.job_run_details`. The retained 13:29 UTC staging dump has a valid table of contents including this table, so the table has been dumpable; the later error alone does not identify a corrupt table or distinguish a network reset, server resource event, and timeout. No failed staging file is deleted or used as a verified backup. The isolated backup variant `scripts/payments/new-production-logical-backup-no-cron-history.ps1` excludes **only** `cron.job_run_details` row data, checks that `pg_cron`, `cron.job` schedules and every named financial data section remain in the archive, and retains the EFS staging. The isolated restore must prove `cron.job` and the empty history table exist, all financial links and roles/RLS/triggers survive, and POS 007/008 work on this exact newer schema. Historical Cron execution rows will not be recoverable from the new portable archive; older retained backups preserve their earlier history. No Cron schedule or Production setting is changed.

- At 13:16 UTC the Production alias moved again to READY deployment `dpl_7cP5iA1Wop6gTTbvdDd4V2NHzTfA`, Git `331ea1d734830d62c789b4959cb6820ad23d5cb3` (historical revenue report). This commit is merged into the isolated POS candidate. The merged 121-migration full-schema rehearsal and dedicated revenue-report SQL test passed. The later deployment further confirms that the 12:48 UTC database audit cannot serve as the final release preflight.
- A direct read-only Supabase SQL Editor query at 13:26 UTC returned 33 orders, 43 sales, 30 payments, 11 Payper ledger rows and zero timestamped financial-row changes since the 12:16 UTC backup start. A second SELECT confirmed customer/signature schema, absence of POS 007/008, and presence of the Rivhit site RPC, monthly report RPC, activity site column, daily batch table, accountant group table, and revenue report RPC. Thus the old backup cannot restore the **current schema**, even though its financial rows still match. Production POS migration is stopped until a new encrypted backup and no-network restore of this post-Rivhit schema pass, followed by a fresh preflight and migration-order rehearsal. No Production migration was run.

- On 25 November at 12:57 UTC a concurrent CLI deployment changed the live alias to READY `dpl_BpT49KchaYNXUfAL8mko8dZim9aA`. The uploaded cashier source was matched to commit `96acbeef8eed8023a81901b6bcb3bb64d363ff4e` from the Rivhit workstream. The isolated POS candidate `codex/payment-safety-after-rivhit-20261125` now descends from that commit and preserves its cashier site selection, reports, customer, signature, and existing payment changes. The Rivhit application deployment occurred after the 12:16 UTC backup and 12:48 UTC database audit. A new read-only audit must establish whether any database schema or financial row changed afterward. If Rivhit database objects are present, stop: take a new backup and rehearse the exact migration order against it. The release SQL precondition now enforces this stop.
- The merged source passed 11 real Chromium PDF tests and 1,446 other Vitest tests, plus lint, build, migration tests and the full-schema rehearsal (120 migrations, 95 tables, 348 functions, 150 policies, 153 triggers, 1,395 constraints, zero unvalidated). Chromium required the authorized local test environment; its restricted sandbox launch failed before rendering. No Production payment, migration or deployment was performed in this workstream.

- On 25 November 2026, the Production alias changed to READY deployment `dpl_BToJ7GsqKd7XiJtJmFjwHKN8oH4f`, Git `b06551255aa99537ede32b567c68a1c79e43c3cd` from the order-signature workstream. That commit is now an ancestor of the isolated POS candidate through a clean merge; the signature source and its additive schema are preserved. No POS application deployment has occurred.
- The replacement encrypted logical archive is `C:\Users\nadav\AppData\Local\ShafanHasela\PortableEncryptedBackups\production-20261125T121600Z.7z`, SHA-256 `C56232330D7760098EF20AF3E2DB59762A023A3E972147E9ECCD6601AAE16F52`. Its EFS staging has `roles.sql` and `database.dump`. The operator verified the archive password and full no-network restore, including 33 orders, 43 sales, 30 payments, 11 Payper rows, ORD-1066 with no financial links, and migrations 007/008 without historic row changes. An independent no-network restore from EFS staging passed the exact release preconditions, both migrations and both postcondition assertions. The archive contains the live signature response table and RPC. Storage objects and external settings remain outside this logical backup.
- The reviewed SELECT-only Production audit is `C:\Users\nadav\AppData\Local\ShafanHasela\ProductionBackups\standalone-pos-preflight-20261125T124843Z.txt`, SHA-256 `FCAFDC3268F3762E3E0792AC4C180C5D6FC543D8297A820B08CCBC22B7F1B542`. It found the POS objects absent, customer schema present, financial RLS and CT20 004 lock valid, 16 hosted attempts and six Payper exceptions unchanged, counts 33/43/30/11 and zero financial-row changes since the new backup began. The release runner repeats those facts immediately before writing.
- On 24 November 2026, the Production alias resolved to READY deployment `dpl_85q5oaUvY93f4UZD9WYeyHrEvq7B`, Git `1beb28c03d8e686c411ebad61a89dced382773fe`. The isolated payment branch includes that commit and its customer-classification changes. The customer migration `202611230006_customer_business_types.sql` is present in Production: both columns and its trigger function were observed.
- The TLS `verify-full`, read-only PostgreSQL audit at `C:\Users\nadav\AppData\Local\ShafanHasela\ProductionBackups\standalone-pos-preflight-20261124T132120Z.txt` found all required existing tables and columns. Neither proposed POS migration is present. RLS is enabled on the checked financial tables. CT20 register 004 is assigned to `GENERAL`, with zero unresolved physical intents and a valid unique register lock. The browser sale INSERT and the legacy paid-order RPC are closed. The detailed audit found no `sales` UPDATE RLS policy, despite the old UPDATE grants. No financial row timestamp changed since the 23 November 14:12:03 UTC logical backup start; counts remain 32 orders, 43 sales, 30 payments and 11 Payper ledger rows. One active עכו product was added after the older catalog snapshot. The older archive does not include the customer schema change, so a new encrypted logical backup and isolated restore are required before migration.
- The 16-attempt audit at `C:\Users\nadav\AppData\Local\ShafanHasela\ProductionBackups\standalone-pos-unresolved-20261124T125540Z.txt` identified 12 attempts for `admin1@test.com` and four for `cashier@test.com`, all hosted Pelecard POS, none CT20. The owner confirmed that Nurit uses both accounts. No database provider transaction ID is duplicated, and no local refund/void child record exists. These database checks do not replace provider confirmation of the final outcome.
- The previous encrypted logical archive was `C:\Users\nadav\AppData\Local\ShafanHasela\PortableEncryptedBackups\production-20261124T212117Z.7z`, outside Git and OneDrive. Its independently checked SHA-256 was `C21EFF12E4E98FF761699F2C7B7B0E436455EA096C668B1331A4485E97144223`. The archive and EFS staging remain retained for audit; they no longer satisfy the current release baseline because ORD-1066 was created afterward.
- The fresh TLS `verify-full`, SELECT-only audit `C:\Users\nadav\AppData\Local\ShafanHasela\ProductionBackups\standalone-pos-preflight-20261124T235411Z.txt` was reviewed on 25 November: customer migration present; both POS migrations absent; RLS and CT20 lock valid; 16 historical hosted attempts and six document exceptions unchanged; 32 orders, 43 sales, 30 payments and 11 Payper rows; zero financial row drift since the current backup began at 21:21:17 UTC. The audit SHA-256 is `2CB849E55B5045F8C143381A96BD88CB32B6A81444260CBA86F1DC4412F771F8`. The release runner repeats these gates immediately before writing.
- The release preconditions, migrations 007/008 and their postcondition assertions were also applied in order to the EFS-staged current Production dump inside a no-network container. All five stages passed; no Production connection was used.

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
- `202611230008_standalone_pos_verified_site.sql` verifies one canonical product site under catalog row locks before new standalone payment dispatch, freezes it on payment and sale and copies it to Payper source facts. It rejects missing, mixed, activity, `שטח` and `ויה פרטה` carts. Existing order collections bypass this standalone site gate. Historical rows remain unchanged and nullable. Standalone CT20 remains disabled at the server (`posEnabled = false`) and behind the separate, unset `VITE_STANDALONE_CT20_ENABLED` UI gate until workstation/site selection is independently validated. Existing order CT20 availability is unchanged.
- The application shares the checkout UUID across tender methods, keeps it across refresh and after card approval, and clears it only on explicit new-sale/cancel action. The existing `pos_payment_in_progress` error code is preserved, so no Edge Function update is required for this change. No payment or document may be dispatched from the UI simply because a local button was clicked.

## Release gates and order

Migration 007/008 has **not** been applied to Production. `npm run test:release` runs the browser PDF tests before the rest of Vitest. The merged candidate passed the complete suite and the other local gates recorded above. No renderer or signature-security logic was changed for this release.

The earlier drift was the creation of ORD-1066 on 25 November at 09:31:58 UTC: ₪9,750, pending approval, legacy payment-status text "צ'ק", but no sale, payment or Payper document. The new archive and the fresh read-only audit include that order. The normal release preconditions require its exact state and reject any new financial drift. No migration or application deploy has yet been attempted.

1. Confirm the live alias remains `dpl_7cP5iA1Wop6gTTbvdDd4V2NHzTfA` on the merged Production base. Run the fresh SELECT-only preflight after the **new** backup. It must show customer and Rivhit/revenue schema present, proposed POS objects absent, matching grants/RLS/locks, and no financial drift since that backup.
2. If the current 25 November archive no longer covers the live schema or financial state, create a new encrypted logical backup outside Git and OneDrive. Keep EFS staging. Verify its SHA-256 and 7z integrity, then restore the real archive without network access and rehearse migrations 007 and 008 in the isolated database. Prove roles, privileges, RLS, triggers, financial links and counts. Storage objects and external provider settings remain outside this database backup.
3. Run `scripts/payments/apply-standalone-pos-production.ps1` through TLS `verify-full` and the hidden local database-password prompt. It pins the restored archive, reviewed audit and exact migration hashes; repeats the financial and schema preconditions; applies 007 as one transaction; verifies its three guards and permissions; applies 008 as one transaction; and verifies the nullable site columns, five site triggers, historical counts and unchanged financial rows. On any failure stop without retry or application deploy. A failed 008 leaves the already committed protective 007 in place for investigation; it never justifies manual lock bypass.
4. Deploy only the merged application source after the database gates pass. Keep standalone CT20 and the unapproved tenders disabled. Check the live alias and order-payment, accounting, customer and attendance views read-only.
5. One live hosted-card cart and one live cash cart require separate approval specifying product, site, amount, customer email and actual cash tender. Verify one provider outcome, one sale, one official Payper Invoice-Receipt, linkage, email delivery and reports before declaring either method ready for regular use. Never retry an uncertain attempt or issue another document automatically.

Application rollback must preserve financial records and database evidence. A database rollback may remove only additive triggers/functions and nullable columns after confirming no new row uses `pos_site`; it must not erase a verified site or payment. The six Payper exceptions and ten uncertain attempts are a separate controlled reconciliation workstream.
