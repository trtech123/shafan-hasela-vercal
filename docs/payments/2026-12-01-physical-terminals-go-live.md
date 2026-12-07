# Physical terminals: current evidence and release boundary

Production baseline: `8fb3c0b`, Vercel `dpl_H7MNDU9tyctMhm1vYmbLa3saSzri`.
Read-only Production inspection on 1 December 2026 found one enabled assignment:
CT20 shop `004` to active `GENERAL`. N86 `003` and CT20 `005`/`006` are
disabled and unassigned. There is no other cash-register row to assign them to.

The existing CT20 `004` attempt for sale `RCP-1048` is direct J4, succeeded
for 100 agorot, with one linked sale and payment. Its automatic Payper ledger
entry is succeeded with document `200006`, document URL, provider transaction
record and document IDs. No new charge or document was created by this audit.

This candidate only prepares CT20 `005`/`006` for later controlled acceptance.
`PELECARD_PHYSICAL_CT20_REGISTERS` defaults to `004` and rejects N86, unknown,
duplicate and malformed shops. The HTTP device list, reservation, direct queue
and worker dispatch enforce the allowlist. A controlled test can set
`PELECARD_PHYSICAL_ACCEPTANCE_REGISTER` alongside its existing exact order ID
and amount scope. Do not set either new variable until Pelecard confirms the
shop-to-device mapping and a separate active cash register is assigned. The
default preserves CT20/004 behavior.
The cashier keeps the existing automatic selection when one device is active;
with multiple approved CT20 assignments, the POS requires an explicit
workstation choice before the payment action. An unavailable saved choice
cannot silently route a charge to a different terminal.

The separate standalone route is now prepared behind
`PELECARD_PHYSICAL_POS_ENABLED=false` and the existing
`VITE_STANDALONE_CT20_ENABLED=false`. It requires every line to be an active
product at the selected catalog site, and requires the direct J4, Payper,
worker, and UI gates. Migration `202612010003_physical_pos_site_guard.sql` adds
only a future physical POS insert guard: the catalog-frozen `pos_site` must
equal the accounting snapshot site. The isolated PGlite rehearsal accepted a
matching product/site and rejected mismatched and missing sites before any
payment row was written. This migration and the flags are not deployed or
enabled. Its rollout needs a separate controlled sale and provider document
verification; order collection on 004 does not prove standalone POS behavior.

N86/003 remains blocked. Pelecard's public N86 material describes a smart POS
with its own PeleCash application; it does not establish that the CT20 J4
PINPAD request/response contract applies to this device. Obtain the merchant's
N86 device identifier, supported remote command and final-status lookup
contract before implementing or enabling a route. A visible enabled flag is
not evidence of a working provider link.

Each new terminal requires one specifically approved real transaction with a
known existing order and exact current balance, an operator physically beside
the named device, provider approval and independent lookup, one payment and
sale, one official Payper document, and ability to open/print that document.
An uncertain result remains locked for lookup; never send a second J4 request.
No Production flag, assignment, migration, or deployment was changed here.

## 6 December: two Acre devices sharing the merchant terminal

Both reported devices show full Pelecard terminal `2814926015`; their app versions
are 3.1.6 (Extreme Park Acre) and 3.2.8 (Acre cafeteria). Appendix D uses the
three-character `shopNumber` to route among PINPAD workstations sharing one
merchant terminal. Neither app version nor the full terminal identifies the
individual device. Obtain each device's displayed register/shop number and
serial number, then confirm the serial-to-shop mapping with Pelecard. The
earlier 3.1.6 photo is consistent with 004 but is not unique-device proof.

The local-only `202612070001_physical_terminal_accounting_site.sql` adds a
nullable accounting site to each physical device. Existing enabled 004 stays
unmodified and may remain without a site. A future 005/006 assignment cannot
be enabled without a site. A database trigger checks the active device,
workstation and frozen payment accounting site before any new physical intent
is reserved. The site-aware admin RPC and settings form prepare 005/006 only;
they do not activate a device. Changing an active new assignment or one with
an unresolved intent is blocked. N86 still has no approved J4 route.

Production read-only query, once the authenticated SQL session is available:

```sql
BEGIN READ ONLY;
SELECT d.register_number,d.model,d.label,d.enabled,d.cash_register_code,
       c.name AS workstation_name,c.active AS workstation_active
FROM public.physical_terminal_devices d
LEFT JOIN public.cash_registers c ON c.code=d.cash_register_code
ORDER BY d.register_number;
SELECT code,name,active FROM public.cash_registers ORDER BY code;
ROLLBACK;
```

The current Supabase browser session had expired on 6 December, so the 1
December assignment snapshot must not be presented as a fresh production
query. Do not apply the site migration or assign either Acre device until
Production state, serial-to-shop mapping, and accounting-site names are
confirmed. Existing-order site comes from the order; standalone physical POS
remains disabled and needs the catalog site guard from migration 003 before GO.
