# Physical walk-in J4: coordinated disabled release

Candidate branch: `codex/physical-walkin-release-prep-20261206`. It starts at the
active app source `8ad75e54e28a1868cdd5b265c7c78e4a56c07528` and contains
only the staged CT20 site/workstation guards, the physical general-customer
card route, and bounded Payper failure diagnostics. It does not contain the
unverified Acre terminal-site migration `202612060001`, Rivhit changes, or
new terminal assignments.

## Release boundary

1. Coordinate an exclusive Production window and recheck the active Vercel
   source, current schema, backup and migration history. Stop on drift.
2. Apply only `202612010003_physical_pos_site_guard.sql` and
   `202612060002_physical_walkin_card.sql` in order. Both leave collection
   disabled; inspect existing objects before applying either migration.
3. Deploy the matching Payper issuance worker and physical-payment server,
   then the matching Vercel UI. Do not replace unrelated functions.
4. Keep `PELECARD_PHYSICAL_POS_ENABLED`,
   `VITE_STANDALONE_CT20_ENABLED`,
   `PELECARD_PHYSICAL_WALKIN_ENABLED`,
   `VITE_PELECARD_PHYSICAL_WALKIN_ENABLED` and
   `PAYPER_PHYSICAL_WALKIN_ENABLED` false. Keep
   `physical_walkin_control.enabled=false`. Do not widen the existing CT20
   register allowlist or change the GENERAL-to-004 assignment.
5. Verify the disabled capabilities, existing identified-customer payments,
   document access and screens without a charge or document POST. A disabled
   release is not approval to activate the route.

The direct J4 request for a general customer contains no PayperParameters.
Only a verified physical payment creates the existing Payper ledger obligation;
the existing `payper-issuance-worker` then reserves one dispatch and uses the
same Payper direct invoice builder as general-customer cash with card 244923.
An uncertain provider result remains in reconciliation and is never retried
automatically. A wrapper-issued document cannot also be linked to this route.

## Activation holds

- Resolve RCP-1053 by provider-side read-only reconciliation before enabling
  another general-customer document POST. The cash pilot remains closed.
- Verify the recorded J4 provider transaction reference is a valid Payper
  transaction-record identifier. A nonnumeric reference is deliberately held
  before document dispatch.
- Obtain each Acre device's unique identifier, shopNumber and confirmed site;
  keep 003/005/006 disabled until mapped and individually tested.
- Obtain separate authorization for one specified real transaction at each
  terminal, with a person beside that device. Reconcile the provider approval,
  one sale, one payment, one official document and its print link. No second
  charge follows an uncertain result.

If a disabled release causes a regression, restore the prior Vercel deployment
and function versions in a coordinated window. Leave the database guards in
place; do not restore an old database over current financial data or reopen
payment permissions. Investigate the affected route before any further
activation.
