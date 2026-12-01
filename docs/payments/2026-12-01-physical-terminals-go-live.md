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
default preserves CT20/004 behavior. Standalone physical POS remains disabled;
the existing reservation does not freeze an independently verified sale site.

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
