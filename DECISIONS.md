# DECISIONS

Design-level decisions live in `docs/2026-11-16-ai-erp-morocco-design.md` (marked [Ali]). This file logs later ones.

| Date | Decision | By |
|---|---|---|
| 2026-11-17 | Spoken amounts are in **dirhams**, not "ryal" (owners count in dirhams). | Ali |
| 2026-11-17 | Project folder: `Desktop\Moussaid`; work on feature branches only. | Ali |
| 2026-11-17 | **Costs and profit are owner-only.** Office may enter wage rates (payroll) and see sale prices, but not cost estimates, margins, project profit, stock value or cost dashboards. Checker: same limits. (Wage-entry reading is Claude's interpretation — Ali to correct if wrong.) | Ali |
| 2026-11-17 | Fable's Plan 2 calls confirmed: shared shop phone = one "shop" account; step times from the phone clock with a 5-minute check against the server; labour cost per step = average hourly cost of the workers who did it. | Ali |
| 2026-11-17 | Only the owner can move a production run into or between projects (it changes margins office can't see). Taps more than 12 h late, or steps longer than 12 h, wait for office/owner approval before counting. | Claude (from reviews) |
| 2026-11-17 | Ali checks the Darija phrases himself (native speaker). Workshop photos are being collected. Lawyer / CNDP check approved. | Ali |
| 2026-11-17 | Docker approved for the one concurrency test. Ali installs WSL + Docker Desktop himself (needs admin, restart, licence acceptance). | Ali |
| 2026-11-17 | Docker Desktop installed by Ali (second attempt). | Ali |
| 2026-11-17 | Darija phrases: numbers stay as digits; owners say "مليون"; beech = "عود الهيتر". | Ali |
| 2026-11-17 | **Roles are set by the CEO (owner).** Each role carries permissions; the CEO can create/assign roles freely. Example: an **admin** role may see wage rates and purchase prices; **operator / worker** roles may not. Replaces the fixed "costs owner-only" rule (row 9): owner keeps everything; other access is whatever the CEO grants. | Ali |
| 2026-11-17 | **Amounts include VAT** (costs stored TTC). | Ali |
| 2026-11-17 | OK to merge `feature/gate-tests` + `feature/data-core` into `main`. | Ali |
| 2026-11-17 | Build Plan 2b (roles + VAT) approved. Defaults used until Ali says otherwise: admin template does NOT see stock value or profit (owner ticks them); only owners manage roles and people; gross margin = sale price minus its VAT, minus costs; company cost basis TTC unless switched to HT before first stock entry. | Ali (defaults: Fable/Claude) |
| 2026-11-17 | Admin template stays without stock value / profit; the CEO grants them with a tick if he wants (confirmed). Only owners manage roles; margin = sale − sale VAT − cost (confirmed by "Go"). | Ali |
| 2026-11-17 | Pilot company charges VAT and recovers VAT on purchases → its cost basis is set to **HT** before its first stock entry (accountant to confirm). New companies still default to TTC. | Ali |
| 2026-11-17 | Photo test: run it without waiting for Ali's photos, using a public labelled dataset (source and size shown to Ali before download). | Ali |
| 2026-11-17 | Go for Plan 3 (sales, invoices, payments). | Ali |
| 2026-11-17 | Training/test data: ~20 GB public datasets downloaded into `tools/gate-tests/data/erp_training_data` (git-ignored, OneDrive OK — Ali has 1 TB). CORD v2 + Darija commands also in `C:\dev\erp-data`. Licence rule: anything in `TEST_ONLY_no_license` is used **only to measure accuracy, never to train** the product; "research use" sets (e.g. SROIE) not used in the product. Real Moroccan factures/BL/cheques/LCN/voice notes must still come from pilots, with consent (Law 09-08). | Ali |
| 2026-11-17 | `OneDrive\01_Finance` (Ali's own company ADF Aluminium / ENNA) may be used for **internal testing**: supplier invoices (55 PDFs) as the real Moroccan invoice-reading test set, including sending them to the Claude API for that test; Devis/BL/Facture workbook as layout reference; Plan comptable for the accountant export; cost model and purchase/stock workbooks as requirements. Never copied into git or the product. Personal docs (contract, IBAN, bank certificate), TVS folder and financial models are not used. | Ali |
| 2026-11-17 | Expired batches are never drawn automatically (FEFO skips them); if only expired stock remains the line goes to "needs check". Finished goods can't be put into the "damaged" location at run close. | Claude (from review) |
| 2026-11-17 | Datasets moved out of OneDrive to `C:\dev\erp-data\training` (OneDrive's 20 GB upload queue was blocking git and the invoice downloads). Real redacted documents go to `C:\dev\erp-data\training\real_moroccan_docs`. | Ali |
| 2026-11-17 | **AI cost strategy:** cheapest model first (Haiku 5.5), step up to Sonnet 5.5 / Opus 5.5 only when a measured test shows Haiku isn't accurate enough. Every AI test runs as a ladder Haiku → Sonnet → Opus and stops at the first model that passes. Code does all maths/VAT/accounting. Use prompt caching and batch (half price) for non-urgent jobs. No self-hosted models for now. Stay with one AI provider (Claude) unless a test proves another is clearly better (each extra provider = another data transfer for CNDP). Target ≈ $2–4 AI cost per customer per month — to be measured, not assumed. | Ali |
| 2026-11-17 | **AI providers: Mistral + Claude** (replaces "one provider" in the cost-strategy row). Document test ladder: Haiku alone → Mistral OCR + Haiku → Sonnet → Opus; keep the cheapest that passes. Lawyer/CNDP brief must cover Mistral (France) as well as Anthropic [Verify]. Mistral code only after reading Mistral's official API docs. Ali provides a Mistral API key (set as user env var MISTRAL_API_KEY, never in files or chat). | Ali |
