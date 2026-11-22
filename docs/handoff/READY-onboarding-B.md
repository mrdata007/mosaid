# READY B — First-login welcome and Premiers pas

| Delivery | Value |
| --- | --- |
| Branch | `codex/onboarding` |
| Implementation and tests | `3cafd3665519587728dfddab717a6ce071824240` |
| Fetched base | `27f8c126c291bafb9d4a3c346812592ea02fbaa4` |
| Approved plan | `826475c5`, amended at `90671aea` |
| Migrations | `0530` first-login reservation, `0531` live guide and flags, `0532` optional company metadata, `0533` reservation RLS, `0534` forced tenant RLS on company metadata |
| Onboarding triggers on business tables | 0 |
| Astra review | **SHIP** at `3cafd366`, including the unchanged product code reviewed at `e008b91a` |

## What ships

- The first successful human session reserves the French or Arabic welcome for that person across companies and devices. Sign-in isolates optional reservation and hint work on its existing connection. A negotiated `?welcome=1` bootstrap allows the winning session to claim the lazy welcome. Skip, Escape, reduced motion and ordinary owner routing are covered. [Authentication](../../api/src/auth/welcome.ts) · [Welcome](../../web/src/auth/welcome/WelcomeGate.tsx)
- Accueil shows authorized owners and managers their live setup steps. The owner’s client calls `onboarding.hide({})` on a fresh five-step completion observed on Accueil or in the full guide. A manager’s completed visible subset suppresses the card locally. Deferred data and team steps can be resumed. Paramètres reopens the guide. Locked companies can open it from the subscription lock screen. Flag changes are bound to the observed browser session and company. [Guide operations](../../db/migrations/0531_first_day_guide.sql) · [Guide](../../web/src/onboarding/GuidePage.tsx)
- The Société form accepts an optional validated logo and descriptive VAT label. Its metadata has a tenant- and permission-scoped policy and is stored separately from invoice seller snapshots. The guide reuses the existing import, people, quote and device flows. [Société form](../../web/src/apps/parametres/company-metadata.tsx) · [Metadata policy](../../db/migrations/0534_company_onboarding_metadata_rls.sql)

## Verification

Local synthetic data, PGlite, PostgreSQL 16.16, Node 24.22.3 and Linux Chromium 156. The table includes isolated reruns. PostgreSQL reruns passed all 26 registry-matrix tests and all 16 project-visibility tests.

| Suite | PGlite passed | Failed | Skipped | PG16 passed | Failed | Skipped |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Contract | 234 | 0 | 0 | 234 | 0 | 0 |
| Database | 2,065 | 0 | 40 | 2,104 | 0 | 1 |
| API | 1,863 | 1 | 15 | 1,876 | 1 | 2 |

The API failure on both engines is the lead-owned migration pin. `/healthz` returned HTTP 200 and the actual final migration, `0534_company_onboarding_metadata_rls`. The next assertion explicitly expects `0507_mail_buyer_display`. The lead updates the pin when integrating migrations. [Health test](../../api/test/health.test.ts#L32)

Web Vitest passed **2,028/2,028**. Customer Playwright passed **540** with **32 configured project skips**. All **12/12** real-API browser cases passed, including six onboarding cases. Screenshot assertions were deferred for the Windows capture. The Settings voice case also passed on desktop and phone with the lead’s current test from `2709e6c1`. The real Excel import test advances its synthetic clock 61 minutes to exercise the existing 60-minute business PIN window.

Two separate browser suites retain failures also seen on the unmodified `27f8c126` base. Staff-console Playwright passed **8/9**. The AI-budget test expects `10,00 $` and the fixture displays `24,00 $US` on both versions. The replica suite passed **28** with **46** layout-metric failures and **72** skips for unavailable reference images. All 146 outcomes matched the base, as did the individual selector measurements reported by the failing cases.

The real API scenarios cover two browser contexts, password setup, later PIN sign-in, recovery, shared face selection, role restrictions, Arabic at 320 px, reduced motion and a locked company. The automatic-dismissal scenario completes the last step while the owner is away, observes 5/5 on Accueil and counts one successful hide. Archiving the only customer then shows 4/5 in Settings with dismissal still persisted. [Real-API scenarios](../../web/e2e/real-api/onboarding.spec.ts) · [Welcome tests](../../api/test/onboarding-welcome.test.ts) · [Guide tests](../../api/test/onboarding-guide.test.ts)

The new tests also cover strict contract negotiation, rollout cohorts, read-time progress and browser session changes. [Contract](../../contract/test/onboarding-welcome.test.ts) · [Rollout and database permissions](../../db/test/onboarding-guide.test.ts) · [Welcome client](../../web/src/auth/__tests__/welcome.test.tsx) · [Guide client](../../web/src/onboarding/__tests__/guide.test.tsx)

## Bundle and rollout

| Production measure | Base | Candidate |
| --- | ---: | ---: |
| First-load JavaScript, gzip | 210,757 bytes (205.8 kB) | 204,437 bytes (199.6 kB) |
| Stylesheets linked from the entry HTML, gzip | 22,798 bytes | 22,358 bytes |

First-load JavaScript decreased by 6,320 bytes against the 250 kB budget. Returning sessions downloaded zero welcome assets. A winning claim loaded 4,475 gzip bytes including the mascot and CSS. The owner’s eligibility check brought that to 5,102 bytes. The production build, customer/admin bundle exclusion, web lint and typechecks passed.

Screenshot baselines are **awaiting Windows capture**.

The rollout suppresses established companies and keeps pre-provisioned companies eligible when none of their active owners has signed in to that company. It uses retained human sign-in history. Future session pruning must preserve first-session evidence when optional reservation work was unavailable.
