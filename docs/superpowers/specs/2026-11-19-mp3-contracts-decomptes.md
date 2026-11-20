# MP3 — Marchés: contracts and décomptes (design for the build)

Source: `docs/superpowers/plans/2026-11-18-plan-new-apps.md` §6.1–6.9 (MP3a, MP3b, M-MP-20…50) and
`docs/superpowers/plans/2026-11-18-plan-construction.md` line 47 (table `contracts`, `client_kind`,
`direction`). The plan's numbers 0070 / 0071 are out of date: this build uses **0130–0134 only**.
No real contract was available: every figure below is made-up test data. Every rate, cap, period
lives **on the contract** (pre-filled from a term set, typed from the CPS, ticked by the Checker);
nothing of law is hard-coded in a function.

Money rule for the whole slice: **every amount is computed on the server** (DB functions); the web
only displays them. Centimes are `bigint`; `round()` = numeric round, half away from zero.

## Migrations

| File | Content |
|---|---|
| `0130_contracts` | permissions, `contract_term_sets`, `contracts`, `contract_price_lines`, guarantees learn `contract_id`, Checker subjects `contract_terms` + `decompte_approved`, chatter wiring (`public_contract`, `decompte`), create / update / terms / check / status functions, project + Drive folder |
| `0131_contract_events` | `service_orders`, `contract_amendments`, `contract_receptions`, `app.contract_deadline`, `app.contract_current_amount`, definitive / retenue guarantees (rule + release), status moves |
| `0132_attachements_decomptes` | `attachements` (+ lines), `decomptes`, `decompte_lines`, `decompte_adjustments`, `app.decompte_compute`, create / save / propose / record_approved / request_check |
| `0133_decompte_invoice` | `invoice_holdbacks`, `app.create_invoice_from_decompte_once` (replay-safe, 0047 pattern), holdback reads |
| `0134_payment_clocks` | `payment_clocks`, `payment_clock_suspensions`, `moratory_rates` (no app_user write), `app.payment_delay`, `app.public_payments` |

`api/test/health.test.ts` last-migration pin = `0134`.

## Permissions (0130)

`contracts.view` (requires `{}`), `contracts.manage` (requires view), `contracts.post` (requires manage).
Templates of new companies: admin all three; ventes view + manage; checker view. Existing companies:
owners only (rule of 0012). The Marchés tile still needs `tenders.view`.

## Tables (all: `company_id`, `UNIQUE (company_id, id)`, composite FKs, RLS select on the view code, audit trigger, writes only through `app.*` definer functions, as 0068)

**contract_term_sets** (company, key `travaux_ccag_t_2016` | `fournitures` | `services` | `prive`, label, the term columns below, `to_check` true). Seeded per company (new + existing) like `tender_requirement_templates`: `travaux_ccag_t_2016` filled with the CCAG-T 2016 values; the three others **empty** (NULL terms). Editable by `contracts.manage` (`app.contract_term_set_save`).

**contracts**
- id, number (text, unique per company, 1–60), object, nature (`travaux` | `fournitures` | `services`), `client_kind` (`public` | `private`), `direction` (`sale` only, CHECK; `purchase` opens in 0085), customer_id, tender_id null, lot_ids uuid[] (won lots, may be empty), project_id NOT NULL (every contract owns a project), drive_folder_id null
- approval_notified_on date, execution_days int > 0
- initial_ht / initial_vat / initial_ttc centimes (frozen at creation from the lines; same per-lot, per-rate VAT rule as `app.tender_amounts`)
- status `notifie` | `en_cours` | `ajourne` | `recu_provisoire` | `recu_definitif` | `solde` | `resilie`; resiliation_note
- **terms** (nullable until filled): term_set, caution_definitive_bp, caution_definitive_days, retenue_bp, retenue_cap_bp, retenue_basis (`ttc` | `ht`), retenue_replaced_by_caution bool, penalty_per_day_millionths (1/1000 per day = 1000), penalty_cap_bp, payment_days, guarantee_months, revisable bool, revision_formula text, advance_terms text, revision_vat_rate_bp, payment_decree bool (forced false when private)
- terms_rev int (Checker subject `contract_terms`, rev = terms_rev; any terms edit bumps it), rev
- Default set "Travaux — CCAG-T 2016": caution 300 bp / 20 days, retenue 1000 bp cap 700 bp basis `ttc`, penalty 1000 millionths / day cap 800 bp, payment 60 days, guarantee 12 months, payment_decree true (public).

**contract_price_lines**: frozen copy of the won tender lines (kind `section` | `prix`, lot_id null, position, price_no, designation, unit, quantity, unit_price_centimes, vat_rate_bp, ht_centimes) + amendment_id null. Immutable after insert (trigger) except through an approved amendment (v1: amendments change amounts / days only; adding lines = Left).

**guarantees** (0068 table): add `contract_id` (FK), drop `guarantees_owner_check`, add `CHECK (tender_id IS NOT NULL OR contract_id IS NOT NULL)`. On contract creation a `definitive` guarantee is prepared `a_constituer` with amount = **ceil(initial_ttc × caution_definitive_bp / 10000 / 100) × 100** (rounded up to the dirham), expected setup = approval_notified_on + caution_definitive_days. When a contract's definitive goes `active`, the tender's active provisoires go `a_liberer` (trigger). When the final reception is saved, the contract's active `definitive` / `retenue` guarantees go `a_liberer` + activity "Demander la mainlevée".

**service_orders** (contract, number, kind `approbation` | `commencement` | `arret` | `reprise` | `prolongation` | `travaux_supplementaires` | `augmentation_masse` | `autre`, notified_on, effective_on, days (prolongation only, > 0), note, document_id). First `commencement` moves `notifie` -> `en_cours`; `arret` -> `ajourne`; `reprise` -> `en_cours`.

**contract_amendments** (avenants: number, reason, amount_change_ht, amount_change_vat (computed: round(change_ht × revision_vat_rate_bp / 10000) unless typed vat rate given), amount_change_ttc, days_change, status `projet` | `signe` | `approuve`, approved_on, document_id). Only `approuve` counts.

**contract_receptions** (kind `provisoire` | `definitive`, date, reservations text, reservations_deadline, lifted_on, document_id). One per kind; definitive needs provisoire; dates in order. Provisoire -> status `recu_provisoire`; definitive -> `recu_definitif` + guarantees release + retenue holdbacks expected_release_on = that date.

**attachements** (contract, number per contract, period_from, period_to, status `brouillon` | `remis` | `accepte`, filed_on (remis), signed_on (accepte), document_id) + **attachement_lines** (attachement, price_line (kind prix), qty_period numeric(14,3) >= 0). Editable only in `brouillon`.

**decomptes** (contract, number per contract, kind `provisoire` | `dernier_provisoire` | `definitif`, attachement_id null, period_to, status `brouillon` | `propose` | `approuve` | `facture`, penalty_days_ours int >= 0, buyer: approved_on, buyer_net_cum_centimes (the net printed on the buyer's paper), buyer_document_id, rev, invoice_id null). One not-invoiced décompte per contract at a time; décompte n+1 needs n `facture`. `definitif` needs a provisional reception.
**decompte_lines** (decompte, price_line, qty_cum_ours numeric(14,3), qty_cum_buyer numeric(14,3) null).
**decompte_adjustments** (decompte, code `retenue_garantie` | `penalite` | `avance_remboursement` | `revision_prix` | `retenue_source` | `autre`, label, sign (+1 adds to the amount due: `revision_prix`, `autre` may be +1/−1; the others −1), basis `rule` | `manual`, amount_cum_ours, amount_cum_buyer null). `retenue_garantie` and `penalite` are always `rule` (computed), the others `manual` (cumulative amounts typed).

## The décompte calculation — `app.decompte_compute(decompte, side)` (side `ours` | `buyer`)

All figures are **cumulative to date**; "period" = this décompte minus the previous décompte's **buyer** figures (ours when the previous has no buyer figures — cannot happen once invoiced).

1. works_ht per VAT rate = Σ over prix lines `app._line_amounts`-style round(qty_cum × unit_price) (qty_cum of that side; buyer side falls back to ours where null).
2. revision_ht = `revision_prix` adjustment (cumulative), at revision_vat_rate_bp.
3. **VAT, per rate, on the running total: cum_vat = round(cum_ht_at_rate × rate / 10000)**; period VAT = cum_vat − previous cum_vat (decided by Ali 2026-11-19: décomptes provisoires are cumulative and the buyer and the TGR work VAT out on the cumulative HT). The invoice from the décompte carries this period VAT on its line of that rate (it may differ by a centime from round(period HT × rate)).
4. ttc_cum = ht_cum + vat_cum.
5. retenue_cum = 0 if retenue_replaced_by_caution, else **min(round(basis_cum × retenue_bp / 10000), round(cap_base × retenue_cap_bp / 10000))**, basis = ttc_cum or ht_cum (retenue_basis), cap_base = current contract amount in the same basis (initial + approved avenants).
6. penalty_cum = **min(round(current_ttc × penalty_per_day_millionths × penalty_days / 1 000 000), round(current_ttc × penalty_cap_bp / 10000))**; current_ttc = the contract amount now (initial + approved avenants, TTC), never the décompte's; cumulative, so each instalment takes off only the penalty not taken before; capped. penalty_days = ours: until typed it follows `app.contract_deadline` days late as of period_to on brouillon décomptes (stop / restart orders, extensions, the provisional reception recount it, so the last décompte after the reception carries the exact number); a typed number stays; proposed / approved décomptes keep what was sent. Buyer side = typed buyer amount.
7. net_cum = ttc_cum − retenue_cum − penalty_cum − avance_cum − retenue_source_cum ± autre_cum.
8. period_* = cum − previous cum for every figure; this instalment = period net.
9. Returns jsonb: per-line (ours qty, buyer qty, ours ht, buyer ht, gap bool), per-rate, adjustments, totals ours and buyer, period, caps reached flags, `buyer_net_matches` (buyer_net_cum typed = computed buyer net).

Machine checks: `save` refuses a line whose qty_cum_ours < previous décompte's (`cumulative_decrease`), quantities > 0 only on prix lines of that contract; `propose` needs terms complete (`terms_incomplete`); `record_approved` refuses when the typed buyer net ≠ computed buyer net (`totals_mismatch`).

## Invoice from an approved décompte — `app.create_invoice_from_decompte_once(event, decompte, invoice_date)`

`contracts.post` + `sales.manage`, API `stepUp: true` (PIN). Needs: status `approuve`, buyer figures recorded, Checker `decompte_approved` approved at the current rev (owner self-approve rule as 0100), contract terms check approved. Builds a **draft** invoice with the steps of `app.create_invoice` but `prices_include_vat = false`, customer = contract customer, project = contract project, due_date = invoice_date + payment_days; **one line per VAT rate**: "Décompte provisoire n° N — marché <number> — travaux de la période (TVA x %)", qty 1, unit price = buyer period HT at that rate (works + revision). A negative period at a rate -> `negative_instalment` (credit-note path = Left). Writes `invoice_holdbacks` (invoice, decompte, kind `retenue_garantie` | `penalite` | `avance_remboursement` | `retenue_source` | `autre`, amount = buyer period figure (non-zero), expected_release_on: retenue = definitive reception date when known else NULL, released_on null). Décompte -> `facture`, invoice_id set. Replay with same content -> same invoice id; other content -> `invalid_event` (client_events kind `decompte_invoice`). Posting the invoice = existing `invoices.post` (sales.post + PIN).

## Payment clock (public + payment_decree only) — 0134

`payment_clocks` (decompte, filed_on, service_fait_on typed null). `payment_clock_suspensions` (clock, from_on, to_on null, reason). `moratory_rates` (quarter `YYYY-Qn`, rate_bp, source_note; RLS read for everyone logged in, **no app_user write**; written by the admin CLI script only).
`app.payment_delay(decompte)`:
- service_fait = typed, else **filed_on + 31 days** *(Your call: "deemed the 31st day")*.
- due_on = service_fait + payment_days + suspended days (suspension days that start before the current due date; an open suspension counts to today).
- paid_on = date the invoice became fully paid (latest allocated payment date), else NULL. Fully paid = allocations + credit notes ≥ invoice TTC − all its holdbacks (retenue, penalty, advance repayment, withholding, autre), i.e. the real net.
- days_late = max(0, (paid_on or today Casablanca) − due_on).
- base = period TTC − period retenue (décret 2-16-344 art. 8) *(Your call: penalties not deducted)*.
- interest = Σ over calendar quarters of the late days: **round(base × days_in_quarter × rate_bp / (10000 × 365))**; any quarter without a rate -> interest NULL + `missing_quarters`.
- Private contracts / payment_decree false: due_on = invoice due date, no interest.

## Worked example (hand-checked; both DB and API tests use it)

Contract M-001, public works, 20 % VAT, CCAG-T default set.
L1 Terrassement m3 1 000 × 50,00 DH = 5 000 000 c HT · L2 Béton m3 200 × 1 200,00 DH = 24 000 000 c HT.
Initial HT 29 000 000 · VAT 5 800 000 · TTC 34 800 000. Caution définitive = 1 044 000 c. Retenue cap = 7 % × 34 800 000 = 2 436 000.

| | D1 (L1 400, L2 50) | D2 (L1 1 000, L2 150) |
|---|---|---|
| works HT cum | 8 000 000 | 23 000 000 |
| VAT cum (on the running total) | 1 600 000 | 4 600 000 |
| TTC cum | 9 600 000 | 27 600 000 |
| retenue cum | 960 000 | 2 436 000 (capped; uncapped 2 760 000) |
| net cum | 8 640 000 | 25 164 000 |
| period net | 8 640 000 | 16 524 000 |
| invoice (HT / VAT / TTC) | 8 000 000 / 1 600 000 / 9 600 000 | 15 000 000 / 3 000 000 / 18 000 000 |
| holdback retenue | 960 000 | 1 476 000 |

Penalty: 10 days late -> 34 800 000 × 1000 × 10 / 1 000 000 = 348 000; cap 8 % = 2 784 000 (reached at 80 days).
Interest on D1: base 8 640 000, due 2026-03-20, paid 2026-04-19 = 30 days late: Q1 (21–31 Mar) 11 days at 350 bp -> 9 113; Q2 (1–19 Apr) 19 days at 360 bp -> 16 191; total **25 304 c**.
Deadline: notified 2026-01-05, commencement effective 2026-01-15, 90 days -> planned end 2026-04-14 (start = day 1); arrêt 2026-02-01, reprise 2026-02-11 (10 days stopped); prolongation 15 days -> planned end 2026-05-09.

## Checked against the official texts (2026-11-19, public sources, read only)

- CCAG-T 2016 (décret 2-14-394, BO 6470): https://www.one.org.ma/FR/doc/dam/Textes/CCAGT%202016.pdf
  - art. 15: caution définitive 3 % of the initial amount, rounded up to the dirham; 20 days → **confirmed**.
  - art. 64: retenue 1/10 of the acomptes, stops at 7 % of the initial amount + avenants; may be replaced by a caution; approvisionnements at 4/5 → **confirmed**.
  - art. 65: penalty 1/1000 per calendar day (weekends included) of the initial amount + supplementary works / increase in volume (NOT price revision); cap 8 % of the same base → **confirmed**. Our current_ttc = initial + approved avenants matches it.
- Décret 2-16-344: https://adala.justice.gov.ma/api/uploads/2025/11/26/Décret n°2-16-344 fixant les délais de paiement et les intérêts moratoires relatifs aux commandes publiques.docx-1764149518445.pdf
  - art. 5–6: service fait deemed "le 31ème jour" → filed_on + 31 **confirmed**.
  - art. 10: interest base = principal TTC minus the retenue (penalties not named) → **confirmed**.
  - art. 11: interest = créance × jours × taux / 365; rate = 3-month T-bill average of the previous quarter + 1 point, rounded up to a tenth → **confirmed**.
- Still NOT confirmed (Your call): (settled by Ali 2026-11-19: TTC base for retenue / caution / penalty, VAT on the cumulative HT, penalty on the contract amount with its cap, paid = real net, CPS terms override the CCAG-T 2016 defaults per contract) the real décompte layout; a real published quarterly rate; real décompte figures (no public Moroccan décompte found).
- Extra test case (cap on cumulative retenue, invented example of https://monchantier.ma/blog/checklist-decompte-tgr-maroc): contract 1 000 000 DH, cap 70 000 DH, 65 000 DH already held, new acompte 120 000 DH → retenue of this décompte 5 000 DH (not 12 000).

## Ops (contract `contract/src/ops/contracts.ts`, API `api/src/registry/contracts.ts`)

`contracts.list | get | create_from_tender | create | update | update_terms | request_terms_check | set_status`, `contract_term_sets.list | save`, `contract_lines.list` (planned / done cum / %), `service_orders.list | save | delete`, `amendments.list | save | approve`, `receptions.list | save`, `contract_guarantees.save` (definitive / retenue / avance / autre on a contract; status moves use the existing `guarantees.*` ops), `attachements.list | get | save | file | accept`, `decomptes.list | get | create | save | propose | record_approved | request_check | create_invoice` (`stepUp`), `holdbacks.list`, `public_payments.list`, `payment_clocks.save`.
Writes that create a record take a `clientEventId` (`*_once`, 0047 pattern; kinds `contract_create`, `decompte_invoice`, …, listed in db/README.md).

## Web (Odoo look, French first) — `web/src/apps/marches/`

Menus Marchés, Décomptes, Paiements become live. M-MP-20 contracts list + kanban by status; M-MP-21 contract form (statusbar Notifié › En cours › Réception provisoire › Réception définitive › Soldé; smart buttons Projet · Décomptes · Factures · Cautions; tabs Conditions · Bordereau · Ordres de service · Attachements · Décomptes · Avenants · Cautions · Réceptions · Paiements); "Créer le marché" on a won tender; M-MP-30 attachement form; M-MP-31 décompte form (ours vs buyer, gap rows marked, "Créer la facture" with PIN); M-MP-50 payments (days waiting, interest or "taux du trimestre manquant"). Private contracts: "Situation n°" instead of "Décompte n°", "Client" instead of "Maître d'ouvrage", no payment clock.

## Not built here (Left)

Amendment price lines; materials on site (4/5 rule); price-revision formula (typed amount only); advance invoices (C6); negative instalment / credit notes from a décompte; aging views learning holdbacks (holdbacks are listed apart; the existing aging is untouched); subcontracts (0085); `marches.deadlines` feed for the new dates; 20-day warning before the initial amount is reached; reconciliation to a real contract (needs Ali's file).
