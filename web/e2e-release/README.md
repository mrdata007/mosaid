# R4 hunter kit

From the repository root, run the following with Node 24 after installing the locked dependencies in `contract`, `knowledge`, `db`, `api` and `web` (`npm ci` in each directory).

```sh
cd web
npx playwright install --with-deps chromium
cd ..
export R4_ALLOW_TARGET=127.0.0.1
node tools/r4-hunt.mjs --keep
```

The script builds the app and starts a disposable local database, API, admin API and browser preview. It prints a private output directory. With `--keep`, the terminal holds the local stack open for hunters after preparation. Press Enter to finish. Omit `--keep` for an unattended rehearsal. `--grep wholesaler` prepares just the two wholesale companies. `R4_OUTPUT_DIR` selects the parent directory. Each invocation creates a fresh subdirectory and new identities.

| Trade | From zero | By import | Prepared trade data |
| --- | --- | --- | --- |
| Négoce | French desktop | Arabic phone | Wholesale item with a carton of ten |
| BTP | Arabic phone | French desktop | Marchés tier, construction pack and chantier |
| Atelier / fabrication | French desktop | Arabic phone | Two-step manufacturing product |
| Services | Arabic phone | French desktop | Customer project and a consulting invoice line |

Phones use Arabic RTL at 375 × 812, with touch enabled. Desktops use French at 1280 × 800. Both entry paths submit the public demo form, convert that specific lead in the admin service, and register its new company in the existing synthetic-company registry. The owner completes first login and the welcome guide in the browser. A second enrolled browser chooses its own staff PIN and approves the invoice. Each run ends on the posted invoice in the app. If the optional welcome misses its display deadline, the hunter script follows the visible guide link on Accueil and records what happened in the checklist and `result.json`. The catalogue test checks the automatic welcome path.

Each import run uploads the generated customer workbook and supplier, item and opening-balance CSVs. Before posting, the kit checks customer receivables of 125.50 MAD and supplier payables of 73.25 MAD. The previous invoice and credit-note numbers are 41 and 8 for the Casablanca business year. The first imported-path invoice is 42. The zero-path invoice is 1.

In PowerShell, set the local approval with `$env:R4_ALLOW_TARGET = '127.0.0.1'` before running the kit or the Playwright config.

## Use a prepared company

Open its `checklist.md`. The checklist records the company, path, language, width, SHA and run identifier. `result.json` contains the posted invoice ID and number. A checklist without a result identifies an incomplete preparation. `access.json` contains the synthetic owner login, password and both PINs. `owner-device.json` and `checker-device.json` restore their respective enrolled browsers.

To open an enrolled browser, run this from `web`, substituting the actual path and target origin. Use `checker-device.json` for staff. Use `--viewport-size="1280,800"` and `?lang=fr` for a desktop assignment.

```sh
npx playwright open --load-storage="/path/to/company/owner-device.json" --viewport-size="375,812" "http://127.0.0.1:4395/?lang=ar"
```

After each attempt, mark the checklist and add the issue URL or observed result. The S1, S2 and S3 links open GitHub with the real repository labels and a prefilled reproduction form. Include the expected and observed result, frequency, and redacted evidence. Keep the access files, storage states and admin cookie private. Record the round and issue links in [the swarm log](https://github.com/mrdata007/mosaid/issues/92).

## Run against the designated release target

Use an isolated staging host. Set `R4_ALLOW_TARGET` to its exact hostname and use that hostname for the app, public form and admin origins (ports may differ). A loopback database tunnel is also supported. Both entry points always refuse `mosaid.ma`, all its subdomains and `2.31.160.130`.

Set `R4_APP_ORIGIN`, `R4_SITE_ORIGIN` and `R4_ADMIN_ORIGIN` to the exact app, public form and admin origins. Set `R4_ADMIN_COOKIE` to an authenticated admin session and `R4_DATABASE_URL` to an operator connection on that same target. The operator connection marks only the newly converted company by matching its lead ID, company ID, generated name and synthetic email. The database guards for test companies then apply. All account setup and business data use the regular product routes. Set `R4_SHA` to the full deployed commit confirmed by the lead.

Run `node tools/r4-hunt.mjs`. The target keeps the prepared companies after exit. The normal demo and admin rate limits apply. For a partial round, preserve successful checklists and select the remaining profile and path with `--grep`. The freeze plan counts rounds on the designated frozen commit and records them in the swarm log.

## Release checks

From `web`, after `npm run build`, set `R4_ALLOW_TARGET=127.0.0.1` and use `npx playwright test -c playwright.release-check.config.ts` to run the local hunt, proposals, consent, scanning and trial tests. Run the date rollover and catalogue references from `api` with `npx vitest run test/release-year-change.test.ts test/release-catalogue.test.ts`. The CI backup job also runs the two-date restore in the release ops container with PostgreSQL 16, real encrypted dumps and Drive files.
