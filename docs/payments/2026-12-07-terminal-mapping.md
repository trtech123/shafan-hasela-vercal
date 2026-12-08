# Physical POS mapping: evidence and activation boundary (7 December 2026)

## Production update, 9 December 2026

The site and serial mapping was deployed as source `e0cbf866` in Vercel
`dpl_Fm7tFEsYyVyz5pKMLY8ukGgjJN4n`. The additive SQL from
`202612070001_physical_terminal_accounting_site.sql` was applied through the
Production SQL Editor; it is not recorded in Supabase CLI migration history.
The admin settings page was reloaded after saving and an independent read-only
Production SQL query confirmed these assignments:

| Register | Workstation | Accounting site | Enabled |
| --- | --- | --- | --- |
| 003 | None | `פודטראק` | No |
| 004 | `GENERAL` | Existing approved route | Yes |
| 005 | `TIBERIAS_PARK` (פארק טבריה / ברקו כנרת) | `טבריה` | No |
| 006 | `ACRE_CAFE` (קפיטריה עכו) | `קפה אקסטרים` | No |

The two new workstations were created on the user's explicit authorization.
Neither new device was enabled, added to the physical debit allowlist, or
contacted for a debit. Workstation assignment proves database routing only;
the application has no documented non-debit per-device J4 heartbeat. The first
approved live transaction for each device must establish physical routing,
provider approval and lookup, one payment/sale, the accounting site, and one
official Payper document before a one-time approval to open routine use.

General-customer physical card payment remains off. A separate authorized
RCP-1053 document retry returned Payper result 130 again, without a document;
its sale/payment remained single and its ledger requires reconciliation. No
physical general-customer acceptance should be attempted until that document
path has an independently verified successful result.

The read-only order survey found no order at `קפה אקסטרים`; a physical test of
006 therefore needs a real standalone product sale after that separately gated
route is ready. `ORD-1063` at `טבריה` had a calculated unpaid balance of ILS 15
when checked, but its operational status was `ממתין לאישור`. It is only a
candidate for 005 after business eligibility, document state and live balance
are rechecked; do not send a charge on the strength of this survey.

## 9 December acceptance-candidate audit

All three approved, apparently unpaid Tiberias orders (`ORD-1025`, `ORD-1027`,
`ORD-1028`) have an activity date of 6 July 2026 and totals of ILS 15,400 or
ILS 6,750. Their current business collectability has not been confirmed, so
none is nominated for a terminal test. A genuine new catalog sale is the
safer acceptance candidate for 005; the active Tiberias catalog includes
`כרטיס למתחם האקסטרים לשעה` at ILS 85. This is not authorization to sell it.

Production has zero `products` rows with site `קפה אקסטרים`, zero orders with
that site, and no separate cafeteria-products table. The only non-null
`cafeteria_category` rows are one Tiberias food item and one product with NULL
site. The catalog-frozen site guard must therefore keep standalone POS on 006
blocked until a real cafe product with verified name, price and site is added
through the normal product workflow. Relabeling an Acre product at checkout
would silently misattribute revenue and is not an acceptable test shortcut.

The direct J4 provider already sends selected `shopNumber`, but the shared
Payper parameter builder rejected all registers except 004. A local targeted
patch allows identified-customer direct J4 invoice parameters for CT20
004/005/006 and keeps the hosted EMV builder explicitly restricted to 004.
N86/003 remains rejected. The patch is not deployed and does not alter the
separately gated general-customer document route.

Production source at preparation: `2acfe337b112a63b3b811fedf13952af1ea10547`.
At that preparation stage, no device assignment, gate, migration, charge or
document was changed in Production.

| Shop number reported by Nurit | Model / reported serial | Physical place | Accounting site to verify with each sale | Current release state |
| --- | --- | --- | --- | --- |
| 003 | N86 `N860W0Y7512` (Pelecard confirmed `0`, not `O`) | Tiberias food truck | `פודטראק` | Disabled; N86 remote J4 and final-result contract unconfirmed |
| 004 | CT20 `CT20P122138` | Acre Extreme Park | `עכו` | Existing approved limited order collection; assignment unchanged |
| 005 | CT20 `CT20P122136` | Tiberias Park / Extreme Berko Kinneret | `טבריה` | Disabled until separate J4 communication and financial acceptance |
| 006 | CT20 `CT20P122133` | Acre cafeteria | `קפה אקסטרים` | Disabled until separate J4 communication and financial acceptance |

`טבריה` and `קפה אקסטרים` are distinct valid accounting sites in the
Production Rivhit mapping. This establishes the site names, not the provider's
device-to-shop routing. Existing order collection uses the locked `orders.site`;
standalone POS uses the catalog-frozen `payment_transactions.checkout_snapshot.site`.
The proposed `202612070001_physical_terminal_accounting_site.sql` enforces that
the new enabled device's site agrees with that authoritative sale source before
a physical intent can be reserved. It exempts 004 from new site checks so the
existing approved route is not changed. The migration was renumbered because a
different Production migration already used version `202612060001`.
It records the four reported serial numbers as immutable register identities,
fills the inactive 003/005/006 accounting sites, and constrains 005 to `טבריה`,
006 to `קפה אקסטרים`. It also blocks enabling N86/003 until a separate remote
contract is accepted. These records establish the intended mapping in our
database; they do not prove a live device handshake.

The J4 provider sends `shopNumber` equal to the selected three-digit register.
The full merchant terminal number does not distinguish the two Acre devices.
The existing response verification correlates amount, terminal, provider IDs,
ParamX and `termNo`; a transport success alone is not payment approval.
`physical:check` reads database assignments only. The current Pelecard adapter
has no documented non-charge per-device status endpoint. A gateway lookup for
an old ParamX can confirm the API and historical result, but cannot establish
that 003/005/006 are online now. Keep their charge allowlist closed until a
documented device status check or an approved live terminal acceptance.

Before enabling 005 or 006, obtain Pelecard's confirmation for each serial,
`shopNumber`, merchant terminal/account and J4 credentials. Confirm the device
screen shows the same shop and is online. Create a separate cash workstation,
save its accounting site with the device **disabled**, then test one approved
existing order at that site for its full live balance. The new
`PELECARD_PHYSICAL_KEEP_004_DURING_ACCEPTANCE=true` setting preserves 004 while
the exact acceptance order, amount and register scope controls the new device.
It defaults to false and is invalid without an exact acceptance scope. Do not
add 005 or 006 to the live allowlist before that controlled window.

For N86/003, first obtain Pelecard's documented remote command, final status
lookup, merchant terminal and shop mapping for this specific device. The CT20
PINPAD contract must not be assumed to cover N86. Pelecard confirmed the serial
uses the digit `0`; device approval does not establish remote J4 compatibility.

Each approved pilot must prove one provider approval, one payment, one sale,
one official Payper Invoice-Receipt, and a usable view/print link. Any timeout
or uncertain provider/document result remains locked for reconciliation; never
send a second J4 charge automatically. General-customer physical card payment
remains separately gated until the RCP-1053 Payper discrepancy is resolved and
an independently approved live test verifies document association to 244923.
