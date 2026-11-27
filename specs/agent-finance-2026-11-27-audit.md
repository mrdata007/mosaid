# Audit: financial analysis agent spec — 2026-11-27

Auditor: Fable 5.2 (security, edge cases). Spec: `specs/agent-finance-2026-11-27.md`. Code read at `origin/main 44a860ce`
(read-only). Given as fact by the lead: W2-D (#63) is merged and live; live Node tzdata = 2026e. Nothing was run; this is a
reading audit. Legal points are flagged for the accountant, not settled here.

## Verdict: FIX THE SPEC FIRST (4 blockers, about half a day of spec work), then build V1

The frame is sound: proposes only, read-only allow-list, flag + per-company switch, numbers from SQL, template fallback,
reserve-before-call. The blockers are where the spec says "safe" but the mechanism does not deliver it.
Strong recommendation: **ship V1 with no model call at all** (templates for letter and alerts; model wording behind a second
flag, later). It removes B2, the CNDP question and every shared-budget restatement from V1, at 0 MAD.

## BLOCKER

**B1. "TVA à payer" rests on settings nobody chose, and leaves out things that change the amount.**
- `ledger_settings` is seeded with defaults for every company (0300:389: encaissement / monthly / prorata 100 %). Test companies
  can never set the ledger live (0550:65-66), so on every V1 company the "regime" is a default, not a decision.
- The VAT screen does not read regime or prorata (only `api/src/registry/ledger.ts` does; `rapports.tsx:250` shows both views side
  by side). Acceptance check 2 ("equals the VAT screen per regime") cannot hold once prorata is applied.
- Not in the estimate: credit carried from the last period, the cash-payment limitation (0311:421-461, ledger only), the
  instrument date for cheques/LCN (`instrument_vat_date`), lines at retired rates, expenses still `needs_check`.
- "Current period" on the 3rd of the month is nearly empty; what the boss owes is the **last undeclared** period.
- Scenario: débit-regime BTP firm with 40 000 DH credit carried forward reads "TVA à payer 6 300 DH" and sets cash aside, or the
  reverse: reads a small figure and is short on the 20th.
- Required: (a) rename to "TVA de la période (estimation)" and show collected and deductible separately, with "hors crédit
  reporté"; (b) show the last closed period until its deadline, then the running one; (c) "Non calculé" also when: regime/period
  not confirmed by the owner in the agent settings (new `vat_confirmed_at`), prorata < 100 % without a live ledger, any
  retired-rate or `needs_check` line in the period; (d) ledger live → take the figure from `ledger.vat_return`, never recompute;
  (e) fix acceptance check 2. "Non calculé" itself is safe (fails closed); today its trigger is too narrow.

**B2. The placeholder validator stops digits, not wrong statements (only if the model is on).**
- Passes today: numbers in words ("cinq mille", "خمسة آلاف", Darija forms), "a doublé", "la moitié", Persian digits ۰-۹ and other
  Unicode digits, dates in words ("fin décembre"), and any claim with no number: "tout va bien", "{C2} est mauvais payeur",
  "vous pouvez déduire cette TVA" (tax advice), blame of a person.
- Swapping: "{C1} vous doit {N4}" where {N4} is the VAT figure. "No unknown placeholder" does not check who owns which amount.
- Fill-in: a customer named `{N2}` or carrying a URL/"nouveau RIB…" is printed with the app's authority if substitution is
  recursive or unbounded.
- The model cannot agree plurals (FR "1 clients", Arabic dual/plural) without knowing the count.
- Required: one **atomic placeholder per fact** (`{F3}` = server-built phrase "Atlas Distribution : 12 400 DH, 23 jours"), each
  exactly once, inside its own section, sections in fixed order; model writes only short linking sentences with zero
  placeholders-for-amounts; reject `\p{N}` (all Unicode digits) plus a FR/AR number-word list; pass a count class
  (zero/one/two/few/many); single-pass substitution, values stripped of braces, URLs, newlines, cut at 40 chars; tests for each
  bypass above. V2 questions: §7 ("names never go to the model") contradicts §8 ("result rows are sent"): decide, default = placeholders.

**B3. Facts computed as the owner are stored whole; permission tags do not cover row-level rules.**
- Site stores and projects are hidden per person, not per permission (`app.hidden_stock_locations`, 0170; `app.can_see_project`,
  0235). An A4 alert on a site store, or a late invoice of a hidden project, tagged `stock.view_movements` / `sales.view`, is shown
  to a site chief who may not see that site.
- `facts jsonb` / `sources jsonb` hold every section. Any op returning them raw leaks cash figures to a reader of one section.
- `app.audit_row` copies the full old and new row into `audit_log` (0010:49-52): letters and alert facts become readable by
  `audit.view` holders, bypassing the tags.
- Required: read ops re-check **at read time** that the caller can see the subject (same rule as the module's own `.get`), not
  only the tags; never return raw `facts`/`sources`, only the per-section projection; `.get` on a hidden id answers `not_found`;
  tables get RLS + no direct `app_user` grant (definer reads only); audit these tables with ids, status, decider, reason only;
  add a table "rule/section → required permissions" (today §2 says `costs.view` AND `stock_value.view`, §5 A4 says
  `stock_value.view` only; an alert that fires on "≥ 1 000 DH" tells a non-value reader the value); pin that no `finance_*` op is
  in MCP `READ_TOOL_OPS`, voice tools or exports in V1 (connector sessions already get connector-safe codes only, 0112).

**B4. Alert keys, start date and floods are undefined; day one on a real company accuses staff with history.**
- First night reads 180 days: every old price move, opening bill and first stock count becomes an alert.
- Openings/imports (W2-D supplier bill openings, opening counts, `import_jobs`) look exactly like duplicates and vanishing stock.
- "Not recreated unless facts change" clashes with UNIQUE (company, rule, dedupe_key); A4 on a rolling 30 days changes every night
  (re-opens nightly or never).
- Required: alerts only for subjects created after `enabled_at` (history is baseline only); exclude openings, imports, cancelled
  and rejected documents, credit notes; a dedupe key per rule (A1 line id; A2 ordered pair of bill ids; A3 supplier + day or
  month; A4 item + location + calendar month; A5 payment id) plus `facts_hash` to re-open; cap 10 new alerts per rule per night
  with "et N autres"; "normal pour ce fournisseur / cet article" mute, audited.

## SHOULD

1. **Self-decision deadlock.** In a one-person firm the owner created everything and can never mark "C'est normal". A2 has two
   bills, A3/A4 many entries: one `created_by_of_subject` is not enough. Change: `subject_actors uuid[]` (creators and
   confirmers); the owner may always decide (reason required, audited).
2. **Cash limit wording is a tax claim.** The story says "la TVA n'est pas déductible"; the app has three modes (`excess` default,
   `all`, `off`, 0300:130) and public sources disagree on excess vs whole amount. Change: reuse the 0311 calculation, stay silent
   on mode `off`, say "peut limiter la déduction, à vérifier avec votre comptable", count per supplier across all cash boxes, TTC,
   cancelled payments out. Add the exact art. 106-II / 11-II reading to `questions-comptable-2026-11-27.md`.
3. **Clones cannot be told from seeded companies.** `app.test_companies` has only id + date (0550:4-7); the 0550 guard exists to
   "protect the outbound switches" and the spec exempts itself from it. Change: a `seed|clone` marker; the rollout CLI and
   `set_company_finance_agent` refuse clones in the database while any model call exists.
4. **Scheduled identity.** `finance.*` must read `enabled_by` from the settings row itself (never a user id parameter from the
   worker), set it locally, and re-check like `intake._as_sender` (0200). Audit rows say "agent, for X". `ai_usage.user_id` is NOT
   NULL (0140:50): record `enabled_by`. Any current owner may re-enable after a pause.
5. **Dead and repeated runs.** UNIQUE (company, kind, period_key) blocks a retry after a failure and a catch-up needs a rule.
   Change: `attempts` ≤ 2; a reserved run older than 15 min is charged at worst case (as `intake._read_dead`, 0200:94); worker
   back on Tuesday still writes last week's letter; no new alerts → no wording call; each attempt reserves again.
6. **Day and week edges.** Week and day keys computed in SQL from `app.today()`, never in Node; nightly rules read closed day
   D-1; letter says "arrêtée au dimanche 23/11" (late-entered documents are not in it); tz check on PostgreSQL too, not only Node.
7. **Rule noise.** A2: fixed-price repeat deliveries (gas, bread) → require the same lines or let the supplier be muted; expenses
   need a floor (≥ 100 DH). A3: define "no document" (no linked bill vs no attached file). A4: use on-hand **before** the loss
   (after = 0 divides by zero); production scrap is normal; under `cost_basis = ttc` use quantity only. A5: customer advances
   (acomptes) are normal in BTP and workshops → exclude payments tied to an order or marked advance. A1: compare per base unit, HT.
8. **CNDP (law 09-08).** V1 with placeholders sends no personal data: good, keep the api test and add company, user and item
   names to it. V2 questions send customer names and debts (often natural persons) abroad: needs the CNDP position and the
   per-company notice text **before** any real company. State the provider's retention; keep "no prompt in logs" as a test.

## NIT

- "PIN not locked" as a run condition adds nothing; drop it.
- `finance_letters.generate_now` is a write that spends: say it obeys the sub-cap and has its own period key.
- Finance spend trips the shared "Budget IA presque atteint" at 80 %: name the task in that message.
- Bidi isolates: test the copied text inside WhatsApp, not only in the app.
- §13.1 "no op answers data" with the flag off: also the Accueil tile and `.count`.
- Registry rules (no `;`, no `${`, SELECT/WITH, one `app.*` call per write): the op table complies; `registry-meta.test.ts` checks it.

## Hard rules: where they stand

Proposes only: OK (pin the op list, check 7). Permissions: B3. `costs.view`: inconsistent, B3. Sources: OK, re-check at read
time (B3). Audit: over-logs, B3. Cap: OK on paper (prices checked against 0140:78-88: 0.08 / 0.004 / 0.16 USD are right).
Off by default: OK. Test companies first: SHOULD 3.

## Recommended answers to the spec's questions for Ali

1. Template-only for V1. Model wording later, on seeded test companies, after B2.
2. Arabic script only; one language per reader (his app language), not both in one letter.
3. Yes: 10 MAD/month, inside the plan budget. No V2 money decided now.
4. Seeded companies only. No clone until the marker (SHOULD 3) exists.
5. Owner only in V1.
6. Start stricter to keep it quiet: price ±30 %, duplicate 10 days, stock 10 % or 1 000 DH, cash 5 000 DH/day; tune on test data.
7. Monday 07:00 is fine.
8. Leave wages out of the V2 forecast; revisit with a `wages.view`-only line.

## Sequencing with the tender agent spec

- Both specs claim "from 0696" and both name `_ai_worst_case`, `_ai_committed`, `ai_usage_task_check` (latest bodies: 0225:105-166;
  `_ai_limit`: 0550:86). Tender V1 uses its own platform budget and only touches those three in its V2.
- If finance V1 is template-only, **neither V1 restates them**: the conflict disappears for V1.
- Proposed numbers (lead confirms at merge): tender V1 = 0696-0705, finance V1 = 0706-0715; the first V2 to need the shared
  functions takes one migration, the second restates from the merged body. One owner (the lead) for those three objects.
- Add now a db test that pins every task branch of `_ai_worst_case`. Its ELSE branch prices an unknown task at 20 000 / 4 000
  (0225:146), so a dropped `finance_qa` branch (60 000 in) would silently under-reserve by 3x, with no error.
- Shared wording fix: one "Budget IA" line (the tender spec asks for the same).

Sources for SHOULD 2 (not official text): https://www.upsilon-consulting.com/compensation-creances-paiement-especes-limites-fiscales-maroc/ ,
https://upsilon-consulting.com/deductions-tva-maroc/

## Re-check of the revised spec (same day, reading only)

**Verdict: BUILD V1.** The four blockers are closed in the body of the spec, not only in its §16 list.

| Blocker | Status | Where |
|---|---|---|
| B1 VAT line | Closed | §5 "TVA de la période (estimation)": collected / deductible apart, last closed period, `vat_confirmed_at`, seven "Non calculé" triggers, ledger-live path; acceptance check 2 rewritten |
| B2 placeholder validator | Closed for V1 (no model call, §7, check 3); V2 design recorded as asked. V2 needs its own audit before any model flag goes on |
| B3 stored facts | Closed | §8 per-row read-time checks, per-reader projection, `not_found`, no direct grant, audit ids / status only, `finance_rule_permissions`, MCP / voice / export pin |
| B4 alerts | Closed | §5 `enabled_at` cut, exclusions, key per rule + `facts_hash`, cap 10, mutes |

Names the writer cites were checked: `intake._as_sender` (0115:765), `app._ledger_vat_cash_over` (0311:422), `supplier_invoices.kind
= 'opening'` (0564:187), `app.ledger_vat_return` is a read (`registry/ledger.ts:161`).

**The writer's two differences**
- "Unusual credit note" rule in V2: **accept.** Leaving credit notes out of A1-A5 is right; a rule of their own is the right place.
- 20th as default filing deadline: **accept as a parameter, with two conditions.** (a) The letter never prints a deadline date
  until Q-A2 is answered. (b) Prefer the later default (last day of the following month): switching late only keeps showing the
  finished period a few more days; switching early hides a period that may still be undeclared. Add to Q-A2: paper vs
  télédéclaration deadline, and the quarterly case.

**Builder-brief fixes (small, no spec round needed)**
1. A4: a reader without `costs.view` + `stock_value.view` gets the alert **only when the quantity trigger fired**. If only the
   1 000 DH trigger fired, showing it at all tells him the value.
2. A3 cash limit: `_ledger_vat_cash_over` reads the ledger's settings history (`app._ledger_vat_cfg`, 0311:429). Confirm it returns a
   row for a company whose ledger is not live (every test company); if not, read `ledger_settings` directly and test both.
3. Opening marker differs per table (stock: `movement_type = 'opening'`, 0006:28; bills: `kind = 'opening'`). List the marker for
   each table A1-A5 reads, with a test per table; same for the import marker.
4. "Non calculé" on any `proposed` / `needs_check` document may fire most weeks (the inbox is rarely empty). Keep it, but show the
   count and a link ("3 pièces à vérifier"), and measure on the seeded companies how often the line is computed.
5. The scheduled run's ledger-live VAT path is taken as `enabled_by`: check that person's `ledger.view` / `vat.view` inside the
   function, and store which source the figure came from so the reader sees "selon votre déclaration" vs "estimation".
6. `finance_alerts.mute` must not hide A3 cash alerts for a supplier silently forever: mutes show in Réglages with who and when,
   and the owner can lift them.
7. `subject_actors` on test clones holds anonymous historical ids (0550): the self-decision test must cover that case.

**Still open, not blocking V1:** Q-A1 and Q-A2 (accountant); Ali's five answers in §15; a fresh audit when V2 model wording is specified.
