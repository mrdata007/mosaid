# Mosaid rehearsal go-live gate (v3, 2026-12-07)

Supersedes [`mon-atelier-go-live-gate.md`](./mon-atelier-go-live-gate.md) (kept untouched as a historical archive).

## 1. Basis — Ali's 2026-12-07 decision

1. **Former pilot company:** Mon Atelier will **not** use Mosaid. Its live record remains **untouched** on the production server — no reads beyond routine ops, no edits, no deletion, and no export unless Ali explicitly asks.
2. **R6 stays a full mandatory release gate before ANY company gets Mosaid.** Every one of the 13 gate lines below must pass with written proof on the frozen release before self-service sign-up or external onboarding is switched on.
3. **Synthetic rehearsal company on live:** Instead of Mon Atelier, R6 runs on a realistic synthetic rehearsal company created on live and flagged in `app.test_companies`:
   - **Name:** `Atelier Répétition SARL`
   - **Synthetic test ICE (15 digits, valid mod-97, clearly synthetic):** `009999999000012` (`009999999000012 % 97 = 0`; passes `app._ice_checksum_ok` and `app.is_valid_ice`, never belongs to any real business).
   - **Test-company flag (`app.test_companies`):** Mandatory before any activity. Enforces exclusion from paid subscription billing (`1392`), billing e-mails (`1455`), lifecycle e-mails (`1457`), cross-client `Repère Mosaid` aggregates (`1407`), and production reports.
   - **Zero real personal data:** All partners, employees, addresses, phones, emails, and documents in the rehearsal company are strictly synthetic (never real people or real company records).

---

## 2. Release bar for every company (R1–R7)

No software can be proven to have zero bugs; the release bar turns "100% without any problems" into explicit pass/fail gates. Mosaid is opened to external companies **only when ALL of R1–R7 pass on the same frozen commit** (R7 added by Ali on 2026-12-04):

| Gate | Must be true | How we prove it |
|---|---|---|
| **R1** | Every workflow a company uses is listed (sales, purchases, stock, production, building sites, tenders, payments, cheques/LCN, VAT, accounting export, payroll/CNSS, Calculateur, Mosaid IA drafts, onboarding/billing, roles/PIN, phone, Arabic, import) | [`docs/launch/workflow-catalogue.md`](./workflow-catalogue.md), signed complete by Ali |
| **R2** | Each workflow row has an automated end-to-end test on the real API and PostgreSQL 16 database, passing in CI | Catalogue: 100% of rows `green`, 0 xfails (`it.fails`), full CI + AWS CI green |
| **R3** | Money is exact: reference scenarios with expected totals checked independently run automatically | [`docs/launch/golden-cases.md`](./golden-cases.md) + `release-golden.test.ts` / `calc-golden*.test.ts` / payroll rules green; independent check + Ali / accountant OK |
| **R4** | Clean Codex streak: 0 blocking (`S1`) and 0 serious (`S2`) findings for **3 consecutive rounds**, each ≥ 3 days apart, spanning **≥ 7 days**, on the same frozen commit, across all 4 trade profiles (workshop, construction/BTP, wholesale, services) | Round summaries on GitHub issue `#92` + `STATUS.md` |
| **R5** | Holds under load: 10 concurrent users on a realistic-scale company (13,000 products, 1 year of documents) with 0 errors and p95 sign-in & invoice ≤ 3 s | [`docs/launch/load-test-report.md`](./load-test-report.md) measured on the frozen release |
| **R6** | All **13 lines of the rehearsal gate** below pass with written evidence | Section 3 table + linked review/drill logs |
| **R7** | Automated launch security & load gates pass on the frozen commit: **Trivy** container/dependency scan, **OWASP ZAP** baseline (0 Medium/High), **k6** 100 VUs (0% failure, p95 within budget), and **e2e-smoke** (run against a throwaway AWS release copy, never live) | GitHub `release-gates.yml` (Trivy) + AWS `release-gates` ALL-GO report |

---

## 3. The 13 rehearsal gate lines (R6)

| # | Must be true (rehearsal version) | How we prove it | Owner | Status as of 2026-12-07 |
|---|---|---|---|---|
| 1 | **Data compare:** Import a realistic synthetic starting file (customers, suppliers, products, opening balances / unpaid invoices & bills) into `Atelier Répétition SARL` and verify every total against the source file at one cut-off date | Read-only `import-compare` (`api/src/cli/import-compare.ts`, PR `#272`) side-by-side table: partner counts, customer & supplier aging totals, open invoices by reference, and sampled product quantities; Ali signs | Lead runs; Ali signs | **PARTLY** — `import-compare` merged (`#272`); synthetic fixtures & rehearsal company run pending |
| 2 | **Start numbers:** Set and verify invoice and quote start numbers just like a company switching mid-year from another tool (gap-free continuity, no clash with opening references) | Set start numbers on `Atelier Répétition SARL` (`#272`, migration `1162`), post first invoice & quote, capture screenshots and sequence check output | Lead | **PARTLY** — feature merged & CI-tested (`#272`); rehearsal execution & screenshots pending |
| 3 | **Freeze discipline:** Fixes live, frozen commit tagged & deployed (`freeze-F7`), bug fixes only until 3/3 clean Codex rounds | Git tag `freeze-F7` (`f391f3e8`), 25/25 GitHub CI + AWS CI ALL-PASS, deploy & smoke log in `STATUS.md` | Lead | **DONE (ongoing)** — `freeze-F7` deployed 2026-12-07; hold discipline until 3/3 clean R4 streak |
| 4 | **Money & security reviews:** Every money and security PR merged into the frozen release has an independent review verdict (`MERGE` / `SHIP` / `GO`), with any accepted limits explicitly documented | Verdict index in [`docs/reviews/f7-money-security-verdicts.md`](../reviews/f7-money-security-verdicts.md) | Lead (Fable / QA) | **DONE** — F7 index recorded in `docs/reviews/f7-money-security-verdicts.md` (update if F8+ adds money/security fixes) |
| 5 | **Swarm rehearsal:** Full rehearsal on a fresh clone of `Atelier Répétition SARL` on the frozen version (on a throwaway copy, never touching real data): 0 `S1`, 0 `S2`, documents and totals exact to the centime | Rehearsal report, triage log, and centime verification on the frozen commit | Lead / Codex | **NOT STARTED ON F7** |
| 6 | **Human day:** One full working day of real-looking operations performed by a human (Ali or someone he names) on both **phone and computer**, in **French and Arabic**, walking through the workflow catalogue; log every problem and wall-clock timing (sign-in ≤ 3 s, invoice creation/posting ≤ 3 s) | Completed human-day checklist, timing table, and issue log | Lead (prep); Ali / named tester | **NOT STARTED** |
| 7 | **Simulated one-month VAT recount:** A seeded, deterministic script in `tools/rehearsal-month/` enters one realistic month of operations (sales, purchases, credit notes, customer/supplier payments, stock moves, payroll, mixed VAT rates); independently recompute VAT (live-formula Excel workbook / golden-money method) and match Mosaid's VAT summary and accountant export **to the centime** | Deterministic script in `tools/rehearsal-month/`, independent live-formula recalculation workbook/report, checker verification, and written sign-off by Ali or an accountant | Lead + builder + checker; Ali / accountant signs | **IN PROGRESS** — script build starting; accountant export & VAT CI tests green |
| 8 | **Full restore drill from off-site backup:** Restore encrypted DB dump + Drive files from off-site storage into an isolated project (`mosaid-drill`) up to healthy API `/healthz` and verified checksums & numbering hold | Drill log [`docs/reviews/restore-drill-2026-12-04.md`](../reviews/restore-drill-2026-12-04.md) (2026-12-04 live drill accepted by Ali on 2026-12-07) | Lead; Ali (backup key & acceptance) | **DONE** — 2026-12-04 drill logged & accepted by Ali (2026-12-07) |
| 9 | **Forced alerts:** One forced broken-backup alert (`deploy/mosaid.sh test-alert backup`) and one forced app-down alert (`deploy/mosaid.sh test-alert appdown`, plus external UptimeRobot check) reach Ali's phone | Alert drill log with timestamps and Ali's confirmation of phone receipt for each forced alert | Lead runs; Ali confirms receipt | **PARTLY** — `ALERT_NTFY_URL` & UptimeRobot live; forced `backup` + `appdown` drill log pending |
| 10 | **Rollback rehearsal:** Previous container images (`prev-*`) start and run cleanly against the newest DB schema (`deploy/mosaid.sh rollback`), timed (target ≤ 10 min) and verified end-to-end | Filled rollback drill log [`docs/reviews/rollback-drill-2026-12-07.md`](../reviews/rollback-drill-2026-12-07.md) (`freeze-F6` images on `freeze-F7` DB: 41 s rollback / 40 s forward, 36/36 smoke OK) | Lead | **DONE** — rehearsed 2026-12-07 on throwaway AWS copy |
| 11 | **Cross-tenant isolation + guarded deploy key:** Automated cross-tenant isolation test (`api/test/isolation-gate.test.ts`, `#275`/`#314`) green in CI, AND live deploy SSH key rotated at final freeze with key holders recorded | Green CI job for `isolation-gate.test.ts` + key-rotation log naming key holders (never the key material) | Lead (CI); Ali (key rotation) | **PARTLY** — `isolation-gate.test.ts` green in CI on F7; deploy SSH key rotation due at final freeze |
| 12 | **Onboarding & training record:** Run, record, and time the full onboarding path for a new company owner for **both** « start from zero » and « import from existing file » paths | Timed onboarding guide & run log covering both paths end-to-end | Lead + Ali | **NOT STARTED** |
| 13 | **Consent on data leaving Morocco:** Replaced by in-app legal acceptance (`#276`, migrations `1130`–`1131`, live since 2026-12-03 with Ali's published v1 texts): AI features and voice stay **OFF** in the database until the company owner explicitly accepts `ai_data` in the app | Migration `1131`, `api/test/isolation-gate.test.ts` (`#314`), published v1 texts live on `freeze-F7` | Lead (implemented); Ali (texts v1) | **DONE** — live since 2026-12-03 |

---

## 4. Operating rules once live

- **Post-launch change discipline (first 4 weeks):** Bug fixes only; at most two planned night deploys per week (after 21:00 Casablanca), never during month-end close or VAT declaration week, with Ali notified beforehand.
- **Additive migrations only:** Every database migration keeps the previous application image working so `deploy/mosaid.sh rollback` stays viable. Restoring a backup is for disasters only (it loses work after the last dump).
- **Test companies strictly isolated:** Automated tests, swarms, and rehearsals run **only** on companies listed in `app.test_companies` (never on any customer company or on the untouched archive company), and heavy rehearsals run on throwaway copies outside working hours.
- **Monitoring & support:** Keep nightly off-site encrypted backups, dead-man backup check (`mosaid-backup-check.timer`), off-site issued-number register (`mosaid-issue-register.timer`), app-down probes (`mosaid-appdown.timer` + UptimeRobot), and n8n site health watch active. Blocking customer issues receive a reply within 30 minutes during working hours and a fix or rollback the same day.
- **Switch-on procedure:** Execute go-live strictly via [`docs/launch/GO-LIVE-RUNBOOK.md`](./GO-LIVE-RUNBOOK.md) only after R1–R7 all pass on the final freeze.
