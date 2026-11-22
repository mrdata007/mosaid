# READY B2 — Personal dashboards on Accueil

| Branch | Implementation | Based on main | B1 checkpoint | Tested merge |
| --- | --- | --- | --- | --- |
| `codex/dashboards-web` | `8340606e0891a94fda3962e491db5f5caab119ec` | `b20f2abbc1ca0613393adc589ced8d4ddba13e20` | `da203818` | `cac849d5033cd3a45c6a0cd4f235f898e4b45c46` |

The topic includes main’s Accueil cleanup and the reviewed F1–F3 merges. B2 retains the company query that separates dashboard sessions when a member changes companies.

**Migrations** B2 uses B1’s `0520_personal_dashboards`. Main now contains the reviewed F2 gate at `e94592b8`. B1 completed the personal-write allow-list, write inventory and locked-plan test in `5c0b3f81`. The combined branch includes that change at `bd51ad7f`. [Approved plan](https://github.com/mrdata007/mosaid/blob/5fa565dc3a312d8dbc2b80148a788d2dad99ded2/docs/superpowers/plans/2026-11-22-dashboards.md)

**What changed** Members can create, rename, reorder, reset, delete and switch personal dashboards. The editor supports small, medium and wide tiles, pointer and keyboard moves, touch long-press, edge scrolling and eight-second undo. French and Arabic include localized move announcements. Custom layouts and the selected tab persist through B1’s direct API calls.

**Accueil refresh** Tabs, the selected board and the editor sit in the main column. Custom boards and the editor use one, two or four grid columns to fit the available width. The sidebar stacks independently, including when the board is empty. On phones the tabs scroll horizontally. The page title stands alone and the urgent strip appears only for overdue receivables visible to the member.

**Self-check** The 41 Accueil unit tests cover role-based figures and picker eligibility, hidden slots, draft isolation, undo, request retries, stale layouts and removal of cached figures and names after a denied refetch. Five browser cases in `web/e2e/dashboard-columns.spec.ts` check 390, 767, 768, 1024 and 1280 px in French and Arabic. They measure the actual column and sidebar positions, grid tracks, tab scrolling, keyboard focus and page overflow in default, custom, empty and edit states. Five dashboard gesture cases cover mouse, keyboard, touch and RTL. The two-device test enrolls two separate finance browsers and checks shared selection, retained sizing and conflict recovery on both database engines.

## Verification

These checkpoint results are for `cac849d5`, before the final B1 gate. The combined B1+B2 pull request carries the current READY and CI results. Counts are passed / failed / skipped. Both engine runs used synthetic data. The PostgreSQL 16.16 server ran locally in a disposable container. Web Vitest uses transport fixtures. Browser results are from Linux Chromium 156.

| Full suite | PGlite 0.5.16 | PostgreSQL 16.16 |
| --- | ---: | ---: |
| Contract | 229 / 0 / 0 | 229 / 0 / 0 |
| Database | 2,064 / 0 / 41 | 2,104 / 0 / 1 |
| API | 1,873 / 2 / 11 | 1,882 / 2 / 2 |
| Web Vitest | 1,994 / 0 / 0 | 1,994 / 0 / 0 |
| Real API Playwright | 5 / 2 / 0 | 5 / 2 / 0 |

The database row uses the full PostgreSQL rerun. The first run was 2,100 / 1 / 4. A permission-matrix case hit its 120-second timeout during concurrent suites. All 19 cases in that file passed in isolation. The first PGlite web run was 1,993 / 1 / 0. A receipt test read the destination before it appeared. Its 52-test file passed alone and the full web rerun passed.

Both API runs expose the pending B1 integration through F2’s registry inventory. The eight missing entries are the dashboard bootstrap and seven personal writes. The same inventory test passes on main. The other API failure on each engine is the lead-owned health pin. It expects `0507_mail_buyer_display` and receives `0520_personal_dashboards`.

| Browser suite | Passed | Failed | Skipped |
| --- | ---: | ---: | ---: |
| Standard desktop and phone | 550 | 0 | 42 |
| Replica | 29 | 46 | 72 |
| Admin | 8 | 1 | 0 |

All ten viewport and gesture cases passed in the standard run. The pristine dashboard passed in replica mode. All 46 failing replica measurements produced the same assertion output on main. The 72 replica reference images were unavailable locally.

In the real-API suites the imports test waited for a PIN dialog and the Projets test waited for a failed-drag alert. On isolated reruns, imports failed on both branches and both engines. Projets passed on PGlite and failed on PostgreSQL on both B2 and main. The admin AI budget fixture expected 10.00 and received 24.00 USD on both B2 and main. Linux screenshot comparisons were disabled for the behavioral runs.

All five package typechecks, web lint, production customer and admin builds, and their bundle guards passed. **Screenshot baselines — awaiting Windows capture.**

## Bundle

Both production builds used `web/tools/bundle-budget.mjs` on the same machine.

| Customer JavaScript, gzip | Bytes |
| --- | ---: |
| Main at `b20f2abb` | 211,875 |
| Refreshed B2 at `cac849d5` | 212,629 |
| Increase | 754 |
| Budget | 256,000 |
| Headroom | 43,371 |
| Lazy editor | 3,881 |
| Shared drag library | 13,620 |

A cold browser visit to Accueil requested the editor and drag library for the first time on **Modifier**, totalling 17,501 bytes gzip. B2 reuses the existing `@dnd-kit/core` dependency.
