# Customer app design review

Ali’s dashboard reference is implemented on Accueil. The desktop layout uses the Mosaid logo, the existing Archivo and IBM Plex Sans Arabic fonts, an indigo banner with locally packaged artwork, four headline figures, monthly sales analysis, a receivables breakdown and upcoming tender deadlines. Each panel uses the member’s permissions and the existing API. The education labels and sample figures are replaced with Mosaid’s own records. [Approved reference](https://dribbble.com/shots/27615859-Student-Management-Dashboard-UI-UX-Education-Admin-Panel-Design)

Applications remains the opening grid unless the member chooses Accueil. The signed-in toolbar provides Home and Back on desktop and phone. A quote preview returns to the record, then to its filtered list. A direct record link has its own return path. Leaving an edited form uses the existing unsaved-changes guard. Arabic mirrors the rail, controls and back arrow. References and amounts retain their reading order.

## Approved profile, Mosaid IA and app-wide screens

At 1300 × 940 in French, the 228 px navigation rail starts at x=22. The main column starts at x=272 and the 285 px profile column starts at x=993. The hero and profile share the first row (y=116–407), the figures and Mosaid IA share the second (y=429–581), and the sales chart and receivables share the third (y=603–920). Further operational cards span the workspace from y=942. Row heights follow the visible content. Arabic places the profile column on the left. On a 390 px phone, Mosaid IA appears between the hero and the figures.

The profile uses the member’s name and up to three upcoming activities. Existing permissions control record links. The assistant is called **Mosaid IA** in French and **مساعدك الذكي** in Arabic. The dashboard, consent notice, microphone states and voice settings use the localized name. The live voice uses the French name for French replies and the Arabic name for Arabic and Darija replies. All 18 live apps have purpose-specific symbols drawn on the hero’s indigo palette. Lists, forms, boards, shop-floor screens and dialogs share the customer shell and design tokens.

[Open the standalone screen gallery](design-preview/index.html). It covers 264 module screens in 40 app groups. The reports edition includes 139 images of live screens across the 18 customer apps. The other 125 are bilingual design mockups, including 22 catalogue-only products. Each gallery entry has its own navigation address. The preview works independently of customer data and the gallery adds zero bytes to the app entry bundle.

## Screenshot index

The local branch `codex/app-design-reports` holds the full index and PNGs at `test-reports/app-design/`. The images are in `8e69b39c`; the portable gallery is in `fb996c2d`. The reports home screen offers **Télécharger la galerie** for an offline HTML copy with embedded screenshots. Open `test-reports/app-design/modules/index.html` in that worktree for the illustrated module index. Each filename below exists under `{before,after,after-dark}/{fr,ar}/{desktop,phone}/`. This gives 32 requested before images, 32 matching after images and 32 dark-theme images. Twelve additional Accueil images show the reference dashboard in the same combinations.

| Screen | Filename |
| --- | --- |
| Home app grid | `home.png` |
| Quotes list | `list.png` |
| Draft quote form | `quote.png` |
| Posted invoice | `invoice.png` |
| Stock overview | `stock.png` |
| Tender list | `tenders.png` |
| General settings | `settings.png` |
| PIN dialog | `pin.png` |
| Accueil dashboard | `accueil.png` |

The Marchés publics board is also available as `tender-board.png` under each light and dark after directory. Its refreshed gallery image is `modules/live/marches/appels-offres.png`.

Six additional launcher images in `icons/{fr,ar}/` show all 18 app icons on desktop and both ends of the scrollable grid on phone.

The reports use invented company records and a fixed Casablanca date. Use the local reports worktree to open the index, or run `git show codex/app-design-reports:test-reports/app-design/README.md`.

## Original ERP redesign verification

The approved implementation starts at `5dfd375d` on top of main `5c540503`. The expanded ERP design and its reviewed baselines are in `7ff0b8dd` and `35ce5e82`. Navigation from linked module screens is in `3de353d1`.

| Check | Result |
| --- | --- |
| Full web Vitest suite | 1,956 passed across 122 files on Node 24.12.0. |
| TypeScript and lint | `npm run typecheck` and `npm run lint` passed. |
| Production build | 204.2 kB compressed on first load against the 250 kB budget. The customer bundle passed the admin-code exclusion check. |
| Customer Playwright | 538 passed, including two on retry, 32 skipped and zero remaining failures. Playwright reported 536 passed on first attempt and two flaky cases, the desktop supplier kanban and phone tender analysis. Snapshot updates were disabled. The separate recommendation configuration covered 50 cases. It passed 43 initially, all six remaining cases passed on a targeted rerun, and one project-specific case was skipped. |
| Real API browser journeys | All six passed together. The tender test checks the current award action and persisted stage. The analysis test verifies that adding a loss increases the existing decision count by one. The Drive test waits until the version-upload control is enabled after a move. |
| Separate admin, imports and recommendation API configurations | 9 admin tests, 1 import test and 1 recommendation test passed. The last two also run in the six real API journeys. |
| Back and Home | Opened each of 18 granted apps from the grid and returned via the visible Back control at widths of 320, 650 and 1300 CSS px, in both French and Arabic. All 108 round trips passed with reduced motion enabled. |
| Contrast and reflow | Axe found zero text-contrast violations in 72 captures covering nine screens, two languages, two sizes and two themes. All 72 fit the viewport. The same nine screens fit at 320 CSS px in both languages. A 650 px viewport also exercised the reflow width of a 1300 px desktop at 200% zoom. |
| Phone tap targets | All fully visible enabled controls checked on the 36 phone views had a hit area of at least 44 × 44 CSS px, including associated labels. When the PIN dialog was open the check covered the modal controls. |
| ERP gallery | Both review layouts opened all 264 module entries, once in French desktop light mode and once in Arabic phone dark mode. All 528 checks passed for content, reading direction, image decoding and viewport width. |
| Browser accessibility tree and keyboard | Inspected nine screens in French desktop and Arabic phone layouts. The PIN dialog traps Tab, closes on Escape and returns focus to the setting that opened it. |
| Odoo replica comparisons | 28 passed, 46 failed, 72 skipped. All 46 failing geometry comparisons also failed on clean main at `5c540503` in the same browser. Clean main had 47 failures. The 72 skipped edge comparisons require reference images absent from the checkout. |
| Visual regression images | Compared all 299 screenshot baselines and visually reviewed and updated the 282 that changed in this round. The orders-list capture now waits for its first real row so a loading skeleton cannot become the approved list image. |

The machine’s Node 24.22.3 time-zone data differs from the Casablanca dates assumed in four existing tests, also reproduced on clean main. The full Vitest result above uses Node 24.12.0 with tzdata 2025b. The app continues to use the runtime’s Casablanca time zone. The accessibility checks cover rendered views and keyboard behavior. A listening session with a French or Arabic screen-reader user remains unverified.

## Marchés publics board and list

The board puts the tender reference beside its deadline, the buyer above the contract description, the estimate in its own band and the document count in the footer. The list keeps the buyer, estimate and remaining time visible in the first cell on phones. Échéances and Recommandés open from either view. Back returns to the originating board or list with its query parameters.

Reviewed and refreshed four board and list Playwright baselines. The prepared tender form kept its existing baselines. Axe reported zero text-contrast violations in the 16 French and Arabic captures, spanning both views, screen sizes and themes. Each capture fit the viewport. At 320 and 390 CSS px, all fully visible enabled buttons, links and inputs checked in both languages had 44 × 44 CSS px hit areas, including associated labels. The web unit suite passed all 1,956 tests. TypeScript and lint passed, and the production build measured 204.3 kB compressed on first load against the 250 kB budget.

The full customer Playwright run finished with 537 first-attempt passes, one phone quote-activity screenshot passing on retry, and 32 project-specific skips. Both tender baseline journeys and the drag-and-drop check passed.

## Aligned rows, raised buttons and spoken identity

The stock overview pairs equal-height operation cards with the five latest ledger movements visible to the member. Réassort explains when no product is below its configured minimum and links to stock levels. Short customer lists show available destinations from the same menu, and filtered lists can clear the active search. Multi-card dashboards use the available width, including four-card groups that fit as two pairs at a standard desktop width. Shop-floor actions retain their 56 px minimum, the numeric keypad uses at least 60 px, and the field controls keep their larger targets.

The source changes are in `344f960c` and `49c383c8`. Four representative screens generated 194 enabled gradient-button samples that met AA text contrast at both gradient endpoints. Focus, press, disabled, reduced motion and forced-color behavior were also checked. The screenshot review covered all 299 customer baselines and updated 292. The calendar and pivot captures wait until their fixtures render.

The local reports branch at `8e69b39c` contains 80 French and Arabic reference views in light and dark, six launcher images and 139 live module captures. All 80 reference views fit the viewport with no axe text-contrast violation, and all 40 phone views passed the visible-control hit-area checks. All 139 live module samples rendered content without horizontal page overflow. Both language/device runs opened all 264 gallery entries (528 checks). The standalone gallery also passed 1,056 checks across four French and Arabic desktop and phone configurations.

The live voice setup in `d2229f25` follows the language of each spoken reply. French uses **Mosaid IA**. Standard Arabic and Moroccan Darija use **مساعدك الذكي**, including when the caller changes language during a conversation. All 83 API voice tests and 63 web voice tests passed. The route and WebSocket tests used a simulated voice provider. Pronunciation in a live call remains unverified.

### Final checks for this update

| Check | Result |
| --- | --- |
| Web unit tests | All 1,957 passed across 122 files on Node 24.12.0. The customer unit list shows one row per actual record. The replica test separately verifies its measured placeholder row. |
| Web lint, TypeScript and production build | All passed. First-load JavaScript was 204.2 kB gzipped against the 250 kB budget. |
| Customer Playwright | All 538 applicable cases passed across the full run and targeted rerun, with snapshot updates disabled. Of the 570 configured cases, 534 passed on the first attempt, one production-order case passed on retry, 32 were skipped, and three passed on an isolated rerun. These were the oversized document upload and the French desktop and phone units-of-measure journeys, whose assertions now check for zero filler rows. |
| Admin Playwright | All 9 passed with the local admin and customer APIs. |
| Replica Playwright | 28 passed, 46 failed and 72 were skipped because the Odoo comparison images are absent. All 46 failed measurements matched the previous branch exactly, including the measured values. The same 46 screens also failed on clean main. |
| Real API Playwright | All six journeys passed against local fixture databases. Drive, imports and recommendations passed in the full run. Marchés, projects and the enrolment/login/PIN journey passed on an isolated rerun with the original assertions and timeouts. The standalone import and recommendation API configurations each passed their one journey. |
| Marchés recommendations Playwright configuration | All 49 applicable cases passed on the first attempt. One desktop-only gesture was skipped on phones. Screenshot updates were disabled. |
