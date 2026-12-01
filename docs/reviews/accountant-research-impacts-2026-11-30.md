# Gemini research (44 answers) → what changes in Mosaid (2026-11-30)

Source: Ali's Gemini report "Dossier préparatoire de validation fiscale, sociale et paiements" (A1–E5 + annexes).
**2026-12-01, Ali: "the research is the answer".** There is no separate accountant review: this research IS the
answer. "Law" items are changed (most shipped in #224); the "choice" items in section 2 are DECIDED as the Mosaid
default written there; "OK" items are already how Mosaid works. Build work these decisions create: section 6. Rates: see payroll-rates-check-2026-11-30.md (all match).

## 1. Law says so → change now (lead decision)
| # | Point | Today in Mosaid | Change | Where |
|---|---|---|---|---|
| D1 / E4 | Hourly non-agricultural workers: 191 h = 26 days (Code du travail art. 238). Dividing by 8 (24 days) or counting distinct dates (21–22) under-declares CNSS days | C4: hourly on timesheets → distinct validated days; engine fallback hours ÷ 8 | days_declared = min(26, round(hours × 26 / 191)); rounding mode a setting (nearest by default, "up" possible — accountant picks) | engine 0955 fallback + C4 fill (new migration) |
| D6 | Overtime hourly rate = (base + fixed salary accessories) / 191 (art. 202); base only is an offence (art. 203) | engine: base-based rate | rubric flag "inclus base HS (art. 202)"; engine adds flagged fixed primes to the overtime base (excluding family allowances, tips, expense refunds, and seniority per C10 order) | C2 rubrics + engine |
| C9 | Day/hourly workers get paid public holidays (art. 217–220) when conditions are met; worked holiday = 200 % (art. 224/226) | C5 lets RH type paid holiday days | keep; add the art. 219 eligibility hint (worked the day before or ≥ 13 days in the previous month) as a warning | C5/C4 warning |
| E5 | A worked public holiday is ONE declared CNSS day; the +100 % adds money, never a day | check | test that the holiday majoration never adds a declared day | engine test |
| D7 | Never truncate a payslip line; IR never rounded down | engine has line_rounding "down" | remove "down" (keep half-away / up); IR keeps its own switch | engine |
| C15 | Payslip must show the 12 mentions of arrêté 346-05 (incl. CNSS affiliation n°, employee CNSS n°, category, hire date, paid hours/days, OT rate and hours, primes, benefits in kind, gross, each deduction, net, payment date) | C7 not built yet | C7 brief: all 12 mentions, test per mention | C7 |
| C20 | Keep payslips and pay book ≥ 10 years (loi 9-88 art. 22, CGI 211) | — | C7: retention 10 years, no purge before | C7 |
| B5 | One ledger 5141 sub-account and one bank journal PER bank account (loi 9-88, CGNC) | ledger: one bank account per company | ledger change: one 5141x per bank account (affects cheques B10 and bank matching) | ledger (new item, MONEY) |
| B1 | LCN: zone 3 = the drawer = the supplier (small font); zone 14 left blank for the supplier's signature; client signs acceptance (10) and order (17) | cheque spec unconfirmed | cheques B3 print template follows this | Astra B3 |

## 2. Choices: DECIDED 2026-12-01 = the Mosaid default below
| # | Choice | Decided (Mosaid default) |
|---|---|---|
| A1 | Payment moved from invoice A to B after a VAT return | Option 2: regularise at the release date, period closed stays frozen, A and B never both "paid" (fixes the overlap of issue #188) |
| B2 | Loi 69-21 payment date of an LCN / post-dated cheque | date of the effective bank debit (needs the cheque ↔ bank line link, B10) |
| B3 | Issued cheque not yet cashed | 51419 "chèques émis non encaissés" then 5141 at the debit (gives the 69-21 date) — or direct 5141 |
| B4 | Cheques to non-suppliers | guided category → CGNC account (salaires 4432, CNSS 4441, IR 44525…) |
| B6 | Rejection reasons | cheque list of BAM circular 5/G/97 + common LCN reasons + "Autre" |
| B8 | Transfer order on letterhead | keep the A4 letter; e-banking files in C19 |
| C6 | IR rounding | centime on the payslip, art. 167 rounding on the monthly SIMPL-IR payment (= engine default "centime") |
| C7 | Monthly IR method | cumulative month-to-date + automatic regularisation (December and on leaving) — engine today: month × 12 ÷ 12 → NEW engine work if chosen |
| C8 / E3 | Unpaid absence; joining/leaving mid-month | 26 days for days, 191 h for hours; partial month prorated × min(26, working days) / 26 (C4 today only blocks until acknowledged) |
| C10 | Overtime vs seniority order | overtime first, then seniority on base + accessories + overtime (= engine default) ✅ |
| C11 / D5 | Seniority date and month of change | a "date de référence ancienneté" separate from hire date; new rate for the whole anniversary month (= engine default) |
| C12 / E1 | Half days at CNSS | 2 half days = 1 day (or hours × 26 / 191), capped 26 |
| C13 | Bi-monthly pay of workers | mid-month advance (3431) with a signed receipt + one monthly payslip (= spec, C8) |
| C14 | Short-term day labourers | full payroll (CNSS + barème); a separate "occasionnels 30 %" flow only for outside individuals (later) |
| C16 | Bilingual one-page payslip | allowed in practice if all 12 mentions are readable |
| C19 | Salary bank files | SIMT type 34 + configurable CSV (C8) |
| C21 | Accounts | 61741 for CNSS/AMO + 61744 for family allowances; TFP account (61741/6176 or 6167) to pick; one OD per run (= C6) |
| C22 | Wages paid next month | no extra accrual beyond 4432 ✅ |
| C23 | Gérant pay | same payroll, confidential profile on 61715, "assujetti CNSS" switch |
| D2 | Article 114 | default AMO 4.11 % / 2.26 %; per-company "art. 114 (1.85 % only)" switch (exists) until 1 Feb 2027 + transition; private health insurance employee share = deductible line |
| D3 | CIMR | Al Kamil base = taxable gross; Al Mounassib = part above 6,000 DH; 50 % cap on net taxable before CIMR |
| D4 | Expense refunds vs exempt allowances | refunds with receipts after the net (or out of payroll); flat exempt allowances in the gross with CNSS/IR ceilings (→ listElementsExonere of 9421) |
| E2 | Day worker on timesheets | "daily presence" mode (1 line = 1 day, 0.5 for half days, extra hours as overtime) — C4 refuses it today until the accountant picks |

## 3. Already right ✅
C1 rates and the art. 114 switch, C5 (work-accident insurance not on the payslip), C10 order, D5 anniversary month, C22, C13 structure, the 2026 rates table.

## 4. Still missing (the accountant or the authorities must provide)
B7 Arabic amount-in-words list (send it with the questions); C17 Damancom e-BDS spec + sample files (from the company's Damancom account); C18 état 9421 EDI package + an accepted XML (from SIMPL-IR); the full text of arrêté 1314-25 (CNSS exempt ceilings); LF 2027 once published (late Dec 2026).

## 5. Dated reminders
- Late December 2026: load the 2027 payroll rows as soon as the LF 2027 is in the BO (PLF 60-26: 0 % band to 60,000, frais professionnels 45 % with the 35,000 cap). Until then January 2027 runs refuse with parameter_missing.
- 1 February 2027: loi 54-23 (AMO) in force — review the art. 114 switch.

## 6. Build work created by the decisions (not started; 2026-12-01)
| Area | Work | Size | Notes |
|---|---|---|---|
| Payroll engine | C7 cumulative month-to-date IR + automatic regularisation (December and on leaving) | L | engine today: month × 12 ÷ 12. MONEY review |
| Payroll engine/C4 | C8/E3 proration × min(26, working days)/26 for joining/leaving mid-month; unpaid absence on 26 days / 191 h | M | C4 today only blocks until acknowledged |
| Payroll C4 | E2 "daily presence" mode (1 line = 1 day, 0.5 half day, extra hours = overtime); C12/E1 2 half days = 1 CNSS day, cap 26 | M | C4 refuses daily timesheets today |
| Payroll rubrics | D3 CIMR (Al Kamil on taxable gross, Al Mounassib above 6,000 DH, 50 % cap); D4 exempt allowances with ceilings; private insurance employee share deductible | M | needs arrêté 1314-25 ceilings (section 4) |
| Payroll | C11/D5 "date de référence ancienneté" separate from hire date; C23 gérant on 61715 with "assujetti CNSS" switch | S | |
| Payroll C7 | payslip with all 12 mentions (arrêté 346-05), 10-year retention, bilingual one page | M | already planned C7 |
| Payroll C8 | SIMT type 34 + configurable CSV salary bank files; mid-month advance on 3431 with signed receipt | M | already planned C8 |
| Ledger (MONEY) | B5 one 5141x sub-account and bank journal per bank account | L | affects cheques B10 and bank matching |
| Cheques | B3 51419 "chèques émis non encaissés" then 5141 at the debit; B2 69-21 date = effective bank debit (needs B10 link); B6 rejection reasons list (BAM 5/G/97 + LCN + Autre); B4 guided category → account for cheques to non-suppliers | M | Astra's cheque track |
| Payments (MONEY) | A1 payment moved from invoice A to B after a VAT return: regularise at the release date, closed period frozen | M | fixes the overlap of issue #188 |
| Ops | Sign the 2026 legal rate rows on live (legal_parameter_signoffs: verified_by, date, document) so posting is allowed once a company turns payroll on | S | needs Ali's yes: it is a named sign-off |
