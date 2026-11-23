# Mosaid Real-Business Swarm Test Report — 2026-11-23

> **Redaction Note:** Real customer/supplier names have been replaced with consistent pseudonyms (`Client A`, `Client B`, … / `Fournisseur A`, `Fournisseur B`, …), real invoice numbers with `F-XXXX-1`, `F-XXXX-2`, …, and screenshots omitted. All amounts, bug reproduction steps, HTTP/console errors, screen paths, and timings are preserved verbatim.

**Target:** `https://app.mosaid.ma` — Company **`Mon Atelier (copie test)`** ONLY (verified via `/v1/op/me.company` on every session; zero other companies accessed, zero admin/billing/plan pages touched, zero code modified, zero passwords or real personal data written).
**Data Scale:** Real Moroccan workshop copy — **172 customers**, **330 suppliers**, **189 imported unpaid customer invoices (`23 665 435,54 DH`)**, **2,930 imported products** (from `3_produits.xlsx` chunk 1; chunks 2–5 blocked by server HTTP 400), **503 pending verification cards**, and **5,607 published tender notices (`Avis publiés`)**.
**Swarm Team (5 roles, human pace 2–3s between actions):** Owner (`Propriétaire Test`), Sales (`Youssef Benali`, `Ventes`), Purchasing (`Karim Tazi`, `Achats`), Stock Keeper (`Omar El Fassi`, custom `Magasinier`), Accountant (`Nadia Chraibi`, `Finance`) — tested across **Desktop (`1440×900`)**, **Phone (`375×812`)**, **French (LTR)**, and **Arabic (RTL)**.
**Summary:** **72** distinct bugs (**15 Blocker**, **35 Major**, **22 Minor**), **4** wrong-total / calculation-integrity failures (out of **15** hand-checked documents/reports), **27** screens exceeding the speed threshold (>2.0s desktop or >3.0s phone), **32** UX/convenience issues *(screenshots omitted from redacted report)*.

## 1. Top 10 Problems Ranked by Real-Business Impact

### 1. The 189 imported unpaid invoices (`23 665 435,54 DH`) are "ghost" invoices — invisible in Factures and impossible to pay/allocate (`Affecter`)
After importing `4_factures_clients_impayees.xlsx`, `Accueil` and `Comptabilité > Tableau de bord` prominently display **`189 factures en retard · 23 665 435,54 DH`**, yet clicking `Voir les factures` or `189 Factures impayées` opens `/a/comptabilite/factures` showing **`Aucun enregistrement trouvé`** (`0` rows). Worse, `Nouveau paiement` and `Affecter` both say *"Aucune facture ouverte pour ce client"* — so even after collecting **`60 788,64 DH`** in posted Virement & encashed Cheque payments (`Client A` 50k, `Client C` 10k, `Client D` 788,64 DH in full), `Accueil > On vous doit` stays frozen at `23 665 435,54 DH` (`189 factures`) and `Client D`'s balance due never drops. A workshop migrating its open receivables cannot collect against a single opening invoice.

### 2. Real catalog migration (`3_produits.xlsx`, 13,056 rows) is blocked at every step — ending in server HTTP 400 crashes on 4 of 5 chunks
Uploading `3_produits.xlsx` fails at 5,000 rows (`Trop de lignes`); splitting reveals Odoo's unit `Unités` is refused by default; enabling `Créer les unités manquantes` still refuses **100% of rows** (`TVA % est obligatoire`, even at `0 DH` price!) with no default VAT option; `Coût`, `Catégorie`, and `Type` cannot be imported at all; row 4,970 (`2,030` chars) rejects an entire 3,000-row upload; `Importer les 2930 lignes valides` is secretly disabled until you download refused rows; and Chunks 2–5 **crash mid-check with `POST /v1/imports/<id>/check -> HTTP 400 {"code":"invalid_input"}`**, permanently blocking ~10,000 of the workshop's 13,056 products.

### 3. Zero default warehouse (`Entrepôt`) or scrap location seeded — cascading to break Deliveries (`400`), Scraps (`404`), Transfers, and Stock
A brand-new workshop copy has **0 warehouses** in `/a/inventaire/entrepots` (and `Premiers pas` never prompts creating one). Consequently: creating ANY Delivery Note from a Sales Order (`BC-2026-0001`) sends `locationId: null` and fails with **`POST /v1/op/deliveries.create -> 400 invalid_event`** (lying *"La commande a changé entre-temps"*); recording ANY Scrap (`Rebut`) fails with **`404 not_found`**; Internal Transfers cannot move stock; and receiving a PO onto a Chantier (`kind="site"`) immediately books a matching `Sortie fabrication` leaving `0,00` on hand.

### 4. Official invoicing is permanently deadlocked by an un-approvable Company legal verification screen
After the Owner saves company legal details (ICE, IF, RC, Patente), the pending `Informations légales de la société` verification card opens with *"Ces informations ne sont pas encore lisibles dans cet écran : rien ne peut être décidé ici pour l'instant"* and **zero Approuver/Refuser buttons**. Even though `Comptabilité > Paramètres > Facturation en service` lets the Owner check the box and enter PIN, `invoicingLive` stays `false` (`HTTP 409 not_live`), blocking Sales from issuing a single numbered legal invoice or Credit Note (`Avoir`).

### 5. Supplier Bill `Hors taxes` column actually expects TTC, drops all PO line descriptions, and blocks confirmation even when a PDF is attached
Generating Supplier Bill `FA-FOURN-A-001` from PO `BCF-2026-0001` (`2 516 HT + 478 TVA = 2 994 TTC`) leaves all 3 `Libellé` fields **blank** and puts **TTC amounts (`1 506,00 / 478,80 / 1 009,20`) into the `Hors taxes` column**. On manual Bill `FA-FOURN-B-002`, entering valid HT (`1 000 + 500`) is rejected with raw `totals_mismatch` until TTC (`1 200 + 570`) is placed under `Hors taxes`. Worse, attaching a PDF via `Joindre la pièce` still leaves the `Sans pièce` warning active and blocks `Confirmer` with `HTTP 409 check_required`.

### 6. Bank Reconciliation (`Rapprocher`) is completely blocked for Finance & `Banque` dashboard ignores `60 788,64 DH` of posted bank movements
Finance can upload a Moroccan bank CSV on `/a/comptabilite/rapprocher`, but `Compte bancaire` is an empty dropdown (`[]`) and Finance has **zero UI anywhere** to create a bank account, blocking submission with native English *"Please select an item in the list."*. Meanwhile, `Comptabilité > Tableau de bord > Banque` says *"Aucun solde bancaire saisi"* despite `60 788,64 DH` of posted customer Virements/encashed Cheques and `3 764,00 DH` of supplier payments.

### 7. Zero accounting/data exports (CSV/Excel/PDF/SIMPL-TVA) and missing Moroccan CGNC core accounting — even for Owner (82 droits)
`BUG-004` and `BUG-005` remain unresolved: across 60+ screens, there is **zero** CSV/Excel/PDF/FEC/SIMPL-TVA export anywhere, and `Comptabilité` menu still has only `Rapprocher` — no Plan comptable (CGNC), Journaux, Écritures, Grand livre, Balance générale, or Bilan/CPC, even for the Owner who holds `ledger.view / setup / post_manual`.

### 8. No Inventory Count / Physical Stock Adjustment UI, broken Standalone Receipts (`400 price_required`), and no `Réceptionner` on POs for Magasinier
Despite creating a custom `Magasinier` role with `stock.correct`, Inventaire has **no physical inventory count or discrepancy screen** anywhere (`Opérations > Ajustements` only has `Rebut`). Standalone receipts (`/a/inventaire/receptions/new`) with Lot & Expiry fail validation with `400 price_required` even though the form has no price field, and Magasinier has no `Réceptionner` button on confirmed POs or `Nouveau` on `/a/inventaire/receptions`.

### 9. `Vérification` (503 imported cards) forces 2,000+ one-by-one clicks, loses `Historique` on reload, and blocks 7 sidebar apps
A workshop importing 172 customers + 330 suppliers lands with **503 pending verification cards** and **zero bulk selection/approve**, no search, no sorting, and no pagination (`4.09s` load on Phone). Every approval/refusal vanishes from `Historique` on reload, `Demandé par` leaks raw UUID `ef39e1f2`, and the purple sidebar card pushes 7 apps out of view (`BUG-032`).

### 10. Line discounts (`Rem.%`) are destructively erased on Quotes, `Espèces` cash payments & Reminders (`Relances`) are missing, and Task Timesheets return HTTP 404
Entering `10% / 5% / 15%` discounts on Quote `DV-2026-0001` silently rewrites `Prix unitaire` to net and blanks `Rem.%` (hiding discounts from clients and risking double-discounting). Cash (`Espèces`) is still missing from Customer & Supplier payments, no `Relances` (overdue invoice reminders) workflow exists, and logging Project task timesheets fails with `POST /v1/op/timesheets.log -> 404`.

## Step 0: Real New-Customer Setup, File Imports & Role Configuration

### 0.1 Owner First Sign-In (Email → Password → 6-Digit PIN)
- **What improved since 2026-11-22:** Much friendlier! Heading is now `Connexion à Mosaid` (replacing alarming *"Ce navigateur n'est pas enregistré"*), `العربية` language switcher is right at the top of login and all 3 steps (`BUG-001/010` fixed), `Afficher le mot de passe` toggle is present (`BUG-050/051` fixed), Step 2 reassures users they can restart with the same sheet if they close the tab (`BUG-003` fixed), and Step 3 now shows `Étape 3 sur 3 · votre code PIN` (`BUG-052` improved).
- **Remaining friction:** The welcome overlay still only offers `Passer` (no direct CTA to `/premiers-pas`), and the active company name (`Mon Atelier (copie test)`) is **not displayed in the top bar** on single-company accounts (we verified it via `/v1/op/me.company` and `Paramètres > Sociétés`).

### 0.2 Real Workshop File Imports (`3_produits.xlsx` & `4_factures_clients_impayees.xlsx`)
| File | Source Rows | Upload & Auto-Mapping | Refused / Wrong Rows & Blockers | Final Imported |
|---|---|---|---|---|
| `3_produits.xlsx` | **13,056** rows (9,695 priced, 46 with `Coût`, 181 names >120 chars, 1 name = 2,030 chars; units: 13,049 `Unités`, 4 `m²`, 3 `km`) | **Rejected on upload** (`> 5,000 rows`, HTTP 400). After splitting: `Nom`, `Prix de vente`, `Référence interne`, `Unité de mesure` auto-mapped; **`Coût`, `Catégorie de produits`, `Type` have NO target fields in Mosaid**. | 1) **4,500/4,500 refused** because Odoo's `Unités` is unknown (`Créer les unités manquantes` hidden below fold & unchecked). 2) **4,500/4,500 STILL refused** (`TVA % est obligatoire` even on `Prix = 0`) — no default VAT option. 3) Row 4,970 (`2,030` chars) rejected entire chunk 2 upload (`HTTP 400`). 4) Partial import button `Importer les 2930 lignes valides` secretly disabled until `Télécharger les lignes refusées` is clicked. 5) Chunk 1 (3,000 rows, TVA=20 added): **70 refused** (67 duplicate names, 3 names >120 chars). 6) **Chunks 2–5 crashed mid-check** (`POST /v1/imports/<id>/check -> 400 invalid_input` at rows 3,600 / 6,300 / 9,900 / 12,700). | **2,930 / 13,056** products (all from chunk 1; prices & 20% VAT imported cleanly, `Coût`/category/type lost, stock = `0,00 Unités`) |
| `4_factures_clients_impayees.xlsx` | **189** unpaid invoices (`23 665 435,54 DH` Montant dû; `32 638 875,54 DH` Total; 186 unpaid, 3 partial) | Uploaded in `1.04s`, but **2 required Odoo headers failed to auto-map**: `Numéro` and `Date de facturation`. Two required options (`Date de reprise *`, `Total attendu *`) hidden below fold with no explanation why `Tester` is disabled. No field for original `Total` vs `Montant dû`. | **3 / 189 refused on raw file (blocked 100% via `Import en bloc`)**:<br>• **Row 78 (`F-XXXX-5`, `3 015 DH`)**: `Client introuvable` (`Client E, Adresse de facturation` — stripping suffix matched `Client E`).<br>• **Row 131 (`F-XXXX-6`, `51 072 DH`)**: cryptic `date invalide` (due date `2023-05-11` < invoice date `2023-05-15`).<br>• **Row 2 (`F-XXXX-1`, valid!)**: false total mismatch (`fichier : 23 662 420,54, attendu : 23 665 435,54` — excluded Row 78 `3 015 DH` while *including* refused Row 131 `51 072 DH`, and blamed Row 2!).<br>• *(CSV export note: raw unrounded Excel XML floats like `72524.03999999999` triggered `montant ambigu` on 9 rows until rounded to 2 decimals.)* | **189 / 189** invoices (`23 665 435,54 DH`) imported in `4.25s` after fixing Rows 78 & 131 — **but invisible in `Factures clients` & un-allocatable!** |

### 0.3 Staff & Role Setup (`Paramètres > Utilisateurs & Rôles`)
- **Improved:** `/a/parametres/nouvel-utilisateur` now translates role names cleanly into French (`Propriétaire`, `Achats`, `Administrateur`, `Vérification`, `Chef de chantier`, `Chauffeur`, `Finance`, `Production`, `Commercial`, `Ressources humaines`, `Ventes`) and redirects to `/a/parametres/utilisateurs/<id>` after save (`BUG-054` & `BUG-075` fixed!). Access sheet generation (`Générer des identifiants` → `Générer la fiche` + Owner PIN) worked reliably for all 4 staff members.
- **Confusing / Broken:** (1) **No built-in Stock Keeper (`Magasinier`) `Personne` role** — `Magasin` is a 3-permission workshop-phone draft role, and no built-in role has `stock.correct`; Owner had to create a custom `Magasinier` role manually across 82 technical codes. (2) Both `Ventes` (21 droits) and `Commercial` (`rep`, 7 droits) appear with zero explanation of the difference. (3) `/a/parametres/roles` still leaks raw English keys (`admin`, `checker`, `driver`, `owner`, `rep`, `worker`). (4) `Photo du visage` is **mandatory** even for back-office Accountant/Buyer users. (5) Built-in `Finance` role lacks `ledger.view` and `Achats` still lacks `partners.edit` / `catalog.edit`.

## 2. Bugs

## BUG-001 Product catalog import crashes mid-check with HTTP 400 invalid_input on 4 of 5 chunks of 3_produits.xlsx
- **Severity:** `blocker`
- **Screen:** `/a/ventes/produits?import=<jobId>`
- **Role:** Owner (Step 0 Import)
- **Steps:** 1. Split real workshop catalog 3_produits.xlsx (13,056 rows) into <=5,000-row CSV chunks (or 3,000-row chunks) with TVA % = 20 and 'Créer les unités manquantes' checked. 2. Upload chunks 2, 3, 4, or 5 and click 'Tester'. 3. Click 'Reprendre le test' when it halts.
- **Expected:** Test validates all rows in the chunk and marks individual invalid rows as 'Refusée' while allowing valid rows to be imported.
- **Actual:** Chunk 1 (rows 2–3001) tested and imported 2,930 products cleanly, but Chunks 2–5 ALL crashed mid-test (at 600/3000, 300/3000, 900/3000, and 700/1056) with red banner 'Valeurs refusées : vérifiez les colonnes et les options.' Clicking 'Reprendre le test' 5 times repeats HTTP 400 invalid_input indefinitely, blocking ~10,000 real workshop products from being imported.
- **Screenshot:** *(omitted — redacted)*
- **Console / Network:** `POST /v1/imports/<jobId>/check body={"fromRow":3600} -> HTTP 400 {"code":"invalid_input"} (also on chunks p3, p4, p5).`

## BUG-002 Product import refuses 100% of real Odoo export rows (TVA % mandatory even at 0 DH, 5,000-row cap, 2,000-char cell rejects whole file, missing Coût/Catégorie/Type)
- **Severity:** `blocker`
- **Screen:** `/a/ventes/produits?import=<jobId>`
- **Role:** Owner (Step 0 Import)
- **Steps:** 1. Open Ventes > Produits > Importer and upload untouched 3_produits.xlsx (13,056 rows). 2. Split under 5,000 rows and upload part 1 -> Tester. 3. Check 'Créer les unités manquantes' -> Tester. 4. Upload chunk containing Excel row 4,970 (2,030-char product name).
- **Expected:** Odoo's real product export imports cleanly with optional default VAT rate, recognized 'Unités' alias, Coût/Catégorie/Type mapping, and single-row refusal for oversized descriptions.
- **Actual:** Four stacked barriers block migration: (a) 13,056-row file rejected at upload ('Trop de lignes pour un seul fichier : coupez-le.', 5,000-row max, HTTP 400); (b) 4,500/4,500 rows refused because Odoo unit 'Unités' is unknown and 'Créer les unités manquantes' is unchecked below the fold; (c) With units enabled, 4,500/4,500 rows STILL refused with 'TVA % est obligatoire' — even on rows where Prix de vente = 0 — with no default TVA option; (d) Excel row 4,970 (2,030 chars) rejects the entire 3,000-row upload ('Cellule trop longue ligne 1970, colonne « Nom » (2000 caractères au plus).', HTTP 400). Also no Coût (46 non-zero rows lost), Catégorie, or Type fields exist.
- **Screenshot:** *(omitted — redacted)*
- **Console / Network:** `POST /v1/imports?target=items&name=3_produits.xlsx -> HTTP 400; POST /v1/imports?target=items&name=3_produits_3k_p2.csv -> HTTP 400.`

## BUG-003 189 imported unpaid opening invoices (23,665,435.54 DH) are invisible in Factures clients and CANNOT be allocated ('Affecter') against customer payments
- **Severity:** `blocker`
- **Screen:** `/a/comptabilite/factures`
- **Role:** Accountant (Finance), Sales (Ventes), Owner
- **Steps:** 1. Open /a/comptabilite/tableau-de-bord: shows '189 Factures impayées (23 665 435,54 DH)' and '189 Factures en retard (23 665 435,54 DH)'. 2. Click '189 Factures impayées' (/a/comptabilite/factures?f=unpaid) or '189 Factures en retard' (?f=overdue). 3. Open client Client A (/a/comptabilite/clients/<id>): top smart button shows 'Factures 0' while Comptabilité tab shows 'Factures ouvertes: 727 537,54 DH'. 4. Record a 50,000 DH Virement (2026/0002) for Client A or 10,000 DH Chèque (2026/0001) for Client C (583,200 DH due), then click 'Affecter'.
- **Expected:** The 189 imported unpaid invoices appear in Factures clients (?f=unpaid / ?f=overdue), on each client's Factures smart button, and in the payment allocation ('Répartition sur les factures ouvertes' / 'Affecter') modal so payments can be reconciled against them.
- **Actual:** Accueil banner ('189 factures en retard · 23 665 435,54 DH -> Voir les factures') and Comptabilité Dashboard ('189 Factures impayées / 189 Factures en retard') link directly to /a/comptabilite/factures?f=unpaid or ?f=overdue, which display 'Aucun enregistrement trouvé' (POST /v1/op/invoices.list returns 0 opening invoices). Client cards show smart button 'Factures 0' right beside 'Factures ouvertes : 727 537,54 DH'. Worse, both 'Nouveau paiement' and 'Affecter' say 'Aucune facture ouverte pour ce client', making it impossible to allocate ANY payment against the 189 imported invoices (paying Client D 788,64 DH in full and Client A 50,000 DH and Client C 10,000 DH = 60,788,64 DH total leaves Accueil 'On vous doit' stuck at 23,665,435.54 DH / 189 factures!).
- **Screenshot:** *(omitted — redacted)*
- **Console / Network:** `/v1/op/accounting.dashboard returns unpaid.count=189, centimes=2366543554; /v1/op/receivables.aging returns 56 rows totaling 2366543554; /v1/op/invoices.list returns rows:[], total:0 for opening invoices.`

## BUG-004 Bank statement reconciliation ('Rapprocher') is completely blocked for Finance: Compte bancaire dropdown is empty (0 options) and there is no UI to create a bank account
- **Severity:** `blocker`
- **Screen:** `/a/comptabilite/rapprocher`
- **Role:** Accountant (Finance — Nadia Chraibi)
- **Steps:** 1. Open Comptabilité > Comptabilité > Rapprocher. 2. Expand 'Saisir un relevé'. 3. Upload a valid CSV bank statement (/dev/shm/test_bank_stmt.csv) — CSV parses into the textarea. 4. Fill Du, Au, Solde initial, Solde final and click 'Vérifier et enregistrer'.
- **Expected:** Finance can select an existing company bank account or create one (from Rapprocher or Comptabilité > Configuration), import the CSV/Excel statement, and match lines against recorded Virements and Remises.
- **Actual:** /v1/op/bank_statements.accounts returns an empty list []. The required <select name='account'> has 0 options, so clicking 'Vérifier et enregistrer' is blocked by native English browser validation ('Please select an item in the list.'). There is no 'Comptes bancaires' screen anywhere in Comptabilité > Configuration or Paramètres for Finance. Additionally, the 'Saisir un relevé' form renders raw unstyled inline browser inputs with English 'mm/dd/yyyy' and 'Choose File / No file chosen'.
- **Screenshot:** *(omitted — redacted)*
- **Console / Network:** `/v1/op/bank_statements.accounts -> HTTP 200 [] ; /v1/op/bank_statements.list -> HTTP 200 []`

## BUG-005 Zero data exports (CSV, Excel/XLSX, PDF, SIMPL-TVA, FEC) across all 25 Comptabilité screens and reports (BUG-004 still unresolved)
- **Severity:** `blocker`
- **Screen:** `/a/comptabilite/* (all lists & reports)`
- **Role:** Accountant (Finance), Owner, Sales, Purchasing, Stock
- **Steps:** 1. Audit all 25 screens in Comptabilité (Factures clients, Notes de crédit, Paiements, Portefeuille, Remises, Relevé client, Factures fournisseurs, Factures hors délai, Rapport de taxes, Balance âgée clients/fournisseurs, Taxes). 2. Look for any CSV, XLSX, PDF, SIMPL-TVA, or FEC export button.
- **Expected:** Accountant can export monthly lists, client statements, aged balances, and TVA reports to CSV/Excel/PDF or SIMPL-TVA/FEC formats.
- **Actual:** Zero export buttons exist on any list or accounting report (only single-invoice PDF download exists inside /apercu). Rapport de taxes explicitly states 'Aucun total n'est calculé ici : voir le comptable pour la déclaration' while giving the accountant no way to export the underlying rows.
- **Screenshot:** *(omitted — redacted)*
- **Console / Network:** `No errors`

## BUG-006 Missing core Moroccan CGNC accounting screens (Plan comptable, Journaux, Écritures, Grand livre, Balance générale, Bilan/CPC) (BUG-005 still unresolved)
- **Severity:** `blocker`
- **Screen:** `/a/comptabilite/tableau-de-bord`
- **Role:** Accountant (Finance) & Owner (82 droits incl. ledger.view/setup/post_manual)
- **Steps:** 1. Open Comptabilité > Comptabilité dropdown menu. 2. Search global 'Rechercher…' for 'Plan comptable' and 'Grand livre'.
- **Expected:** Core Moroccan bookkeeping screens (Plan comptable CGNC, Journaux, Écritures comptables, Grand livre, Balance générale) are accessible to the Finance role.
- **Actual:** Even for the Owner (who holds ledger.view, ledger.setup, and ledger.post_manual in /v1/op/me.permissions) as well as Finance (28 droits), the 'Comptabilité' top dropdown still contains ONLY a single item: 'Rapprocher'. There is no Plan comptable (CGNC), Journaux, Écritures comptables, Grand livre, Balance générale, or Bilan/CPC anywhere in the app.
- **Screenshot:** *(omitted — redacted)*
- **Console / Network:** `No errors`

## BUG-007 Project task timesheet logging fails with HTTP 404 (POST /v1/op/timesheets.log)
- **Severity:** `blocker`
- **Screen:** `/a/projet/taches/<id>`
- **Role:** Owner (Propriétaire Test)
- **Steps:** 1. Open Projet -> create project 'Fabrication & Pose Annexe Test' -> add task 'Découpe & assemblage châssis alu'. 2. Open the task and switch to the 'Feuilles de temps' tab. 3. Fill Heures passées = '3:30' and Description = 'Découpe profilés aluminium lot 1', then click 'Ajouter une ligne'.
- **Expected:** Timesheet entry is saved (HTTP 200), appears in the task's Feuilles de temps table, updates 'Heures passées' to 03:30, and persists on reload.
- **Actual:** Frontend sends POST /v1/op/timesheets.log which returns HTTP 404 with empty body. Nothing is saved; 'Heures passées' remains 00:00 and 'Aucune feuille de temps pour l'instant.' stays visible after reload.
- **Screenshot:** *(omitted — redacted)*
- **Console / Network:** `POST https://app.mosaid.ma/v1/op/timesheets.log -> 404 (console: Failed to load resource: the server responded with a status of 404)`

## BUG-008 Company legal info verification cannot be approved or refused (permanently deadlocks official invoicing)
- **Severity:** `blocker`
- **Screen:** `/a/verification/attente?type=company_legal`
- **Role:** Owner (Propriétaire Test)
- **Steps:** 1. Go to /a/verification/attente and filter Type = 'Informations légales de la société'. 2. Click the pending row ('Informations légales de la société', requested by Propriétaire Test).
- **Expected:** Owner can review the company's ICE, IF, RC, Patente, RIB fields and click Approuver (with PIN) or Refuser so 'Facturation en service' can be enabled.
- **Actual:** Detail view renders NO Approuver or Refuser buttons and displays warning: 'Ces informations ne sont pas encore lisibles dans cet écran : rien ne peut être décidé ici pour l'instant.' Meanwhile /a/parametres/societes/<id> blocks official invoicing with 'Les informations légales sont en attente de validation par le Vérificateur. Les factures officielles attendent son accord.'
- **Screenshot:** *(omitted — redacted)*
- **Console / Network:** `None`

## BUG-009 Supplier Bill 'Hors taxes' column actually expects TTC amounts, rejects valid HT with 'totals_mismatch', and PO->Bill drops all product Libellés
- **Severity:** `blocker`
- **Screen:** `/a/comptabilite/factures-fournisseurs/new`
- **Role:** Purchasing (Achats — Karim Tazi)
- **Steps:** 1. Create Supplier Bill #1 from confirmed PO BCF-2026-0001 (HT 2516.00, TVA 478.00, TTC 2994.00) via 'Créer une facture'. Observe the generated lines. 2. Create manual Supplier Bill #2 (/a/comptabilite/factures-fournisseurs/new) with Total TTC=1770, TVA=270, Line 1 Hors taxes=1000 (TVA 20% = 200), Line 2 Hors taxes=500 (TVA 14% = 70). Save. 3. Replace 'Hors taxes' values with TTC values (1200 and 570) and save.
- **Expected:** Line column 'Hors taxes' should hold HT amounts (1255.00, 420.00, 841.00 on Bill #1; 1000.00, 500.00 on Bill #2), sum(HT) + sum(TVA) = Total TTC, and PO->Bill should copy product descriptions into 'Libellé'.
- **Actual:** On PO-generated Bill #1, every 'Libellé' cell is blank and the 'Hors taxes' column is populated with TTC values (1506,00 / 478,80 / 1009,20). On manual Bill #2, entering mathematically correct HT values (1000 + 500 = 1500, TVA 270, TTC 1770) triggers 'À compléter : totals_mismatch' and blocks confirmation. Entering TTC values (1200 & 570) into the 'Hors taxes' column immediately clears 'totals_mismatch'.
- **Screenshot:** *(omitted — redacted)*
- **Console / Network:** `None on save; mismatch blocks bills.confirm`

## BUG-010 Standalone Goods Receipt (/a/inventaire/receptions/new) cannot be validated: fails with HTTP 400 price_required despite having no price field
- **Severity:** `blocker`
- **Screen:** `/a/inventaire/receptions/new`
- **Role:** Purchasing (Achats — Karim Tazi)
- **Steps:** 1. Open /a/inventaire/receptions/new. 2. Select supplier Fournisseur A, add product COLLE A BOIS DYNAGLUE 20KG (qty 3), enable optional Lot & Péremption columns, fill LOT-2026-TEST01 and 31/12/2027, save draft. 3. Select Emplacement de destination, save, and click Valider.
- **Expected:** Standalone goods receipt validates and posts stock movement (or provides a unit cost/price input if required for valuation).
- **Actual:** POST /v1/op/receipts.post fails with HTTP 400 {"code":"price_required"}. The UI has no unit price field anywhere on the receipt form and shows only generic 'Une erreur est survenue. Réessayez.'
- **Screenshot:** *(omitted — redacted)*
- **Console / Network:** `POST /v1/op/receipts.post -> 400 {"code":"price_required"}`

## BUG-011 No default warehouse or scrap location seeded — blocks Internal Transfers, Scraps, Deliveries, and Stock storage
- **Severity:** `blocker`
- **Screen:** `/a/inventaire/entrepots`
- **Role:** Stock Keeper (Magasinier — Omar El Fassi)
- **Steps:** 1. Log in as Stock Keeper (Omar El Fassi) on Mon Atelier (copie test). 2. Open Inventaire -> Configuration -> Entrepôts (/a/inventaire/entrepots) and Emplacements (/a/inventaire/config-emplacements). 3. Open Transferts internes -> Nouveau (/a/inventaire/interne/new) and Rebut -> Nouveau (/a/inventaire/rebut/new).
- **Expected:** A default warehouse (Entrepôt principal / Stock) and a default Scrap location should exist out of the box (or Stock Keeper should be able to create warehouses/locations) so stock can be received, stored, transferred, delivered, and scrapped.
- **Actual:** locations.list initially returned [] (0 warehouses, 0 scrap locations); later only 1 project site ('Chantier 2026-0001', kind='site', isDefault=false) appeared. /a/inventaire/entrepots shows 'Aucun enregistrement trouvé' with no 'Nouveau' button. Receiving onto a 'site' auto-consumes items via 'Sortie fabrication' leaving 0 on hand. Transfert interne cannot transfer between 2 locations, Rebut fails with 404, and Deliveries fail with 400.
- **Screenshot:** *(omitted — redacted)*
- **Console / Network:** `POST /v1/op/locations.list -> 200 {"data":[]} (later 1 site location only, 0 warehouses)`

## BUG-012 No Inventory Count / Stock Adjustment UI anywhere in Inventaire despite user holding 'stock.correct' permission
- **Severity:** `blocker`
- **Screen:** `/a/inventaire/apercu`
- **Role:** Stock Keeper (Magasinier — Omar El Fassi)
- **Steps:** 1. Open Inventaire -> Opérations menu. 2. Check Opérations -> Ajustements (only 'Rebut' appears). 3. Open Analyse -> Stock (/a/inventaire/stock), Analyse -> Emplacements (/a/inventaire/emplacements), and a product's Inventaire tab (/a/inventaire/produits/<id>).
- **Expected:** Stock Keeper (who explicitly has 'stock.correct' in me.permissions, and Historique des déplacements has an 'Inventaire' filter) should have an Inventory Count / Stock Adjustment screen to enter counted quantities and post positive/negative discrepancies.
- **Actual:** No Inventory Adjustment / physical count screen or action exists anywhere in Inventaire menus, Stock list, Emplacements list, or Product detail (where 'En stock' is read-only).
- **Screenshot:** *(omitted — redacted)*
- **Console / Network:** `POST /v1/op/me.permissions includes 'stock.correct', 'stock.post', 'stock.view_movements'`

## BUG-013 Recording a Scrap (Rebut) fails with HTTP 404 not_found because no scrap location is configured or selectable
- **Severity:** `blocker`
- **Screen:** `/a/inventaire/rebut/new`
- **Role:** Stock Keeper (Magasinier — Omar El Fassi)
- **Steps:** 1. Open Opérations -> Rebut -> Nouveau (/a/inventaire/rebut/new). 2. Select product 'ACÉTON', Qty = 2, Emplacement d'origine = 'Chantier 2026-0001', Motif = '2 bidons endommagés'. 3. Notice 'Emplacement de rebut' is empty and not editable. 4. Click 'Enregistrer manuellement'.
- **Expected:** Scrap order saves and deducts 2 units into a default Scrap location (or lets user select a scrap location).
- **Actual:** POST /v1/op/stock.scrap returns HTTP 404 {"code":"not_found"} and displays: "Introuvable : l'enregistrement ou l'emplacement n'existe plus ou ne vous est pas visible."
- **Screenshot:** *(omitted — redacted)*
- **Console / Network:** `POST https://app.mosaid.ma/v1/op/stock.scrap -> 404 {"code":"not_found"}`

## BUG-014 Creating a Delivery from Sales Order fails with HTTP 400 invalid_event and shows misleading 'order changed' error when no default warehouse exists
- **Severity:** `blocker`
- **Screen:** `/a/ventes/commandes/<id>`
- **Role:** Sales (Ventes), Stock Keeper (Magasinier)
- **Steps:** 1. Confirm a Sales Order (BC-2026-0002). 2. Click 'Créer une livraison'. 3. In modal (which has no location picker), click 'Créer le bon de livraison'.
- **Expected:** Either a draft Delivery is created (picking default warehouse or prompting for a source location), or a clear error says 'Aucun entrepôt par défaut configuré'.
- **Actual:** On Sales Order BC-2026-0001, clicking 'Créer une livraison' -> 'Créer le bon de livraison' fails on BOTH partial quantities (6, 2, 0, 0) and untouched full quantities (10, 5, 12, 4) with POST /v1/op/deliveries.create -> HTTP 400 {"code":"invalid_event"}. Root cause: the delivery modal has no warehouse/location picker and sends locationId: null because no default store warehouse exists — yet the UI lies to the user: 'La commande a changé entre-temps : fermez et recommencez.'
- **Screenshot:** *(omitted — redacted)*
- **Console / Network:** `POST https://app.mosaid.ma/v1/op/deliveries.create -> 400 {"code":"invalid_event"} (payload had locationId: null)`

## BUG-015 Confirmed Purchase Order BCF-2026-0002 has no 'Réceptionner' button and Stock Keeper has no 'Nouveau' button on /a/inventaire/receptions
- **Severity:** `blocker`
- **Screen:** `/a/achats/bons/<id>`
- **Role:** Stock Keeper (Magasinier — Omar El Fassi)
- **Steps:** 1. Create and confirm Purchase Order BCF-2026-0002 (Fournisseur C, 3 products: 50+30+20 units). 2. Inspect confirmed PO actions and smart buttons. 3. Open /a/inventaire/receptions.
- **Expected:** Confirming a PO should either auto-create a draft Reception or display a 'Réceptionner les produits' button, and Stock Keeper should be able to initiate a Reception.
- **Actual:** PO shows status 'Bon de commande', 'Statut de la réception: Pas reçu', disabled smart button 'Reçu 0', and only 'Aperçu'/'Verrouiller' buttons (no 'Réceptionner'). /a/inventaire/receptions has no 'Nouveau' button. Accueil shows 'Achats en attente: 1 commande à recevoir' with no path for Stock Keeper to receive it.
- **Screenshot:** *(omitted — redacted)*
- **Console / Network:** `No error; PO confirmed cleanly but 0 receipts created and no UI action to create one.`

## BUG-016 Partial product import button ('Importer les 2930 lignes valides') is silently disabled until 'Télécharger les lignes refusées' is clicked
- **Severity:** `major`
- **Screen:** `/a/ventes/produits?import=<jobId>`
- **Role:** Owner (Step 0 Import)
- **Steps:** 1. Complete Test on 3_produits_3k_p1.csv (2,930 Prêtes, 70 Refusées). 2. Try to click 'Importer les 2930 lignes valides'. 3. Click 'Télécharger les lignes refusées' and inspect the button again.
- **Expected:** Either 'Importer les 2930 lignes valides' is enabled immediately after Test, or a clear message explains that downloading refused rows is required first.
- **Actual:** 'Importer les 2930 lignes valides' renders disabled=true with zero tooltip or explanation. Only after clicking 'Télécharger les lignes refusées' (downloading lignes-refusees-3_produits_3k_p1.xlsx) does the button switch to disabled=false.
- **Screenshot:** *(omitted — redacted)*
- **Console / Network:** `No console/HTTP error; undocumented UI gate.`

## BUG-017 Unpaid customer invoices import (4_factures_clients_impayees.xlsx) miscalculates file total when rows fail, blames valid Row 2, and fails to auto-map Odoo headers
- **Severity:** `major`
- **Screen:** `/a/comptabilite/factures?import=<jobId>`
- **Role:** Owner (Step 0 Import)
- **Steps:** 1. Open Comptabilité > Factures clients > Importer and upload untouched 4_factures_clients_impayees.xlsx (189 rows, Montant dû sum = 23,665,435.54 DH). 2. Observe auto-mapping and disabled Tester button. 3. Map Numéro -> N° de facture *, Date de facturation -> Date *, enter Date de reprise = 23/11/2026 and Total attendu = 23665435.54. 4. Click Tester.
- **Expected:** Standard Odoo headers 'Numéro' and 'Date de facturation' auto-map; only the 2 genuinely dirty rows (row 78 partner suffix, row 131 due date < invoice date) are flagged with clear reasons; file total check sums the file consistently.
- **Actual:** (a) 'Numéro' and 'Date de facturation' fail to auto-map; (b) Two required Options inputs ('Date de reprise *' and 'Total attendu (DH) *') sit below the fold with no hint at the top why 'Tester' stays disabled; (c) Row 78 (F-XXXX-5, 3,015 DH, 'Client E, Adresse de facturation') fails 'Client introuvable'; Row 131 (F-XXXX-6, 51,072 DH, due 2023-05-11 < invoice 2023-05-15) fails cryptic 'date invalide'; (d) Mosaid excludes Row 78 (3,015 DH) from the file total while INCLUDING Row 131 (51,072 DH), producing false mismatch 'fichier : 23 662 420,54, attendu : 23 665 435,54' and pinning that error onto valid Row 2 (F-XXXX-1); (e) All-or-nothing 'Import en bloc' blocks all 186 valid invoices.
- **Screenshot:** *(omitted — redacted)*
- **Console / Network:** `No HTTP 5xx; validation response marks 3/189 rows refused (lines 2, 78, 131).`

## BUG-018 Activating 'Facturation en service' checkbox succeeds visually even while Company legal verification is unapproved, yet invoicingLive stays false
- **Severity:** `major`
- **Screen:** `/a/comptabilite/parametres`
- **Role:** Owner (Step 0 Setup)
- **Steps:** 1. Save company legal info on /a/parametres/societes/<id> (status: 'en attente de validation par le Vérificateur'). 2. Open /a/comptabilite/parametres without approving the verification card. 3. Check 'Facturation en service', click Enregistrer, confirm with Owner PIN. 4. Have Sales attempt to confirm a draft invoice.
- **Expected:** 'Facturation en service' is disabled until legal info is approved — OR enabling it genuinely activates official invoicing (invoicingLive=true).
- **Actual:** Checkbox is enabled, accepts PIN confirmation, and renders checked=True, yet /v1/op/me.company keeps invoicingLive=false and confirming any invoice still fails with HTTP 409 {"code":"not_live"}.
- **Screenshot:** *(omitted — redacted)*
- **Console / Network:** `POST /v1/op/invoices.post -> HTTP 409 {"code":"not_live"}.`

## BUG-019 Relevé client hides original invoice numbers for all 189 imported opening invoices (every row displays generic 'Solde d'ouverture')
- **Severity:** `major`
- **Screen:** `/a/comptabilite/releve-client`
- **Role:** Accountant (Finance — Nadia Chraibi)
- **Steps:** 1. Open Comptabilité > Clients > Relevé client. 2. Select Client B or Client C.
- **Expected:** The Pièce column displays the original imported invoice numbers (e.g. F-XXXX-4, F-XXXX-3, F-XXXX-2, F-XXXX-1) so the accountant and client can identify each receivable.
- **Actual:** Every single imported invoice row shows generic 'Solde d'ouverture' with no invoice number and no clickable link. For clients whose invoices are pre-2026 (e.g. Client A's 5 invoices from 2024-2025), the default Du=01/01/2026 collapses all 5 into one lump opening balance and shows 'Aucun enregistrement trouvé'.
- **Screenshot:** *(omitted — redacted)*
- **Console / Network:** `No errors`

## BUG-020 Finance has no Caisse (Cash) entry screen, no 'Espèces' payment mode on customer payments, and no Dépenses module
- **Severity:** `major`
- **Screen:** `/a/comptabilite/paiements`
- **Role:** Accountant (Finance), Sales (Ventes), Purchasing (Achats)
- **Steps:** 1. Open /a/comptabilite/tableau-de-bord and click the blue 'Solde des caisses' label (0,00 DH). 2. Open /a/comptabilite/paiements > Nouveau and inspect 'Mode de paiement'. 3. Check /apps and global search for 'Caisse' and 'Dépenses'.
- **Expected:** Finance can record cash ('Espèces') receipts/disbursements, inspect cash register movements, and review/validate expenses ('Dépenses', which Rapport de taxes explicitly mentions).
- **Actual:** 'Solde des caisses' is non-clickable blue text (looks like a link, does nothing). Customer payment 'Mode de paiement' only offers Virement, Chèque, and LCN — no Espèces option. Neither a Caisse screen nor a Dépenses screen exists anywhere in Comptabilité or /apps for Finance.
- **Screenshot:** *(omitted — redacted)*
- **Console / Network:** `No errors`

## BUG-021 Dashboard 'Banque' card still shows no bank balance after 60,000 DH of posted Virement + encashed Cheque, and blue 'Banque' / 'Solde des caisses' titles look clickable but do nothing (BUG-017 / BUG-037 partially unresolved)
- **Severity:** `major`
- **Screen:** `/a/comptabilite/tableau-de-bord`
- **Role:** Accountant (Finance — Nadia Chraibi)
- **Steps:** 1. Post a 50,000 DH Virement (2026/0002) and deposit+encash a 10,000 DH Chèque (2026/0001 via REM-2026-0001). 2. Open /a/comptabilite/tableau-de-bord. 3. Click 'Banque' and 'Solde des caisses'.
- **Expected:** Banque card reflects bank activity/balance or links directly to Rapprocher/bank account setup; blue link-styled card headers navigate to their screens.
- **Actual:** While no longer a blank white box (now shows 'Aucun solde bancaire saisi. Demandez au responsable de trésorerie de renseigner le solde du relevé.'), it remains stuck with null balance even after 60,000 DH of posted bank receipts (and Finance cannot add a bank account). Both 'Banque' and 'Solde des caisses' use link-blue styling but have no href/click handler.
- **Screenshot:** *(omitted — redacted)*
- **Console / Network:** `/v1/op/accounting.dashboard returns cash: {cashCentimes: 0, bankCentimes: null, bankAsOf: null}`

## BUG-022 Balance âgée des clients overflows container on Desktop 1440px (clips 'Paiements non lettrés' to 'Paiemen', hides 'Avoirs', no Total row) and shows ZERO amounts on Phone 375px (BUG-033 still unresolved)
- **Severity:** `major`
- **Screen:** `/a/comptabilite/balance-clients`
- **Role:** Accountant (Finance), Sales (Ventes), Owner
- **Steps:** 1. Open Comptabilité > Analyse > Balance âgée des clients on Desktop 1440px. 2. Open the same screen on Phone 375px.
- **Expected:** All columns fit cleanly on 1440px desktop with a Total footer row summarizing 23,665,435.54 DH, and on Phone 375px each client shows at least Client + Total dû without extreme horizontal scrolling.
- **Actual:** On Desktop 1440px, table is 1280px wide inside a 1080px container: 'Paiements non lettrés' is clipped to 'Paiemen', 'Avoirs' is off-screen, client names are truncated ('Client B...', 'Client H...'), and there is no Total row. On Phone 375px, table is 1846px wide inside a 311px container so ONLY client names are visible — even 'Total dû' is completely off-screen.
- **Screenshot:** *(omitted — redacted)*
- **Console / Network:** `No errors`

## BUG-023 Portefeuille table crushes Client column to 2 characters ('Cli' / 'C..') on Desktop 1440px, hides cheque #/client/amount on Phone 375px, and clicking a row does not open cheque detail
- **Severity:** `major`
- **Screen:** `/a/comptabilite/portefeuille`
- **Role:** Accountant (Finance — Nadia Chraibi)
- **Steps:** 1. Record a customer cheque (CHQ-2026-0042, 10,000 DH, Client C). 2. Open Comptabilité > Clients > Portefeuille on Desktop 1440px and Phone 375px. 3. Click the cheque row.
- **Expected:** Client name is readable on Desktop 1440px, key cheque fields (number, client, amount, status) are visible on Phone 375px, and clicking a cheque row opens its detail/actions (Encaisser/Rejeter).
- **Actual:** On Desktop 1440px, Client header clips to 'Cli' and value clips to 'C..' jammed against 'Banque' while empty 'Retard' and 'Remise' columns take wide space; 'Date d'encaissement convenue' also clips. On Phone 375px, ONLY Date and Statut are visible (cheque #, client, bank, amount are all hidden). Clicking the row on Portefeuille does not navigate to the cheque detail page (accountant must go back to Paiements to mark it encashed).
- **Screenshot:** *(omitted — redacted)*
- **Console / Network:** `No errors`

## BUG-024 Phone 375px Relevé client hides Débit, Crédit, and Solde columns completely off-screen with no scroll hint; Phone Factures still slightly clips 'Brouillo' status pill
- **Severity:** `major`
- **Screen:** `/a/comptabilite/releve-client`
- **Role:** Accountant (Finance — Nadia Chraibi)
- **Steps:** 1. Open /a/comptabilite/releve-client?customer=661c0324-2494-8cac-8073-f9c74f7f312a on Phone 375px. 2. Open /a/comptabilite/factures on Phone 375px.
- **Expected:** Transaction amounts (Débit/Crédit/Solde) are visible or clearly scrollable on mobile, and status pills fit inside 375px without right-edge clipping.
- **Actual:** On Phone 375px Relevé client, table is 760px inside 311px so only Date, Pièce, and Règlement appear — Débit, Crédit, and Solde are completely off-screen with no scroll hint. On Phone 375px Factures clients (BUG-014 partially fixed: Client and Total are now visible), the 'Brouillon' pill is still clipped at the right edge to 'Brouillo'.
- **Screenshot:** *(omitted — redacted)*
- **Console / Network:** `No errors`

## BUG-025 Vérification has zero bulk selection/approve, no search, no sorting, and no pagination across 503 pending cards (4.09s phone load)
- **Severity:** `major`
- **Screen:** `/a/verification/attente`
- **Role:** Owner (Propriétaire Test)
- **Steps:** 1. Import customers/suppliers (generating 503 pending verifications). 2. Open /a/verification/attente on Desktop 1440px and Phone 375px. 3. Look for checkboxes, 'Tout approuver', search input, pagination, or clickable column sort headers.
- **Expected:** Bulk selection with 'Approuver la sélection', search input, sortable columns, and pagination (e.g. 50/page) so the owner can clear imported contacts quickly.
- **Actual:** Zero checkboxes (0), no bulk approve button, no search input (0 inputs), clicking column headers ('Objet') does not sort, and all 503 rows render in the DOM at once (4.09s load on Phone 375px). Approving 503 cards one-by-one takes ~2,000+ clicks.
- **Screenshot:** *(omitted — redacted)*
- **Console / Network:** `None`

## BUG-026 Accueil 'On vous doit' KPI card overflows and overlaps adjacent 'Vous devez' card on Desktop and Phone (FR & AR)
- **Severity:** `major`
- **Screen:** `/a/accueil/accueil`
- **Role:** Owner (Propriétaire Test)
- **Steps:** 1. Open /a/accueil/accueil when receivables are 8 figures (23 665 435,54 DH across 189 invoices) on Desktop 1440px and Phone 375px in both French and Arabic.
- **Expected:** KPI amount and '189 factures' badge scale or wrap cleanly inside the 'On vous doit' card without touching or overlapping the neighboring card.
- **Actual:** On Desktop 1440px (FR & AR), the 'On vous doit' card expands past its grid track and overlaps the border of 'Vous devez'. On Phone 375px (FR & AR), both the '189 factures' / '189 فواتير' badge and '23 665 435,54 DH' are clipped/overlapped by the adjacent card.
- **Screenshot:** *(omitted — redacted)*
- **Console / Network:** `None`

## BUG-027 Vérification 'Historique' tab loses all approval/refusal decisions on navigation or page reload
- **Severity:** `major`
- **Screen:** `/a/verification/historique`
- **Role:** Owner (Propriétaire Test)
- **Steps:** 1. Approve 2 customer cards ('Client F', 'Client G') and Refuse 1 ('Client C') in /a/verification/attente. 2. Reload /a/verification/attente (count persists at 500). 3. Click the 'Historique' tab.
- **Expected:** Historique lists the 3 decisions made by Propriétaire Test with timestamps, decision (Approuvée/Refusée), and refusal reason.
- **Actual:** Shows 'Aucune décision pour l'instant. Les décisions prises depuis cet onglet. L'historique complet n'est pas encore disponible.' Decisions are only held in ephemeral client memory and disappear on reload.
- **Screenshot:** *(omitted — redacted)*
- **Console / Network:** `None`

## BUG-028 Vérification 'Demandé par' filter leaks raw UUID prefix 'ef39e1f2' and leaves table column blank
- **Severity:** `major`
- **Screen:** `/a/verification/attente`
- **Role:** Owner (Propriétaire Test)
- **Steps:** 1. Open /a/verification/attente (FR or AR). 2. Inspect the 'Demandé par' column and open the 'Demandé par' filter dropdown. 3. Open any imported customer verification detail.
- **Expected:** Displays the importer's display name (or 'Import Excel') in both the table column, filter dropdown, and detail subtitle.
- **Actual:** The filter dropdown lists raw hex UUID prefix 'ef39e1f2' (502 rows), the 'Demandé par' table column is completely empty for all 502 rows, and the detail subtitle reads with missing subject: 'Demandé par le 22/11/2026 20:06'.
- **Screenshot:** *(omitted — redacted)*
- **Console / Network:** `None`

## BUG-029 BUG-032 still reproduces: Left sidebar purple '503 vérifications en attente' card hides 7 apps with no scrollbar cue
- **Severity:** `major`
- **Screen:** `Global sidebar (/a/accueil/accueil, FR & AR)`
- **Role:** Owner (Propriétaire Test)
- **Steps:** 1. Sign in as Owner at 1440x900 with pending verifications present. 2. Inspect the left sidebar (right sidebar in AR).
- **Expected:** All main navigation apps remain discoverable with a clear scrollbar or compact badge instead of a 150px purple card pushing apps off-screen.
- **Actual:** The 150px purple '503 vérifications en attente' card pushes 7 apps (Vérification, Chantiers, Contacts, Employés, Pointage, Boîte de réception, Poste de travail) outside the 476px scrollable area (scrollHeight: 812px) with no visible scrollbar cue.
- **Screenshot:** *(omitted — redacted)*
- **Console / Network:** `None`

## BUG-030 Marchés publics 'Avis publiés' portal importer is stopped due to read error
- **Severity:** `major`
- **Screen:** `/a/marches/avis`
- **Role:** Owner (Propriétaire Test)
- **Steps:** 1. Navigate to Marchés publics -> Avis publiés (/a/marches/avis) or Recommandés (/a/marches/recommandes).
- **Expected:** Public tender feed from marchespublics.gov.ma syncs daily without errors.
- **Actual:** Red/amber alert banner reports: 'Import arrêté — Raison : erreur pendant la lecture. Dernière mise à jour complète le 21/11/2026 22:50.' (Same in AR: 'توقف الاستيراد — السبب: خطأ أثناء القراءة').
- **Screenshot:** *(omitted — redacted)*
- **Console / Network:** `None`

## BUG-031 Marchés publics top sub-navigation clips 'Configuration' off the right edge at 1440px Desktop (FR)
- **Severity:** `major`
- **Screen:** `/a/marches/appels-offres`
- **Role:** Owner (Propriétaire Test)
- **Steps:** 1. Open Marchés publics (/a/marches/appels-offres) on a 1440px Desktop screen in French. 2. Inspect the horizontal sub-navigation bar.
- **Expected:** All 11 sub-navigation tabs fit within 1440px or collapse cleanly into a 'Plus' dropdown.
- **Actual:** The 'Configuration' dropdown button is positioned at x=1408.7px (right=1514px on a 1440px viewport), slicing off everything after 'Co' so the user cannot read or easily click Configuration (Qualifications et modèles / Coûts IA).
- **Screenshot:** *(omitted — redacted)*
- **Console / Network:** `None`

## BUG-032 BUG-056 still reproduces: Arabic Balance âgée des clients slices off leftmost column and truncates Latin customer names from the beginning
- **Severity:** `major`
- **Screen:** `/a/comptabilite/balance-clients`
- **Role:** Owner (Propriétaire Test)
- **Steps:** 1. Switch Owner to العربية. 2. Navigate to المحاسبة -> التحليل -> ميزان أعمار الزبناء (/a/comptabilite/balance-clients) at 1440px Desktop.
- **Expected:** Columns fit cleanly or show clear scroll chrome without slicing amounts mid-character, and Latin customer names truncate from the end (right).
- **Actual:** Table (1280px inside 1080px container, left=-152px) slices off the leftmost column ('أداءات...') so only 'DH' is visible, truncates 'أوراق تجارية قيد الت...', and truncates Latin customer names from the START ('...ent B', '...ent H', '...ent I', '...ent J').
- **Screenshot:** *(omitted — redacted)*
- **Console / Network:** `None`

## BUG-033 Attaching a PDF to a PO-generated Supplier Bill still shows 'Sans pièce' warning and blocks 'Confirmer' with HTTP 409 check_required
- **Severity:** `major`
- **Screen:** `/a/comptabilite/factures-fournisseurs/:id`
- **Role:** Purchasing (Achats — Karim Tazi)
- **Steps:** 1. Generate Bill #1 from PO BCF-2026-0001. 2. Fill Reference & Dates, click 'Joindre la pièce', upload synthetic PDF facture_fournisseur_test.pdf, click 'Joindre' (Pièce changes to 'Pièce jointe'). 3. Click 'Confirmer' -> 'Confirmer' in modal.
- **Expected:** Once a scan/PDF is attached via 'Joindre la pièce', the 'Sans pièce' banner clears and Buyer can confirm the bill (or if verification is always required for Buyer role, the banner should not falsely claim 'Sans pièce : saisie à la main, sans scan').
- **Actual:** Even though 'Pièce' shows 'Pièce jointe', the warning banner still reads 'Sans pièce : saisie à la main, sans scan. Demandez la vérification avant de la confirmer.' Clicking 'Confirmer' fails with HTTP 409 {"code":"check_required"} and red modal text 'Cette facture doit d'abord être vérifiée par le Vérificateur'.
- **Screenshot:** *(omitted — redacted)*
- **Console / Network:** `POST /v1/op/bills.confirm -> 409 {"code":"check_required"}`

## BUG-034 BUG-041 STILL REPRODUCING: Supplier Bill form does not auto-calculate line TVA or HT/TVA/TTC summary
- **Severity:** `major`
- **Screen:** `/a/comptabilite/factures-fournisseurs/new`
- **Role:** Purchasing (Achats — Karim Tazi)
- **Steps:** 1. Open /a/comptabilite/factures-fournisseurs/new. 2. Add 2 lines with amounts and select TVA 20% and TVA 14%. 3. Observe line 'TVA' cells, header 'Total TTC (imprimé)' / 'TVA (imprimée)', and footer summary.
- **Expected:** Line TVA should auto-calculate from amount and tax rate (with optional manual override for rounding), and a live HT / TVA / TTC summary should display.
- **Actual:** Line 'TVA' inputs remain blank, header 'Total TTC (imprimé)' and 'TVA (imprimée)' remain blank, and no HT/TVA/TTC summary appears at all until values are manually typed and saved (even then, 'Montant hors taxes' is missing from the footer summary).
- **Screenshot:** *(omitted — redacted)*
- **Console / Network:** `None`

## BUG-035 BUG-042 STILL REPRODUCING: Phone 375px Supplier Bill form sticky header obscures top fields and clips TVA column; Bills list hides Fournisseur
- **Severity:** `major`
- **Screen:** `/a/comptabilite/factures-fournisseurs/new`
- **Role:** Purchasing (Achats — Karim Tazi)
- **Steps:** 1. Open /a/comptabilite/factures-fournisseurs and /a/comptabilite/factures-fournisseurs/new on a 375x812 viewport. 2. Click 'Ajouter un produit' on /new.
- **Expected:** All form fields (Fournisseur, Référence, Pièce, Date de facturation, Date d'échéance) are visible without overlap, and the bills list shows supplier name cleanly.
- **Actual:** On /new, the tall sticky action bar overlaps and completely hides Fournisseur, Référence, Pièce, and Date de facturation, slicing 'Date d'échéance' in half vertically; the 'TVA' line column is clipped off-screen. On the bills list, 'Fournisseur' is hidden off-screen so rows only show 'Brouillon | 2 994,00 DH'.
- **Screenshot:** *(omitted — redacted)*
- **Console / Network:** `None`

## BUG-036 PO-generated draft Goods Receipt leaves Destination Location blank; clicking Valider returns HTTP 400 invalid_event with misleading duplicate-movement error
- **Severity:** `major`
- **Screen:** `/a/inventaire/receptions/:id`
- **Role:** Purchasing (Achats), Stock Keeper (Magasinier)
- **Steps:** 1. On confirmed PO BCF-2026-0001, click 'Recevoir les produits' -> 'Enregistrer en brouillon'. 2. Open the draft receipt in /a/inventaire/receptions/:id. 3. Notice 'Emplacement de destination' is blank. Click 'Valider'.
- **Expected:** Either default to a warehouse location or show clear field validation ('Choisissez un emplacement de destination'). Also /a/inventaire/receptions/new should render the destination <select> before saving.
- **Actual:** POST /v1/op/receipts.post fails with HTTP 400 {"code":"invalid_event"} and shows the misleading message 'Ce mouvement a peut-être déjà été enregistré — rechargez la page et vérifiez avant de recommencer.' Also on /a/inventaire/receptions/new, the destination <select> is not even rendered until after saving draft.
- **Screenshot:** *(omitted — redacted)*
- **Console / Network:** `POST /v1/op/receipts.post -> 400 {"code":"invalid_event"}`

## BUG-037 Selecting an imported product in Price Request leaves UdM blank, blocking Save with vague bottom error
- **Severity:** `major`
- **Screen:** `/a/achats/demandes/new`
- **Role:** Purchasing (Achats), Stock Keeper (Magasinier)
- **Steps:** 1. Open /a/achats/demandes/new, pick supplier Fournisseur A. 2. Add 3 imported products (each configured with Unités). 3. Fill Qty, Unit Price, Tax and click 'Enregistrer manuellement'.
- **Expected:** Selecting a product automatically populates its default Unit of Measure ('Unités').
- **Actual:** UdM select stays blank ('') even though 'Unités' is the only UoM option in the system. Save fails silently at the bottom with unspecific 'Ce champ est obligatoire' without highlighting the UdM column.
- **Screenshot:** *(omitted — redacted)*
- **Console / Network:** `None`

## BUG-038 BUG-007 pattern STILL REPRODUCING on /a/contacts/contacts/new: visible 'Nouveau' button opens broken form with read-only spans
- **Severity:** `major`
- **Screen:** `/a/contacts/contacts/new`
- **Role:** Purchasing (Achats — Karim Tazi)
- **Steps:** 1. Navigate to /a/contacts/contacts as Buyer (Karim Tazi). 2. Click the visible blue 'Nouveau' button.
- **Expected:** Either Buyer can enter contact/supplier fields cleanly, or 'Nouveau' is hidden and /new shows the same role permission gate as /a/achats/fournisseurs/new.
- **Actual:** Opens /a/contacts/contacts/new with disabled 'Enregistrer manuellement' button and zero text inputs — every field (Nom, Adresse, Ville, ICE, IF, RC, Patente, Téléphone) is rendered as non-editable plain text/spans.
- **Screenshot:** *(omitted — redacted)*
- **Console / Network:** `None`

## BUG-039 BUG-038 validation errors visually clipped to a tiny red dot '.' in Price Request table cells
- **Severity:** `major`
- **Screen:** `/a/achats/demandes/new`
- **Role:** Purchasing (Achats — Karim Tazi)
- **Steps:** 1. Open /a/achats/demandes/new, add a line, type -5 in Quantité and -100 in Prix unitaire. 2. Click 'Enregistrer manuellement'.
- **Expected:** Validation messages ('La quantité doit être supérieure à zéro.', 'Saisissez un prix de zéro ou plus.') are fully readable to the user.
- **Actual:** Although saving is correctly blocked, the inline error spans render horizontally beside the input inside a clipped narrow table cell so only a tiny red period '.' is visible beside '-5' and '-100'.
- **Screenshot:** *(omitted — redacted)*
- **Console / Network:** `None`

## BUG-040 BUG-039 Phone 375px Demandes de prix form clips status stepper & line columns; list hides Fournisseur
- **Severity:** `major`
- **Screen:** `/a/achats/demandes/new`
- **Role:** Purchasing (Achats — Karim Tazi)
- **Steps:** 1. Open /a/achats/demandes and /a/achats/demandes/new at 375x812 viewport.
- **Expected:** Status stepper, supplier placeholder, and line items remain usable without clipped text on mobile.
- **Actual:** On /new, stepper label is cut off ('Bon de comman'), dropdown chevron overlaps placeholder ('Nom, ICE ou vi▾'), and Facturé/UdM/Prix unitaire/Taxes/Sous-total extend off-screen. On the list view, Fournisseur is hidden off-screen (table width 958px inside 375px viewport).
- **Screenshot:** *(omitted — redacted)*
- **Console / Network:** `None`

## BUG-041 No Supplier Return workflow on validated Receptions and no 'Nouveau' button on /a/inventaire/retours
- **Severity:** `major`
- **Screen:** `/a/inventaire/receptions/<id>`
- **Role:** Stock Keeper (Magasinier — Omar El Fassi)
- **Steps:** 1. Open validated Receipt 2026/0001 (BRF-2026-0001). 2. Check header buttons and '... Actions' menu. 3. Open Opérations -> Retours (/a/inventaire/retours).
- **Expected:** Stock Keeper should be able to record a supplier return from a validated Receipt or create a return from /a/inventaire/retours.
- **Actual:** Validated Receipt Actions only contains 'Annuler' (no 'Retourner' button), and /a/inventaire/retours has no 'Nouveau' button (backed only by delivery_returns.list).
- **Screenshot:** *(omitted — redacted)*
- **Console / Network:** `POST /v1/op/delivery_returns.list -> 200 (no supplier returns endpoint exposed)`

## BUG-042 Broken 'Nouveau' button on /a/inventaire/stock/<id> opens a completely read-only empty product form
- **Severity:** `major`
- **Screen:** `/a/inventaire/stock/new`
- **Role:** Stock Keeper (Magasinier — Omar El Fassi)
- **Steps:** 1. Open Analyse -> Stock (/a/inventaire/stock) — note there is no 'Nouveau' button on the list. 2. Click any product row (e.g. ACÉTON). 3. Click the 'Nouveau' button at top-left.
- **Expected:** Either 'Nouveau' is hidden when user lacks product creation permission, or it opens a functional form.
- **Actual:** Navigates to /a/inventaire/stock/new displaying 'Nom du produit: Nouveau' with 0 editable inputs, disabled 'Suivi par lots' checkbox, and disabled 'Enregistrer manuellement' button.
- **Screenshot:** *(omitted — redacted)*
- **Console / Network:** `None`

## BUG-043 Stock Keeper cannot set Stock minimum or enable Suivi par lots (FEFO) on products, and no Lots/Séries screen exists
- **Severity:** `major`
- **Screen:** `/a/inventaire/produits/<id>`
- **Role:** Stock Keeper (Magasinier — Omar El Fassi)
- **Steps:** 1. Open any product card -> Inventaire tab. 2. Try to edit 'Stock minimum' or check 'Suivi par lots'. 3. Search Inventaire menus for Lots / Numéros de série.
- **Expected:** A Stock Keeper (Magasinier) should be able to configure min-stock reorder thresholds, toggle batch/expiry tracking, and view/manage lots and expiry dates.
- **Actual:** 'Stock minimum' has no input field (read-only), 'Suivi par lots' checkbox is disabled=true, and there is no Lots/Séries menu screen anywhere in Inventaire (even though batches.suggest API and 'Suivi par lots' filter exist).
- **Screenshot:** *(omitted — redacted)*
- **Console / Network:** `None`

## BUG-044 Phone 375px /a/inventaire/stock and /a/inventaire/historique hide Stock Quantity (Disponible), Value, and Product/Qty columns off-screen with no scroll cue
- **Severity:** `major`
- **Screen:** `/a/inventaire/stock`
- **Role:** Stock Keeper (Magasinier — Omar El Fassi)
- **Steps:** 1. Open /a/inventaire/stock on Phone 375x812 (FR or AR). 2. Open /a/inventaire/historique on Phone 375x812.
- **Expected:** On mobile, stock rows should show product name AND available quantity (card layout or responsive columns) without clipping.
- **Actual:** On /a/inventaire/stock (375px), ONLY the Produit column fits — 'Disponible', 'Valeur totale', and 'Unité' are completely off-screen with no visible scrollbar, and long product names are hard-clipped. On /a/inventaire/historique (375px), Product, Location, and Quantity are cut off-screen.
- **Screenshot:** *(omitted — redacted)*
- **Console / Network:** `None`

## BUG-045 Arabic RTL reverses Latin product dimensions & codes (e.g. '107.3*255.6' renders as '255.6*107.3', '0.75 L ...' as 'L ... 0.75')
- **Severity:** `major`
- **Screen:** `/a/inventaire/produits`
- **Role:** Stock Keeper (Magasinier — Omar El Fassi)
- **Steps:** 1. Switch UI language to العربية (RTL) on Phone 375x812. 2. Open /a/inventaire/produits and /a/inventaire/stock.
- **Expected:** Product codes and dimension strings should be bidi-isolated (dir='auto' / unicode-bidi: isolate) so dimensions and SKUs remain readable and accurate.
- **Actual:** '107.3*255.6' renders as '255.6*107.3', '0.75 L BASICPLAST BLANC' as 'L BASICPLAST BLANC 0.75', '/01/Q151-105 (LIMBA)' as 'Q151-105 (LIMBA)/01/', and '[APPRETCHROMATZINK] APPRET CHROMAT ZINK' reverses to 'RET CHROMAT ZINK [APPRETCHROMATZINK]' with 'APP' clipped.
- **Screenshot:** *(omitted — redacted)*
- **Console / Network:** `None`

## BUG-046 Line discounts (Rem.%) are silently erased on Save and baked into Prix unitaire, risking double-discounting and hiding discounts from customers
- **Severity:** `major`
- **Screen:** `/a/ventes/devis/<id>`
- **Role:** Sales (Ventes — Youssef Benali)
- **Steps:** 1. Open /a/ventes/devis/new and add lines with unit prices and line discounts: Line 1 Price=450, Rem.%=10; Line 2 Price=320, Rem.%=5; Line 4 Price=275, Rem.%=15. 2. Click 'Enregistrer manuellement'. 3. Inspect the saved quote lines and click 'Aperçu'.
- **Expected:** Prix unitaire remains 450,00 / 320,00 / 275,00 and Rem.% persists as 10% / 5% / 15% on both the form and customer-facing Aperçu/PDF.
- **Actual:** On save, Prix unitaire is silently overwritten with the net discounted price (405,00 / 304,00 / 233,75) and the Rem.% column becomes completely blank. Customer-facing Aperçu/PDF also omits the discount column entirely. If a salesperson re-enters Rem.% thinking it didn't save, it will silently apply a double discount.
- **Screenshot:** *(omitted — redacted)*
- **Console / Network:** `None`

## BUG-047 No live line subtotals or quote totals (HT/TVA/TTC) while editing a new quote before clicking Save
- **Severity:** `major`
- **Screen:** `/a/ventes/devis/new`
- **Role:** Sales (Ventes — Youssef Benali)
- **Steps:** 1. Open /a/ventes/devis/new, select customer Client A, add 4 product lines with quantities, prices, discounts, and VAT rates, and blur inputs.
- **Expected:** Each line's 'Hors taxes' cell and the bottom Montant HT / TVA / Total TTC summary update live as the user types.
- **Actual:** Every line's 'Hors taxes' column displays '—' and no HT/TVA/TTC totals appear anywhere until the user clicks 'Enregistrer manuellement'. Also displays misleading 'Votre remise maximale sous le prix proposé : 0,00 %' even though 10%/15% discounts save fine.
- **Screenshot:** *(omitted — redacted)*
- **Console / Network:** `None`

## BUG-048 Selecting a product asynchronously overwrites a user-typed unit price if filled immediately
- **Severity:** `major`
- **Screen:** `/a/ventes/devis/new`
- **Role:** Sales (Ventes — Youssef Benali)
- **Steps:** 1. On Quote #2 (Client B), select an imported product (default catalog price 1,00 DH) from autocomplete and immediately type a custom unit price (500 / 100), then save.
- **Expected:** User-entered unit prices (500,00 DH and 100,00 DH -> 1 800,00 DH TTC) are preserved.
- **Actual:** The asynchronous product-selection callback overwrote the typed unit prices back to the catalog default 1,00 DH, saving DV-2026-0003 with 7,00 DH HT / 8,40 DH TTC instead of 1 500,00 DH HT / 1 800,00 DH TTC.
- **Screenshot:** *(omitted — redacted)*
- **Console / Network:** `None`

## BUG-049 No Reminders (Relances) workflow exists anywhere for unpaid or overdue invoices
- **Severity:** `major`
- **Screen:** `/a/comptabilite/relances`
- **Role:** Sales (Ventes — Youssef Benali)
- **Steps:** 1. Look for 'Relances' / 'Rappels' in Ventes, Comptabilité (Clients, Analyse, Configuration), Balance âgée des clients, Relevé client, and customer detail pages. 2. Navigate to /a/comptabilite/relances.
- **Expected:** Sales/finance users can send or track payment reminders (Relances) for overdue invoices (especially with 189 overdue invoices totaling 23.66M DH).
- **Actual:** /a/comptabilite/relances silently redirects to '/', and there is no Relances screen, dunning button, or overdue follow-up action anywhere in Ventes or Comptabilité. Only generic manual 'Activités' chatter exists on individual documents.
- **Screenshot:** *(omitted — redacted)*
- **Console / Network:** `None`

## BUG-050 Phone 375px clips Statut pills on Factures clients (BUG-014) and Paiements lists, and hides 7 line columns on Devis form
- **Severity:** `major`
- **Screen:** `/a/comptabilite/factures`
- **Role:** Sales (Ventes — Youssef Benali)
- **Steps:** 1. Open /a/comptabilite/factures, /a/comptabilite/paiements, and /a/ventes/devis/<id> on a 375x812 phone viewport.
- **Expected:** Status badges fit inside the 375px screen without right-edge clipping (like the updated /a/ventes/devis mobile cards), and quote lines are readable on mobile.
- **Actual:** On /a/comptabilite/factures, empty 'Paiement' column pushes 'Statut' off-screen so 'Brouillon' clips to 'Brouillo' with a sliced right border. On /a/comptabilite/paiements, 'Comptabilisé' clips to 'Comptabil' and 'Enregistré' border is cut off. On /a/ventes/devis/<id>, 7 of 8 line columns (Description, Quantité, UdM, Prix unitaire, Rem.%, TVA, Hors taxes) are pushed off-screen.
- **Screenshot:** *(omitted — redacted)*
- **Console / Network:** `None`

## BUG-051 Remise en banque (REM-2026-0001) displays raw ISO timestamps ('2026-11-23T22:38') and lacks a Print/PDF bordereau de remise button
- **Severity:** `minor`
- **Screen:** `/a/comptabilite/remises`
- **Role:** Accountant (Finance — Nadia Chraibi)
- **Steps:** 1. Create and validate a Remise en banque (REM-2026-0001) with cheque CHQ-2026-0042. 2. Inspect header fields and available actions.
- **Expected:** Timestamps use French locale format ('23/11/2026 22:38') matching 'Date du dépôt' ('23/11/2026'), and a Print/PDF button generates a bank deposit slip (bordereau de remise) to bring to the bank.
- **Actual:** 'Créée le' shows '2026-11-23T22:38' and 'Validée le' shows '2026-11-23T22:41'. No Print or PDF download button exists on the validated deposit slip.
- **Screenshot:** *(omitted — redacted)*
- **Console / Network:** `No errors`

## BUG-052 Payment chatter logs untranslated raw English status keys ('recorded -> deposited', 'deposited -> Encaissé')
- **Severity:** `minor`
- **Screen:** `/a/comptabilite/paiements`
- **Role:** Accountant (Finance — Nadia Chraibi)
- **Steps:** 1. Open cheque payment 2026/0001 after depositing via REM-2026-0001 and marking 'Marquer comme encaissé'. 2. Inspect activity chatter at bottom.
- **Expected:** Status transitions display localized French labels ('Enregistré -> Déposé', 'Déposé -> Encaissé').
- **Actual:** Chatter renders mixed raw English/French keys: 'recorded -> deposited (Statut)' and 'deposited -> Encaissé (Statut)'.
- **Screenshot:** *(omitted — redacted)*
- **Console / Network:** `No errors`

## BUG-053 Relevé client still formats payment references with hyphen ('Paiement 2026-0002') instead of slash ('2026/0002') and leaves filter inputs borderless (BUG-080 partially unresolved)
- **Severity:** `minor`
- **Screen:** `/a/comptabilite/releve-client`
- **Role:** Accountant (Finance — Nadia Chraibi)
- **Steps:** 1. Open /a/comptabilite/releve-client?customer=661c0324-2494-8cac-8073-f9c74f7f312a. 2. Inspect the Client/Du/Au inputs and the Pièce column for payment 2026/0002.
- **Expected:** Payment reference matches Paiements list ('2026/0002'), and Client/Du/Au fields have clear input borders and placeholders.
- **Actual:** Reload persistence is now FIXED (?customer=<id> survives F5), but Pièce still displays 'Paiement 2026-0002' / 'Paiement 2026-0001' (hyphen instead of slash), and Client, Du, Au inputs still have no visible borders when unfocused.
- **Screenshot:** *(omitted — redacted)*
- **Console / Network:** `No errors`

## BUG-054 Comptabilité > Paramètres keeps 'Enregistrer' and 'Ignorer' active/clickable for Finance even though all settings are read-only owner-only (BUG-100 still unresolved)
- **Severity:** `minor`
- **Screen:** `/a/comptabilite/parametres`
- **Role:** Accountant (Finance — Nadia Chraibi)
- **Steps:** 1. Open Comptabilité > Configuration > Paramètres as Finance role. 2. Click 'Enregistrer'.
- **Expected:** Enregistrer and Ignorer are hidden or disabled when the current user has no editable settings on the page.
- **Actual:** Both 'Enregistrer' (bright primary button) and 'Ignorer' remain active/enabled even though every setting says 'Seul le propriétaire peut changer ce réglage.' Clicking 'Enregistrer' silently does nothing with no feedback.
- **Screenshot:** *(omitted — redacted)*
- **Console / Network:** `No errors`

## BUG-055 Employee creation free-text 'Métier' displays blank on saved Employee card (select mismatch) and form lacks phone field
- **Severity:** `minor`
- **Screen:** `/a/employes/nouveau`
- **Role:** Owner (Propriétaire Test)
- **Steps:** 1. Go to /a/employes/nouveau, enter Nom = 'Hassan Berrada', Métier = 'Menuisier Aluminium', upload face photo, click Enregistrer. 2. Inspect the saved Employee detail card (/a/employes/<id>).
- **Expected:** 'Menuisier Aluminium' displays in the Métier field on the saved card, a phone number field is available for HR contact, and the file picker label is localized in French.
- **Actual:** Although 'Menuisier Aluminium' IS persisted in the DB (it displays on Pointage), the Métier <select> on /a/employes/<id> renders completely BLANK because it isn't a predefined option. There is also no Téléphone field on the employee card, and the file input renders untranslated English 'Choose File / No file chosen'.
- **Screenshot:** *(omitted — redacted)*
- **Console / Network:** `None`

## BUG-056 Paramètres -> Rôles displays raw English internal role keys mixed with French labels (and 'Magasinier' untranslated in AR)
- **Severity:** `minor`
- **Screen:** `/a/parametres/roles`
- **Role:** Owner (Propriétaire Test)
- **Steps:** 1. Navigate to /a/parametres/roles in French. 2. Switch to Arabic and open /a/parametres/utilisateurs.
- **Expected:** All role names are localized consistently in French and Arabic.
- **Actual:** In French, /a/parametres/roles lists raw English keys ('admin', 'checker', 'driver', 'owner', 'rep', 'worker') alongside French labels ('Achats', 'Chef de chantier', 'Finance', 'Magasinier', 'Production', 'RH', 'Ventes'). In Arabic /a/parametres/utilisateurs, 'Magasinier' remains untranslated French while other roles are translated.
- **Screenshot:** *(omitted — redacted)*
- **Console / Network:** `None`

## BUG-057 Verification detail header reverts to 'Fiche client / Fiche client' right after refusal
- **Severity:** `minor`
- **Screen:** `/a/verification/attente`
- **Role:** Owner (Propriétaire Test)
- **Steps:** 1. Open pending customer card 'Client C' in /a/verification/attente. 2. Click Refuser, enter reason, and submit.
- **Expected:** Post-decision detail view continues showing the customer name 'Client C' with status 'Refusée'.
- **Actual:** After refusal, the heading loses the customer name and reverts to repeating 'Fiche client / Fiche client'.
- **Screenshot:** *(omitted — redacted)*
- **Console / Network:** `None`

## BUG-058 Arabic RTL localization/bidi defects still open: BUG-061 (partial), BUG-090, BUG-091, BUG-092 (chevron), BUG-093
- **Severity:** `minor`
- **Screen:** `/a/ventes/devis/<id>, /a/contacts/contacts, /a/parametres/general, /a/verification/attente`
- **Role:** Owner (Propriétaire Test)
- **Steps:** 1. Switch to العربية on Desktop 1440px. 2. Inspect DV-2026-0001, Contacts, Paramètres généraux -> أنواع الأنشطة, Vérification filters, and monetary figures globally.
- **Expected:** Clean RTL bidi isolation for Latin names/amounts, translated activity types, aligned filter chevrons, and consistent Arabic currency ('د.م.').
- **Actual:** (1) Contacts & DV-2026-0001 truncate Latin names from the BEGINNING ('...ent K', '...BRILL BLANC ASTRAL'); (2) DV-2026-0001 mixes French 'TVA', 'Unités', 'Exonéré (0 %)' and reverses chatter amounts ('DH 0,00 ← DH 8 625,62'); (3) All 6 default activity types in Paramètres remain French ('À faire', 'Appeler', 'Réunion', 'Email', 'Rappel', 'Télécharger un document'); (4) Verification leftmost filter chevron is detached ~120px to the left next to '500 طلبات'; (5) Currency remains Latin 'DH' everywhere alongside '(درهم)' headers.
- **Screenshot:** *(omitted — redacted)*
- **Console / Network:** `None`

## BUG-059 Visual polish: Borderless modal inputs, Chantier sticky header clips status ribbon, Remises count formatted as '1,00'
- **Severity:** `minor`
- **Screen:** `/a/marches/appels-offres?new=1, /a/chantiers/chantiers/<id>, /a/comptabilite/remises`
- **Role:** Owner (Propriétaire Test)
- **Steps:** 1. Open 'Nouvel appel d'offres' or 'Nouveau chantier' modal. 2. Scroll down slightly on a Chantier detail page. 3. Open Comptabilité -> Remises en banque.
- **Expected:** Modal text fields have subtle visible borders; sticky header does not clip the Brouillon/Accepté/Clôturé bar; check counts render as integers ('1').
- **Actual:** Unfocused modal text inputs are invisible white space; scrolling on Chantier clips the top half of 'Brouillon / Accepté / Clôturé' behind the sticky bar; Remises en banque displays 'Chèques / LCN' count as '1,00' with two decimal places.
- **Screenshot:** *(omitted — redacted)*
- **Console / Network:** `None`

## BUG-060 Saving a new Price Request leaves browser URL stuck at /a/achats/demandes/new and shows no live Sous-total/totals while drafting
- **Severity:** `minor`
- **Screen:** `/a/achats/demandes/new`
- **Role:** Purchasing (Achats — Karim Tazi)
- **Steps:** 1. Fill a valid Price Request on /a/achats/demandes/new. 2. Observe Sous-total column before saving. 3. Click 'Enregistrer manuellement' and check window.location.href.
- **Expected:** Live Sous-total and HT/TVA/TTC totals update as lines are typed, and saving updates the browser URL to /a/achats/demandes/<uuid> so F5 reload preserves the document.
- **Actual:** Before saving, every Sous-total shows '—' and no total block appears. After saving ('Enregistré'), the URL stays /a/achats/demandes/new so reloading the page loses the open draft and resets to a blank form.
- **Screenshot:** *(omitted — redacted)*
- **Console / Network:** `None`

## BUG-061 Raw English internal error & status codes leaked into French Supplier Bill UI
- **Severity:** `minor`
- **Screen:** `/a/comptabilite/factures-fournisseurs/:id`
- **Role:** Purchasing (Achats — Karim Tazi)
- **Steps:** 1. Create a Supplier Bill from PO or save a manual bill with mismatched totals. 2. Read the top alert banner and chatter timeline.
- **Expected:** All banners and chatter status labels are localized in clear French.
- **Actual:** Banners display raw snake_case codes 'À compléter : invalid_date' and 'À compléter : totals_mismatch'; chatter displays 'proposed -> needs_check (Statut)'.
- **Screenshot:** *(omitted — redacted)*
- **Console / Network:** `None`

## BUG-062 Price Request Aperçu says 'votre client le verra' and labels Draft RFQ as 'Bon de commande'
- **Severity:** `minor`
- **Screen:** `/a/achats/demandes/:id/apercu`
- **Role:** Purchasing (Achats — Karim Tazi)
- **Steps:** 1. Open a draft Demande de prix and click 'Aperçu'.
- **Expected:** Banner should reference 'votre fournisseur' and title should say 'Demande de prix' while in draft/RFQ state.
- **Actual:** Banner reads 'Voici le document tel que votre client le verra' (copy-pasted from Sales) and document heading says 'Bon de commande' while still a draft Demande de prix.
- **Screenshot:** *(omitted — redacted)*
- **Console / Network:** `None`

## BUG-063 Arabic RTL mode truncates the start of Latin supplier names and PO references
- **Severity:** `minor`
- **Screen:** `/a/achats/fournisseurs`
- **Role:** Purchasing (Achats — Karim Tazi)
- **Steps:** 1. Switch interface language to العربية via Mon profil. 2. Open /a/achats/fournisseurs and /a/achats/demandes.
- **Expected:** Latin company names and document references render with dir='auto' so truncation happens at the end rather than cutting off initial letters.
- **Actual:** Supplier cards truncate from the left ('...nisseur A', '...nisseur B', '...nisseur D') and PO references truncate as '...F-2026-0001'.
- **Screenshot:** *(omitted — redacted)*
- **Console / Network:** `None`

## BUG-064 Dead bulk-selection checkboxes on /a/inventaire/stock and /a/inventaire/variantes show '2 sélectionné(s)' with zero bulk actions
- **Severity:** `minor`
- **Screen:** `/a/inventaire/stock`
- **Role:** Stock Keeper (Magasinier — Omar El Fassi)
- **Steps:** 1. Open /a/inventaire/stock or /a/inventaire/variantes. 2. Check 2+ row checkboxes.
- **Expected:** Selecting multiple rows should reveal a bulk action menu (e.g. Export CSV, Bulk Inventory Count, Print Labels, Archive).
- **Actual:** A pill '2 sélectionné(s) ×' appears in the toolbar, with zero action buttons available.
- **Screenshot:** *(omitted — redacted)*
- **Console / Network:** `None`

## BUG-065 HTTP 404 on /a/poste/travail for worker avatar image
- **Severity:** `minor`
- **Screen:** `/a/poste/travail`
- **Role:** Stock Keeper (Magasinier — Omar El Fassi)
- **Steps:** 1. Open Poste de travail (/a/poste/travail) when worker Hassan Berrada is listed.
- **Expected:** Worker avatar loads cleanly or falls back without a 404 network error.
- **Actual:** GET /v1/files/86b1f701-18ec-4a75-9454-2f155ea11ee3 returns HTTP 404 {"code":"not_found"} and logs a console error.
- **Screenshot:** *(omitted — redacted)*
- **Console / Network:** `GET https://app.mosaid.ma/v1/files/86b1f701-18ec-4a75-9454-2f155ea11ee3 -> 404 {"code":"not_found"}`

## BUG-066 Quantity and Motif inputs on Transfert interne and Rebut forms have no visible borders/underlines until focused
- **Severity:** `minor`
- **Screen:** `/a/inventaire/rebut/new`
- **Role:** Stock Keeper (Magasinier — Omar El Fassi)
- **Steps:** 1. Open /a/inventaire/interne/new or /a/inventaire/rebut/new on Desktop 1440px or Phone 375px (FR or AR).
- **Expected:** Editable inputs (Quantité, Motif) should have clear borders, underlines, or placeholders so users know where to click/tap.
- **Actual:** Quantité and Motif render as blank white space with no border or underline (only a tiny resize handle for Motif), making them nearly invisible on mobile.
- **Screenshot:** *(omitted — redacted)*
- **Console / Network:** `None`

## BUG-067 Receipt display number mismatch: API returns 'BRF-2026-0001' while UI displays '2026/0001'
- **Severity:** `minor`
- **Screen:** `/a/inventaire/receptions`
- **Role:** Stock Keeper (Magasinier — Omar El Fassi)
- **Steps:** 1. View validated receipt in /a/inventaire/receptions and its detail page.
- **Expected:** Consistent document numbering matching displayNumber ('BRF-2026-0001') across list, detail, and API.
- **Actual:** receipts.list returns displayNumber='BRF-2026-0001', but UI renders '2026/0001'. Also minor Arabic spacing typo on /a/inventaire/rebut/new: 'تسجيل ك تالف / هالك' instead of 'تسجيل كتالف / هالك'.
- **Screenshot:** *(omitted — redacted)*
- **Console / Network:** `receipts.list displayNumber='BRF-2026-0001'`

## BUG-068 Uncashed post-dated Cheque in Portefeuille shows under 'Paiements non lettrés' instead of 'Effets en cours' on Aged Balance
- **Severity:** `minor`
- **Screen:** `/a/comptabilite/balance-clients`
- **Role:** Sales (Ventes — Youssef Benali)
- **Steps:** 1. Record a partial Cheque payment of 1 015,00 DH for Client E (CHQ-TEST-1001, due 15/12/2026) -> status is 'Enregistré' / 'En portefeuille'. 2. Open /a/comptabilite/balance-clients and inspect Client E row.
- **Expected:** The uncashed cheque in Portefeuille appears in 'Effets en cours' (1 015,00 DH) rather than cleared 'Paiements non lettrés'.
- **Actual:** Client E shows 'Effets en cours: 0,00 DH' and 'Paiements non lettrés: 1 015,00 DH', mixing uncashed cheques with cleared bank transfers.
- **Screenshot:** *(omitted — redacted)*
- **Console / Network:** `None`

## BUG-069 Invoice posting and Credit Notes (Avoirs) cannot be completed while company invoicingLive=false, yet Confirmer button stays enabled and /a/comptabilite/avoirs/new errors
- **Severity:** `minor`
- **Screen:** `/a/ventes/factures/<id>`
- **Role:** Sales (Ventes — Youssef Benali)
- **Steps:** 1. Create Draft Invoice #1 (Client A) or Draft Invoice #2 (Client B) and click the primary purple 'Confirmer' button. 2. Look for 'Avoir' / 'Note de crédit' on the invoice or on /a/comptabilite/avoirs and navigate to /a/comptabilite/avoirs/new.
- **Expected:** If invoicing is not yet live, 'Confirmer' should be visually muted/disabled or clearly labeled; Credit Note creation path should be clear and /a/comptabilite/avoirs/new should not treat 'new' as an ID.
- **Actual:** Clicking purple 'Confirmer' fires POST /v1/op/invoices.post -> HTTP 409 {"code":"not_live"} and shows a modal explaining the owner must activate official invoicing. Because invoices remain Draft, no Credit Note (Avoir) button exists on invoices, /a/comptabilite/avoirs has no 'Nouveau' button, and /a/comptabilite/avoirs/new displays 'Notes de crédit / new — Aucun enregistrement trouvé'.
- **Screenshot:** *(omitted — redacted)*
- **Console / Network:** `POST https://app.mosaid.ma/v1/op/invoices.post -> 409 {"code":"not_live"}`

## BUG-070 CRM Opportunity stays on /a/crm/pipeline/new after saving (BUG-074 variant) and logs raw English field name '(expected_revenue)' in French chatter
- **Severity:** `minor`
- **Screen:** `/a/crm/pipeline/new`
- **Role:** Sales (Ventes — Youssef Benali)
- **Steps:** 1. Open /a/crm/pipeline/new, create opportunity 'AO N° 88/2026 - Fourniture et pose menuiserie aluminium et peinture Client B' with expected revenue 350000, and click 'Enregistrer manuellement'. 2. Inspect browser URL and bottom chatter log.
- **Expected:** Browser URL updates to /a/crm/pipeline/<id> so F5 reloads the saved opportunity, and chatter logs '(Revenu attendu)'.
- **Actual:** URL stays on /a/crm/pipeline/new after saving (pressing F5 loses the record), and the chatter logs '0,00 DH → 350 000,00 DH (expected_revenue)' in untranslated English snake_case. Similarly, draft Quotes still display heading 'Nouveau' until confirmed.
- **Screenshot:** *(omitted — redacted)*
- **Console / Network:** `None`

## BUG-071 Minor Arabic RTL layout/i18n issues on Devis form: untranslated VAT/unit labels, awkward totals alignment, and left-truncated Latin product names
- **Severity:** `minor`
- **Screen:** `/a/ventes/devis/<id>`
- **Role:** Sales (Ventes — Youssef Benali)
- **Steps:** 1. Switch profile language to 'العربية' and open /a/ventes/devis and /a/ventes/devis/<id>. 2. Inspect table cells and totals block, then switch back to French.
- **Expected:** Arabic mode translates tax/unit labels ('TVA 20 %', 'Exonéré (0 %)', 'Unités'), aligns totals cleanly, and keeps Latin product names LTR.
- **Actual:** Overall RTL mirroring (dir='rtl', sidebar right, zero overflowX) works well, but 'TVA 20 %', 'Exonéré (0 %)', 'Unités', and 'DH' remain French; totals wrap 'المجموع شامل الضريبة (TTC):' awkwardly; and Latin product descriptions truncate on the left ('...ITH BRILL BLANC ASTRAL').
- **Screenshot:** *(omitted — redacted)*
- **Console / Network:** `None`

## BUG-072 Confirmation toast ('Enregistré' / 'C'est fait') at bottom-right directly covers the quote Grand Total
- **Severity:** `minor`
- **Screen:** `/a/ventes/devis/<id>`
- **Role:** Sales (Ventes — Youssef Benali)
- **Steps:** 1. Save or confirm a 4-line quote on Desktop 1440x900.
- **Expected:** Status toast appears without obscuring the document's Total TTC.
- **Actual:** The floating bottom-right toast ('Enregistré' / 'C'est fait') sits directly on top of 'Total : 8 625,62 DH'.
- **Screenshot:** *(omitted — redacted)*
- **Console / Network:** `None`

## 3. Wrong Totals & Hand-Checked Math Verification

### Confirmed Wrong Totals / Calculation Discrepancies

| # | Document / Screen | Calculation (By Hand) | What Mosaid Showed | Root Cause / Impact | Screenshot |
|---|---|---|---|---|---|
| 1 | **Supplier Bill `FA-FOURN-A-001`** (from PO `BCF-2026-0001`) | `10×125,50` (20%) + `5×84,00` (14%) + `4×210,25` (20%) = **`2 516,00 DH` HT** + **`478,00 DH` TVA** = **`2 994,00 DH` TTC** | Line **`Hors taxes`** column displays **`1 506,00` + `478,80` + `1 009,20` = `2 994,00 DH`** (TTC values labeled as HT!) alongside `TVA = 478,00 DH`; footer omits Total HT. | **Column mislabeling / data corruption**: TTC is written into `Hors taxes` on PO→Bill generation (and all 3 `Libellé` names are wiped). | *(omitted)* |
| 2 | **Supplier Bill `FA-FOURN-B-002`** (manual) | `1 000,00` @ 20% (`200,00` TVA) + `500,00` @ 14% (`70,00` TVA) = **`1 500,00 DH` HT** + **`270,00 DH` TVA** = **`1 770,00 DH` TTC** | Entering `1 000,00` and `500,00` in `Hors taxes` is **rejected** with `À compléter : totals_mismatch`. Only entering TTC (`1 200,00` and `570,00`) inside `Hors taxes` clears the error. | Validator compares sum of `Hors taxes` column against `Total TTC (imprimé)` instead of `Total TTC − TVA`! | *(omitted)* |
| 3 | **Opening Invoices Import (`4_factures_clients_impayees.xlsx`)** | Sum of all 189 rows' `Montant dû` = **`23 665 435,54 DH`**. Excluding both refused rows (Row 78 `3 015,00` + Row 131 `51 072,00`) = `23 611 348,54 DH`. | Row 2 (`F-XXXX-1`) error: **`fichier : 23 662 420,54, attendu : 23 665 435,54`** (difference = exactly `3 015,00 DH`). | Inconsistent sum order: excluded Row 78 (`Client introuvable`) but *included* refused Row 131 (`date invalide`), then attached file-level error to valid Row 2. | *(omitted)* |
| 4 | **`Accueil > On vous doit` & `Client D` unpaid balance** (after `60 788,64 DH` collected) | Opening unpaid `23 665 435,54` − posted payments (`50 000,00` Client A + `10 000,00` Client C + `788,64` Client D) = **`23 604 646,90 DH`** (`188` unpaid invoices). | `Accueil > On vous doit` stays **`23 665 435,54 DH` (`189 factures`)**; `Client D` still shows `Total dû : 788,64 DH` with `Paiements non lettrés : 788,64 DH`; `Accueil > Solde des caisses` & Compta `Banque` stay `0,00 DH` / empty. | Because the 189 imported opening invoices cannot be allocated (`Affecter` says *"Aucune facture ouverte"*), payments remain permanently unallocated. | *(omitted)* |

### Hand-Checked Documents & Reports Verification (15 Checks)

| # | Document / Report | Formula / Breakdown | Expected (Hand) | UI Shown | Match |
|---|---|---|---|---|---|
| 1 | **Quote #1 / DV-2026-0001 -> Order BC-2026-0001 -> Draft Invoice #1 (Client A)** (Sales) | 10x 15KG ZENITH BRILL BLANC ASTRAL @450 -10% (4050 HT, TVA 20%=810) + 5x 20KG COLLE A BOIS DYNAGLUE @320 -5% (1520 HT, TVA 14%=212.80) + 12x 2420.100141 SERRURE P 20MM @85.50 -0% (1026 HT, TVA 7%=71.82) + 4x 20KG KHAYAL PEINTURE DECO BLANC @275 -15% (935 HT, TVA 0%=0) | `HT 7,531.00 / TVA 1,094.62 / TTC 8,625.62` | `HT 7,531.00 / TVA 1,094.62 / TTC 8,625.62` | ✅ Exact |
| 2 | **Quote #2 / DV-2026-0003 -> Order BC-2026-0002 -> Draft Invoice #2 (Client B — catalog price overwrite occurred)** (Sales) | 2x 15KG ZENITH BRILL BLANC ASTRAL @1.00 (2.00 HT, TVA 20%=0.40) + 5x 2420.100141 SERRURE P 20MM @1.00 (5.00 HT, TVA 20%=1.00) | `HT 7.00 / TVA 1.40 / TTC 8.40` | `HT 7.00 / TVA 1.40 / TTC 8.40` | ✅ Exact |
| 3 | **Client A Credit Exposure (Comptabilité tab)** (Sales) | Factures ouvertes 727537.54 + Commandes ouvertes 8625.62 - Acomptes et avoirs 50000.00 = Encours total 686163.16 | `686,163.16 DH` | `686,163.16 DH` | ✅ Exact |
| 4 | **PR #1 / PO BCF-2026-0001 (Fournisseur A)** (Purchasing) | 10 x 125.50 @ 20% (1255.00 HT + 251.00 TVA) + 5 x 84.00 @ 14% (420.00 HT + 58.80 TVA) + 4 x 210.25 @ 20% (841.00 HT + 168.20 TVA) | `HT 2,516.00 / TVA 478.00 / TTC 2,994.00` | `HT 2,516.00 / TVA 478.00 / TTC 2,994.00` | ✅ Exact |
| 5 | **Supplier Bill #1 FA-FOURN-A-001 (from PO BCF-2026-0001, with PDF attached)** (Purchasing) | UI 'Hors taxes' column displays TTC values 1506.00 + 478.80 + 1009.20 (= 2994.00) with TVA 251.00 + 58.80 + 168.20 (= 478.00); HT total omitted from footer | `HT 2,516.00 / TVA 478.00 / TTC 2,994.00` | `HT 2,994.00 / TVA 478.00 / TTC 2,994.00` | ❌ Wrong |
| 6 | **Supplier Bill #2 FA-FOURN-B-002 (Fournisseur B, without file, 83d overdue)** (Purchasing) | Line 1: 1000.00 HT @ 20% (200.00 TVA) + Line 2: 500.00 HT @ 14% (70.00 TVA); rejected as totals_mismatch until TTC (1200 + 570 = 1770) placed in 'Hors taxes' column | `HT 1,500.00 / TVA 270.00 / TTC 1,770.00` | `HT 1,770.00 / TVA 270.00 / TTC 1,770.00` | ❌ Wrong |
| 7 | **Supplier Payments List Total (2026/0001 Virement + 2026/0002 Chèque)** (Purchasing) | 2994.00 DH (Fournisseur A) + 770.00 DH (Fournisseur B) | `3,764.00 DH` | `3,764.00 DH` | ✅ Exact |
| 8 | **Draft Invoice Client A (<invoice-id>)** (Accountant) | 10×405.00 @20% (4050 HT, 810 TVA) + 5×304.00 @14% (1520 HT, 212.80 TVA) + 12×85.50 @7% (1026 HT, 71.82 TVA) + 4×233.75 @0% (935 HT, 0 TVA) | `HT 7,531.00 / TVA 1,094.62 / TTC 8,625.62` | `HT 7,531.00 / TVA 1,094.62 / TTC 8,625.62` | ✅ Exact |
| 9 | **Balance âgée des clients (56 clients / 189 imported unpaid invoices)** (Accountant) | d61To90 (583,200.00) + d90Plus (23,082,235.54) = 23,665,435.54 DH vs Excel 4_factures_clients_impayees.xlsx Montant dû sum | `23,665,435.54 DH` | `23,665,435.54 DH` | ✅ Exact |
| 10 | **Relevé client — Client B (6 imported opening invoices)** (Accountant) | Opening 01/01/2026 (1,130,400 + 10,207,080 + 195,432 = 11,532,912.00) + 317,310.00 (21/04) + 270,840.00 (28/04) + 115,450.00 (30/06) | `12,236,512.00 DH` | `12,236,512.00 DH` | ✅ Exact |
| 11 | **Relevé client — Client A (after Virement 2026/0002 = 50,000.00 DH)** (Accountant) | Opening 01/01/2026 (237,024 + 8,181.84 + 15,130.13 + 2,901.17 + 464,300.40 = 727,537.54) - Virement 50,000.00 = 677,537.54 | `677,537.54 DH` | `677,537.54 DH` | ✅ Exact |
| 12 | **Relevé client — Client C (after encashed Chèque 2026/0001 = 10,000.00 DH)** (Accountant) | Opening 01/09/2026 (583,200.00) - Encashed Chèque CHQ-2026-0042 (10,000.00) = 573,200.00 | `573,200.00 DH` | `573,200.00 DH` | ✅ Exact |
| 13 | **Client Credit Exposure — Client A (Comptabilité tab)** (Accountant) | Factures ouvertes (727,537.54) + Commandes ouvertes (8,625.62) - Acomptes et avoirs (50,000.00) = 686,163.16 DH vs 800,000.00 limit (85.77% -> orange Proche de la limite) | `686,163.16 DH` | `686,163.16 DH` | ✅ Exact |
| 14 | **Appel d'offres AO N° 18/2026 - Bordereau des prix (/a/marches/appels-offres/<id>)** (Owner) | 1.1: 12 m² × 3 450,50 (TVA 20%) = 41 406,00; 1.2: 8 U × 1 875,00 (TVA 20%) = 15 000,00; 1.3: 1 F × 15 000,00 (TVA 20%) = 15 000,00 | `HT 71,406.00 / TVA 14,281.20 / TTC 85,687.20` | `HT 71,406.00 / TVA 14,281.20 / TTC 85,687.20` | ✅ Exact |
| 15 | **Bon de commande DV-2026-0001 - Client A (/a/ventes/devis/<id>)** (Owner) | 10×405,00 @20% (4 050,00 + 810,00 TVA); 5×304,00 @14% (1 520,00 + 212,80 TVA); 12×85,50 @7% (1 026,00 + 71,82 TVA); 4×233,75 @0% (935,00 + 0,00 TVA) | `HT 7,531.00 / TVA 1,094.62 / TTC 8,625.62` | `HT 7,531.00 / TVA 1,094.62 / TTC 8,625.62` | ✅ Exact |

## 4. Slow Screens (> 2.0s Desktop or > 3.0s Phone)

| Screen | Row Count | Desktop 1440px | Phone 375px | Role / Notes |
|---|---|---|---|---|
| `/a/verification/attente` | 503 | **2.01s** | **4.09s** | Owner (no pagination — renders all 503 DOM rows at once!) |
| `/a/accueil/accueil` | 189 | **3.76s** | 2.05s | Sales (consistent >2.4s across all roles) |
| `/a/marches/avis` | 80 | **3.17s** | — | Owner (5,607 total notices, 80/page) |
| `/a/ventes/analyse-ventes` | 0 | **2.61s** | — | Sales |
| `/a/inventaire/reassort` | 0 | **2.57s** | — | Sales |
| `/a/comptabilite/paiements-fournisseurs` | 2 | **2.57s** | 1.61s | Purchasing |
| `/a/inventaire/produits` | 2930 | **2.31s** | 2.56s | Sales |
| `/a/marches/contrats` | 0 | **2.50s** | — | Owner |
| `/a/ventes/produits` | 2930 | **2.33s** | 2.12s | Sales |
| `/a/ventes/parametres` | 0 | **2.32s** | — | Sales |
| `/a/comptabilite/fournisseurs` | 330 | **2.25s** | — | Accountant |
| `/a/inventaire/receptions` | 2 | **2.24s** | 1.66s | Purchasing |
| `/a/comptabilite/rapprocher` | 0 | **2.23s** | 1.61s | Accountant |
| `/a/poste/travail` | 0 | **2.18s** | 1.75s | Stock |
| `/a/fabrication/consommations` | 0 | **2.17s** | — | Stock |
| `/a/inventaire/stock` | 2930 | **2.16s** | 1.97s | Sales |
| `/a/ventes/variantes` | 2930 | **2.15s** | — | Sales |
| `/a/comptabilite/factures` | 2 | **2.15s** | 1.68s | Sales |
| `/a/comptabilite/factures-fournisseurs` | 2 | **2.15s** | 1.59s | Purchasing |
| `/a/ventes/clients` | 172 | **2.13s** | — | Sales |
| `/a/crm/pipeline` | 0 | **2.12s** | — | Sales |
| `/a/comptabilite/parametres` | 0 | **2.07s** | — | Accountant |
| `/a/comptabilite/paiements` | 4 | **2.02s** | 2.06s | Sales |
| `/a/fabrication/variantes` | 2930 | **2.06s** | — | Stock |
| `/a/ventes/analyse-vendeurs` | 0 | **2.05s** | — | Sales |
| `/a/ventes/devis` | 3 | **2.03s** | 1.73s | Sales |
| `/a/contacts/contacts` | 172 | **2.03s** | 1.60s | Sales |

*Fast benchmarks on real data worth noting:* `/a/achats/fournisseurs` (330 rows: `1.98s` desktop / `1.60s` phone), `/a/comptabilite/clients` (172 rows: `1.63s` desktop), `/a/comptabilite/balance-clients` (56 rows / 189 invoices: `1.78s` desktop / `1.76s` phone), `/a/inventaire/stock` (2,930 rows paginated 80/page: `1.71s–1.97s` desktop / `1.66s–1.97s` phone).

## 5. Convenience & UX Friction

## UX-001 Product import requires manually splitting 13k+ catalogs, adding a dummy TVA % column, and discovering hidden 'Télécharger les lignes refusées' gate
- **Workflow:** Migrating a real workshop's Odoo product catalog (3_produits.xlsx, 13,056 rows) into Mosaid
- **Clicks today:** 50+ clicks + external Excel editing across 5 files (and still blocked by server 400 on chunks 2–5)
- **What it should be:** Upload 3_produits.xlsx directly (streamed server-side >5,000 rows), auto-recognize 'Unités', offer a 'TVA par défaut (20 %)' option + Coût/Catégorie mapping, and let user click 'Importer les lignes valides' in 3 clicks.
- **Who would use it / Excel comparison:** Owner / Office Admin migrating from Odoo or Excel (Excel opens 13,056 rows in 1 click)

## UX-002 No built-in Stock Keeper ('Magasinier') Personne role & mandatory face photo for back-office staff creation
- **Workflow:** Setting up workshop staff roles (Sales, Buyer, Stock Keeper, Accountant) in Paramètres
- **Clicks today:** 25+ clicks (create custom Magasinier role from Production, hunt through 82 technical permission codes like stock.correct, upload mandatory face photos for every accountant/buyer)
- **What it should be:** Ship a built-in 'Magasinier' (Personne) role with stock.view_movements/post/correct, make face photo optional for non-Pointage office roles, and explain 'Ventes' vs 'Commercial' in plain French.
- **Who would use it / Excel comparison:** Owner onboarding a workshop team

## UX-003 No bulk approve/select in Vérification for 503 imported customer/supplier cards
- **Workflow:** Post-Excel import verification clearance
- **Clicks today:** 2012
- **What it should be:** 3 clicks (Filter 'Fiche client' -> Select all / Select matching -> Bulk 'Approuver la sélection' with single PIN)
- **Who would use it / Excel comparison:** Owner / Vérificateur (and far slower than Excel where imported rows are immediately usable)

## UX-004 Cannot upload a PDF directly from a Tender's 'Dossier' tab ('Joindre')
- **Workflow:** Attaching CPS / Déclaration sur l'honneur / Attestations to an Appel d'offres
- **Clicks today:** 9
- **What it should be:** 2 clicks (Click 'Joindre' -> drag/drop or upload PDF directly in the modal, auto-tagged with the required Pièce type and linked to the tender folder)
- **Who would use it / Excel comparison:** Owner / Responsable Marchés publics

## UX-005 Creating an Employee forces uploading a face photo upfront
- **Workflow:** Adding new workshop/site employees in HR (/a/employes/nouveau)
- **Clicks today:** 5
- **What it should be:** Allow saving employee with name + métier + phone + daily rate immediately, with face photo optional until first site check-in
- **Who would use it / Excel comparison:** Owner / HR Admin (unlike Excel where adding a worker is 1 row)

## UX-006 Pointage shows dead-end message until user manually configures Chantier -> Équipe -> Enregistrer l'équipe
- **Workflow:** First-time daily attendance (Pointage)
- **Clicks today:** 10
- **What it should be:** Show a direct 'Configurer l'équipe d'un chantier' CTA button (or auto-include Owner/Chef de chantier on newly created chantiers)
- **Who would use it / Excel comparison:** Owner / Chef de chantier

## UX-007 Zero CSV / Excel / PDF export buttons on ANY list or report across the entire app
- **Workflow:** Exporting invoices, payments, VAT report (SIMPL-TVA), aged receivables, client statements, stock lists, or quotes to share with an external accountant or boss
- **Clicks today:** Impossible (0 export buttons across 60+ screens)
- **What it should be:** One-click 'Exporter (Excel / CSV)' + 'Imprimer PDF' in the Action bar of every list and accounting report.
- **Who would use it / Excel comparison:** Accountant, Owner, Sales, Buyer, Stock Keeper — Excel wins by default until exports exist

## UX-008 Unfocused text inputs in creation modals (Nouvel appel d'offres, Nouveau chantier) have no visible border
- **Workflow:** Creating tenders or chantiers
- **Clicks today:** 6
- **What it should be:** Give all editable inputs a subtle 1px border/fill so users immediately see where to click and type
- **Who would use it / Excel comparison:** All roles

## UX-009 Row selection checkboxes exist across almost every list (Devis, Factures, Paiements, Portefeuille, Demandes, Stock, Variantes) with ZERO bulk actions
- **Workflow:** Confirming, invoicing, paying, printing, exporting, or deleting drafts in bulk across Ventes, Achats, Inventaire, and Comptabilité
- **Clicks today:** N × 4–6 clicks one-by-one (checkboxes display 'X sélectionné(s)' with no action toolbar at all)
- **What it should be:** Contextual bulk action bar on selecting ≥1 row: Confirmer, Facturer, Imprimer PDF, Exporter Excel/CSV, Supprimer brouillons, Marquer encaissé.
- **Who would use it / Excel comparison:** All roles (Sales, Buyer, Stock Keeper, Accountant, Owner) — Excel handles bulk edits/exports in 2 clicks

## UX-010 Encashing a deposited cheque cannot be done from Remise en banque or Portefeuille — requires navigating back to Paiements and opening each cheque individually
- **Workflow:** Post-deposit cheque encashment (Encaisser)
- **Clicks today:** 7
- **What it should be:** Allow clicking a cheque directly from Portefeuille or bulk-marking all cheques on REM-2026-0001 as 'Encaissé' in 1-2 clicks
- **Who would use it / Excel comparison:** Accountant / Treasury

## UX-011 Balance âgée des clients has no Total footer row and no search/filter by client or overdue bucket
- **Workflow:** Monthly AR aging review across 56+ clients (23.67M DH)
- **Clicks today:** 10
- **What it should be:** Show a sticky Total row per aging column (Non échu, 1-30j, 31-60j, 61-90j, >90j, Effets en cours, Paiements non lettrés, Avoirs) plus quick search & Excel/PDF export
- **Who would use it / Excel comparison:** Accountant / Owner

## UX-012 Rapprocher ('Saisir un relevé') is hidden inside an unstyled <details> disclosure with raw inline inputs and no guidance on where to create a bank account
- **Workflow:** Monthly bank statement import & reconciliation
- **Clicks today:** 8
- **What it should be:** Styled form/modal with a '+ Nouveau compte bancaire' inline link, localized French date/file inputs, and clear CSV/XLSX template download
- **Who would use it / Excel comparison:** Accountant / Finance

## UX-013 No printable/PDF Relevé client or Bordereau de remise en banque
- **Workflow:** Sending client account statement to public-sector clients (e.g. Client B) or bringing cheque deposit slip to Attijariwafa Bank
- **Clicks today:** 99
- **What it should be:** 1-click 'Télécharger PDF' / 'Imprimer' button on Relevé client and on validated Remises en banque (just like Facture /apercu)
- **Who would use it / Excel comparison:** Accountant / Finance

## UX-014 Sale Price column is completely missing from Ventes > Produits (both Kanban and List views)
- **Workflow:** Checking catalog prices while quoting a customer across 2,930 products
- **Clicks today:** 3
- **What it should be:** Show 'Prix de vente' directly on product cards and in the Produits list table so salespeople don't have to open every product detail page one by one.
- **Who would use it / Excel comparison:** Salesperson

## UX-015 Confirming a Quote leaves the user on the Quote page instead of opening or offering direct actions on the Sales Order
- **Workflow:** Quote -> Confirm -> Deliver -> Invoice
- **Clicks today:** 7
- **What it should be:** Either navigate directly to the created Bon de commande (BC-2026-0001) upon confirming, or provide 'Créer une livraison' / 'Créer une facture' right on the confirmed document (saving 1-2 redundant hops).
- **Who would use it / Excel comparison:** Salesperson

## UX-016 Default 'Mes devis' filter hides all company quotes created by other staff (BUG-018)
- **Workflow:** Checking company quote pipeline on /a/ventes/devis
- **Clicks today:** 2
- **What it should be:** Show all accessible quotes by default (or make 'Mes devis' an opt-in quick filter) so users don't see a false empty state 'Aucun enregistrement trouvé'.
- **Who would use it / Excel comparison:** Salesperson & Sales Manager

## UX-017 Quotes lack per-rate VAT breakdown (unlike Invoices which now display Base HT & TVA per rate)
- **Workflow:** Sending multi-VAT quotes (20%, 14%, 7%, 0%) to B2B/public sector clients
- **Clicks today:** 0
- **What it should be:** Show the same per-rate VAT breakdown (Base HT à X% / TVA à X%) on Devis and Devis Aperçu/PDF as on Factures.
- **Who would use it / Excel comparison:** Salesperson & Public-Sector Clients

## UX-018 Column header sorting does not sort Stock quantities on /a/inventaire/stock
- **Workflow:** Finding in-stock products among 2,930 items
- **Clicks today:** 2
- **What it should be:** Clicking 'Disponible' column header should sort descending/ascending by stock quantity.
- **Who would use it / Excel comparison:** Salesperson & Warehouse

## UX-019 Contacts Kanban cards show only Name and City (no phone, email, ICE, or unpaid balance)
- **Workflow:** Quickly calling or checking credit exposure of 172 customers
- **Clicks today:** 3
- **What it should be:** Display phone number, ICE, and unpaid balance badge on customer cards/list rows (like Excel customer trackers).
- **Who would use it / Excel comparison:** Salesperson

## UX-020 Buyer (Achats role) cannot create a new Supplier or a new Product when sourcing from a new vendor
- **Workflow:** Onboarding a new supplier or catalog item during RFQ creation
- **Clicks today:** 0
- **What it should be:** Buyer should be able to propose/create a draft supplier (already gated by 'En attente du Contrôleur' verification!) and propose/create a product directly or inline from RFQ lines instead of being completely blocked.
- **Who would use it / Excel comparison:** Acheteur

## UX-021 No discount ('Remise %') column on Price Request / Purchase Order lines
- **Workflow:** Entering supplier negotiated line discounts on RFQ/PO
- **Clicks today:** 0
- **What it should be:** Optional 'Remise %' column on PR/PO lines (standard in Moroccan B2B procurement and trivial in Excel).
- **Who would use it / Excel comparison:** Acheteur

## UX-022 Receiving goods with destination warehouse or Lot/Expiry requires 9+ clicks across PO -> Modal -> Draft -> Inventory -> Optional Columns -> Save -> Validate
- **Workflow:** PO -> Goods Receipt with store/warehouse and batch/lot/expiry
- **Clicks today:** 11
- **What it should be:** The 'Recevoir les produits' modal on PO should include Destination Warehouse/Location and optional Lot/Expiry fields (defaulting to main warehouse), completing in 3 clicks. Also Lot/Péremption column visibility resets to hidden on every reload.
- **Who would use it / Excel comparison:** Acheteur / Magasinier

## UX-023 No 'Espèces' (Cash) payment method for Supplier Payments
- **Workflow:** Recording small cash supplier purchases (hardware, transport < 5,000 DH)
- **Clicks today:** 0
- **What it should be:** Offer 'Espèces' alongside Virement, Chèque, and LCN (with optional Moroccan 5,000 DH cash ceiling warning).
- **Who would use it / Excel comparison:** Acheteur / Comptable

## UX-024 No default Warehouse/Stock location configured in company; receiving into Chantier immediately consumes stock (-qty Sortie fabrication)
- **Workflow:** Receiving purchased materials into atelier stock
- **Clicks today:** 0
- **What it should be:** Every company should have a default 'Magasin / Stock principal' location out of the box so purchased stock increases Disponible on /a/inventaire/stock instead of zeroing out via Chantier Sortie fabrication.
- **Who would use it / Excel comparison:** Acheteur / Propriétaire

## UX-025 Awkward plural label 'Imprimer des demandes de prix' on a single RFQ form, and dropdown chevron overlaps product text
- **Workflow:** Viewing and printing a single Demande de prix
- **Clicks today:** 1
- **What it should be:** Label button 'Imprimer la demande de prix' and add right-padding on Product autocomplete inputs so the chevron never covers text.
- **Who would use it / Excel comparison:** Acheteur

## UX-026 No quick supplier-to-supplier price comparison view on Demandes de prix (unlike Excel comparison sheet)
- **Workflow:** Comparing 2–3 supplier quotes for the same items before choosing winner
- **Clicks today:** 12
- **What it should be:** Add a 'Comparer les offres' side-by-side table or duplicate-RFQ-to-another-supplier action.
- **Who would use it / Excel comparison:** Acheteur

## UX-027 No physical inventory count sheet or bulk stock adjustment workflow
- **Workflow:** Monthly inventory count across 2,930 products
- **Clicks today:** 999
- **What it should be:** 1 click to open 'Inventaire physique' (filter by warehouse/category), enter counted quantities inline in a spreadsheet-like table with automatic discrepancy (+/-) preview, and 1 click 'Appliquer l'inventaire' (today completely impossible — worse than Excel/paper stock card).
- **Who would use it / Excel comparison:** Stock Keeper (Magasinier)

## UX-028 Zero export (CSV/Excel/PDF), print, barcode scan, or label printing across all Inventaire screens
- **Workflow:** Audit stock list, print shelf/bin labels, scan barcodes during receiving/picking
- **Clicks today:** 999
- **What it should be:** Export CSV/Excel button on Stock/Emplacements/Historique, Print button on Réceptions/Livraisons/Stock Valuation, Barcode scan input (camera/USB wedge) on Transferts/Réceptions/Livraisons, and Print Product/Lot Labels.
- **Who would use it / Excel comparison:** Stock Keeper (Magasinier)

## UX-029 Single-item Transfert interne & Rebut forms (cannot move or scrap multiple products in one voucher)
- **Workflow:** Restocking workshop or scrapping a damaged pallet of 10 different items
- **Clicks today:** 50
- **What it should be:** Multi-line transfer & scrap documents (like Réceptions/Livraisons) so a Stock Keeper moves 10 products in 1 bon de transfert (~12 clicks) instead of repeating 10 separate forms (~50+ clicks).
- **Who would use it / Excel comparison:** Stock Keeper (Magasinier)

## UX-030 On Phone 375px, Stock table is unusable for warehouse floor lookups because quantity column is off-screen
- **Workflow:** Walking aisles with a phone to verify stock levels
- **Clicks today:** 3
- **What it should be:** Responsive mobile list rows showing Product name + bold available qty badge right on screen (like /a/inventaire/produits Kanban cards already do nicely!).
- **Who would use it / Excel comparison:** Stock Keeper (Magasinier)

## UX-031 No stock valuation summary / total inventory value KPI on Aperçu or Stock
- **Workflow:** Checking total warehouse value and pending alerts at start of shift
- **Clicks today:** 999
- **What it should be:** Show total stock value (DH), count of SKUs in stock, low-stock badge, and pending receptions/deliveries directly on /a/inventaire/apercu (currently shows 4 cards with counts only on Réceptions).
- **Who would use it / Excel comparison:** Stock Keeper (Magasinier)

## UX-032 Overly broad sidebar visibility for Magasinier role (sees Ventes, Comptabilité, Achats, Paramètres)
- **Workflow:** Daily warehouse navigation
- **Clicks today:** 2
- **What it should be:** Focused workspace for Magasinier (Accueil, Inventaire, Fabrication, Poste de travail, Réceptions/Livraisons) or clear role separation; currently Magasinier can even create/confirm Quotes, Sales Orders, and Purchase Orders while blocked from creating Warehouses, Receipts, or editing Min Stock.
- **Who would use it / Excel comparison:** Stock Keeper (Magasinier) / Owner

## 6. What Worked Well (Keep Unchanged)

- **Centime-accurate Moroccan tax & balance math on quotes, sales orders, POs, BPU tenders, aged receivables, and client statements:** All 13 non-bill documents/reports checked by hand matched to the exact centime — including 4-rate VAT (`0%`, `7%`, `14%`, `20%`) on `DV-2026-0001` (`7 531,00 HT + 1 094,62 TVA = 8 625,62 TTC`), `AO N° 18/2026` BPU (`71 406,00 HT + 14 281,20 TVA = 85 687,20 TTC`), and `23 665 435,54 DH` across 56 clients / 189 opening invoices.
- **New `Marchés publics` module (fixed since 2026-11-22!):** Clean 11-tab public tender workspace with 5,607 Moroccan portal notices (`Avis publiés`), automatic 9 000 DH caution generation, Moroccan Dossier checklist, BPU editor, and live `Accueil` deadline countdown (`AO N° 18/2026 · J-12`).
- **Clean PDF previews & downloads (`BUG-028`, `BUG-035`, `BUG-036` fixed!):** Devis, Facture, and RFQ `Aperçu` open crisp in-app previews and download valid Moroccan PDFs (with `BROUILLON` watermark and per-rate VAT table on invoices).
- **First-login & onboarding improvements (`BUG-001/003/010/050/051/054/075` fixed!):** `العربية` toggle right on login/onboarding, `Afficher le mot de passe`, safe tab-close restart notice, PIN-protected access sheets, and clean French role names in New User setup.
- **End-to-end `Remise en banque` (`REM-2026-0001`) & Supplier Payments:** Full cheque lifecycle (`Enregistré` → `En portefeuille` → `Déposée` → `Encaissé` → `Comptabilisé`) persists cleanly across reloads; `Client A` credit limit (`800 000 DH`) updates exposure (`85.77%`, `Proche de la limite`) in real time.
- **Fast real-volume pagination & zero page-level horizontal overflow on Phone 375px:** 2,930 products, 330 suppliers, and 172 customers paginate smoothly (80/page) with instant search, zero JS console crashes, and clean Arabic RTL shell mirroring (`CRM`, `Documents`, `Pointage` weekdays, Moroccan month names).

## 7. Comparison with First Swarm Report (`mosaid-swarm-report-2026-11-22.md`)

### Fixed Since 2026-11-22
| 2026-11-22 ID | Issue | Status on 2026-11-23 |
|---|---|---|
| `BUG-001 / BUG-010` | Login & 3-step onboarding 100% French with no Arabic switcher | **FIXED** — Prominent `العربية` toggle on login and all 3 onboarding steps. |
| `BUG-003` | Closing tab mid-onboarding burns one-time password & locks user out | **FIXED** — Step 2 explicitly states user can restart with the same sheet before saving password. |
| `BUG-009` | No `Marchés publics` module for tenders | **FIXED** — Full 11-tab `Marchés publics` module now live (5,607 notices, BPU, cautions, dossier, Accueil countdown). |
| `BUG-013 / BUG-095` | Phone 375px Notifications & Activités popovers overflow left edge (`x=0`) | **FIXED** — Both popovers fit cleanly inside 375px viewport. |
| `BUG-016` | Phone 375px `/a/comptabilite/paiements` hides Client & Amount | **FIXED** — Stacks Date + Client with visible Amount & Status. |
| `BUG-025 / BUG-081` | Unlabeled tiny black cloud Save icon on forms | **FIXED (partially)** — Save is now a labeled purple `Enregistrer manuellement` button (though unfocused inputs still lack borders on several forms/modals). |
| `BUG-027` | Phone 375px `/a/ventes/devis` hides Customer & clips `Bon de comm` | **FIXED** — Renders clean mobile cards showing quote #, customer, total, and full status. |
| `BUG-028` | Devis `Aperçu` button does nothing | **FIXED** — Opens clean in-app preview + valid PDF download. |
| `BUG-035` | Invoice `Aperçu` / `Imprimer` opens blank `about:blank` tab | **FIXED** — Opens `/apercu` in-app preview and downloads valid 6.4 KB PDF. |
| `BUG-036` | Invoices merge multi-rate TVA into one line (missing CGI art. 145 breakdown) | **FIXED** — Invoices now show Base HT & TVA per tax rate (0%, 7%, 14%, 20%). |
| `BUG-044` | CRM long opportunity title makes Save icon unclickable under `Devis 0` | **FIXED** — Save button stays unobstructed and clickable. |
| `BUG-050 / BUG-051` | Alarming login title + no show/hide password toggle | **FIXED** — Friendly `Connexion à Mosaid` heading + `Afficher le mot de passe` toggle. |
| `BUG-054` | New User role dropdown mixes raw English keys (`admin`, `checker`, `driver`, `rep`) | **FIXED** on `/a/parametres/nouvel-utilisateur` (though raw keys persist on `/a/parametres/roles`). |
| `BUG-057` | Arabic CRM stages untranslated & 4th column clipped at 1440px | **FIXED** — All 4 stages translated (`جديد`, `مؤهّل`, `عرض مقترح`, `تم الفوز`) and fit inside 1440px. |
| `BUG-058` | Arabic Documents folders & size units untranslated (`o` / `Go`) | **FIXED** — All folders translated and storage formatted in Arabic (`بايت`, `غيغابايت`). |
| `BUG-060` | Arabic Pointage weekdays in French (`dim.`, `sam.`) | **FIXED** — Full Arabic weekday names (`الاثنين`, `الأحد`, `السبت`). |
| `BUG-063 / BUG-070 / BUG-078` | Desktop 1440px `/a/comptabilite/paiements` clips `Comptabilisé` to `Comptabilis` | **FIXED** — Renders cleanly unclipped on Desktop 1440px. |
| `BUG-075` | Creating a user leaves URL stuck on `/a/parametres/nouvel-utilisateur` | **FIXED** — Redirects to `/a/parametres/utilisateurs/<uuid>`. |
| `BUG-079` | `Rapport de taxes` accepts `'abc'` year & loses month on reload | **FIXED** — Shows red validation error and persists `?period=2026-10` across F5. |

### Still There (or Only Partially Fixed) on 2026-11-23
| 2026-11-22 ID | Issue | Status on 2026-11-23 |
|---|---|---|
| `BUG-004` | Zero CSV / Excel / PDF / SIMPL-TVA / FEC exports in Comptabilité | **STILL THERE (Blocker)** — Still zero exports across all lists and reports. |
| `BUG-005` | No Plan comptable CGNC, Journaux, Écritures, Grand livre, Balance générale, Bilan/CPC | **STILL THERE (Blocker)** — Even for Owner with `ledger.view / setup / post_manual`! |
| `BUG-007 / BUG-008` | Buyer (`Achats`) cannot create Suppliers or Products; read-only span form | **PARTIALLY FIXED / STILL THERE** — `/a/achats/fournisseurs/new` now shows permission gate, **but `/a/contacts/contacts/new` STILL shows read-only spans via visible `Nouveau`**, and Buyer still cannot create suppliers/products. |
| `BUG-011 / BUG-017 / BUG-037` | `Accueil` & `Banque` card show `0,00 DH` / empty after bank payments | **PARTIALLY FIXED** — Labels clarified (`Solde des caisses`, `Factures clients à encaisser`) and `Banque` shows guidance text, **but still omits `60 788,64 DH` of posted bank movements** and Finance cannot create a bank account. |
| `BUG-012` | `Accueil` loads > 2.0s | **STILL THERE** — Consistently `2.36s–3.76s` on Desktop across roles. |
| `BUG-014 / BUG-034` | Phone 375px `Factures clients` hides Client & clips `Brouillon` | **PARTIALLY FIXED** — Client name now visible, **but `Brouillon` still clips to `Brouillo`**. |
| `BUG-018` | `Devis` defaults to `Mes devis` hiding team quotes | **STILL THERE**. |
| `BUG-019` | `Vérification` `Objet` column blank & detail header repeats `Fiche client` | **MOSTLY FIXED** — `Objet` shows names now, **but header still reverts to `Fiche client / Fiche client` right after refusal**. |
| `BUG-032` | Sidebar purple `vérifications en attente` card hides lower apps | **STILL THERE (Major)** — Hides 7 apps (`Vérification` through `Poste de travail`) with no scrollbar cue. |
| `BUG-033 / BUG-056` | `Balance âgée` clips on 1440px FR & AR, no Total row, hides amounts on Phone 375px | **STILL THERE (Major)** — 1280px inside 1080px on Desktop (`Paiemen`), zero amounts visible on Phone 375px. |
| `BUG-038` | Negative qty/price on PO accepted silently | **LOGIC FIXED, VISUAL REGRESSION** — Now blocks save, **but inline error text is clipped to a tiny red `.`** inside the narrow table cell. |
| `BUG-039` | Phone 375px PO form clips stepper (`Bon de comman`) & line columns | **STILL THERE (Major)**. |
| `BUG-041` | Supplier Bill does not auto-calculate line TVA or HT/TVA/TTC totals | **STILL THERE (Major)** — And worsened by `Hors taxes` column validating against TTC! |
| `BUG-042` | Phone 375px Supplier Bill form layout broken | **STILL THERE (Major)** — Sticky header overlaps/hides top 4 fields & slices `Date d'échéance`. |
| `BUG-048` | Global search misses entities | **PARTIALLY FIXED** — Now finds Customers, Suppliers, Products, Tenders, Documents, Projects, Chantiers; **still misses Employees, Invoices, Accounting**. |
| `BUG-061 / BUG-090 / BUG-091 / BUG-092 / BUG-093` | Arabic RTL bidi, left-truncated Latin names, untranslated activity types, detached chevron, Latin `DH` | **PARTIALLY FIXED / STILL THERE** — Chatter dates & VAT pills fixed, **but Latin names still truncate from start, activity types stay French, `DH` stays Latin, Verification chevron detached**. |
| `BUG-071` | Missing `Espèces` (Cash) payment mode | **STILL THERE (Major)** — Missing on both customer and supplier payments. |
| `BUG-074` | URL stays `/new` after saving & draft quote title stays `Nouveau` | **PARTIALLY FIXED** — Devis URL updates now, **but CRM Opportunity stays `/a/crm/pipeline/new`, PR stays `/a/achats/demandes/new`, draft quote heading stays `Nouveau`**. |
| `BUG-080` | `Relevé client` loses client on reload & hyphen payment ref | **PARTIALLY FIXED** — Reload persistence fixed (`?customer=`), **but still shows `Paiement 2026-0002` and borderless filter inputs**. |
| `BUG-100` | `Comptabilité > Paramètres` keeps `Enregistrer` active for read-only Finance | **STILL THERE (Minor)**. |
| `BUG-107` | 3 Arabic spellings of Mosaid (`مساعد`, `موصيد`, `Mosaid`) | **IMPROVED** — `موصيد` removed; uses Latin `Mosaid` consistently. |

### New Problems Discovered Today (Real Company Data & Full End-to-End Workflows)
- **Ghost Opening Invoices (`BUG-003`):** 189 imported unpaid invoices (`23 665 435,54 DH`) invisible in `Factures clients` and impossible to allocate (`Affecter`) against payments.
- **Product Import Crashes & Traps (`BUG-001`, `BUG-002`, `BUG-016`):** `POST /v1/imports/<id>/check -> 400 invalid_input` crashes 4 of 5 chunks of `3_produits.xlsx`; `TVA % est obligatoire` even at `0 DH`; 5,000-row cap & 2,000-char cell hard-fail; hidden download gate disables `Importer les N lignes valides`.
- **Opening Invoices Import Math & Blame Bug (`BUG-017`):** Inconsistent file total (`23 662 420,54` vs `23 665 435,54`) pinned onto valid Row 2; `Numéro` and `Date de facturation` fail to auto-map.
- **Zero Default Warehouse / Scrap Location Cascade (`BUG-011`, `BUG-013`, `BUG-014`):** Breaks Deliveries (`400 invalid_event` with `locationId: null` and false error), Scraps (`404 not_found`), Transfers, and Stock retention.
- **Supplier Bill `Hors taxes` = TTC Corruption & `Joindre la pièce` Deadlock (`BUG-009`, `BUG-033`):** PO→Bill wipes all line descriptions and puts TTC into `Hors taxes`; manual HT rejected with `totals_mismatch`; attaching PDF still triggers `Sans pièce` + `409 check_required`.
- **Standalone Goods Receipt `400 price_required` (`BUG-010`):** Impossible to validate standalone receipts (even with Lot & Expiry) despite no price field on the form.
- **Company Legal Verification Deadlock (`BUG-008`) & Fake `Facturation en service` Toggle (`BUG-018`):** Company legal info card has zero Approuver/Refuser buttons; checking `Facturation en service` saves checked visually while `invoicingLive` stays `false`.
- **Bank Reconciliation (`Rapprocher`) Empty `Compte bancaire` (`BUG-004`):** Finance has no UI to create a bank account, blocking reconciliation completely.
- **No Physical Inventory Count UI (`BUG-012`) & No `Réceptionner` on PO for Magasinier (`BUG-015`):** Even with `stock.correct` permission, no count/discrepancy screen exists.
- **Project Task Timesheets `HTTP 404` (`BUG-007`):** `POST /v1/op/timesheets.log -> 404` breaks time tracking completely.
- **Destructive Quote Discount Erasure (`BUG-046`), No Reminders (`BUG-049`), `Vérification` `Historique` Wipe on Reload (`BUG-027`), `Accueil` `23.67M DH` Card Overlap (`BUG-026`), `Marchés` Halted Notice Importer (`BUG-030`), and Arabic RTL SKU Dimension Reversal (`107.3*255.6` → `255.6*107.3`, `BUG-045`).**
