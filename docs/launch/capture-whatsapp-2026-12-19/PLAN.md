# Capture (photo / PDF -> Mosaid IA reads -> "À valider") and WhatsApp later — plan, 2026-12-19

Ali's order 2026-12-19 (feature freeze lifted for this). Rule kept: **nothing is booked, posted or moved in stock
without a person pressing Approuver.** Nothing is ever approved automatically.

## What already exists (reused, not rebuilt)
- **Boîte de réception** (0115 … 1567): encrypted company file storage (kind `inbox`, JPEG / PNG / WebP / PDF, 5 MB,
  daily caps), RH gatekeeper before any AI (1222: an RH paper never reaches a model; a photo with no readable text
  waits for "Ce n'est pas un document RH"), ClamAV hook, reading queue + worker (`api/src/inbox/worker.ts`), paid
  reader with budget reservation, plan AI quota and the owner's AI data text (0200, 0422, 1131), and the
  supplier-invoice / delivery-slip path that makes a **draft** bill / receipt (never posted).
- Expense proposals (`app.propose_expense`, 0034): a proposal that still needs `expenses.confirm` + PIN.
- Stock count sheets (0590): untouched here.

## Slice 1 — in-app Capture (this PR: db + api + contract + tests)
- **Modes** chosen by the person (4 big tiles): `invoice` (facture / BL: the existing reader and draft path, unchanged),
  `receipt` (ticket, carburant -> expense proposal), `handwritten` (hand-written list / bon / note / count sheet / simple
  invoice -> lines), `stock_photo` (shelf, pallet, store -> "environ N unités", a range).
- **Migration 1579_capture.sql**
  - `companies.capture_on` (default **off**), owner switch `app.set_company_capture` (owner only, payroll wall).
  - `inbox_items.capture_mode` (null = a normal inbox item; set once at upload, never changed).
  - `public.capture_results` (one row per read capture item: mode, normalised reading, status
    pending / approved / rejected, what the person approved, target, linked expense). RLS on, company policy;
    read and written only through definer functions that reuse the inbox access rule (`app._inbox_access`).
  - `app.capture_upload_once` (inbox.submit + switch on + rate limit 30 an hour a person, 300 a day a company; then
    the existing `app.inbox_upload_once`), `app.capture_list`, `app.capture_get`, `app.capture_approve_once`
    (replay-safe on clientEventId), `app.capture_reject`, `app.capture_status`.
  - Worker side: `intake.capture_mode(item)` and `intake.apply_capture(...)` (app_auth only), same budget reservation,
    same `ai_usage` / `ai_proposals` rows as an inbox reading.
- **Approve** (inbox.process + the right of the target; the person may edit every field first):
  - receipt -> `app.propose_expense` (expenses.draft): an expense **proposal**, confirmed later with the PIN;
  - handwritten -> `note` (kept as approved lines) or `stock_suggestion` (stock.view_movements);
  - stock_photo -> `stock_suggestion` (stock.view_movements): a stored suggestion, **no stock movement, no count line**.
  - invoice mode keeps the existing "Créer le brouillon" (draft bill / receipt).
- **Reader** (`api/src/inbox/model-reader.ts`, `capture-reader.ts`): one prompt + JSON schema per mode; text read is data;
  Arabic-Indic digits (٠-٩, ۰-۹) in the answer are turned into Western digits; per-field confidence; under 0.8 = marked.
- **Ops**: `capture.status`, `company.set_capture`, `capture.upload`, `capture.list`, `capture.get`, `capture.approve`,
  `capture.reject`. Permissions: existing codes only (inbox.*, expenses.draft, stock.view_movements). Payroll never read
  (RH gatekeeper + `_payroll_wall`).

## Slice 1 web (PR 2, next) — screen "À valider" (FR + AR, Western digits, phone first)
Capture button (camera / file), 4 big mode tiles, list of waiting captures, one card per capture: the original photo next
to the read fields / lines, low-confidence fields outlined, every field editable (no live input rewriting), big
**Approuver** / **Rejeter** buttons; stock photo shows "environ N unités (entre A et B)", editable; RH-gate "Ce n'est pas un
document RH" button for photos the gate cannot read; owner switch in Paramètres > IA.

## Handwriting — honest limit
Hand-written French / Arabic / mixed papers are read line by line (item, quantity, unit, price if written, date, name) with
a confidence per field. **Accuracy on bad handwriting is limited and cannot be promised**: the photo is always shown next to
the lines, unsure fields are marked, every field can be fixed, and nothing is approved automatically.

## Slice 2 — WhatsApp (design + stub only; no Meta call)
`api/src/capture/channel.ts`: `CaptureChannel` interface (verify signature, parse webhook, download media) and
`enqueueFromChannel` (phone -> one active company member, refuse unknown / ambiguous numbers, type / size checks, then the
same upload path as the app). `WhatsAppCloudChannel` checks `X-Hub-Signature-256` (HMAC-SHA256 of the raw body) with the
secret read from env **by name** (`WHATSAPP_APP_SECRET`, never printed or logged). Tested with a fake provider. **No route
is mounted** until Ali has the Meta account; then: a webhook route + a phone link table (own migration, own review).

### What Ali must do for WhatsApp (later, himself)
1. Meta Business account (business.facebook.com) verified for RISMA Technologies.
2. In developers.facebook.com: create an app of type Business, add the **WhatsApp** product.
3. Add a phone number that is not on a normal WhatsApp account (new SIM or a fixed line able to receive SMS / a call),
   set the display name "Mosaid", wait for Meta's name approval.
4. Create a **permanent System User token** with `whatsapp_business_messaging` + `whatsapp_business_management`.
5. Give the lead, through the server secrets only (never in chat): App Secret, the token, the Phone number ID, and a
   verify token he chooses. Env names: `WHATSAPP_APP_SECRET`, `WHATSAPP_TOKEN`, `WHATSAPP_PHONE_ID`, `WHATSAPP_VERIFY_TOKEN`.
6. Add a payment method in WhatsApp Manager.
- **Cost, honestly**: Meta bills **template messages Mosaid starts** (business-initiated: reminders, "votre facture est
  prête"). **Replies inside the 24-hour customer-service window** after a user's message are free (service messages).
  A capture flow where the user sends a photo and Mosaid answers within 24 h costs nothing per message; any message
  Mosaid starts outside the window is a paid template. Prices change by country and category: check Meta's rate card
  before turning anything on.

## Deferred
Handwritten invoice -> draft supplier bill (needs supplier + item matching per line); filling an open stock count sheet
from a suggestion (see PR #733); WhatsApp route + phone link table + replies; multi-item stock photos; offline capture.
