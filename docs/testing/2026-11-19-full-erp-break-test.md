# Mosaid — full ERP break test (brief for a Gemini agent swarm)

**Who reads this:** a lead Gemini agent that runs a swarm of test agents.
**Goal:** test every feature of Mosaid on a fake company, try hard to break it, and list every gap.
**Output:** findings only. **Do not fix code, do not commit, do not push, do not deploy.**

Mosaid is an AI ERP for Moroccan small businesses: construction and aménagement, manufacturing, wholesale. The web app copies Odoo's UI, with Mosaid's own brand. French comes first; Arabic (right-to-left) is supported.

---

## 0. Safety rules (read first, they win over everything else)

1. **Local only.** Run everything on this computer. Never touch the real server (<live server>), mosaid.ma, or any outside account (Meta/WhatsApp, Anthropic, Mistral, Hetzner, Nindohost, Odoo).
2. **Fake data only.** Invent every company, person, CIN, ICE, phone number and amount. Never use real people's names, photos or ID numbers. Never read or upload anything from `C:\dev\erp-data\` or from Google Drive.
3. **No spending.** Keep the AI reader on the fake reader (`INBOX_READER` unset, no `ANTHROPIC_API_KEY` / `MISTRAL_API_KEY` in the test stack). Make no paid API call.
4. **No secrets in reports.** Never print keys, passwords, PINs or tokens; write "a PIN was entered".
5. **Read-only on the code.** Agents read the code to understand it, but change nothing in the repository. Reports go to `test-reports/` (see §6). That folder is git-ignored; if it isn't, ignore it locally.
6. **No outside providers.** Never set `ANTHROPIC_API_KEY` or `MISTRAL_API_KEY` in the test stack, and never connect an SMS or e-mail provider. With no key the Marchés AI real client is off (check that it says so, and that nothing is called). With no provider, owner recovery answers `recovery_unavailable` everywhere except the dev server (loopback), which only logs the code. The landing form must send nothing to outside hosts.
7. Breaking the app is the job, but **only inside the local test stack**. Wipe and restart it as often as needed.

---

## 1. Start the app locally

Repository: `C:\dev\moussaid`, on the `main` branch, in a fresh worktree or a clean copy.

### Option A (preferred): the full production stack, locally
```bash
LOCALTEST_KEEP=1 npm run deploy:localtest
```
- Builds the real Docker images: Postgres 16, the API, the web app, Caddy and backups.
- Serves the app at **https://app.mosaid.localhost:18443**, the API at **https://api.mosaid.localhost:18443** and the connector at **https://mcp.mosaid.localhost:18443** and the landing page at **https://mosaid.localhost:18443** (`landing/`, with `/bot/`, `ar.html` and `demo.html`). These are local certificates, so accept the browser warning.
- `LOCALTEST_KEEP=1` keeps the stack running after its own smoke test. Read `deploy/scripts/localtest.sh` for the generated env file (`deploy/.localtest/test.env`) and how it creates the demo company and enrolment link.

### Option B: dev mode
- Postgres 16 in Docker, port 5432.
- `npm --prefix api run migrate`, then `npm --prefix api run start`.
- `npm --prefix web run dev`.
- See `.env.example` and `deploy/mosaid.env.example` for the variables.

### Companies and logins
- `npm --prefix api run seed-demo` creates **"Atelier Démo"**: 30 customers and 60 quotes in every state.
- `npm --prefix api run create-company` creates a new empty company and prints an **owner enrolment link**. Open it, choose a PIN, and you are the owner.
- Create **three fake companies**, one per sector, so the sector-specific apps are covered:
  1. **BTP / aménagement:** "Chantiers Atlas SARL", construction pack ON. Use it for Marchés, Chantiers, Pointage and site stores.
  2. **Manufacturing:** "Menuiserie Souss", construction pack OFF. Use it for Fabrication, the shop floor ("Poste de travail") and bills of materials.
  3. **Wholesale:** "Distribution Draa", for price lists, discount limits, sales reps, credit warnings, the cheque/LCN portfolio and bons de retour.
- In each company, invite users for **every role template**: owner, admin, ventes, achats, comptable, magasinier, chef de chantier, ouvrier, checker, RH, plus a shared shop/site device. Use Paramètres › Utilisateurs and enrol each user. Every role is tested separately.

### Fake data to create, through the UI, per company
At least:
- 40 customers and 25 suppliers (with ICE, IF, RC, addresses)
- 60 products/services, with units, taxes, prices and stock items
- 3 warehouses / site stores
- 15 employees and 10 day workers
- 3 construction sites / projects
- 30 quotes → orders → deliveries → invoices → payments (cash, cheque, LCN, transfer)
- 20 purchase orders → receipts → supplier bills → payments
- stock moves, counts, transfers and scrap
- 5 production runs
- 6 public tenders with lots, papers, cautions and a bordereau
- 2 won contracts with décomptes (one public, one private; one made without a tender)
- 3 CRM opportunities per stage, with activities and one lost reason
- a company search profile and 20 pasted notices for the Recommandés feed (fake text only)
- in the wholesale company: credit limits, 2 sales reps with their own customers, 5 cheques and 3 LCN in the portfolio, 1 bank deposit, 2 bons de retour
- a month of attendance
- inbox uploads: invented PDFs/photos of invoices and delivery notes. Make them yourself; no real documents.

---

## 2. The swarm

The lead agent starts one agent per area below, in parallel. Each agent owns its area, logs in with the roles it needs, and writes one report. Agents must not delete or change data another agent is working on: each one creates its own records, prefixed with its agent id, e.g. `T07-`.

| # | Agent | Area (web app, `web/src/apps/<id>`) |
|---|---|---|
| T01 | Accueil & shell | home tiles, app switcher, search, notifications/activities, chatter, breadcrumbs, filters/group-by/favourites, list/kanban/form/pivot/graph/calendar views, pager, export, empty/error states |
| T02 | Ventes | customers, quotes, sale orders, optional products, PDF quote/order, delivery from order, "À facturer", analysis pivot |
| T03 | Comptabilité | customer invoices, credit notes, supplier bills, payments (all methods), cheque/LCN clearing and bounces, allocation and unallocation, aging, VAT summary, cash registers, money-op PINs |
| T04 | Achats | RFQ / purchase orders (unit price lines), receipts, "Créer une facture", purchase history, supplier prices |
| T05 | Inventaire | items, units/packaging, barcodes, on hand, moves, transfers, scrap, counts, revaluation, reversal, site stores |
| T06 | Fabrication & Poste de travail | production runs, steps, usages to confirm/reject, live workshop, products with steps; the shop-floor screen on a phone size (start / pause / Terminé / used materials) |
| T07 | Marchés publics | tender lifecycle (repère → étude → préparation → déposé → gagné/perdu/annulé), go/no-go, lots, bordereau lines and PDF, papers vault and "Pièces à renouveler", cautions (provisoire, mainlevée, saisie), Checker approvals, late filing, notices import ("Avis publiés"), Marchés AI proposals (fake reader), AI costs page. Recommendations are T20, contracts T19. |
| T08 | Marchés contrats & décomptes | won tender → contract, attachements, décomptes provisoires/définitif, retenue de garantie (7 % cap), révision des prix, avances, pénalités (8 % cap), interest, invoicing from décomptes, buyer figures (details in T19) |
| T09 | Chantiers & Pointage | sites, site requests, direct site receipts and their cancel, site stock privacy 0170/0171 (a site chief or site phone reads only the stores of sites they may see: on hand, moves, counts, transfers, API too; office roles read all; a store of a hidden site never shows in a picker), daily roll call, overtime, signing, validation (four-eyes), new day workers (CIN optional, keep/delete choice on refusal), faces |
| T10 | CRM (basics) | see T18 for the full CRM brief |
| T11 | Documents (Drive) | folders and rights, upload, versions, links to records, doc-type filter ("Pièces de la société"), trash and permanent delete, cancelled-record documents kept (10-year rule) |
| T12 | Projets | projects, tasks, timesheets, costs |
| T13 | Boîte de réception | uploads, classes, fake reading, draft bill/receipt creation, reclassify, retry, reject; **bin (0116):** "Supprimer" puts the item (all pages) in the bin for 30 days, restore within 30 days, purge after 30 days (move the clock in the test DB only); who may delete (sender on their own open item; `inbox.process` on open/rejected; never drafted/done, never while reading); binned items vanish from every list and file access; audit rows masked |
| T14 | Contacts, Employés, Paramètres | contacts, employee files (RH folder, CIN visibility), company legal details (PIN), users and roles, devices, enrolment codes, face photos, plan/trial. **Construction pack switch (0175):** owner only + PIN; off hides and never deletes; `me.permissions` loses the 9 pack codes; **in `pack_off` (403): Chantiers, Pointage, site stores, tenders, tender notices, Marchés AI, the Checker checks on tenders, contracts and décomptes, recommendations**; AI budget/usage reads stay open; switch back on and check the data is all there. **Face login (0155/0156):** shared shop/site device shows faces; tap face + own PIN → 30-minute session; 2 minutes idle → back to faces; **owners and admins never appear on the tiles**; lock-out escalation (5 wrong PINs → 15 min, then 30, 60 … doubled, max 24 h, a good PIN resets); `people.unlock_now` (PIN); a lock-out notice (bell) to every owner/admin; **owner recovery** by phone or e-mail with a 6-digit code (10 min, 5 tries, 3 codes an hour, 6 a day, same answer for any contact), recovery e-mail set in Paramètres (PIN): with no provider the answer is `recovery_unavailable` outside dev (only the dev loopback server logs the code) |
| T15 | Vérification (Checker) | waiting checks, approve/reject, stale (`expectedRev`), self-approval rules, worker identity checks |
| T16 | Wholesale (basics) | price lists, discount limits. The G3–G6 extras are T21. |
| T17 | Connector (MCP) | at `https://mcp.mosaid.localhost:18443`: OAuth sign-in with PKCE, the consent page, read tools, draft tools; check it can never post, pay, move stock or send. Use the MCP SDK test client only, never a real Claude/ChatGPT account. |
| T18 | CRM (0145) | opportunities pipeline: stages kanban (won stage, fold), lost reasons, tags, activities and reminders, "Nouveau devis" from a card (draft quote; needs `sales.manage` and a customer, else `customer_required`), link to quotes and contacts. Rights: `crm.view` (own cards only), `crm.view_all`, `crm.manage`, `crm.configure` (company-wide stages and lost reasons, admin only). Test every role: ventes, a rep, checker, ouvrier. Pack off must not hide CRM. |
| T19 | Contrats, décomptes & Dossier du marché (MP3, 0130–0134, 0176, 0185) | **Contracts:** "Créer le marché" from a won tender, terms (retenue 7 % of TTC and capped, caution 3 %, penalty per mille per day with its cap, payment days), service orders (stop / restart move the deadline), avenants (approved ones change the current amount), guarantees, receptions. **Décomptes:** attachement → décompte computed on the server only (cumulative, VAT per instalment, retenue, penalty, interest, advance, period = cumulative − previous), ours vs buyer figures with the gap rows, the person who records buyer figures cannot approve, Checker on terms and approved figures, figures frozen once invoiced, a cancelled invoice reopens the décompte. **Invoicing:** "Créer la facture" asks a PIN, is replay-safe, makes a draft invoice per VAT rate plus holdbacks. Payment clock and moratory interest per quarter (a missing rate shows nothing, never a guess). Private contracts say "Situation / Client". **Dossier du marché** (smart button "Dossier" on the contract): amount (initial + approved avenants), billed, paid, still to collect, money blocked (retenue + cautions), next dates; **costs and margin only for `costs.view`** (others must not see them, check the API too); margin is on **work done**, not billed; "Travaux réalisés non facturés" line; the fallback label when no budget exists (expected margin empty, not 0); caution lines only for `tenders.view`; another company's contract id → `not_found`. Check every figure by hand to the centime. |
| T20 | Marchés recommendations (0180–0184) | "Recommandés" feed in the style of LinkedIn jobs: score and "Pourquoi cet avis vous est recommandé" (the reasons must match the real notice), **Suivre / Masquer / Créer l'appel d'offres** (Suivis / Masqués / Écartés tabs; follow once; marks feed the score), "Avis similaires", filters, sorts and chips, "Nouveau" per person, "Mes alertes" (saved searches, max 20), paper alerts, digest, completeness meter of the search profile, "À surveiller", capacity. **Analyse** (Gagné / perdu, Prix, Anciens résultats): paste or type up to 500 old results (all or nothing, 501 refused), TTC vs HT rows, price position vs the winner; **public contracts made alone and not résiliés count as wins**, private ones do not. **Cold start:** a company with no profile and no history must still get a sensible feed and a clear message. **Company wall:** company A's marks, profile, alerts and history never reach company B (only the notice table itself is shared). Also: one-letter words, accents, Arabic, 10 000-character text, 5 000 open notices (speed). **Pack off:** every `marches_reco.*` call answers 403 `pack_off`. |
| T21 | Wholesale extras (G3–G6, 0165–0169) | **Credit warning:** customer credit limit and max overdue days, warn at `credit_warn_pct` (80 %); exposure = open invoices + pending cheques/LCN + delivered not invoiced + open orders − bons de retour; **warn only** (orange alert, confirm still allowed). The **credit hold** (blocking) is coming, not built: record what happens today and list it as a GAP. **Sales reps:** `sales.own`, a rep sees only their customers, quotes and orders, per-role and per-person discount maximum, "Envoyer au bureau", delivery zones, visit note, "Mes clients" on the phone, analysis by salesperson; a limited rep must not read other price lists or other reps' customers (API too). **Portfolio and deposits:** cheque/LCN portfolio, "remises en banque" REM-YYYY-NNNN (PIN), bounce after deposit. **Relevé client** (statement) and late supplier bills (60/120 days). **Bons de retour:** BR-YYYY-NNNN from a posted delivery note before the invoice (after the invoice: a credit note), valued at average cost, `over_returned`, `return_invoiced`, no return to an inactive location, stock and credit exposure reconcile after returns. |
| T22 | Landing & public form (`landing/`) | pages: FR `index.html`, AR `ar.html` (right-to-left, real Arabic, FR and AR link to each other), `/bot/` page (names MosaidBot, contact line), `demo.html` (no JS), `demande-recue.html`, `legal.html`; phone and desktop, no broken links or images, nothing sent to outside hosts, reduced-motion respected. **"Parlez à notre équipe" form** → `POST /v1/public/demo-request`: strict validation (ICE exactly 15 digits, spaces dropped; bad e-mail; empty; too long; HTML; 8 KB cap), the **honeypot** `site_web` (same success answer, nothing stored), **rate limit** (default 10 tries an hour per IP, every try counts), **duplicates** (same e-mail + ICE within 24 h → `already_received`, stored once), **CORS** (only the allowed origins, no credentials; a wrong Origin or `Origin: null` is refused or sent back safely), answers never echo values, no-JS fallback redirects only to our own pages. Check the stored rows read-only (`public.demo_requests`: no IP, no user agent, no company), that app roles cannot read them, and the **12-month retention** (a row older than 12 months must be purged; if no purge exists, report it). |
| T23 | Excel / CSV imports (0195–0199), **if present on main** | Check first whether "Importer" exists (`data.import`, an imports op file in `contract/src/ops/`, migration 0195). If not, write "not on main" and stop; do not invent results. If yes: targets clients, fournisseurs, articles, stock d'ouverture, factures impayées d'ouverture, employés et journaliers, tarifs de gros, bordereau (pack). **File security:** `.xlsm` with macros, old `.xls`, a renamed `.exe` or `.pdf`, encrypted xlsx, a zip bomb (honest and lying sizes: refused fast, the API still answers), XML with `<!DOCTYPE>`, a huge sheet (over 5 MB, over 5 000 rows; 1 000 for opening invoices, 500 for a bordereau; 60 columns; 2 000 characters a cell), **formulas** in cells (`=1+1`, `=HYPERLINK(...)`: never run, and neutralised in the error file and templates). **Flow:** "Tester" (dry run) saves nothing and lists every problem by line in French; "Importer" asks a **PIN**; **replay** (same file twice → `already_imported`, no duplicates; a crash mid-run then a retry); progress on long files; the file is not kept, its rows go within 24 h. **Money:** opening invoices ask the expected total (mismatch → `totals_mismatch`, nothing written; one bad row → nothing written); **opening balances and opening stock must not count as revenue or VAT** (check the sales and VAT reports, the aging and the stock value). **Legal ids:** ICE 15 digits, IF 6–10, RC, Patente/TP 5–12, CNSS, RIB 24 digits, duplicates inside the file and against existing records. **Employees:** CIN never printed in full in logs or reports; the **"Photo manquante"** list for imported workers with no face photo. Rights: only `data.import` (owner and admin); pack off → `pack_off` for bordereau and site stock targets. |
| T24 | Identifiants & première connexion (0193–0194, credential onboarding) | **Access sheet:** `create-company` (two people: set-up admin + sleeping owner seat) and Paramètres › Utilisateurs "Générer des identifiants" (PIN): identifier = phone, temporary password `XXXX-XXXX-XXXX`, 7 days, single use, a new sheet kills the old one, shown once (gone after closing the dialog, never in storage/URL). **First connection:** password login → e-mail ×2 → own password ×2 (12+ characters; refused: the temporary one, name, phone, e-mail part, company name, "mosaid", common passwords, one repeated character, runs) → PIN → signed in; nothing opens before set-up (every op 401, `GET /v1/web/session` = `needs_setup`). **New computer:** password + PIN; unconfirmed browser dies after 15 min; max 3. **Brute force:** 5 wrong passwords → 15 min, then 30, 60 … 24 h (never "until unlocked"), the PIN of an already set-up computer still works, wrong passwords never touch the PIN counters; unknown / locked / expired / used / two-company / shop logins all answer the same `401 invalid_login`; per-IP and per-identifier 429; 20 parallel tries = at most 5 compared. **Session fixation & CSRF:** planted device/session cookies never adopted; every new route refused without `X-Mosaid-Web` / with a foreign Origin / `Sec-Fetch-Site: cross-site` before any counting. **Shared tablet** refuses password login (`shared_device`). **Owner seat:** the set-up admin can never issue a sheet for the owner, give the owner role, edit roles or wake the seat (owner recovery gives nothing to a sleeping seat); only `issue-credentials --confirm --confirm-phone-tail` (Mosaid, after a call-back). **Step-up:** money ops still ask the PIN after 5 min; the password is never accepted as a PIN. **S4 (switched off):** "Mot de passe oublié ?" hidden and `recovery_unavailable` without a provider; change password in Mon profil (PIN + current password); e-mail "claim" (a confirmed address beats an unconfirmed copy); 30 codes a day per company. Grep the test database: no clear or temporary password anywhere (events, audit, client_events, logs). |
| X1 | Security & permissions | for every role × every app: what shows and what the API allows. Call the API directly with a lower role's session (`POST /v1/op/<name>`). Look for cross-company leaks (two companies), IDOR (other company's ids), PIN/step-up bypass, enrolment-link reuse, rate limits, file-access rules (`face`, `inbox`, drive kinds), and the connector's limits. |
| X2 | Money & stock integrity | totals to the centime (HT/TVA/TTC, per rate), rounding, discounts, credit notes, partial payments, double-click / retry (clientEventId replay), the same op sent twice in parallel, negative stock, cancelling posted documents. Every report reconciles against the documents. |
| X3 | Concurrency & offline | two browsers editing the same record (stale `rev`), a network cut mid-save (DevTools offline), retries, refresh during a PIN dialog, expired session, a slow 3G profile |
| X4 | Language, layout & phone | French text everywhere (no English or keys), Arabic RTL (`?dir=rtl` or the language switch) on every app, phone (375 px) and tablet sizes, keyboard only, screen reader names, contrast. Times shown in Casablanca time (the web never converts times). |
| X5 | Data & privacy | what each role can see of CIN, wages, faces, phone numbers, inbox pages, audit logs; delete flows (CIN delete is forever, inbox bin purge after 30 days); what leaves the server (nothing in the test stack) |
| X6 | Gap hunter vs Odoo | for each app, compare with the matching Odoo 18/19 app from public docs/demo, read-only; never sign in to a real Odoo. List missing screens, buttons, fields, reports and flows a Moroccan SME would expect. |

---

## 3. How each agent works

1. **Read** the app's code first (`web/src/apps/<id>/`, its ops in `contract/src/ops/`, its SQL in `db/migrations/`, the plans in `docs/superpowers/plans/`). List every screen, button, field and op.
2. **Happy path:** do each flow end to end as a normal user. Check the numbers by hand.
3. **Break it.** For every input and action, try:
   - empty, too long (10 000 characters), emoji, Arabic, HTML/`<script>`, SQL-ish text (`' OR 1=1 --`)
   - negative, zero and huge amounts; 3 decimals; a comma vs a dot; dates out of range; 29 Feb; Ramadan/Eid
   - a double click, the back button mid-flow, refreshing during save, two tabs, an expired session
   - the wrong role (direct API call), another company's id, a deleted/cancelled record, a stale revision
   - an action out of order (invoice before delivery, pay a cancelled invoice, post twice, cancel after posting)
   - a big file, the wrong file type, a renamed .exe as .pdf, a 40-page PDF
4. **Verify the server's answer,** not just the screen. Use DevTools → Network, and query the test database read-only (`psql` in the test Postgres) to confirm what was written.
5. **Record everything** as you go (§5). Take a screenshot for every finding.

---

## 4. Severity

- **S1 Critical:** money or stock wrong, data visible to the wrong company or role, a write without permission/PIN, data lost, a crash that blocks a core flow.
- **S2 Major:** a core flow broken or wrong, but with a workaround; wrong totals on a report; a security weakness without a proven leak.
- **S3 Minor:** UI bug, wrong text/translation, layout broken on phone/RTL, confusing message.
- **GAP:** a feature a Moroccan SME needs that is missing (against the plans or Odoo).

---

## 5. Finding format (one per finding)

```
### T03-012 [S1] Partial payment on a credit note makes the balance negative
- App / screen: Comptabilité › Clients › Factures
- Role: comptable
- Steps: 1. ... 2. ... 3. ...
- Expected: ...
- Actual: ...
- Server evidence: op `payments.record_once` answered 200; row in `payments` id ...; balance -120,00 DH
- Screenshot: test-reports/T03/T03-012.png
- Code pointer (best guess): db/migrations/00xx_....sql `app.allocate_payment_once`
```

---

## 6. Reports

- Each agent writes `test-reports/<agent>/report.md`: what it covered (every screen/flow ticked), its findings in the format above, and its screenshots.
- The lead agent then writes `test-reports/SUMMARY.md`:
  1. Counts by severity and by app
  2. **All S1 findings first,** each with its one-line cause
  3. A coverage table: app × role × (happy path / break / phone / RTL), marked ✅ / ❌ / not tested
  4. **The gap list,** ranked by what a pilot company would hit first
  5. What could not be tested and why
- Do not mark anything "passed" that was not actually run.

---

## 7. Done when

- All 29 agents (T01–T23, X1–X6) have a report. T23 may report "not on main" if imports are not merged.
- Every app has been opened with every role.
- The three fake companies hold the data in §1.
- `test-reports/SUMMARY.md` exists, with the coverage table and the ranked gaps.
- The test stack is stopped (`docker compose -p mosaid-lt ... down -v`), unless Ali asks to keep it.
