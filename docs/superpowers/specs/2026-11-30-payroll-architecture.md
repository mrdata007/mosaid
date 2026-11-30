# Payroll architecture (Phase C) — Mosaid

Date: 2026-11-30 · Author: dev-architect (Fable) · Status: PLAN, nothing built, nothing committed.
Replaces §7 "Payroll" of `docs/superpowers/specs/2026-11-21-accounting-architecture.md` for v1 (that section was written before the ledger was built; table and journal names there are out of date).

Read against `origin/main` at 6e24d5e6. Legal texts read on 2026-11-30.

---

## 0. The short version

- Mosaid computes a monthly payslip for each employee from **dated legal rates stored as data**, never from numbers in code.
- One **pure database function** does all the arithmetic. The API and the web never compute a pay figure.
- A run goes **brouillon → vérifié → validé (posted)**. Posted is frozen: numbered payslips, one ledger entry, PDFs. Fixes after posting are a reversal or a line in a later run, never an edit.
- **Pay is walled**: only owner and RH roles holding `payroll.*` see it; no AI surface can reach it, by three independent locks.
- Files a person uploads (Damancom, Simpl-IR, bank). Mosaid never logs in to a portal.
- **Two outputs cannot be built yet**: the Damancom e-BDS file and the état 9421 XML. Their official layouts were not found. Until then Mosaid gives a clean table to type from.

### Biggest risks

1. **The first real payslips will be 2027 payslips.** Switch target is early Feb 2027. The Loi de finances 2027 was presented on 2026-10-23 and press reports an IR reform phased over five years. The 2026 values below are for building and testing; the 2027 barème must be loaded as new dated rows when LF 2027 is published (late December). The design handles it (rates are rows, not code); the *work* must be planned.
2. CNSS rates are confirmed only by a secondary official source dated 2024-01-01 (cnss.ma refuses automated reads). The accountant must tick them before any run can be posted (`rate_unverified` gate).
3. Small rule choices change centimes (rounding, proration of absences, order of seniority and overtime). They are parameters with a default, listed in §8 for the accountant.

---

## 1. Scope

### In v1

| Topic | v1 |
|---|---|
| Who | Monthly salaried staff (`pay_basis = 'mois'`), day workers (`'jour'`), hourly workers (`'heure'`). Existing `employees.pay_basis` values. |
| Company | One company per run. One establishment, one CNSS affiliation number. Non-agricultural activity (SMIG). |
| Period | One main run per calendar month, plus "complementary" runs for the same month when something was forgotten. |
| Gross | Base salary, or validated days × day rate, or validated hours × hourly rate; overtime at 25 / 50 / 100 %; prime d'ancienneté; free taxable bonuses typed by RH; paid days typed by RH (congé payé, jour férié payé). |
| Deductions | CNSS, AMO, CIMR (only if the company has it and types its rates), IR, salary advances taken back. |
| Employer cost | CNSS, allocations familiales, AMO, taxe de formation professionnelle, CIMR employer share. |
| Outputs | Payslip PDF (bilingual), livre de paie, état CNSS, IR monthly figure, transfer list, cash sign-off sheet, one ledger entry. |
| Advances | Record an advance, take it back on the next payslip (whole or fixed amount per month). This also covers the mid-month payment workers expect. |

### Explicitly OUT of v1

- Piece work and `tacheron` (`pay_basis = 'tache'`): the run lists them as "hors paie" and skips them.
- Leave balance engine (accrual of 1.5 day / month, carry-over). RH types paid-leave days; Mosaid does not count the balance.
- Sickness, maternity, work accident (CNSS daily allowances, employer top-up).
- End of contract: solde de tout compte, indemnité de licenciement, préavis, certificat de travail.
- Exempt or special contracts: ANAPEC, stagiaires (CGI art. 57-16°), CFC, non-residents, people who are not staff (CGI art. 58-II-C, 30 % flat withholding).
- Benefits in kind, exempt allowances with ceilings (transport, panier, représentation). The rubric table has the flags, but no exempt rubric ships enabled until the accountant gives the ceilings (§8).
- Wage seizure / oppositions (Code du travail art. 387), social-housing loan deduction (CGI art. 59-V).
- Year-end IR regularisation, several employers for one person, mid-month rate changes.
- Agricultural employers (SMAG), several establishments, multi-company runs.
- Automatic update of `employees.hourly_cost_centimes` from payroll (it moves project margins; stays manual).
- Paying from Mosaid (no bank connection), filing on Damancom / Simpl-IR, e-mailing payslips.
- Spoken payslip amounts (would send pay to a speech provider — see §5).

---

## 2. Moroccan rules for 2026 payslips

Status key: **CONFIRMED** = read in the official text. **SECONDARY** = read in a reliable non-primary source. **UNCONFIRMED** = not verified; must not be used without the accountant.

Every value below becomes a row of `legal_parameters` with its source and date. **No run can be posted while a parameter it used has `verified_at IS NULL`.**

### 2.1 Table

| # | Rule | Value for 2026 | Status | Source (read 2026-11-30) |
|---|---|---|---|---|
| 1 | CNSS short-term benefits (maladie-maternité, décès) incl. IPE | employer 1,05 % · employee 0,52 % (of which IPE 0,38 / 0,19) · base capped 6 000 DH / month | SECONDARY | CLEISS, table "au 1er janvier 2024": https://www.cleiss.fr/docs/cotisations/maroc.html — cnss.ma rejected automated access (https://www.cnss.ma/fr/content/taux-de-cotisation). No change reported for 2025–2026 by any source seen. |
| 2 | CNSS long-term (pension) | employer 7,93 % · employee 3,96 % · capped 6 000 DH | SECONDARY | same |
| 3 | Total capped CNSS | employer 8,98 % · **employee 4,48 %** · ceiling **6 000 DH** | SECONDARY | sum of 1 + 2 |
| 4 | Allocations familiales | employer 6,40 % · no ceiling | SECONDARY | same |
| 5 | AMO | employee **2,26 %** · employer 2,26 % + 1,85 % (solidarité) = **4,11 %** · no ceiling. Companies with group cover from before 2006 pay only the 1,85 % solidarity part. | SECONDARY | same |
| 6 | Taxe de formation professionnelle | employer **1,60 %** · no ceiling · collected by CNSS | SECONDARY | same |
| 7 | IR barème (annual) | 0–40 000: 0 % · 40 001–60 000: 10 % · 60 001–80 000: 20 % · 80 001–100 000: 30 % · 100 001–180 000: 34 % · above: 37 % | CONFIRMED | CGI 2026 art. 73-I (as set by LF 60-24 for 2025; **not changed by LF 50-25 for 2026**). DGI edition 2026, copy: https://upsilon-consulting.com/documents/cgi-2026-maroc.pdf · official site https://www.tax.gov.ma |
| 8 | Frais professionnels | 35 % when gross taxable income ≤ 78 000 DH / year, else 25 %; never more than 35 000 DH / year; base excludes benefits in cash or kind | CONFIRMED | CGI 2026 art. 59-I-A |
| 9 | Deductible from taxable salary | employee CNSS (long and short term), AMO / prévoyance, retirement schemes (CIMR) | CONFIRMED | CGI 2026 art. 59-II, 59-III |
| 10 | Family reduction | **600 DH per dependent per year, cap 3 600 DH** (6 persons), for income from 2026-01-01 (was 500 / 3 000 in 2025). Dependents: spouse; own or legally fostered children up to 27 (no age limit if disabled) with income ≤ 40 000 DH. A change counts from the month after it. | CONFIRMED | CGI 2026 art. 74 · DGI Note circulaire n° 737 (LF 50-25), §II-1: https://upsilon-consulting.com/documents/note-circulaire-737-ldf-2026.pdf |
| 11 | CIMR (optional) | Deductible from taxable salary up to 50 % of net taxable salary; employer must withhold and pay it and keep the adhesion contract. **Contribution rates are set by each company's adhesion contract — not a national rate.** | Deductibility CONFIRMED · rates UNCONFIRMED (company data) | CGI art. 59-II-A, 28-III · Note circulaire 737 §II-2 |
| 12 | Prime d'ancienneté | 5 % after 2 years · 10 % after 5 · 15 % after 12 · 20 % after 20 · 25 % after 25. Base: salary, accessories and overtime premiums; excluded: family benefits, tips, year-end bonuses, profit shares, expense refunds. | CONFIRMED | Code du travail (loi 65-99) art. 350, 353: https://adala.justice.gov.ma/api/uploads/2024/04/30/code%20du%20travail-1714463246806.pdf |
| 13 | Overtime | +25 % between 6 h and 21 h · +50 % between 21 h and 6 h · raised to +50 % and +100 % on the weekly rest day. Computed on salary and accessories (not family benefits, tips, expense refunds). | CONFIRMED | Code du travail art. 201, 202 |
| 14 | Legal working time | 2 288 h / year or 44 h / week (non-agricultural) | CONFIRMED | Code du travail art. 184 |
| 15 | Monthly hours used in practice | 191 h / month | SECONDARY (practice; 2 288 / 12 = 190,67) | CLEISS page (SMIG "pour 191 heures") |
| 16 | SMIG (non-agricultural) | **17,92 DH / hour from 2026-01-01** (+5 % on 17,10) → 3 422,72 DH for 191 h | SECONDARY (press; Bulletin officiel not read) | décret n° 2.25.983, BO n° 7469 of 2025-12-29, as reported: https://fr.hespress.com/454613-salaire-minimum-lexecutif-acte-une-hausse-de-5-en-2026-dans-lagricole-et-le-non-agricole.html · https://fr.le360.ma/economie/voici-de-combien-vont-augmenter-le-smig-et-le-smag-au-maroc-en-2026_SHYRCHOG2NET3N524YQCDMNIQE/ |
| 17 | SMAG (agricultural) | 97,44 DH / day; start date reported as 2026-04-01 by most, "janvier" by one | UNCONFIRMED date · out of v1 | same · https://ecoactu.ma/2026-le-smag-grimpe-a-9744-dh-jour-a-compter-de-janvier/ |
| 18 | IR withholding and payment | Withheld by the employer on each payment; paid to the tax office **within the month following** the month of payment | CONFIRMED | CGI art. 156-I, 174-I |
| 19 | Annual salary declaration (état 9421) | **before 1 March** each year, for salaries paid the year before; 14 legal fields per person | CONFIRMED | CGI art. 79-I |
| 20 | Rounding (tax) | "sommes servant de base au calcul de l'impôt … arrondis à la dizaine de dirhams supérieure et le montant de chaque versement … au dirham supérieur" | Text CONFIRMED · **how it applies to a monthly payslip is UNCONFIRMED** | CGI art. 167 |
| 21 | Rounding (CNSS, payslip lines) | no rule found | UNCONFIRMED | — |
| 22 | Payslip mentions | The employer must hand a "bulletin de paye" at each payment; its mentions are fixed by arrêté n° 346-05 of 2005-02-09 (BO n° 5540). **The list itself was not read** (secondary sources disagree: 12 vs 17 mentions). | Obligation CONFIRMED · list UNCONFIRMED | Code du travail art. 370 and its footnote 57 |
| 23 | Livre de paie | Mandatory, may be kept by computer, kept at least 2 years | CONFIRMED | Code du travail art. 371–373 |
| 24 | Pay frequency | Workers ("ouvriers") at least twice a month, 16 days apart at most; employees at least monthly | CONFIRMED | Code du travail art. 363 |
| 25 | Paid leave | 1,5 working day per month of service after 6 months (2 days under 18) | CONFIRMED (out of v1) | Code du travail art. 231 |
| 26 | CNSS declaration and payment dates, 26-day monthly cap on declared days | reported by vendors only | UNCONFIRMED | https://gzlevel.com/declaration-cnss-damancom |
| 27 | Damancom e-BDS file layout | Vendor claim: fixed-width text, 260 characters per record, 7 record types, amounts in centimes, file `DS_<affiliation>_<AAAAMM>.txt`, `DSC_…` for a complementary one; a pre-filled file is downloaded first. **Official cahier des charges not found.** | UNCONFIRMED | https://pokutsoft.com/apps/l10n_ma_payroll_cnss_declaration/ · https://paie.beegma.com/declaration-cnss-damancom/ |
| 28 | État 9421 XML (Simpl-IR) | Vendor claim: "cahier des charges EDI DTS" version 5.1, root `TraitementEtSalaire`, uncompressed XML, **no XSD published**. Official document not found. | UNCONFIRMED | https://xmlsimpl.ma/simpl-ir-etat-9421 |
| 29 | Exempt allowances and their ceilings (IR and CNSS) | principle only: allowances that cover justified job expenses are exempt | Principle CONFIRMED (CGI art. 57-1°) · ceilings UNCONFIRMED | CGI art. 57 |
| 30 | Work-accident insurance | private insurer, rate per company | UNCONFIRMED (company data) | — |
| 31 | LF 2027 IR reform | presented 2026-10-23; press reports a five-year reform. Not law yet. | UNCONFIRMED | https://lematin.ma/economie/impot-sur-le-revenu-les-enjeux-expliques-par-mohammed-kadous/372381 |

### 2.2 How the engine applies them (the house rules, each a parameter)

All amounts are integer centimes. "Round" = to the centime, half away from zero (the rule already used for VAT).

1. `gross` = sum of gain lines, each rounded.
2. `cnss_base` = min(gross lines flagged in-CNSS-base, 6 000,00). `cnss_employee` = round(cnss_base × 4,48 %).
3. `amo_employee` = round(amo base × 2,26 %) — no ceiling.
4. `cimr_employee` = round(base × company rate), only when the person is a member and the company typed a rate.
5. `gross_taxable` = gross lines flagged in-IR-base.
6. `frais_pro` = round(min(rate × gross_taxable × 12, 35 000,00) ÷ 12), rate = 35 % when gross_taxable × 12 ≤ 78 000,00, else 25 %.
7. `net_taxable` (SNI) = gross_taxable − cnss_employee − amo_employee − cimr_employee − frais_pro.
8. `ir_annual` = barème(net_taxable × 12) = base × rate − fixed amount (0 · 4 000 · 10 000 · 18 000 · 22 000 · 27 400, derived from the brackets), minus min(600 × dependents, 3 600), floor 0.
9. `ir` = round(ir_annual ÷ 12).
10. `net` = gross − cnss_employee − amo_employee − cimr_employee − ir. `net_to_pay` = net − advances taken back + non-taxable refunds.
11. Employer lines, each rounded: CNSS 8,98 % (capped base), allocations familiales 6,40 %, AMO 4,11 %, TFP 1,60 %, CIMR employer.

Order for hourly and daily staff: base (days or hours × rate) → overtime on the base hourly rate → prime d'ancienneté on base + overtime (art. 353) → the rest.

Parameters with a default the accountant may change (§8): monthly method vs. art. 167 rounding; hours per day for a day worker's hourly rate (default 8); divisor for unpaid absence of monthly staff (default 26 days); half-days in CNSS declared days (default: two halves = one day, an odd half rounds up).

Checks that warn but do not block: hourly equivalent under the SMIG; more than 26 declared days; no CNSS number (already the red list of Pointage); negative net to pay (this one blocks).

---

## 3. Data model and lifecycle

### 3.1 What exists today (do not rebuild)

| Thing | Where | Used for payroll |
|---|---|---|
| `employees` | 0007, 0080, 0565 | identity, `worker_kind`, `pay_basis`, `day_rate_centimes` (not granted; view `employee_day_rates` behind `wages.view`), `id_number`, `cnss_number`, `hired_on`, `left_on`, `user_id` |
| `attendance_sheets` / `attendance_days` | 0080 | validated roll calls; corrections are reversal + correction rows (`attendance.day_correct`, PIN) |
| `timesheet_lines` | 0066 | validated minutes per employee and project |
| `app.attendance_month` | 0080 | per-worker days, half-days, overtime minutes over VALIDATED sheets — the counting rule to reuse |
| Permissions | 0012, 0036 | `employees.view/edit`, `wages.view/edit`; template role `rh` |
| Ledger | 0300–0302 | `app._ledger_post` (only writer), journals VT AC BQ CS ST OD AN (fixed list), `ledger_rule_defaults` / `ledger_account_rules` (account numbers are data), CGNC accounts 61711, 61712, 61741, 61742, 4432, 4441, 4443, 44525, 3431 already in the chart |
| PIN | `api/src/executor.ts` | `stepUp: true` on an op = PIN within 60 min, sliding |
| PDF | `api/src/pdf/render.ts`, `arabic.ts` | pdfkit, Helvetica + IBM Plex Sans Arabic, fixed file ids by HMAC |
| AI wall | 0098, 0112, 0903 | `permissions.connector_safe`, `app.is_connector()`, RH Drive tree closed to connectors; MCP / voice / text chat run an op allow-list |
| Company identifiers | 0024 `company_legal` | `cnss_number` (affiliation), `tax_id` (IF), ICE, RC |
| Sealed RIB | 0262 `bank_accounts` | pattern to copy for the employee's RIB (encrypted with the company file key, last 4 digits readable) |

Note: the construction pack hides Pointage. An atelier or a grossiste has **no roll call**. Payroll is a general app (never in the pack), so typed input must be a first-class path.

### 3.2 New tables (migrations 0950–0967; all `public`, owner `app_owner`)

Common rules for every table below: `company_id` + `UNIQUE (company_id, id)` + composite FKs; RLS ENABLED and FORCED; **`REVOKE ALL … FROM PUBLIC, app_user`** (no direct SELECT, the `bank_accounts` pattern) — every read and write goes through a `SECURITY DEFINER` function that checks the permission first; audit through `app.audit_row_masked` with every amount column masked.

| Table | Key columns | Notes |
|---|---|---|
| `legal_parameters` (global, no company) | `code`, `valid_from`, `valid_to`, `value jsonb`, `source_url`, `source_date`, `verified_by`, `verified_at` | One row per value per period; a new rate is a new row, never an update. Written only by a staff CLI. Readable by everyone (public facts). Seeded with §2.1 values, **unverified**. |
| `payroll_settings` (dated, per company) | `valid_from`, `monthly_hours` (191), `hours_per_day` (8), `absence_divisor_days` (26), `ir_rounding` ('centime' / 'art167'), `amo_solidarity_only` bool, `cimr_employee_bp`, `cimr_employer_bp` (NULL = no CIMR), `work_accident_bp` (NULL), `salary_bank_account_id` | Typed by owner / RH. CIMR and work-accident rates come from the company's own contracts. |
| `employee_pay_terms` (dated) | `employee_id`, `valid_from`, `pay_basis`, `base_monthly_centimes` / `day_rate_centimes` / `hourly_rate_centimes`, `time_source` ('attendance' / 'timesheets' / 'manual'), `seniority_start`, `cimr_member`, `contract_kind` | Source of truth for pay. Its writer keeps `employees.pay_basis` / `day_rate_centimes` in step so Pointage reads do not change. `hourly_cost_centimes` (management cost) is not touched. |
| `employee_pay_facts` (dated) | `employee_id`, `valid_from`, `dependents` (0–6+), `marital_status`, `address`, `pay_method` ('virement' / 'especes' / 'cheque'), `rib_enc`, `rib_key_id`, `rib_last4`, `rib_changed_at` | No names of family members. RIB sealed like 0262. |
| `pay_rubrics` (per company, seeded) | `code`, `label_fr`, `label_ar`, `kind` (gain / deduction / employer / info), `in_cnss_base`, `in_ir_base`, `in_seniority_base`, `ledger_key`, `system`, `active` | Taxability is data. v1 seed: base, days, hours, HS 25 / 50 / 100, congé payé, jour férié payé, ancienneté, prime imposable, CNSS, AMO, CIMR, IR, avance. Exempt allowances exist but ship inactive. |
| `salary_advances` | `employee_id`, `given_on`, `amount_centimes`, `paid_from` (cash register or bank account), `recover_mode` ('next' / 'fixed'), `recover_centimes`, `status` | Outstanding = given − taken back on posted payslips. |
| `pay_runs` | `year`, `month`, `kind` ('principal' / 'complementaire'), `status` ('brouillon' / 'verifie' / 'valide' / 'annule'), `number`, `prepared_by`, `checked_by`, `checked_at`, `posted_by`, `posted_at`, `ledger_entry_id`, `params_snapshot jsonb`, `client_event_id` | `UNIQUE (company_id, year, month) WHERE kind = 'principal' AND status <> 'annule'`. `params_snapshot` = the exact parameter rows used. |
| `pay_run_employees` | `run_id`, `employee_id`, `inputs jsonb`, `source jsonb`, `warnings jsonb`, `excluded_reason` | `inputs` = what the engine receives (terms, days, hours, overtime buckets, variables, dependents, advances to take back). `source` = ids and counts of the attendance days / timesheet lines read, so a later correction can be detected. |
| `payslips` | `run_id`, `employee_id`, `number`, `year`, totals (`gross`, `cnss_base`, `net_taxable`, `ir`, `net`, `net_to_pay`, `employer_total`), `days_declared`, `pay_method`, `file_id`, `status` ('valide' / 'annule') | Gap-free number per company and year, given at posting. Totals are stored, never recomputed. |
| `payslip_lines` | `payslip_id`, `rubric_code`, `label_fr`, `label_ar`, `base_centimes`, `rate_bp` or `quantity`, `gain_centimes`, `deduction_centimes`, `employer_centimes`, `position` | Labels copied at posting (a later rename does not change an old slip). |
| `pay_adjustments_due` | `employee_id`, `period`, `reason`, `source_day_id`, `delta jsonb`, `settled_run_id` | Written when attendance of a posted month is corrected; shown in the next run. |
| `pay_run_payments` | `run_id`, `kind` ('wages' / 'cnss' / 'ir' / 'cimr'), `method`, `bank_account_id` / `cash_register_id`, `amount_centimes`, `paid_on`, `ledger_entry_id` | Money leaving for a run. |
| `pay_declarations` | `kind` ('cnss_etat' / 'cnss_bds' / 'ir_month' / 'ir_9421' / 'virement' / 'livre_paie'), `period`, `file_id`, `sha256`, `params_snapshot`, `made_by`, `made_at`, `filed_on` | Every generated file is kept with its checksum. `filed_on` = the person says "I uploaded it". |
| `payroll_access_log` | `user_id`, `action`, `subject_type`, `subject_id`, `at` | Every read of a payslip, every PDF, every export. Append-only. Owner-only read. |

Immutability (triggers, for every role, `app_owner` included, error `immutable_row`): a run in `valide`; all `payslips` and `payslip_lines`; `pay_run_employees` once the run is `verifie` (going back to `brouillon` unfreezes it); `pay_declarations`, `payroll_access_log`, `legal_parameters` rows once verified.

### 3.3 The engine

`app._payroll_compute(p_inputs jsonb, p_params jsonb) RETURNS jsonb` — `IMMUTABLE`, reads no table, no clock. One employee's month in, payslip lines and totals out. Called only by the run functions. Not granted to `app_user`. The golden cases of §6 are its tests.

Why in the database: PROJECT.md fixes "official figures computed server-side", every other money rule already lives in plpgsql, and a pure function is the easiest thing to test and to review.

### 3.4 Run lifecycle

```
brouillon ──(compute, as often as wanted)──► brouillon
brouillon ──payroll.run_check──► verifie ──payroll.run_post (PIN)──► valide
verifie ──any input change──► brouillon
valide ──payroll.run_reverse (owner)──► annule        (only under conditions below)
```

| Step | Who | What happens |
|---|---|---|
| Open the month | `payroll.prepare` | Creates the run and one `pay_run_employees` row per active employee with pay terms. Reads time (§3.5). Lists people left out and why (no pay terms, `tache`, left before the month). |
| Fill and compute | `payroll.prepare` | RH types what Mosaid cannot know: paid-leave days, bonuses, overtime split, advances to take back. Compute stores a preview (lines per person) on the draft. |
| Check | `payroll.check` — not the preparer, unless owner (existing `app._owner_may_self_approve()` guard) | Blocking list must be empty: unvalidated sheets, missing CNSS number acknowledged, negative net, unverified parameter. Freezes inputs. The check screen highlights: RIB changed since last run, pay changed since last run, new people, people gone. |
| Post | `payroll.post` + **PIN** | In one transaction: recompute from the frozen inputs and compare with the preview (difference → refuse `stale_preview`); number the payslips; write `payslips` + lines; mark advances taken back; settle `pay_adjustments_due`; post the ledger entry (§4.5); status `valide`. PDFs are made after, on demand, at fixed file ids. |
| Pay | `payroll.pay` | Record wage payments per method; later CNSS and IR payments. |

Replay safety: every write takes a `clientEventId` (existing `client_events` pattern; new kinds `pay_run_open`, `pay_run_post`, `pay_run_reverse`, `pay_payment`, `salary_advance`).

Lock order: `pay_runs` row FOR UPDATE → employees (by id) → advances → ledger (`_ledger_post` takes its own share locks; payroll takes no lock after it — the ledger lock rule of 0300).

### 3.5 What reads attendance and timesheets

Per employee, `employee_pay_terms.time_source` decides:

| time_source | Default for | Read |
|---|---|---|
| `attendance` | `jour` workers of a company with the construction pack | `attendance_days` of **validated** sheets in the month, with the exact rule of `app.attendance_month`: live roll-call rows not reversed + correction rows; present = 1, demi = 0,5; `overtime_minutes` summed (all into the 25 % bucket by default — the roll call has no day / night flag; RH may move minutes to the 50 / 100 % buckets in the run). |
| `timesheets` | `heure` workers | `timesheet_lines` with `status = 'validated'` in the month: minutes ÷ 60. |
| `manual` | `mois` staff, and everyone in a company without Pointage | Nothing read. RH types days / hours / unpaid absence. |

Rules:
- Only one source per person per run — no adding attendance and timesheets together (same day could be in both).
- A sheet of the month still `brouillon` / `signe` → the people on it get a blocking warning. RH either validates the sheet or switches that person to `manual` for this run with a reason (logged).
- The run stores which rows it read (`source`). It does **not** lock attendance.

### 3.6 Corrections after posting

Nothing posted is ever edited.

| Case | Tool |
|---|---|
| Wrong run, caught early | `payroll.run_reverse` (owner only): allowed while no wage payment is recorded, no declaration of the run is marked filed, and the ledger month is open. Mirror ledger entry (`reverses_id`), payslips `annule` (numbers stay used, PDF stamped ANNULÉ), advances restored. Then a new principal run can be opened. |
| Wrong run, already paid or declared | A **regularisation line** in the next run ("Rappel" gain or "Trop-perçu" deduction), with the month it relates to. |
| Someone forgotten | A **complementary run** for the same month (same engine, own payslips, own ledger entry). |
| `attendance.day_correct` on a day of a posted month | The correction is allowed as today (attendance is its own truth). A trigger writes a `pay_adjustments_due` row with the day delta; the next run shows it and proposes the regularisation line. Never silent. |
| A legal rate was wrong | New `legal_parameters` row; affected runs get regularisation lines. Old payslips keep their `params_snapshot`. |

---

## 4. Outputs

### 4.1 Bulletin de paie (PDF)

- New renderer `api/src/pdf/payslip.ts` on the existing pdfkit path. **One bilingual A4 page**: French labels with the Arabic label beside each (from `payslip_lines.label_fr / label_ar`), Arabic through `arabic.ts`, Western digits, amounts "1 234,56" + "DH". One document for everyone is simpler and safer than two versions.
- Header: company (name, address, CNSS affiliation, ICE, IF), employee (name, CIN, CNSS number, job, hire date), period, payslip number. Body: lines (base, rate / quantity, gain, deduction), totals, net to pay in large type, pay method, days and hours worked, employer contributions block, leave days typed. Footer: "à conserver sans limitation de durée" style mentions **only once the arrêté 346-05 list is read** (§2.1 #22).
- For people who read little: a top strip with three big items — calendar icon + days worked, hand icon + advance taken back, banknote icon + **net to pay**.
- Every figure is read from `payslips` / `payslip_lines`. The renderer formats, it never computes.
- File: encrypted Drive file (kind `drive`) in a locked system folder `RH / Bulletins de paie / AAAA-MM`, file id = HMAC(run, payslip, layout version) like a posted invoice, made once. Draft preview PDFs carry "BROUILLON — sans valeur", have no number and are not stored.
- Own payslip: op `payslips.mine` (the employee linked by `employees.user_id`, personal login only, never a shop phone). Most workers have no login: the normal path is RH printing the run in one PDF.

### 4.2 CNSS

- **Now (block C9):** "État CNSS du mois" — XLSX with live formulas (house rule) + PDF: per person CNSS number, name, CIN, declared days, real salary, capped salary; totals per contribution and the amount to pay; a separate sheet "Entrants" (no CNSS number or hired in the month) and "Sortants". Enough to type the BDS on Damancom by hand.
- **Later (block C10, blocked):** read the pre-filled file from Damancom, match by CNSS number, write the e-BDS file. Starts only when the official "cahier des charges e-BDS" is in `docs/` — do not build from vendor descriptions. Golden test = a file accepted by Damancom's own checker for the pilot company.

### 4.3 IR

- **Now (C9):** monthly IR withheld, the due date (end of the following month, CGI art. 174), a per-person table.
- **Later (C11, blocked):** état 9421 XML for Simpl-IR. Needs the DGI "cahier des charges EDI" (no XSD is published, so the test is an upload accepted in draft by Simpl-IR). The data is already complete: `payslips` carries the 14 fields of CGI art. 79. First real need: before 2028-03-01 for 2027 salaries, so this is not on the critical path. Fallback at any time: XLSX with the art. 79 columns.

### 4.4 Paying people

- **Transfer list:** XLSX + CSV (name, RIB 24 digits, amount, label "Salaire MM/AAAA") and a PDF "ordre de virement" for the bank, one per company bank account. No bank-specific file format in v1 (each bank has its own; none verified). RIB is unsealed only inside this export, for a `payroll.pay` holder, and the export is logged. Rows whose RIB changed since the last paid run are flagged.
- **Cash sheet:** "État de paie espèces" PDF: photo, name, net to pay, signature / fingerprint box. This is what a chantier or an atelier actually uses.
- **Livre de paie:** XLSX + PDF per run (art. 371–372 allow a computer-kept book), one row per person, one column per rubric.

### 4.5 Ledger

One **aggregated** entry per run — no employee name, no per-person line. Journal `OD` (the journal list is a fixed CHECK; no new journal), `origin = 'auto'`, `source_type = 'pay_run'`, `source_event = 'post'`, `entry_date` = last day of the pay month, `p_late = 'refuse'` (a locked month refuses the posting: the run cannot be posted, the person is told to reopen or use a later date — never slide silently).

New rule keys in `ledger_rule_defaults` (account numbers stay data; all defaults [Verify] with the accountant, §8):

| Key | Default | Side at posting |
|---|---|---|
| `payroll_wages` | 61711 Appointements et salaires | Dr gross wages (base, days, hours, overtime, ancienneté) |
| `payroll_bonuses` | 61712 Primes et gratifications | Dr bonuses |
| `payroll_allowances` | 61713 Indemnités et avantages divers | Dr allowances (when enabled) |
| `payroll_social_employer` | 61741 Cotisations de sécurité sociale | Dr employer CNSS + allocations familiales + AMO |
| `payroll_tfp` | **UNCONFIRMED** (candidates 61741 or 61678) | Dr taxe de formation professionnelle |
| `payroll_retirement_employer` | 61742 Cotisations aux caisses de retraite | Dr CIMR employer |
| `payroll_net` | 4432 Rémunérations dues au personnel | Cr net to pay |
| `payroll_cnss` | 4441 CNSS | Cr employee + employer CNSS, AF, AMO, TFP |
| `payroll_retirement` | 4443 Caisses de retraite | Cr CIMR both shares |
| `payroll_ir` | 44525 Etat, PTS et PSN | Cr IR withheld |
| `payroll_advances` | 3431 Avances et acomptes au personnel | Cr advances taken back (Dr when an advance is given) |

Payments: wages Dr 4432 / Cr bank or cash; CNSS Dr 4441 / Cr bank; IR Dr 44525 / Cr bank; advance given Dr 3431 / Cr cash or bank. **Cash is a control account** (`app._ledger_is_control`): a cash wage payment or a cash advance must go through the existing cash-movement writer with a new kind, never post to 5161 directly, or `app.ledger_checks` will report a gap. Bank payments post directly and are matched to statements later.

Ledger off (`ledger_settings.live = false`): payroll works the same; nothing posts (`_ledger_skip`, reason `before_start`).

Checks added to `app.ledger_checks`: balance of 4432 = posted payslips not yet paid; 3431 = advances outstanding.

Not in v1: splitting 6171 by `project_id` from attendance (block C13, later).

---

## 5. Security

### 5.1 Who sees pay

New permission codes (all `shop_safe = false`, `connector_safe = false`):

| Code | Lets you | Requires |
|---|---|---|
| `payroll.view` | read runs, payslips, livre de paie | `wages.view` |
| `payroll.prepare` | pay terms, pay facts, advances, open / fill / compute a run | `payroll.view`, `employees.edit`, `wages.edit` |
| `payroll.check` | check a run | `payroll.view` |
| `payroll.post` | post a run (PIN) | `payroll.view` |
| `payroll.pay` | transfer list (with RIB), record payments | `payroll.view` |
| `payroll.declare` | CNSS and IR files | `payroll.view` |

Templates: **owner** all. **rh**: view, prepare, declare, pay. **Everyone else none** — including `admin` (which holds `wages.*` today), `finance` and `comptable_lecture`. Existing companies: owners only until the owner ticks (rule of 0012). `payroll.check` and `payroll.post` are ticked by the owner on purpose (in a small company the owner checks and posts).

Reversal of a posted run: owner only (role flag, not a code).

Company switch `companies.payroll_enabled` (off by default, owner turns it on): while off, every `payroll.*` op answers 403 and the app tile is hidden. BOARD.md says "payroll only when a pilot company needs it".

The ledger shows only the aggregated entry, so `ledger.view` holders (finance, external accountant) see totals, never a person's pay. In a company with one employee the total *is* the pay — accepted, noted for the owner on the switch screen.

### 5.2 Payroll data NEVER goes to an AI model — decided rule

Applies to chat, voice, connectors (MCP), inbox reader, finance agent, notice reader, any future model call. Three locks, each tested:

1. **Database, connectors:** all `payroll.*` codes `connector_safe = false`, so `app.has_permission` is false on a connector device. Each payroll definer function also starts with `IF app.is_connector() THEN RAISE 'forbidden_role'`.
2. **Database, AI running on a web session:** voice and text chat use the caller's own web session (not a connector device), so lock 1 does not cover them. New: the tool runner (`api/src/mcp/run.ts`, used by MCP, voice and text chat) sets a transaction setting `app.ai_channel = '1'`; a helper `app._payroll_wall()` (called first in every payroll function) refuses when it is set or when `app.is_connector()`. The builder must confirm every AI path goes through `run.ts`; any that does not gets the same setting.
3. **API allow-list:** a contract constant `PAYROLL_OP_PREFIXES` (`payroll.`, `payslips.`, `pay_runs.`, `salary_advances.`) and a test that fails if any such op appears in `TOOL_OPS`, `READ_TOOL_OPS`, `DRAFT_TOOL_OPS`, `VOICE_TOOLS`, `MCP_INTERNAL_OPS`, the text-chat tool list, the finance worker or the inbox worker.

Also:
- Payslip, declaration and transfer files live in the RH Drive tree, already closed to connectors (0903). They are stored as encrypted `drive` files and never enter the inbox or any reader queue; `app._payroll_wall()` guards the file-key function for these folders.
- No chatter thread on runs or payslips (chatter can be read by tools). No payroll figure in notices, e-mails, or search results (`rechercher`).
- `DROP_RE` in `tools-read.ts` already drops `wage|salar|…`; keep it, do not rely on it.
- No spoken payslip: text-to-speech of an amount would send pay to a speech provider. v1 = pictures and big digits only.
- Lists exported for the accountant (`api/src/export`) stay aggregated for payroll.
- Dev rule for agents: tests use invented people; no real payslip in a prompt, a fixture or a bug report.

### 5.3 Audit

- Row audit on every payroll table through `app.audit_row_masked` (amounts, RIB, dependents masked — same idea as 0263 for `employees`).
- `payroll_access_log`: one row per payslip read, PDF made, export made, RIB unsealed. Owner-only.
- Every run keeps who prepared, checked, posted, when; `params_snapshot` says which legal rows were used.
- Generated files keep a SHA-256.

### 5.4 PIN

Per the standing rule (PIN only on rare high-stakes actions, one PIN lasts 60 min sliding):

- `stepUp: true` on **`payroll.run_post` only**.
- No PIN on prepare, compute, check, advances, payments, PDFs, exports.
- Open point for Ali: `payroll.run_reverse` undoes a posting (owner-only, rare). Recommended: PIN there too, as the same act in reverse. Default in this plan if not decided: **PIN on post and on reverse, nowhere else.**
- Changing an employee's RIB does not ask for a PIN; instead the change is flagged on the check screen and on the transfer list. That stops the "change the RIB, then export" trick without annoying anyone.

---

## 6. Golden test cases

Hand-computed with §2.1 values and §2.2 rules (monthly method, centime rounding half away from zero). These are the engine's tests; the accountant signs them before go-live (and they are redone with 2027 rates). Arithmetic re-checked by script on 2026-11-30; no dependents unless said.

Formulas: CNSS = 4,48 % × min(gross, 6 000). AMO = 2,26 % × gross. FP = frais professionnels. SNI = gross − CNSS − AMO − FP. IR = (barème(SNI × 12) − family) ÷ 12. Net = gross − CNSS − AMO − IR. Employer = CNSS 8,98 % (capped) + AF 6,40 % + AMO 4,11 % + TFP 1,60 %.

**G1 — SMIG worker, monthly.** 191 h × 17,92 = **3 422,72**.
CNSS 3 422,72 × 4,48 % = 153,337… → 153,34. AMO × 2,26 % = 77,353… → 77,35. FP 35 % = 1 197,952 → 1 197,95.
SNI = 3 422,72 − 153,34 − 77,35 − 1 197,95 = 1 994,08 → × 12 = 23 928,96 ≤ 40 000 → IR 0,00.
**Net 3 192,03.** Employer 307,36 + 219,05 + 140,67 + 54,76 = **721,84**.

**G2 — 5 000,00 monthly.**
CNSS 224,00. AMO 113,00. FP 35 % = 1 750,00. SNI = 2 913,00 → 34 956,00 / year → IR 0,00.
**Net 4 663,00.** Employer 449,00 + 320,00 + 205,50 + 80,00 = **1 054,50**.

**G3 — frais-pro threshold, exactly 6 500,00** (× 12 = 78 000 → still 35 %).
CNSS 6 000 × 4,48 % = 268,80 (ceiling). AMO 146,90. FP 35 % = 2 275,00.
SNI = 6 500 − 268,80 − 146,90 − 2 275,00 = 3 809,30 → 45 711,60 / year. IR = 45 711,60 × 10 % − 4 000 = 571,16 → ÷ 12 = 47,596… → 47,60.
**Net 6 036,70.** Employer 538,80 + 416,00 + 267,15 + 104,00 = **1 325,95**.

**G4 — one dirham over the threshold, 6 501,00** (× 12 = 78 012 → 25 %).
CNSS 268,80. AMO 146,9226 → 146,92. FP 25 % = 1 625,25.
SNI = 4 460,03 → 53 520,36 / year. IR = 5 352,036 − 4 000 = 1 352,036 → ÷ 12 = 112,669… → 112,67.
**Net 5 972,61** (lower than G3: the legal threshold effect — the test proves we apply the text, not a smoothed rule). Employer 538,80 + 416,06 + 267,19 + 104,02 = **1 326,07**.

**G5 — family reduction larger than the tax: 6 500,00, 2 dependents.**
As G3: annual IR 571,16 − 2 × 600 = negative → **IR 0,00**. **Net 6 084,30.** Employer 1 325,95.

**G6 — 8 000,00, married + 2 children (3 dependents).**
CNSS 268,80. AMO 180,80. FP 25 % = 2 000,00. SNI = 5 550,40 → 66 604,80 / year.
IR = 66 604,80 × 20 % − 10 000 = 3 320,96; − 1 800 = 1 520,96 → ÷ 12 = 126,746… → 126,75.
**Net 7 423,65.** Employer 538,80 + 512,00 + 328,80 + 128,00 = **1 507,60**.

**G7 — 30 % bracket: 11 000,00.**
CNSS 268,80. AMO 248,60. FP 25 % = 2 750,00 (33 000 / year, under the cap). SNI = 7 732,60 → 92 791,20 / year.
IR = 92 791,20 × 30 % − 18 000 = 9 837,36 → ÷ 12 = 819,78.
**Net 9 662,82.** Employer 538,80 + 704,00 + 452,10 + 176,00 = **1 870,90**.

**G8 — seniority + frais-pro cap: base 15 000,00, 6 years (10 %), 2 dependents.**
Ancienneté 1 500,00 → gross 16 500,00. CNSS 268,80. AMO 372,90. FP: 25 % × 16 500 × 12 = 49 500 > 35 000 → 35 000 ÷ 12 = 2 916,67.
SNI = 16 500 − 268,80 − 372,90 − 2 916,67 = 12 941,63 → 155 299,56 / year.
IR = 155 299,56 × 34 % − 22 000 = 30 801,8504; − 1 200 = 29 601,8504 → ÷ 12 = 2 466,82.
**Net 13 391,48.** Employer 538,80 + 1 056,00 + 678,15 + 264,00 = **2 536,95**.

**G9 — top bracket, family cap: 40 000,00, 7 dependents (capped at 6 → 3 600).**
CNSS 268,80. AMO 904,00. FP 2 916,67. SNI = 35 910,53 → 430 926,36 / year.
IR = 430 926,36 × 37 % − 27 400 = 132 042,7532; − 3 600 = 128 442,7532 → ÷ 12 = 10 703,56.
**Net 28 123,64.** Employer 538,80 + 2 560,00 + 1 644,00 + 640,00 = **5 382,80**.

**G10 — day worker (BTP): 150,00 / day, 22 full days + 2 half-days, 8 h overtime at 25 %, advance 500,00.**
Days = 22 + 2 × 0,5 = 23 → 3 450,00. Hourly rate = 150 ÷ 8 = 18,75 (above SMIG 17,92). Overtime 8 × 18,75 × 1,25 = 187,50. Gross **3 637,50**.
CNSS 162,96. AMO 82,2075 → 82,21. FP 35 % = 1 273,125 → 1 273,13. SNI = 2 119,20 → 25 430,40 / year → IR 0,00.
Net 3 392,33. Advance taken back 500,00 → **net to pay 2 892,33**. CNSS days declared 23.
Employer 326,65 + 232,80 + 149,50 + 58,20 = **767,15**.

**G11 — hourly worker: 20,00 / h, 191 h, 10 h at +25 %, 4 h at +50 %, 3 years (5 %), 1 dependent.**
Base 3 820,00. HS25 = 10 × 20 × 1,25 = 250,00. HS50 = 4 × 20 × 1,5 = 120,00. Sub-total 4 190,00. Ancienneté 5 % × 4 190,00 = 209,50 (art. 353: overtime premiums are in the base). Gross **4 399,50**.
CNSS 197,0976 → 197,10. AMO 99,4287 → 99,43. FP 35 % = 1 539,825 → 1 539,83. SNI = 2 563,14 → 30 757,68 / year → IR 0,00.
**Net 4 102,97.** Employer 395,08 + 281,57 + 180,82 + 70,39 = **927,86**.

**G12 — monthly staff with unpaid absence: 7 800,00, 3 days unpaid (divisor 26), 1 dependent.**
Absence 7 800 ÷ 26 × 3 = 900,00 → gross **6 900,00** (× 12 = 82 800 → 25 %).
CNSS 268,80. AMO 155,94. FP 1 725,00. SNI = 4 750,26 → 57 003,12 / year.
IR = 5 700,312 − 4 000 = 1 700,312; − 600 = 1 100,312 → ÷ 12 = 91,692… → 91,69.
**Net 6 383,57.** Employer 538,80 + 441,60 + 283,59 + 110,40 = **1 374,39**. CNSS days declared 23.

Run-level tests to add (not payslips): preview ≠ recompute → `stale_preview`; unverified parameter → `rate_unverified`; ledger entry balanced and equal to the sum of payslips; reversal mirrors it exactly; a day corrected after posting creates one `pay_adjustments_due`; every payroll op refused on a connector and under `app.ai_channel`.

Deliver the cases also as a workbook with live formulas (house rule for Excel) for the accountant to tick.

---

## 7. Build split

Sizes: **S** ≈ 1 day, **M** ≈ 2–3 days, **L** ≈ 4–5 days of one builder, review not included. Migration range **0950–0979**; 0968–0979 kept free for review fixes.

| Block | What | Migrations | Size | Depends on | MONEY review |
|---|---|---|---|---|---|
| **C1** Foundations | 6 permission codes + templates, `payroll_enabled` switch, `legal_parameters` + seed (unverified) + staff CLI to verify, `app._payroll_wall()`, `app.ai_channel` set in the tool runner, the allow-list test | 0950–0951 | M | — | No. **SECURITY review** (AI wall) |
| **C2** Pay profile | `payroll_settings`, `employee_pay_terms`, `employee_pay_facts` (sealed RIB), `pay_rubrics` seed FR + AR; ops; a "Paie" tab in Employés (phone-first) | 0952–0954 | M | C1 | No. SECURITY review (RIB, RLS) |
| **C3** Engine | `app._payroll_compute` + golden tests G1–G12 + the workbook | 0955 | L | C1 (params shape only) | **YES** |
| **C4** Runs | `pay_runs`, `pay_run_employees`, open / fill / compute / check, reads of attendance / timesheets / manual, warnings | 0956–0958 | L | C2, C3 | **YES** |
| **C5** Run screens | web: month list, run wizard, per-person card, warnings, check screen with the "changed since last month" flags; FR + AR RTL, 375 px | — | M | C4 (can start on fixtures with C2) | No (shows stored figures). QA pass |
| **C6** Posting | `payslips`, `payslip_lines`, numbering, post (PIN), reverse, ledger rule keys + entry, `ledger_checks` additions | 0959–0961 | M | C4 | **YES** |
| **C7** Payslip PDF | bilingual renderer, Drive filing in RH, run print-all, livre de paie, `payslips.mine` screen, access log | 0962 | M | C6 | Light (prints stored figures). SECURITY review (files, own-slip rule) |
| **C8** Advances and payments | `salary_advances`, `pay_run_payments`, cash through the cash-movement writer, transfer list, cash sheet | 0963–0964 | M | C6 | **YES** |
| **C9** Monthly declarations | état CNSS (XLSX live formulas + PDF), IR monthly figure and due dates, `pay_declarations` | 0965 | S–M | C6 | **YES** (figures filed with the state) |
| **C10** Damancom e-BDS | pre-filled file in, BDS file out | 0966 | M | C9 + **official spec** | **YES** — BLOCKED until the spec is in `docs/` |
| **C11** État 9421 XML | yearly XML for Simpl-IR | none expected (0968+ if needed) | M | C6 + **official spec** | **YES** — BLOCKED; not needed before early 2028 |
| **C12** After-posting fixes | `pay_adjustments_due` from `attendance.day_correct`, regularisation lines, complementary run | 0967 | S–M | C6 | **YES** |
| **C13** Project split (later) | 6171 lines tagged by `project_id` from attendance | later range | S | C6 | YES |

Order: **C1 → (C2 ∥ C3) → C4 → (C5 ∥ C6) → (C7 ∥ C8) → C9 → C12**; C10 / C11 when their specs arrive. Never two builders on the same file: C2 and C3 touch different migrations; C5 is web only; C7 (api/src/pdf) and C8 (db + registry) do not overlap.

Per block, done-when: migration applies on a copy of prod data; db tests green; contract op tests green; `tsc` clean; for MONEY blocks a different agent (Fable) reviews before merge; nothing merged without CI (GitHub workflow rule).

Release-bar note: payroll stays behind `payroll_enabled = false` for every company until the accountant has ticked the parameters and the golden workbook. It can merge without touching the R1–R6 frozen version's behaviour.

Monthly cost: **none new** (no new service, no new package; pdfkit and the XLSX writer are already in the API).

---

## 8. Questions for the company's accountant

Rates and bases
1. Confirm the 2026 CNSS / AMO / TFP rates and the 6 000 DH ceiling (§2.1 #1–6) from a current CNSS document. Does the company pay AMO at 4,11 % or only the 1,85 % solidarity part?
2. When LF 2027 is published: the new IR barème, family reduction and frais professionnels for January 2027 payslips.
3. Which elements are in the CNSS base but not the IR base, or the reverse? Which allowances does the company pay (transport, panier, représentation, salissure, outillage) and what ceilings apply for IR and for CNSS?
4. CIMR: is the company a member? Employee and employer rates from the adhesion contract, and on which base.
5. Work-accident insurance: rate and base; shown on the payslip or only in the books?

Calculation choices
6. Rounding: do you apply CGI art. 167 on each payslip (taxable base to the upper ten dirhams, IR to the upper dirham), only on the monthly payment, or not at all? How do you round CNSS lines?
7. Monthly IR: is "annualise the month × 12, divide the tax by 12" acceptable for everyone, including day workers with uneven months? Do you do a year-end regularisation?
8. Unpaid absence for monthly staff: divide by 26 days, 30 days, or 191 hours?
9. Day workers: hours per day to get the hourly rate for overtime (8?). Is the day rate "all in" (rest day and holidays included) or are paid holidays added?
10. Order of prime d'ancienneté and overtime: seniority on base + overtime (our reading of art. 353) — and is overtime computed on a rate that already includes seniority (art. 202)?
11. Seniority date: hire date always, or adjusted for breaks? Does the step change on the anniversary month or the month after?
12. Declared CNSS days: how do you count half-days? Cap at 26?
13. Workers must be paid twice a month (art. 363). Is "advance mid-month + one monthly payslip" acceptable, or do you want two payslips?
14. Day labourers taken for a few days: full payroll (CNSS + barème) or anything else? Any use of the 30 % withholding (art. 58-II-C) in practice?

Documents and filings
15. The exact mandatory mentions of the bulletin de paie (arrêté 346-05) and of the livre de paie (arrêté 347-05). A sample payslip you consider perfect.
16. Is a bilingual French / Arabic payslip on one page acceptable to the inspection du travail and to banks?
17. The official Damancom "cahier des charges e-BDS" (and one real pre-filled file + one accepted BDS file from a client, anonymised). The CNSS declaration and payment dates.
18. The official DGI "cahier des charges EDI" for the état 9421 and one accepted XML file (anonymised).
19. Which bank file formats do your clients use for mass salary transfers?
20. How long to keep payslips and pay books in practice (the Code du travail says 2 years minimum for the livre de paie)?

Books
21. Accounts: confirm 61711 / 61712 / 61713, 61741 (CNSS + AF + AMO together or split with 61744?), TFP account, 61742, 4432, 4441, 4443, 44525, 3431. One aggregated OD entry per run dated the last day of the month — acceptable?
22. Wages of one month paid the next month: any accrual you want beyond the 4432 balance?
23. Gérant / associé pay (61715, 6177): same run or kept out?

---

## 9. Questions only Ali can answer

1. PIN on reversing a posted run too (recommended), or strictly on posting only?
2. Which plan tier includes payroll (atelier / pro / marches)?
3. Who gets the official Damancom and Simpl-IR specifications — Ali through the accountant, or the pilot company's own accountant?
4. Is the pilot (Mon Atelier) on CIMR, and does it have Pointage or will it type days by hand?
5. Staff CLI "verify a legal parameter": who is allowed to run it, and is the accountant's written tick kept in `docs/`?
6. OK that `admin`, `finance` and the external accountant get **no** payroll right by default?

---

## 10. Sources

| Source | What was read | Link |
|---|---|---|
| Code général des impôts, édition 2026 (DGI) | art. 57, 58, 59, 73, 74, 79, 156, 167, 174 | copy: https://upsilon-consulting.com/documents/cgi-2026-maroc.pdf · official: https://www.tax.gov.ma |
| DGI Note circulaire n° 737 (LF n° 50-25 pour 2026), PDF dated 2026-02-27 | §II-1 family reduction, §II-2 CIMR | copy: https://upsilon-consulting.com/documents/note-circulaire-737-ldf-2026.pdf |
| Code du travail, loi n° 65-99 (Ministère de la Justice) | art. 184, 201, 202, 231, 350–353, 363, 370–373, 385, 387 | https://adala.justice.gov.ma/api/uploads/2024/04/30/code%20du%20travail-1714463246806.pdf |
| CLEISS (French state liaison body), "Les cotisations au Maroc", rates at 2024-01-01 | CNSS, AMO, TFP table, ceiling | https://www.cleiss.fr/docs/cotisations/maroc.html |
| CNSS | not readable by an automated client (request rejected) | https://www.cnss.ma/fr/content/taux-de-cotisation |
| Press on SMIG / SMAG 2026 | 17,92 DH / h, 97,44 DH / day, décret 2.25.983 | hespress, le360, ecoactu links in §2.1 |
| Vendor pages (unofficial) | Damancom file, état 9421 XML | pokutsoft, beegma, gzlevel, xmlsimpl links in §2.1 |

The two CGI / circular copies are the DGI's own PDFs hosted on a consulting firm's site; the builder of C1 must re-check each seeded value against tax.gov.ma and record the official URL in `legal_parameters.source_url`.
