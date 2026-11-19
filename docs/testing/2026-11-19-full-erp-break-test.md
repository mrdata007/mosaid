# Mosaid — full ERP break test (brief for a Gemini agent swarm)

**Who reads this:** a lead Gemini agent that runs a swarm of test agents.
**Goal:** test every feature of Mosaid on a fake company, try hard to break it, and list every gap.
**Output:** findings only. **Do not fix code, do not commit, do not push, do not deploy.**

Mosaid is an AI ERP for Moroccan small businesses: construction and aménagement, manufacturing, wholesale. The web app copies Odoo's UI, with Mosaid's own brand. French comes first; Arabic (right-to-left) is supported.

---

## 0. Safety rules (read first, they win over everything else)

1. **Local only.** Run everything on this computer. Never touch the real server (2.31.160.130), mosaid.ma, or any outside account (Meta/WhatsApp, Anthropic, Mistral, Hetzner, Nindohost, Odoo).
2. **Fake data only.** Invent every company, person, CIN, ICE, phone number and amount. Never use real people's names, photos or ID numbers. Never read or upload anything from `C:\dev\erp-data\` or from Google Drive.
3. **No spending.** Keep the AI reader on the fake reader (`INBOX_READER` unset, no `ANTHROPIC_API_KEY` / `MISTRAL_API_KEY` in the test stack). Make no paid API call.
4. **No secrets in reports.** Never print keys, passwords, PINs or tokens; write "a PIN was entered".
5. **Read-only on the code.** Agents read the code to understand it, but change nothing in the repository. Reports go to `test-reports/` (see §6). That folder is git-ignored; if it isn't, ignore it locally.
6. Breaking the app is the job, but **only inside the local test stack**. Wipe and restart it as often as needed.

---

## 1. Start the app locally

Repository: `C:\dev\moussaid`, on the `main` branch, in a fresh worktree or a clean copy.

### Option A (preferred): the full production stack, locally
```bash
LOCALTEST_KEEP=1 npm run deploy:localtest
```
- Builds the real Docker images: Postgres 16, the API, the web app, Caddy and backups.
- Serves the app at **https://app.mosaid.localhost:18443**, the API at **https://api.mosaid.localhost:18443** and the connector at **https://mcp.mosaid.localhost:18443**. These are local certificates, so accept the browser warning.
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
- 2 won contracts with décomptes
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
| T07 | Marchés publics | tender lifecycle (repère → étude → préparation → déposé → gagné/perdu/annulé), go/no-go, lots, bordereau lines and PDF, papers vault and "Pièces à renouveler", cautions (provisoire, mainlevée, saisie), Checker approvals, late filing, notices import ("Avis publiés"), Marchés AI proposals (fake reader), AI costs page |
| T08 | Marchés contrats & décomptes | won tender → contract, attachements, décomptes provisoires/définitif, retenue de garantie (7 % cap), révision des prix, avances, pénalités (8 % cap), interest, invoicing from décomptes, buyer figures |
| T09 | Chantiers & Pointage | sites, site requests, direct site receipts and their cancel, site stock privacy (a site chief sees only their sites), daily roll call, overtime, signing, validation (four-eyes), new day workers (CIN optional, keep/delete choice on refusal), faces |
| T10 | CRM | pipeline, stages kanban, activities, lost reasons, link to quotes and contacts |
| T11 | Documents (Drive) | folders and rights, upload, versions, links to records, doc-type filter ("Pièces de la société"), trash and permanent delete, cancelled-record documents kept (10-year rule) |
| T12 | Projets | projects, tasks, timesheets, costs |
| T13 | Boîte de réception | uploads, classes, fake reading, draft bill/receipt creation, reclassify, retry, reject, bin (30-day) and restore |
| T14 | Contacts, Employés, Paramètres | contacts, employee files (RH folder, CIN visibility), company legal details (PIN), users and roles, devices, enrolment codes, face photos, construction-pack switch, plan/trial |
| T15 | Vérification (Checker) | waiting checks, approve/reject, stale (`expectedRev`), self-approval rules, worker identity checks |
| T16 | Wholesale | price lists, discount limits, sales reps restricted to their customers, credit warning, cheque/LCN portfolio, bon de retour (and the credit total after returns) |
| T17 | Connector (MCP) | at `https://mcp.mosaid.localhost:18443`: OAuth sign-in with PKCE, the consent page, read tools, draft tools; check it can never post, pay, move stock or send. Use the MCP SDK test client only, never a real Claude/ChatGPT account. |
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

- All 23 agents (T01–T17, X1–X6) have a report.
- Every app has been opened with every role.
- The three fake companies hold the data in §1.
- `test-reports/SUMMARY.md` exists, with the coverage table and the ranked gaps.
- The test stack is stopped (`docker compose -p mosaid-lt ... down -v`), unless Ali asks to keep it.
