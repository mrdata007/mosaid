# Mosaid Retest Report — 2026-11-26

> **Redaction Note:** Real customer names (`Client A`, `Client B`, …), supplier names (`Fournisseur A`, `Fournisseur B`, …), and real invoice numbers (`F-XXXX-1`, `F-XXXX-2`, …) have been replaced with consistent pseudonyms matching the 2026-11-23 report, and no screenshots are included. All counts, timings, amounts, screen paths, HTTP/console errors, and reproduction steps are preserved verbatim.

**Target:** `https://app.mosaid.ma` — Company **`Mon Atelier (copie test)`** ONLY (verified via `/v1/op/me.company` on every session; zero other companies accessed; zero code modified; all test passwords/PINs kept strictly in memory and destroyed at session end).
**Updates Tested:** New Importer (PR #46), Wave 1 fixes (PRs #41–#45, #47), Notice Importer fix (PR #40), Ledger VAT history (PR #48), and ARF change reason (PR #35).
**Swarm Team (5 roles, human pace):** Owner (`Propriétaire Test`), Sales (`Youssef Benali`, `Ventes` + temporary `Commercial`/`rep` test for `Mes clients`), Purchasing (`Karim Tazi`, `Achats`), Stock Keeper (`Omar El Fassi`, `Magasinier`), Accountant (`Nadia Chraibi`, `Finance`) — tested across **Desktop (`1440×900`)**, **Phone (`375×812`)**, **French (LTR)**, and **Arabic (RTL)**.

---

## Executive Summary

A **massive leap forward** since 2026-11-23. Almost every critical migration and operational blocker from 23 Nov is now fixed:
- **Part 1 (Importer, PR #46):** `3_produits.xlsx` (all **13,056 rows** unchanged, in **one go**) uploaded in ~4s, auto-mapped all 7 target columns (including `Coût`, `Catégorie de produits`, `Type`), preselected `20 %` default VAT and `Créer les unités manquantes`, checked in **57.38s** with zero crashes, and imported **9,342** new products in **57.28s** while cleanly skipping **2,929** already-imported chunk-1 rows (`12,272` total products exact). Re-uploading `4_factures_clients_impayees.xlsx` (189 rows unchanged) auto-mapped all 5 headers, checked in **0.86s**, flagged **188/189** as `déjà importé par un fichier précédent`, refused **1** (row 131 due date < invoice date), and disabled import (`Rien à importer`) — **zero doubling**.
- **Part 2 (Wave 1 + Ledger/ARF fixes):** Opening invoices are visible in `Factures clients` and payable via `Affecter` and `Nouveau paiement` (including page-3 / 81st+ invoices); default `Entrepôt principal` & `Rebut` unblock deliveries, PO receipts, standalone receipts, and scraps; company legal verification is now approvable in `Vérification`; supplier bills fix HT/TVA/TTC math, PO→Bill descriptions, live TVA auto-calc, and PDF confirmation; Finance can create bank accounts, reconcile CSV statements, see live `Banque` balance (`150 000,00 DH`), and take customer `Espèces` payments updating `Solde des caisses` (`200,00 DH`); project timesheets (`Moi`) work (`HTTP 200`); quote `Rem.%` persists (including typing `2,5` in `Mes clients`); ARF date changes require a recorded reason; and `Marchés publics` notice sync is healthy again.
- **New / Remaining Issues Found:** **8 new bugs** (**1 Blocker**, **5 Major**, **2 Minor**) and **5 new UX items** — notably: re-issued access sheets skip Step 3 PIN setup when `pin_hash` already exists (`BUG-001`), Product Detail omits imported `Coût`/`Catégorie`/`Type` (`BUG-002`) and fetches all 12,272 items unpaginated (`BUG-005`), `/a/inventaire/stock` counts `Rebut` scrap stock inside `Disponible` (`BUG-003`), Internal Transfer to `Chantier` returns `404 not_found` for `Magasinier` (`BUG-004`), and Arabic importer still leaks French target titles, 8/9 product field-help hints, and `lignes-refusees-*` filenames (`BUG-006`). Meanwhile, `Facturation en service` remains gated by platform-level `mentionsRulesUnverified: true`, supplier payments still lack `Espèces`, and pre-existing gaps (`BUG-005` zero exports, `BUG-006` CGNC ledger screens, `BUG-012` inventory count UI, `BUG-049` Relances, mobile clipping) remain open.

---

## Part 1: Importer Retest (PR #46)

### 1.1 Summary Table (French & Arabic Runs)

| File | Language | Rows In | Upload Time | Check Time (API Calls) | Prêtes (`ok`) | Avec remarque (`already_imported`) | Refusées (`error`) | Imported (`Créées`) | Import Time (API Calls) |
|---|---|---|---|---|---|---|---|---|---|
| `3_produits.xlsx` | **FR** | **13,056** | ~4.0s | **57.38s** (131) | **9,342** | **2,929** | **785** | **9,342** | **57.28s** (131) |
| `4_factures_clients_impayees.xlsx` | **FR** | **189** | **1.88s** | **0.86s** (2) | **0** | **188** | **1** | **0** (`Rien à importer`) | N/A (blocked cleanly) |
| `3_produits.xlsx` *(check only)* | **AR** | **13,056** | ~4.0s | **37.18s** | **0** | **12,271** | **785** | *(check only)* | — |
| `4_factures_clients_impayees.xlsx` *(check only)* | **AR** | **189** | ~1.8s | **1.86s** | **0** | **188** | **1** | *(check only)* | — |

---

### 1.2 Step 1 — `3_produits.xlsx` in ONE Go (French)

- **Upload limit & entry:** `Ventes > Produits > Importer des enregistrements` now states **`5 Mo au plus, 20 000 lignes au plus`** (up from 5,000 rows) and **`Colonnes obligatoires : Désignation, Unité`** (`TVA %` no longer blocks files without a tax column). Uploading untouched `3_produits.xlsx` (13,056 rows) succeeded in **~4s** with zero errors (row 4,970's 2,030-char name no longer rejects the upload!).
- **Auto-mapping observed (100% accurate without manual edits):**
  - `Coût` → **`Coût`** (`cost`) ✅
  - `Nom` → **`Désignation *`** (`name`) ✅
  - `Prix de vente` → **`Prix de vente`** (`salePrice`) ✅
  - `Référence interne` → **`Code`** (`code`) ✅
  - `Unité de mesure` → **`Unité *`** (`unit`) ✅
  - `ID externe` → **`Ne pas importer`** (`""`) ✅
  - `Catégorie de produits` → **`Catégorie de produits`** (`category`) ✅
  - `Type` → **`Type`** (`itemType`) ✅
- **Options & Default VAT question:**
  - `Créer les unités manquantes`: **checked (`true`) by default** (placed cleanly above the column table).
  - `TVA par défaut pour les lignes sans taux`: **`20 %` (`2000`) preselected** (options: `0 %`, `7 %`, `10 %`, `14 %`, `20 %`).
  - `Tester` button enabled immediately.
- **Check (`Tester`) & Treatment of 23 Nov Chunk-1 Products:**
  - Completed in **57.38s** across **131** `POST /v1/imports/<id>/check` calls — **zero HTTP 400 / 5xx errors**.
  - **2,929** existing products from 23 Nov's chunk 1 were cleanly classified as **`Avec remarque` (`warning`: `déjà importé par un fichier précédent`)** — neither hard-refused nor duplicated. (The 2,930th item from chunk 1 hit `plusieurs fiches portent ce nom (2)` at row 1,853.)
  - **`Importer les 9342 lignes valides` was enabled immediately (`disabled: false`)** without requiring clicking `Télécharger les lignes refusées` first (`BUG-016` fixed!).
- **Exact Refusal Breakdown (`785` refused rows, verified via `lignes-refusees-3_produits.xlsx`):**

| Count | Status | Exact Reason (FR) | Exact Reason (AR) |
|---:|---|---|---|
| **2,929** *(12,271 on AR re-check)* | `Remarque` / `ملاحظة` | `déjà importé par un fichier précédent` | `سبق استيراد هذا السجل من ملف سابق.` |
| **628** | `Refusée` / `مرفوض` | `Désignation déjà présent à la ligne N du fichier` | `البيان مكرر في الملف. أول ظهور في السطر N.` |
| **154** | `Refusée` / `مرفوض` | `Désignation : valeur refusée — N caractères, 120 au plus` | `البيان: N حرفاً، والحد الأقصى 120.` |
| **1** | `Refusée` / `مرفوض` | `plusieurs fiches portent ce nom (2)` *(row 1,853)* | `توجد عدة سجلات بهذا الاسم (2).` |
| **1** | `Refusée` / `مرفوض` | `cellule trop longue ligne 4970, colonne « Nom » (2000 caractères au plus)` *(row 4,970)* | `الخلية طويلة جداً في السطر 4970، العمود «Nom». الحد الأقصى 2000 حرفاً.` |
| **1** | `Refusée` / `مرفوض` | `Code déjà présent à la ligne N du fichier` *(row 12,644 vs 12,642)* | `الرمز مكرر في الملف. أول ظهور في السطر 12642.` |

- **Import (`Importer les 9342 lignes valides`):** Completed in **57.28s** across **131** calls (`Créées: 9 342`, `Mises à jour: 0`, `Déjà dans Mosaid: 0`, `Déjà importées: 2 929`, `Refusées: 785`, zero errors). `9,342 + 2,929 + 785 = 13,056` exact.

---

### 1.3 Step 2 — `4_factures_clients_impayees.xlsx` Re-Import in ONE Go (French)

- **Upload:** Uploaded untouched in **1.88s**.
- **Auto-mapping (all 5 target columns mapped automatically — `BUG-017` fixed!):**
  - `Date d'échéance` → `Échéance` (`dueDate`) ✅
  - `Date de facturation` → `Date *` (`date`) ✅ *(failed on 23 Nov)*
  - `Numéro` → `N° de facture *` (`reference`) ✅ *(failed on 23 Nov)*
  - `Partenaire` → `Client *` (`partner`) ✅
  - `Montant dû` → `Reste à payer *` (`amount`) ✅
- **Options UX:** Clear top banner explains why `Tester` starts disabled (`Renseignez les options requises pour tester le fichier : Date de reprise, Total attendu (DH), à taper.`) and places both inputs above the fold.
- **Check (`Tester` with `Date de reprise = 26/11/2026`, `Total attendu = 23665435.54`):**
  - Completed in **0.86s** (2 calls).
  - **How re-importing is handled:**
    - **188 / 189** rows flagged **`Remarque`: `déjà importé par un fichier précédent`** (notably, Row 78 `Client E, Adresse de facturation` was automatically matched to `Client E` and recognized as already imported!).
    - **1 / 189** row refused: Row 131 (`F-XXXX-6`, `Client F`, due `2023-05-11` < invoice `2023-05-15`) with clear French reason **`L’échéance est antérieure à la date de facturation.`** (replaces cryptic `date invalide` from 23 Nov).
    - **0** rows `Prêtes`; top-level `fileNotes` banner reports `Les lignes à importer totalisent 0,00 DH. Le total attendu est de 23 665 435,54 DH...` (no longer falsely blames Row 2!).
    - Primary button switches to **`Rien à importer` (`disabled: true`)** — **nothing doubled**.

---

### 1.4 Step 3 — Product Count, 10 Random Products vs Excel & `Demande de prix` Unit

- **Product count on `/a/ventes/produits`:** **`1-80 / 12272`** (`2,930` from 23 Nov + `9,342` imported today = **`12,272` exact**).
- **10 Random Newly Imported Products vs `3_produits.xlsx`:**

| Excel Row | Product Name (truncated) | Excel Price / Cost / Unit / Cat / Type | DB (`items.list`) Price / Cost / Unit / VAT / Cat / Type | Detail Screen (`items.get` UI) | Match |
|---:|---|---|---|---|---|
| 11698 | Table salle à manger 180\*100\*75… | `2350.4` / `2014.68` / `Unités` / `All` / `Consommable` | `2 350,40` / `2 014,68` / `Unités` / `20%` / `All` / `consumable` | Price `2 350,40 DH`, Unit `Unités`, VAT `20%`, **`Coût` BLANK** | DB ✅ / UI ⚠️ (`BUG-002`) |
| 10147 | Séche cheveux | `400` / `347.59` / `Unités` / `Ameublement` / `Consommable` | `400,00` / `347,59` / `Unités` / `20%` / `Ameublement` / `consumable` | Price `400,00 DH`, Unit `Unités`, VAT `20%`, **`Coût` BLANK** | DB ✅ / UI ⚠️ (`BUG-002`) |
| 3550 | Chaise model 1 mix 61\*66\*48… | `1742.12` / `1451.77` / `Unités` / `Ameublement` / `Consommable` | `1 742,12` / `1 451,77` / `Unités` / `20%` / `Ameublement` / `consumable` | Price `1 742,12 DH`, Unit `Unités`, VAT `20%`, **`Coût` BLANK** | DB ✅ / UI ⚠️ (`BUG-002`) |
| 12347 | VERRE GRIS 6mm | `1` / `0` / `m²` / `All` / `Consommable` | `1,00` / `0,00` / `m²` / `20%` / `All` / `consumable` | Price `1,00 DH`, Unit `m²`, VAT `20%`, `Coût` blank | ✅ |
| 12364 | VERRE STADIP 4\*1\*4 | `1` / `0` / `m²` / `All` / `Consommable` | `1,00` / `0,00` / `m²` / `20%` / `All` / `consumable` | Price `1,00 DH`, Unit `m²`, VAT `20%`, `Coût` blank | ✅ |
| 3354 | Canapé Fortuna (160\*184/87)… | `10083` / `0` / `Unités` / `All` / `Consommable` | `10 083,00` / `0,00` / `Unités` / `20%` / `All` / `consumable` | Price `10 083,00 DH`, Unit `Unités`, VAT `20%` | ✅ |
| 12776 | bureau de dimension (140\*80/75)… | `12.86` / `0` / `Unités` / `All` / `Consommable` | `12,86` / `0,00` / `Unités` / `20%` / `All` / `consumable` | Price `12,86 DH`, Unit `Unités`, VAT `20%` *(double space collapsed)* | ✅ |
| 4198 | Draps pour matelas | `379.08` / `283.63` / `Unités` / `Ameublement` / `Consommable` | `379,08` / `283,63` / `Unités` / `20%` / `Ameublement` / `consumable` | Price `379,08 DH`, Unit `Unités`, VAT `20%`, **`Coût` BLANK** | DB ✅ / UI ⚠️ (`BUG-002`) |
| 8335 | Parasol en bois 250x250… | `0` / `0` / `Unités` / `All` / `Consommable` | `0,00` / `0,00` / `Unités` / `20%` / `All` / `consumable` | Price `0,00 DH`, Unit `Unités`, VAT `20%` | ✅ |
| 6155 | Les Tubes | `0` / `0` / `Unités` / `All` / `Consommable` | `0,00` / `0,00` / `Unités` / `20%` / `All` / `consumable` | Price `0,00 DH`, Unit `Unités`, VAT `20%` | ✅ |

- **`Demande de prix` (`/a/achats/demandes/new`) Unit Auto-Fill:** **PASS (`BUG-037` fixed!)**. Selecting `VERRE GRIS 6mm` auto-populated `UdM 1 = m²` and `Taxes 1 = TVA 20 %`; selecting `Séche cheveux` auto-populated `UdM 2 = Unités` and `Taxes 2 = TVA 20 %`. Units dropdown lists `km`, `m²`, `Unités`.

---

### 1.5 Step 4 — Arabic (`العربية`) Importer Check Audit

- **What passed cleanly:** All check status labels (`جاهزة`, `بملاحظة`, `مرفوضة`), all 6 refusal/warning reasons in both the UI table and downloaded Excel files (`سبق استيراد هذا السجل من ملف سابق.`, `البيان مكرر في الملف. أول ظهور في السطر N.`, `البيان: N حرفاً، والحد الأقصى 120.`, `توجد عدة سجلات بهذا الاسم (2).`, `الخلية طويلة جداً في السطر 4970، العمود «Nom». الحد الأقصى 2000 حرفاً.`, `الرمز مكرر في الملف. أول ظهور في السطر 12642.`, `تاريخ الاستحقاق يسبق تاريخ الفاتورة.`), the invoice total-mismatch banner (`مجموع الأسطر القابلة للاستيراد 0,00 درهم...`), and mapping dropdown options are **100% Arabic**.
- **Leftover French still present on the Arabic importer screens (`BUG-006`):**
  1. **Target headings (upload, mapping, and check stages):**
     - Products importer: `استيراد: Articles` (leftover French **`Articles`**).
     - Invoices importer: `استيراد: Factures clients impayées d'ouverture` (leftover French **`Factures clients impayées d'ouverture`**).
  2. **8 of 9 field-help descriptions below the Products mapping table remain French** (only `ثمن البيع` is translated):
     - `الرمز`: `40 caractères au plus. Vide : Mosaid donne le prochain numéro IT-nnnn.`
     - `التسمية *`: `120 caractères au plus.`
     - `الوحدة *`: `Code d'une unité de Mosaid. Inconnue : refusée, sauf si « Créer les unités manquantes » est coché.`
     - `الضريبة على القيمة المضافة`: `Un taux actif de la société (20, 14, 10, 7, 0…).`
     - `الحد الأدنى للمخزون`: `Dans l'unité de base, 3 décimales au plus.`
     - `تتبع الدفعات`: `oui / non. Un article suivi par lot n'accepte pas de stock d'ouverture importé.`
     - `الوزن (غ)`: `En grammes, nombre entier.`
     - `الباركود`: `Un code, pour l'unité de base.`
  3. **Downloaded refused-rows filenames:** `lignes-refusees-3_produits.xlsx` and `lignes-refusees-4_factures_clients_impayees.xlsx` retain the French prefix `lignes-refusees-`.
  4. **Brand spelling inconsistency (`UX-004`):** Downloaded Arabic Excel reason column header reads `سبب الرفض (موساعد)` whereas the UI uses Latin `Mosaid` (`حقل Mosaid`).

---

## Part 2: Retest Swarm Results (5 Roles, Human Pace)

### 2.1 Focused Change-Set Matrix (PASS / FAIL with Steps)

| # | Retest Area | Verdict | Role(s) | Steps Executed & Observed Evidence |
|---|---|---|---|---|
| 1 | **Opening invoices visible in `Factures` & payable (`Affecter` / `Nouveau paiement`, incl. 81st+)** | **PASS** | Finance (`Nadia Chraibi`) | 1. Opened `/a/comptabilite/factures?f=unpaid`: all **189** opening invoices visible (`Solde d'ouverture` / `Non payée`) across 3 pages (80/page); client cards now show exact smart-button counts (`Client B: Factures 6`, `Client A: Factures 5`), and `Relevé client` shows original numbers (`Solde d'ouverture F-XXXX-1/2/3`).<br>2. Opened posted Virement `2026/0003` (`788,64 DH`, `Client D`) → `Affecter`: Page-3 opening invoice `F-XXXX-5` (`24/02/2023`, `788,64 DH`) appeared → selected radio & clicked `Affecter` → paid in full (`189 → 188` unpaid).<br>3. Opened posted Virement `2026/0002` (`50 000,00 DH`, `Client A`) → `Affecter`: allocated `50 000,00 DH` onto `Client A`'s opening invoice (`Factures ouvertes` dropped `727 537,54 → 677 537,54 DH`).<br>4. Navigated to Page 3 (rows 161–188), picked `Client G` (`25` opening invoices), opened `Paiements > Nouveau` → all **25** opening invoices appeared in `Répartition` (and all **18** for `Client H`); paid `200,00 DH` in `Espèces` (`2026/0005`) onto Page-3 invoice `F-XXXX-7` (`24/01/2023`). Dashboard & `Accueil` receivables dropped exact centime-for-centime: `23 665 435,54 − 788,64 − 50 000,00 − 200,00 = 23 614 446,90 DH` (`188 factures`). |
| 2 | **Default `"Entrepôt principal"` + `"Rebut"`** | **PASS** | Stock (`Omar El Fassi`) | `/a/inventaire/entrepots` lists `Entrepôt principal ✓` (default); `/a/inventaire/config-emplacements` lists `Entrepôt principal` (`Dépôt`), `Rebut` (`Rebut`), and `Chantier 2026-0001` (`Chantier`). |
| 2a | **— Deliveries** | **PASS** | Stock (`Omar El Fassi`) | Opened confirmed Sales Order `BC-2026-0002` (`Client J`) → `Créer une livraison` → `Créer le bon de livraison` → created draft delivery from `Entrepôt principal` (zero `400 invalid_event`) → clicked `Valider` → validated cleanly as `BL-2026-0001` (`Fait`, `5 × 20KG COLLE A BOIS DYNAGLUE` + `4 × ACÉTON`). |
| 2b | **— Receipts (PO and standalone)** | **PASS** | Stock (`Omar El Fassi`), Purchasing (`Karim Tazi`) | **PO Receipt:** `BCF-2026-0002` (`Fournisseur C`) now displays active `Recevoir les produits` for Stock Keeper → validated as `2026/0002` (`Fait`) into `Entrepôt principal` (`50 + 30 + 20` units retained in stock!). Same on new PO `BCF-2026-0004` (`Fournisseur A`).<br>**Standalone Receipt:** `/a/inventaire/receptions/new` now shows `Emplacement de destination` (default `Entrepôt principal`, though duplicated twice in dropdown — `BUG-007`) and `Montant TTC` column → created & validated `2026/0003` (`10 × Séche cheveux`, `4 000,00 DH`, `Fait`) with zero `400 price_required`; stock rose to `10,00 Unités` (`4 000,00 DH`). |
| 2c | **— Internal Transfers** | **FAIL** *(Magasinier)* / **PASS** *(Owner)* | Stock (`Omar El Fassi`), Owner | On `/a/inventaire/interne/new`, Stock Keeper selected `Séche cheveux`, qty `3`, `Entrepôt principal` → `Chantier 2026-0001` → `Enregistrer manuellement` → failed with `POST /v1/op/stock.transfer -> HTTP 404 {"code":"not_found"}` (`BUG-004`). Exact same transfer (`qty 1`) succeeded (`Fait`) as Owner. |
| 2d | **— Scraps (`Rebut`)** | **PARTIAL FAIL** | Stock (`Omar El Fassi`) | `/a/inventaire/rebut/new` defaults `Emplacement d'origine = Entrepôt principal` and `Emplacement de rebut = Rebut` → scrapping `2 × Séche cheveux` saved cleanly (`Fait`, zero `404`), and `Emplacements` split stock `8,00` (`Entrepôt principal`) + `2,00` (`Rebut`). **HOWEVER**, `/a/inventaire/stock` still sums `Rebut` into `Disponible` (`10,00 Unités` / `4 000,00 DH` instead of `8,00` / `3 200,00 DH`) (`BUG-003`). |
| 3 | **Company legal card approvable in `Vérification`, then `Facturation en service`** | **PARTIAL PASS** | Owner (`Propriétaire Test`) | 1. Opened `/a/verification/attente?type=company_legal` → `Informations légales de la société` now renders an active `Approuver` button → confirmed with Owner PIN → approved cleanly (`me.company.invoicingStatus.legalCheckStatus` changed `"waiting" → "approved"`, `waitingCheckId: null`, pending count `502 → 501`). **PASS (`BUG-008` fixed!).**<br>2. Opened `/a/comptabilite/parametres`: `Facturation en service` checkbox is now **honestly disabled** (`BUG-018` fake-save bug fixed!) with clear explanation: *"Bloqué : les mentions obligatoires de facturation ne sont pas encore vérifiées sur ce compte."* Because `mentionsRulesUnverified: true` is a platform-side flag with no Owner UI toggle, `invoicingLive` remains `false` on this copy (`UX-002`). |
| 4 | **Supplier bills: HT/TVA/TTC, PO → bill keeps descriptions, PDF attach** | **PASS** | Purchasing (`Karim Tazi`) | 1. Created & confirmed PO `BCF-2026-0004` (`Fournisseur A`: `2 × Séche cheveux @ 300` TVA 20% + `5 × VERRE GRIS 6mm @ 100` TVA 14% = `1 100 HT + 190 TVA = 1 290 TTC`), received it, clicked `Créer une facture` → `Créer la facture`.<br>2. Verified **descriptions kept** (`Séche cheveux`, `VERRE GRIS 6mm`), **`Hors taxes` contains HT** (`600,00`, `500,00` — NOT TTC!), TVA (`120,00`, `70,00`), Total TTC (`720,00`, `570,00`), footer `1 100,00 HT / 190,00 TVA / 1 290,00 TTC`.<br>3. Filled ref `FA-RETEST-2026-04` & dates, attached synthetic PDF via `Joindre la pièce` (`Pièce → Pièce jointe`, `Sans pièce` warning cleared!), clicked `Confirmer` → posted cleanly as `2026/0001` (`Comptabilisé`, `Vous devez: 1 290,00 DH`, zero `409 check_required`).<br>4. Manual bill `FA-MAN-HT-2026` (`Fournisseur C`, `1 000 @ 20%` + `500 @ 14%`): live-calculated line TVA (`200,00`, `70,00`) & TTC (`1 200,00`, `570,00`), saved cleanly with HT (`1 000`, `500`) and header `1 770 TTC / 270 TVA` — zero `totals_mismatch` (`Montant hors taxes: 1 500,00 / TVA: 270,00 / Total: 1 770,00 DH`). |
| 5 | **Bank accounts + `Rapprocher` + `Banque` balance** | **PASS** | Finance (`Nadia Chraibi`) | 1. Opened `/a/comptabilite/comptes-bancaires` (now accessible directly to Finance!) → created `Compte Principal AWB` (`Attijariwafa Bank`, RIB `•••• 2345`, `Actif`).<br>2. Opened `/a/comptabilite/rapprocher` → `Compte bancaire` dropdown listed `Compte Principal AWB` → uploaded CSV (`Solde initial 100 000`, line `+50 000`, `Solde final 150 000`) → `Vérifier et enregistrer` saved cleanly (`Compte Principal AWB · 2026-11-01 – 2026-11-26 · Équilibré`).<br>3. Dashboard `Banque` card updated live to **`Solde au 26/11/2026 : 150 000,00 DH`** with `Mettre à jour le solde`, `Rapprocher`, and `Comptes bancaires` links. |
| 6 | **`Espèces` payments** | **PARTIAL PASS** | Finance (`Nadia Chraibi`), Purchasing (`Karim Tazi`) | **Customer Payments (`PASS`):** `Nouveau paiement` now offers `Espèces` (`cash`); posted `2026/0005` (`200,00 DH`, `Comptabilisé`) allocated to `Client G`'s opening invoice, immediately updating Dashboard & `Accueil` `Solde des caisses` from `0,00 DH → 200,00 DH`.<br>**Supplier Payments (`FAIL`):** `/a/comptabilite/paiements-fournisseurs` → `Nouveau` still offers only `Virement`, `Chèque`, and `LCN` — no `Espèces` mode (`UX-003`). |
| 7 | **Timesheets `"Moi"`** | **PASS** | Owner (`Propriétaire Test`) | Opened task `Découpe & assemblage châssis alu` → `Feuilles de temps` tab: `Employé` defaults to `Moi` → entered `2:30` + `Retest feuille de temps Moi` → clicked `Ajouter une ligne` → `POST /v1/op/timesheets.log -> HTTP 200` → row displayed (`Propriétaire Test`, `02:30`), `Heures passées` updated to `02:30`, persisted across F5 reload. |
| 8 | **Quote discounts (`Rem.%`) kept, incl. typing `2,5` in `Mes clients`** | **PASS** | Owner, Sales (`Youssef Benali`) | 1. **Standard Quote (`/a/ventes/devis/new`):** Saved quote (`Client A`) with `4 × Séche cheveux @ 400,00` (`Rem.% = 10`, TVA 20%) and `2 × Draps pour matelas @ 379,08` (`Rem.% = 2,5`, TVA 14%). After Save & F5 reload, gross `Prix unitaire` (`400,00` / `379,08`) and `Rem.%` (`10` / `2,5`) persisted intact; `Aperçu` displays full `Rem. %` column (`10 %`, `2,5 %`) and exact totals (`2 179,20 HT + 391,49 TVA = 2 570,69 TTC`). Salesperson discount limit enforcement also verified (`Youssef Benali` at `0%` limit cleanly refused with *"Remise refusée : une ligne est sous le prix proposé de plus de 0,00 %, votre limite"*).<br>2. **`Mes clients` (`/a/ventes/mes-clients`):** Assigned `Client A` to `Youssef Benali`, temporarily switched role to `Commercial` (`rep`), opened `Mes clients → Client A → Nouvelle commande`, added `Séche cheveux` (`400,00 DH`), typed **`2,5`** key-by-key into `Rem.%` → value stayed `"2,5"`, live price updated to **`390,00 DH`**, saved draft cleanly (`Total HT 390,00 DH · TTC 468,00 DH`, `Brouillon enregistré`), then restored `Youssef Benali` to `Ventes`. |
| 9 | **Ledger & ARF fixes (PR #48, PR #35)** | **PASS** *(ARF)* / **N/A** *(CGNC UI)* | Owner, Finance | **PR #35 (ARF change reason — PASS):** On `Fournisseur A`, setting initial ARF date (`26/11/2026`) cleared *"Attestation de régularité fiscale manquante"*; changing it to `25/11/2026` revealed `Motif du changement de date` + `Correction · retirer la date erronée` and blocked save with `Ce champ est obligatoire` until filled.<br>**PR #48 (Ledger VAT):** `Taxes` (`/a/comptabilite/taxes`) and `Rapport de taxes` load cleanly with 0 errors; core CGNC ledger UI screens remain unexposed in `Comptabilité` menu on this copy (`BUG-006` still open). |

---

## 3. New Bugs Found on 2026-11-26

## BUG-001 Re-issuing an access sheet for an existing account with a PIN skips Step 3 (choose PIN) and demands the unknown old PIN
- **Severity:** `blocker`
- **Screen:** `/` (First Sign-In / Access Sheet activation)
- **Role:** Owner (`Propriétaire Test`), and any previously activated Staff member
- **Steps:** 1. Issue a new access sheet for an account that previously activated and already has `pin_hash IS NOT NULL` (e.g. `Propriétaire Test` via `issue-credentials.ts`, or a staff member via `Paramètres > Utilisateurs > Générer des identifiants`). 2. Sign in with the temporary password from the access sheet (whose text promises *"à la première connexion vous choisirez votre e-mail, votre mot de passe et votre code"*). 3. Complete Step 1 (email) and Step 2 (new password).
- **Expected:** Either Step 3 (`Étape 3 sur 3 · votre code PIN`) lets the user choose a new PIN, or the access sheet explicitly states it resets password only and keeps the existing PIN.
- **Actual:** In `auth.finish_password_login`, `v_pin_right := c.pw_temporary AND c.pin_hash IS NULL` evaluates to `false` because `app._issue_credentials` leaves `pin_hash` intact. After Step 2 (`Enregistrer le mot de passe`), Mosaid jumps straight to `Connexion — Code PIN (6 chiffres)` demanding the old PIN, locking out any user who forgot/deleted their previous PIN until an admin clears `pin_hash` or runs `reset-owner` / `Réinitialiser le PIN`.
- **Screenshot:** *(omitted — redacted)*
- **Console / Network:** `POST /v1/web/password/login (x-mosaid-setup: complete) -> 200 {"needsPin": false}`

## BUG-002 Product Detail screen (`items.get`) omits imported `Coût`, `Catégorie de produits`, and `Type` — displaying `Coût` blank despite DB storing exact values
- **Severity:** `major`
- **Screen:** `/a/ventes/produits/<id>`
- **Role:** Owner, Sales, Purchasing, Stock
- **Steps:** 1. Import `3_produits.xlsx` with `Coût`, `Catégorie de produits`, and `Type` auto-mapped (e.g. `Table salle à manger...` Coût `2 014,68`, `Séche cheveux` Coût `347,59` Catégorie `Ameublement`, `Chaise model 1...` Coût `1 451,77`, `Draps pour matelas` Coût `283,63`). 2. Open any of these products in `/a/ventes/produits/<id>`.
- **Expected:** The `Coût` field displays the imported cost (`2 014,68 DH`, `347,59 DH`, etc.), and imported `Catégorie de produits` / `Type` are visible on the product card.
- **Actual:** While `POST /v1/op/items.list` confirms the importer stored exact `costCentimes` (`201468`, `34759`, `145177`, `28363`), `category` (`Ameublement`), and `itemType` (`consumable`) in the DB, `POST /v1/op/items.get` omits all three fields (returning only `unitCostCentimes: null`), leaving `Coût` completely blank (`Coût / par Unités`) and hiding `Catégorie` and `Type` on the detail screen.
- **Screenshot:** *(omitted — redacted)*
- **Console / Network:** `POST /v1/op/items.get -> 200 {"data": {"unitCostCentimes": null, ...}}` (missing `costCentimes`, `category`, `itemType`)

## BUG-003 `/a/inventaire/stock` counts scrapped quantities (`Rebut`) inside `Disponible` stock and `Valeur totale`
- **Severity:** `major`
- **Screen:** `/a/inventaire/stock`
- **Role:** Stock Keeper (`Omar El Fassi`), Owner
- **Steps:** 1. Receive `10` units of `Séche cheveux` (`4 000,00 DH`) into `Entrepôt principal` via receipt `2026/0003`. 2. Record a Scrap (`Rebut`) of `2` units from `Entrepôt principal` to `Rebut` (`/a/inventaire/rebut/new`). 3. Compare `/a/inventaire/emplacements` vs `/a/inventaire/stock?q=name:Séche+cheveux`.
- **Expected:** `Emplacements` shows `8,00` in `Entrepôt principal` and `2,00` in `Rebut`, while `/a/inventaire/stock` shows **`Disponible: 8,00 Unités`** (excluding `Rebut` scrap!) and reduced inventory value (`3 200,00 DH`).
- **Actual:** `Emplacements` accurately shows `Entrepôt principal: 8,00` and `Rebut: 2,00`, **but `/a/inventaire/stock` still shows `Disponible: 10,00 Unités` and `Valeur totale: 4 000,00 DH`**, overstating usable stock and valuation by including scrapped units.
- **Screenshot:** *(omitted — redacted)*
- **Console / Network:** `No HTTP error; scrap movement posted cleanly (-2 Entrepôt principal, +2 Rebut) but stock summary aggregates scrap location.`

## BUG-004 Internal Transfer from `Entrepôt principal` to `Chantier` fails with HTTP 404 `not_found` for Stock Keeper (`Magasinier`) despite `Chantier` appearing in dropdown
- **Severity:** `major`
- **Screen:** `/a/inventaire/interne/new`
- **Role:** Stock Keeper (`Omar El Fassi`, `Magasinier`)
- **Steps:** 1. Log in as Stock Keeper (`Omar El Fassi`). 2. Open `/a/inventaire/interne/new`. 3. Select `Séche cheveux`, `Emplacement d'origine = Entrepôt principal`, `Emplacement de destination = Chantier 2026-0001`, `Quantité = 3`. 4. Click `Enregistrer manuellement`. 5. Repeat identical transfer as Owner.
- **Expected:** Either Stock Keeper can transfer stock from `Entrepôt principal` to `Chantier 2026-0001`, or inaccessible site locations are excluded from the destination dropdown with a clear explanation.
- **Actual:** For Stock Keeper, `POST /v1/op/stock.transfer` fails with `HTTP 404 {"code":"not_found"}` and displays *"Introuvable : l'enregistrement ou l'emplacement n'existe plus ou ne vous est pas visible."* The exact same transfer (`qty 1`) succeeds (`Fait`) when performed by Owner.
- **Screenshot:** *(omitted — redacted)*
- **Console / Network:** `POST https://app.mosaid.ma/v1/op/stock.transfer -> 404 {"code":"not_found"}`

## BUG-005 Opening a single Product Detail page fetches the entire unpaginated 12,272-item `items.list` payload (~4 MB)
- **Severity:** `major`
- **Screen:** `/a/ventes/produits/<id>`
- **Role:** All roles
- **Steps:** 1. After importing 12,272 products, navigate directly to `/a/ventes/produits/<uuid>` while monitoring `/v1/op/*` network calls.
- **Expected:** Product Detail fetches only `items.get` (1 object) and does not download the full catalog list.
- **Actual:** Every Product Detail page load fires BOTH `POST /v1/op/items.get` AND `POST /v1/op/items.list` returning **all 12,272 items** in a single unpaginated JSON response, causing heavy bandwidth and sluggish page transitions on real catalog sizes.
- **Screenshot:** *(omitted — redacted)*
- **Console / Network:** `POST /v1/op/items.list -> 200 (12,272 objects returned on single-item detail load)`

## BUG-006 Arabic importer screens still leak French in target titles, 8 of 9 product column help texts, and downloaded refused-rows filenames
- **Severity:** `major`
- **Screen:** `/a/ventes/produits?import=<id>`, `/a/comptabilite/factures?import=<id>` (Arabic UI)
- **Role:** Owner (Arabic)
- **Steps:** 1. Switch profile language to `العربية`. 2. Open Products Importer and upload `3_produits.xlsx`; scroll below the mapping table and download refused rows. 3. Open Customer Invoices Importer and upload `4_factures_clients_impayees.xlsx`; download refused rows.
- **Expected:** Zero French strings anywhere on the Arabic importer screens or downloaded filenames.
- **Actual:** While all refusal reasons and check messages are 100% Arabic, four places still show French: (1) Products title `استيراد: Articles`; (2) Invoices title `استيراد: Factures clients impayées d'ouverture`; (3) 8 of 9 field-help descriptions below the Products mapping table (`40 caractères au plus…`, `120 caractères au plus.`, `Code d'une unité de Mosaid…`, `Un taux actif de la société…`, `Dans l'unité de base…`, `oui / non…`, `En grammes…`, `Un code, pour l'unité de base.`); (4) downloaded filenames `lignes-refusees-3_produits.xlsx` and `lignes-refusees-4_factures_clients_impayees.xlsx`.
- **Screenshot:** *(omitted — redacted)*
- **Console / Network:** `None`

## BUG-007 Standalone Goods Receipt `/a/inventaire/receptions/new` lists `"Entrepôt principal"` twice in `Emplacement de destination` dropdown
- **Severity:** `minor`
- **Screen:** `/a/inventaire/receptions/new`
- **Role:** Stock Keeper (`Omar El Fassi`), Purchasing
- **Steps:** 1. Open `/a/inventaire/receptions/new`. 2. Open the `Emplacement de destination` `<select>` dropdown.
- **Expected:** Each location appears once (`Entrepôt principal`, `Chantier 2026-0001`, `Rebut`).
- **Actual:** Options render as `["", "Entrepôt principal", "Chantier 2026-0001 ...", "Rebut", "Entrepôt principal"]` — duplicating `"Entrepôt principal"` at both top and bottom.
- **Screenshot:** *(omitted — redacted)*
- **Console / Network:** `None`

## BUG-008 `/a/ventes/limites-remise` displays raw English internal role keys (`admin`, `checker`, `driver`, `rep`, `worker`) alongside French role names
- **Severity:** `minor`
- **Screen:** `/a/ventes/limites-remise`
- **Role:** Owner (`Propriétaire Test`)
- **Steps:** 1. Navigate to `/a/ventes/limites-remise` in French. 2. Inspect the `RÔLES` table.
- **Expected:** All built-in role names display their localized French labels (`Administrateur`, `Vérification`, `Chauffeur`, `Commercial`, `Atelier`).
- **Actual:** Raw English keys (`admin`, `checker`, `driver`, `rep`, `worker`) appear mixed with French names (`Achats`, `Chef de chantier`, `Finance`, `Magasin`, `Magasinier`, `Production`, `RH`, `Ventes`) — same pattern as `/a/parametres/roles` (`BUG-056` from 23 Nov).
- **Screenshot:** *(omitted — redacted)*
- **Console / Network:** `None`

---

## 4. New & Updated UX / Convenience Issues

## UX-001 Importer field-help list leaves newly added `Coût`, `Catégorie de produits`, and `Type` descriptions blank (+ minor FR grammar)
- **Workflow:** Reviewing column descriptions on `/a/ventes/produits?import=<id>`
- **Clicks today:** 0 (missing text)
- **What it should be:** Add one-line help hints for `Coût`, `Catégorie de produits`, and `Type` (in both FR and AR), fix masculine agreement `Désignation déjà présent` → `Désignation déjà présente`, and avoid repeating `ligne 4970` twice in `ligne 4970 : cellule trop longue ligne 4970…`.
- **Who would use it:** Owner / Office Admin migrating catalogs

## UX-002 `Facturation en service` remains blocked by platform-side `mentionsRulesUnverified` with no self-service action for Owner
- **Workflow:** Going live with official invoicing after approving the company's legal info in `Vérification`
- **Clicks today:** Blocked (requires platform operator intervention)
- **What it should be:** Once `legalCheckStatus = approved` and `missingSellerFields = []`, either allow the Owner to review & attest the Moroccan invoice mentions directly in `Comptabilité > Paramètres` or display a clear CTA explaining who verifies it and how.
- **Who would use it:** Owner onboarding a new company

## UX-003 `Espèces` (Cash) payment mode added for Customer payments but still missing on Supplier payments
- **Workflow:** Recording small cash supplier payments (< 5,000 DH) on `/a/comptabilite/paiements-fournisseurs`
- **Clicks today:** Impossible (`Virement`, `Chèque`, `LCN` only)
- **What it should be:** Offer `Espèces` on Supplier payments symmetrically with Customer payments, deducting from `Solde des caisses` (with optional Moroccan 5,000 DH cash ceiling warning).
- **Who would use it:** Accountant (`Finance`), Buyer (`Achats`)

## UX-004 Arabic refused-rows Excel header uses `موساعد` while the app UI uses Latin `Mosaid`
- **Workflow:** Downloading refused rows in Arabic (`تحميل الأسطر المرفوضة`)
- **Clicks today:** 1
- **What it should be:** Align Excel column header with the app's brand convention (`سبب الرفض (Mosaid)` instead of `سبب الرفض (موساعد)`).
- **Who would use it:** Arabic-speaking Owner / Admin

## UX-005 Re-issuing an access sheet (`Générer des identifiants`) does not offer a "Réinitialiser aussi le code PIN" option
- **Workflow:** Re-onboarding a returning staff member or owner who lost both password and PIN
- **Clicks today:** 12+ (requires `Ajouter un appareil` + `Réinitialiser le PIN` separately)
- **What it should be:** Offer a clear checkbox when issuing a new access sheet to optionally clear the existing PIN so Step 3 activates cleanly in one flow.
- **Who would use it:** Owner / Support Admin

---

## 5. Hand-Checked Math Verification (7 Checks)

| # | Document / Report | Expected (By Hand) | Observed in Mosaid | Match |
|---|---|---|---|---|
| 1 | **Opening Receivables after `Affecter` + `Espèces`** (`Tableau de bord` & `Accueil`) | `23 665 435,54 − 788,64 (Client D) − 50 000,00 (Client A) − 200,00 (Client G)` = **`23 614 446,90 DH`** (`188` unpaid) | `23 614 446,90 DH` (`188 factures`) | ✅ Exact |
| 2 | **`Client A` Open Invoices after `50 000 DH` `Affecter`** | `727 537,54 − 50 000,00` = **`677 537,54 DH`** | `677 537,54 DH` (`Relevé` & `Comptabilité` tab) | ✅ Exact |
| 3 | **Bank Statement Reconciliation & `Banque` Dashboard** | `100 000,00` opening + `50 000,00` credit = **`150 000,00 DH`** (`Équilibré`) | `150 000,00 DH` (`Solde au 26/11/2026`) | ✅ Exact |
| 4 | **PO `BCF-2026-0004` → Supplier Bill `2026/0001` (`FA-RETEST-2026-04`)** | `2×300 (600 HT + 120 TVA 20%) + 5×100 (500 HT + 70 TVA 14%)` = **`1 100,00 HT / 190,00 TVA / 1 290,00 TTC`** | `1 100,00 HT / 190,00 TVA / 1 290,00 TTC` (`Vous devez: 1 290,00 DH`) | ✅ Exact |
| 5 | **Manual Supplier Bill `FA-MAN-HT-2026`** | `1 000 @ 20% (200 TVA) + 500 @ 14% (70 TVA)` = **`1 500,00 HT / 270,00 TVA / 1 770,00 TTC`** | `1 500,00 HT / 270,00 TVA / 1 770,00 TTC` | ✅ Exact |
| 6 | **Owner Quote with `10%` & `2,5%` `Rem.%` + `Mes clients` `2,5%` Draft** | Quote: `4×400×0.9=1 440,00 (288 TVA) + 2×369,60=739,20 (103,49 TVA)` = **`2 179,20 HT / 391,49 TVA / 2 570,69 TTC`**; `Mes clients`: `400×0.975=390,00 HT / 468,00 TTC` | Quote: `2 179,20 HT / 391,49 TVA / 2 570,69 TTC`; `Mes clients`: `390,00 HT / 468,00 TTC` | ✅ Exact |
| 7 | **Stock of `Séche cheveux` after `10` Receipt & `2` Scrap** | `10 − 2` = **`8,00 Unités`** usable (`3 200,00 DH` in `Entrepôt principal`), `2,00` in `Rebut` | `Emplacements`: `8,00` + `2,00` ✅; **`/a/inventaire/stock`**: **`10,00` / `4 000,00 DH`** ❌ | ❌ Wrong (`BUG-003`) |

---

## 6. Comparison with 2026-11-23 Report (Fixed / Still There / New)

| 2026-11-23 ID | Issue | Status on 2026-11-26 | Notes / Evidence |
|---|---|---|---|
| `BUG-001` | Product import crashes mid-check (`HTTP 400 invalid_input`) on 4/5 chunks of `3_produits.xlsx` | **FIXED** | All 13,056 rows checked in **57.38s** (131 calls) & 9,342 imported in **57.28s** with zero errors. |
| `BUG-002` | Product import 5,000-row cap, 2,000-char upload crash, mandatory `TVA %`, unknown `Unités`, missing `Coût/Catégorie/Type` | **FIXED** *(UI detail partial — see new `BUG-002`)* | Cap raised to 20,000 rows; row 4,970 isolated cleanly; `Créer les unités manquantes` & `20 %` VAT defaulted; `Coût`, `Catégorie`, `Type` auto-map & import to DB (`items.get` still omits them on detail view). |
| `BUG-003` | 189 imported opening invoices invisible in `Factures` & un-allocatable (`Affecter`) | **FIXED** | All 189 visible in `Factures`, client smart buttons accurate (`6`, `5`), `Affecter` & `Nouveau paiement` (incl. page-3 / 81st+ invoices) work & reduce `On vous doit` to the exact centime. |
| `BUG-004` | `Rapprocher` blocked: empty `Compte bancaire` & no UI for Finance to create bank account | **FIXED** | `/a/comptabilite/comptes-bancaires` live for Finance; created `Compte Principal AWB`, imported CSV, reconciled (`Équilibré`). |
| `BUG-005` | Zero CSV/Excel/PDF/SIMPL-TVA/FEC exports across Comptabilité | **STILL THERE** | Still zero export buttons across lists & reports (`Rapport de taxes`, `Balance âgée`, `Factures`, `Paiements`). |
| `BUG-006` | Missing core Moroccan CGNC accounting screens (Plan comptable, Journaux, Grand livre, Balance) | **STILL THERE** | `Comptabilité` dropdown still contains only `Rapprocher` for both Owner and Finance on this copy. |
| `BUG-007` | Project task timesheets fail with `POST /v1/op/timesheets.log -> 404` | **FIXED** | `Employé` defaults to `Moi`; `POST /v1/op/timesheets.log -> 200`; `02:30` persists across F5 reload. |
| `BUG-008` | Company legal info card in `Vérification` un-approvable (no buttons) | **FIXED** | `Informations légales de la société` now has `Approuver` (+ Owner PIN) and updates `legalCheckStatus → approved`. |
| `BUG-009` | Supplier Bill `Hors taxes` expects TTC, rejects HT with `totals_mismatch`, PO→Bill wipes `Libellé` | **FIXED** | PO→Bill keeps `Libellé` and populates HT; manual bill accepts HT (`1 000 + 500`) with zero `totals_mismatch` and accurate HT/TVA/TTC footer. |
| `BUG-010` | Standalone Goods Receipt fails with `400 price_required` (no price input) | **FIXED** | `Montant TTC` column added; standalone receipt `2026/0003` validated cleanly (`Fait`). |
| `BUG-011` | Zero default warehouse or scrap location seeded | **FIXED** | `Entrepôt principal ✓` and `Rebut` are seeded by default. |
| `BUG-012` | No physical Inventory Count / stock adjustment UI despite `stock.correct` | **STILL THERE** | Still no physical inventory count screen in `Inventaire`. |
| `BUG-013` | Scrap (`Rebut`) fails with `404 not_found` | **FIXED** *(stock sum bug — see new `BUG-003`)* | `Emplacement de rebut = Rebut` prefilled; scrap saves cleanly (`Fait`), but `/a/inventaire/stock` still sums `Rebut` into `Disponible`. |
| `BUG-014` | Delivery from Sales Order fails with `400 invalid_event` (`locationId: null`) | **FIXED** | `BC-2026-0002` created & validated `BL-2026-0001` (`Fait`) from `Entrepôt principal`. |
| `BUG-015` | Confirmed PO lacks `Recevoir les produits` & Stock Keeper lacks `Nouveau` on `Réceptions` | **FIXED** | Both `Recevoir les produits` on `BCF-2026-0002` and `Nouveau` on `/a/inventaire/receptions` are active and work (`2026/0002`, `2026/0003`). |
| `BUG-016` | Partial import button silently disabled until `Télécharger les lignes refusées` clicked | **FIXED** | `Importer les 9342 lignes valides` enabled immediately after `Tester`. |
| `BUG-017` | Invoice import fails to auto-map `Numéro`/`Date`, hides options, miscalculates total & blames Row 2 | **FIXED** | All 5 headers auto-map, options sit above fold with top hint, Row 78 auto-matches, Row 131 has clear French/Arabic reason, and file total mismatch is a top `fileNotes` banner. |
| `BUG-018` | `Facturation en service` checkbox fakes save while `invoicingLive` stays `false` | **FIXED** *(UI honesty)* | Checkbox is now honestly disabled with clear `mentionsRulesUnverified` explanation (`UX-002`). |
| `BUG-019` | `Relevé client` hides original invoice numbers on all 189 opening invoices | **FIXED** | Now displays `Solde d'ouverture F-XXXX-1`, `Solde d'ouverture F-XXXX-2`, etc. |
| `BUG-020 / BUG-071` | Missing `Espèces` payment mode (Customer & Supplier) and Caisse balance | **PARTIALLY FIXED** | Customer `Espèces` works & updates `Solde des caisses` (`200,00 DH`); **Supplier `Espèces` still missing** (`UX-003`). |
| `BUG-021` | Dashboard `Banque` card shows no balance & blue titles unclickable | **FIXED** | Displays live `Solde au 26/11/2026: 150 000,00 DH` with clickable `Mettre à jour le solde`, `Rapprocher`, `Comptes bancaires`. |
| `BUG-022` | `Balance âgée des clients` overflows Desktop 1440px (1280px in 1080px) & hides amounts on Phone 375px | **STILL THERE** *(Total row improved)* | Desktop still `1280px` inside `1080px` and Phone still `1840px` inside `311px` (though `Total` text/row is present). |
| `BUG-023` | `Portefeuille` clips on Desktop & Phone 375px | **STILL THERE** | Phone 375px still `1293px` table inside `359px` (`En portefeuille` clips at `r=385px`). |
| `BUG-025` | `Vérification` has no bulk approve, search, sorting, or pagination across 501 cards | **STILL THERE** | Still 501 unpaginated cards with no bulk selection/approve. |
| `BUG-026` | `Accueil` `On vous doit` card overlaps `Vous devez` on 8-figure receivables | **STILL THERE** | Exact Desktop 1440px geometry: `On vous doit` `right=499px` overlaps `Vous devez` `left=489px` (`10px` overlap). |
| `BUG-027` | `Vérification > Historique` loses decisions on reload | **STILL THERE** | Still displays *"Aucune décision pour l'instant. Les décisions prises depuis cet onglet. L'historique complet n'est pas encore disponible."* |
| `BUG-028` | `Vérification > Demandé par` leaks raw UUID `ef39e1f2` | **STILL THERE** | `ef39e1f2` still listed in `Demandé par` filter dropdown. |
| `BUG-029` | Left sidebar purple verification card hides 7 apps | **MOSTLY FIXED** | Purple card moved below app list; 20 of 21 sidebar links fit inside 900px viewport (only `Poste de travail` extends 23px past 900px). |
| `BUG-030` | `Marchés publics > Avis publiés` portal importer halted on read error | **FIXED** | Syncs cleanly (`Mis à jour le 26/11/2026 08:48`, `5,308` notices, zero error banner). |
| `BUG-031` | `Marchés publics` sub-nav clips `Configuration` off right edge at 1440px | **FIXED** | Zero sub-nav items clip past 1440px (`Propriétaire Test` ends at `1416px`). |
| `BUG-033` | Attaching PDF to Supplier Bill still shows `Sans pièce` & blocks `Confirmer` (`409 check_required`) | **FIXED** | Attaching PDF switches `Pièce → Pièce jointe`, clears `Sans pièce`, and `Confirmer` posts cleanly (`2026/0001`). |
| `BUG-034` | Supplier Bill does not auto-calculate line TVA or HT/TVA/TTC | **FIXED** | Live-calculates line TVA (`200,00`, `70,00`) and line TTC (`1 200,00`, `570,00`) as HT & tax rate are entered. |
| `BUG-035` | Phone 375px Supplier Bill sticky header obscures top fields | **FIXED** | Verified at `375×812`: zero sticky-header overlap (`overlap: false`). |
| `BUG-036` | PO draft Goods Receipt leaves Destination Location blank (`400 invalid_event`) | **FIXED** | Defaults to `Entrepôt principal` before saving and validates cleanly. |
| `BUG-037` | Selecting imported product in `Demande de prix` leaves `UdM` blank | **FIXED** | Auto-fills `m²` (`VERRE GRIS 6mm`) and `Unités` (`Séche cheveux`). |
| `BUG-038` | Buyer clicking visible `Nouveau` on `/a/contacts/contacts` opens read-only spans | **STILL THERE** | `/a/contacts/contacts/new` still opens a form with non-editable spans for `Achats` role. |
| `BUG-046` | Quote line discounts (`Rem.%`) silently erased on Save & baked into `Prix unitaire` | **FIXED** | Both `Prix unitaire` (`400,00`, `379,08`) and `Rem.%` (`10`, `2,5`) persist after F5 reload and appear on `Aperçu`; `Mes clients` preserves typed `2,5` cleanly. |
| `BUG-048` | Global search misses Employees, Invoices, Accounting | **PARTIALLY FIXED** | Now finds opening invoices (`F-XXXX-4` → `FACTURE`); **still misses Employees** (`Hassan Berrada` → `Aucune fiche trouvée`). |
| `BUG-049` | No `Relances` (payment reminders) workflow (`/a/comptabilite/relances` redirects to `/`) | **STILL THERE** | `/a/comptabilite/relances` still redirects to `/`. |
| `BUG-050` | Phone 375px clips `Statut` pills on `Factures` (`Brouillo`) & `Paiements` (`Comptabil`) | **STILL THERE** | At 375px, `Factures` pills sit at `r=588px` (`tblW=1622px`), `Paiements` pills at `r=393px` (`tblW=923px`). |
| `BUG-053` | `Relevé client` formats payment ref with hyphen (`Paiement 2026-0002`) | **STILL THERE** | Still renders `Paiement 2026-0002` (hyphen instead of slash). |
| `BUG-054` | `Comptabilité > Paramètres` keeps `Enregistrer`/`Ignorer` enabled for read-only Finance | **STILL THERE** | Both buttons remain `disabled: false` for Finance. |
| `BUG-056` | `/a/parametres/roles` leaks raw English keys (`admin`, `checker`, `driver`, `owner`, `rep`, `worker`) | **STILL THERE** | Persists on `/a/parametres/roles` and also appears on `/a/ventes/limites-remise` (new `BUG-008`). |
| `BUG-060` | Saving new Price Request leaves URL stuck on `/a/achats/demandes/new` | **FIXED** | Saving PR now updates URL to `/a/achats/demandes/<uuid>`. |
| `BUG-061` | Raw English snake_case codes in French Supplier Bill (`invalid_date`, `proposed -> needs_check`) | **STILL THERE** | Banner still displays `À compléter : invalid_date` and chatter logs `proposed → needs_check` / `needs_check → proposed`. |
| `BUG-065` | HTTP 404 on `/a/poste/travail` for worker avatar | **FIXED** | Zero HTTP 404/network errors on `/a/poste/travail`. |
| `NEW` | `BUG-001` – `BUG-008` (see Section 3 above) | **NEW** | Re-issued sheet skips PIN setup; `items.get` omits `Coût/Catégorie/Type`; `Stock` sums `Rebut` into `Disponible`; `Magasinier` `stock.transfer` to `Chantier` → `404`; `items.list` 12k unpaginated on detail; Arabic importer leftover French; duplicate `Entrepôt principal` option; raw English keys on `limites-remise`. |

---

## 7. Quick-Pass Timings Observed on 2026-11-26

| Screen | Row Count | Desktop 1440px | Notes |
|---|---:|---:|---|
| `/a/comptabilite/tableau-de-bord` | 189 | **1.65s** | Fast (<2.0s) |
| `/a/accueil/accueil` | 189 | **2.24s** | Improved from 3.76s, still >2.0s |
| `/a/marches/avis` | 5,308 (80/pg) | **2.24s** | Improved from 3.17s, still >2.0s |
| `/a/ventes/produits` (importer upload 13k) | 13,056 | **~4.0s** | One-go upload, zero timeout |
| `3_produits.xlsx` check (FR / AR) | 13,056 | **57.38s / 37.18s** | 131 chunk calls, zero crashes |
| `3_produits.xlsx` import (FR) | 9,342 | **57.28s** | 131 chunk calls, zero errors |
| `4_factures_clients_impayees.xlsx` check (FR / AR) | 189 | **0.86s / 1.86s** | Instant re-import detection |
