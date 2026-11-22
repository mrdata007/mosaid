# READY B — First-login welcome and Premiers pas

| Delivery | Value |
| --- | --- |
| Branch | `codex/onboarding` |
| Original reviewed build | `3f5e93d907beb4ff5f42635c0a83b941d7c935f8` |
| Main merged into the branch | `ed2a7a029831d876763ccc910bbaca843f79fd50` at `10735e0f` (original branch point `27f8c126`) |
| Approved plan | `826475c5`, amended at `90671aea` |
| Migrations | `0530` first-login reservation, `0531` live guide and flags, `0532` optional company metadata, `0533` reservation RLS, `0534` forced tenant RLS on company metadata, `0535` welcome lookup and login cancellation handling |
| Onboarding triggers on business tables | 0 |
| Astra review | **SHIP** on the PR follow-up `6cfa5bed` and the original build `3f5e93d9` |

## What ships

- The first successful human session reserves the French or Arabic welcome for that person across companies and devices. Sign-in isolates optional reservation and hint work on its existing connection. A negotiated `?welcome=1` bootstrap allows the winning session to claim the lazy welcome. Skip, Escape, reduced motion and ordinary owner routing are covered. [Authentication](../../api/src/auth/welcome.ts) · [Welcome](../../web/src/auth/welcome/WelcomeGate.tsx)
- The Accueil title stands alone. Premiers pas is the first card in the main column for eligible owners and managers. The urgent strip follows the guide only when an invoice is overdue. On desktop, the profile starts at the top of the independent side column. On phones the guide leads the stack, including in Arabic. A hidden guide leaves its space to the next card. [Accueil](../../web/src/apps/accueil/page.tsx) · [Desktop and phone layout tests](../../web/e2e/accueil.spec.ts)
- The owner’s client calls `onboarding.hide({})` on a fresh five-step completion observed on Accueil or in the full guide. A manager’s completed visible subset suppresses the card locally. Deferred data and team steps can be resumed. Paramètres reopens the guide. Locked companies can open it from the subscription lock screen. Flag changes are bound to the observed browser session and company. [Guide operations](../../db/migrations/0531_first_day_guide.sql) · [Guide](../../web/src/onboarding/GuidePage.tsx)
- F2’s operation inventory includes the two onboarding reads and four writes. On limited plans only the two guide flags and the welcome claim can write directly. Both batch paths refuse these three exceptions. [Plan gates](../../contract/src/ops/plan.ts) · [Executor](../../api/src/executor.ts)
- The Société form accepts an optional validated logo and descriptive VAT label. Its metadata has a tenant- and permission-scoped policy and is stored separately from invoice seller snapshots. The guide reuses the existing import, people, quote and device flows. [Société form](../../web/src/apps/parametres/company-metadata.tsx) · [Metadata policy](../../db/migrations/0534_company_onboarding_metadata_rls.sql)

## Lead review follow-up

The negotiated `/v1/web/session?welcome=1` bootstrap now reads the device-bound session once. One SQL statement returns the browser state, proof inputs, shared-device flag and any welcome role. An indexed probe of `auth.welcome_reservations` stops the role lookup when the reservation is absent, claimed or belongs to another session. Native login also returns its optional hint with the issuance call.

These PostgreSQL 16.16 measurements cover one signed-in HTTP request and include transaction setup and commit. Each request acquired one connection. The before column uses PR head `10735e0f`.

| Signed-in request | SQL statements before → after | `auth.session_context` calls before → after | Role-table scans after |
| --- | ---: | ---: | ---: |
| `?welcome=1`, no reservation | 11 → 5 | 3 → 1 | 0 |
| `?welcome=1`, already welcomed | 11 → 5 | 3 → 1 | 0 |
| `?welcome=1`, pending first session | 11 → 5 | 3 → 1 | 1 |
| Legacy request, all three cases | 6 → 5 | 1 → 1 | 0 |

Welcome negotiation adds **zero database round trips**, down from five. All three negotiated responses kept their session proof. Only the pending first session received a welcome role. The updated API also returned a signed-in state and proof against the previous database schema.

Migration `0535` isolates cancellation inside the optional reservation on both personal and shared-face sign-in. A forced constraint error, a raised SQLSTATE `57014`, and a real PostgreSQL statement timeout each left a committed, usable session. A later login after that session expired still received no reservation. [Migration](../../db/migrations/0535_welcome_reservation_fail_open.sql) · [Issuer regression tests](../../db/test/welcome-reservation-fail-open.test.ts)

| Review verification suite | PGlite passed / failed / skipped | PG16 passed / failed / skipped |
| --- | ---: | ---: |
| Full contract | 234 / 0 / 0 | 234 / 0 / 0 |
| Database login, cancellation and migration tests | 69 / 0 / 3 | 72 / 0 / 0 |
| API authentication, welcome and concurrency tests | 108 / 0 / 9 | 117 / 0 / 0 |

All six real-API onboarding browser scenarios passed. API and database typechecks passed. The first-load JavaScript bundle measures 200.8 kB gzip. The health pin for the lead to set at merge is now `0535_welcome_reservation_fail_open`. [API regressions](../../api/test/onboarding-welcome.test.ts) · [Browser scenarios](../../web/e2e/real-api/onboarding.spec.ts)

## Original build verification

Verification used local synthetic data, PGlite, PostgreSQL 16.16, Node 24.22.3 and Linux Chromium 156. The focused plan-gate and onboarding API tests passed 26/26 on PostgreSQL, with 22 passes and four PostgreSQL-only skips on PGlite. The final merge from `main@f9fd7f9a` added CI workflows and documentation. Its `api`, `contract`, `db` and `web` trees match the tested commit `87cad7f1` exactly.

| Suite | PGlite passed | Failed | Skipped | PG16 passed | Failed | Skipped |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Contract | 234 | 0 | 0 | 234 | 0 | 0 |
| Database | 2,066 | 0 | 40 | 2,105 | 0 | 1 |
| API | 1,887 | 1 | 15 | 1,900 | 1 | 2 |

The API failure on both engines was the lead-owned migration pin. `/healthz` returned HTTP 200 and the latest migration for that build, `0534_company_onboarding_metadata_rls`. The next assertion expected `0507_mail_buyer_display`. The lead updates the pin when integrating migrations. [Health test](../../api/test/health.test.ts#L32)

Web Vitest passed **2,030/2,030**. Customer Playwright passed **548** with **32 configured project skips** and zero retries. All eight Accueil placement checks passed. They cover visible and hidden guides on calm and overdue accounts, in French on desktop and Arabic on a phone. Screenshot assertions were deferred for Windows capture. The real Excel import test advances its synthetic clock 61 minutes to exercise the existing 60-minute business PIN window.

Real-API Playwright passed **11/12**, including **6/6 onboarding scenarios**. Drive passed on a full rerun after its first run timed out. Projets failed to show the expected “Pas de connexion” alert after a simulated failed drag in both runs and in isolation. The same assertion failed on unmodified main at `b20f2abb`. [Projets test](../../web/e2e/real-api/projets.spec.ts)

Two separate browser suites also reproduce failures on that main commit. Staff-console Playwright passed **8/9**. The AI-budget test expects `10,00 $` and the fixture displays `24,00 $US` on both versions. The replica suite passed **28** with **46** layout-metric failures and **72** skips for unavailable reference images. The Documents list’s loading-state check passed on an isolated rerun. After that retry, all 146 outcomes matched main, as did the individual measurements in the 46 layout failures.

The real API scenarios cover two browser contexts, password setup, later PIN sign-in, recovery, shared face selection, role restrictions, Arabic at 320 px, reduced motion and a locked company. The automatic-dismissal scenario completes the last step while the owner is away, observes 5/5 on Accueil and counts one successful hide. Archiving the only customer then shows 4/5 in Settings with dismissal still persisted. [Real-API scenarios](../../web/e2e/real-api/onboarding.spec.ts) · [Welcome tests](../../api/test/onboarding-welcome.test.ts) · [Guide tests](../../api/test/onboarding-guide.test.ts)

The new tests also cover strict contract negotiation, rollout cohorts, read-time progress and browser session changes. [Contract](../../contract/test/onboarding-welcome.test.ts) · [Rollout and database permissions](../../db/test/onboarding-guide.test.ts) · [Welcome client](../../web/src/auth/__tests__/welcome.test.tsx) · [Guide client](../../web/src/onboarding/__tests__/guide.test.tsx)

## Bundle and rollout

| Production measure | Main `f9fd7f9a` | Onboarding `3f5e93d9` |
| --- | ---: | ---: |
| First-load JavaScript, gzip | 211,875 bytes (206.9 kB) | 205,581 bytes (200.8 kB) |
| Stylesheets linked from the entry HTML, gzip | 22,825 bytes | 22,400 bytes |

First-load JavaScript decreased by 6,294 bytes against the 250 kB budget. Returning sessions downloaded zero welcome assets. A winning claim loaded 4,476 gzip bytes including the mascot and CSS. The owner’s eligibility check brought that to 5,103 bytes. The production build, customer/admin bundle exclusion, web lint and typechecks passed.

Screenshot baselines are **awaiting Windows capture**.

The rollout suppresses established companies and keeps pre-provisioned companies eligible when none of their active owners has signed in to that company. It uses retained human sign-in history. Future session pruning must preserve first-session evidence when optional reservation work was unavailable.
If session pruning is introduced, retain each person’s `auth.welcome_reservations` row, including `welcomed_at`, so a welcomed user can never receive the welcome again.
