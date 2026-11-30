# General-customer POS cash through the existing Pelecard–Payper wrapper

Local candidate includes `44e9f72` and the later standalone POS work in
`2dccf4d`; no QuotaGuard change is included. This is
not approval to take cash or issue a document. No schema migration is needed.

## Observed Production prerequisites

On 30 November 2026, with the user's separate approval, Payper's
**הגדרות הפקת מסמכים → הגדרות נוספות → חייב מספר ח״פ/ת״ז לקוח בעת הפקת חשבוניות**
was unchecked and saved. A fresh view showed the switch off. The Payper
Invoice-Receipt draft form for card 244923 still displayed the identity field
without a required mark, with email needed only for mail delivery. No invoice
was issued or sent. This affects Payper's manual UI and other integrations globally;
identified POS cash, identified Pelecard, and order issuance still require
verified billing data in this application's own validation.

Pelecard's `CreatePayperInvoice` documents a cash receipt with empty card
identifiers and a customer name; identity/mail requirements depend on Payper
settings. It does **not** document `customer_system_id`. The wrapper candidate
therefore sends exactly the approved general name and no invented ID or mail.
The frozen DB marker must say customer 244923, but that alone does not prove
that Payper attaches the issued document to card 244923. Verify that in the
first explicitly approved real issuance before broader activation.

## Local implementation

- Existing catalog, amount, actor, site and request-key checks record one cash
  sale and freeze one accounting obligation. `PAYPER_WALKIN_CASH_WRAPPER_ENABLED`
  selects the existing Pelecard `CreatePayperInvoice` route; the separate
  `PAYPER_WALKIN_CASH_DIRECT_ENABLED` switch keeps the native API route off.
  Both simultaneously enabled fail closed.
- The wrapper request requires the frozen customer marker 244923 and method
  cash, uses `customer_name=לקוחות מזדמנים`, and omits buyer ID, mail and
  mail delivery. Identified-customer requests keep their existing fields and
  validation. No CRM customer is created.
- The existing one-shot Payper dispatch reservation prevents a repeated POST.
  The provider response is saved through the existing non-card outcome RPC,
  including diagnostics for reconciliation. An uncertain or failed response
  does not mark the accounting document succeeded. Existing manual confirmation
  requires an administrator and provider evidence; it never issues again.
- The cashier can open and print the official Payper URL only after successful
  issuance. Pending documents show a pending state and the internal POS
  printout is explicitly marked as non-accounting.

## Controlled release gate

1. Verify the exact active Vercel source before deploying. The latest observed
   Production deployment `dpl_56oZYDmf6QgU7k62QJWBpXviynW4` has no Git SHA
   in its deployment metadata, so compare its source changes with this base;
   do not assume `44e9f72` is the exact live source.
2. Confirm backup and retain the observed Payper setting. Do not change any
   other Payper setting. Verify that an identified document can still carry a
   supplied ID and mail.
3. Deploy the approved candidate with `PAYPER_WALKIN_ENABLED`,
   `PAYPER_WALKIN_CASH_ENABLED`, `PAYPER_WALKIN_CASH_WRAPPER_ENABLED`,
   `PAYPER_WALKIN_CASH_DIRECT_ENABLED`, `PAYPER_WALKIN_CARD_ENABLED`, and
   `VITE_POS_WALKIN_CASH_ENABLED` all off. Do not activate checks or split
   payments. Set `payper_walkin_control` only in a separately approved activation.
4. For a first controlled real cash sale, obtain approval for its exact amount.
   Limit the actor, enable wrapper cash only, receive cash, and verify the
   Payper document, its amount, official URL, and account-card linkage 244923.
   If any observation is uncertain, leave the sale in accounting review, stop
   the pilot, and do not repeat the POST or record another sale.
5. Only after that proof consider general cashier activation. Keep the direct
   API and QuotaGuard off. Cash with identity needs continues through the
   existing identified route; order billing is unchanged.

No live request can prove name-only issuance without a real document after
the global Payper setting changes. No such request was sent in development.
