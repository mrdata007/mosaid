# Spec: financial analysis agent ("Said finance") — 2026-11-27, revised after Fable audit

Spec only, no code. Written by Opus, audited by Fable (`specs/agent-finance-2026-11-27-audit.md`, verdict "fix the spec first"); this
version closes B1-B4 and SHOULD 1-8. Code read on `origin/main` at `44a860ce` (last migration on main 0682; 0691-0695 = W3-A).
Money path: **REVIEW STOP** on every migration, builder and reviewer are different agents.

## 1. Goal and who it is for

Tell a small-company boss, every week, in plain French or Arabic, where his money is: what came in, what went out, who pays late,
the VAT of the period, and what looks wrong. Later (V2): when cash runs short, real margins, a month-end check, plain questions.

For: wholesalers and grocers (cash, stock, late customers), workshops and manufacturers (stock, margins), BTP / public-tender firms
(décomptes paid late, VAT on encaissement). Readers often read poorly: big figures, short fixed sentences, phone first.

## 2. Hard rules

1. **Proposes, never acts.** No write op of another module, ever (a test pins the agent's op list). A person acts from an alert
   through the existing screens with his own rights and the existing Vérification + PIN (PIN rare, one PIN lasts 60 min sliding).
2. **Own role ∩ the reader's rights, checked per row at read time** (§8). Figures need the permissions of `finance_rule_permissions`.
3. **Numbers come from SQL.** V1 makes **no model call**: every sentence is a fixed template (FR / AR) filled by the server. Every
   figure links to its source documents. Every run and alert decision is logged (ids and status only, §8).
4. **AI spend capped.** V1 spends 0 MAD. V2 model calls go through the company budget (`ai_usage`, reserve before the call, cost in the
   database) plus a finance sub-cap.
5. **Off by default.** Server flag `FINANCE_AGENT=off|test|on`; per-company switch (owner, PIN to turn ON, none to turn OFF). With
   `test`, only test companies on the staff rollout list. Real-model tests (V2) on **seeded** test companies only, never clones.
6. **Morocco facts.** VAT 2026 = 0 / 10 / 20 (7 % / 14 % retired, 0650-0653). Regime encaissement by default (CGI art. 95), débit
   optional. Dates from `app.today()` (Africa/Casablanca, UTC+0 since 2026-09-20). French and Arabic RTL, voice-friendly.
7. **WhatsApp = draft only.** No sending integration: the person copies or shares and sends himself.

## 3. Do not build on known-wrong numbers

| Known issue | Rule for the agent |
|---|---|
| GA-01 `cost_basis` default `ttc` (0016); many live test companies on `ttc` | Read `cost_basis` (+ `app.company_cost_basis_status()` once 0727 ships). `ttc` with VAT on sales → VAT line, stock value, margins = "Non calculé". A4 uses quantities only under `ttc`. Never compare HT revenue with TTC cost; V2 splits periods at a basis switch (0692) |
| GA-03 over-receipt silent (0053) | Use the clamped remainder once 0693 ships; A4 ignores stock entering by receipt |
| GA-09 discount rounding (0694) | Price rules read posted invoices / confirmed bills only, never orders; tolerance ≥ 1 DH per line |
| W2-D note: bill over-invoicing check compares gross received (0593:222) | A5 reads the aging functions' unallocated / credit, not the bill check |

W2-D (#63: opening bills, credit-note totals, Accueil sales net of credit notes) is merged and live. V1 shows no margin and no stock
value, so W3-A does not block V1; V2 margins wait for 0691 at least.

## 4. User stories (V1)

- Owner (épicerie), Monday: Accueil shows "Entrées 48 200 DH, sorties 51 900 DH, 3 clients en retard (12 400 DH)" and "TVA de la
  période (estimation)" with collected and deductible apart, in Arabic; each figure opens its list.
- Owner (BTP): taps "Partager" and sends the letter to his associate on WhatsApp himself.
- Owner: "Facture fournisseur peut-être en double : même fournisseur, mêmes lignes, 3 jours d'écart", both bills linked; he rejects one
  in Achats (existing op).
- Site chief: never sees an alert about a site store or project hidden from him.
- Cashier: cannot mark "C'est normal" on an alert about a cash entry he made. A one-person firm's owner can, with a note.

## 5. Scope

**V1 (~2 weeks): weekly letter + anomaly alerts, template-only.**

Letter: one per company per week, made Monday 07:00 for the week Monday-Sunday before, **"arrêtée au dimanche 23/11"** (documents
entered later are not in it). Week key computed in SQL from `app.today()`. Sections: cash in / out (customer payments, supplier
payments, expenses; cash / bank), position (`app.cash_position_detail`, bank balance date; older than 7 days → "mettez-le à jour"),
late customers (top 5, `app.document_open('in', …)`, "et N autres"), supplier bills due in 14 days, VAT line, open alerts count.
Plurals and Arabic dual / plural are chosen by the server from the count.

**VAT line "TVA de la période (estimation)"** (needs `vat.view`):
- Shows **collected** and **deductible** separately, and "hors crédit reporté". Never "à payer", never "déclaration".
- Period: the **last closed period** (month or quarter) until its filing deadline, then the running one. Deadline day = parameter,
  default the 20th of the next month, **to confirm by the accountant** (Q-A2).
- **Ledger live** and the reader holds `ledger.view` → the figure is `ledger.vat_return` for that period, never recomputed.
- Otherwise computed from `app.vat_settled_summary_range` (encaissement) or `app.vat_summary_range` (débit).
- **"Non calculé"**, with the reason and a link, when any of: regime / period not confirmed by the owner in the agent settings
  (`vat_confirmed_at` NULL: `ledger_settings` holds defaults nobody chose, 0300:389, and test companies can never go live, 0550);
  `cost_basis = 'ttc'` with VAT on sales; `vat_prorata_bp < 10000` without a live ledger; any line at 700 / 1400 bp dated 2026 in the
  period; any expense or bill of the period still `proposed` / `needs_check`; cheques / LCN pending in the period while the ledger is not
  live (`instrument_vat_date`); ledger not live and the period has cash payments over the cash limits (that limitation exists only in
  the ledger, 0311).

**Alerts** (SQL rules, nightly on the closed day D-1). Common rules:
- Only subjects **created after `enabled_at`**; history before is a baseline for medians, never an alert.
- Excluded: openings (`kind = 'opening'`), rows created by an import (builder confirms each importer's marker; where none exists, add
  `import_job_id` in the finance range), cancelled and rejected documents, credit notes (V2 may add an "unusual credit note" rule).
- Dedupe key per rule (below) + `facts_hash`: an alert re-opens only when its facts change. At most **10 new alerts per rule per
  night**, then "et N autres". A per-supplier / per-item "normal pour ce fournisseur / cet article" mute, audited.

| Rule | Fires when | Dedupe key | Needs to see |
|---|---|---|---|
| A1 price far from usual | confirmed bill line, price per base unit HT, vs the median of the same item + supplier over 180 days (≥ 3 lines): ±30 % and ≥ 50 DH on the line. Sales: posted invoice line −30 % vs the item's median sale price | line id | `purchases.view` + `purchase_prices.view` (sales: `sales.view` + `sale_prices.view`) |
| A2 possible duplicate bill | same supplier, same total TTC, ≤ 10 days apart, different reference, **and the same lines** (item, qty); or references equal once spaces, dashes, case and leading zeros are removed. Expenses: same amount ≥ 100 DH, same day, category, person | ordered pair of ids | `purchases.view` (expenses: `expenses.view`) |
| A3 cash without document / cash limits | cash `payment_out` or `expense` with no linked bill, expense or payment allocation (`source_id` NULL or of another type); count adjustment ≥ 200 DH; cash to one supplier (TTC, all cash boxes, cancelled payments left out) above `cash_deduction_day_limit_centimes` or the month limit, by the 0311 rule (`app._ledger_vat_cash_over`); silent when `cash_deduction_mode = 'off'` | movement id; supplier + day or month | `cash.view` (+ `supplier_payments.view` for the limit) |
| A4 vanishing stock | negative count adjustments or non-production scrap in a calendar month above 10 % of on-hand **before** the loss, or 1 000 DH; quantity only under `ttc` | item + location + month | stock movement view right; value only with `costs.view` + `stock_value.view`; for a non-value reader the alert says "quantité" only and never reveals that the value trigger fired |
| A5 overpayment | customer payment unallocated or customer credit > 0 for 7 days, **excluding** payments tied to an order or marked advance (acomptes); supplier credit created by a payment larger than the bills it covers | payment id | `payments.view` / `supplier_payments.view` |

A3 wording: "Paiements en espèces au même fournisseur au-delà de la limite : vérifiez avec votre comptable". **No sentence about VAT
deductibility** until the accountant answers Q-A1.

**V2** (each item behind its own flag): model wording of the letter (§7), 30/60/90-day cash forecast with overdraft warning (each
customer's real delay, approved décomptes at `approved_on + contracts.payment_days`, recurring costs from a confirmed list, no wages),
margins, month-end check (`ledger.checks`, `ledger.vat_return`, `ledger.close_checklist`, missing documents, retired rates), questions
(fixed question types, read op as the asker), dunning drafts, "Écouter" with the Said voice.

## 6. Data

Reads (existing): `payments`, `supplier_payments`, allocations, `app.document_open`, `receivables.aging` / `payables.aging`,
`app.cash_position_detail`, `cash_movements` (0032), `expenses` (0034), `supplier_invoices` + lines (0026), `invoices` + lines (0029),
`stock_movements`, `item_costs`, `stock_counts` (0590), `app.vat_summary_range` / `app.vat_settled_summary_range` (0601),
`ledger.vat_return` (0311), `ledger_settings` (0300), `app.vat_rate_retired` (0650), `app._ledger_vat_cash_over` (0311),
`app.hidden_stock_locations` (0170), `app.can_see_project` (0235), `companies.cost_basis`.

New, migrations **0706-0715** (tender agent owns 0696-0705; lead confirms at merge):
- `finance_agent_settings` (company PK, enabled, enabled_by, enabled_at, notice_version, letter_weekday, `vat_confirmed_at`,
  `vat_confirmed_by`). Language = each reader's app language. The owner confirms "Régime : encaissement, mensuel" once.
- `finance_agent_runs` (id, company, kind `letter|alerts`, period_key computed in SQL, attempts ≤ 2, status, started/finished,
  error_code, acting_for = enabled_by). UNIQUE (company, kind, period_key); a failed run retries once; a worker back on Tuesday still
  writes last week's letter; `generate_now` has its own period key (one per day).
- `finance_letters` (id, company, run_id, week_end, `sections jsonb` keyed by section: facts, source ids, rule key). Never returned raw.
- `finance_alerts` (id, company, rule, dedupe_key, facts_hash, subject_type, subject_ids uuid[], subject_actors uuid[] (creators and
  confirmers), location_id, project_id, facts jsonb, severity, status `nouveau|vu|normal|a_corriger`, decided_by/at, reason).
  UNIQUE (company, rule, dedupe_key).
- `finance_mutes` (company, rule, supplier_id or item_id, by, at, reason).
- `finance_rule_permissions` (rule or section → required codes): the one source for §5's "needs to see" column.
- `app.test_companies.origin` `seed|clone|unknown` (existing rows `unknown`, treated as clone); `seed-trades` writes `seed`,
  `clone-company` writes `clone`. Needed before any V2 model call; cheap, so in V1. `set_company_finance_agent` and the rollout CLI
  refuse non-seed test companies whenever a model flag is on.
- All new tables: RLS, **no direct `app_user` grant** (SECURITY DEFINER reads only). Their audit trigger writes ids, status, decider
  and reason only, never `facts` / `sections` (`app.audit_row` copies whole rows into `audit_log`, 0010:49-52, readable with `audit.view`).
- V1 touches **no** shared AI budget object. The lead owns `_ai_worst_case`, `_ai_committed`, `ai_usage_task_check`, `_ai_limit`; the
  first V2 that needs them takes one migration, the next restates from the merged body. V1 adds a db test pinning every task branch of
  `_ai_worst_case` (its ELSE prices an unknown task at 20 000 / 4 000, 0225:146: a dropped branch under-reserves silently).

## 7. AI calls

**V1: none.** Letter and alerts are templates (FR / AR, plural classes from the server).

**V2 design (for the later spec, recorded now):** model wording only, behind its own flag, seeded test companies first.
- One **atomic placeholder per fact** (`{F3}` = server-built phrase "Atlas Distribution : 12 400 DH, 23 jours"), each used exactly
  once, inside its own section; sections in fixed order; the model writes only short linking sentences.
- Reject any `\p{N}` character and a FR / AR / Darija number-word list ("mille", "moitié", "doublé", "خمسة"…); reject an advice and
  judgement list ("déduire", "mauvais payeur", staff names); pass a count class (zero / one / two / few / many).
- **Single-pass** fill; values stripped of braces, URLs and newlines, cut at 40 characters; a name like `{N2}` stays plain text.
- Models by role: `claude-haiku-5-5` (classification, alert wording), `claude-sonnet-5-5` (letter, answers). Estimates checked by
  Fable against 0140: letter ≈ 0.2 MAD (worst 0.8), alert batch ≈ 0.01 MAD, question ≈ 0.25 MAD (worst 1.6); 1 USD ≈ 10 MAD, rounded.
  Sub-cap proposal 10 MAD/month inside the plan budget; the "Budget IA presque atteint" message names the task.
- Questions: customer names and debts (often natural persons) would leave the country. **Default = placeholders here too**; sending
  rows needs the CNDP (law 09-08) position, the provider's retention terms and a per-company notice text first.

## 8. Permissions, privacy, security

- **Scheduled runs.** Worker = role `app_auth` calling only `finance.*` SECURITY DEFINER functions (pattern of `intake.*`). The function
  reads `enabled_by` **from the settings row itself** (never a user id from the worker), sets it locally and re-checks like
  `intake._as_sender` (0115:765): still owner, membership active, company switch on, plan not read-only. Otherwise no run and the owners
  see "Agent en pause : réactivez-le"; **any current owner** may re-enable. Audit rows say "agent, pour X".
- **Read time, per row.** Read ops never return raw `facts` / `sections`; they build the reader's projection. A section or alert is
  returned only when the reader holds its `finance_rule_permissions` codes **and** can see every subject by the module's own rule: stores
  not in `app.hidden_stock_locations()`, projects passing `app.can_see_project()`, documents his own `.get` would return. A hidden id
  answers `not_found`. A late customer on a hidden project is dropped and the totals say "visible pour vous".
- **V1 letter readers: owner only** (pending Q5). Alerts: holders of the rule's permissions, re-checked as above.
- **Alert decisions.** "Vu": any reader. "C'est normal" / "À corriger": the module's manage right (`purchases.manage`, `sales.manage`,
  `cash.manage`, `stock.correct`) and not in `subject_actors`, **except the owner**, who may always decide with a required note
  (one-person firms). Reason required for "normal" on A2 / A3. No PIN (no money moves). Audited.
- **No `finance_*` op** in MCP `READ_TOOL_OPS`, the voice tools or the exports in V1 (a test pins it).
- **Data leaving the server in V1: none.** An api test asserts the worker has no model client and makes no outbound request.
- **WhatsApp share**: copy button + Web Share API on phones; no `wa.me/?text=` (amounts in a URL and the browser history). Each share
  is an audit row. Bidi isolates around figures tested in the pasted WhatsApp text, not only in the app.
- **Wording**: neutral ("à vérifier", never "vol" or a person named as cause); A3 / A4 visible only to the owner and manage-right holders.

## 9. New ops (registry SQL: no `;`, no `${`, starts with SELECT/WITH, a write = exactly one `app.*` call; `registry-meta.test.ts`)

| Op | Kind | Guard | Notes |
|---|---|---|---|
| `finance_agent.status` | read | member | on/off, available; no data with the flag off |
| `finance_letters.latest`, `.list`, `.get` | read | member_no_shop | per-reader projection (§8) |
| `finance_alerts.list`, `.get`, `.count` | read | member_no_shop | same; `.count` = Accueil badge, 0 with the flag off |
| `company.enable_finance_agent` | write | owner, **stepUp** | `app.set_company_finance_agent(true, $1)`; `finance_agent_off` when the flag or rollout list forbids |
| `company.disable_finance_agent` | write | owner | no PIN |
| `finance_agent.settings_save` | write | owner | weekday, VAT regime confirmation |
| `finance_alerts.decide` | write | rule's manage right / owner | `app.finance_alert_decide_once($1,$2,$3,$4)`; `self_decision`, `reason_required` |
| `finance_alerts.mute` | write | rule's manage right / owner | supplier / item mute, audited |
| `finance_letters.mark_shared` | write | letter reader | audit only |
| `finance_letters.generate_now` | write | owner | one per day, own period key; V2: obeys the sub-cap |
| `finance.next_runs`, `finance.run_letter`, `finance.run_alerts` | internal (worker) | app_auth | never on `/v1/op` |

Read ops go into `api/test/read-ops.ts`; codes `finance_agent_off`, `self_decision`, `reason_required` into the error lists. Those
files, `contract/src/index.ts`, `api/src/registry/index.ts`, `api/src/server.ts`, `web/src/apps/registry.ts` are lead-owned (DECISIONS
2026-11-25 #7): one pre-wiring PR by the lead. Not construction-pack ops (V2 décomptes are skipped when the pack is off).

## 10. Screens

- **Accueil tile "Cette semaine"** (owner): in / out / late figures, VAT line or "Non calculé", alert badge, the letter's date always
  shown ("arrêtée au 23/11"); no letter or flag off → no tile.
- **Letter page** (Comptabilité › Analyse › Lettres): phone 375 px one column, figures ≥ 28 px, one sentence per line, each figure a
  link, full-width "Partager" / "Copier"; desktop = letter left, sources right; Arabic fully RTL, figures isolated.
- **Alertes**: list (rule icon, one line, amount only if allowed, age), filters rule / status, "et N autres"; detail = rule, figures,
  linked documents, Vu / C'est normal / À corriger / Muet pour ce fournisseur / "Demander une vérification" (`bills.request_check`).
- **Réglages** (owner): switch (PIN on), day, "Votre régime TVA : encaissement, mensuel — Confirmer", last runs and status.

## 11. Failure modes

| Case | What the user sees |
|---|---|
| A VAT condition of §5 not met | "TVA de la période : non calculé" + the reason + a link |
| Bank balance older than 7 days | "Solde banque daté du 03/11 : mettez-le à jour" |
| New company, < 4 weeks of data | "Pas encore assez de données", never zeros or trends |
| Owner who enabled it lost rights / company read-only | No run; owners see "Agent en pause : réactivez-le" |
| Run failed | One retry; then "Lettre non produite cette semaine"; the tile keeps the last date |
| Worker down Monday | The next start writes last week's letter (same period key) |
| Flood (import, first count) | 10 per rule per night + "et N autres"; imports and openings excluded |
| Stale time zone | Startup check in Node **and** PostgreSQL that Africa/Casablanca is UTC+0 today, else the worker refuses (`tz_stale`) |

## 12. Tests

- **db**: VAT line per regime, period switch at the deadline, every "Non calculé" trigger, the ledger-live path uses `ledger.vat_return`;
  each rule positive / negative / boundary, `enabled_at` cut, openings and imports excluded, dedupe + `facts_hash` re-open, cap 10 +
  "et N autres", mutes; per-row read checks (site chief and hidden store, hidden project, `.get` → `not_found`); no raw facts in any op
  output or in `audit_log`; `self_decision` and owner override with note; scheduled identity read from settings; retry ≤ 2;
  `test_companies.origin`; rollout gate; switch owner + PIN; pin of every `_ai_worst_case` branch; registry lint.
- **api**: worker runs with no model client; no outbound request; op guards; no `finance_*` op in MCP / voice / exports.
- **web**: tile states (none, fresh, old, flag off), letter 375 px / desktop, Arabic RTL, share / copy, alerts decide / mute, settings
  with PIN and VAT confirmation; baselines.
- **e2e**: seeded test company, `FINANCE_AGENT=test`.

## 13. Acceptance checks (V1)

1. Flag `off`: no op, tile or badge returns data; flag `test`: a real company is refused `finance_agent_off`.
2. Letter figures equal the existing lists for the same closed week (payments, aged balances). The VAT line equals
   `app.vat_settled_summary_range` (encaissement) or `app.vat_summary_range` (débit) for the same period, or `ledger.vat_return` when
   the ledger is live; every §5 "Non calculé" trigger shows "Non calculé".
3. No model call and no outbound request exist in V1.
4. A reader without a rule's permissions, or who cannot see the store / project / document, never sees that alert, section, row or
   figure, in tiles, pages, `.get`, shares or `audit_log`.
5. Each of A1-A5 fires on its seeded case and not on its negative case, openings, imports or history before `enabled_at`.
6. A subject actor cannot clear his own alert; the owner can, with a note.
7. The agent's op list contains no write op outside its own `finance_*` functions.
8. Phone 375 px and Arabic RTL pass the visual baselines.

## 14. Risks

1. Permission leak through stored facts: closed by per-row read checks and no raw facts (§8); Fable to re-check the `.get` path.
2. A wrong VAT figure acted on: "estimation" label, wide "Non calculé", `ledger.vat_return` when live.
3. Alerts accusing staff: history excluded, neutral wording, caps, mutes, A3 / A4 owner and manage right only.
4. Shared AI budget objects: none touched in V1; the lead owns them; branch-pinning test added now.
5. V2 only: model wording bypasses (§7) and personal data abroad (CNDP).

## 15. Open questions

For Ali (Fable's recommendation in brackets):
1. Darija in Arabic script only, one language per reader (his app language)? [yes]
2. V2 sub-cap 10 MAD/month inside the plan budget? [yes, V2 money decided later]
3. Default thresholds: price ±30 %, duplicate 10 days, stock 10 % or 1 000 DH, cash per the company's limits? [yes, tune on test data]
4. Letter day and hour Monday 07:00? [yes]
5. V1 letter readers: owner only? [yes]

For the accountant (lead to add to `docs/reviews/questions-comptable-2026-11-27.md`):
- **Q-A1.** CGI art. 106-II (and 11-II): for cash payments above 5 000 DH a day / 50 000 DH a month per supplier, is the VAT refused on
  the **excess only** or on the **whole amount**? Until answered, the agent says nothing about deductibility.
- **Q-A2.** Filing deadline of the monthly and quarterly VAT return (which day of the following month), to fix when the letter
  switches from the last closed period to the running one.

## 16. Changes after Fable audit

1. **V1 is template-only, no model call** (lead decision): 0 MAD, no shared budget restatement, no data leaves the server. The
   placeholder validator moves to V2 with Fable's stricter design (atomic placeholder per fact, used once in its section, `\p{N}` and
   number-word rejection, count class, single-pass fill) (B2).
2. VAT line renamed **"TVA de la période (estimation)"**: collected and deductible apart, "hors crédit reporté", last closed period until
   its deadline, `ledger.vat_return` when the ledger is live, owner confirmation of regime / period, wider "Non calculé"; acceptance
   check 2 rewritten (B1).
3. Per-row read-time checks (site stores 0170, projects 0235, module `.get`), no raw facts / sections returned, no direct grants,
   audit with ids and status only, one permission table per rule / section, no `finance_*` op in MCP / voice / exports (B3).
4. Alerts only after `enabled_at`; openings, imports, cancelled, rejected and credit notes excluded; dedupe key per rule + `facts_hash`;
   cap 10 per rule per night; mutes (B4).
5. `subject_actors` instead of one creator; the owner may clear his own alerts with a note (SHOULD 1).
6. Cash-limit VAT sentence removed; 0311 calculation reused, silent on mode `off`; Q-A1 for the accountant (SHOULD 2).
7. `app.test_companies.origin` seed / clone marker; real-model tests on seeded companies only (SHOULD 3).
8. Scheduled identity read from the settings row, re-checked like `intake._as_sender`; any owner re-enables; "PIN not locked" dropped
   (SHOULD 4, NIT).
9. Retries ≤ 2, catch-up of a missed week, `generate_now` own period key (SHOULD 5, NIT).
10. Week / day keys in SQL, closed day D-1, "arrêtée au dimanche", tz check in PostgreSQL too (SHOULD 6).
11. Rule noise: A2 same lines + expense floor, A3 "no document" defined, A4 on-hand before the loss and quantity-only under `ttc`, A5
    advances excluded, A1 per base unit HT; stricter starting thresholds (SHOULD 7).
12. CNDP precondition and placeholders by default for V2 questions (SHOULD 8).
13. Migrations 0706-0715; the lead owns the shared AI objects; db test pinning every `_ai_worst_case` branch.
14. W2-D merged and live, live server tz correct (lead facts); flag off also hides tile and badge; bidi tested inside WhatsApp (NITs).

## Ali's and the lead's decisions (2026-11-27)

- Section 15 answers taken as Fable recommended (lead): Arabic script (and French) only; V1 letter for the owner only; stricter starting thresholds; Monday 07:00; V2 cap decided later.
- Filing deadline: the letter prints no deadline date until the accountant answers (question 11 in docs/reviews/questions-comptable-2026-11-27.md); default = last day of the following month.
- Build order (lead): finance V1 starts after the W3-A money fixes (cost basis, over-receipt, discount rounding) merge, since the letter reports those numbers. Builder brief includes Fable's seven re-check fixes.

## Accountant-side answers (2026-11-27, docs/reviews/reponses-comptable-2026-11-27.md; working rules until the accountant signs)

- Cash over the CGI art. 106-II limits: only the part above 5 000 DH TTC/day (50 000 DH/month) per supplier loses its VAT deduction (note circulaire 726). The alert may now say so, worded as "à vérifier avec votre comptable".
- New V1 alert rule (lead): a sale cashed in espèces over 20 000 DH per transaction (CGI art. 193, 6 % fine for the seller, listed exceptions) — same exclusions, dedupe and nightly cap as the other rules.
- VAT filing deadline: télédéclaration = last day of the following month (monthly) or of the month after the quarter; the 20th only as an optional internal reminder. The letter may print it.
- VAT is to be rounded once per rate on the document (BR-CO-17); until that W3-A change lands, the letter's VAT estimate sums stored amounts and says "estimation".
