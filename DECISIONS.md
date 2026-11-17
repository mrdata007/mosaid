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
| 2026-11-17 | Docker: Ali ran the install, but only WSL/Ubuntu ended up installed; Docker Desktop is not present yet. | Claude (checked) |
| 2026-11-17 | Darija phrases: numbers stay as digits; owners say "مليون"; beech = "عود الهيتر". | Ali |
| 2026-11-17 | **Roles are set by the CEO (owner).** Each role carries permissions; the CEO can create/assign roles freely. Example: an **admin** role may see wage rates and purchase prices; **operator / worker** roles may not. Replaces the fixed "costs owner-only" rule (row 9): owner keeps everything; other access is whatever the CEO grants. | Ali |
| 2026-11-17 | **Amounts include VAT** (costs stored TTC). | Ali |
| 2026-11-17 | OK to merge `feature/gate-tests` + `feature/data-core` into `main`. | Ali |
| 2026-11-17 | Build Plan 2b (roles + VAT) approved. Defaults used until Ali says otherwise: admin template does NOT see stock value or profit (owner ticks them); only owners manage roles and people; gross margin = sale price minus its VAT, minus costs; company cost basis TTC unless switched to HT before first stock entry. | Ali (defaults: Fable/Claude) |
