# DECISIONS

Design-level decisions live in `docs/2026-11-16-ai-erp-morocco-design.md` (marked [Ali]). This file logs later ones.

| Date | Decision | By |
|---|---|---|
| 2026-11-17 | Spoken amounts are in **dirhams**, not "ryal" (owners count in dirhams). | Ali |
| 2026-11-17 | Project folder: `Desktop\Moussaid`; work on feature branches only. | Ali |
| 2026-11-17 | **Costs and profit are owner-only.** Office may enter wage rates (payroll) and see sale prices, but not cost estimates, margins, project profit, stock value or cost dashboards. Checker: same limits. (Wage-entry reading is Claude's interpretation — Ali to correct if wrong.) | Ali |
| 2026-11-17 | Fable's Plan 2 calls confirmed: shared shop phone = one "shop" account; step times from the phone clock with a 5-minute check against the server; labour cost per step = average hourly cost of the workers who did it. | Ali |
| 2026-11-17 | Only the owner can move a production run into or between projects (it changes margins office can't see). Taps more than 12 h late, or steps longer than 12 h, wait for office/owner approval before counting. | Claude (from reviews) |
| 2026-11-17 | Docker approved for the one concurrency test. Ali installs WSL + Docker Desktop himself (needs admin, restart, licence acceptance). | Ali |
