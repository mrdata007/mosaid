# Ops the next web steps will miss — audit (Brief 3, §7 of `2026-11-18-plan-new-apps.md`)

*2026-11-18, read only (dev-qa). Base: commit 7de25bd on `feature/plan-4b-web`. Nothing was run: no test, no build, no SQL. Everything below comes from reading `replica/odoo-catalogue/{ventes,comptabilite,achats,buttons-ventes,buttons-comptabilite}.md`, `contract/src/ops/*.ts`, the guards and SQL of `api/src/registry/{accounting,purchasing,analysis,documents}.ts`, `api/src/pdf/routes.ts`, `contract/src/ops/files.ts`, `db/gaps/*.md`, and the migrations `0024 … 0061` (function names, signatures, table columns). I did not read every registry statement; "covered" means the contract op exists and does what its comment says, not that I replayed it. I did not check that each contract op has a registry entry (`api/test/registry-meta.test.ts` does that).*

Legend. **COVERED** = op exists. **MISSING** = web would stop. **STUB** = no data in our database or dropped by the plan: show the Odoo pixels, no op (no migration unless later promoted). Size S / M / L. **$** = touches money, **S/** = touches stock; both are review stops (A3 rule). Contract shape: `name` (permission · stepUp y/n · `_once` y/n · read/write).

Order below = smallest first: **V9 → V7 → V5 → V8 → Achats → Comptabilité** (matches the web lane's W2 then W4 then W3 only for V9/V7/V5/V8; Achats is smaller than Comptabilité, so it goes before it here).

---

## Totals

| Step | Covered | Missing (ops / contract changes) | Missing that need a migration | Stubs (no data) |
|---|---|---|---|---|
| V9 Aperçu / PDF / portal | 4 | 3 | 0 | 3 |
| V7 Analyse | 3 | 4 | 0 | 2 |
| V5 À facturer | 9 | 3 | 2 | 3 |
| V8 Configuration | 5 | 5 | 0 | 1 group (6 screens) |
| Achats | 6 | 8 | 0 expected (1 if a bill may be made with no file) | 2 |
| Comptabilité | 11 | 7 | 5 (two migration pieces, below) | 6 |

Money / stock writes among the missing ops (REVIEW STOP): V5 `invoices.create` replay guard; V8 `company.set_invoicing_live`, `company.set_invoice_number_format`, `company.set_prices_include_vat`; Comptabilité `payments.allocate`, `payments.release_allocation`, `payments.set_status` widened to `deposited` / `cancelled` (cancelling a cash payment posts a cash reversal). No missing op moves stock.

---

## V9 — Aperçu / PDF / portal (smallest)

Screens: V-03, V-03-devis, V-03-email, V-03-gear, V-01-select (Imprimer), C-11 (Imprimer, Aperçu, Envoyer & Imprimer), A-01 / A-03 (Imprimer). Existing: `POST /v1/documents/:kind/:id/pdf` with kinds `quote | delivery_note | invoice | order` (`contract/src/ops/files.ts:30`, `api/src/pdf/routes.ts`). It is a route, not an op. Draft mark and number rules are already in it.

| # | Screen / button | Needs | Gives it | Status | Proposed contract | Size | $ / S/ | Migration |
|---|---|---|---|---|---|---|---|---|
| V9-1 | V-03 Imprimer > Devis / Commande; V-01 selection Imprimer | quote PDF | route kind `quote` | COVERED | — | — | no | no |
| V9-2 | V-03 Imprimer > Bon de commande Rapport; BC | order PDF | route kind `order` | COVERED | — | — | no | no |
| V9-3 | C-11 Imprimer > Factures clients; BL | invoice / delivery PDF | route kinds `invoice`, `delivery_note` | COVERED | — | — | no | no |
| V9-4 | V-01 / C-11 Imprimer many rows | batch | web calls the route once per row | COVERED | cap the selection (suggest 50) in the web; no op | S | no | no |
| V9-5 | V-03-devis "Envoyer la facture PRO FORMA" (PDF only, no mail) | pro forma PDF of a quote or order | none | **MISSING** | route kind `proforma` added to `PDF_DOCUMENT_KINDS`; same read ops as `quote` / `order` (sales.view); title "Facture pro forma", no FA number, no number consumed, "sans valeur de facture" line; file id like `order` (hash of content). Write: creates a file, no money | S | no (but legal wording: accountant) | no |
| V9-6 | A-01 / A-03 Imprimer > Bon de commande / Demande de prix | purchase order PDF | none | **MISSING** | route kinds `purchase_order` (status sent / closed, "Bon de commande", PO number) and `rfq` (draft, "Demande de prix", "BROUILLON — sans valeur" rule as quotes). Reads `purchase_orders.get` + supplier legal (purchases.view; the document kind's file read already allows purchases view codes). Prices shown only if the caller holds `purchase_prices.view` (purchases.view already requires it) | M | no | no |
| V9-7 | C-11 field "Arrêter la présente facture à la somme de" | total in French words on invoice form + invoice PDF | no code found in api / web / contract / db | **MISSING** | server helper in `api/src/pdf` that spells `ttcCentimes` (no op, no DB). Read only. Ask the accountant: this is a printed legal sentence | S | reads a money figure, writes nothing | no |
| V9-8 | V-03 / C-11 "Aperçu" (portal page, journey J12) | public customer page | no portal, no token table | STUB | web: Aperçu opens the PDF of the document in the app. A real portal = new table + public route (REVIEW STOP, own plan) | — | — | only if promoted |
| V9-9 | V-03-email, C-11 Envoyer & Imprimer, "Envoyer par email" | mailer | none (plan: e-mail off in the pilot) | STUB | web: "Télécharger le PDF" only | — | — | no |
| V9-10 | gear: Feuilles de temps (print), Générer un lien de paiement, Partager | — | none | STUB / drop | drop (online payment = dropped in plan) | — | — | no |

Risks: V9-5 is a document that looks like an invoice. It must never carry a number or the live-invoice footer (security / legal read, not a money stop).

---

## V7 — Analyse

Screens: V-13 (graph / pivot / list), V-14, V-15, V-16, and the pivot / graph / calendar views of V-01, V-05, V-08, plus V-06 cards. Existing: `quotes.aggregate`, `orders.aggregate` (dims `status | customer | month | year`; measures count, HT, VAT, TTC, `toInvoiceHtCentimes`), `quotes.calendar`, `orders.calendar`, `quotes.margin_analysis` (costs.view). The orders aggregate hides cancelled orders by default (`registry/analysis.ts`, 0049 / 0058) — the old doubt of the V4 verdict, A3, looks closed; not replayed.

| # | Screen | Needs | Gives it | Status | Proposed contract | Size | $ / S/ | Migration |
|---|---|---|---|---|---|---|---|---|
| V7-1 | V-13 graph + pivot (Total HT by month / customer / status, 365 days) | sums per dimension | `orders.aggregate` (dateFrom / dateTo, search, filters) | COVERED | — | — | reads sums from DB | no |
| V7-2 | V-01 / V-05 / V-08 pivot, graph, calendar | same on quotes / orders | `quotes.aggregate`, `orders.aggregate`, `*.calendar` | COVERED | — | — | no | no |
| V7-3 | V-16 clients (bar, sorted) | per customer | `orders.aggregate` rows `customer` | COVERED | — | — | no | no |
| V7-4 | V-14 "par vendeurs" | dimension salesperson | `orders` have `created_by`; no dimension | **MISSING** | split the enum: `OrderAggDimension = AggDimension + 'salesperson'` on `orders.aggregate` (sales.view · read · stepUp n). Row label = member display name (same source as `members.pick`). `quotes.*` keep `AggDimension` | S | no | no |
| V7-5 | V-15 "produits" pie, V-13 measures Qté commandée / livrée / facturée / à facturer, HT facturé | sums per order line | `orders.get` has the per-line figures for ONE order only | **MISSING** | `orders.lines_aggregate` (sales.view · read · n). Input: `rows` enum `item | customer | salesperson | month | year | status`, `cols` same or null, `filters` + `search` + `dateFrom` / `dateTo` as `orders.aggregate`. Output: cells with `orderedQty`, `deliveredQty` (item lines), `invoicedQty`, `toInvoiceQty`, `htCentimes`, `toInvoiceHtCentimes`, `invoicedHtCentimes` + `truncated` + totals. All sums in SQL, same line-progress rule as `orders.get` | M | reads money and stock-linked quantities (no write) | none expected; if the registry rule forces a SQL function (as `0057` did for the shared filter), a small read-only function in the next free migration |
| V7-6 | V-13 list view (Date, Commande associée, Produit, Vendeur, Total per line) | order lines across orders | none | **MISSING** | `order_lines.list` (sales.view · read · n): `listQuery` filters `mine | open | closed | cancelled | to_invoice`, search `customer | number | item`, sort `date | number | customer | total`, rows: orderId, displayNumber, orderDate, itemId, itemName, salesperson, htCentimes, vatCentimes, ttcCentimes. Keep it one statement, paged 80 | M | no | no |
| V7-7 | V-13 group by Équipe / Pays / Secteur / Catégorie / Variante; measures Remise, Poids, Volume | data | none (no team, country, sector, category, variant, discount, weight on sales rows) | STUB | stub; V-25 / V-21 are in V8 | — | — | only if promoted |
| V7-8 | V-06 team cards: weekly bars, "N Devis / N Commandes à facturer" | counts + week buckets | counts: `quotes.list` / `orders.list` totals; weeks: none | STUB | stub the weekly chart (verdict W12–W14: counts are official figures, server sums only) | — | — | no |

Risks: `AGG_MAX_CELLS = 2000` with `item x month` can truncate on a big catalogue; the web must show `truncated`. Cost / margin must stay behind `costs.view` (nothing in this step needs it).

---

## V5 — À facturer

Screens: V-08, V-05, V-03 buttons (Créer une facture), V-01 selection (Créer des factures), delivery notes "À facturer" (`deliveries.list` filter), C-11 draft form, invoice smart button. Existing: `orders.list` (`to_invoice`), `orders.get` (per-line to-invoice qty, invoices list), `deliveries.*`, `invoices.create`, `invoices.create_from_deliveries`, `invoices.cancel_draft`, `invoices.request_check`, `invoices.post` (stepUp), `credit_notes.create` / `.post` (stepUp, once), `checks.waiting` / `.decide`.

| # | Screen / button | Needs | Gives it | Status | Proposed contract | Size | $ / S/ | Migration |
|---|---|---|---|---|---|---|---|---|
| V5-1 | V-08 / V-05 list "Commandes à facturer" | filtered list | `orders.list` filter `to_invoice` (+ calendar / aggregate) | COVERED | — | — | no | no |
| V5-2 | Deliveries "À facturer" | filtered list | `deliveries.list` filter `to_invoice` | COVERED | — | — | no | no |
| V5-3 | V-03 "Créer une facture" > Facture normale | draft invoice from an order | `invoices.create` (salesOrderId, lines with `salesOrderLineId`; sales.manage) | COVERED | — | — | draft only; no number; amounts from DB | no |
| V5-4 | V-01 "Créer des factures" on a selection | many drafts | web loops `invoices.create` per order | COVERED | depends on V5-8 | — | as V5-3 | no |
| V5-5 | BL "Créer une facture" | draft from posted notes | `invoices.create_from_deliveries` (sales.manage) | COVERED | — | — | as V5-3 | no |
| V5-6 | C-11 draft: cancel | cancel a draft | `invoices.cancel_draft` | COVERED | — | — | no | no |
| V5-7 | Checker / first invoice of a customer | request, decide | `invoices.request_check`, `checks.waiting`, `checks.decide` | COVERED | — | — | no | no |
| V5-8 | Confirmer (post) | numbering, stock out, gates `not_live`, `check_required` | `invoices.post` (sales.post · stepUp **y** · no `_once`) | COVERED | note: `invoices.post` has no `clientEventId`; replay is stopped by the state (second call = already posted) — confirm in the review | — | **$ S/** (already reviewed with S2) | no |
| V5-9 | C-11 "Avoir" dialog | credit note create + post | `credit_notes.create`, `credit_notes.post` (stepUp y, once y) | COVERED | — | — | $ S/ (already built) | no |
| V5-10 | Order form lines / Livré / Facturé / smart buttons Livraison, Factures | progress | `orders.get` | COVERED | — | — | no | no |
| V5-11 | Double click on "Créer une facture" | replay safety | `invoices.create` and `invoices.create_from_deliveries` take no `clientEventId` (contract `sales.ts:217`, `invoicing.ts:160`); the database checks quantities, I did not verify that draft quantities count as "invoiced" | **MISSING** | add `clientEventId` (Id) to both inputs; registry calls new `app.create_invoice_once(p_event, …)` and `app.create_invoice_from_delivery_notes_once(p_event, …)` (pattern of 0047 / 0052: same id + same content -> same id; other content -> `invalid_event`). Permission sales.manage · stepUp n · `_once` **y** · write | M | **$ review stop** (it is the invoicing path; replay proof test on Postgres 16) | **yes** (wrappers + event table or the 0047 table) |
| V5-12 | C-11 draft form: edit lines, dates, due date, "Date d'échéance" | edit a draft | none; `app.update_invoice(p_invoice_id, p_header jsonb, p_lines jsonb)` exists (`0029`, `0035`) | **MISSING** | `invoices.update` (sales.manage · stepUp n · `_once` n: replaces content, so a replay is harmless · write). Input `{ invoiceId, lines (as invoices.create, with salesOrderLineId), invoiceDate, dueDate }`; output `Ok`; not a draft -> `already_decided` | M | draft only | no |
| V5-13 | Avoir dialog "Motif affiché sur l'avoir" | free text on the credit note | `credit_notes.create` has no reason; `app.create_credit_note` takes none | **MISSING** (nice) | add optional `reason` (text 1–300) to `credit_notes.create`; needs a column + a restated function | S | $ (credit note) | **yes** — or stub the field |
| V5-14 | V-03 "Créer une facture" > Acompte (pourcentage / montant fixe) | deposit invoice + later deduction | no concept in the database | STUB | disable the two options with the Odoo look, "Bientôt". If promoted: `invoices.create_deposit` (sales.manage · stepUp n · `_once` y) + deduction at the final invoice = migration, **REVIEW STOP money**. MP3b (décomptes) will define progress billing anyway: do not design it twice | L | $ | if promoted |
| V5-15 | V-09 Ventes incitatives (empty state) | rule delivered > ordered, "invoiced on ordered qty" | no billing policy on lines | STUB | always-empty list with the Odoo empty state (V-09) | — | — | no |
| V5-16 | Conditions de paiement on order / invoice | table | none (`0024` header: customers carry no payment terms) | STUB | due date is typed | — | — | no |

---

## V8 — Configuration (Ventes V-20 … V-29)

`db/gaps/V8-ventes-configuration.md` already lists the four setters and the stubs; I checked the functions in the migrations and confirm them. The same file says `vat.save_rate` etc. "still to add" — still true (not in `contract/src/ops`).

| # | Screen | Needs | Gives it | Status | Proposed contract | Size | $ / S/ | Migration |
|---|---|---|---|---|---|---|---|---|
| V8-1 | V-20 toggles shown (HT/TTC, lock, invoicing live) | flags | `me.company` (`invoicingLive`, `pricesIncludeVat`, `lockConfirmedOrders`) | COVERED | — | — | no | no |
| V8-2 | V-20 "Verrouiller les ventes confirmées" | set flag | `company.set_lock_confirmed_orders` (company.edit) | COVERED | — | — | no | no |
| V8-3 | V-28 Unités de mesure | list / save | `units.list`, `units.save` (catalog.edit) | COVERED | UdM categories = stub | — | no | no |
| V8-4 | V-29 Plans d'activité (types only) | list / save | `activity_types.list` / `.save` | COVERED | plans = stub | — | no | no |
| V8-5 | V-27 Modes de paiement | read-only list | enum `cash / cheque / transfer / lcn` in the contract | COVERED | web constant from the contract enum; no op | — | no | no |
| V8-6 | V-20 invoice number format (and who is owner) | read format; show owner-only switches | `me.company` has no `invoiceNumberFormat`; I found no owner flag in `me.permissions` / `me.company` | **MISSING** | extend `me.company` output with `invoiceNumberFormat` (string) and `isOwner` (boolean). shop true as today. Read | S | no | no |
| V8-7 | V-20 HT / TTC setting | set | `app.set_company_prices_include_vat` exists (company.edit) | **MISSING** | `company.set_prices_include_vat` (company.edit · stepUp n · `_once` n · write). Input `{ on: boolean }`; output `Ok`. Changes only documents made afterwards | S | **$-adjacent**: changes how future totals are read. Security look, not a stop | no |
| V8-8 | V-20 invoicing live (go-live switch) | set | `app.set_invoicing_live` (owner; raises `mentions_unverified`) | **MISSING** | `company.set_invoicing_live` (owner via DB `forbidden_role` · stepUp **y** · `_once` n · write). Input `{ on }`; errors `mentions_unverified`, `forbidden_role` | S | **$ REVIEW STOP** (starts legal numbering) | no |
| V8-9 | V-20 number format | set | `app.set_invoice_number_format` (owner; locked once invoices exist, trigger `tg_invoice_format_lock`) | **MISSING** | `company.set_invoice_number_format` (owner · stepUp **y** · `_once` n · write). Input `{ format }` (tokens `{kind_prefix}`, `{year}`, `{number:0000}`); errors `invalid_event`, locked | S | **$ REVIEW STOP** (printed numbers) | no |
| V8-10 | V-20 TVA rates (also C-67 Taxes) | upsert rate | `vat.rates` read only; `app.set_vat_rate(rate_bp, label, active)` exists (company.edit) | **MISSING** | `vat.save_rate` (company.edit · stepUp n · `_once` n: upsert on rate · write). Input `{ rateBp 0–10000, label, active }`; output `IdAnswer`. No delete: `active=false` | S | **$-adjacent** (rates feed totals). Security look | no |
| V8-11 | V-21 Équipes, V-22 Modes d'expédition, V-23 Étiquettes, V-24 Attributs, V-25 Catégories, V-26 Fournisseurs de paiement | tables | none | STUB (6 screens) | no op. If promoted, each is a new table + ops + migration (teams is the smallest: the V4 verdict gives the shape). V-25 is "required" on the Odoo product form: keep the field disabled on V6 | — | — | only if promoted |

---

## Achats (A-01 … A-34)

Existing (`contract/src/ops/purchasing.ts`, all `purchases.*`): `suppliers.list`, `purchase_orders.list/get/create/update/send/cancel/close/remaining`, `receipts.list/get/draft/update/post/cancel`. Money-side: `bills.list/get` (accounting.ts), `bills.confirm`, `bills.reject` (money.ts). Chatter covers `purchase_order`, `receipt`, `supplier`, `supplier_invoice` record types (`0045`).
Important: our database has **no link PO -> supplier bill** (no `purchase_order_id` on `supplier_invoices`); a bill line links to a **receipt line** (`supplier_invoice_lines.receipt_line_id`), so "billed" is derivable PO -> receipts -> receipt lines -> bill lines. Also `supplier_invoices.photo_path` is NOT NULL for every kind except `opening` (`0026` CHECK), so a bill cannot be made without an uploaded file.

| # | Screen | Needs | Gives it | Status | Proposed contract | Size | $ / S/ | Migration |
|---|---|---|---|---|---|---|---|---|
| A-1 | A-01 / A-02 lists: supplier, total, date, status, search, sort | list | `purchase_orders.list` | COVERED | status map: draft = Demande de prix, sent = Bon de commande, closed = Verrouillé | — | no | no |
| A-2 | A-01 / A-02 columns Acheteur, Statut de la réception, Statut de facturation; filters Mes achats, À recevoir, Factures en attente; Total HT | per-row fields + filters | row has `totalCentimes` / `vatCentimes` only | **MISSING** | extend `PurchaseOrderRow`: `buyerName`, `receiptStatus` (`nothing | partial | full`), `billingStatus` (`nothing_to_bill | to_bill | fully_billed`), `htCentimes`; filters add `mine`, `to_receive`, `to_bill`. Rules in registry SQL on `po_remaining` / `receipt_line_open_qty` (same style as `orders.list.invoiceStatus`). purchases.view · read | M | reads money | no |
| A-3 | A-01 KPI header (À envoyer / En attente / En retard, mine; valeur moyenne, acheté 7 j, délai, envoyées 7 j) | 10 figures | none | **MISSING** | `purchase_orders.kpis` (purchases.view · read · n). Output `{ toSend, waiting, late, mine: {toSend, waiting, late}, avgOrderCentimes, bought7dCentimes, leadDays: number | null, sent7d }`. All sums and averages in SQL; late = expected date before today (Africa/Casablanca) and not received | M | reads money | no |
| A-4 | A-01 pivot / graph; A-20 Analyse des achats | sums by supplier / status / month / item | none | **MISSING** | `purchase_orders.aggregate` (purchases.view · read · n): `rows`, `cols` enum `supplier | status | month | year | item`, `filters`, `search`, `dateFrom` / `dateTo` (as `orders.aggregate`); cells `count`, `htCentimes`, `vatCentimes`, `totalCentimes`, `orderedQty`, `receivedQty`; `truncated`, totals. Compare-with-previous-period = web calls it twice | M | reads money | no |
| A-5 | A-01 calendar | POs of a period | none | **MISSING** | `purchase_orders.calendar` (purchases.view · read · n), shape of `orders.calendar` (92 days, 500 rows, `truncated`; filters + search as the list) | S | no | no |
| A-6 | A-03 form read: header, lines, smart buttons Reçu N / Factures fournisseurs N, buyer, Statut réception / facturation | one PO in full | `purchase_orders.get` (status, dates, note, lines with ids and totals) | **MISSING** (partly) | extend `purchase_orders.get`: `createdByName`, `receiptStatus`, `billingStatus`, `receipts: [{id, displayNumber?, status}]`, `bills: [{id, status, supplierRef}]` (through receipt lines), per line `itemName`, `unitPriceCentimes`-free as today but `receivedQty`, `billedQty`. Item names today need a second call (`items.list`). "Référence fournisseur", "Conditions de paiement", incoterm, position fiscale have no column | M | no | no (supplier ref on PO = a column, stub for now) |
| A-7 | A-03 Nouveau / edit RFQ, Confirmer la commande, Annuler | writes | `purchase_orders.create/update/send/cancel` (`_once` y) | COVERED | — | — | no stock | no |
| A-8 | A-03 Verrouiller | close | `purchase_orders.close` | COVERED | "Déverrouiller" and "Marquer comme brouillon" do not exist (closed and cancelled are final): drop both buttons | — | no | no |
| A-9 | A-03 Recevoir les produits; smart button Reçu | receipt from the PO | `purchase_orders.remaining` (lines left) + `receipts.draft/update/post/cancel/list/get` (`receipts.post`, `.cancel`: purchases.post · stepUp y · `_once` y) | COVERED | `receipts.list` has no filter on `purchaseOrderId`: use `purchase_orders.get.receipts` (A-6) | — | **S/** (existing, reviewed) | no |
| A-10 | A-03 "Créer une facture"; C-20 "Créer manuellement" / "Charger" | create a vendor-bill proposal with its file, then edit it | none; `app.propose_supplier_invoice(p_client_event_id, p_photo_path, p_ai_proposal_id, p_header, p_lines, p_kind)` (purchases.draft, own `clientEventId`) and `app.update_supplier_invoice(p_id, p_header, p_lines)` exist, wrapped by no op | **MISSING** | (a) `bills.propose` (purchases.draft · stepUp n · `_once` y, the database already replays on `clientEventId` · write): `{ clientEventId, photoPath (file: id from `POST /v1/files` kind `document`), kind 'invoice' | 'credit_note', header {supplierId, supplierRef, invoiceDate, dueDate, correctsId?}, lines [{itemId, description, unitId, qty, lineTotalCentimes, vatCentimes, vatRateBp, receiptLineId?, projectId?}] }`, output `IdAnswer`. (b) `bills.update` (purchases.manage · stepUp n · `_once` n · write) for a proposed / needs_check bill. Confirm stays `bills.confirm` (stepUp y, stock in). The same two ops serve C-20, C-21, C-23 (supplier credit note = kind `credit_note`) and later the S1 inbox | L | proposal carries amounts that become a payable on confirm: **security look**; `bills.confirm` already a stop | **no** while a file is required. **yes** (relax the `photo_path` CHECK + a `source` column) only if Ali wants "create without a file" — decision to take before the web builds the button |
| A-11 | A-05 Fournisseurs kanban / list | list | `suppliers.list` (name, photo, ice, city, phone, active) | COVERED | missing kanban counters (purchases N, bills N) = stub | — | no | no |
| A-12 | A-05 supplier form (Ventes & Achats, Comptabilité tabs), Nouveau | get / create / update | none; `app.create_supplier(name, photo, legal)`, `app.update_supplier(id, fields)` exist | **MISSING** | mirror the customers ops (`partners.ts`): `suppliers.get` (partners.view · read), `suppliers.create` (partners.edit · n · `_once` n · write), `suppliers.update` (partners.edit · n · n · write); same legal fields and `check_required` text gate as `customers.*`. Also fixes the Comptabilité "Fournisseurs" kanban (C-18) | M | no | no |
| A-13 | A-10 / A-11 Produits / Variantes (Peut être acheté) | catalogue | `items.list` (no flag "purchasable"), `items.get`, `products.*` | COVERED (check) | I did not find a can-be-purchased flag in `contract/src/ops/catalog.ts`; the web shows items, not variants. Confirm with the V6 web before relying on the facet | — | no | no |
| A-14 | A-03 "Historique des achats" line icon | last prices of an item (and supplier) | none | **MISSING** (nice) | `items.purchase_history` (purchases.view · read · n): `{ itemId, supplierId? , limit ≤ 20 }` -> rows `{ date, supplierName, orderOrReceiptNumber, qty, unitPriceCentimes }` from PO lines | S | reads money | no |
| A-15 | A-31 Listes de prix du fournisseur | price per supplier x item | no table | STUB | stub. If promoted (AI-3 of Marchés will want it): `supplier_prices` table + ops, migration | — | — | if promoted |
| A-16 | A-30 Paramètres (approval, lock, 3-way match…), A-32 / A-33 attributs / catégories, A-34 UdM categories, "À approuver", "Livraisons à l'heure", gear (Dupliquer, Écriture des charges à payer, Partager, Envoyer le rappel) | — | none | STUB / drop | settings are static; attributs / catégories as V8-11; UdM as V8-3 | — | — | no |
| A-17 | Chatter on PO / receipt / supplier | thread | chatter ops, record types exist | COVERED | — | — | no | no |
| A-18 | A-01 / A-03 Imprimer | PDF | see V9-6 | (V9) | — | — | — | — |

---

## Comptabilité (C-01 … C-77)

Fact to know first: our database has **no general ledger** (no accounts, journals, entries, reconciliation). `db/gaps/comptabilite.md` says so and is partly **stale**: it says credit notes, customer payment record and bill confirm/reject "have no op yet" — they now do (`contract/src/ops/money.ts`). It also says "no per-invoice paid amount op": still true and it is the biggest hole here.

| # | Screen | Needs | Gives it | Status | Proposed contract | Size | $ / S/ | Migration |
|---|---|---|---|---|---|---|---|---|
| C-1 | C-10 / C-13 lists (Numéro, Client, dates, HT, Total, Statut, group, search) | list | `invoices.list` (filters status + `invoices` / `credit_notes`) | COVERED | — | — | no | no |
| C-2 | C-10 / C-11 / C-13 **Paiement badge** (Non payées / Partiellement réglé / En paiement / Payé), **Montant dû**, "il y a N jours" overdue, filters Impayé / Payé / Retard, payment lines under the totals ("Payé le …") | per-document open amount and payments | none: `receivables.aging` is per partner; `InvoiceRow` has no paid / open field. `payment_allocations` has `invoice_id` / `supplier_invoice_id` | **MISSING** | extend `InvoiceRow` with `openCentimes`, `paymentState` (`not_paid | partial | in_payment | paid`), `overdueDays` (nullable); filters add `unpaid`, `paid`, `overdue`; `invoices.get` adds `payments: [{paymentId, displayNumber?, amountCentimes, status, paidOn, released}]`. Same for `bills.list` / `bills.get`. The figure must come from ONE database function so it can never disagree with aging: new read `app.document_open(p_kind text, p_ids uuid[])` -> `(id, open_centimes, state)` built from the credits / allocations / payment-status rules of `app._aging` (0035). sales.view / purchases.view + payments.view · read | L | **$ REVIEW STOP** (an official "who owes us" figure; test: sum of `document_open` per partner = `receivables.aging` total at the same date, and the aging suite unchanged) | **yes** (`document_open`) |
| C-3 | C-11 form read, lines, totals | one invoice | `invoices.get` | COVERED | the "Écritures comptables" tab (debit / credit) = no ledger -> hide or stub | — | no | no |
| C-4 | C-11 "Enregistrer un paiement" | record + allocate | `payments.record` (payments.record · stepUp y · once y; allocations inside) and `supplier_payments.record` | COVERED | — | — | **$** (built, reviewed) | no |
| C-5 | C-11 alert "allouer les factures ouvertes", C-15 payment form allocate | allocate an existing unallocated payment to a document | none; `app.allocate_payment(p_payment_id, p_document_id, p_amount_centimes)` exists | **MISSING** | `payments.allocate` and `supplier_payments.allocate` (payments.record / supplier_payments.record · stepUp **y** · `_once` **y** · write): `{ clientEventId, paymentId, documentId, amountCentimes }`, output `IdAnswer`; errors as the database (`over_allocated`…) | M | **$ REVIEW STOP** | **yes** (`app.allocate_payment_once`; only record / status have `_once`, 0047 / 0055) |
| C-6 | C-11 "Annuler le lettrage" (popover on a payment line) | release an allocation | none; `app.release_allocation(p_allocation_id)` exists | **MISSING** | `payments.release_allocation` (+ supplier twin) (payments.record · stepUp **y** · `_once` **y** · write): `{ clientEventId, allocationId }`, output `Ok` | S | **$ REVIEW STOP** (invoice becomes owed again) | **yes** (`app.release_allocation_once`, same migration as C-5) |
| C-7 | C-15 / C-24 payment states Envoyé / Annulé; cheque "déposé" | transitions | `payments.set_status` / `supplier_payments.set_status` accept only `cleared | bounced`; the database also allows `deposited` and `cancelled` (cash / transfer: `cleared -> cancelled`, which posts a cash reversal) | **MISSING** | widen the enum `status` to `deposited | cleared | bounced | cancelled` on both ops (stepUp **y** · `_once` y, unchanged). Check that the 0055 wrapper passes them through | S | **$ REVIEW STOP** (cancel posts a cash reversal) | no (if the wrapper passes it through; else restate it) |
| C-8 | C-15 / C-24 lists, form, smart buttons "1 Facture" | list, get with allocations | `payments.list/get`, `supplier_payments.list/get` | COVERED | status words map: recorded -> Brouillon-like, cleared -> Comptabilisé, cancelled -> Annulé: decide labels with the cataloguer | — | no | no |
| C-9 | C-11 "Avoir", C-13 form | credit note | `credit_notes.create/post` | COVERED | reason text: V5-13 | — | $ S/ (built) | no |
| C-10 | C-14 / C-22 "Montants à régler" (one row per open document: Date, Échéance, Pièce, Partenaire, Référence, Résiduel) | open documents | `receivables.aging` / `payables.aging` give per-partner buckets, not documents | **MISSING** | `receivables.open_items` (payments.view · read · n) and `payables.open_items` (supplier_payments.view): `listQuery` filters `overdue`, group `partner`, sort `due | date | open`, rows `{documentId, kind, displayNumber, partnerId, partnerName, invoiceDate, dueDate, openCentimes, reference}`, totals `openCentimes`; built on `app.document_open` | M | **$ read, same stop as C-2** | **yes** (same function as C-2) |
| C-11 | C-49 / C-50 aged balances, C-14 aging view | buckets | `receivables.aging`, `payables.aging` | COVERED | buckets are 1–30, 31–60, 61–90, 90+; Odoo has 91–120 and 120+: show ours and note the difference | — | no | no |
| C-12 | C-16 Rapports de relance: list, form data | who is late | `receivables.aging` (+ the open items of C-10) | COVERED (data) | levels, letters, "Relance" button, "Exclure des suivis" have no data -> stub | — | no | no |
| C-13 | C-20 / C-21 / C-23 bills list / get, confirm / reject | read + decide | `bills.list/get`, `bills.confirm` (stepUp y, once y), `bills.reject` | COVERED | bills made by hand / uploaded: see Achats A-10 (counted there, not here) | — | $ S/ (built) | no |
| C-14 | C-01 dashboard cards: drafts to validate, unpaid, late (counts + amounts), bills to validate, cash balance, "Écarts dans la séquence" | 8 or so figures | `cash.registers` (balance per register); `app.cash_position()` exists with no op | **MISSING** | `accounting.dashboard` (sales.view AND payments.view for the sales card, purchases.view for the bills card; sections returned only for what the caller may see · read · n): `{ sales: {draft:{count,ttc}, unpaid:{count,open}, overdue:{count,open}}, bills: {toValidate:{count,total}}, cash: {positionCentimes} }`, plus `cash.position` (cash.view · read) if the web wants it alone. Sequence gaps: stub | M | **$ read; unpaid / overdue use `document_open`** | **yes** (rides on C-2's function) |
| C-15 | C-44 Rapport de taxes | VAT lines | `vat.summary` (vat.view; accrual + settled) | COVERED | "Écriture de clôture" = drop | — | no | no |
| C-16 | C-51 Analyse des factures (pivot, line graph of HT by month) | sums by month / customer / status | none | **MISSING** | `invoices.aggregate` (sales.view · read · n), exactly the shape and rules of `orders.aggregate` (`rows` / `cols` enum `status | customer | month | year`, filters `mine | draft | posted | cancelled | invoices | credit_notes`, search, period; cells count, HT, VAT, TTC; credit notes negative; `truncated`; totals) | M | reads money | no |
| C-17 | C-17 / C-18 Produits, Clients, Fournisseurs | partners and items | `customers.list/get/create/update`, `items.*`; suppliers: see Achats A-12 | COVERED (customers) | — | — | no | no |
| C-18 | C-11 "Remettre en brouillon", C-15 "Remettre en brouillon", C-31 "Écriture d'extourne", Dupliquer / Supprimer / Transformer en facture | un-post | none | STUB / drop | a posted invoice is immutable (`invoices_immutable` trigger): the only correction is the credit note | — | — | no |
| C-19 | C-25 Notes de frais | list, confirm, reject | none; `app.propose_expense`, `confirm_expense`, `reject_expense`, `cancel_expense` exist (`0034`, `0035`) | STUB | keep as stub (gaps file). If asked: `expenses.list/get` (expenses.view · read) and `expenses.confirm/reject/cancel` (stepUp y for confirm and cancel, `_once` y, **$ review stop**: they feed the VAT summary) | L | $ | wrappers if promoted |
| C-20 | C-26 / C-38 Comptes bancaires, rapprochement bancaire, C-65 sync | bank lines | `bank_balance_entries` (manual balance) only | STUB | stub; manual balance entry, if wanted, is `cash.set_bank_balance` (cash.edit · stepUp y · once n · **$**) over the existing `app.set_bank_balance` | S | $ | no |
| C-21 | C-37 Dates de verrouillage | accounting lock dates | `document_date_guards` is a per-series "last date" guard, not an accounting lock | STUB | stub; do not map the Odoo dialog onto it (different meaning). A real lock-date = its own plan | — | $ | if promoted |
| C-22 | C-30 … C-36 Pièces / Écritures / Transferts / Analytiques / Immobilisations / Rapprocher; C-40 … C-43, C-45 … C-48, C-52 … C-55 reports; C-62 … C-77 config lists except VAT rates; C-60 Paramètres | ledger | none (no ledger) | STUB / drop | stubs with the Odoo look, empty-state text. C-67 Taxes = `vat.rates` + `vat.save_rate` (V8-10). C-60 Paramètres reuses V8-6…V8-10 | — | — | only with a ledger plan |

### The one migration this step needs (proposal)

One file, next free number (**`0074`** per §7; check at branch cut), REVIEW STOP money:
1. `app.document_open(p_kind text, p_ids uuid[])` (read, STABLE, SECURITY DEFINER, pinned `search_path`, permission checked by the caller's wrapper like `_aging`) — rule copied from `_aging`, not rewritten.
2. `app.allocate_payment_once`, `app.release_allocation_once` (0047 pattern).
3. `app.create_invoice_once`, `app.create_invoice_from_delivery_notes_once` (V5-11).
4. Optional: `reason` on credit notes (V5-13), skip if stubbed.
Proof wanted by the reviewer: the existing aging suite unchanged; per-partner sum of `document_open` equals `receivables.aging.total_open` on a fixture with a credit note, a bounced cheque and a partial allocation; one Postgres 16 run from empty.

---

## List of ops for step A3, in build order

Grouped so no two writers touch the same file at once (all inside the single API lane). Part 1 needs no migration and can go first.

**Part 1 — no migration, no money write**
1. V9: PDF kinds `proforma`, `purchase_order`, `rfq`, amount-in-words helper (route + `api/src/pdf`, not registry ops).
2. V7: `orders.aggregate` + `salesperson`; `orders.lines_aggregate`; `order_lines.list`.
3. V5: `invoices.update`.
4. V8: `me.company` + `invoiceNumberFormat`, `isOwner`; `vat.save_rate`; `company.set_prices_include_vat`.
5. Achats reads: `purchase_orders.list` extension, `purchase_orders.get` extension, `purchase_orders.kpis`, `purchase_orders.aggregate`, `purchase_orders.calendar`, `items.purchase_history` (nice).
6. Achats / Comptabilité partners: `suppliers.get`, `suppliers.create`, `suppliers.update`.
7. Comptabilité read: `invoices.aggregate`.
8. Bills: `bills.propose`, `bills.update` (decision first: file required or not).

**Part 2 — the migration (money, REVIEW STOP)**
9. `0074`: `app.document_open`, the four `_once` wrappers (and optional credit-note reason).
10. Reads on top of it: `invoices.list` / `invoices.get` / `bills.list` / `bills.get` fields and filters, `receivables.open_items`, `payables.open_items`, `accounting.dashboard` (+ `cash.position`).
11. Money writes: `invoices.create` and `invoices.create_from_deliveries` with `clientEventId`; `payments.allocate`, `supplier_payments.allocate`, `payments.release_allocation`, `supplier_payments.release_allocation`; `payments.set_status` / `supplier_payments.set_status` widened.
12. Owner switches (REVIEW STOP, step-up): `company.set_invoicing_live`, `company.set_invoice_number_format`.

## What should be a stub, not an op

Aperçu portal, e-mail sending, acompte invoices, ventes incitatives, payment terms, sales teams / shipping modes / tags / attributes / product categories / payment providers, supplier price lists, relance levels and letters, expenses (until asked), bank lines and reconciliation, accounting lock dates, every ledger screen and ledger report, "Remettre en brouillon", "Déverrouiller" and "Marquer comme brouillon" on purchases, team weekly charts, Odoo's 91–120 / 120+ aging buckets.

## Top risks

1. **No per-document open amount** (C-2, C-10, C-14): Comptabilité's badges, "Montant dû", overdue filter and "Montants à régler" all depend on it, and it is an official figure. Build it once in the database from the aging rule, or the screens will disagree with the aging report.
2. **Invoice creation is not replay-safe** (V5-11): a double click or a retry on a slow network can make two drafts of the same order. Posting is protected by the state; creation is not.
3. **Vendor bills cannot be made by hand** (A-10): the database needs an uploaded file and nothing links a PO to a bill except receipt lines. Decide before the web builds "Créer une facture" / "Créer manuellement".
4. **Owner-only switches** (V8-8, V8-9) start legal numbering and printed numbers: step-up, owner check in the database, and the web needs an owner flag it does not have today.
5. **Stale gaps file**: `db/gaps/comptabilite.md` still says money ops "have no op yet"; update it so the web builder is not misled.

## Not checked

No test, build or SQL run. I did not open the web code to see which of these ops the screens already call, did not read each registry SQL body (only guards and the aggregate, PDF and accounting files), did not read `0055` to confirm that `set_status` passes `deposited` / `cancelled` through, and did not open the Odoo screenshots (the `.jpg` files are git-ignored): the catalogue text was taken as the truth.

## Ali's decision (2026-11-18)

**Supplier bill without a file: allowed.** A bill may be entered by hand with no scan/photo; it is marked "sans pièce", must be confirmed by the Checker, and the scan can be attached later. (`supplier_invoices.photo_path` becomes optional on hand-made bills; the "sans pièce" flag stays visible until a file is attached.)

---

## Verdict A3 (Fable, 2026-11-18)

Read: `git diff 0f242ca..feature/money-a3` (9fd55c2, 39c0e1d, d04c351): `0074`, `0075`, the registry and contract diffs, the titles of the three new test files, `db/gaps/comptabilite.md`; against `app._aging` (0035), the event helpers (0047), the text checks (0024), `tg_posted_immutable` (0025), `confirm_supplier_invoice` (0030), the payment row policies (0033), the file routes, and Drive's `0064` on `feature/drive-api` (b72b9d8). **I ran nothing** (the worktree has no `node_modules`). The builder reports Postgres 16.16 db 765/765, api 303/303, typecheck clean: taken as a claim, to be re-run after the fix below.

**Verdict: FIX FIRST (one line), then SHIP** once the Sonnet security read has no high finding.

### Does it match the audit: yes, for the money part
- `document_open`: the four CTEs are the text of `_aging` (compared side by side, plus the `p_ids` filter); `_aging` untouched; the per-partner equality test exists at five dates. Signature `(direction, ids, as_of)` instead of `(kind, ids)` and "no rows" instead of an error without the view codes: accepted, both better than the proposal.
- The four `_once` wrappers follow 0047 (permission, then event, then the original function). Allocate / release check the direction before acting. `set_status`: contract only, the 0055 wrapper already passed every status.
- Bill without a file = Ali's decision as written: flag derived (not stored), file set once, Checker approval tied to a hash of the exact content, backstop trigger on every confirm path. Confirm's own UPDATE touches only status / number / decided_*, so the hash at confirm is the stored content. Attaching a file gives no new read right (files are read through their own row policy).
- Owner switches: PIN in the contract, owner check in the database. Trial: writes refused by the read-only transaction (default deny), test present.
- Not built from the audit list (none blocks this merge): `invoices.update`, `invoices.aggregate`, `receivables/payables.open_items`, `accounting.dashboard`, `cash.position`, `suppliers.get/create/update`, `vat.save_rate`, `company.set_prices_include_vat`, credit-note reason, **and Part 1 items 2 and 5** (`orders.lines_aggregate`, `order_lines.list`, the `purchase_orders.*` reads, `items.purchase_history`): none of them is in the contract on this branch. Part 1 item 1 (PDF kinds) is a route, not checked here.

### FIX FIRST (before merge)
1. **`0074` must not rewrite the list of allowed `client_events` kinds.** Drive's `0064` rewrites the same list with its four kinds and without A3's five. From an empty database `0064` runs before `0074`, so `0074` as written removes Drive's kinds: every Drive write would fail the day Drive merges. In the other order (a database that already has `0074`) Drive's file removes A3's kinds. Fix: replace the two statements in `0074` by `ALTER TABLE public.client_events DROP CONSTRAINT IF EXISTS client_events_kind_check;` and add no list back. The table has no `app_user` right and is written only by `_event_end` from owner functions with a literal kind, and `_event_begin` already refuses a kind mismatch: the CHECK protects nothing. No test names the constraint (grep on `db/test`, `api/test`). Then one Postgres 16 run from empty (db + api).
2. Sonnet security read done, no high finding (the REVIEW STOP asks for both).

### Rulings on the builder's six points
1. **Checker cannot open the bill: do NOT give the Checker `purchases.view`.** It requires `purchase_prices.view`, and the plan's rule is "the Checker sees sale prices, not costs". Instead one narrow read, `checks.get { checkId }` (`text.check`): for a `supplier_invoice` check it returns the bill as it is now (supplier name, reference, dates, totals, lines), who asked, and `contentChanged` (current hash differs from the one asked). Nothing else of purchasing opens. Migration `0076`, step A3b.
2. **Self-approval: allowed for the owner, blocked for everybody else.** In `decide_text_check`, for subject `supplier_invoice` only: the caller is not the owner AND (asked the check OR proposed the bill) -> `forbidden_role`. The owner may approve his own bill (it is his money, and in many pilot companies he is the only one who reads); the two names stay in the row, and `bills.get` / `checks.get` answer `selfApproved` so the screen and the owner home can show it. With the template roles only the admin holds both rights today; the guard matters for custom roles and non-owner admins. Not a merge blocker (no screen calls it yet); must be in before the Comptabilité / Achats web steps. Ali may tighten it (question below).
3. **Merge rule for event kinds:** nobody lists kinds any more. `0074` drops the CHECK (fix 1); Drive's `0064` replaces its two statements by the same single `DROP CONSTRAINT IF EXISTS` line; no later migration, whatever its number, adds a list back. Kind names stay unique by convention: one line per kind in `db/README.md`.
4. **Open amounts on every list call: fine for the pilot, with one known limit.** The function reads all posted documents and all payments of the company each time, and the per-document sums scan the allocation set once per document (cost grows with documents x allocations; same shape as `_aging`). Not measured. I expect no problem up to a few thousand posted documents (an estimate, not a test); the Odoo history import can pass that on day one. Order of work: (a) A3b restates `_document_open_rows` with grouped joins (one pass; the same equality test proves it) and adds a timing test at 10 000 documents / 10 000 allocations, target under 300 ms; (b) only if that fails at 50 000: a stored open amount per document kept by the allocation / status triggers, its own REVIEW STOP. No index work before (a).
5. **What is needed when:**
   - Before **V5 À facturer** web: nothing more for lists, create, post, credit note. `invoices.update` is needed only for editing a draft's lines / dates: A3b part 1, may land while V5 is being built (the draft form ships read-only plus "Annuler" until then).
   - Before **Comptabilité** (W3): `checks.get`, the self-approval guard, the linear `document_open`, `accounting.dashboard` (with the cash position inside; no separate `cash.position`), `invoices.aggregate`. **`receivables.open_items` / `payables.open_items` are dropped:** `invoices.list` / `bills.list` with `unpaid` / `overdue` already give the rows; add `openCentimes` to their totals and group sums instead of two new ops.
   - Before **Achats** (W4): `suppliers.get / create / update` and the `purchase_orders.*` reads of Part 1 item 5.
   - Can wait: credit-note reason (stub), `vat.save_rate` and `company.set_prices_include_vat` (V8), expenses, bank, ledger screens.
6. **Migration numbers:** `0074` and `0075` taken. **Next free: `0076`** (A3b). Reserved list `0062`-`0073` unchanged. The lead updates the "Next free migration" line in `STATUS.md` and in §7 of the plan (not touched here).

### Smaller notes (no action before merge)
- A bill with any file needs no Checker: a clerk with `purchases.manage` can attach an unrelated photo to skip the check. Same trust as every bill with a file today; confirm still needs `purchases.post` + PIN. Accepted; the Checker list / owner home should show the file next to the bill.
- `release_allocation` answers an id where the audit said `Ok`; `DocumentPayment` carries number / year, not a display number. Accepted.
- Missing test to add in A3b: two parallel `invoices.create` with the same event on Postgres 16 (the advisory lock is there; no test in the new files exercises it in parallel, by their titles).

### Brief A3b (API lane, branch from `feature/plan-4b-web` after A3 merges; migration `0076`; REVIEW STOP money)
- Goal: close what Comptabilité and V5 still miss.
- Part 1, no migration: `invoices.update` (sales.manage, no PIN, draft only else `already_decided`, wraps `app.update_invoice`; test that it cannot invoice more than the order's to-invoice quantity); `suppliers.get / create / update`; `invoices.aggregate` (shape of `orders.aggregate`, credit notes negative).
- Part 2, `0076`: `checks.get`; the self-approval guard + `selfApproved`; `_document_open_rows` with grouped joins + timing test; `openCentimes` in the totals and group sums of `invoices.list` / `bills.list`; `accounting.dashboard` (sections only for what the caller may see; unpaid / overdue from `document_open`).
- Done when: aging suite unchanged; equality test `document_open` = aging still green; non-owner self-approval -> 403, owner -> ok and flagged; Checker opens the bill through `checks.get` and no purchasing list; Postgres 16 from empty, db + api, output shown; gaps file updated.
- Rules: no kind list on `client_events`; no change to `_aging`; one writer on `db/migrations`.

### Web brief V5 À facturer (web lane, after A3 is merged)
- Screens: V-08 / V-05 "Commandes à facturer" (`orders.list` filter `to_invoice`), deliveries "À facturer", V-03 "Créer une facture" (Facture normale only; the two Acompte options disabled, "Bientôt"), V-01 "Créer des factures" on a selection, the draft invoice form C-11 (read, Confirmer, Annuler, Avoir), the order's Livré / Facturé columns and smart buttons.
- Ops: `invoices.create` and `invoices.create_from_deliveries` now need `clientEventId`: **one id per click, made when the dialog opens, reused on retry**; for a selection, one id per order kept for the whole loop, and a per-order result list (made / refused with the reason). `invoices.post` (PIN) with its `not_live` and `check_required` answers shown as plain messages; `invoices.request_check`; `invoices.cancel_draft`; `credit_notes.create / post`.
- Show `paymentState`, `openCentimes`, `overdueDays` on the invoice row and form; they are null without `payments.view`: draw nothing, never 0.
- Draft lines are read-only until `invoices.update` exists (A3b part 1); V-09 Ventes incitatives = empty state; payment terms = typed due date; credit-note reason field stubbed.
- Done when: gates 1-3 on the copied screens; e2e: order -> invoice draft -> double click makes one draft -> post -> order shows Facturé; a role without `payments.view` sees no payment figures; QA by a different agent (money screen = security check).

### For Ali
- Self-approval: the owner may approve his own bill without a file (flagged on screen); nobody else may approve a bill they entered. Say so if you want the owner blocked too (then a company where the owner is the only reader cannot enter a bill without a scan).
- No new cost, no new service, no install.

## Verdict A3b (Fable, 2026-11-18)

Read: `git diff 21a53af..feature/money-a3b` (edb5bb6, f519cd5, 79ef4c4, 2c4fe96): `0076` in full, the registry diffs (accounting, analysis, invoicing, partners, sales), the files-route hook, the test titles; against `_document_open_rows` of `0074`, `create_invoice` / `update_invoice` (0029 / 0031), `decide_text_check` (0024), `save_unit` (0039). **I ran nothing.** The builder reports PG16.16 from empty db 814/814, api 345/345, typecheck clean: a claim, not re-run here.

**Verdict: SHIP**, once the Sonnet security read has no high finding (REVIEW STOP money asks for both). No FIX FIRST.

### Does it match Brief A3b: yes, except the Achats reads
- One-pass `_document_open_rows`: compared clause by clause with the 0074 text. Same documents, same credit notes, same live allocations, same "status that day", payments without a history row still left out, direction still checked. `_aging` untouched.
- Self-approval guard: only for `supplier_invoice`, asked OR proposed, owner let through by one switch function that `app_user` cannot call. The rest of `decide_text_check` is the 0024 text.
- `checks.get`: `text.check` only, company wall, the bill's own figures and nothing else of purchasing. A Checker can open any check id of his company, decided ones too (so any bill that once had a check): accepted.
- `invoices.update` -> `update_invoice_draft`: ceiling checked after the write, the error rolls the write back. `save_unit`: only the error name changed.
- Lists: one `document_open` call per list; sums are null (not 0) without the payment view code.

### Rulings on the seven points
1. **Over-invoice guard on create: add it now, migration `0077`, before V5 web merges. Not a blocker for merging A3b.** Reason: today two separate clicks (two event ids) make two drafts for the same order, and `update_invoice_draft` then refuses every line edit on either of them, even a reduction. Build: move the ceiling query into one helper `app._invoice_over_order(invoice_id)`; call it at the end of `create_invoice`, in `update_invoice_draft`, and in the post function (the last gate: a delivery note may be cancelled after the draft was made, and two drafts edited at the same moment each pass alone). `create_invoice_from_delivery_notes` already has its own `document_linked` guard: leave it. This makes "invoice an item line of an order before it is delivered" impossible (a free line without the order link still works): question for Ali below. If existing tests invoice undelivered order lines, the builder lists them, he does not loosen the guard.
2. **`duplicate_unit`: OK.** No web code reads `code_taken` for units (grep on `web/src`, `web/e2e`: nothing). `code_taken` stays for items, folders, tags.
3. **Timing test without the old function: enough.** The 10k test checks exact figures to the centime, and the small fixture keeps the equality with aging at five dates (bounced, released, credit notes). Known hole: the 10k data is uniform (no bounced, no released, no pending); it proves speed, the small fixture proves the rules.
4. **ANALYZE in the Odoo importer: yes.** One `ANALYZE` on the tables it loaded as its last step (run by the role that owns them). Nothing in the app or the migrations; autovacuum does it later anyway, the importer just removes the slow first minutes.
5. **Open amounts over all candidate rows: OK at pilot size.** ~150 ms at 10 000 on PG16 by the builder's figure. Same limit and same next step as Verdict A3 ruling 4(b): stored open amount per document if 50 000 fails, its own REVIEW STOP. No index work now.
6. **Achats reads: yes, separate Brief A3c, before W4 Achats.** No migration, no money write, no REVIEW STOP (Sonnet QA is enough; they read purchase prices, so a role test is required).
7. **Owner self-approval: kept allowed and flagged.** Unchanged from Verdict A3 ruling 2; one function to flip if Ali says no.

### Smaller notes (no action before merge)
- `accounting.dashboard` calls `document_open('out')` twice (unpaid, overdue): merge into one sub-select when the screen is built.
- Dashboard and list `unpaid.centimes` sum every open amount, the count only those above 0: an over-credited document (negative open) lowers the sum. Decide with the Comptabilité screen (sum only the positive ones is my pick).
- `app.update_invoice` (no ceiling) is still granted to `app_user`; no op calls it any more. Revoke the grant in `0077`.

### Brief A3b-fix (API lane, migration `0077`, REVIEW STOP money, small)
- Goal: one over-invoice rule for create, update and post.
- Do: helper `app._invoice_over_order`; call in `create_invoice`, `update_invoice_draft`, the invoice post function; revoke `app.update_invoice` from `app_user`.
- Done when: second `invoices.create` on a fully invoiced order -> `over_invoiced`, no draft left; a draft that is over can be reduced back under the ceiling; post refuses a draft that went over after a delivery note was cancelled; the parallel same-event test still gives one draft; PG16 from empty, output shown.
- Rules: no change to `_aging`, `document_open`, `create_invoice_from_delivery_notes`.

### Brief A3c: Achats reads (API lane, after A3b merges; no migration; before W4 Achats)
- Goal: the reads rows A-2 to A-6 and A-14 of the Achats table above.
- Ops (all `purchases.view`, read): `purchase_orders.list` extension (`buyerName`, `receiptStatus`, `billingStatus`, `htCentimes`; filters `mine`, `to_receive`, `to_bill`); `purchase_orders.get` extension (`createdByName`, the two statuses, `receipts[]`, `bills[]` through receipt lines, per line `itemName`, `receivedQty`, `billedQty`); `purchase_orders.kpis`; `purchase_orders.aggregate` (shape of `orders.aggregate`, 2000-cell cap, `truncated`); `purchase_orders.calendar` (shape of `orders.calendar`: 92 days, 500 rows); `items.purchase_history` (limit 20, last).
- Rules: every sum, average and status computed in SQL; statuses from `po_remaining` / `receipt_line_open_qty`, one grouped query per page (never one per row); "late" on the Africa/Casablanca day; the aggregate uses the same filters as the list so cells equal the list totals; if any op turns out to need a migration, stop and say so (next free after `0077`).
- Done when: list totals = aggregate totals on one fixture; statuses right for nothing / partial / full received and billed; a role without `purchases.view` (ventes, checker) -> 403 on all six; another company sees nothing; contract tests; PG16 from empty, output shown; `db/gaps` for Achats updated.

### For Ali
- May a customer be invoiced for goods before they are delivered? Today the screen says no ("to invoice" = delivered) but the server lets it through. `0077` closes it. If you want invoice-before-delivery, say so before `0077` is built (it then becomes a per-company switch).
- Owner approving his own bill without a file: still allowed and shown on screen. Say so if you want it blocked.
- No new cost, no new service, no install.

## Ali's decisions (2026-11-18, continued)

- **Invoicing before delivery: like Odoo, per product** (invoice policy `order` = "Quantités commandées" / `delivery` = "Quantités livrées"; default `order`). Built as 0077.
- **Owner self-approval of a bill without a file: allowed and flagged** ("auto-approuvé · sans pièce scannée").

## Verdict 0077 (Fable, 2026-11-18)

Read: `git diff 2c4fe96..feature/invoice-policy-0077` (0f6728d, 16a28ad, d0ad8a0, 9e993bf): `0077` in full, the `sales.ts` / `invoicing.ts` registry and contract diffs, `_post_delivery_note` (0028, `over_delivered`), `deliveries.get` `toInvoice`, the web `factures.logic.ts` on `feature/plan-4b-web`. **I ran nothing.** The builder reports PG16.16 from empty db 830/830, api 353/353, contract 22/22: a claim, not re-run here.

**Verdict: FIX FIRST (one point, small), then SHIP** once the Sonnet security read has no high finding.

### Does it match Brief A3b-fix + Ali's decision: yes, except what posting does to stock
- Column, default `order`, check, audit on change, `save_item` key: as decided.
- `app.order_line_invoicing` is the one rule for the reads and the ceiling. `_invoice_over_order` locks the order lines (id order) and then sums: two drafts at the same moment cannot both pass.
- Ceiling at create / from notes / update / post; `app.update_invoice` revoked. Bodies otherwise the 0029 / 0035 / 0076 text.
- Not as decided: Ali said "invoice before delivery, like Odoo". In `post_invoice` an item line that names an order line and no delivery note line still makes and posts a delivery note (test "posting delivers the goods with the invoice"). So today "invoice before delivery" takes the goods out of stock on the invoice day, needs a location (the web sends none -> `delivery_required`, the draft cannot be posted from the screen), and for a `delivery` item partly delivered it ships a second time what already left.

### FIX FIRST (before merge, edit `0077` in place: it is applied nowhere)
1. **An invoice line that names an order line never moves stock at post.** In `post_invoice` the "goods delivered with the invoice" loop takes only item lines with no delivery note line AND no order line (the counter sale, unchanged: location required). Order goods leave by a delivery note only. Tests: `order` item 4 ordered, invoice 3, post without location -> posted, delivered stays 0, stock unchanged, a later note for 4 passes; `delivery` item 5 of 10 delivered, invoice 5 by order line, post -> no second note, stock unchanged; counter sale (no order line) still needs a location and ships. The builder lists every existing test that relied on shipping an order line at post and rewrites it to deliver by a note first; he does not keep the old path behind a flag.

### Before the web change below merges (same pass or `0078`, API lane, REVIEW STOP money)
2. **Cancelling a posted delivery note**: refused (`document_linked`) when it would leave an order line of a `delivery` item with posted invoices minus posted credit notes above what stays delivered. (Drafts are caught at post, as ruled in A3b.)
3. **`deliveries.list` / `deliveries.get` `toInvoice`** (doubt 5): true only when the note is posted, none of its lines is on a live invoice, and at least one line has no order line or an order line with `to_invoice > 0` (`app.order_line_invoicing`). Else every note of an order invoiced by its lines stays "à facturer" for ever and each click ends in `over_invoiced`.

### Rulings on the eight doubts
1. **Stock at post: see FIX FIRST 1. Blocks merge.** Not "refuse order-line invoicing of `delivery` items": the ceiling already limits them to the delivered quantity, so with no stock move at post there is nothing left to refuse, and the web gets one path for both policies.
2. **Closed order = delivered for every item line: keep.** The rest will never be delivered, so it must not be billed. Known hole, no action now: an `order` item fully invoiced then closed half delivered shows nothing (a credit note is due); flag it on the order screen later.
3. **Existing items all `order`: OK, no migration.** It is Ali's default and Odoo's. Imported items get Odoo's own value through the importer (8). Not checked: whether any real database already holds items; invoicing is not live, so no posted figure changes.
4. **Audit on change only: OK.** The first change logs the old value, so the starting policy is never lost.
5. **`toInvoice` ignores the policy: fix, point 3 above.** Not a merge blocker (the click is refused safely), a blocker for the web change.
6. **Credit-note returns do not lower delivered: follow-up `0078`, not a blocker.** Today a `delivery` item returned and credited shows "à facturer" again and may be invoiced again without the goods. Build: delivered in `app.order_line_invoicing` = posted notes minus posted credit-note lines with `return_to`; decide there whether the returned quantity may be delivered again (`over_delivered`).
7. **Ceiling also in `create_invoice_from_delivery_notes`: OK, my "leave it alone" is withdrawn.** With `order` items an order line can be invoiced without any note; `document_linked` cannot see that, the ceiling can.
8. **Odoo importer reads `invoice_policy`: follow-up on `feature/odoo-import`**, before the first real import (map `order` / `delivery`; anything else -> `order` and listed in the import report).

### Smaller notes (no action before merge)
- `invoiced` counts drafts: one forgotten draft blocks the order line. The `over_invoiced` message on screen must say "un brouillon existe déjà" and link to it.
- `orders.list` status `fully_invoiced` needs invoiced >= ordered: a closed order billed for its delivered part stays "nothing to invoice", never "Facturé". Decide with the screen.
- An invoice with an order in the header but a free item line (no order line) still ships at post and is not counted as delivered on the order: unchanged from 0029.

### Web brief V5-fix "Créer les factures" (web lane, `feature/plan-4b-web`, after `0077` + points 2-3 are merged)
- Goal: an order is invoiced by its lines, like Odoo: one draft per order, delivered or not.
- Do: `planOrder` reads `orders.get` only (no `deliveries.get` calls); lines = every order line with `toInvoiceLineQty > 0` -> `invoices.create` `{ customerId, salesOrderId, lines: [{ itemId, description, unitId, qty: toInvoiceLineQty, unitPriceCentimes, vatRateBp, salesOrderLineId: orderLineId }] }`, same `clientEventId` rules (made on open, reused on retry, body fixed once built). No line left -> `nothing`. Drop the `services` refusal (service lines now have `orderLineId`). New refusal `over` for `over_invoiced` ("déjà facturé ou brouillon existant", link to the order's invoices). Post stays `deliverLocationId: null`.
- Keep: "Bons de livraison à facturer" on `invoices.create_from_deliveries`, unchanged.
- Order form: per line show "Facturé sur commande / sur livraison" from `invoicePolicy` only if the Odoo replica shows it; else nothing.
- Done when: unit + e2e: an `order` item not delivered -> one draft with the ordered quantity, posts without a location; a `delivery` item not delivered -> `nothing`; half delivered -> draft for the delivered half; second click on a fully drafted order -> `over` and no second draft; double click -> one draft; mixed order (service + `order` + `delivery`) -> one draft; replica gates 1-3 re-run, baselines updated only where the dialog text changed.
- Rules: no quantity or amount computed in the browser (quantities and prices copied from `orders.get`); fixtures typed from the contract.
- [x] **Built 2026-11-18** on `feature/plan-4b-web` (not merged): planOrder on `orders.get` only -> one `invoices.create` per order, refusal `over` (+ "Voir les factures"), `services` dropped, post `deliverLocationId: null`; deliveries path unchanged. Order form per-line policy: not added (the V-03 replica shows no such column). Also: product form "Politique de facturation" (catalog.edit), Avoir wired (`credit_notes.create` by `lineId`, `credit_notes.post`). See STATUS.

### For Ali
- With "like Odoo", confirming an invoice no longer takes the goods out of stock: stock moves only on the delivery note. A counter sale without an order still does both in one step. Say so if you want "invoice + deliver in one click" on an order too (it would be a button that posts the note first).
- Imported products will take the policy they have in your Odoo; new ones start on "Quantités commandées".
- No new cost, no new service, no install.
