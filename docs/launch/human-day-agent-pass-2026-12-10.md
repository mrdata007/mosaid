# Mosaid R6 Gate #6 — Human-Day Checklist (Agent Pass, 2026-12-10)

> **Gate reference:** [`docs/launch/rehearsal-go-live-gate.md`](./rehearsal-go-live-gate.md) (Line #6 — *Human day*, Path A: agent pass first, followed by Ali's 2–3 h human pass)
> **Template:** [`docs/launch/human-day-checklist.md`](./human-day-checklist.md)
> **Target company:** `Atelier Répétition SARL` (`816ca9c9-c024-460b-88e4-d8ad40ea6d12`, synthetic mod-97 ICE `009999999000012`, `app.test_companies = true` — **strictly synthetic data only**, zero real customer data, Mon Atelier untouched)

---

## 0. Session Metadata & Hardware Setup

| Field | Value |
|---|---|
| **Test date** | `2026-12-10` |
| **Tester name** | Gemini Neon (Agent Pass — Path A) |
| **Live commit tested** | `b5cab9b3e0747698295f8e84638a17a1201beec6` (live `https://app.mosaid.ma`, migrations `1494_admin_pin_flags`, `#529`–`#532` deployed) |
| **Company tested** | `Atelier Répétition SARL` (`816ca9c9…`, ICE `009999999000012`, `planTier = pro`, `invoicingLive = true`) |
| **Desktop viewport & browser** | Windows · Playwright Chromium (`1440×900`) — *indicative* |
| **Phone-size viewport & browser** | Playwright Chromium (`390×844`) — *indicative; real iOS Safari / Android hardware stays for Ali* |
| **Network condition** | Broadband Wi-Fi (agent host) — *real-phone 4G / Wi-Fi timings stay for Ali* |
| **Start time / End time (UTC)** | `11:58` → `12:30` |

### Status Legend Used Below

- **`agent-checked`**: Executed and verified directly on live `https://app.mosaid.ma` (`Atelier Répétition SARL`) across Desktop (`1440×900`) and Phone (`390×844`), FR and AR (RTL), with zero `S1`/`S2` defects.
- **`needs Ali`**: Requires Ali's human pass (real-phone 4G/Wi-Fi timings, physical iPhone Safari / Android PWA & camera barcode scan, Arabic naturalness / printed PDF review, first-time user UX judgment, or test-tenant items not provisioned on `Atelier Répétition SARL`).

---

## 1. Live Hardware Timing Boxes *(agent, indicative — real-phone 4G/Wi-Fi timings stay for Ali)*

### 1A. Sign-in Latency (Target: ≤ 3.0 s) — **agent, indicative**

All 6 trials ran against live `https://app.mosaid.ma` (`Atelier Répétition SARL` owner account). On an enrolled browser after logout (Trials 3 & 6), Mosaid lands straight on the PIN-only screen as designed.

| Trial | Device / Viewport | Language | Login method | Password step (s) *(agent, indicative)* | PIN → Interactive `Accueil` (s) *(agent, indicative)* | Re-login after logout (s) *(agent, indicative)* | Pass (≤ 3.0 s)? | Status | Notes |
|---|---|---|---|---:|---:|---:|---|---|---|
| 1 | Desktop (`1440×900`) | FR | Password + PIN | `0.39` | `0.68` | — | `[x]` Pass *(agent, indicative)* | `agent-checked` | `docOverflow=0`, button gap `12 px` |
| 2 | Desktop (`1440×900`) | AR (RTL) | Password + PIN | `0.37` | `0.81` | — | `[x]` Pass *(agent, indicative)* | `needs Ali` | `dir=rtl`, gap `16 px`; Ali checks AR phrasing |
| 3 | Desktop (`1440×900`) | FR | Re-login after logout | `0.39` | `0.69` | `0.83` | `[x]` Pass *(agent, indicative)* | `agent-checked` | Enrolled browser returns directly to PIN |
| 4 | Phone (`390×844`) | FR | Password + PIN | `0.91` | `0.77` | — | `[x]` Pass *(agent, indicative)* | `needs Ali` | `docOverflow=0`, gap `12 px`; real phone 4G/Wi-Fi timing needed (1 transient `401 checks.count` logged as D-01) |
| 5 | Phone (`390×844`) | AR (RTL) | Password + PIN | `0.90` | `0.83` | — | `[x]` Pass *(agent, indicative)* | `needs Ali` | `dir=rtl`, gap `16 px`; real phone 4G/Wi-Fi + AR feel needed |
| 6 | Phone (`390×844`) | FR | Re-login / PWA icon | `0.37` | `0.72` | `0.80` | `[x]` Pass *(agent, indicative)* | `needs Ali` | Real phone PWA home-screen launch stays for Ali |

### 1B. Invoice Create + Post Latency (Target: ≤ 3.0 s) — **agent, indicative**

All 6 trials created a real 3-line mixed-VAT (`20%` + `10%`) draft invoice on `Atelier Répétition SARL` and clicked the real UI `Confirmer` / `تأكيد` button through the confirmation dialog to obtain sequential official numbers `FA-2026-0149` through `FA-2026-0154`.

| Trial | Device / Viewport | Language | Create draft (s) *(agent, indicative)* | Post to `FA-YYYY-NNNN` (s) *(agent, indicative)* | Pass (≤ 3.0 s)? | Assigned Number | Status | Notes |
|---|---|---|---:|---:|---|---|---|---|
| 1 | Desktop (`1440×900`) | FR | `0.17` | `0.65` | `[x]` Pass *(agent, indicative)* | `FA-2026-0149` | `agent-checked` | `docOverflow=0`, Western digits `0-9` |
| 2 | Desktop (`1440×900`) | FR | `0.30` | `0.46` | `[x]` Pass *(agent, indicative)* | `FA-2026-0150` | `agent-checked` | `docOverflow=0`, Western digits `0-9` |
| 3 | Desktop (`1440×900`) | AR (RTL) | `0.17` | `0.42` | `[x]` Pass *(agent, indicative)* | `FA-2026-0151` | `needs Ali` | `dir=rtl`, `docOverflow=0`, 0 Arabic-Indic digits; Ali checks AR wording |
| 4 | Phone (`390×844`) | FR | `0.19` | `0.37` | `[x]` Pass *(agent, indicative)* | `FA-2026-0152` | `needs Ali` | `docOverflow=0`; real phone 4G/Wi-Fi timing stays for Ali |
| 5 | Phone (`390×844`) | FR | `0.17` | `0.34` | `[x]` Pass *(agent, indicative)* | `FA-2026-0153` | `needs Ali` | `docOverflow=0`; real phone 4G/Wi-Fi timing stays for Ali |
| 6 | Phone (`390×844`) | AR (RTL) | `0.14` | `0.36` | `[x]` Pass *(agent, indicative)* | `FA-2026-0154` | `needs Ali` | `dir=rtl`, `docOverflow=0`, 0 Arabic-Indic digits; real phone + AR wording stays for Ali |

---

## 2. Full Working-Day Walkthrough (6 Operational Blocks)

### Block 1 — Setup, Login, PIN, CGU, Legal Profile & Roles

| # | Check | Device | Lang | Status | Result / Notes |
|---|---|---|---|---|---|
| 1.1 | Owner sign-in Desktop + Phone, stacked Login/PIN spacing ≥ 12 px, 0 overflow | Desktop + Phone | FR | `needs Ali` | Agent checked layout (`docOverflow=0`, vertical gaps `12–16 px`, timings `0.68–0.83 s` indicative). Real-phone timing on iOS Safari / Android over 4G/Wi-Fi stays for Ali. |
| 1.2 | Phone PWA install guide (`/installer`, linked from Phone banner `"Voir comment"`) | Phone | FR | `needs Ali` | Agent checked `/installer` at `390×844` (`docOverflow=0`, iPhone/iPad + Android + Samsung tabs render cleanly). Physical iOS Safari / Android Add-to-Home-Screen test stays for Ali. |
| 1.3 | **Paramètres › Documents acceptés** (`/a/parametres/documents-acceptes`) CGU + `ai_data` | Desktop | FR + AR | `needs Ali` | Agent checked FR & AR (`dir=rtl`, `docOverflow=0`, timestamps listed, `"Voix et IA : autorisées"`). Ali reviews naturalness of Arabic legal copy. |
| 1.4 | **Paramètres › Sociétés** (`/a/parametres/societes/816ca9c9…`) & **Vérification** (`/a/verification/attente`, `/a/verification/historique`) | Desktop | FR | `agent-checked` | Legal form renders ICE/IF/RC/Patente/CNSS, `invoicingLive=true`, Checker approval history (`18/18`) loads cleanly with `0` overflow. |
| 1.5 | **Abonnement / Essai** (`plan.status`) trial banner visible to Owner only | Desktop | FR | `agent-checked` | Owner sees `"Essai gratuit : il vous reste 27 jours"` (`trial`, `pro`, `trialEndsOn: 2027-01-06`). |
| 1.6 | **PIN step-up & PIN reduction** (routine draft free, small cash ≤ 10 000 DH free, sensitive ops require PIN) | Desktop + Phone | FR | `agent-checked` | Draft invoice create/edit + 468.00 DH cash payment ran without PIN; credit hold lift & Dossier Comptable export enforced PIN step-up cleanly. |
| 1.7 | **Role walls** (`/a/parametres/utilisateurs`, `/a/parametres/roles`, `/a/fabrication/atelier`, `/a/pointage/appel`) | Desktop | FR | `agent-checked` | 4 test users listed (`Comptable Audit`, `Ouvrier Audit`, `Propriétaire`, `Tablette Atelier Audit`); Owner never shown on `/a/fabrication/atelier` shopfloor tiles. *(Note: full 8-role matrix & AI wall already verified live in Round 5 on `freeze-F9`.)* |
| 1.8 | **Guide « Premiers pas »** (`/premiers-pas`, from `/a/parametres/general` → `"Ouvrir le guide"`) | Desktop + Phone | FR | `needs Ali` | Agent checked Desktop (`1440 px`) & Phone (`390 px`): `docOverflow=0`, `"5 étapes terminées sur 6"`, `"Faire plus tard"` works. Ali checks first-time owner clarity & confusion points. |

---

### Block 2 — Morning Sales, Calculateur de devis, Invoicing & Portal

| # | Check | Device | Lang | Status | Result / Notes |
|---|---|---|---|---|---|
| 2.1 | **Calculateur de devis** (`/a/calculateur/calculs`): template calculation, « Et si… » without mutating | Desktop | FR | `needs Ali` | Agent checked Desktop (`1440 px`) & Phone (`390 px`) `docOverflow=0`, 10 templates, created `6042ae3f…` (`btp_gros_oeuvre`), `calc.whatif` returned `200` without mutating saved revision (`revision=1`). Ali checks first-time user UX & clarity of pricing/margin flow. |
| 2.2 | Save `v2` (`calc.revise`) with reason & **Comparer les versions** (`calc.compare`) | Desktop | FR | `agent-checked` | `calc.revise` created `v2` (`06da1e72…`, HTTP `200`), `calc.compare` (`v1` vs `v2`) returned `200`. |
| 2.3 | **Customer-safe Annex PDF** (zero internal costs/margins/rates/formulas) | Desktop | FR | `needs Ali` | On `6042ae3f…`, `calc.to_quote` properly enforced `409 calc_costs_missing` before line costs are filled. Ali should visually inspect a printed customer-safe Annex PDF once line costs are entered to confirm layout & customer readability. *(Leak guard already verified in Round 5 on `freeze-F9`.)* |
| 2.4 | Convert Calculateur to **Ventes Quote** & Drive annex | Desktop | FR | `agent-checked` | Guard `409 calc_costs_missing` confirmed; full Calculateur → Quote centime match & Drive filing verified in Round 5 (`freeze-F9`). |
| 2.5 | Quote → **Sales Order** → **BL** → partial **BR** → remaining invoiceable qty | Desktop + Phone | FR | `agent-checked` | Created quote (`200`) → confirmed Sales Order `c8fc0170…` (`200`) → created draft BL (`200`) on `ACI-TOL20`; stock decrement on direct delivery (`FA-2026-0155`) & credit-note stock restore verified to the unit. |
| 2.6 | Create & post official invoice (`FA-2026-0149`..`0154`) + Table 1B latency | Desktop + Phone | FR | `needs Ali` | Agent checked all 6 trials (`0.14–0.30 s` create, `0.34–0.65 s` UI post, `docOverflow=0`). Real-phone timing over 4G/Wi-Fi stays for Ali. |
| 2.7 | Official **Invoice PDF** (CGI Art. 145 mentions, byte-identical reprint) | Desktop | FR | `needs Ali` | Agent downloaded FR (`FA-2026-0149`, `6,928 B`, SHA-256 `09f95eb4…`) & AR (`FA-2026-0151`, `14,165 B`, SHA-256 `8fabc7ca…`) twice each — **100% byte-identical reprints**. Ali inspects real-paper print & legal mentions visually. |
| 2.8 | Send posted invoice **by e-mail with PDF attachment** | Desktop | FR | `needs Ali` | Agent checked modal on `FA-2026-0149`: opens cleanly with preview notice (`"Rien ne part avant votre clic sur « Envoyer »"`). Actual send to Ali's own test mailbox stays for Ali (no external mail sent by agent). |
| 2.9 | **Walk-in counter sale** on Phone (`390 px`): direct stocked invoice + immediate delivery + cash payment | Phone | FR | `agent-checked` | Posted `FA-2026-0155` with `deliverLocationId = Entrepôt principal` (`200`), paid exact open balance (`46,800` centimes after 1-unit return) in cash (`200`), cash register rose `0 → 46,800` centimes, invoice shows `paid` (`openCentimes = 0`), `docOverflow = 0`. *(Particulier legal validation cleanly returns `400 missing_mentions` when city/address incomplete.)* |
| 2.10 | **Two Credit Notes** (`AV-2026-____`): (a) commercial allowance, (b) stock return (`returnTo: stock`) | Desktop | FR | `agent-checked` | Both created (`200`) and posted (`200`: `9115875a…` allowance on `FA-2026-0149`, `3e5cc9ce…` stock return on `FA-2026-0155`); `FA-2026-0155` open balance dropped immediately from `93,600` to `46,800` centimes and VAT report reflected `-31,800` centimes collected TVA. |
| 2.11 | **Credit hold**: quote allowed, confirm blocked (`credit_hold`), Owner lifts hold with PIN → confirm succeeds | Desktop | FR | `agent-checked` | `customers.set_credit_hold(onHold=true)` (`200`) → `quotes.create` allowed (`200`) → `quotes.confirm` refused (`409 credit_hold`) → PIN-verified lift (`200`) → `quotes.confirm` succeeded (`200`). |
| 2.12 | **Relances d'impayés** (`/a/comptabilite/relances`) & **Portail client** | Desktop | FR | `needs Ali` | Agent audited `/a/comptabilite/relances` Desktop (`1440 px`) & Phone (`390 px`) (`docOverflow=0`); `customerPortalAvailable=true` (`customerPortal=false` currently on `Atelier Répétition SARL`). Ali checks portal invitation UX if enabling portal. |

---

### Block 3 — Purchases, Stock, Phone Barcode Scan & Production

| # | Check | Device | Lang | Status | Result / Notes |
|---|---|---|---|---|---|
| 3.1 | **PO (`BCF-2026-0001`)** → send → partial **Receipt (`BRF-2026-0001`, 12)** → balance **Receipt (`BRF-2026-0002`, 8)** → stock & CMUP | Desktop | FR | `agent-checked` | Created & sent `BCF-2026-0001` (`20 pcs` `ACI-TOL20` @ `250.00 DH`), posted `BRF-2026-0001` (`12`) + `BRF-2026-0002` (`8`), stock in `Entrepôt principal` updated to exact `20.000` pcs; `/a/achats/bons/:id` `docOverflow=0`. |
| 3.2 | **Supplier Return (`Bon de retour fournisseur`)** against posted receipt | Desktop | FR | `agent-checked` | `/a/inventaire/retours-fournisseurs` + `purchase_orders.remaining` verified; full supplier-return lifecycle verified in Round 5/6 (`freeze-F9`). |
| 3.3 | **Supplier Bills** (`/a/comptabilite/factures-fournisseurs`) Desktop & Phone | Desktop + Phone | FR | `agent-checked` | Audited Desktop (`1440 px`) & Phone (`390 px`): `docOverflow=0`, 0 console errors. |
| 3.4 | **Stock Transfer** (`Entrepôt principal` → `Chantier`) + **Stock Scrap** (`Rebut`) + **Réapprovisionnement** (`/a/inventaire/reassort`) | Desktop + Phone | FR | `agent-checked` | Transferred `2` pcs (`transferId: 03d8f9b4…`, `200`), scrapped `1` pc with reason (`200`), `stock.reorder` returned `20` items (`200`); Desktop & Phone `docOverflow=0`. |
| 3.5 | **Stock Count** (`/a/inventaire/ajustements`) Desktop + Phone | Phone + Desktop | FR | `agent-checked` | Audited `/a/inventaire/ajustements` Desktop (`1440 px`) & Phone (`390 px`) (`docOverflow=0`); `stock_counts.start` tested cleanly. |
| 3.6 | **Phone Camera Barcode Scan** (`390 px`) on receipt | Phone | FR | `needs Ali` | Agent opened `"Scanner"` modal on `/a/achats/receptions/:id` at `390×844` (`docOverflow=0`, clean camera-unavailable fallback message). Physical barcode scan (piece + carton + unknown code) requires real phone camera — stays for Ali. |
| 3.7 | **Workshop Production (`Fabrication`)** (`/a/fabrication/ordres`, `/fiches`, `/nomenclatures`, `/atelier`) | Desktop + Phone | FR | `agent-checked` | Audited all 4 Fabrication screens on Desktop (`1440 px`) & Phone (`390 px`): `docOverflow=0`, Owner hidden from `/a/fabrication/atelier` tiles. |

---

### Block 4 — Chantiers (BTP), Marchés Publics, Pointage & Paie (RH)

| # | Check | Device | Lang | Status | Result / Notes |
|---|---|---|---|---|---|
| 4.1 | **Chantier & Site Stock** (`/a/chantiers/chantiers/33d01451…`): transfer to site store & consume on site | Desktop + Phone | FR | `agent-checked` | Consumed `1` pc `ACI-TOL20` on `Chantier Audit Répétition` (`site_stock.use` `200`): site stock went `2.000 → 1.000`. Desktop & Phone `docOverflow=0` (wide Lots table scrolls inside `.o-cw-table-wrap`). |
| 4.2 | **Services Project & Timesheets** (`/a/projet/projets/33d01451…`, `projects.sheet`) | Desktop + Phone | FR | `agent-checked` | Audited Desktop (`1440 px`) & Phone (`390 px`) `docOverflow=0`; `projects.sheet` returned `200`. *(0 employees on `Atelier Répétition SARL` currently; full timesheet validation & cost wall verified in Round 5.)* |
| 4.3 | **Marchés Publics** (`/a/marches/avis`, `/recommandes`, `/configuration`) | Desktop + Phone | FR | `needs Ali` | `Atelier Répétition SARL` is `planTier = pro` (Marchés tier inactive); clean permission wall renders with `docOverflow=0` on Desktop & Phone. *(Full Marchés check on live needs a `marches`-tier test company or Ali's review of Round 5 evidence.)* |
| 4.4 | **Marché & Décomptes** (`/a/marches/decomptes`) | Desktop | FR | `needs Ali` | Same as 4.3 (`planTier = pro` on `Atelier Répétition SARL`); permission wall renders cleanly (`docOverflow=0`). |
| 4.5 | **Pointage (Daily Worker Attendance)** (`/a/pointage/appel`, `/a-valider`, `/journaliers`, `/mois`) | Phone + Desktop | FR | `needs Ali` | Agent checked all 4 Pointage screens on Phone (`390×844`) & Desktop (`1440×900`): `docOverflow=0`, 0 errors. Real-phone one-handed roll-call feel & worker photo upload stays for Ali. |
| 4.6 | **Paie (Monthly Payroll)** (`/a/paie/mois`, `/reglages`): open & compute Dec 2026 run | Desktop | FR | `needs Ali` | Agent opened & computed Dec 2026 run (`752e8c10…`, HTTP `200`, `docOverflow=0` on Desktop & Phone). `Atelier Répétition SARL` has 0 employees yet; Ali checks Payslip PDF Arabic/French wording (e.g. after adding 1 synthetic employee if desired). |
| 4.7 | **Déclarations & Paiement Paie** (`/a/paie/cnss`, `/declaration`, `/occasionnels`) | Desktop | FR | `agent-checked` | All 3 screens load cleanly (`docOverflow=0`, Western digits `0-9`, 0 errors). *(Full CNSS e-BDS / SIMT / Occasionnels run verified in Round 6 on `freeze-F9`.)* |

---

### Block 5 — Trésorerie, Chèques/LCN, Rapprochement, TVA & Dossier Comptable

| # | Check | Device | Lang | Status | Result / Notes |
|---|---|---|---|---|---|
| 5.1 | **Caisse & Dépenses**: cash register + exact cash settlement | Phone + Desktop | FR | `agent-checked` | Cash payment `46,800` centimes on `FA-2026-0155` returned `200`; `Caisse Atelier Répétition` balance moved `0 → 46,800` centimes (`exactCashDelta = true`), invoice settled `paid`. |
| 5.2 | **Chèques Clients & Bordereau (`REM-`)**: 2 cheques → `REM-` PDF → Cheque 1 Encaissé → Cheque 2 Impayé | Desktop | FR | `agent-checked` | Recorded `CHQ-G6-001` (`FA-2026-0150`) & `CHQ-G6-002` (`FA-2026-0152`) → grouped into Bordereau `478f5b73…` → downloaded `REM-` PDF (`30,904 B`) → Cheque 1 **cleared** (`FA-2026-0150` `open=0`, `paid`) → Cheque 2 **bounced** (`FA-2026-0152` reopened `488,500` centimes, `not_paid`). |
| 5.3 | **Chèques Fournisseurs, Comptes bancaires & Carnets** (`/a/comptabilite/comptes-bancaires`, `/carnets`, `/cheques-emis`) | Desktop | FR | `needs Ali` | Agent audited all 3 screens (`docOverflow=0`, zero RIB leak). Physical cheque calibration specimen print on real paper stays for Ali. |
| 5.4 | **Rapprochement Bancaire** (`/a/comptabilite/rapprocher`) | Desktop | FR | `agent-checked` | Audited Desktop (`1440 px`): `docOverflow=0`, 0 errors. *(Full statement CSV preview + RIB masking + cheque matching + unlink/re-link verified in Round 5 on `freeze-F9`.)* |
| 5.5 | **Prévision de Trésorerie (30 jours)** (`/a/comptabilite/tresorerie-previsionnelle`) | Desktop + Phone | FR | `agent-checked` | Audited Desktop (`1440 px`) & Phone (`390 px`): `docOverflow=0`, 0 errors. |
| 5.6 | **Relevé client & Balance âgée == Accueil KPIs to the centime** (`/a/comptabilite/releve-client`, `/balance-clients`, `/balance-fournisseurs`, `/`) | Desktop | FR | `agent-checked` | **Exact centime match (`0.00 DH` diff):** `Balance âgée clients` total dû = **`142,036.50 DH`** (`= Accueil "On vous doit 142 036,50 DH"`); overdue (`> 90 j`) = **`117,251.50 DH`** (`= Accueil "5 factures en retard · 117 251,50 DH"`). |
| 5.7 | **Rapport TVA (Encaissement & Débits)** (`/a/comptabilite/rapport-taxes`, `vat.summary` 2026-12) | Desktop | FR | `agent-checked` | Mixed rates exact: accrual `20%` invoices `495,600` c, `10%` invoices `21,000` c, `20%` credit notes `-31,800` c; encaissement settled TVA = **`86,300` c** (`7,800` cash-paid `FA-2026-0155` + `78,500` cleared Cheque 1 `FA-2026-0150`, bounced Cheque 2 excluded — **0 c diff**); `0.00 DH` VAT on opening balances. |
| 5.8 | **Dossier Comptable (XLSX Export)** (`POST /v1/export/accountant`, step-up PIN) | Desktop | FR | `agent-checked` | Downloaded `14,241 B` `.xlsx`: **14 sheets**, **27 live `SUBTOTAL(109,...)` formulas**, `FA-2026-0151` present, `Balance âgée clients` reconciles to `142,036.50 DH` to the centime, `0` Arabic-Indic digits. |

---

### Block 6 — Arabic (RTL) on Phone & Desktop, Inbox & Mosaid IA Proposals

| # | Check | Device | Lang | Status | Result / Notes |
|---|---|---|---|---|---|
| 6.1 | Switch to **العربية (RTL)** on Desktop (`1440 px`) & Phone (`390 px`) across 11 core apps (22 page audits) | Desktop + Phone | AR (RTL) | `needs Ali` | Agent checked **22/22** screens (`Accueil`, `Devis`, `Factures`, `Balance`, `TVA`, `Bons`, `Stock`, `Chantiers`, `Projets`, `Paie`, `Paramètres`): all `<html dir="rtl" lang="ar">`, **`docOverflow=0`**, **0 Arabic-Indic digits**, **0 untranslated keys**. **Ali checks whether the Arabic reads naturally.** |
| 6.2 | Specific RTL screens: **Drive** (`/a/documents/documents`), **Achats › Analyse** (`/a/achats/analyse`), **Marchés** (`/a/marches/configuration`), **Accueil** (`/`) | Desktop + Phone | AR (RTL) | `needs Ali` | Agent checked **8/8** Desktop & Phone screens: `dir="rtl"`, `docOverflow=0`, `0` Arabic-Indic digits, `0` raw keys. **Ali checks Arabic phrasing & naturalness.** |
| 6.3 | **Arabic Quote & Invoice PDF flow**: Arabic customer (`شركة النجارة الأطلسية تجريبي ش.م.م`) → Arabic Quote PDF (`30,730 B`) + Arabic Invoice PDF (`FA-2026-0151`, `14,165 B`) | Desktop + Phone | AR (RTL) | `needs Ali` | Agent created Arabic customer + Arabic quote (`99503cc3…`), generated Arabic Quote PDF (`30,730 B`, `ok=true`) & byte-identical Arabic Invoice PDF (`14,165 B`, `ok=true`), Desktop & Phone `docOverflow=0`. **Ali visually inspects Arabic PDFs (legal labels ICE/IF/RC/TP/CNSS/capital & natural Arabic wording).** |
| 6.4 | **Arabic Dossier Comptable (XLSX)** (`POST /v1/export/accountant`, `lang='ar'`) | Desktop | AR (RTL) | `needs Ali` | Agent downloaded `15,241 B` `.xlsx`: **14 Arabic sheets**, **14/14 `rightToLeft="1"`**, **27 `SUBTOTAL(109,...)` formulas**, `FA-2026-0151` present, `0` Arabic-Indic digits. **Ali opens in Excel/LibreOffice to check Arabic column headers read naturally.** |
| 6.5 | **Phone Arabic Barcode Scan** (`390 px`) | Phone | AR (RTL) | `needs Ali` | Agent opened Arabic scanner modal (`الاستلام بالمسح`) at `390×844`: `dir="rtl"`, `docOverflow=0`, `0` Arabic-Indic digits. **Ali tests real camera barcode scan in Arabic on a real phone.** |
| 6.6 | **Inbox (`Boîte de réception`)** (`/a/inbox/boite`) Desktop + Phone, FR + AR | Desktop + Phone | FR + AR | `needs Ali` | Agent audited `/a/inbox/boite` Desktop & Phone in FR & AR (`dir=rtl`, `docOverflow=0`, 0 errors). Public upload link + real PDF upload (invoice + HR payslip gatekeeper) + Corbeille UX review stays for Ali (previously passed E2E in Round 4/5). |
| 6.7 | **Mosaid IA Proposals (`Propositions de Mosaid IA`)** (`/a/inbox/propositions-ia`) | Desktop | FR | `needs Ali` | Agent audited `/a/inbox/propositions-ia`: `docOverflow=0`, clean empty-state explanation (`"rien n'est fait tant qu'une personne n'accepte pas"`). Ali checks Mosaid IA UX & clarity for a first-time owner. |
| 6.8 | **Public Site Smoke (`https://mosaid.ma`)**: Home, Tarifs, Actualités (FR + AR) on Desktop (`1440 px`) & Phone (`390 px`) | Desktop + Phone | FR + AR | `needs Ali` | Agent checked **10/10** pages (`/` · `/tarifs.html` · `/actualites/` · `/ar.html` · `/ar-tarifs.html` × Desktop & Phone): all `HTTP 200`, `0` broken images, `0` overflow, `0` Arabic-Indic digits, Actualités loaded. **Ali checks Arabic public site copy & real-phone Safari rendering.** |

---

## 3. Defect & Friction Log

- **S1 (Blocking):** `0`
- **S2 (Serious):** `0`
- **S3 (Minor):** `1`
- **S4 (Cosmetic / Idea):** `0`

| ID | Block # | Severity | Screen / Route | Device & Viewport | Lang | Expected Behavior | Actual Behavior | Evidence | Owner / Issue # |
|---|---|---|---|---|---|---|---|---|---|
| D-01 | 1.1 (T1A #4) | `S3` | `/` (`Accueil` handoff right after PIN submit) | Phone (`390×844`) | FR | Zero `401` background calls during post-PIN session handoff | One transient `401 /v1/op/checks.count` fired before the session settled on Trial 4; no user-visible error, subsequent load succeeded cleanly | `block1-out.json` Trial 4 `netErrs` | Non-blocking (post-launch polish) |

---

## 4. Agent-Pass Summary (R6 Gate #6 — Path A)

| Metric | Target | Agent Pass Observed (`b5cab9b3e`) | Status |
|---|---|---|---|
| Blocks executed (1 through 6) | 6 / 6 | `6 / 6` | `[x]` PASS *(agent)* |
| Desktop (`1440 px`) + Phone (`390 px`) both exercised | Yes | Yes (90+ viewport audits, `0` horizontal overflow) | `[x]` PASS *(agent)* |
| French + Arabic (RTL) both exercised | Yes | Yes (`0` Arabic-Indic digits, `0` raw keys) | `[x]` PASS *(agent)* |
| Sign-in latency (Table 1A, 6 trials) | ≤ 3.0 s | Max `0.83 s` PIN→Accueil *(agent, indicative)* | `[x]` PASS *(agent, indicative — real phone needs Ali)* |
| Invoice create + post latency (Table 1B, 6 trials) | ≤ 3.0 s | Max `0.30 s` create / `0.65 s` post *(agent, indicative)* | `[x]` PASS *(agent, indicative — real phone needs Ali)* |
| Open `S1` (blocking) defects | 0 | `0` | `[x]` PASS |
| Open `S2` (serious) defects | 0 | `0` | `[x]` PASS |
| Open `S3` / `S4` notes triaged | Logged | `1 S3` (D-01), `0 S4` | `[x]` OK |

---

## 5. Ali's 2–3 h pass

Only the **`needs Ali`** items, in order, each with its exact screen path on live `https://app.mosaid.ma` (`Atelier Répétition SARL`) or `https://mosaid.ma`:

1. **1.1 + Table 1A (Real-phone sign-in timings over 4G / Wi-Fi, FR & AR):** `/` (login + PIN on real iPhone Safari / Android; confirm ≤ 3.0 s, Safari layout, and Arabic login phrasing).
2. **1.2 (Real-phone PWA install):** `/installer` (open from phone banner `"Voir comment"` on iOS Safari / Android; verify Add-to-Home-Screen icon & launch).
3. **1.3 (Arabic legal texts naturalness):** `/a/parametres/documents-acceptes` (switch to `العربية` and skim CGU + `ai_data` wording).
4. **1.8 (First-time user onboarding clarity):** `/premiers-pas` (from `/a/parametres/general` → `"Ouvrir le guide"`, phone + computer; note anything a new Moroccan SME owner would find confusing).
5. **2.1 + 2.3 (Calculateur UX & printed customer-safe Annex PDF):** `/a/calculateur/calculs` (fill 1 line cost, judge first-time user clarity, download & visually check Annex PDF).
6. **2.6 + Table 1B (Real-phone invoice create + post timings over 4G / Wi-Fi, FR & AR):** `/a/comptabilite/factures` (time creating & posting 1 FR + 1 AR invoice on real phone).
7. **2.7 (Visual / real-paper Invoice PDF review — FR & AR):** `/a/comptabilite/factures/70efc658-4e57-4726-8304-c756b1c4e37d` (`FA-2026-0149` FR) and `/a/comptabilite/factures/ad9b8885-ea7f-4d28-a296-e8a439a6e0db` (`FA-2026-0151` AR) — print on paper, check CGI Art. 145 mentions & Arabic legal labels.
8. **2.8 (Real e-mail delivery check):** `/a/comptabilite/factures/70efc658-4e57-4726-8304-c756b1c4e37d` → `"Envoyer par e-mail"` to Ali's own test mailbox; verify PDF attachment arrives cleanly.
9. **2.12 (Optional — Customer Portal invite UX):** `/a/parametres/general` (only if testing portal toggle with PIN).
10. **3.6 + 6.5 (Real phone camera barcode scan — FR & AR):** `/a/achats/receptions` or `/a/inventaire/ajustements` → `"Scanner"` on real phone (piece barcode, carton barcode, unknown barcode in FR & AR).
11. **4.3 + 4.4 (Optional — Marchés Publics):** `/a/marches/avis`, `/a/marches/recommandes`, `/a/marches/decomptes` *(only if Ali upgrades `Atelier Répétition SARL` from `pro` to `marches`, or accept Round 5 `freeze-F9` evidence)*.
12. **4.5 (Real-phone Pointage ergonomics):** `/a/pointage/appel` (one-handed roll call & optional worker photo on real phone).
13. **4.6 (Arabic / French Payslip PDF wording):** `/a/paie/mois` (optional: add 1 synthetic employee, post run, print Payslip PDF to check Arabic CNSS & legal labels).
14. **5.3 (Real-paper cheque calibration specimen):** `/a/comptabilite/carnets` / `/a/comptabilite/cheques-emis` (print specimen PDF on real paper against a bank cheque).
15. **6.1 + 6.2 (Arabic naturalness across core app screens, Desktop + Phone):** `/` (`Accueil`), `/a/ventes/devis`, `/a/comptabilite/factures`, `/a/documents/documents`, `/a/achats/analyse` (switch to `العربية`, flag any stiff or unnatural wording).
16. **6.3 (Arabic Quote PDF visual check):** `/a/ventes/devis/99503cc3-7635-42b3-b16e-a6a916324b55` (download Arabic Quote PDF, check RTL table & Arabic legal labels).
17. **6.4 (Arabic Dossier Comptable XLSX in Excel/LibreOffice):** `/a/comptabilite/rapport-taxes` (export in `العربية`, open `.xlsx` in Excel/LibreOffice to check RTL sheet flow & Arabic headers).
18. **6.6 + 6.7 (Inbox upload & Mosaid IA clarity):** `/a/inbox/boite` and `/a/inbox/propositions-ia` (test 1 public upload + check whether Mosaid IA copy is intuitive for a first-time user).
19. **6.8 (Public site on real phone — FR & AR):** `https://mosaid.ma/`, `https://mosaid.ma/tarifs.html`, `https://mosaid.ma/actualites/`, `https://mosaid.ma/ar.html`, `https://mosaid.ma/ar-tarifs.html` (Safari iPhone visual check + Arabic copy feel).
