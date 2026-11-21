# Customer app design review

Ali’s dashboard reference is implemented on Accueil. The desktop layout uses the Mosaid logo, the existing Archivo and IBM Plex Sans Arabic fonts, an indigo banner with locally packaged artwork, four headline figures, monthly sales analysis, a receivables breakdown and upcoming tender deadlines. Each panel uses the member’s permissions and the existing API. The education labels and sample figures are replaced with Mosaid’s own records. [Approved reference](https://dribbble.com/shots/27615859-Student-Management-Dashboard-UI-UX-Education-Admin-Panel-Design)

Applications remains the opening grid unless the member chooses Accueil. The signed-in toolbar provides Home and Back on desktop and phone. A quote preview returns to the record, then to its filtered list. A direct record link has its own return path. Leaving an edited form uses the existing unsaved-changes guard. Arabic mirrors the rail, controls and back arrow. References and amounts retain their reading order.

## Visual comparison

Positions are CSS pixels on the French owner dashboard at 1300 × 940. The public shot is a static design. Content, inventory of allowed apps, financial values and translated text vary with the account.

| Element | Reference | Customer app |
| --- | --- | --- |
| Rail | x 22, width 227 | x 22, width 228 |
| Banner | x 272, y 115, 1006 × 168 | x 272, y 116, 1006 × 168 |
| Metric row | y 306, height 152 | y 306, height 152 |
| Chart and summary | y 480, widths about 700 and 285 | y 480, widths 699 and 285 |
| Table | y 815 | y 819 |

## Screenshot index

The local branch `codex/app-design-reports` holds the full index and PNGs at `test-reports/app-design/`. The image commit is `cba99a46`. Each filename below exists under `{before,after,after-dark}/{fr,ar}/{desktop,phone}/`. This gives 32 requested before images, 32 matching after images and 32 dark-theme images. Twelve additional Accueil images show the reference dashboard in the same combinations.

| Screen | Filename |
| --- | --- |
| Home app grid | `home.png` |
| Quotes list | `list.png` |
| Draft quote form | `quote.png` |
| Posted invoice | `invoice.png` |
| Stock overview | `stock.png` |
| Tenders | `tenders.png` |
| General settings | `settings.png` |
| PIN dialog | `pin.png` |
| Accueil dashboard | `accueil.png` |

The reports use invented company records and a fixed Casablanca date. Use the local reports worktree to open the index, or run `git show codex/app-design-reports:test-reports/app-design/README.md`.

## Verification

| Check | Result |
| --- | --- |
| Full web Vitest suite | 1,955 passed across 122 files on Node 24.12.0. |
| TypeScript and lint | `npm run typecheck` and `npm run lint` passed. |
| Production build | 204.1 kB compressed on first load against the 250 kB budget. The customer bundle passed the admin-code exclusion check. |
| Customer Playwright | 536 passed, 32 skipped by the existing project conditions, 0 failed. Ran against the production build with snapshot updates disabled. The separate recommendation configuration repeated 47 passes and 1 project-specific skip. |
| Real API browser journeys | All six passed together. The tender test checks the current award action and persisted stage. The analysis test verifies that adding a loss increases the existing decision count by one. The Drive test waits until the version-upload control is enabled after a move. |
| Separate admin, imports and recommendation API configurations | 9 admin tests, 1 import test and 1 recommendation test passed. The last two also run in the six real API journeys. |
| Back and Home | Opened each of 18 granted apps from the grid and returned via the visible Back control at widths of 320, 650 and 1300 CSS px, in both French and Arabic. All 108 round trips passed with reduced motion enabled. |
| Contrast and reflow | Axe found zero text-contrast violations in 72 captures covering nine screens, two languages, two sizes and two themes. All 72 fit the viewport. The same nine screens fit at 320 CSS px in both languages. A 650 px viewport also exercised the reflow width of a 1300 px desktop at 200% zoom. |
| Phone tap targets | All fully visible enabled controls checked on the 36 phone views had a hit area of at least 44 × 44 CSS px, including associated labels. When the PIN dialog was open the check covered the modal controls. |
| Browser accessibility tree and keyboard | Inspected nine screens in French desktop and Arabic phone layouts. The PIN dialog traps Tab, closes on Escape and returns focus to the setting that opened it. |
| Odoo replica comparisons | 28 passed, 46 failed, 72 skipped. All 46 failing geometry comparisons also failed on clean main at `5c540503` in the same browser. Clean main had 47 failures. The 72 skipped edge comparisons require reference images absent from the checkout. |
| Visual regression images | Reviewed 299 screenshot baselines. The orders-list capture now waits for its first real row so a loading skeleton cannot become the approved list image. |

The machine’s Node 24.22.3 time-zone data differs from the Casablanca dates assumed in four existing tests, also reproduced on clean main. The full Vitest result above uses Node 24.12.0 with tzdata 2025b. The app continues to use the runtime’s Casablanca time zone. The accessibility checks cover rendered views and keyboard behavior. A listening session with a French or Arabic screen-reader user remains unverified.
