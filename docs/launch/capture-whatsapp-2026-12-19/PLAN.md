# Capture (photo / PDF -> Mosaid IA reads -> "À valider") and WhatsApp later — plan, 2026-12-19

Ali's order 2026-12-19 (feature freeze lifted for this). Architecture: **Neon**; build: helium agents. This page is the
input: what exists, what is asked, a proposed shape, limits, and what Ali must do for Meta. No code is merged for it.
Rule kept everywhere: **nothing is booked, posted or moved in stock until a person presses Approuver; never auto-approve.**

## 1. Requirements (Ali)
1. **Paper -> approval queue.** A user sends a PDF or a photo of a supplier invoice, bon de livraison or fuel receipt.
   Mosaid IA reads supplier, ICE, date, reference, HT / TVA / TTC; the capture waits in "À valider"; one click approves
   it into a **draft** bill or an expense **proposal** through existing ops (never a posted one).
2. **Handwritten paper** (hand-written list, bon, note, stock count sheet, simple invoice; French, Arabic or mixed):
   lines (item, quantity, unit, price if written, date, name) with a **confidence per field**; the original photo next to
   the lines; low-confidence fields marked; every field editable before Approve; never auto-approve. Arabic-Indic digits
   (٠-٩, ۰-۹) in the read text become Western digits in the result (no live rewriting of what the user types).
3. **Stock photo** (shelf, pallet, store): "environ N unités" with a range (min-max), editable; Approve creates only an
   inventory-count **suggestion / note**, never a stock movement or a posted count. A handwritten count sheet may also
   become such a suggestion.
4. Company switch **off by default** (owner turns it on, like text chat / inbox_public); plan AI budgets respected;
   rate limit; PDF / JPEG / PNG only, small max size; no execution of content, content-type sniffing; tenant isolation by
   RLS; migrations after the latest (1578 on main today); idempotent ops with clientEventId; existing permissions only;
   payroll never read. Screens FR + AR, Western digits, phone first, big buttons.
5. **WhatsApp later**: same queue fed by a WhatsApp Business Cloud API webhook (section 5).

## 2. What already exists — reuse, do not rebuild
- **Boîte de réception = the queue already** (`db/migrations/0115_inbox.sql`, `0116_inbox_bin.sql`, `0200_inbox_reader.sql`,
  `0219_inbox_reader_gemini.sql`, `1220`-`1222`, `1513`, `1551`, `1567`): `public.inbox_items` (+ `inbox_item_files`),
  channels `upload / whatsapp / upload_link / email / share_target` already in the CHECK, statuses received -> reading ->
  proposed / needs_check / drafted -> done / rejected, bin + 30-day purge, masked audit.
- **Files**: kind `inbox`, always encrypted (aesgcm-v1, company key), JPEG / PNG / WebP / PDF, 5 MB, daily caps 500 a
  company / 100 a person (`app.register_inbox_file`, `/v1/files?kind=inbox`); ClamAV hook `api/src/inbox/clamav.ts`.
- **RH wall before any AI** (1222, `api/src/inbox/hr-gatekeeper.ts`, `member-gate.ts`, `gate-worker.ts`): keyword gate
  FR + AR, no model. **A photo with no machine-readable text is 'unknown'** and waits for "Ce n'est pas un document RH"
  (`inbox.confirm_not_hr`, inbox.process) before any reading. Capture photos will hit this every time unless a local OCR
  hook is added: decide it in the architecture, never by weakening the gate.
- **Reader + worker**: `api/src/inbox/reader.ts` (DocReader interface, FakeDocReader for tests: a page carrying
  `MOSAID-FAKE-READING:{json}`), `model-reader.ts` (prompt, JSON schema, page / size caps, ReaderError with billed tokens),
  `worker.ts` (claim with `intake.next_jobs`, budget `intake.read_reserve` -> call -> `intake.read_usage` -> `intake.apply_reading`;
  backup reader on failure). Server switch env `INBOX_READER=off|fake|claude|gemini` (`api/src/config.ts`, `main.ts`; **off on
  live**). Note: the inbox reader still names `gemini-4-neon` + Opus backup (0219), while Mosaid IA moved to Helium + Hydrogen
  (gateway `api/src/ai/router/*`, prices 1573, plan caps 1576). Moving the reader to the gateway / Helium is an open choice.
- **Budgets / walls on the reading path**: plan monthly AI document quota (0422, reason `ai_doc_quota`), company AI budget
  reservation (0200), owner's AI data text (1131, `ai_data_off`). Reusing `intake.read_reserve` gives all three.
- **Draft ops to approve into**: supplier invoice / BL -> `inbox.create_draft` (`app.inbox_verified_bill_once`, draft bill or
  receipt, keeps its own needs_check + PIN to confirm); expense -> `app.propose_expense` (0034: expenses.draft, photo path
  `'file:' || file_id`, idempotent on client_event_id, result is a *proposal* confirmed later with expenses.confirm + PIN);
  stock counts `api/src/registry/stock-count.ts` (0590; open PR #733 proposes an AI draft count) — do not post from capture.
- **Other AI-proposal patterns**: `public.ai_drafts` (1310, `api/src/registry/ai-drafts.ts`, MCP `api/src/mcp/tools-draft*.ts`):
  table with no app_user grant, definer functions, accept / reject by a person.
- **Permissions (existing codes)**: inbox.submit (every staff template incl. driver, rep, production), inbox.view, inbox.process
  (admin, achats, finance), expenses.draft / expenses.view, stock.view_movements, purchases.draft. Example from the seed:
  achats = process + stock, no expenses; finance = process + expenses, no stock; driver = submit + expenses.draft.
- **Switch pattern**: `app.set_company_inbox_public` (1221, owner, `_payroll_wall`) and `companies.text_chat` (0850).
- **Tests / harness**: db tests on PGlite (`db/test/inbox*.test.ts`, fixture `seedInvoicing`); API worker tests with fake
  model clients (`api/test/inbox-reader-worker.test.ts`, `inbox-flow.test.ts`). Meta-tests to update when adding things:
  `db/test/inbox.test.ts` (counts intake.* functions), `rls-meta`, `audit`, `api/test/plan-write-ops.ts`,
  `api/test/setup-ops.test.ts`, `api/src/cli/company-copy-policy.ts` (classify every new table).

## 3. Proposed shape (for Neon to accept or change)
- Modes picked by the user on 4 big tiles: `invoice` (existing reader + draft path, unchanged), `receipt` (ticket / fuel ->
  expense proposal), `handwritten`, `stock_photo`. Column `inbox_items.capture_mode` set once at upload.
- `public.capture_results` (company_id, item_id PK, mode, reading jsonb, low_count, status pending / approved / rejected,
  target expense / note / stock_suggestion, approved jsonb, linked_expense_id, decided_by / at); RLS + company policy, no
  app_user grant, FK to inbox_items ON DELETE CASCADE (the inbox purge must still work), frozen once decided.
- Functions: `capture_upload_once` (switch + rate limit 30 / hour / person, 300 / day / company, then `inbox_upload_once`),
  `capture_list`, `capture_get`, `capture_approve_once` (replay-safe), `capture_reject`, `capture_status`,
  `set_company_capture`; worker `intake.capture_mode`, `intake.apply_capture` (app_auth only, ai_proposals row, item ->
  needs_check `capture_review`). Visibility = inbox access 'full' + receipt: expenses.view / draft; stock_photo:
  stock.view_movements; the sender without the right sees status only.
- A working **prototype of exactly this (migration + 10 passing PGlite tests)** is in git history on this branch at commit
  `b70fb9b55` (reverted at the next commit, not merged). Neon may read or reuse it; it is not a decision.
- Screen "À valider" (web): capture button (camera / file), tiles, list, card with the photo next to fields / lines,
  low-confidence fields outlined, all editable, big Approuver / Rejeter; stock: "environ N unités (entre A et B)".

## 4. Accuracy — honest limits
Printed invoices read well; photos of tickets less so; **handwriting accuracy is limited and cannot be promised**, above all
on bad handwriting, faint ink, mixed Arabic / French. Stock counts from a photo are **estimates** (hidden rows, stacked
pallets): always a range, never a count. Hence: photo always visible, unsure fields marked, every field editable, nothing
approved automatically. Do not write any accuracy figure in user-facing copy.

## 5. WhatsApp (design later; no Meta call now)
Channel adapter interface: verify the webhook signature (`X-Hub-Signature-256` = HMAC-SHA256 of the raw body, secret read
from env **by name**, never printed or logged), parse messages, map the sender phone to exactly one active company member
(refuse unknown / ambiguous numbers), download the media, check type / size, then the same upload path as the app (channel
`whatsapp`, already allowed). Test with a fake provider. Needs its own migration (phone link) and review.

### What Ali must do for Meta (himself, later)
1. Meta Business account verified for RISMA Technologies.
2. developers.facebook.com: create a Business app, add the **WhatsApp** product.
3. A phone number not used on normal WhatsApp (new SIM or a fixed line that receives SMS / a call); display name "Mosaid";
   wait for Meta's name approval.
4. A permanent **System User token** with `whatsapp_business_messaging` and `whatsapp_business_management`.
5. Put into the server secrets only (never in chat): App Secret, token, Phone number ID, a verify token he chooses
   (suggested env names `WHATSAPP_APP_SECRET`, `WHATSAPP_TOKEN`, `WHATSAPP_PHONE_ID`, `WHATSAPP_VERIFY_TOKEN`).
6. A payment method in WhatsApp Manager.
- **Cost**: Meta bills **template messages Mosaid starts** (business-initiated). **Replies inside the 24-hour customer-service
  window** after the user's message are free. A flow where the user sends a photo and Mosaid answers within 24 h costs
  nothing per message; any message Mosaid starts outside the window is a paid template. Check Meta's current rate card for
  Morocco before switching on.

## 6. Deferred
Handwritten invoice -> draft supplier bill (needs supplier + per-line item matching); filling an open count sheet from a
suggestion (see PR #733); multi-item stock photos; offline capture; WhatsApp replies / templates.
