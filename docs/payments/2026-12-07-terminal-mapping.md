# Physical POS mapping: evidence and activation boundary (7 December 2026)

Production source at preparation: `2acfe337b112a63b3b811fedf13952af1ea10547`.
This branch is local only. No device assignment, gate, migration, charge or document
was changed in Production.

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
