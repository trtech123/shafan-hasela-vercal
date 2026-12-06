# RCP-1053: walk-in cash document hold (6 December 2026)

Read-only Production investigation. Do not issue or retry a Payper document from this record without a provider-side one-to-one reconciliation and an approved controlled correction.

## Recorded financial source

- Sale `RCP-1053`, ID `ea2ea6a1-513e-4871-840d-4596323d6ab3`: one `טרופית` at `פודטראק`, original ₪4, fixed discount ₪3, final ₪1, cash, 6 December 2026 at 15:33:24 UTC. Exactly one sale has that receipt/ID.
- Payment `72b5bef5-8e14-4bd9-9aff-58a8cfc5b0cd`: exactly one linked `manual_cash` payment, `succeeded`, ₪1. The user confirmed actual cash receipt. `payper_noncard_payments` has one cash marker for the sale, request key `8f82c7e9-7dea-4c51-a282-f359ef5b26cf`, and billing kind `walkin`.
- Payper ledger `124ba7f3-7cad-4aa8-b82e-9e80bca21805`: exactly one obligation for the payment, with frozen source facts for card `244923` and a durable dispatch reservation at 15:33:27 UTC. It is `reconciliation_required` / `payper_direct_response_uncertain`; document number, system ID and URL are null. The accounting event for that payment is also `reconciliation_required`.

## Provider evidence

The authenticated Payper portal's customer card `244923` showed 11 documents across all periods, latest issued `200010` on 3 December 2026. Its December income list showed only `200009` and `200010`; neither the card nor the December list showed a 6 December document or RCP-1053. The recently-deleted archive showed zero results. The card also contained an older zero-value draft. These read-only views support that no official document is currently visible for RCP-1053, but do not reveal the exact API response to the 15:33 UTC POST or prove that Payper has no hidden/processing record.

The deployed Edge collection returned a response to the application, and the code classified the Payper HTTP/JSON result as `payper_direct_response_uncertain`. The classifier collapses any non-success HTTP/result, invalid identifier, or nonconforming URL into that one code and does not persist a redacted provider result. Therefore the precise rejection field/code cannot be reconstructed from the current database or visible Edge logs. The successful earlier read-only `get_customer_details` probe established access to card `244923`, not acceptance of this document request. No second document POST is authorized from this evidence alone.

## Safe next action

Obtain Payper's read-only trace for the single `generate_invoice_receipt` request at 6 December 2026 15:33:27 UTC with `order_id=ea2ea6a1-513e-4871-840d-4596323d6ab3`, `document_subject=RCP-1053`, customer `244923`, and amount ₪1. Request HTTP status, result/error code and whether a document was created, including any document/system ID and its customer card. Do not send API credentials or card data. If Payper confirms a document exists, link that exact document through a controlled reconciliation, never issue another. If Payper confirms a definitive non-issuance and identifies a correctable request error, correct the serializer with a regression test, then obtain authorization for a single issuance against the existing cash payment, preserving the existing reservation and audit trail. Do not create a new sale or payment.

### Exact request to Payper support (not sent)

> שלום, אנא בדקו בקריאה בלבד את בקשת `POST /api/generate_invoice_receipt` שנשלחה מחשבון שפן הסלע ב־06.12.2026 בשעה 15:33:27 UTC (17:33:27 שעון ישראל). `order_id`: `ea2ea6a1-513e-4871-840d-4596323d6ab3`; `document_subject`: `RCP-1053`; `customer_system_id`: `244923`; סכום: ₪1.00; אמצעי תקבול: מזומן. האם הבקשה יצרה חשבונית מס/קבלה כלשהי, לרבות מסמך בעיבוד, טיוטה, מסמך מוסתר או מסמך ששויך לכרטיס אחר? אם כן, נא למסור את מספר המסמך, `document_system_id`, הכרטיס המשויך, תאריך ההפקה וקישור צפייה רשמי. אם לא נוצר מסמך, נא לאשר זאת במפורש ולמסור את סטטוס HTTP, `result`/קוד השגיאה ושם השדה שנדחה. אין לבצע הפקה או שליחה נוספת במסגרת הבדיקה. אין צורך במפתח API או בפרטי לקוח/כרטיס.

### Local diagnostic candidate

The local change to `walkin-direct.ts` returns a bounded code such as `payper_direct_http_400_result_147` or `payper_direct_http_200_invalid_document_url` for future responses. Only the HTTP status, numeric provider result (up to six digits), or missing evidence category is persisted through the existing `reconciliation_code` field. It never stores the response body, error prose, document URL, customer data, or API key. It preserves `reconciliation_required` and `automaticRetryAllowed=false`. This candidate cannot recover the response to RCP-1053 and must not be used as a reason to retry it.

General customer cash remains a pilot hold; hosted card and physical J4 require separate live acceptance. The J4 path must not ask Pelecard to issue a Payper document and then also invoke the direct Payper worker.

At 15:49:07 UTC on 6 December, Production Edge secret `PAYPER_WALKIN_CASH_ENABLED` was changed from `true` to `false` in the Supabase dashboard. The dashboard confirmed the update and displayed the SHA-256 digest for `false`. This closes walk-in cash collection at the server gate while leaving identified-customer cash and the historical financial rows untouched. `PAYPER_WALKIN_CARD_ENABLED` was already `false` and was not changed. No application, Edge function, database migration, or provider setting was deployed or changed in this investigation.
