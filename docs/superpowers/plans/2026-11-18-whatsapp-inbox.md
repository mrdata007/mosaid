# WhatsApp inbox ("Boîte de réception") — Design and Implementation Plan

*Date: 2026-11-18 · Author: Fable (architect) · Status: **proposed, waiting for Ali** · Touches money, logins and user data: every slice marked REVIEW STOP needs a Sonnet security read + Fable verdict before merge.*

Ali's request: "Add also a whatsapp feature where they can send anything on whatsapp and it gets directly documented in the erp. example: they send a facture, it gets directly registered there or anything else".

## For Ali — 7 lines

1. A person sends a photo, PDF, text or voice note to **one Mosaid WhatsApp number**. It lands in a new app, **Boîte de réception**, with the original next to what the AI read.
2. Invoice, delivery slip and customer order become **drafts** on their own. Nothing is posted, no stock moves, no payment is recorded until a person confirms with the PIN, as today.
3. A payment proof (transfer, cheque, traite) does **not** create a payment: the database has no "draft payment". It waits in the inbox with a pre-filled payment form.
4. Built in slices. **Slice 0-2 need nothing from Meta**: the same pipeline is fed by "upload a file" on the web. WhatsApp is plugged in at slice 3.
5. Channel: **Meta Cloud API direct**, no middleman. No monthly platform fee; Meta bills per message we send (their receiving is free).
6. Before anything is built past slice 0: a **document-reading test** on your 133 real pages decides which model is good enough and what one document costs. It spends API credits: your OK needed.
7. Your list (sign-ups, number, costs, lawyer) is at the end.

**Correction to the brief:** Meta's "conversation-based pricing" is retired. Pricing is **per message** (since 1 July 2025), and it changed again on **1 October 2026**: free-form replies are free only up to 1,000 per number per month, and Morocco now has its own rate. Details in D1.

## What already exists (checked in the repo, 2026-11-18)

| Need | Exists | Where |
|---|---|---|
| Supplier invoice draft from a photo, never auto-posted | `app.propose_supplier_invoice(client_event_id, photo_path, ai_proposal_id, header, lines, kind)`; `proposed / needs_check -> confirmed / rejected`; never fails on content | `db/migrations/0026_supplier_invoices.sql` |
| Receipt draft from a BL photo, optional PO | `app.draft_receipt(client_event_id, supplier_id, photo_path, ai_proposal_id, lines, purchase_order_id)` | `0025_purchasing.sql` |
| Draft quote | `app.create_quote(customer_id, lines, project_id, valid_until)` (`sales.manage`) | `0028_sales_documents.sql` |
| Payments | `app.record_customer_payment / record_supplier_payment` take `photo_path` + `ai_proposal_id`, but the first status is `recorded`: **there is no draft** | `0033_payments.sql`, wrappers with event ids in `0047_money_events.sql` |
| AI call log (model, tokens, cost, payload, decided by) | `public.ai_proposals` | `0007_production.sql` |
| Files with row security, quotas (500 / company / day, 100 / person / day), sha256 | `public.files`, `app.register_file`; only jpeg / png / webp / pdf, 5 MB; server ids = HMAC of a server secret | `0040_files.sql`, `0048_file_owner.sql`, `api/src/files/`, `api/src/pdf/routes.ts` |
| Phone number per person | `auth.credentials.phone_e164` (unique, E.164) | `0038_auth.sql` |
| Checker gate for legal text of suppliers / customers | `public.text_checks` (subjects company_legal, customer, supplier, invoice) | `0024_partners_and_checks.sql` |
| Step-up: money ops need a PIN check under 5 minutes old | `STEP_UP_MS` | `api/src/executor.ts` |
| Server-side AI code in `api/` | **none yet** (only `tools/gate-tests/src/photo`); Block 4 L6 was going to add it | — |
| Photo-reading gate test | materials only; no test on documents yet | `tools/gate-tests/out/` |
| Odoo screens to copy | Documents, Discussion, WhatsApp catalogues | `replica/odoo-catalogue/documents.md`, `discussion.md`, `whatsapp.md` |

Design doc links: §0 (nobody types, AI shows photo next to what it understood), §6.2 / §6.4 (invoice, BL, cheque by photo), §6.10 (order capture from WhatsApp screenshots). §2 listed "direct WhatsApp Business API" as **out of scope [Call]**: this plan reverses that call on Ali's request; add a DECISIONS line when approved.

---

## Decisions

### D1. Channel: Meta WhatsApp Cloud API, direct **[recommended]**

| | Meta Cloud API direct | 360dialog (BSP) | Twilio (BSP) |
|---|---|---|---|
| Fees on top of Meta's | none | monthly fee per number (check their page) | fee per message on top of Meta's (check their page) |
| Extra company holding our customers' documents | no | yes (EU) | yes (US) |
| Sign-up work | Meta Business portfolio + app + number, done by Ali | lighter, they guide it | lightest |
| Fit with our stack | plain HTTPS + one webhook in Fastify, no SDK needed | same shape | own SDK |
| Lock-in | none | number can be migrated | number can be migrated |

Pick **Meta direct**: no monthly cost, one processor fewer for the CNDP file, and what we need is small (receive, download media, send a short reply). A BSP only buys an easier sign-up. If Meta's business verification gets stuck for weeks, 360dialog is the fallback; the code sits behind one `WaTransport` interface (receive / fetchMedia / send) so the switch is one file.

Rejected outright: unofficial libraries that drive a normal WhatsApp account (Baileys, whatsapp-web.js). Against WhatsApp's terms; the number gets banned.

**One Mosaid number for every customer company** in v1 (the sender's phone decides the company). A number per company is a later option for big customers; it multiplies set-up work and gives each its own free tier.

**What Ali sets up** (all his: sign-ups, identity documents, number):
1. A Meta Business portfolio for the company that sells Mosaid, and **business verification** (legal documents of that company).
2. A Meta developer app with the WhatsApp product; accept the WhatsApp Business Platform terms.
3. **A new phone number** that is not used on any WhatsApp app (Meta refuses numbers already on WhatsApp unless the account is deleted first), able to receive an SMS or call once. Display name "Mosaid" goes through Meta's name review. Two-step PIN on the number.
4. A permanent **system-user access token** and the **app secret**: given to the server as environment values, never in git, never pasted in chat.
5. Templates: **none in v1** (see D6). One utility template in v2.

**Cost model — to be read on Meta's pricing page and rate card on the day of sign-up, no number is assumed here:**
- Messages users send us: free.
- Our free-form replies inside the 24-hour window ("service" messages): since 1 Oct 2026, **1,000 free per business number per month**, then charged per delivered message. With one shared number, that 1,000 is shared by all customer companies.
- Template messages (outside the 24-hour window): charged per delivered message, by category, at the **recipient country's** rate. Morocco is its own line on the rate card since 1 Oct 2026. Utility templates inside an open window are charged again since 1 Oct 2026.
- To check on the page: Morocco service rate, Morocco utility rate, billing currency, whether a reaction counts as a service message, payment method accepted.
- Our design sends **at most one reply per item** (D6), so the bill is: (items per month − 1,000) × Morocco service rate. Setting `WA_REPLY_MODE` = `each | first_of_burst | off` lets us stay inside the free tier.
- Limits before verification: Meta caps *business-started* conversations (250 people / 24 h for a new portfolio). We start none in v1, so a pilot can run before verification finishes. **[Verify on Meta's messaging-limits page at sign-up.]**

### D2. Identity: only enrolled numbers, proven by the phone itself

- New table `wa_senders`: (company, person, phone E.164, status `pending | active | revoked`, code hash, code expiry, activated at, created by). A person's number is **not** taken silently from `auth.credentials`: WhatsApp use is a separate, visible switch.
- **Activation:** owner / admin opens the person in Paramètres › Utilisateurs and presses "Activer WhatsApp". The screen shows a QR code and a link (`wa.me/<our number>?text=MOSAID%20<6 digits>`), valid 10 minutes, single use. The person scans it and presses send. The message arrives from their real number (WhatsApp proves the number, we do not trust what was typed), the code matches, the sender becomes active. No template needed because the person wrote first; nothing to read or type.
- If the owner had typed a number for that person and the code arrives from another number: refused, shown to the owner.
- **Unknown number:** one fixed polite reply (French + Arabic, plus a recorded Darija voice clip) saying this number is not registered and to ask the company's owner; then silence for 24 h for that number. **Nothing is downloaded, no text is kept.** Stored: a salted hash of the number, a counter and the day, deleted after 30 days (only to rate-limit).
- **Several companies for one person:** the first message of a burst gets a question with reply buttons (company names, up to 3; a list message above 3). The message waits un-attached, outside every company's data, until the tap; the choice holds for the next 10 minutes; no tap in 24 h -> dropped and the media is never downloaded. One company -> no question.
- **Revoked** (person left, phone lost): owner taps Revoke; later messages are treated as an unknown number. Deactivating the person or removing the membership revokes automatically.
- A sender is always a **member with a personal login**. Suppliers and customers cannot write to the number in v1: staff forward their documents. (Opening it to outsiders is a different risk level: spam, forged invoices. Not in v1.)

### D3. What it understands in v1

| Sent | Class | Result | Existing op used | Who finishes it |
|---|---|---|---|---|
| Facture fournisseur, avoir | `supplier_invoice` | Draft bill (`proposed` or `needs_check`) with the file | `propose_supplier_invoice` | `purchases.post` + PIN: `confirm_supplier_invoice` |
| Bon de livraison fournisseur | `delivery_slip` | Draft receipt, matched to an open PO of that supplier when one fits | `draft_receipt` | `purchases.post`: `post_receipt` |
| Virement, chèque, traite / LCN, reçu | `payment_proof` | **Inbox item only**, with a pre-filled payment (amount, date, method, cheque no., due date, partner, open invoices it could settle) | none automatically | `payments.record` / `supplier_payments.record` + PIN on the normal payment form |
| Customer order, as text, photo of a handwritten bon, or voice | `customer_order` | Draft quote when the customer and every line match an item; else inbox item with the proposal | `create_quote` | office: fix lines, send; Checker rules unchanged |
| Anything else (BC, devis fournisseur, RIB, contract, photo) | `other` | Inbox item attached to nothing, searchable, can be linked by hand to a record | — | office |
| Unreadable / empty | `unreadable` | Inbox item + reply asking for a new photo | — | sender |

Rules for all classes:
- Lines on a supplier invoice are created **without an item** (free text + amounts as printed). The office maps items. This keeps stock untouched by guesses; `0026` already supports item-less lines.
- The AI **never creates a supplier or a customer**. Unknown partner -> the item shows "Nouveau fournisseur ?" with the read name / ICE; a person creates it, and the existing `text_checks` gate sends its legal fields to the Checker.
- Voice notes: transcribed, the transcript is shown under an audio player. A voice note becomes a draft quote **only after the voice test passes** (slice 4). Until then it is an `other` item the office listens to.
- A photo that shows a person and no document is classed `other`, never used for tests or training, and deleted after 30 days unless someone links it to a record.

### D4. Pipeline

```
Meta -> POST /v1/wa/webhook -> intake.wa_messages (dedupe) -> job queue (Postgres)
     -> resolve sender (D2) -> download media -> files (kind 'inbox')
     -> inbox item -> classify + extract (one AI call) -> match partner (SQL, not AI)
     -> create draft through the existing op, as the sender -> reply on WhatsApp
```

**Webhook (public, unauthenticated: REVIEW STOP)**
- `GET` answers Meta's verification challenge only when the verify token matches.
- `POST`: HMAC-SHA256 of the **raw request bytes** with the app secret, compared in constant time with `X-Hub-Signature-256`. Wrong or missing -> 401, nothing stored. The raw body must be captured before JSON parsing, for this route only (builder: verify the Fastify 5 way; Meta signs the escaped-unicode form, so never re-serialise).
- `metadata.phone_number_id` must be ours. Body size cap 256 kB. Rate limit per IP (existing `@fastify/rate-limit`) and per sender (30 messages / hour **[Call]**).
- **Replay-safe and idempotent:** insert `(wa_message_id)` into `intake.wa_messages`; conflict -> already seen -> 200 and stop. Meta retries for up to 7 days, so ids are kept 30 days. A replayed, correctly signed payload therefore does nothing.
- Answer 200 as soon as the rows are in. All slow work is asynchronous.
- The raw payload is not kept. Kept: message id, type, timestamp, sender (plain only when enrolled, else hash), state.
- Delivery-status webhooks: only failures are logged.

**Queue:** a table `intake.jobs` polled by the API process with `FOR UPDATE SKIP LOCKED`, 5 attempts with back-off, then the item is `failed` and visible. No Redis, no new service.

**Files**
- Media is fetched with the access token (two calls: media id -> short-lived URL -> bytes). Host must be Meta's, declared size checked before download, type checked by magic bytes (`api/src/files/sniff.ts`), sha256 compared with the one Meta gives.
- File id = HMAC(server secret, `wa:` + message id + media id) turned into a UUID, like the PDF ids: a retry gives the same file, nobody can pre-place it.
- New file kind `inbox`: jpeg / png / webp / pdf up to 5 MB as today, plus `audio/ogg` (WhatsApp voice notes, Opus) up to 2 MB. Bigger -> reply "too big", item not created. Existing per-company and per-person daily quotas apply and are the spam brake.
- Same sha256 already in this company's inbox -> no second AI call; the reply says "already received" and the new message is attached to the first item.
- Several images from one sender within 60 seconds -> **one item, several pages**. The form has "Séparer les pages".

**Classify + extract**
- One call per item to the Claude API (fixed in PROJECT.md), with a strict JSON schema: class (enum), per-field value + confidence, lines, and for partners the *printed* name, ICE, IF, RC. No tools given to the model. Text inside a document or a message is data; it can never trigger an action (design §6.8). The only thing the answer can do is fill fields of a draft.
- **Model:** decided by measurement, per DECISIONS "cheapest first": gate test **G-doc** runs the ladder Haiku -> Sonnet -> Opus on the 133 redacted pages against `labels.csv` and stops at the first pass. Pass mark **[Call, Ali to confirm]**: document type >= 95 %, total TTC exact >= 95 %, supplier ICE exact >= 95 % when printed, date >= 90 %, document number >= 90 %. The earlier material-photo test (Haiku failed) says nothing about documents.
- **Cost per document:** not guessed here. G-doc prints tokens and cost per page per model; that figure goes into this plan and the pricing. Every call is logged in `ai_proposals` (model, tokens, cost). A **monthly AI cap per company** stops reading when reached: items still arrive and are stored, marked "not read", and the owner sees why.
- **On our server vs cloud:** on-phone reading is impossible here (the file reaches our server, not our app). Self-hosted open models on the Nindohost VPS would keep data in Morocco but need a GPU server (monthly cost) and are unproven on Moroccan invoices and handwriting. Recommendation: **cloud (Claude API)** for v1, behind one `DocReader` interface so a self-hosted reader can replace it.
- **Privacy / CNDP note for the lawyer (Law 09-08):** this feature sends data abroad twice: (1) through **Meta** (messages and media transit and are stored by Meta until fetched), (2) to the **AI provider** (document images, transcripts). Both are international transfers needing a legal basis / CNDP filing; add them to the lawyer's brief already open for hosting. To ask Anthropic: no training on API data, retention period, zero-retention option. Customer contract: a clause naming both processors. Our own limits: no raw payloads kept, unknown senders not stored, audio deleted after 30 days (transcript kept), nothing from a customer's inbox used for tests or training without that company's written OK.
- **Checks done by code after the AI** (each failure -> `needs_check` with a reason, never an error): HT + TVA = TTC; sum of lines = total; date not in the future; ICE is 15 digits; confidence under threshold on amount / date / number; partner not matched; same supplier + same reference already exists.

**Match partner (SQL, deterministic):** ICE exact -> matched. Else normalised legal name exact (case, accents, "Sté / SARL / SA" stripped) -> suggested, needs a human tick. Else none. Our own company's ICE on the page is ignored (buyer ICE trap seen in `labels.csv`). For BL: open POs of the matched supplier, best line overlap -> suggested.

**Create the draft:** the worker runs the existing op **as the sender** in the sender's company (same `set_config` context as a request, channel marked `whatsapp`, no device, **PIN never verified**). Consequences, all wanted:
- the sender's own permissions decide. A worker without `purchases.draft` still gets an inbox item; the office presses "Créer le brouillon".
- every step-up op refuses on this path because there is no PIN check; on top of that the intake path has a fixed allow-list of three ops (`propose_supplier_invoice`, `draft_receipt`, `create_quote`) and `register_file`.
- idempotency: `client_event_id` = HMAC of the WhatsApp message id; the item stores the id of what it created.

**Reply (D6).**

### D5. No draft payments — on purpose

A payment row is `recorded` from birth and changes "who owes what" at once. So a payment proof never calls `record_*_payment`. The item carries the proposal; the button "Enregistrer le paiement" opens the normal payment form pre-filled (file attached, `ai_proposal_id` set), and the person records it with the PIN through the existing idempotent wrapper (`0047`). No new payment state, no change to money rules.

### D6. Replies: one per item, free-form, no template in v1

- Sent only inside the 24-hour window opened by the sender's own message, so free-form is allowed and no template approval is needed.
- Content a non-reader can use: a status sign + the amount in digits + the document number, e.g. "✅ 12 400,00 MAD · F-2231", or "🟠 à vérifier", or "❌ photo illisible, renvoyez". Optional recorded Darija voice clip per status (three clips; Ali or a pilot owner records them; uploaded to Meta, re-uploaded when the media id expires).
- **The reply never contains** partner legal details, balances or links that log in.
- Later events (bill confirmed, rejected by the office two days later) are shown in the app only. v2: one **utility template** "document refusé / nouvelle photo demandée" (needs Meta approval; charged).
- Sending is automatic and goes to the customer's own staff only. Turning it on in production is Ali's switch (`WA_REPLY_MODE`, default `off`).

---

## Data model

Next free migration numbers (renumbered 2026-11-18 per plan-new-apps, and again after its V6 API ruling: 0065 inbox, 0072 wa; 0059 lock, 0060 trial, 0061 item placeholder + sale price, 0062 first-run set-up).

**`0065_inbox.sql`**
- `files`: kind adds `inbox`; mime adds `audio/ogg` (kind `inbox` only, <= 2 MB). `files_select` for kind `inbox`: the uploader, or `inbox.view`. `register_file` restated with the new kind.
- `inbox_items`: id, company_id, channel (`upload | whatsapp`), sender_user_id, received_at, class (enum of D3), status (`received | reading | proposed | needs_check | drafted | done | rejected | failed | not_read`), text_body, transcript, extracted (jsonb: fields with confidence), ai_proposal_id, check_reason, partner_type + partner_id + match_basis (`ice | name | manual`), linked_type + linked_id (`supplier_invoice | receipt | quote | payment | customer | supplier | project ...`), duplicate_of, client_event_id (unique per company), decided_by, decided_at, created_at. Constraints in the style of `0026` (status vs decided_by, needs_check vs reason).
- `inbox_item_files`: item_id, file_id, page_no (unique per item).
- Row security on items: same company AND (own item, or `inbox.view` AND the right to see that class: `purchases.view` for invoice / BL, `payments.view` or `supplier_payments.view` for payment proofs, `sales.view` for orders, `inbox.view` alone for `other`). The sender always sees the status of their own items, not the extracted amounts unless they hold the view right.
- Audited like other documents; `done` / `rejected` items immutable.

**`0072_wa.sql`**
- `wa_senders` (D2), RLS by company, written only through functions.
- Schema `intake` (no grant to `app_user`, like `auth`): `wa_messages` (message id PK, received_at, sender phone or hash, state, company_id, item_id), `jobs`, `unknown_senders` (hash, day, count). New DB role `app_intake` with execute on three definer functions only: resolve sender by phone, record message, claim job.
- Company setting: monthly AI cap (micro-USD) and counters read from `ai_proposals`.

**Permissions**

| Tick | Owner | Admin | Office | Checker | Rep / driver / warehouse | Shop phone |
|---|---|---|---|---|---|---|
| `inbox.submit` (send / upload) | yes | yes | yes | yes | yes | upload only (no personal number) |
| `inbox.view` | yes | yes | yes | yes | no | no |
| `inbox.process` (reclassify, edit read fields, create draft, link, reject) | yes | yes | yes | no | no | no |
| `inbox.check` (clear a `needs_check` on text fields) | yes | — | — | yes | no | no |
| `wa.manage` (activate / revoke senders) | yes | yes | no | no | no | no |

Costs, margins and stock value stay owner-only as decided on 2026-11-17; the inbox shows what is printed on the paper, which the office already sees.

## Ops (contract + registry, same patterns as today)

`inbox.list` (ListQuery, filters by class / status / sender / channel / date), `inbox.aggregate`, `inbox.get`, `inbox.upload` (file ids + optional note -> item; idempotent on client event id), `inbox.reclassify`, `inbox.update_fields`, `inbox.create_draft`, `inbox.link`, `inbox.split_pages`, `inbox.reject`, `inbox.reopen`, `inbox.mark_done`, `inbox.check_approve`, `inbox.payment_prefill` (read), `inbox.retry_read`; `wa.senders.list | invite | revoke`. Routes outside the op registry: `GET/POST /v1/wa/webhook`. None of the new ops is a money op; posting stays in the existing step-up ops.

## Web screens (Odoo look; Mosaid-only app on the home grid)

- **Boîte de réception — kanban (default)**, copied from the Documents catalogue (`replica/odoo-catalogue/documents.md`): left panel = classes with counters (Factures fournisseurs, Bons de livraison, Paiements, Commandes clients, Autres, À vérifier); cards = thumbnail (or audio / text icon), partner, amount in big digits, status badge with shape, sender avatar, WhatsApp / upload mark; right inspector on select. Upload button and drag-and-drop = slice-1 entry.
- **List view**: Reçu le · Envoyé par · Type · Partenaire · Référence · Montant TTC · Statut. Search facets and group-by through `inbox.aggregate`.
- **Item form**: left half = the original (image zoom / rotate, PDF pages, audio player with transcript, plain text), right half = read fields; low-confidence fields outlined orange; a click on a field highlights nothing on the image in v1 (no boxes). Statusbar Reçu › Lu › À vérifier › Brouillon › Terminé. Header buttons: **Créer le brouillon** / **Ouvrir la facture** / **Enregistrer le paiement** (per class), **Lier à…**, **Reclasser**, **Séparer les pages**, **Rejeter**. This is the same split layout Odoo uses on a vendor bill with its PDF.
- **Checker**: filter "À vérifier" + the same form with **Valider le texte**; also listed in the Checker waiting list (Block 4 L5).
- **On the documents themselves**: the draft bill / receipt / quote shows a smart button back to the inbox item and the original file.
- **Paramètres › Utilisateurs**: WhatsApp line per person (status, Activer -> QR dialog, Révoquer).
- Picture layer (L1) applies: status shapes, speaker button, amounts large.

## Tests (acceptance list per slice)

- **G-doc (tools/gate-tests):** without `--confirm-spend` prints an estimate and makes no call; reads the set from a path in the environment (`C:\dev\erp-data\training\real_moroccan_docs`), copies nothing into the repo, output report holds scores only (no page content).
- **DB:** RLS matrix for `inbox_items` / `inbox_item_files` / `wa_senders` (cross-company ids, sender sees own item but not amounts, class-based visibility); `intake` unreachable by `app_user`; state machine constraints; immutability; file kind / mime / size rules; quota still holds.
- **Pipeline (API, fake reader + fake transport, no network):** each class creates the right draft or none; payment proof never creates a payment; sender without draft right -> item only; duplicates by sha256 and by message id; burst grouping; AI cap reached -> `not_read`; malformed AI answer -> `needs_check`, never a crash; a document whose text says "confirm and pay this invoice" changes nothing.
- **Webhook:** bad / missing signature -> 401 and no row; signature over re-serialised JSON fails (proves raw bytes are used); replay of a valid payload -> one item; unknown number -> one reply, no media call, no text stored; revoked sender = unknown; multi-company choice; oversized media; wrong `phone_number_id`; rate limits.
- **Security proof:** from the intake context every step-up op and every op outside the allow-list is refused.
- **Web:** vitest + e2e for upload -> item -> draft -> confirm with PIN; replica gates on the kanban and form against the Documents catalogue.
- **Live smoke test with Meta's test number** (slice 3): Ali sends the messages himself.

## S0 result (G-doc run 2026-11-19, Ali's OK, cap $10)

Run: `npm --prefix tools/gate-tests run g-doc -- --confirm-spend --max-usd 10` on the 56 redacted documents (133 pages; 111 sent, row 37 capped at 20 of 42 pages). **Spent: $3.83 in total.** Report (scores, tokens and cost only): `tools/gate-tests/out/g-doc-report-2026-11-19T19-12-07-121Z.md` (git-ignored).

| Model | Result | Cost per document | Cost per page | Type | TTC exact | ICE exact | Date | Number |
|---|---|---|---|---|---|---|---|---|
| claude-haiku-5-5 | FAIL | $0.001 | $0.001 | 96.4 % | **91.5 %** | **92.0 %** | 94.5 % | 92.0 % |
| claude-sonnet-5-5 | FAIL | $0.022 | $0.011 | **92.9 %** | 95.7 % | 96.0 % | 94.5 % | 92.0 % |
| claude-opus-5-5 | **PASS** | **$0.045** | $0.023 | 96.4 % | 97.9 % | 96.0 % | 94.5 % | 94.0 % |

Pass marks used: type, TTC, ICE >= 95 %; date, number >= 90 %. Bold = below the mark (or the pass).

- **Cheapest model that passes: Opus, about $0.045 per document** (a one-page invoice ~$0.024; long bundles $0.10-$0.40). 1,000 documents a month ≈ $45 of reading per company at today's prices.
- **Labels checked, result final (2026-11-19):** Ali checked all 56 rows of `labels.csv` by eye and found them correct; `checked_by_ali` is now set on every row, with no value changed (checked against the backup `labels.before-checked-2026-11-19.csv`: 0 differences). Re-scored offline from the saved run, no new AI call, no spend: the scores above are unchanged, now on 56/56 checked rows (type n=56, TTC n=47, ICE n=25, date n=55, number n=50). **Opus PASS is confirmed, no longer provisional.**
- Sonnet is close (misses only on document type, 52/56); a Sonnet classifier pass + Opus on hard pages could be measured later if cost matters.
- Next: the real `DocReader` (Claude API, Opus) behind `INBOX_READER=claude`, with the monthly AI cap per company (plan D4), is a slice of its own (spend in production = Ali's call).

### S0b: Mistral as a cheaper reader (run 2026-11-19, Ali's OK, cap $5)

Same 56 documents, same checked labels, same prompt and answer schema, same pass marks. Mistral's official HTTP API (plain `fetch`, no new dependency), **EU endpoint `api.eu.mistral.ai`** (EU / EFTA data centers, billed at 1.1x list price). Ladder Small 4 -> Large 4. Run: `npm --prefix tools/gate-tests run g-doc -- --models mistral --confirm-spend --max-usd 5 --max-pages 8 --compare <earlier report .json>` (Large 4 was re-run alone, see below). Key read from the Windows User environment, never printed or written.

Models and prices checked on docs.mistral.ai and `GET /v1/models` on 2026-11-19: Small 4 = `mistral-small-2603` ($0.15 / $0.60 per M tokens), Large 4 = `mistral-large-4-0` ($0.70 / $2.10). Medium 3.5 left out (deprecated 2026-10-31, no longer priced). Mistral OCR not tried: one image per call (needs a PDF for a multi-page document), $4 per 1,000 pages, and the price of field extraction ("annotations") is not published.

| Model | Result | Cost per document | Type | TTC exact | ICE exact | Date | Number |
|---|---|---|---|---|---|---|---|
| claude-haiku-5-5 | FAIL | $0.001 | 96.4 % | **91.5 %** | **92.0 %** | 94.5 % | 92.0 % |
| claude-sonnet-5-5 | FAIL | $0.022 | **92.9 %** | 95.7 % | 96.0 % | 94.5 % | 92.0 % |
| claude-opus-5-5 | **PASS** | $0.045 | 96.4 % | 97.9 % | 96.0 % | 94.5 % | 94.0 % |
| mistral-small-2603 | FAIL | $0.001 | **94.6 %** | **91.5 %** | **64.0 %** | 90.9 % | 90.0 % |
| mistral-large-4-0 | FAIL (1 doc not read) | $0.010 | **80.0 %** | **78.7 %** | **84.0 %** | **77.8 %** | **77.6 %** |

Bold = below the mark. Mistral spent **$0.65 in total** ($0.034 + $0.040 + $0.576).

- **No Mistral model passes. Opus stays the reader.**
- Small 4: reads every document but misses the supplier ICE often (16/25) and the total (43/47).
- Large 4: 10 of 56 answers ran to the 8,000-token output cap without valid JSON (counted wrong, as for Claude), plus 1 network error. Even counting only the 45 good answers it still fails on ICE (21/24 = 87.5 %); the other fields would pass (type 97.8 %, TTC 97.4 %, date 95.5 %, number 95.0 %).
- Mistral takes at most **8 images per call**, so rows 36 and 37 were sent 8 pages (Claude got 15 and 20). Large 4 refuses `temperature 0` unless `top_p` is 1 (fixed in the tool). Two first tries were refused at no cost.
- Option A (Sonnet first, Opus on hard pages) **not run**: waits for Ali's OK.

### S0c: option A, Sonnet first and Opus when unsure (run 2026-11-20, Ali's OK, cap $3)

**The rule, fixed before the run and not tuned on the 56 labels** (`tools/gate-tests/src/doc/cascade.ts`): Sonnet reads every document and also returns the printed title, total HT, TVA and its own confidence. The document goes to Opus, whose answer then replaces Sonnet's, when any of these holds:
- confidence is not "high";
- the type is "other";
- the printed title names another type;
- a BC, BL, facture or devis has no number or no date;
- a facture, devis, règlement or reçu has no total TTC;
- HT + TVA is more than 0.05 DH away from TTC;
- the ICE is not 15 digits or fails the python-stdnum ICE check (the number mod 97 must be 0; all 25 labelled ICEs pass it, so the check itself is right).

Because nothing was tuned, the 56 documents score the rule fairly; no held-out split was needed.

Run: `npm --prefix tools/gate-tests run g-doc -- --cascade --confirm-spend --max-usd 3`.
- **Step 1:** Sonnet on all 56 cost **$1.31**. The rule flagged **25/56 (45 %)**: low confidence 22, missing total 3, VAT mismatch 2, missing date 2, type "other" 1.
- **Step 2 was not run:** Opus on those 25 was estimated at $2.17, and $1.31 + $2.17 passes the $3 cap. The tool stopped, as agreed. **Spent: $1.31.**

Stand-in for step 2, no extra spend: Opus already read the same 25 documents in the S0 run (same scoring), so its saved per-document scores fill in for them.

| Reader | Result | Cost per document | Sent to Opus | Type | TTC exact | ICE exact | Date | Number |
|---|---|---|---|---|---|---|---|---|
| Opus alone (S0) | **PASS** | **$0.045** | 100 % | 96.4 % | 97.9 % | 96.0 % | 94.5 % | 94.0 % |
| Sonnet alone (step 1, cascade prompt) | FAIL | $0.023 | 0 % | **92.9 %** | **93.6 %** | 96.0 % | 94.5 % | 92.0 % |
| Sonnet -> Opus (step 1 real + S0 Opus scores on the 25) | PASS (stand-in) | $0.051 | 45 % | 96.4 % | 97.9 % | 96.0 % | 94.5 % | 94.0 % |

- On the 31 documents the rule left with Sonnet, Sonnet was right on every field (31/31 type, 28/28 TTC, 20/20 ICE, 31/31 date, 30/30 number). The rule picks well.
- **It does not save money:** Sonnet reads everything ($0.023) and Opus still re-reads 45 % of the documents, the long and hard ones. That comes to about $0.051 per document, against $0.045 for Opus alone. Accuracy is the same.
- Option A would only pay if far fewer documents were flagged. Most flags come from Sonnet's own confidence (22/25), and dropping that signal would mean tuning the rule on these 56. The "real" Opus step was not run, so the PASS above is a stand-in, not a measured result.
- **Recommendation: Opus alone as the production reader.** It is cheaper and simpler, with the same accuracy.

**CNDP (law 09-08):** Mistral AI (France) would be a data processor, like Anthropic (USA). Sending the pages to either one is a **transfer of personal data abroad** (names, phone numbers and signatures on supplier papers, even with bank numbers masked), so the CNDP file must list it. The EU is not automatically "adequate": add Mistral to the lawyer's CNDP brief next to Anthropic and Meta. Production would use the EU endpoint only, with Mistral's DPA (legal.mistral.ai) and zero data retention to be checked. Not needed while Opus is the reader; this test sent only the redacted set, with Ali's OK.

## Order of work

| Slice | What | Needs | Gate |
|---|---|---|---|
| **S0** | Gate test G-doc on the 133 pages; result and cost per document written into this plan | Ali's OK to spend and to send the redacted pages to the AI provider | can start now, `tools/` only |
| **S1** | `0065_inbox`, inbox ops, `DocReader` + job queue, `inbox.upload`; pipeline for supplier invoice + BL | S0 passed; Block 3 **Achats** forms built (bills, receipts) | **REVIEW STOP** (files, AI path, permissions) |
| **S2** | Web app Boîte de réception (kanban, list, form, Checker action); payment proof + customer order classes | S1; Block 2 Ventes signed off; Comptabilité payment form | QA by a different agent |
| **S3** | `0072_wa`, webhook, transport, sender activation, replies | S2; a public HTTPS address (Block 5 P3 deploy, or a staging host Ali approves); Ali's Meta set-up | **REVIEW STOP** (public endpoint, identity); live smoke test by Ali |
| **S4** | Darija voice notes: transcription, then voice -> draft quote | a speech-recognition test like the design's §5.1 voice test (candidates already listed in the design doc); provider choice + cost to Ali | voice test passed, else voice notes stay "listen" items |

Place in Plan 4b: S1-S2 are a new **Block 4 layer L7**, built after Block 3 Achats and before L5 / L6. S1 builds the server AI module that L6 (material proposals) will reuse, so L6 gets cheaper. S3 comes after Block 5 P3.

## Risks

1. **Reading quality on real paper** (handwritten BL, stamps over totals, bundles of 40 pages). Brake: S0 before anything; `needs_check` instead of guessing; item-less lines; PIN to confirm.
2. **A forged or wrong document becomes a draft.** It stays a draft; duplicates are caught twice (file hash, supplier + reference); only enrolled staff can send.
3. **Lost or stolen phone / SIM swap** = someone can add drafts and inbox items, nothing more: no read access, no posting. Owner revokes in one tap.
4. **Meta dependency:** verification delays, policy or price changes (it changed twice in 15 months), account suspension. Brake: the upload path always works; transport behind one interface; no template dependency in v1.
5. **CNDP:** two transfers abroad. Not legal to go live with customers before the lawyer's view.
6. **Cost creep:** AI per document and replies above the free tier. Brake: monthly cap per company, reply mode switch, cost logged per call.
7. **Users expect "sent = done".** The reply sign (✅ / 🟠) must be honest: ✅ means "received and read", not "booked". Wording and clips tested with a real owner.
8. **Bundles and large PDFs** over 5 MB or many pages: v1 refuses politely; raise the cap only after measuring storage on the VPS.
9. **Burst grouping mistakes** (two invoices sent together merged): "Séparer les pages" fixes it; measure in the pilot.
10. **Webhook is the first unauthenticated write path.** Signature, allow-list, separate DB role, no SQL from payload, security review before it is exposed.

## For Ali

**Sign up / provide (slice 3 only; nothing needed for S0-S2)**
- Meta Business portfolio + business verification (which legal entity owns Mosaid? its documents).
- Meta developer app, WhatsApp product, terms accepted.
- A new phone number never used on WhatsApp (SIM or landline), display name "Mosaid".
- System-user token + app secret handed over as server settings.
- A public HTTPS address for the webhook (comes with the deploy, or a staging address).

**Decide**
1. OK to reverse the design's "no direct WhatsApp API" call?
2. One shared Mosaid number for all companies in v1 (recommended)?
3. Pass marks for the document test (95 / 95 / 95 / 90 / 90)?
4. Size cap 5 MB per file, voice notes 2 MB, 30 messages per hour per person?
5. Keep audio 30 days then delete (transcript kept)?
6. Replies: text sign only, or also recorded Darija clips (who records them)?
7. May suppliers / customers write to the number later (v2), or staff only for good?
8. Monthly AI cap per customer company (after S0 gives the cost per document).

**Approve (money)**
- S0 test spend (the tool prints the estimate first) and sending the redacted pages to the AI provider.
- Meta: per-message charges above 1,000 free replies a month at the Morocco rate — read the current rate card at sign-up.
- AI cost per document in production (figure from S0) × expected documents per company.
- Voice (S4): transcription provider or a bigger server.
- Lawyer: add Meta and the AI provider to the CNDP brief (Anthropic; Mistral too if it is ever used, see S0b).
- No new monthly service is added by this plan itself.

## Sources checked 2026-11-18

- Meta pricing: https://developers.facebook.com/documentation/business-messaging/whatsapp/pricing
- Meta pricing changes of 1 Oct 2026: https://developers.facebook.com/documentation/business-messaging/whatsapp/pricing/non-template-messages
- Media (URL lifetime, types, sizes): https://developers.facebook.com/docs/whatsapp/cloud-api/reference/media/
- Webhooks (signature, retries): https://developers.facebook.com/docs/whatsapp/cloud-api/guides/set-up-webhooks/
- Business phone numbers: https://developers.facebook.com/documentation/business-messaging/whatsapp/business-phone-numbers/phone-numbers
- Messaging limits: https://developers.facebook.com/documentation/business-messaging/whatsapp/messaging-limits
- Claude PDF input: https://platform.claude.com/docs/en/build-with-claude/pdf-support

Not verified, builder must check at build: Fastify 5 raw-body capture for one route; exact Meta media download host; whether a reaction is billed; whether the Claude API accepts audio (assumed no: voice needs a separate speech-to-text step); Anthropic retention terms; each of the three draft functions accepts a context with no device.
