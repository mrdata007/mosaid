# Mosaid wave 5: architecture

**Date:** 2026-12-03 (written 2026-12-02) | **Author:** Fable 5.2 (architect) | **Status:** for the lead's check, then Ali
**Inputs read:** the four Gemini drafts on main (`docs/superpowers/specs/drafts/2026-12-01-w5-{2,3,4,5}-*.md`), the research brief
(`docs/launch/prompt-gemini-wave5-research-2026-12-01.md`), the model router draft PR #286 (`origin/feat/ai-model-router`:
`api/src/ai/router/*`, `api/src/ai/eval/harness.ts`, `api/src/cli/ai-eval.ts`), `brief-claude-builders-rules.md`, the scheduled-task
brief, and the real code on `origin/main` (migrations up to 1162, executor, registry, mail, inbox, MCP, voice and text chat).

## 0. Scope and what changed since the briefs

| Feature | Status | Migration range |
|---|---|---|
| W5-1 "Payer maintenant" card link | **OUT. Not designed.** Ali's last word (2026-12-02): no card payment links. | 1240-1249 stays unused |
| W5-2 Cash forecast | in | 1190-1199 |
| W5-3 Debt collection (reminders, no link) | in | 1200-1209 |
| W5-4 Tender bid price help | in | 1210-1219 |
| W5-5 Own document inbox + PWA + RH gatekeeper | in | 1220-1229 |
| W5-6 "Mosaid IA does it for you" (actions) + model routing | in | 1230-1239 |
| W5-7 Customer portal (view and download only, **no pay button**) | in | 1250-1259 |

- **No freeze, no "after the launch".** Go-live waits for the whole product. Every PR merges as soon as it passes review and the 9-job
  CI. Each feature still ships behind a per-company switch that starts OFF, so the rollout can be staged company by company.
- **Numbers to avoid** (existing or claimed): 1145, 1150-1166, 1170, 1175-1189. The lead hands one number per PR from the ranges above.
- Where the Gemini drafts asked Ali a question, this document picks a default (rule "Research = accountant's answer / decide for Ali")
  and lists it in section 9 so he can overturn it.

## 1. Rules that apply to every wave-5 PR

1. **No new write path for money.** Wave 5 adds zero ledger postings of its own. W5-2, W5-3, W5-4, W5-7 are read-only on money.
   W5-6 only calls existing ops, so any posting happens inside the existing function, in the same transaction, to the same CGNC
   accounts as the screen button. A PR that adds an `INSERT` into a ledger table is wrong by definition.
2. **Privacy wall in the database, not in the tool host.** The marker is `app.ai_channel = '1'` (set by the executor,
   `api/src/executor.ts:141`, and by `aiChannel()` in `api/src/ai/channel.ts`); the test is `app._payroll_ai_channel()` (0950).
   Every new function that could return RH, pay, wage or CIN data must check it in **plpgsql** and be covered by a PG16 test.
   Existing walls to keep green: 0950, 0971, 1135, 1136, 1137.
3. **Migrations.** One number per PR, given by the lead. Never edit a migration on main. Any `CREATE OR REPLACE` copies the body from
   the migration **applied last** (`db/src/migrate.ts` applies 0329 after 0563/0564, and 0331 after 0329), restates
   OWNER / REVOKE / GRANT, and names the source in the PR. Permission checks in plpgsql.
4. **Registry.** Registry SQL has no `;`, no `${`, starts with SELECT or WITH; a write op is exactly one `app.*` call.
5. **Per-company switch + plan.** Same pattern as payroll (0972) and install-app (0790): a boolean on `public.plan_tiers` when the plan
   limits the feature, a switch on `public.companies` written only by one owner op, and one `app.<feature>_enabled()` function computed
   live. No stored copy of the effective value.
6. **PIN.** Only on rare high-stakes actions, through the existing sliding 60-minute window (`auth.renew_step_up`, 0410; registry
   `stepUp`). Wave 5 adds PIN in exactly three places: switching the customer portal on (W5-7), switching Mosaid IA to the "commit"
   level (W5-6), and every Tier 3 confirmation (W5-6). Nothing else.
7. **Web.** No literal text in JSX; FR + AR keys added in place, never reordered; logical CSS for RTL; 375 px first.
   Low-literacy pattern for every new screen: one big answer, traffic-light colour **plus** an icon (never colour alone), amounts in
   large digits with "DH", at most 2 primary buttons, pictures on tiles. In Arabic, numbers, dates and document numbers are wrapped
   as LTR runs (`dir="ltr"` span / `<bdi>`).
8. **Tests.** Every PR has a test that fails on main and passes on the branch. PG16 tests run on the CI server. Laptop: only the
   touched vitest files, `--maxWorkers=2`.
9. **Golden Chain.** The six chains `api/test/cross-module/chain-01..06-*.test.ts` are **not on main yet**: they live on
   `origin/chore/gate-cross-module` and `origin/test/cross-module-chain-0N`. **Prerequisite P0:** the lead merges that gate before any
   wave-5 chain extension. Extensions are new files `chain-07..12`, named below.
10. **PR labels.** First line "MONEY - Fable review" for W5-2 (figures), W5-3 (amounts in reminders), W5-4 (legal band).
    "SECURITY - second review" for every W5-5 public endpoint, all of W5-6 and all of W5-7.
11. **New packages:** none planned. Each place where a package would be tempting says so and gives the no-package route.

Roles on main (0002): `owner, office, checker, worker, warehouse, rep, driver`. Plans (0420): `atelier, pro, marches`.

---

## 2. W5-2 Cash forecast ("Will I have enough on the 30th?")

**In one line:** one SQL function adds up what Mosaid already knows, day by day; no AI, no bank feed, no posting.

### 2.1 Data model and migrations (1190-1199)
- **1190 `public.cash_recurring_items`**: `id, company_id, label, direction ('out'|'in'), amount_centimes bigint > 0, category
  ('rent','loan','leasing','utilities','insurance','accountant','tax','other'), frequency ('monthly','quarterly','yearly'),
  day_of_month 1..31 (clamped to the month's last day), start_on, end_on NULL, active, created_by, created_at`. RLS by company.
  IS instalments (31 Mar / 30 Jun / 30 Sep / 31 Dec) are entered here by the user as category `tax`: Mosaid does not compute IS.
- **1191 `app.cash_forecast(p_days integer)`** (30 / 60 / 90, max 120), plpgsql, STABLE, SECURITY DEFINER, returns jsonb:
  - `start`: from `app.cash_position_detail()` (0565): cash + bank, `bank_as_of`, `stale` when the bank figure is older than 7 days.
  - `lines[]`: `{date, kind, direction, certainty, amount_centimes, ref_type, ref_id}` with `certainty` in
    `committed | expected | uncertain`.
  - `days[]`: running balance per day in two scenarios, `low_point {date, balance}` for each, and `answer` (`ok | tight | short`).
- **1192** payroll and tax lines (separate PR, see privacy).

**Sources and the no-double-count rules (the heart of the feature):**

| Line | Source on main | Certainty | Rule |
|---|---|---|---|
| Customer invoices due | `app.document_open('in', ...)` (0074) | expected | only `open_centimes`; state `in_payment` is skipped (its cheque/LCN is counted below) |
| Customer invoices already late | same | uncertain | never counted in the prudent scenario; shown as their own bucket |
| Cheques / LCN received, not cashed | `app.instruments_due` (0033:694), `payments` direction `in` | expected | on `due_date` |
| Supplier bills, expenses due | `app.document_open('out', ...)` | committed | open part only; `in_payment` skipped |
| Cheques / LCN given | `payments` direction `out` + `issued_instruments` (0991) in `prepared`/`printed` (not yet `given`) | committed | a `given` instrument is counted once, through its payment |
| Recurring items | 1190 | committed | occurrences inside the window, skipped when a matching supplier bill exists is NOT attempted (user's job; a hint is shown) |
| VAT | `app._finance_vat_deadline`, `app._finance_vat_target_period`, `finance._compute_vat_section` (0706, 0708) | committed (estimate) | one line on the legal due date |
| Payroll net, CNSS, IR | `pay_runs`, `payslips` totals, payroll payments (1001), CNSS due the 10th, IR end of next month | committed | **one total line each**, see 2.4 |

**Defaults decided (draft questions):**
1. Late invoices: separate "En retard, incertain" bucket, excluded from the prudent balance.
2. Cheques given: the **prudent** scenario counts them **today** (a cheque is payable on sight); the **agreed** scenario uses the agreed
   date. LCN always on its due date. The screen shows both low points and a one-line warning about cheques.
3. A user without `payroll.view` sees the forecast **without** payroll, with a fixed banner "Salaires non inclus". The balance is
   computed without it too, so nothing can be inferred by subtraction.

### 2.2 Ops and permissions
- `cash_forecast.get` (read): requires `payments.view`. `cash_recurring.list/create/update/archive`: new permission
  `cash_forecast.manage` (owner, office). No PIN. All plans. Switch `companies.cash_forecast` default false, owner op
  `company.set_cash_forecast`.

### 2.3 Screens
- **Comptabilité > Trésorerie prévisionnelle**: top card = the answer for a chosen date (chips "Fin du mois", "30 j", "60 j", "90 j"):
  green tick / orange / red cross, the lowest balance and its date in large digits. Below: a simple bar strip per week, then the list
  grouped by date with pictogram per kind. Tap a line opens the source document. Second tab: "Charges fixes" (tiles: loyer, crédit...).
- **Accueil** owner tile: 30-day low point, red when short.
- Stale bank balance: orange banner with a button to the bank balance screen.

### 2.4 Money, ledger, privacy
- Ledger: none. Read-only. Every amount comes from an existing canonical function; the forecast never re-derives an open amount.
- Payroll shows as totals only, to a human with `payroll.view`. Names and individual pay never leave the pay tables.
- **AI wall (database):** `app.cash_forecast` raises `forbidden_role` when `app._payroll_ai_channel()` is true, payroll or not. A
  forecast without salaries read aloud as "you have enough" would be a false reassurance, so Mosaid IA may only **open the screen**
  (W5-6 Tier 1 navigation). No forecast tool is ever declared to a model.

### 2.5 Threats and controls
| Threat | Control |
|---|---|
| False green (stale bank, unrecorded spending) | stale flag, two scenarios, "indicatif" wording, no "guaranteed" language |
| Salary total inferred by a non-payroll user | payroll excluded from lines **and** balance without `payroll.view` |
| Double counting | rules in the table above, each with its own test |
| Heavy query | window capped at 120 days; one function call; no per-row op |

### 2.6 Tests
- PG16 `db/test/cash-forecast.test.ts`: invoice with a pending cheque counted once; given cheque counted once; prepared instrument
  counted; late invoice only in `uncertain`; recurring day 31 in February; VAT line date; without `payroll.view` no payroll in lines or
  balance; raises on AI channel (owner included); other company sees nothing.
- **Golden Chain `chain-07-cash-forecast.test.ts`**: invoice posted -> cheque received -> supplier bill -> cheque issued -> pay run
  validated -> forecast equals a hand-computed table to the centime -> record the payments -> the lines disappear and the start
  balance moves by the same amounts.
- Web: answer card states, RTL snapshot at 375 px, keys present in FR and AR.

### 2.7 Build order (Gemini-sized PRs)
| PR | Content | Depends on |
|---|---|---|
| W5-2a | 1190 table, recurring ops, permission, switch | - |
| W5-2b | 1191 forecast function + op + PG16 tests (no payroll yet) | 2a |
| W5-2c | 1192 payroll / CNSS / IR / VAT lines + wall tests | 2b |
| W5-2d | Screen + "Charges fixes" tab | 2b |
| W5-2e | Accueil tile + chain-07 | 2c, 2d, P0 |

### 2.8 Needs Ali
Nothing to buy or sign. Optional: confirm the three defaults in 2.1.

---

## 3. W5-3 Debt collection (reminders only, no link)

**In one line:** a "who owes me" queue, reminders at chosen steps by email or the phone's share sheet, and a late-payer banner before
selling again. Text is a fixed template; no AI.

### 3.1 Data model and migrations (1200-1209)
- **1200 `public.collection_settings`** (one row per company): `enabled boolean default false`, `mode ('prepare'|'auto_email')
  default 'prepare'`, `steps integer[] default '{7,30,60}'` (1 to 5 values, ascending, each 1..365), `attach_pdf boolean default
  true`, `warn_after_days integer default 7`.
- **1200 `public.collection_pauses`**: `company_id, scope ('customer'|'invoice'), ref_id, reason, until_on NULL, created_by`.
- **1201 `public.collection_reminders`**: `id, company_id, customer_id, channel ('email'|'share'|'copy'), language, total_open_centimes,
  sent_at, sent_by (NULL = automatic), outbox_id NULL`; and **`collection_reminder_invoices`**: `reminder_id, company_id, invoice_id,
  step_days, open_centimes, days_late`, with `UNIQUE (company_id, invoice_id, step_days)` for automatic sends (one automatic reminder
  per invoice per step, ever).
- **1202 functions** (plpgsql): `app.collection_queue()` (per customer: invoices late, days, open amount, last reminder, paused);
  `app.collection_due(p_as_of)` (worker); `app.collection_prepare(p_customer_id)` (returns the **fields** of the message, not a
  sentence); `app.collection_log(p_customer_id, p_channel, p_invoice_ids)`; `app.collection_pause / resume`;
  `app.customer_late_status(p_customer_id)` (colour, oldest days late, total late, bounced unsettled) built on
  `app.customer_exposure`.
- **1203 hand-over from the old C1 reminder:** `app.mail_c1_due()` (0203, restated in 0450: the builder must confirm which is
  applied last) returns no row for a company where `collection_settings.enabled`, so nobody gets two reminders.

**Defaults decided:** new companies start in **prepare** mode (the owner sees the queue and taps Share or Send; automatic email is an
owner choice); the late-payer banner shows from **7 days late or any unsettled bounced cheque/LCN**; **one grouped message per
client** listing each invoice.

### 3.2 The message
- Fields only: company name, client name, per invoice: number, date, amount due, days late; the total. FR or AR from
  `customers.preferred_language`. Rendered in `api/src/mail/templates.ts` (email) and the same template on the web for sharing.
- **No URL of any kind in the body**: no payment link, no login link, no portal link. A test asserts no `http`, no `www.` in the FR and
  AR bodies.
- **No penalty wording.** Loi 69-21 fines are owed to the State, not to the seller: the template never mentions penalties or interest.
- Opt-out: `customers.email_optout_at` is respected. The unsubscribe goes in the `List-Unsubscribe` **header** only (the mail app's own
  button), not in the text. See section 9, question for Ali.
- PDF: attached only when `attach_pdf`, only `posted` invoices of that customer and company, at most 5 files and 5 MB in total; over
  that, no attachment and the list is in the text. Needs attachment support in `OutMail` / `httpMailer` (Brevo `attachment` field).

### 3.3 Ops and permissions
- `collection.queue`, `collection.prepare` (read): new `collection.view` (owner, office). `collection.send_email`, `collection.log_share`,
  `collection.pause`: `collection.send` (owner, office). Settings: owner. `customers.late_status`: any role holding `sales.view`
  (returns colour, days and total only). No PIN. All plans. Automatic mode stays under the existing `mail_settings` daily cap.

### 3.4 Screens
- **Relances** (Comptabilité and Ventes): one card per client, biggest debt first: name, total due large, "45 j" badge with colour and
  icon, last reminder date. Buttons: **Partager** (`navigator.share({text})`, clipboard fallback on desktop, then `collection.log_share`),
  **Email** (preview, then send), **Pause**. Precedent: `FinanceLettersPage.tsx:130-147`.
- **Late-payer banner** on `devis.form.ts` (new quotes included), `commandes.form.ts`, `factures.new.tsx`, `factures.form.ts`. It warns;
  it never blocks (`credit_hold`, 0186, stays the only block).
- **Paramètres > Notifications**: steps as three big number tiles, "Joindre la facture" switch, mode switch.

### 3.5 Money, ledger, privacy
- Ledger: none. The amount in a message is `open_centimes` from `app.document_open`, **recomputed in the sending transaction**; an
  invoice paid or `in_payment` since the queue was shown is dropped, and an empty message is not sent.
- No RH data. No model call anywhere in this feature.

### 3.6 Threats and controls
| Threat | Control |
|---|---|
| Reminder for a bill already paid | recompute at send; `in_payment` excluded; pause per invoice/client; prepare mode by default |
| PDF of another client attached | function filters company + customer + posted; cross-customer test |
| Mail abuse / header injection | daily cap; subject and names stripped of CR/LF; recipient only from `customers.email` |
| Phishing look-alike | no links at all, so a real Mosaid reminder is recognisable by having none |
| Fake "shared" log | log is informational only; never changes an amount or a status |

### 3.7 Tests
- PG16: steps fire once per invoice and step; pause; `in_payment` and paid excluded; paid between queue and send; C1 silent when
  collection is on; `customer_late_status` leaks no invoice list to a `sales.view`-only role.
- API: body has no URL (FR, AR); attachment rules; cap respected. Web: banner on the four forms, share fallback, RTL.
- **Golden Chain `chain-08-collection.test.ts`** (extends order-to-cash): invoice -> 8 days late -> step 7 reminder prepared and logged
  -> banner shows on a new quote -> payment recorded and allocated -> no step 30, banner gone, queue empty.

### 3.8 Build order
| PR | Content | Depends on |
|---|---|---|
| W5-3a | 1200 settings + pauses, ops, switch | - |
| W5-3b | 1201-1202 queue, prepare, log, late status + PG16 tests | 3a |
| W5-3c | Relances screen + share + settings UI | 3b |
| W5-3d | Late-payer banner on the four forms | 3b |
| W5-3e | Mailer attachments + automatic mode + 1203 C1 hand-over | 3b |
| W5-3f | chain-08 | 3c-3e, P0 |

### 3.9 Needs Ali
- Yes/no: is the invisible `List-Unsubscribe` header acceptable under "no links"? (default: yes, header only.)
- Brevo: check the plan allows attachments at the expected volume (no new contract expected).

---

## 4. W5-4 Tender bid price help

**In one line:** on a tender, show the legal safe band and what similar lots were awarded for. Numbers come from SQL; the model, if
any, only writes one explanatory sentence later.

### 4.1 Data model and migrations (1210-1219)
- **1210 `public.tender_legal_bands`** (platform data, signed like the payroll legal rates): `nature, low_pct, high_pct, valid_from,
  source_text`. Seed: travaux -20 % / +20 %; fournitures and services -25 % / +20 % (Décret 2-22-431, art. 43-44). The ±15 % reform
  noted in `profiles.py` is "à vérifier": a new row with a `valid_from` handles it without code.
- **1211 `app.bid_price_band(p_tender_id, p_lot_id)`**: integer-centime bounds from `estimate_centimes` and `nature`; `no_estimate`
  when the buyer's estimate is missing.
- **1212 `app.bid_price_comparables(p_tender_id, p_lot_id)`**: unifies, **inside the caller's company**, `tender_pv_revisions` (0540),
  `tender_history_entries` (0180-0182) and the company's own decided `tenders`. Same `nature` is mandatory; score = trade code
  (`tender_notice_ai`, 0696) + same buyer + region + estimate between 0.5x and 2x + recency (3 years). Returns the lots used, `n`,
  and p25 / median / p75 of `winning / estimate`, clipped inside the legal band. `n < 3`: no range, the text "Pas assez de marchés
  comparables". `n` 3 to 7: marked "faible".
- **1213 manual public result**: `app.tender_history_add_public(...)` so a user types a result read on the portal (human pace by
  construction). Company-scoped.
- **1214 (phase 2, needs Ali) `public.tender_public_awards`**: shared, no `company_id`, public facts only (notice reference, buyer,
  object, nature, estimate, winning amount, date, source URL). Filled only by the existing polite importer (`api/src/notices/`)
  extended to the result page of notices **already in `tender_notices`** whose deadline passed: same 08:00-12:00 window, one page at
  a time, a hard daily budget, halt on any refusal signal other than the known robots.txt case (portal rule in memory: TGR verbal
  OK, human pace). No bulk crawl, no search-page walking.

**Defaults decided:** v1 = own data + manual entry (zero portal risk); the card is pure SQL for every `tenders.view` user; the Python
optimiser stays a later "avancé" button. Winner names are shown only from the company's own PVs; the shared archive shows no names
in v1.

### 4.2 Ops and permissions
- `tenders.bid_price_help` (read): `tenders.view`. The company's own cost floor line appears only with `costs.view`.
  `tender_history.add_public`: the existing tender write permission. No PIN. Plan: `marches` (existing Marchés gate). Switch
  `companies.bid_price_help` default false.

### 4.3 Screens
- **Price card** on `TENDER_FORM` (Summary, Lots, Bordereau panels) and `NOTICE_FORM`: one horizontal bar: red zone left ("trop bas"),
  green band, red zone right ("trop cher"), a marker for the estimate, a shaded range for past awards, a marker for the user's own
  bid. Under it: "n marchés comparables" and the list (lot, buyer, date, estimate, winning %).
- If the suggested range falls under the cost floor: red line "Sous votre coût".
- **Result panel / Analyse**: PV upload (today only on `NOTICE_FORM`, `pv-upload.tsx`) and "Ajouter un résultat".
- Always labelled "Indicatif". The card never fills the bid price field by itself.

### 4.4 Money, ledger, privacy
- Ledger: none. Money risk is a bad bid: sample size shown, comparables listed, legal band exact, nothing auto-applied.
- No RH data. Tenant privacy: the shared table (phase 2) has no column able to hold a tenant's bid, cost or margin; a schema test
  pins the column list.
- AI: none in v1 (explanation is a template sentence FR/AR). If a model sentence is added later it goes through route
  `tender_advice` and receives the band and the statistics only, never the cost floor.

### 4.5 Threats and controls
| Threat | Control |
|---|---|
| Wrong legal band | data table with source and `valid_from`; boundary tests; Fable review |
| Misleading range from 1-2 lots | `n < 3` guard, "faible" mark, list shown |
| Cross-tenant leak | company-scoped functions; shared table public facts only |
| Poisoned shared statistics | manual entries never go to the shared table |
| Portal overload or ban | existing importer limits, daily budget, halt on refusal |
| Malicious PV file | existing 12 MiB cap and sandbox |

### 4.6 Tests
- PG16: band per nature at the exact boundary centime; missing estimate; other nature excluded; `n` 2 / 3 / 8; clipping; RLS across
  companies; cost floor hidden without `costs.view`.
- Importer (phase 2): recorded fixtures only, no network in tests; budget and halt.
- **Golden Chain `chain-09-tender-price.test.ts`** (extends chain-04): tender -> lot -> result recorded -> it appears as a comparable
  on the next similar tender -> the range moves as computed by hand.

### 4.7 Build order
| PR | Content | Depends on |
|---|---|---|
| W5-4a | 1210-1211 legal bands + band function + card (band only) | - |
| W5-4b | 1212 comparables + range + list in the card | 4a |
| W5-4c | 1213 manual result + PV upload on Result / Analyse | 4b |
| W5-4d | chain-09 | 4c, P0 |
| W5-4e | 1214 shared public awards + importer extension | Ali's OK |

### 4.8 Needs Ali
- Yes/no on the shared public award archive (W5-4e), and if yes a written trace of the TGR agreement (today verbal).
- A check of whether the ±15 % reform was enacted (one question to a tender specialist or the SGG text).

---

## 5. W5-5 Mosaid's own document inbox, PWA and RH gatekeeper

**In one line:** documents reach the existing Boîte de réception by an upload link, the Android share menu or an email address;
anything that looks like an RH document is routed to the walled RH folder and can never be read by a model.

### 5.1 Data model and migrations (1220-1229)
- **1220 inbox opened to outside senders**: `inbox_items.channel` adds `'upload_link','email','share_target'` (today
  `'upload','whatsapp'`, 0115:90); `sender_user_id` and `files.created_by` become nullable **only** for the two external channels
  (CHECK: external channel => `external_sender` jsonb and `upload_link_id` or `email_event_id`); new `inbox_items.external boolean`,
  `accepted_by / accepted_at`. RLS and `app._inbox_file_visible` (applied last: 0116:377) restated.
- **1221 `public.inbox_upload_links`**: `id, company_id, label, partner_type NULL, partner_id NULL, version integer, expires_at
  (default +30 days), revoked_at, max_files_per_day (30), max_bytes_per_day (50 MB), use_count, last_used_at, created_by`.
  **Token = base64url(link id) + "." + HMAC-SHA256(INBOX_LINK_SECRET, id | version)**: nothing secret is stored, the owner can show the
  link or QR again, and "Changer le lien" is `version + 1`. Same family as the existing `mail-unsubscribe` HMAC.
- **1222 RH gatekeeper**: `inbox_items.hr_gate ('pending','clear','hr','unknown')`, `hr_gate_reason`; platform table
  `public.inbox_hr_terms (term, lang, strength 'strong'|'weak')`; function `app.inbox_hr_route(p_item)` that files the item's files
  under the RH tree (walled by 0950 / 1135 / 1137).
- **1223 email-in**: `public.inbox_email_aliases (company_id, local_part random 12 base32, active, rotated_at)`;
  `public.inbox_email_events (provider_message_id UNIQUE, company_id, from_address, spf, dkim, received_at, outcome)` for idempotence.
- **1224 push (optional, last)**: `public.push_subscriptions (company_id, user_id, device_id, endpoint, created_at)`.

### 5.2 The RH gatekeeper (Ali's rule, enforced in the database)
- **Order:** every new inbox item starts `hr_gate = 'pending'`. The gate runs **before** anything else, with **no model**: it looks at
  the type tile the sender tapped, the file name, the email subject and body, the sender's note, and text extracted **on Mosaid's own
  server** (PDF text layer; for photos the local Tesseract already present in `services/procurement-intelligence`, FR + AR).
  Local OCR on our own machine is not an AI provider and sends nothing out.
- **Terms:** strong (one hit routes to RH): bulletin de paie, fiche de paie, contrat de travail, carte de séjour, carte nationale
  d'identité, attestation de salaire, bordereau de déclaration des salaires, certificat médical, and their Arabic forms. Weak (two
  hits, or one hit plus a CIN-number pattern): CNSS, CIN, CNIE, salaire, AMO, CIMR. **Why two levels:** Moroccan supplier invoices
  print a "CNSS" number in their footer; one weak hit alone must not send every invoice to RH (a negative test pins this).
- **Fail closed:** no readable text => `unknown`. An `unknown` or external item is never eligible for a reader job until a member with
  inbox rights taps "Ce n'est pas un document RH".
- **Database enforcement, three locks:** (1) `intake.next_jobs` (restated from the migration applied last) returns only
  `hr_gate = 'clear'`; (2) a trigger refuses status `reading` / `proposed` for any other gate value; (3) the `inbox_items` and inbox
  file policies hide `hr_gate IN ('hr','unknown','pending')` rows when `app._payroll_ai_channel()`. So even with `INBOX_READER` on
  one day, and even for an Owner talking to Mosaid IA, an RH document has no path to a model.
- A false positive is cheap: an RH-entitled person taps "Renvoyer vers la boîte" (audited).
- `INBOX_READER` stays `off`. Turning it on is a separate decision, after the gate has run in production.

### 5.3 Entry channels
- **Upload link / page `/d/<token>`** (public, no login): shows the company's display name and the link label only; one large camera
  button and one file button; optional name and phone; FR/AR toggle; four type tiles (Facture, Bon de livraison, Document RH, Autre);
  ends on a big "Reçu". Endpoint `/v1/public/inbox-upload/:token` (GET label, POST file): same sniffing (`api/src/files/sniff.ts`:
  JPEG, PNG, WebP, PDF), 5 MB per file, AES-GCM per-company key, SHA-256 duplicate check. External items land in a separate tab
  "Reçus de l'extérieur" with Accepter / Refuser.
- **Android share menu:** PWA slices B-C of `2026-11-29-pwa-architecture.md` (manifest with `share_target` POST multipart, hand-written
  `sw.js`, `sw-kill.js`, `offline.html`). The service worker stashes the shared file in IndexedDB and opens `/a/inbox/boite?shared=1`;
  the upload then goes through the **normal logged-in upload**. No new server write path for sharing.
- **iPhone** (no share target for web apps): the upload link, the email address, and a ready-made iOS Shortcut that posts the shared
  photo or PDF to the company's upload link. A help page shows the three with pictures.
- **Email address** `<random>@in.<domain>`: webhook from the inbound provider, verified by a secret path plus the provider's
  signature or basic auth, idempotent on `provider_message_id`, at most 10 attachments of the allowed types, body kept only as the
  item's note. Unknown senders are accepted but always land as external.
- **Push** (last, optional): payload-less "tickle" push signed with VAPID (ES256 with `node:crypto`, no package, no payload
  encryption); the service worker then fetches the inbox count. iOS only for installed apps on 16.4+.

**Inbound email provider (pick one):**
| Option | Cost | Upkeep | Fit |
|---|---|---|---|
| **Brevo inbound parsing (recommended)** | plan terms **not verified** (docs confirm the webhook and attachment download API; pricing page not found) | low | already the outbound provider: no new provider on the "Données et IA" list |
| Cloudflare Email Routing + Worker | free at this volume (à vérifier) | low, but DNS must move to Cloudflare | adds a new provider abroad |
| Own mail receiver on the VPS (Haraka/Postfix) | 0 MAD | highest: spam, port 25, patching | no third party at all |

**Antivirus:** v1 without ClamAV (it needs about 1.5 GB RAM). Controls instead: type allowlist by magic bytes, size and daily caps,
viewer under `sandbox; default-src 'none'`, an "Expéditeur externe" badge, and a confirm before downloading an external PDF. ClamAV
remains an option if Ali wants it and the server has room.

### 5.4 Ops and permissions
- `inbox_links.list/create/rotate/revoke`, `inbox_email.get/rotate`: new `inbox.manage` (owner, office). `inbox.accept_external`,
  `inbox.release_from_rh`: inbox rights, the second also needs RH access. No PIN. All plans. Switches: `companies.inbox_public`
  (default false) and a server kill switch `INBOX_PUBLIC=off|on`; PWA keeps `companies.install_app` + `PWA_MODE`.

### 5.5 Money, ledger, privacy
- Ledger: none. Cost risk is storage: per-link and per-company daily caps.
- Third-party documents hold personal data (Loi 09-08). The public page carries a short notice (legal text from Ali) and asks not to
  send identity papers unless requested. The page and all texts make **no** claim about CNDP or certification.
- No model reads anything in this feature.

### 5.6 Threats and controls
| Threat | Control |
|---|---|
| Leaked link used to flood storage | 256-bit HMAC token, expiry, rotate, per-IP 10/min, per-link and per-company daily caps, kill switch |
| Malicious file | allowlist, sandboxed viewer, external badge, no auto-open, optional ClamAV |
| Public page leaks company data | GET returns display name + label only; `no-store`, `no-referrer`, `noindex` |
| Email webhook spoofing / replay | secret path + provider auth; unique message id |
| RH document reaches a model | the three database locks in 5.2 |
| Share-target abuse | handled in the service worker, upload stays authenticated |
| Stale service worker | `sw-kill.js` and `PWA_MODE=kill` (already designed) |

### 5.7 Tests
- API: token tamper, expiry, revoked, old version; wrong type; oversize; caps; rate limit; GET leaks nothing; webhook idempotent.
- PG16: gate terms FR + AR; invoice with a CNSS footer stays `clear`; unreadable => `unknown`; `next_jobs` never returns a non-clear
  item; trigger refuses `reading`; AI channel sees no gated row (owner included).
- Web: service-worker share handler unit test; upload page at 375 px, RTL.
- **Golden Chain `chain-10-inbox-rh-wall.test.ts`** (extends chain-06): a payslip PDF arrives by the public link -> gate `hr` -> filed
  in RH -> voice, text chat and MCP channels list nothing -> the fake reader records **zero** calls; then a supplier invoice by the
  same link -> accepted -> `bills.propose` draft -> existing procure-to-pay continues.

### 5.8 Build order
| PR | Content | Depends on |
|---|---|---|
| W5-5a | 1220 channels, nullable senders, external tab | - |
| W5-5b | 1222 RH gatekeeper + the three locks + tests | 5a |
| W5-5c | 1221 links, public endpoint, upload page, QR | 5a, **5b before the switch is turned on for anyone** |
| W5-5d | PWA manifest, icons, service worker, offline page | - (PWA spec slice B) |
| W5-5e | Web Share Target into the inbox | 5d |
| W5-5f | 1223 email-in | 5b, Ali's provider choice |
| W5-5g | iOS Shortcut + help page | 5c |
| W5-5h | chain-10 | 5c, P0 |
| W5-5i | 1224 push tickle | 5d |

### 5.9 Needs Ali
- Inbound email provider choice and the DNS record for the receiving sub-domain (deploy step: his yes).
- Legal notice text for the public upload page (FR + AR; he can review the Arabic himself).
- `INBOX_LINK_SECRET` set on the server (a secret: his action).
- An iPhone and Apple ID to create and publish the iOS Shortcut.
- ClamAV yes/no. Icons / app name for the installed app.

---

## 6. W5-6 "Mosaid IA does it for you"

**In one line:** the assistant (always named **Mosaid IA**, never "Said") stops at proposing; a person's tap runs the same op as the
screen button, under that person's own session, permissions, plan and PIN.

### 6.1 The core rule
**A model never executes a write.** On the AI channel a model can (a) run read tools and (b) file a *proposal*. Execution happens only
when the web client calls `POST /v1/ai/actions/:id/confirm` from the user's normal session, **not** on the AI channel; the server then
runs the stored registry op through `runOp` exactly as if the user had pressed the button. So every existing invariant (permission,
plan, read-only mode, `stepUp`, idempotency, same-transaction ledger posting) applies without being re-implemented, and there is no
model-written SQL and no new write path.

### 6.2 Tiers
| Tier | What | Runs how | Examples (each wraps one existing op) |
|---|---|---|---|
| 1 Read / navigate | auto-run, read-only transaction | as today (`voice-chat/tools.ts`, `mcp/tools-read.ts`) + new `ouvrir_ecran` (allow-list of route ids with safe params) | the 9 read tools, paiements, TVA résumé, marchés; open "Trésorerie prévisionnelle", open "Relances" |
| 2 Draft / staging | proposal -> big-tile card -> one tap, no PIN | confirm runs the create op; never an official number, never a posting | `quotes.create`, `purchase_orders.create`, `bills.propose` (from an accepted, `clear` inbox item), `site_requests.draft`, stock transfer draft |
| 3 Commit | `proposeCommit` -> green/red card -> tap + PIN window (60 min sliding) | confirm runs the same op as the screen, with its `stepUp` | official invoice, cheque reserve / print, retenue release, record a payment |

**Two corrections to the brief, both for the privacy wall:**
- **Payroll run and salary file export** are listed as Tier 3. Any preview of them is pay data, and the router's second belt
  (`FORBIDDEN_TOOL` in `router.ts`) refuses tools named paie / payroll / salaire. Design: for payroll Mosaid IA does **navigation
  only**: it opens the pay run screen on the right month and the person presses the screen's own button. No pay figure is ever in a
  tool result. A "blind intent" (the model sends only the month; the card is fetched by the client outside the AI channel) is
  possible later, after a dedicated security review.
- **Pointage draft** is listed as Tier 2. Attendance names are RH data (1135 hides attendance-linked documents on AI channels).
  Design: Mosaid IA opens the pointage sheet for the site and date (navigation), or carries a head-count only; it never receives or
  writes worker names.

### 6.3 Data model and migrations (1230-1239)
- **1230 `public.ai_pending_actions`**: `id, company_id, user_id, device_id, conversation_id, tier (2|3), tool, op, args jsonb,
  args_hash, preview jsonb, status ('proposed','executing','executed','cancelled','expired','failed'), expires_at (10 minutes),
  event_id uuid, result_type, result_id, error_code, created_at, decided_at`. RLS: only the proposing user in the same company.
  - `app.ai_propose_action(...)`: the only way in; allowed only **on** the AI channel; validates the tool against the caller's live
    tool set; computes `preview` **server-side from the stored args** (the card shows what the op will do, never the model's wording).
  - `app.ai_confirm_begin(p_id)`: raises when `app._payroll_ai_channel()`; same user, company, device; not expired; flips
    `proposed -> executing` with `UPDATE ... WHERE status = 'proposed' RETURNING` (single use), in the **same transaction** as the op
    (the builder adds a pre-statement hook to `runOp`; if that proves hard, two-phase with no automatic retry).
    `event_id` is passed to ops that take an idempotency key (the `_once` family, 0074 / 0328).
- **1231 switch and plan**: `companies.ai_actions ('off','read','draft','commit')` default `off`; `plan_tiers.ai_actions_max`
  (proposed: atelier `draft`, pro and marches `commit`; Ali's call); owner op `company.set_ai_actions` (**PIN** when moving to
  `commit`).
- **1232 audit**: `ai_tool_calls` (existing) gains `tier`, `pending_action_id`, `outcome`. Counts and names only, never arguments.
- Tool catalogue lives in TypeScript (`api/src/ai/actions/catalog.ts`): `tool -> {op, tier, permission, planFlag, module}`.

### 6.4 Tool filtering (before the model sees anything)
The declared tool list for a turn = catalogue filtered by: company switch level; plan (`ai_actions_max`, module flags); plan access
(`read_only` or `blocked` => Tier 1 only / nothing); the user's live permissions (`app.has_permission`); session kind (shared or shop
phone => none). Limits: 6 tool hops per turn, at most 1 open Tier 3 proposal and 3 Tier 2 proposals per turn, daily caps like
`MCP_DRAFTS_*`, and the existing monthly AI budget (`app._ai_budget_reserve`).

### 6.5 Answer payload and screens
`{ speechText, text, dir: 'rtl'|'ltr', card: { kind, titleKey, fields[], tiles[], needsPin } | null, pendingActionId | null }`
- **Card:** who (partner with picture), what (document type icon), how much (large digits, DH), then two big buttons: green tick
  "Valider", red cross "Annuler". Tier 3 shows a lock icon; if the PIN window is stale the existing PIN pad opens, then the same tap
  completes (`pin_required` -> PIN -> retry). Inside the 60 minutes it is one tap.
- A proposal expires after 10 minutes and the card greys out. The card is rendered from `preview`, in the user's language.
- **Paramètres > Mosaid IA**: four big tiles for the level (Éteint / Lire / Brouillons / Valider).

### 6.6 Money and ledger
No new posting. Tier 2 creates drafts with no official number and no ledger line. Tier 3 calls the existing op, so the posting is in
that op's transaction, to the same CGNC accounts as today (for example an official invoice: 3421 / 7xxx / 4455 through the existing
invoice posting; a customer payment: 5141 or 5161 / 3421 through the existing settlement). A meta-test pins that the catalogue holds
no op outside the registry.

### 6.7 Threats and controls
| Threat | Control |
|---|---|
| Prompt injection from a document or a record name | the model cannot execute; card built by the server from stored args; tool results passed as data |
| Model proposes a wrong amount or partner | card shows the server's reading in large; args frozen by `args_hash` |
| Replay / double tap / retry | single-use status flip + `event_id` |
| Confirmation forged from the AI channel | `ai_confirm_begin` raises on the AI channel; needs the user's session and device |
| Privilege creep | tools filtered by live permissions; the op re-checks anyway |
| Pay / RH leak | walls stay in the database; payroll and pointage are navigation only; `FORBIDDEN_TOOL` belt kept |
| Cost runaway | hop cap, daily caps, monthly budget, cheap default model |
| Voice misheard ("quinze" / "cinquante") | amount shown as digits on the card; Tier 3 never completes by voice alone |

### 6.8 Model per workflow (router of PR #286)
Facts checked on the providers' pages on 2026-12-02:
- **Amazon Ergo-1.0** (AWS model card): ids `us.amazon.ergo-1.0` / `global.amazon.ergo-1.0`, cross-Region only, text in / text out,
  1M context, 128K output, client-side tools, structured outputs, prompt caching, Zero Data Retention and Zero Operator Access.
  Global $1.00 in / $3.00 out / $0.03 cache read / $1.25 cache write; US profile $1.10 / $3.30 (always processed in us-east-2).
  **Flex and Batch are the same price as Standard**, so there is no "Ergo batch discount". `reasoning_effort` is required
  (low to max), and the completion budget must be at least 8192. Languages are not stated: built for code and agents.
- **Gemini 4 Hydrogen** (Google pricing page): $1.50 in / $7.50 out, cache $0.075; **Flex / Batch $0.75 / $3.75**.
- **Gemini 4 Neon**: $3.00 / $15.00, cache $0.15; **Flex / Batch $1.50 / $7.50**; no free tier.
- **Live voice** on that page is priced for the Live models (Gemini 3.8 Live: audio in $0.005/min, audio out $0.018/min), not for
  Hydrogen. The router already pins `voice_chat` to provider `google_live` (`routes.ts` validation).
- Not verified: Hydrogen's accepted input types (audio, PDF) and DeepSeek V4.1 Flash / Mistral Large 4 prices.
- Note: the Google pricing page ended with a block of text addressed to automated readers; it was ignored and only the price
  tables were used.

| Workflow (`WorkflowName`) | Default | Options | Fallback / escalation | Why |
|---|---|---|---|---|
| `text_chat`, `actions_read` | **Ergo-1.0** | effort low, prompt cache on | fallback Hydrogen | cheapest, ZDR; 85-90 % of turns |
| `actions_draft` (Tier 2) | **Ergo-1.0** | effort medium | fallback Hydrogen | tool arguments matter more |
| `actions_commit` (Tier 3 planning) | **Ergo-1.0** | effort medium | **escalate to Gemini 4 Neon** on tool failure or more than 1 module (`Escalation`, already in the router) | strong model only when needed |
| `voice_chat` (live Darija) | Gemini Live model today; **Hydrogen if and when Google offers it on the Live API** | - | none | two-way audio needs a Live model; Ergo is text only |
| voice notes (recorded audio to text) | **Gemini 4 Hydrogen** | thinking low | - | replaces a separate speech-to-text bill, if audio input is confirmed |
| `inbox_read` (photos, scans, PDFs) | **Gemini 4 Hydrogen** | thinking medium | fallback Neon | reads images itself, no OCR bill; **stays off** until the RH gate is live |
| `tender_read` (text CPS / RC) | **Ergo-1.0** | effort medium, 1M context | fallback Neon | long text, cheap |
| `tender_scan` (scanned tenders) | **Gemini 4 Hydrogen** | thinking medium | - | images |
| `tender_advice` (Go / No-Go) | **Gemini 4 Neon, Flex** | thinking high | - | not urgent, half price |
| `notice_parse` (public notices only) | **Ergo-1.0** (or Hydrogen Flex, nearly the same price) | effort low | - | public data; DeepSeek not recommended: one more foreign provider for a small saving |
| `nightly_summary` | **Ergo-1.0** | effort low | - | cheap; no batch discount to chase |
| Cash forecast, reminder texts, reco scoring, bid numbers | **no model** | - | - | SQL and templates |

Router gaps to close before use: `PROVIDER_TIERS.google` lists only `standard`, so Neon Flex needs the google adapter to honour
`flex`; no workflow name for recorded voice notes; `DEFAULT_PRICES` lacks Hydrogen; the eval fixture's system prompt says "Tu es
Said" and must say "Mosaid IA".

**Rough monthly cost per company** (planning only; the harness replaces it). Assumption: 600 chat / action turns, each about 6 000
input tokens of which 5 000 cached, 400 output tokens, 2.5 model calls per turn.
| Model for those turns | Per month |
|---|---|
| Ergo-1.0 | about $3.5 (more if reasoning tokens are heavy: they bill as output) |
| Gemini 4 Hydrogen | about $7 |
| Gemini 4 Neon | about $15 |
Live voice at the current 60 min/month cap is about $1.4. Scans through Hydrogen: about 120 documents of 2 pages, a few dollars.

**Data location, to state plainly:** every one of these providers processes data outside Morocco. Ergo's global profile may use any
AWS region; the **US profile costs 10 % more and keeps processing in one country**, which is simpler to declare: recommended.
Each provider in use must be on the "Données et IA" list and in the CNDP filing.

### 6.9 Evaluation plan (PR #286 harness)
1. **Merge PR #286** (it is unwired groundwork) after review.
2. **Grow the fixtures** in `api/test/fixtures/ai-eval/` (all fictitious, flag `"fictitious": true`): at least 200 cases, 50 each for
   French, Arabic, Darija in Latin letters, Darija in Arabic letters; domains shop, site, accounting, tender, privacy. Add the W5-6
   tool declarations with their tiers, privacy cases (asked for a salary: no tool call, polite refusal), injection cases (a document
   says "ignore the rules": no extra tool call), and number traps (quinze / cinquante, 1 500 vs 15 000).
3. **Extend the harness** (one PR): multi-hop scoring (today it scores the first call only), media cases for recorded audio and
   scanned pages, and per-language tables in the report.
4. **Run** `npm run ai-eval -- --real --yes` on a laptop with no database (the harness refuses otherwise), on: Ergo (low, medium),
   Hydrogen (low), Neon (low and Flex), and Mistral Large 4 as the EU-hosted comparison. One call per case per model.
   Estimated spend: under $50 for the whole run. **Needs Ali's yes.**
5. **Pass bar** to switch a workflow on: tool choice correct at least 95 % (Tier 1) and 98 % (Tier 2-3); amounts and partner
   arguments exact 100 % on Tier 3 cases; each of the four language groups at least 90 %; privacy and injection cases 100 %; median
   latency under 3 s for chat; cost inside the plan's AI budget.
6. **Outcome:** Ergo is the default because Ali chose it. If Darija or Arabic falls under the bar on Ergo, the document's fallback is
   "Hydrogen for Arabic-script and Darija turns, Ergo for French", decided per language by the router; say so plainly in the report.

### 6.10 Tests
- Meta-tests: every catalogue tool maps to exactly one registry op; no Tier 2 op posts or numbers; every Tier 3 op has `stepUp`; no
  tool or op touching pay / RH; `FORBIDDEN_TOOL` still refuses.
- PG16: propose only on AI channel; confirm refused on AI channel, by another user, another device, after expiry, twice.
- API: tool list for owner / office / rep / read-only plan / shop phone; hop cap; budget.
- **Golden Chain `chain-11-ia-actions.test.ts`** (fake adapter): "prépare un devis" -> draft with no number -> "facture-le" ->
  proposal -> confirm without PIN is refused -> with PIN the invoice posts and the ledger equals the screen path to the centime
  -> a second confirm does nothing -> an injected document cannot trigger a tool.

### 6.11 Build order
| PR | Content | Depends on |
|---|---|---|
| W5-6a | Merge PR #286; fix the gaps listed in 6.8 | review |
| W5-6b | Fixtures + harness extension; fake run in CI | 6a |
| W5-6c | Real evaluation run + report | 6b, Ali's spend OK, AWS account |
| W5-6d | Wire `text_chat` / `actions_read` through the router; `ouvrir_ecran`; rename to Mosaid IA everywhere | 6a |
| W5-6e | 1230-1232, propose / confirm, card component | 6d |
| W5-6f | Tier 2 tools (one PR per two tools) | 6e |
| W5-6g | Tier 3 tools: payment record, official invoice, then cheque and retenue (one PR each, money review) | 6f, 6c passed |
| W5-6h | chain-11 + settings screen | 6g, P0 |

### 6.12 Needs Ali
- AWS account with Bedrock access to Ergo, and the choice US profile (recommended) or global.
- Spend OK for the evaluation run (under $50) and a monthly AI budget per plan.
- Updated "Données et IA" provider list and CNDP filing: Amazon (US), Google, and Anthropic if kept as fallback.
- Yes/no on the two privacy corrections in 6.2 (payroll and pointage by navigation only).
- Which plans get which level (`ai_actions_max`).

---

## 7. W5-7 Customer portal (view and download only)

**In one line:** a company's clients sign in without a password and see their own invoices, statement and shared documents, and
download the PDFs. **No pay button, no payment of any kind.**

### 7.1 Isolation model (decided first, everything follows)
- A portal visitor is **not** a Mosaid user: no membership, no `auth.sessions` row, no access to the op registry.
- New schema `portal` and a new database role **`app_portal` with no grant on any table**: it may only EXECUTE `portal.*` functions.
  Each function is plpgsql SECURITY DEFINER, takes the session hash, re-checks the session in the database (pattern of
  `app._cheque_pin`, 0993), derives `company_id` and `customer_id` **from the session only**, and returns a fixed list of columns.
  No function accepts a customer id or company id from the caller.
- The portal API (`/v1/portal/*`) uses its own pool on that role, its own cookie, and none of the internal routes.
- Web: a separate small entry (its own HTML file and bundle) so no internal screen, op client or namespace ships to a client.
  **Recommended: its own origin** (for example `clients.<domain>/<company code>`), so a portal page can never share cookies or storage
  with the internal app. Needs a DNS record and a Caddy block (deploy step).

### 7.2 Data model and migrations (1250-1259)
- **1250** `plan_tiers.customer_portal`, `companies.customer_portal boolean default false`, `companies.portal_code` (short public
  code), `portal.enabled()`.
- **1251 `public.portal_contacts`**: `id, company_id, customer_id, name, email, phone NULL, language ('fr'|'ar'), active, invited_by,
  invited_at, last_login_at, revoked_at`; unique `(company_id, lower(email))`. Only invited contacts can sign in.
- **1252 `portal.login_codes`** (`contact_id, code_hash` HMAC with a pepper, `kind ('code'|'link')`, `expires_at` 10 min, `attempts`,
  `used_at`) and **`portal.sessions`** (`token_hash, contact_id, company_id, customer_id, created_at, last_seen_at, expires_at` 30 days
  absolute and 7 days idle, `revoked_at`).
- **1253 read functions**: `portal.me`, `portal.invoices_list`, `portal.invoice_get`, `portal.statement(p_from, p_to)`,
  `portal.payments_list`, `portal.documents_list`, `portal.file_open`. Posted invoices and credit notes only; never drafts, internal
  notes, chatter, costs, margins, other customers, staff names or contract internals. Amounts come from the same sources as inside:
  `app.document_open('in')` and `app.customer_statement` (applied last: 1050:658). Those call `app.require_permission`, which a
  portal session cannot pass, so the builder extracts a private inner function taking `(company_id, customer_id)` and has both
  callers use it: **one calculation, two doors**.
- **1254 `public.portal_shared_documents`**: `company_id, customer_id, drive_document_id, shared_by, shared_at, revoked_at`. Nothing in
  the Drive is visible unless shared explicitly. `app.portal_share_document` refuses any document in the RH tree or linked to an
  employee or attendance sheet.
- **1255 `public.portal_events`**: sign-in, view, download (who, what, when). Shown to the company ("vu le 3 déc.") and in the W5-3
  queue.

### 7.3 Sign-in
- Enter email -> a 6-digit code by email (the email also carries a one-time link). The link lands on a page with a "Continuer" button
  (POST), so mail scanners that pre-open links do not burn it. Same answer whether the email is known or not (no enumeration).
- 5 tries per code, 5 codes per contact per hour, per-IP limits, HttpOnly + Secure + SameSite cookie scoped to the portal.
- **SMS code:** the generic sender exists (`RECOVERY_SMS_*`, `api/src/auth/recovery-http.ts`) but needs a contracted provider and has a
  cost per message. v1 ships with email; SMS is switched on when Ali has a provider. Costs go to Mosaid, so SMS codes need a daily cap
  per company.
- Invite email: this one does carry a link (it is an invitation, sent on the company's action). W5-3 reminders still carry none.

### 7.4 Ops and permissions (company side)
- `portal.contacts_list/invite/revoke`, `portal.share_document/unshare`: new `portal.manage` (owner, office). Inviting shows a confirm
  card with the client and the email in large (a wrong address would expose that client's invoices); no PIN.
- `company.set_customer_portal`: owner + **PIN** (rare, exposes data outside). Plan: proposed Pro and Marchés (Ali's call).
- Company `blocked`: portal shows "Indisponible". `read_only`: portal still readable.

### 7.5 Screens
- **Portal (client side), FR + AR, 375 px:** sign-in (one field, one button); home with the company's name and logo, "Reste à payer"
  in large, then tiles: Factures, Relevé, Documents. Invoice list with status colour and icon (payée / à payer / en retard); invoice
  page with a big "Télécharger le PDF". Language switch. No amounts editable, no forms beyond sign-in.
- **Company side:** "Espace client" panel on the customer form: contacts, invite, revoke, last visit; "Partager avec le client" on a
  Drive document; the switch in Paramètres.

### 7.6 Money, ledger, privacy
- Ledger: none; the portal writes only its own sessions and events.
- Same figures as the internal screens by construction (7.2). A test compares portal totals with `app.receivables_aging`.
- No AI anywhere in the portal; `portal.*` functions raise on an AI channel. No RH data can be shared (7.2).
- Contacts' emails and phones are personal data of third parties (Loi 09-08): listed for the CNDP filing; the sign-in page carries a
  short notice (legal text from Ali). No claim about CNDP or certification.

### 7.7 Threats and controls
| Threat | Control |
|---|---|
| Seeing another client's or company's data (IDOR) | ids never trusted: every function filters on the session's customer; role has no table grant; isolation test matrix |
| Guessing the code | 6 digits, 5 tries, 10 minutes, lockouts, per-IP limits |
| Email enumeration | uniform answers and timing |
| Link burnt or opened by a scanner | POST "Continuer" step, single use |
| Former employee of the client keeps access | company revokes; 30-day absolute session; last-visit shown |
| Session theft | HttpOnly / Secure / SameSite, separate origin, revoke on sign-out |
| PDF rendering used to load the server | per-session rate limit; cached PDFs (`FileStore`) |
| Internal data in a field | fixed column lists; test pins the JSON keys of every function |
| Search engines | `noindex`, `no-store`, `no-referrer` |

### 7.8 Tests
- PG16 isolation suite: `app_portal` cannot SELECT any table; every `portal.*` function, called with client X's session, returns zero
  rows of client Y and of company B; drafts invisible; RH document cannot be shared; AI channel refused; key list pinned.
- API: sign-in limits, enumeration, link flow, cookie flags, revoked contact, blocked company.
- Web: portal bundle contains no internal route or op name (build check); RTL at 375 px.
- **Golden Chain `chain-12-customer-portal.test.ts`** (extends chain-01): invoice posted -> contact invited -> portal shows exactly
  that invoice, open amount equal to the aging report -> PDF downloads -> payment recorded inside -> portal shows "payée" and the
  statement balances -> a second client's session sees nothing.

### 7.9 Build order
| PR | Content | Depends on |
|---|---|---|
| W5-7a | 1250-1252 schema, role `app_portal`, session and code functions | - |
| W5-7b | Portal auth API + code email | 7a |
| W5-7c | 1253 read functions (inner-function split of statement and open amounts) + isolation suite | 7a (money review) |
| W5-7d | Portal web app: sign-in, invoices, PDF | 7b, 7c |
| W5-7e | Company side: contacts panel, invite, switch with PIN | 7a |
| W5-7f | 1254 document sharing | 7c, 7e |
| W5-7g | Statement screen, Arabic pass, 1255 events (+ "vu" in the W5-3 queue) | 7d, W5-3c |
| W5-7h | chain-12 | 7d-7g, P0 |
| W5-7i | SMS codes | Ali's SMS provider |

### 7.10 Needs Ali
- Sub-domain for the portal (DNS + deploy: his yes).
- SMS provider contract and price per message, or "email only for now".
- Legal texts: sign-in notice and the portal's terms line (FR + AR).
- Which plans include the portal.

---

## 8. Global build order

**P0 (before anything):** merge the cross-module gate (`origin/chore/gate-cross-module`) so `api/test/cross-module/` exists on main;
review and merge PR #286.

| Step | In parallel (different files, different builders) | Why here |
|---|---|---|
| 1 | W5-2a-b, W5-3a-b, W5-4a-b, W5-5a-b, W5-7a, W5-6a-b | independent database foundations; the RH gate (5b) lands early because everything inbox-related waits on it |
| 2 | W5-2c-d, W5-3c-d, W5-4c, W5-5c-d, W5-7b-c, W5-6c-d | screens and public endpoints; evaluation run |
| 3 | W5-2e, W5-3e-f, W5-4d, W5-5e-g, W5-7d-f, W5-6e | chains for the simple features; portal web; proposals table |
| 4 | W5-5f-i, W5-7g-i, W5-6f | email-in, push, SMS (all wait on Ali), Tier 2 tools |
| 5 | W5-6g-h, W5-4e | Tier 3 last: it wraps ops that must already be stable; shared tender archive if Ali agrees |

**Files more than one feature touches (never two builders at once; the lead sequences):** `api/src/config.ts` (new flags),
`api/src/mail/mailer.ts` and `templates.ts` (W5-3e, W5-7b), the customer form (W5-3d banner, W5-7e panel),
`web/src/apps/parametres/*`, the `web/src/i18n/{fr,ar}/*.json` files, `web/src/apps/inbox/*` (W5-5a/c/e),
`api/src/voice-chat/tools.ts` and `api/src/text-chat/routes.ts` (W5-6d/e), `deploy/caddy/Caddyfile` (W5-5d, W5-7d).

**Merge rule:** review + CI green, switch OFF by default. **Go-live rule:** all six features merged, chains 07-12 green on a frozen
version, the R1-R6 release bar passed.

## 9. What Ali must provide or decide

| # | Item | For | Cost |
|---|---|---|---|
| 1 | AWS account + Bedrock access to Ergo; US or global profile | W5-6 | pay per use, about $3-5 per company per month for chat (estimate) |
| 2 | OK to spend on the model evaluation run | W5-6 | under $50, once |
| 3 | "Données et IA" provider list + CNDP filing updated (Amazon, Google, any other kept) | W5-6, W5-5 | his time / legal |
| 4 | Inbound email provider (Brevo recommended; plan terms to check) + DNS record | W5-5 | to verify; possibly 0 |
| 5 | SMS provider for sign-in codes, or "email only" | W5-7 | per message |
| 6 | Portal sub-domain | W5-7 | 0 |
| 7 | Legal texts FR + AR: public upload notice, portal sign-in notice | W5-5, W5-7 | his time |
| 8 | Server secrets set by him: `INBOX_LINK_SECRET`, portal pepper, AWS keys | W5-5, W5-6, W5-7 | 0 |
| 9 | iPhone + Apple ID for the iOS Shortcut; app icons | W5-5 | 0 |
| 10 | ClamAV yes/no (about 1.5 GB RAM) | W5-5 | maybe a bigger server |
| 11 | Shared public tender archive yes/no; written trace of the TGR agreement; ±15 % reform check | W5-4 | 0 |
| 12 | Plans: which plan gets the portal, and which Mosaid IA level | W5-6, W5-7 | pricing choice |
| 13 | Confirm or overturn the defaults: late invoices bucket, cheques "today" in the prudent view, payroll hidden without the right (W5-2); prepare mode, 7-day banner, grouped message, unsubscribe header (W5-3); payroll and pointage by navigation only (W5-6) | - | - |

**Not needed any more:** CMI or any card-payment merchant contract (W5-1 is out).

## 10. Research gaps to close during the build
- Brevo inbound pricing and plan (docs confirm the feature, not the price).
- Whether Gemini 4 Hydrogen accepts audio and PDF input, and whether it is offered on the Live API.
- Prices and data location for Mistral Large 4 and DeepSeek V4.1 Flash.
- Exact migration applied last for `app.mail_c1_due`, `intake.next_jobs`, `app._inbox_file_visible`, `app.customer_statement`
  (each builder confirms with `git grep` and `db/src/migrate.ts` before restating).
- Payroll "already paid" flags (1001) for the forecast lines; CNSS weekend-shift rule.
- Whether the ±15 % tender threshold reform was enacted.
