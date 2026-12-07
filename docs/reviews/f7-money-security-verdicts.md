# Freeze F7 — Money & Security Independent Review Index (Gate #4)

Index of every **money** (VAT, accounting ledger, payroll/CNSS/IR, cheques/LCN, holdbacks, Calculateur pricing, subscriptions/billing) and **security** (RLS, permissions, AI walls, PIN, authentication, public endpoints, backups/restore, isolation) PR merged into **`freeze-F7` (`f391f3e8`, deployed 2026-12-07)** from 2026-12-02 through 2026-12-07.

Every entry below reflects an independent review (`builder ≠ checker`) recorded in the local review archive (`fable-*.md`, `qa-*.md`) and `STATUS.md`. Initial `FIX` rounds were re-checked and resolved before merge.

---

## 1. PR Verdict Table (merged into `freeze-F7`)

| PR # | Date | Area / Migrations | Reviewer | Final Verdict | Accepted limits / notes |
|---|---|---|---|---|---|
| **#248** | 2026-12-03 | Security: single-owner trigger & owner transfer with PIN + confirmed email (`1085`, `1086`, `1296`) | Fable | **MERGE** (after 1 FIX round) | Pre-deploy check confirmed 0 companies with >1 owner |
| **#250** | 2026-12-02 | Money: per-bank 5141x ledger sub-account & bank journal (`1165`, `1166`) | Fable | **MERGE** (after 7-item FIX round) | Legacy `5141` balance shown labelled under the pre-existing bank, no auto-transfer entry |
| **#265** | 2026-12-02 | Money: released *retenue de garantie* stays in dossier + `_invoice_paid_on` (`1140`, `1141`) | Fable | **MERGE** (after FIX) | Released holdback due from day after release (no grace period) |
| **#267** | 2026-12-02 | Security: wall RH Drive from every AI channel (`1135`) | Fable | **SHIP** | Operational employee display names (e.g. site chief) allowed; any `cin` Drive doc hidden everywhere |
| **#270** | 2026-12-02 | Money: preserve private contracts & `invoiceNumber` in `public_payments.list` (`1153`) | Fable | **MERGE** | — |
| **#271** | 2026-12-02 | Stock / Attendance: scrap location visibility & live attendance counts (`1158`, `1159`) | Fable | **MERGE** | — |
| **#272** | 2026-12-02 | Money / Gate 1–2: read-only `import-compare` CLI & invoice start number (`1162`) | Fable | **SHIP** (after FIX) | Start number refused once any numbered doc of that kind is posted in any year; UI offers current year |
| **#274** | 2026-12-02 | Security: Drive folder roles picker (`1156`) | Fable | **MERGE** | — |
| **#275** | 2026-12-03 | Security / Gate 11: cross-tenant test-company isolation & clone-company guard (`api/test/isolation-gate.test.ts`) | Fable | **MERGE** (after FIX strengthening assertions) | Extended in `#314` for the terms op family |
| **#276** | 2026-12-03 | Security / Gate 13: in-app CGU, privacy, AI data & guidelines acceptance (`1130`, `1131`) | Fable | **SHIP** (after FIX + re-check) | **Accepted limits (`DECISIONS.md` 2026-12-02):** terms gate enforced in web app only (AI-data wall enforced in DB); combined CGU+privacy checkbox sends 2 idempotent fail-closed requests |
| **#280** | 2026-12-02 | Security: wages & identity papers (`cin`, `cni`, `carte_sejour`, `passeport`) walled from AI (`1136`, `1137`) | Fable | **SHIP** (after small fixes) | Aggregate mfg labour cost wall opened as `#281` and closed in `#341` |
| **#286** | 2026-12-03 | Security: AI model router per workflow & eval harness (groundwork, unwired) | Fable | **MERGE** (after FIX) | 6 S3 items recorded for the future wiring PR; default runtime unchanged |
| **#291** | 2026-12-02 | Money / Payroll: 9421 DTS XML aligned with real accepted declaration (`1145`) | Fable | **MERGE** | — |
| **#292** | 2026-12-02 | Money / Cheques (P0-2): handed-over cheque cannot be cancelled outside cheque module (`1170`) | Fable | **SHIP** (after FIX) | Also blocks `cleared -> bounced` from generic op; residual P1-18 closed in `#306` |
| **#294** | 2026-12-03 | Money / Payroll: real payslip rules — cap truncation, net rounding, monthly IR, allowances (`1175`, `1176`) | Fable | **MERGE** | Exempt allowance ceilings signed by Ali (2026-12-03) |
| **#298** | 2026-12-04 | Security / Inbox (W5-5): external senders, RH gatekeeper + 3 DB locks, upload links, ClamAV (`1220`–`1222`) | Fable | **MERGE** (after 5 rounds) | Reader stays OFF until real pilot PDF `unknown` rate is measured |
| **#300** | 2026-12-04 | Money / Cheques (W4-7b): rejection reasons, non-supplier categories, `51419` routing, payroll wall (`1185`–`1189`) | Fable | **MERGE** (after FIX) | Refuses categories on LCN books; non-supplier/payroll cheques route through `51419` |
| **#301** | 2026-12-04 | Money / Treasury (W5-2): cash forecast engine & recurring items (`1190`–`1192`) | Fable | **MERGE** | **Accepted limits:** salary/CNSS/IR cheques matched to pay runs by kind & date (errs low-cash); VAT cheque netted only if dated after period end and on/before deadline |
| **#302** | 2026-12-04 | Security / Portal (W5-7): isolated `app_portal` role & standalone customer portal (`1250`–`1255`) | Fable | **MERGE** (after FIX) | Read/download only; zero grants on customer tables |
| **#303** | 2026-12-03 | Money / Cheques (W4-7a): bank-statement link, Loi 69-21 debit date, `51419 -> 5141x`, VAT reverted clearings (`1180`–`1182`) | Fable | **MERGE** (after FIX) | **Accepted limit (S3):** an instrument cannot be re-linked to an earlier bank statement line |
| **#305** | 2026-12-03 | Money / Payroll: mid-year opening YTD balances feeding engine & 9421 (`1177`–`1179`) | Fable | **MERGE** (after FIX) | Locked after first posted payslip |
| **#308** | 2026-12-03 | Money / Ledger (P1-2): switching books on carries in payroll balances (`1241`) | Fable | **MERGE** (after FIX closing account `8900` AI wall) | — |
| **#309** | 2026-12-03 | Stock / Mobile: phone camera barcode scanning | Sonnet QA | **MERGE** (after FIX for double-scan debounce & stream cleanup) | — |
| **#312** | 2026-12-04 | Security / Payroll (P1-10): require business PIN for payroll payments & advances | Fable | **MERGE** | — |
| **#313** | 2026-12-04 | Security / Payroll (P1-11): confirm salary bank exports & reissues with payroll PIN (`1260`) | Fable | **MERGE** | — |
| **#315** | 2026-12-04 | Money / Marchés (P1-4): release guarantee holdbacks from payments | Fable | **MERGE** | — |
| **#316** | 2026-12-04 | Money / Purchases (P1-16): retain matched VAT rate on supplier bills (`1261`) | Fable | **MERGE** | Residual unmatched-rate case handled in `#326` |
| **#317** | 2026-12-04 | Money / Sites (P1-3): count validated attendance once in project labour costs (`1262`) | Fable | **MERGE** (after FIX) | First hourly rate prices earlier unpriced days |
| **#318** | 2026-12-04 | Money / Sites (P1-5): site costs by lot + lot picker (`1263`) | Fable | **MERGE** | — |
| **#319** | 2026-12-04 | Security / Drive (P1-8): keep employee identity documents private in Drive (`1264`) | Fable | **MERGE** | — |
| **#320** | 2026-12-04 | Security / Ops (P1-14): DB + Drive backed up from one snapshot; DB ships even if Drive file fails | Fable | **MERGE** (after FIX) | — |
| **#321** | 2026-12-04 | Ops (P1-13): dated Drive manifests & restore from selected backup | Fable | **MERGE** | Companion DB-only fallback shipped in `#325` |
| **#323** | 2026-12-04 | Security / AI: Mosaid IA drafts for receipts, transfers, filing, partners (`1310`) | Fable | **MERGE** (after 1 small fix) | Proposal-only; human confirm required |
| **#324** | 2026-12-04 | Money / AI: Mosaid IA sales drafts (invoice draft + customer payment proposal; `1300`, `1301`) | Fable | **MERGE** (after 1 small fix) | Proposal-only; human confirm + PIN rules apply |
| **#325** | 2026-12-04 | Ops (P1-13): restore named DB-only dumps with verified earlier Drive backup | Fable | **MERGE** | **Accepted limit:** dumps predating `#320` (2026-12-04 11:29Z) restore DB-only; ages out after 30 days |
| **#326** | 2026-12-04 | Money / Purchases (P1-16 residual): flag typed PO lines with no fitting VAT rate as `à vérifier` (`1265`) | Fable | **MERGE** (after FIX) | — |
| **#329** | 2026-12-04 | Money / Ops (P1-15): off-site issued-number register & recovery numbering hold (`1266`, `1267`) | Fable | **MERGE** (after 2 FIX rounds) | **Operating rule at restore:** compare printed `Source last alive` with actual stop time; if >15 min gap, supply checked counters file |
| **#332** | 2026-12-04 | Security / Money: PIN reduction — daily work free, amount thresholds / once / risky direction DB-gated (`1320`) | Fable | **MERGE** (after 2 small fixes) | KEEP 82 / DROP 44 / AMOUNT 13 / ONCE 3 |
| **#341** | 2026-12-04 | Security / AI (`#281`): blank manufactured items' cost/value/labour in SQL on AI channel (`1340`) | Fable | **MERGE** | 2 S3 follow-ups closed in `#373` |
| **#347** | 2026-12-04 | Money / Billing: trial cutoffs day 30 read-only / day 60 blocked server-side, warnings, RIB (`1350`, `1351`) | Fable | **MERGE** | Companion job cutoff enforcement in `#348` |
| **#356** | 2026-12-05 | Security / Input (`#350`): digit handling fixes | Fable | **GO with fixes** (applied) | Superseded by Ali's 2026-12-05 decision (Western digits only, `#379`) |
| **#357** | 2026-12-05 | Security / Onboarding: one-click demo conversion (`1360`) | Fable | **GO with fixes** (applied) | `DECISIONS.md` 2026-12-05: one-person pre-ticked only when `requester_is_owner = true`; call-back before first payment |
| **#370** | 2026-12-05 | Security / Mail: branded Brevo HTML template path & HTML escaping | Sonnet QA | **GO with fixes** (applied) | Safe fallback to plain text; live test-send verified before setting `MAIL_TEMPLATE_IDS` |
| **#373** | 2026-12-05 | Security / AI (`#343`, `#344`): cost scan follows functions/views + finance alert A4 wall (`1450`) | Fable | **GO with fixes** (applied) | — |
| **#376** | 2026-12-05 | Security / Ops: self-hosted n8n walled networks & encrypted backup | Sonnet QA | **GO with fixes** (applied) | `/webhook-test` closed, fail-closed editor allow-list, firewall egress rules |
| **#378** | 2026-12-05 | Money / Security: Calculateur de devis phase 0+1 (`1400`–`1407`, 6 golden files) | Fable | **GO with fixes** (6 blockers applied) | `Repère Mosaid` excludes test/trial/opted-out companies, ≥ 5 companies threshold |
| **#380** | 2026-12-05 | Money / Billing: paid subscriptions, `paid_until`, grace, RISMA invoice `FAC-YYYY-nnnn` (`1390`–`1393`) | Fable | **GO with fixes** (F1–F3 applied) | Refuses payment recording until `RISMA_RC` / `RISMA_ICE` / `RISMA_IF` set; no payments on test companies |
| **#382** | 2026-12-05 | Security / Onboarding: email activation link outbox with RSA-sealed token (`1380`) | Fable | **GO with fixes** (applied) | `admin-api` retains zero egress; `api` holds private key and sends |
| **#385–#390** | 2026-12-05 | Money / Security: Calculateur phase 2 (templates, compare, annex PDF, CRM, price lists) & phase 3 (budget vs actual, fabrication, purchasing; `1408`–`1435`) | Fable | **GO with fixes** (all fixes applied) | Tender cost writeback refuses unmapped sections carrying cost (no silent drop) |
| **#408** | 2026-12-05 | Money / Security: Calculateur M6 cost basis & B3 no CMUP for site-scoped (`1445`–`1447`) | Fable | **GO with fixes** (applied) | Site-scoped users never see Calculateur money even with `calc.price` |
| **#410** | 2026-12-06 | Security / AI: Calculateur phase 4a Mosaid IA — suggestion, bordereau, supplier price list (`1440`–`1442`) | Fable | **GO** (after 2 fixes) | **Accepted limit (`#445`):** supplier price-list reading sends that supplier PDF to AI by design (D14 exception); AI-suggested quantities marked `à vérifier` |
| **#413** | 2026-12-06 | Security / UI: Calculateur screen polish (`1448`, `1449`) | Fable (DB/rights) + Sonnet QA (screens) | **GO** | — |
| **#426** | 2026-12-06 | Money / Payroll: wire « Valider la paie » (`payroll.run_post`) | Sonnet QA | **MERGE** | — |
| **#431** | 2026-12-06 | Money / Collections: Relances ON by default as to-do queue (`1451`) | Sonnet QA | **MERGE** (after SQL fix) | Never auto-sends to customers without click; silences legacy weekly C1 mail when on |
| **#434** | 2026-12-06 | Security / Mail: send quote/invoice PDF by email (`1452`) | Sonnet QA | **MERGE** | User previews before send; `Reply-To` = company email |
| **#435** | 2026-12-06 | Money / Billing: billing e-mails job, plan page prices, owner RISMA invoice PDF (`1455`) | Sonnet QA | **MERGE** (after 1 must-fix) | Test companies excluded from billing emails |
| **#446** | 2026-12-06 | Security / Money (`#443`): Calculateur costs & margins need `calc.price` AND `costs.view` (`1456`) | Sonnet QA | **MERGE** (after FIX) | Refined in `#466` so sellers can still price/quote without `costs.view` |
| **#448** | 2026-12-06 | Money / PDF (`#444`): Arabic RTL quote PDF | Sonnet QA | **MERGE** (after FIX preserving French byte-identical layout) | French posted invoice PDF output remains byte-identical |
| **#449** | 2026-12-06 | Security / Ops: lifecycle event outbox & sender (`1457`) | Lead / CI + Codex audit | **MERGE** | **Accepted limit (`#473`):** per-event allow-listed params (incl. phone/ICE in founder `self_signup` alert and HT/TVA/TTC in `payment_received`) are by design (Ali 2026-12-07); test companies excluded |
| **#450** | 2026-12-06 | Security / Public: self-service 30-day trial sign-up (`1480`) | Sonnet QA | **MERGE** (round 2 after 11 fixes + 4 SHOULDs) | Behind `SELF_SIGNUP_ENABLED=false` until go-live; POST-only verify; mod-97 ICE soft-routes to `to_review`; 90-day block on rejected/blocked; Law 09-08 purge |
| **#466** | 2026-12-07 | Money / Security (`#456`): Calculateur sale prices & quotes need `calc.price` only; costs & margins also need `costs.view` (`1458`) | Fable | **SHIP** (round 2 after M1 « À chiffrer » fix) | **Accepted limits (`DECISIONS.md` 2026-12-06, J1/J2):** costs/margins/rates are never returned; sellers may infer total cost via minimum-margin refusal (`J1`) or cost ratios/rate if knowing one real cost (`J2`) |
| **#470** | 2026-12-07 | Security / Public: « Actualités » blog (`1459`, `POST/GET /v1/public/site-posts`) | Lead / CI | **MERGE** | Separate `N8N_SITE_POSTS_KEY` (404 when empty), constant-time SHA-256 compare, strict Zod schema + HTML stripping |
| **#474** | 2026-12-07 | Money / Public (`#471`, `#472`): French decimal comma parsing on 24 site tool fields + signup form truly hidden when OFF | Lead / QA | **MERGE** | Fixes Codex R4 Round 3 S1 `#471` and S2 `#472`; tagged as `freeze-F7` |

---

## 2. Accepted, Documented Limits (do not re-open as defects)

The following items were reviewed explicitly by Fable / lead and accepted by Ali or the lead as documented product boundaries:

1. **`#445` (Supplier price-list AI reader, PR `#410`):** Sending a supplier price-list PDF to the AI model to extract line prices is by design (D14 exception; requires company `ai_data` acceptance).
2. **`#473` (Lifecycle event outbox params, PRs `#449` / `#450`):** Per-event allow-listed fields — including company/ICE/phone/IDs in the founder `self_signup` alert and HT/TVA/TTC in `payment_received` — are by design (closed with Ali's explicit OK on 2026-12-07).
3. **Calculateur `J1` / `J2` (`DECISIONS.md` 2026-12-06, PR `#466`):** A seller holding `calc.price` without `costs.view` never receives any cost, margin, or rate figure, and unpriced calculations (0% rate) show « À chiffrer ». Residual inferences — estimating total cost from the minimum-margin refusal (`J1`) or inferring the markup rate / line cost ratios when knowing one real cost (`J2`) — are accepted.
4. **Terms acceptance web-only enforcement (`DECISIONS.md` 2026-12-02, PR `#276`):** CGU/privacy gating is enforced in the web app (revisit if a non-web client is added); the `ai_data` transfer wall is enforced in PostgreSQL.
5. **Payment release hold rule (`DECISIONS.md` 2026-12-01, PRs `#187` / `#242`):** Over-hold and release-chain holding rules in VAT/aging never double-count; documented as accepted limits.
6. **Cash forecast matching (`#301`):** Payroll/CNSS/IR cheques are matched by kind/date (erring on the conservative low-cash side); VAT cheques net against the current period only within the post-period/pre-deadline window.
7. **Cheque bank-link (`#303` S3):** A paper cannot be re-linked to an earlier bank statement line.
8. **Pre-`#320` DB-only restore (`#325`):** Dumps older than 2026-12-04 11:29Z restore DB-only and age out automatically after 30 days.
