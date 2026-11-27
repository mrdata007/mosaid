# Mosaid Trade Swarm QA Report — Grossiste Atlas (Wholesaler)

- **Date:** 2026-11-26
- **Company:** `Grossiste Atlas (test wholesaler)` (`a9d73261-995b-43fb-b051-c3d6c3354a4f`) — verified exact company match in *Paramètres › Sociétés* before executing tests
- **Environment:** `https://app.mosaid.ma` (headless Chrome 1440×900 desktop + 390×844 mobile viewport checks)
- **Seeded volume tested:** 800 products (`TEST-0001`…`TEST-0800`), 300 customers, 74 customer invoices (72 posted opening + 2 draft), 60 payments, 24 overdue aging accounts, 12 suppliers, 2 price lists (`Demi-gros` -6%, `Revendeurs` -12%), 2 warehouses (`Entrepôt principal` + created `Dépôt Marrakech QA`), plus a 20-line bulk sales order and a 500-row CSV import dry run.
- **Scope:** Wholesale workflows (big product lists, bulk sales, price levels & discounts, multi-store stock rotation, supplier orders & low-stock reorder, credit limits & overdue follow-up) and **volume/speed** (search, filters, sorting, paging, API payload sizes). Already-known bugs are not re-reported (status noted briefly at the end).

---

## Executive Summary

| Severity | Count | Highlights |
| --- | :---: | --- |
| **S1 — Critical** | 3 | PO receipt capitalizes 20% recoverable VAT into inventory PMP (+20% stock inflation); onboarding step-2→step-3 browser/cookie loss permanently locks out owner; unbounded PO over-receipt accepted (`999` on `60` ordered → `-939` remaining) |
| **S2 — High** | 8 | `op/items.list` (316 KB, all 800 products unpaginated) re-fetched 21× (6.7 MB / 101 calls) while adding 20 lines + on every mutation; accent-sensitive search (0 hits without diacritics); default Enter SKU search = 0 hits; Clients unsearchable by phone/ICE/city; BL cannot select source store & transfers are 1-SKU only; Réassort ignores open POs (double-ordering); per-unit discount rounding drift on bulk quantities; `Balance âgée des clients` truncates every customer to `Établissemen…` with no totals/filters; Group-By N+1 storm |
| **S3 — Medium / Polish** | 4 | No `Prix de vente` column in `Ventes › Produits` list; live line HT & quote totals blank (`—`) until manual save + variant truncation; CSV importer doesn't auto-map Mosaid's own `Nom du produit` header; minor dashboard/copy/duplicate-call/stub issues |

---

## Volume & Speed Benchmarks

| Flow / Screen | Volume | Wall Time | API Calls & Payload | Notes |
| --- | --- | ---: | --- | --- |
| Initial full page load (any module) | Shell + list | 1,830–2,340 ms | 10–15 calls (10 shell ops + data) | Consistent ~2.1s cold load; ~120–160ms per op |
| SPA sidebar navigation (`Ventes`, `Inventaire`, `Achats`, `Compta`, `Contacts`, `Accueil`) | Cached shell | **271–314 ms** | 0–2 calls | Fast once shell is warm |
| `Inventaire › Stock` paging (80/page) | 800 products | **254–268 ms/page** | 1× `stock.items` (35 KB) | Fast server-side paging (`?page=2..10`) |
| `Inventaire › Stock` server-side sort (`Produit`, `Valeur`, `Disponible`) | 800 products | **753–776 ms** | 1× `stock.items` (35 KB) | Accurate across all 800 rows |
| `Ventes › Clients` paging (80/page) | 300 customers | **292–356 ms/page** | 1× `customers.list` (37 KB) | Fast server-side paging (`1-80` … `241-300 / 300`) |
| `Ventes › Clients` Group By `Ville` | 300 customers (8 cities) | 874 ms | **9× `customers.list`** (N+1) | Renders all 300 cards in DOM simultaneously (**GA-11**) |
| `Ventes › Devis` — adding **20 product lines** | 800-SKU catalog | **10,063 ms** (~503 ms/line) | **101 calls / 6,711.6 KB (6.55 MB!)** | **`op/items.list` (316 KB) fetched 21×** (**GA-04**) |
| Saving 20-line quote (`quotes.create`) | 20 lines | 686 ms | **32 calls** (broad cache invalidation) | Re-fetches shell + `items.list` (**GA-04**) |
| Confirming 20-line quote (`quotes.confirm`) | 20 lines | 1,847 ms | **73 calls / 984.7 KB** | Broad invalidation + per-line `items.packaging` (**GA-04**) |
| Validating 20-line delivery (`deliveries.post`) | 20 lines | 1,153 ms | `deliveries.post` + refreshes | Clean stock deduction |
| 20-line Quote PDF Preview (`Aperçu`) | 20 lines | **856 ms** | 1× `quotes.get` (9.6 KB) | Clean layout, crisp multi-line rendering |
| Global Search (`Ctrl+K`) | All entities | **960–1,023 ms** | **11 parallel ops** | Calls `stock.items` twice per query (**GA-11**) |
| 500-row Products CSV upload + Dry Run (`Tester`) | 500 new rows | 2,547 ms upload / ~3.3s dry run | 100-row chunks (`300/500` in 2.07s) | Smooth chunked progress + `Arrêter` button; auto-mapping issue (**GA-14**) |
| Mobile viewport (`390×844`) horizontal overflow | 5 key screens | — | `scrollW = 390 = clientW` | **0 horizontal overflow** on all 5 tested screens |

---

## Detailed Findings (New Issues Only)

### S1 — Critical

#### GA-01 · PO receipts capitalize 20% recoverable VAT into inventory PMP (stock cost inflated by +20%)
- **Area:** Purchasing / Inventory Valuation (PMP)
- **Steps to reproduce:**
  1. Check `TEST-0002` (*Vis à bois 4 × 20 mm — boîte de 20*) on `/a/inventaire/stock`: `Disponible: 49`, `Coût: 6,55 DH`, `Valeur totale: 321,05 DH`, `Prix de vente: 8,40 DH`.
  2. Create and confirm a Purchase Order (`/a/achats/demandes/new`) for `51` pcs of `TEST-0002` at `Prix unitaire: 10,00 DH` (HT) with `TVA 20 %` (`12,00 DH` TTC).
  3. Receive all `51` pcs (`Recevoir les produits` → `Valider la réception`).
  4. Re-open `TEST-0002` in `/a/inventaire/stock`.
- **Expected:** Under Moroccan CGNC, recoverable VAT is booked to TVA récupérable, never to inventory cost. New HT PMP = `(321,05 + 51 × 10,00) / 100 = 8,31 DH`.
- **Actual:** `Disponible: 100`, **`Coût: 9,33 DH`** (`(321,05 + 51 × 12,00) / 100 = 9,3305 DH`). Also reproduced on `TEST-0001` (`51 @ 3,28` + `999 @ 4,00 HT + 20% TVA` → `Coût` jumped to **`4,73 DH`** instead of `3,96 DH`).
- **Impact:** Every VAT-bearing purchase receipt inflates inventory asset value and COGS by +20% and pushes `Coût` above `Prix de vente` (`9,33 DH > 8,40 DH`), corrupting margins and stock valuation reports.

#### GA-02 · Losing browser/cookie between first-login Step 2 (password) and Step 3 (PIN) permanently locks out an activating owner
- **Area:** Onboarding / Authentication ([`password-routes.ts`](file:///home/antigravity/mrdata007/mosaid/api/src/auth/password-routes.ts#L168-L173))
- **Steps to reproduce:**
  1. Sign in with a fresh one-time access sheet (`Fiche d'accès Mosaid`).
  2. Complete **Étape 1 sur 3** (e-mail) and **Étape 2 sur 3** (`Enregistrer le mot de passe`), which commits the permanent password and consumes the temporary sheet.
  3. On **Étape 3 sur 3** (`Code PIN (6 chiffres)`), close the browser/incognito tab or lose the session/device cookie before submitting the PIN.
  4. Attempt to sign back in at `https://app.mosaid.ma` with the newly saved password (or the original temporary password).
- **Expected:** Either the 3 onboarding steps commit atomically at Step 3, or signing in with the newly set password resumes Step 3 (PIN setup) when `has_pin = false` during first activation.
- **Actual:** `POST /v1/web/password/login` returns `401 pin_not_allowed` with `"Votre compte n'a pas encore de code PIN. Demandez une nouvelle fiche d'accès à votre administrateur."` The temporary password is already burned, and an **owner** has no administrator to ask — requiring Mosaid staff CLI intervention to reissue a new access sheet.

#### GA-03 · Unbounded PO over-receipt silently accepted, producing negative remaining quantities
- **Area:** Purchasing / Stock Reception (`/a/achats/demandes/<id>`)
- **Steps to reproduce:**
  1. Create and confirm PO `BCF-2026-0003` for `60` pcs of `TEST-0001`.
  2. Click `Recevoir les produits`, enter **`999`** in `Quantité reçue`, and click `Valider la réception`.
- **Expected:** Over-receipt beyond ordered quantity (or above a configured tolerance) should be blocked or require explicit confirmation/approval.
- **Actual:** Accepted and posted (`200 OK`, `receipts.draft` + `receipts.post`) with zero warning. `op/purchase_orders.remaining` reports **`orderedQtyBase: "60.000", receivedQtyBase: "999.000", remainingQtyBase: "-939.000"`**, stock increases by `+999`, and the PO stays `status: "sent"` (`Quantité: 60 | Reçu: 999 | Facturé: 0`). *(By contrast, Sales Delivery Returns properly block over-returns with `400 over_returned`.)*

---

### S2 — High

#### GA-04 · Bulk quote/order authoring fires an O(N) unpaginated `op/items.list` payload storm (6.7 MB / 101 calls for 20 lines) + broad cache invalidation on every save
- **Area:** Volume & Speed — Bulk Sales (`/a/ventes/devis/new`) & Mutations app-wide
- **Observed:**
  - `op/items.list` returns **all 800 products in a single unpaginated JSON payload (`323,366 bytes` / `316 KB`)**.
  - Adding 20 product lines to a draft quote fired **101 API calls transferring 6,711.6 KB (6.55 MB)** in `10.06s`:
    - `op/items.list`: **21 calls → 6,631.5 KB** (entire 800-SKU catalog re-downloaded on every single line!)
    - `op/prices.for_line`: 20 calls (69.8 KB)
    - `op/vat.rates`: **20 calls** (static VAT list fetched once per line)
    - `op/units.list`: **20 calls** (static units list fetched once per line)
    - `op/items.packaging`: 20 calls (3.6 KB)
  - Confirming the 20-line quote fired **73 API calls (984.7 KB)** in `1,847 ms`.
  - Every mutation tested (`quotes.create`, `quotes.update`, `customers.set_price_list`, `price_list_rules.save`) invalidates the global query cache, re-fetching `items.list` (316 KB) alongside ~14 shell queries (`plan.status`, `plan.legacy`, `me.permissions`, `me.company`, `notices.*`, `activities.my_summary`, `checks.waiting`, `vat.rates`, `units.list`).
- **Impact:** At 2,500 SKUs and a 50-line wholesale order, creating one order transfers **~50 MB of redundant JSON across ~250 API calls** — severe slowdown and mobile data drain for field reps. Product pickers should query server-side paginated search (`limit: 8–20`) and static lookups (`vat.rates`, `units.list`) should be cached with long `staleTime` and scoped invalidation.

#### GA-05 · Search is accent-sensitive across Products (800), Customers (300), and Pickers
- **Area:** Long Lists & Search (`/a/inventaire/stock`, `/a/ventes/produits`, `/a/ventes/clients`, Quote pickers)
- **Observed:**
  - Stock list & Quote Product Picker: `"Tige filetee"` → **0 / 800**, whereas `"Tige filetée"` → **100 / 800**.
  - Clients list & Quote Customer Picker: `"Etablissements"` → **0 / 300**, whereas `"Établissements"` → **300 / 300**.
- **Impact:** Users typing without French accents (`Etablissements`, `Fes`, `Meknes`, `filetee`, `beton`) hit zero results across both list screens and order-entry pickers. Backend search should use `unaccent()` (or normalized search column + trigram index).

#### GA-06 · Pressing Enter on a SKU in Products/Stock returns 0 results; Clients cannot be searched by Phone, ICE, or City
- **Area:** Long Lists & Search (`/a/ventes/produits`, `/a/inventaire/stock`, `/a/ventes/clients`)
- **Observed:**
  - Every Stock row displays `[TEST-0799] Vis laiton 8 × 60 mm — boîte de 200`, yet typing `TEST-0799` and pressing **Enter** submits `q=name:TEST-0799` → **0 / 800 results** (the user must arrow-down to `Rechercher Référence interne pour : …`). In contrast, the Quote product picker matches `TEST-0799` immediately.
  - On `/a/ventes/clients` (300 customers), typing a valid phone (`+212600000088`), ICE (`000000000000088`), or city (`Casablanca`) shows **no** field-choice dropdown and submits `q=name:...` → **0 / 300 results**.
- **Impact:** Wholesalers constantly search SKUs by code and customers by phone/ICE/city. Default Enter search should match across `name OR code/barcode` (products) and `name OR phone OR ice OR city` (customers).

#### GA-07 · Multi-store rotation blocked on outbound fulfillment: BL cannot pick source warehouse, and internal transfers are 1-SKU only
- **Area:** Multi-Store Stock Rotation (`/a/inventaire/livraisons`, `/a/inventaire/interne/new`)
- **Observed:**
  - Created a 2nd warehouse `Dépôt Marrakech QA` and transferred `10` pcs of `TEST-0001` from `Entrepôt principal` → `Dépôt Marrakech QA`.
  - In `Créer une livraison` and on the draft BL (`/a/inventaire/livraisons/<id>`), `Emplacement d'origine` is read-only `Entrepôt principal` — there is **no selector** to fulfill an order from `Dépôt Marrakech QA`. (By contrast, `Retourner des produits` *does* allow selecting `Dépôt Marrakech QA`, creating an asymmetry where stock can flow into a branch store but cannot be delivered to customers from it.)
  - `/a/inventaire/interne/new` only accepts **1 product per transfer** (no multi-line transfer bon for restocking a branch store or loading a delivery vehicle with 20–50 SKUs).
  - Neither `/a/inventaire/stock` nor the product detail page shows per-store stock breakdown (users must navigate to `Entrepôts › <store> › Stock actuel` → `/a/inventaire/emplacements`, which is not obvious from the product sheet).

#### GA-08 · Low-stock reorder (`/a/inventaire/reassort`) ignores confirmed open Purchase Orders (double-ordering risk)
- **Area:** Reorder from Low Stock (`/a/inventaire/reassort`)
- **Steps to reproduce:**
  1. Set `Stock minimum = 100` on `TEST-0001` (`Disponible: 51`).
  2. Confirm PO `BCF-2026-0003` for `60` units of `TEST-0001` (bringing on-hand + on-order to `111 ≥ 100`).
  3. Open `/a/inventaire/reassort` (`op/stock.reorder`).
- **Expected:** Either `TEST-0001` drops off the reorder list (since `51 + 60 ≥ 100`) or an `En commande` column shows `60` incoming and suggested reorder = `0`.
- **Actual:** `TEST-0001` remains listed with `Utilisable: 51,00 | Quantité min: 100,00` and no incoming PO column, inviting buyers to double-order items already in transit.

#### GA-09 · Bulk line-discount rounding computes `round(PU × (1 − rem%)) × qty` instead of `round(qty × PU × (1 − rem%))`, drifting totals on large quantities
- **Area:** Price Levels & Discounts (`/a/ventes/devis`, `/a/ventes/factures`)
- **Observed:**
  - On `DV-2026-0004` (`Demi-gros` -6%):
    - Line 1: `4 × 4,20 DH × (1 − 6%)` = `15,792` → expected `15,79 DH`, Mosaid shows **`15,80 DH`** (`round(3,948) = 3,95 × 4`).
    - Line 2: `4 × 8,40 DH × (1 − 6%)` = `31,584` → expected `31,58 DH`, Mosaid shows **`31,60 DH`** (`round(7,896) = 7,90 × 4`).
  - At wholesale volume (`1,000 × 4,20 DH -6%`), this drifts by **`+2,00 DH`** on a single line (`3,950.00` vs `3,948.00 DH`), and the printed PDF (`Aperçu`) displays `4 | 4,20 DH | 6 % | 15,80 DH`, which fails manual verification (`4 × 4,20 × 0,94 = 15,79`).
  - Furthermore, invoicing from a delivery (`invoices.create_from_deliveries`) strips the `6%` discount column and writes only the rounded net unit price `3,95 DH` on the invoice line.

#### GA-10 · `Balance âgée des clients` truncates all customer names to `"Établissemen…"`, clips columns at 1440px, and lacks totals, search, sorting, and follow-up controls
- **Area:** Overdue Follow-up (`/a/comptabilite/balance-clients`)
- **Observed (1440×900 desktop):**
  - Every single one of the 24 rows in the `Client` column is crushed to **`Établissemen…`** — impossible to identify any overdue customer without hovering/clicking each row.
  - Right-hand columns (`Paiements non lettrés`, `Avoirs`) overflow/clip off-screen (`Paiemen` cut mid-word).
  - No `tfoot` totals row (header states `"sans total"`), no search bar, no sorting by overdue amount/bucket, no filter (e.g. `> 60 jours` / `> 90 jours`), and no follow-up/reminder (`relance`) action or log.

#### GA-11 · `Regrouper par: Ville` on 300 clients triggers an N+1 API storm and renders 300 DOM cards; Global Search (`Ctrl+K`) fires 11 parallel ops with duplicate `stock.items`
- **Area:** Volume & Speed (`/a/ventes/clients?g=city`, Topbar Global Search)
- **Observed:**
  - Selecting `Regrouper par → Ville` on 300 clients fired **9 parallel `customers.list` requests** (1 grouped + 1 per city across all 8 cities) and rendered all 300 cards expanded in the DOM at once. With 30+ cities or 1,000+ clients, this will bottleneck both API and DOM rendering.
  - Typing a query in topbar Global Search (`Ctrl+K`) fires **11 parallel API calls** on every search, including **`op/stock.items` twice** (once for name, once for SKU).

---

### S3 — Medium & Polish

#### GA-12 · `Ventes › Produits` list view (800 products) omits `Prix de vente` even from optional columns
- On `/a/ventes/produits` (List view), columns are `Nom du produit`, `Référence interne`, `Coût`, `En stock`, `Unité`; the `Colonnes optionnelles` menu contains only `Coût` and `En stock`. A wholesaler browsing 800 products in Sales cannot see selling prices in list view.

#### GA-13 · New quote shows `Hors taxes: —` and no totals box until saved; confirmed quote truncates product variants identically
- On `/a/ventes/devis/new`, adding lines shows `Hors taxes: —` on every line and no bottom HT/TVA/TTC summary until `Enregistrer manuellement` is clicked (a sales rep quoting a customer on the phone cannot see the total before saving).
- On confirmed `DV-2026-0004`, both `Produit` and `Description` columns clip at `Vis à bois 4 × 20 mm …`, making all 10 box sizes (`boîte de 10` … `250`) look identical in the table.

#### GA-14 · Products CSV importer fails to auto-map Mosaid's own `"Nom du produit"` header
- Uploading a 500-row CSV with headers matching Mosaid's own `Ventes › Produits` list (`Référence interne;Nom du produit;Unité;Prix de vente;Coût`) auto-mapped 4/5 columns but left `Nom du produit` as `Ne pas importer` (`Colonnes obligatoires sans correspondance : Désignation`), disabling `Tester` until mapped manually. *(Once mapped, 500-row chunked dry run itself was fast: 300/500 rows checked in 2.07s.)*

#### GA-15 · Dashboard, copy, duplicate-call, and stub-route polish items
- **`Accueil › Ventes HT (DH)` shows `Reste à facturer (DH): 0,00 DH`** despite open unbilled confirmed order `BC-2026-0004` (`300 DH` HT) and draft-invoiced `BC-2026-0003`.
- **`Accueil` shows `"Chantiers en cours (0 chantier accepté)"`** on a wholesale company where the Construction pack is OFF.
- **Untranslated English role `"owner"` in French banner:** `"Salma El Mansouri (test) : owner, depuis le 26 novembre 2026"`.
- **PO chatter uses Sales Quote label:** confirming PO `BCF-2026-0003` logs `"Brouillon → Devis envoyé (Statut)"`.
- **Customer ICE formatting on Quote/Order header:** renders `"– 000000000000088"` with a leading en-dash instead of `"ICE : 000000000000088"`.
- **Duplicate API calls on page load:** `Accueil` calls `drive_documents.list` twice; `Inventaire` calls `receipts.list` twice; `Vérification` calls `checks.waiting` twice; `Documents` calls `drive_documents.aggregate` twice.
- **Exposed stub/redirect routes:** `/a/inventaire/regles-reassort` shows `"Cet écran arrive bientôt"`; `/a/comptabilite/grand-livre` silently redirects to `/`.

---

## What Worked Well

- **Server-side paging & sorting on large lists:** 800 products (`Inventaire › Stock`, 254–268 ms/page) and 300 customers (`Ventes › Clients`, 292–356 ms/page) paginate smoothly with clean URL state (`?page=5`, `?sort=-value`, `?f=in_stock`) and reset page offset back to 1 when a new search is run from page 5.
- **Tiered price lists & live customer switching:** Volume-tier fixed price rule (`TEST-0001`, `minQty = 50 → 3,00 DH`) triggered immediately when changing line qty `1 → 50` and reverted cleanly on `50 → 10`; switching customer on a draft quote (`Demi-gros -6%` → `Revendeurs -12%`) automatically re-queried `prices.for_line` and updated existing line `Rem.%` from `6` to `12`. Invalid line discounts (`101%`, `-10%`) and negative unit prices (`-5`) were cleanly blocked.
- **Delivery returns & net invoicing:** Over-return (`10 > 4`) refused with `400 over_returned`; valid return (`BR-2026-0001`, qty `1`) restored stock and `invoices.create_from_deliveries` accurately billed **net `3,00`** (`4 delivered − 1 returned`).
- **Inter-store transfer validation:** Valid transfer (`Entrepôt principal → Dépôt Marrakech QA`, qty `10`) moved stock accurately (visible in `/a/inventaire/emplacements`), while same-store (`400 invalid_movement`), over-stock in branch (`50 > 10` → `409 insufficient_stock`), and `0`/`-5` quantities were all cleanly blocked.
- **Credit limits, credit hold (PIN), and pending cheques:** Setting `Limite de crédit` + `Jours de retard max` immediately flipped customer status to `Limite atteinte ou retard`; placing a credit hold (step-up PIN) blocked BOTH `quotes.confirm` (`409 credit_hold`) AND `deliveries.post` (`409 credit_hold`) on an already-confirmed order; recording a `1 000 DH` cheque into `Portefeuille d'effets` kept `Encours total` unchanged (`Factures ouvertes` `-1 000` + `Chèques et LCN en attente` `+1 000`) so customers cannot bypass credit limits with uncashed cheques.
- **500-row CSV dry run & mobile layout:** Chunked dry run (`100` rows/request) ran fast with live counts and cancel support; 390px mobile viewport had **0 horizontal overflow** across all 5 tested screens.

---

## Already-Known Issues Encountered (Not Re-Reported)

- **Product price fields read-only:** still there (on `/a/ventes/produits/<id>`, `Prix de vente` and `Coût` render as static text, not inputs).
- **PO receipt has no lot/expiry/store:** still there (`Recevoir les produits` dialog only prompts for `Quantité reçue`).
- **Supplier bills list missing opening bills:** still there (`Tableau de bord` shows `14 Factures à payer: 59 815,28 DH` and `12 Factures en retard: 18 142,40 DH`, while `/a/comptabilite/factures-fournisseurs` lists only `2` rows and `/a/comptabilite/factures-hors-delai` lists `8`).
- **Invoices footer `0,00 DH`:** still there in effect — `/a/comptabilite/factures` (74 rows: 72 posted `kind="opening"` + 2 draft `kind="invoice"`) displays `77,50 DH / 93,00 DH` in `tfoot`, summing only the 2 `kind="invoice"` drafts and ignoring all 72 `kind="opening"` posted invoices.
- **No exports:** still there (no CSV/Excel export controls on Stock, Products, Clients, Factures, or Balance clients).
