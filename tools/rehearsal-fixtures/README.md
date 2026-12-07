# R6 Rehearsal Starting Fixtures (Gates #1 & #2)

Strictly **synthetic** Moroccan SME starting CSV fixtures for rehearsing **R6 Gate #1 (Data compare)** and **R6 Gate #2 (Start numbers)** on the synthetic test company `Atelier Répétition SARL` (`009999999000012`, flagged in `app.test_companies`).

> **Zero real data:** Every company name, person name, address, phone (`+2126000001xx` / `+2126000002xx`), barcode (`6119999000xxx`), IF, RC, Patente, and ICE is strictly synthetic. Every 15-digit ICE starts with `00999999` and passes Moroccan mod-97 (`BigInt(ice) % 97n === 0n`).

---

## 1. Files & Expected Counts / Totals

| Import Order | File | Mosaid Import Target | Rows | Key Expected Counts & Exact Totals |
|---:|---|---|---:|---|
| 1 | `customers.csv` | **Clients** (`customers`) | **10** | 8 B2B (`Société`, valid mod-97 `009999991000xxx` ICEs) + 2 `Particulier` (no ICE) → `10 active` |
| 2 | `suppliers.csv` | **Fournisseurs** (`suppliers`) | **6** | 6 B2B (`Société`, valid mod-97 `009999992000xxx` ICEs + IF/RC/Patente) → `6 active` |
| 3 | `products.csv` | **Articles** (`items`) | **25** | 19 `Produit stockable`, 1 `Consommable`, 5 `Service`; VAT mix: **18 × 20%**, **4 × 10%**, **3 × 0%** (Art. 92 export); 6 units (`pce`, `m`, `m2`, `sac`, `h`, `forfait` — tick **« Créer les unités manquantes »**) |
| 4 | `opening-customer-invoices.csv` | **Factures clients impayées d'ouverture** (`customer_open_items`) | **5** | `OLD-FA-2026-0142` .. `OLD-FA-2026-0146` → exact control total **`117 251,50 MAD`** (`11 725 150` centimes) |
| 5 | `opening-supplier-bills.csv` | **Factures fournisseurs impayées d'ouverture** (`supplier_open_items`) | **4** | `OLD-FF-2026-0081` .. `OLD-FF-2026-0084` → exact control total **`71 346,00 MAD`** (`7 134 600` centimes) |

### Opening Customer Invoices Breakdown (`opening-customer-invoices.csv`)

| Reference | Customer | ICE | Date | Due Date | Open Amount (MAD) | Centimes |
|---|---|---|---|---|---:|---:|
| `OLD-FA-2026-0142` | Menuiserie Atlas Test SARL | `009999991000131` | `2026-01-18` | `2026-02-17` | `18 450,00` | `1 845 000` |
| `OLD-FA-2026-0143` | Bâtiment Souss Synthétique SARL | `009999991000228` | `2026-02-04` | `2026-04-05` | `32 780,50` | `3 278 050` |
| `OLD-FA-2026-0144` | Négoce Rif Répétition SARL | `009999991000325` | `2026-02-19` | `2026-04-05` | `14 920,25` | `1 492 025` |
| `OLD-FA-2026-0145` | Travaux Tensift Répétition SA | `009999991000616` | `2026-03-08` | `2026-05-07` | `46 250,75` | `4 625 075` |
| `OLD-FA-2026-0146` | Karim Mansouri (Test Particulier) | *(empty — matched by name)* | `2026-03-22` | `2026-03-22` | `4 850,00` | `485 000` |
| **TOTAL** | **5 open invoices** | | | | **`117 251,50 MAD`** | **`11 725 150`** |

### Opening Supplier Bills Breakdown (`opening-supplier-bills.csv`)

| Reference | Supplier Ref | Supplier | ICE | Date | Due Date | Open Amount (MAD) | Centimes |
|---|---|---|---|---|---|---:|---:|
| `OLD-FF-2026-0081` | `BP-2026-0118` | Bois & Panneaux Synthétique SARL | `009999992000104` | `2026-01-25` | `2026-03-26` | `24 600,00` | `2 460 000` |
| `OLD-FF-2026-0082` | `AP-2026-0409` | Acier & Profilés Test SA | `009999992000395` | `2026-02-12` | `2026-04-13` | `31 425,40` | `3 142 540` |
| `OLD-FF-2026-0083` | `QR-2026-0225` | Quincaillerie Répétition SARL | `009999992000201` | `2026-03-03` | `2026-04-17` | `8 940,60` | `894 060` |
| `OLD-FF-2026-0084` | `TM-2026-0094` | Transport & Messagerie Test SARL | `009999992000686` | `2026-03-19` | `2026-04-18` | `6 380,00` | `638 000` |
| **TOTAL** | **4 open bills** | | | | | **`71 346,00 MAD`** | **`7 134 600`** |

---

## 2. Exact Import Order & UI Options

All CSV headers match the canonical French labels in `@erp/contract` (`CUSTOMERS_IMPORT_META`, `SUPPLIERS_IMPORT_META`, `ITEMS_IMPORT_META`, `CUSTOMER_OPEN_ITEMS_IMPORT_META`, `SUPPLIER_OPEN_ITEMS_IMPORT_META`) so every column auto-maps with **0 manual adjustments** and **0 errors/warnings**.

1. **Import `customers.csv`** (*Contacts › Clients › Importer*)
   - Options: none. Expected check result: **10 OK, 0 errors, 0 warnings**.
   - Note: each created customer opens a Checker verification item (approve in **Vérification** before posting invoices to that customer).
2. **Import `suppliers.csv`** (*Achats › Fournisseurs › Importer*)
   - Options: none. Expected check result: **6 OK, 0 errors, 0 warnings**.
3. **Import `products.csv`** (*Inventaire › Articles › Importer*)
   - Prerequisite: company default 2026 VAT rates (`20%`, `10%`, `0%`) active; Owner holds `catalog.edit`, `sale_prices.view`, `costs.edit`.
   - **Important option at step « Colonnes »:** tick **« Créer les unités manquantes »** (`createMissingUnits: true`) so `pce`, `m`, `m2`, `sac`, `h`, and `forfait` are created cleanly on a fresh company.
   - Expected check result: **25 OK, 0 errors, 0 warnings**.
4. **Import `opening-customer-invoices.csv`** (*Comptabilité › Importer › Factures clients impayées d'ouverture*)
   - **Date de reprise (cutover date):** `2026-03-31` (or any 2026 date `>= 2026-03-22`, e.g. `2026-12-07`).
   - **Total attendu (MAD):** `117251.50` (`11 725 150` centimes).
   - **Fresh PIN:** required once for the import run.
   - Expected check result: **5 OK, 0 errors**; total matches `117 251,50 MAD` to the centime; VAT report & sales analysis remain `0,00 MAD`.
5. **Import `opening-supplier-bills.csv`** (*Comptabilité › Importer › Factures fournisseurs impayées d'ouverture*)
   - **Date de reprise (cutover date):** `2026-03-31` (or any 2026 date `>= 2026-03-19`, e.g. `2026-12-07`).
   - **Total attendu (MAD):** `71346.00` (`7 134 600` centimes).
   - **Fresh PIN:** required (reuses the active 60-minute import PIN window if run right after step 4).
   - Expected check result: **4 OK, 0 errors**; total matches `71 346,00 MAD` to the centime; VAT report & purchase analysis remain `0,00 MAD`.

---

## 3. R6 Gate #1 — Read-Only `import-compare` Command

Run the strictly read-only Gate #1 CLI (`api/src/cli/import-compare.ts`, PR `#272`) against `Atelier Répétition SARL` after importing all 5 CSV files:

```bash
cd api
npm run import-compare -- \
  --company <REHEARSAL_COMPANY_UUID> \
  --cutoff 2026-03-31 \
  --codes PAN-MDF18,ACI-IPE160,BTP-CIM45,EXP-MOB00 \
  --format markdown
```

*(Replace `--cutoff 2026-03-31` with `--cutoff 2026-12-07` if using today's cut-off date; all opening dates fall in Q1 2026 so the open AR/AP totals are identical for any 2026 cut-off `>= 2026-03-22`.)*

### Expected `import-compare` Snapshot (to sign off)

- **Customers (active):** `10` (`all active`)
- **Suppliers (active):** `6` (`all active`)
- **Total owed by customers (AR open invoices):** `117 251,50 MAD` (`5 open invoice(s)`)
- **Total owed to suppliers (AP open bills):** `71 346,00 MAD` (`4 open bill(s)`)
- **Sampled product codes:** `PAN-MDF18`, `ACI-IPE160`, `BTP-CIM45`, `EXP-MOB00` all `OK` (found with matching units `pce` / `sac`)
- **Invoice sequence warning BEFORE Gate #2:** `Next sales invoice number (2026): FA-2026-0001` with warning:
  `WARNING: <= imported opening ref OLD-FA-2026-0146 (146), set >= 147`

---

## 4. R6 Gate #2 — Start-Number Verification (`FA-2026-0147` / `AV-` / `DV-`)

Because `opening-customer-invoices.csv` ends at `OLD-FA-2026-0146`, set the 2026 official invoice start number to **`147`** so Mosaid continues gap-free right after the prior system's last invoice (`#272`, migration `1162`):

1. **Prerequisite:** Company legal profile (`009999999000012`) approved by Checker, invoicing turned ON, and **zero** numbered sales invoices posted yet.
2. **Test warning guard (optional proof):** Calling `company.set_invoice_start_number` with `{ year: 2026, nextNumber: 146, kind: 'invoice' }` (Owner + fresh PIN) returns non-blocking warning `below_opening_reference` (`maxOpeningRef: "OLD-FA-2026-0146"`, `suggestedNextNumber: 147`).
3. **Set official invoice start number to `147`:**
   - Call `company.set_invoice_start_number` with `{ year: 2026, nextNumber: 147, kind: 'invoice' }` (Owner + fresh PIN).
   - Expected answer: `{ "displayNumber": "FA-2026-0147", "warning": null }`.
   - *(Optional credit note series test: `{ year: 2026, nextNumber: 5, kind: 'credit_note' }` → `{ "displayNumber": "AV-2026-0005", "warning": null }`.)*
4. **Re-run `import-compare` (Step 3 above):**
   - Confirm summary line now displays **`Next sales invoice number (2026): FA-2026-0147`** with `last_number: 146` and **no warning**.
5. **Create & confirm first Quote (`DV-`):**
   - Create a draft quote for `Menuiserie Atlas Test SARL` and confirm/send it.
   - Note on quotes vs invoices: legal CGI sequential start-number seeding (`1162`) governs **sales invoices (`FA-`)** and **credit notes (`AV-`)**; commercial quotes (`DV-`) keep their own independent series starting at `DV-2026-0001` (or if your prior tool numbered quotes up to 50 and you track the continuity check manually, record the assigned `DV-2026-0001` alongside the `FA-2026-0147` proof — quotes never collide with `OLD-FA-` opening invoices).
6. **Create & post first two Official Invoices:**
   - Draft invoice #1 → verify `invoices.next_number` previews **`FA-2026-0147`** → Checker approves first invoice for customer → post → verify assigned number is **`FA-2026-0147`**.
   - Draft & post invoice #2 → verify gap-free continuity at **`FA-2026-0148`**.
7. **Verify permanent cross-year lock:**
   - Attempt to change `company.set_invoice_start_number` again (for `2026` or `2027`) → verify refusal **`409 already_decided`**.
8. **Capture evidence:** Save the `import-compare` before/after output, screenshot of `FA-2026-0147` & `FA-2026-0148` PDFs, and the `409 already_decided` lock check for Ali's R6 Gate #1 & #2 sign-off.
