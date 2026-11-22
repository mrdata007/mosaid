# READY B2 — Personal dashboards on Accueil

| Branch | Implementation | Based on main | B1 checkpoint | Integration base |
| --- | --- | --- | --- | --- |
| `codex/dashboards-web` | `abe237e56f3cec25ac1526dfc26b746b8224ab0b` | `27f8c126` | `da203818` | `69c73279` |

**Migrations** B2 adds none. It uses B1 migration `0520_personal_dashboards`. The B1 personal-write allow-list and locked-plan test are held for the lead’s F2 confirmation. [Approved plan](https://github.com/mrdata007/mosaid/blob/5fa565dc3a312d8dbc2b80148a788d2dad99ded2/docs/superpowers/plans/2026-11-22-dashboards.md)

**What changed** Accueil now lets a member create, rename, reset, delete, select and reorder personal dashboards. The lazy editor supports small, medium and wide tiles, pointer and keyboard moves, touch long-press, edge scrolling and eight-second undo. French and Arabic include RTL controls and move announcements. The pristine and reset boards retain the redesign’s default presentation. Custom layouts and the selected tab persist through B1’s direct API calls.

**Self-check** The 41 Accueil tests cover role-based figures and picker eligibility, opaque and hidden slots, draft isolation, undo, retry with the same event ID, and stale-layout recovery. A denied refetch hides cached figures, banner totals and board names until access succeeds again. Linux Chromium passed all five applicable desktop and phone gesture scenarios, the pristine replica check, and a two-device test with independently enrolled finance browsers on each database engine. The real test verifies shared selection, persisted sizing and preservation of the newer layout on a stale save.

## Test results

Counts are passed / failed / skipped. Both runs used synthetic data. The web suite uses transport fixtures. Contract, database and API sources match the integration base.

| Full suite | PGlite 0.5.16 | PostgreSQL 16.16 |
| --- | ---: | ---: |
| Contract | 229 / 0 / 0 | 229 / 0 / 0 |
| Database | 2,063 / 0 / 41 | 2,103 / 0 / 1 |
| API | 1,850 / 1 / 11 | 1,859 / 1 / 2 |
| Web Vitest | 1,992 / 0 / 0 | 1,992 / 0 / 0 |
| Real API Playwright | 5 / 2 / 0 | 5 / 2 / 0 |

The PGlite database row is the full serial run on a quiet host. Earlier full runs had 2,062 passed, 1 failed, 41 skipped and 2,061 passed, 2 failed, 41 skipped. The tender-status fixture tied on import start times, and the second run also missed the 500 ms Marchés recommendation threshold under load. The tender-status file passed all 31 tests on its own. The API failure on both engines is the lead-owned health pin, which expects `0507_mail_buyer_display` and receives `0520_personal_dashboards`.

| Linux browser suite | Passed | Failed | Skipped | Follow-up |
| --- | ---: | ---: | ---: | --- |
| Standard desktop and phone | 542 | 3 | 37 | The phone quote navigation test passed on its own. The missing voice-preview button reproduced on the base on both projects. |
| Replica | 27 | 48 | 72 | The new default-board check passed. 46 failing checks also failed in the full base run. Two Documents checks encountered multiple loading indicators, reproduced on base repeats and passed on isolated B2 rerun. The 72 reference images were unavailable locally. |
| Admin | 8 | 1 | 0 | The AI budget assertion also failed on the base with the same actual amount. |

The real-API imports test waited for a PIN dialog on both engines, as it did on the PGlite base. The Projets test waited for a failed-drag alert on both engines and reproduced on both base engines. Headless Chromium 156 ran the behavioral assertions with snapshot comparisons disabled. **Screenshot baselines — awaiting Windows capture.**

All five package typechecks, web lint, the production customer and admin builds, and the customer/admin bundle guards passed. Regression coverage is in `web/src/apps/accueil/__tests__`, `web/e2e/dashboards.spec.ts`, `web/e2e/real-api/dashboards.spec.ts` and `web/e2e/replica/dashboards.spec.ts`.

## Bundle

Both production builds used the repository’s `web/tools/bundle-budget.mjs` on the same host.

| Gzip JavaScript | Bytes |
| --- | ---: |
| First load before B2 | 210,783 |
| First load on B2 | 211,513 |
| Change | +730 |
| Budget | 256,000 |
| Headroom | 44,487 |
| Lazy editor | 3,884 |
| Shared drag library loaded with the editor | 13,623 |

The network trace from a cold Accueil visit showed both chunks first requested on **Modifier**, totalling 17,507 bytes gzip. B2 uses the existing `@dnd-kit/core` dependency.
