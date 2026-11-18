# Wholesale / distribution layer — design and build order

*Date: 2026-11-18 · Author: Fable (architect) · Status: **proposed, waiting for Ali** · Nothing was built or run for this plan; code, migrations and catalogue were read only. Legal points were looked up on public pages today; each one says how far it was checked.*

Ali's decision (2026-11-18): the pilot targets three kinds of company — construction (with fit-out), workshops, and **distributors / wholesalers**. This file is the third one's plan. Build order and pilot gate: `2026-11-18-plan-new-apps.md` §7.

## For Ali — 10 lines

1. **No new engine and no new app tile.** A wholesaler works in Ventes, Inventaire, Comptabilité and Achats. This plan adds what those four miss. Much is already in the database: units with conversions (carton = 12), lots with expiry and "oldest first", several depots, a truck as a stock place, transfers, cheques and LCN with their states, returns after invoice, invoice from several BLs.
2. **Price lists:** tarifs (gros, demi-gros, détail…), one per customer, prices by quantity ("from 10 cartons"), special price for one customer, discount % on a line. The price on a document is still the one a person accepted; the list only proposes.
3. **Credit:** a ceiling per customer and a maximum number of days late. Above it the order is **blocked**; only you (or who you name) release it, with the PIN. Cheques not yet cleared count as "still owed".
4. **Cheques and traites:** one screen "Portefeuille" — what to deposit this week, what bounced; a deposit slip for the bank; a statement per customer to chase payment.
5. **Reps:** each rep sees only his customers, takes orders on his phone in the browser. **It needs a connection for now**: the offline queue on the phone is planned, not built (the server side that makes a re-sent order safe is built).
6. **Returns before the invoice** ("bon de retour") — today a return needs an invoice first; wholesalers who invoice monthly need this one.
7. **Barcodes:** a code per product and per carton. A cheap USB / Bluetooth scanner works with no extra software; the phone camera where the browser allows it.
8. **Delivery rounds and the driver's phone** (stops, delivered / refused, photo of the signed BL, cash and cheques collected, cash check at the end of the round) are designed here but proposed **after the pilot starts**. From day one the signed BL can be photographed and attached to the BL (Drive, already planned).
9. **Cost now: zero.** No new service, no new library. Optional later: scanners (hardware, the customer's), a barcode-reading library if the phone camera path is wanted on iPhones.
10. **Law:** I rely on nothing unverified. Payment-delay law 69-21 and the cash rules are shown as **warnings with "voir le comptable"**, never as computed amounts. Food traceability (ONSSA) is covered by the lots already built, if your wholesaler sells food.

---

## 1. What exists today (checked in the repo, 2026-11-18)

| Need | Exists | Where |
|---|---|---|
| Units and packaging conversions per item (carton, pack, palette -> base unit), quantity in the line's unit + base quantity on every sales line | yes | `0005_catalog.sql` (`item_unit_conversions`, `app.to_base_qty`), `0028` lines (`unit_id`, `qty`, `qty_base`) |
| Sale price per item (per base unit, HT / TTC safe), web pre-fill only | yes | `0061` (`item_sale_prices`); V6 ruling: "price lists per customer" left out |
| Price list, customer group, quantity break, line discount | **no** (no table; no discount column on any line) | — |
| Barcode on item or packaging | **no** | — |
| Lots with expiry, FEFO proposal at delivery, lot at receipt | yes | `0005` (`batches`, `items.tracks_batches`), `0006` (`app.suggest_batches`), `0022`, `0025`; ops `batches.list`, `batches.suggest` |
| Expiry alert list, trace "this lot went to whom", refusal to deliver an expired lot | **no** (builder checks the last point) | — |
| Several depots, vehicle and damaged locations, one-step transfer, scrap, count | yes | `app.location_kind` = `warehouse` / `vehicle` / `damaged`; `stock.transfer`, `stock.scrap`, `transfers.list`, `locations.save` |
| Minimum stock per depot, transfer in two steps (in transit) | **no** (`items.min_qty_base` is one figure for the company) | — |
| Delivery note with its own stock location, post / cancel, invoice from several notes, invoice policy per product | yes | `0028`, `0029`, `0077`; `deliveries.*`, `invoices.create_from_deliveries` |
| Round, stop, driver proof, cash handover | **no** (named in the design doc §6.10 / §8 only) | — |
| Customer payment terms in days | yes | `customers.payment_terms_days` (`0024`) |
| Credit limit, blocking, release | **no** | — |
| Payments: cash / cheque / transfer / LCN; instrument number, bank, drawer, due date, photo; states recorded -> deposited -> cleared / bounced / cancelled; aging with "waiting at the bank" apart | yes | `0033`, `0055`, `0074`; `payments.record | set_status | allocate`, `receivables.aging` |
| List of instruments by due date as an op, bank deposit slip, customer statement | **no** (`app.instruments_due` exists in the DB, no op) | — |
| Salesperson | only `created_by` on quotes / orders; no customer portfolio, no "own rows" rule; templates `rep` and `driver` exist and hold almost nothing | `db/src/permissions.ts` |
| Return after invoice (credit note with stock back / damaged) | yes | `0029` (`return_to`), `credit_notes.create | post` |
| Return before invoice, return to supplier | **no** (supplier side: builder checks `0026`) | — |
| Replay-safe writes (same client event id = same result) | yes, server side | `0047`, `0052`, `0054` (`client_events`) |
| Phone app, offline outbox | **not built** (`web/src/api/client.ts` says the outbox "slots in here later"; plan 4b P1 / P2) | — |
| Catalogue | Ventes V- (quote lines show "Qté de conditionnements · Conditionnement", product form "Code-barres" + Conditionnement table, V-14 Vendeurs, V-21 Équipes, V-22 Modes d'expédition), Inventaire I- (I-11 with "Retourner", I-15, I-41, I-51 / I-52, I-55 Conditionnements), Code-barres CB-01 / CB-10, Comptabilité C-14 aging, C-16 / C-62 relances | `replica/odoo-catalogue/` |
| **Not in the catalogue** (feature off in the reference, or never opened) | price lists ("Listes de prix" and "Remises" unticked), credit limit ("Limite de crédit" unticked), lots / serials (off), batch transfers (off), the barcode scan screen (never opened: it validates), the "Retourner" dialog | same |
| Migrations | built to `0077` (+ `0063`, `0064`); reserved to `0086`; **next free `0087`** | plan-new-apps §2 |

## 2. Decisions

**G-1. No "Distribution" app.** Everything lands in the copied apps; Mosaid-only screens carry "M-" ids inside them. One company setting turns the wholesale pack on (as the construction pack), so a workshop never sees rounds or the portfolio.

**G-2. The net unit price stays the only number the money functions read.** Lines gain two display columns: `list_price_centimes` and `discount_bp`. Rule checked in the database: net = list × (1 − discount), rounded as today. Totals, VAT, invoices, credit notes: not one function restated. The invoice PDF prints "Prix · Remise % · Net" from the order line it comes from (`salesOrderLineId` exists).

**G-3. The price list proposes; a person accepts** (V6 ruling kept: the server never fills a missing price, a document keeps the price it was written with). One read op gives, for a customer + item + unit + quantity + date: price, rule used, list price. The line stores what was accepted. A line sold under the list's price beyond the rep's allowed discount is refused for the rep and allowed for `sales.manage` (shown in orange to the owner).

**G-4. Packaging = the unit conversions we have.** A carton price is the base price × the factor unless a rule names that unit. No second "conditionnement" table. Odoo's two columns (Qté de conditionnements, Conditionnement) are drawn from the line's unit and quantity.

**G-5. Credit is checked on the server at two moments, by triggers, not by restating long functions** (precedent: orders born locked, `0059`): when an order is born (quote confirmed) and when a delivery note is posted. Exposure = open invoices + cheques / LCN not cleared + delivered and not invoiced + open orders not delivered. Over the ceiling or over the days late -> the order is born `blocked`; a blocked order's notes cannot be posted (`credit_blocked`). Release = one op, PIN, new code `credit.override`, one audit line with the figures seen. No ceiling typed = no check (today's behaviour for every existing company).

**G-6. A bounced cheque puts the customer on hold** (`credit_hold`, lifted by `credit.override`). It never deletes or reverses anything by itself.

**G-7. Post-dated cheques: we store a "date d'encaissement convenue", nothing more.** Whether a post-dated or "guarantee" cheque is lawful was **not verified**; the screen does not use the word "garantie" and the lawyer is asked (§3).

**G-8. A rep is a member with a portfolio.** `customers.salesperson_user_id`; quotes and orders carry `salesperson_user_id` (default: the customer's, else the author). New code `sales.own`: read and draft quotes **for his customers only**, see their balance and credit state as green / orange / red, never a cost. He does not confirm; the office (or the automatic rule of G-9) does. This is a new row rule: REVIEW STOP.

**G-9. Rep orders: drafts that the office confirms.** Design §7.2 holds: the phone drafts, the server numbers and re-checks price, credit and stock at confirmation. v1 = the web page at phone width, **online**. The offline outbox is the phone plan (P2), after the pilot starts; nothing here blocks it because every draft already carries a client event id.

**G-10. Return before invoice = its own small document ("bon de retour", BR-)** tied to a posted delivery note: stock comes back (or goes to damaged), the delivered quantity of the order line goes down, so "to invoice" goes down by the one rule of `0077` (`app.order_line_invoicing`). After the invoice, the existing credit note path stays the only one. Touches stock and the invoiceable quantity: REVIEW STOP.

**G-11. Rounds are built on what exists:** loading = `stock.transfer` depot -> vehicle; the round's delivery notes are posted **from the vehicle** (the note already carries its location); unloading = transfer back; a refusal at the door = full cancel of the note (exists) or a bon de retour (G-10). The driver's money is a **draft** ("encaissement à confirmer") until the office confirms the handover, which is the existing `payments.record` with PIN. No new stock or money path.

**G-12. Barcodes: keyboard scanner first.** A USB / Bluetooth scanner types the code and Enter: one focused input, no library, any browser. Camera: the browser's own BarcodeDetector where it exists (support per browser **to check on MDN at build**; I did not verify it today); a library only with Ali's OK.

**G-13. Lots are optional per item (built).** Added only: expiring list, expired lot refused at delivery, trace of a lot (from which supplier receipt, to which customers' notes), lot printed on the BL. In the pilot gate only if the wholesaler sells dated goods.

**G-14. Commissions = a report, not pay.** Per rep and period: invoiced HT and **collected** HT (cleared payments only) × his rate. Nothing is posted; payroll is another phase.

**G-15. Not in this plan:** POS / till app, routes optimisation and maps, carrier connectors, EDI, loyalty, end-of-year rebates (RFA), consignment, e-commerce, supplier price lists (A-31 stays a stub), AI reading of handwritten orders (it becomes an inbox class once S1 exists and its measured test passes — the design's differentiator, own slice later).

**G-16. Rules that do not change:** screens are view definitions; writes only through registry ops; costs and margins behind `costs.view`; money and stock writes keep PIN + Checker; French strings through the catalogue; real customer data outside git; no figure of law in code.

## 3. Rules looked up today — what is checked and what is not

**Read on an official page:**
- **Loi 69-21 (payment delays), DGI notice of 21/03/2025 on the Ministry of Finance site:** companies with turnover above 10 and up to 50 million DH declare **once a year** (the 2024 declaration before 1 April 2025, fine paid with it), for invoices issued from 1 January 2024 and not paid in time; above 50 million DH the declaration is **quarterly**, before the end of the month after the quarter, and from 1 January 2025 covers every invoice including those of 10 000 DH or less; "no late invoice" does not remove the duty to declare; filed on SIMPL-Délais de paiement. The page gives **no rate**. https://www.finances.gov.ma/fr/Pages/detail-actualite.aspx?fiche=7218 · list of texts: https://www.finances.gov.ma/fr/Pages/textes-juridiques.aspx

**Official, seen as a search extract only (page or PDF text not opened) — [Verify]:**
- DGI SIMPL guide: 60 days when nothing is agreed, up to 120 days by agreement. The PDF could not be read here. https://www.tax.gov.ma/wps/wcm/connect/ed4fcb09-def8-4b5f-b260-7e40e0e1ceff/Guide+SIMPL_D%C3%A9lais+de+paiement.pdf?MOD=AJPERES
- Food traceability: loi 28-07 art. 12 (traceability at every stage of the chain); décret 2-10-473 art. 75 (be able to identify direct suppliers and professional customers); storage and distribution sites need a sanitary authorisation or approval. PDFs not readable here. https://www.onssa.gov.ma/wp-content/uploads/2021/11/LOI.28-07.FR.pdf · https://www.onssa.gov.ma/wp-content/uploads/2021/11/DEC.2-10-473.FR.pdf

**Secondary sources only — [Verify with the accountant before any figure is shown]:**
- 69-21: who is outside the law (turnover of 2 million DH or less), the date for the 2–10 million group, the fine (sources disagree: Bank Al-Maghrib key rate for the first month + 0,85 % per further month, or other wordings; flat fines quoted from 125 000 to 250 000 DH), a 180-day sector exception. https://medias24.com/2024/12/27/loi-sur-les-delais-de-paiement-quelle-dates-retenir-pour-eviter-les-penalites/ · https://upsilon-consulting.com/loi-69-21-delais-paiement/ · https://fr.hespress.com/414120-414120.html
- Cash: CGI art. 193, fine of 6 % of the sale on the **seller** when a sale of 20 000 DH or more is paid in cash. https://fnh.ma/article/actualite-economique/fisc-au-dela-de-20-000-dh-le-paiement-par-cash-n-est-plus-tolere
- Stamp duty on a cash receipt: 0,25 % (one guide's table). https://wafir.ma/fr/impots-fiscalite/droits-timbre

**Not verified at all (from memory or not found today):** the cash ceiling per day / month and supplier for a deductible expense (CGI art. 11); whether a discount must be printed on the invoice (CGI art. 145) and how a free unit ("12 + 1 gratuit") is invoiced and taxed; VAT timing on a cheque or LCN (encaissement regime); whether a post-dated or guarantee cheque is lawful, and the bounced-cheque procedure; LCN form and discounting at the bank; any transport document that must travel with the goods; how long traceability records are kept; lot and date rules for cosmetics or medicines (other regulators); CNDP view on a customer's signature, shop-front photo and GPS point; the rule on selling under cost or on different prices for similar customers (loi 104-12); e-invoicing timetable.

**Consequence for the design:** payment terms above 120 days raise a warning on the customer form, not a refusal. A cash receipt of 20 000 DH or more shows the art. 193 warning with its source and "voir le comptable"; no fine and no stamp duty is computed. For our **purchases**, a read op lists supplier bills paid or still unpaid after 60 / 120 days from the invoice date (the days are two company settings, the Checker ticks them); it is a list for the accountant, not a declaration file. Lots, expiry and the trace read op are the whole of what we offer for ONSSA.

## 4. Data model and migrations

Numbers follow the reserved maximum (`0086`). Nothing reserved is moved.

| No. | File | Slice | Review |
|---|---|---|---|
| 0087 | `wholesale_enum_values` (chatter types `price_list`, `delivery_return`, `delivery_round`, `bank_deposit`) | G1 | normal |
| 0088 | `item_barcodes_and_packaging` | G1 | normal |
| 0089 | `price_lists` | G2 | **REVIEW STOP** (sale documents, price visibility) |
| 0090 | `customer_credit` | G3 | **REVIEW STOP (money)** |
| 0091 | `sales_reps` | G4 | **REVIEW STOP** (new row rule, phone writes) |
| 0092 | `instrument_portfolio` | G5 | **REVIEW STOP (money)**, small |
| 0093 | `delivery_returns` | G6 | **REVIEW STOP** (stock + invoiceable quantity) |
| 0094 | `delivery_rounds` | G7 | **REVIEW STOP** (driver writes, proof files, cash handover) |
| 0095 | `batch_expiry_and_trace` | G8 | normal |
| 0096 | `commissions` | G9 | normal |

**Next free after this plan: `0097`.**

**Clash to plan for:** `0083_btp_estimates` (construction, reserved, after the pilot) restates the quote line functions. `0089` adds columns and a trigger on the same lines. `0083` will be cut after `0089` is merged, so by the lane rule it **takes the next free number when it is cut** and builds on `0089`. Marked in plan-new-apps §2. `0071` (invoice from a décompte) is not touched: this plan restates no invoice function (G-2).

**`0088_item_barcodes_and_packaging`**
- `item_barcodes` (company, item, unit null = base unit, code text, unique per company; several codes per item allowed). Written through `items.save` keys (`catalog.edit`).
- `item_unit_conversions` gains `for_sale` / `for_purchase` (default true) and `label` null ("Carton de 12"); `items` gains `weight_grams` null (truck load total, shown only).
- Read: `app.find_item_by_code(code)` -> item, unit, factor.

**`0089_price_lists`**
- `price_lists` (id, company, name, active, is_default, prices_include_vat copied at creation as `0061` does, valid from / to null).
- `price_list_rules` (list, item null, item category text null — only if a category table exists by then, else item only; unit null, min quantity in that unit default 0, one of: fixed price centimes | discount bp off the item's base sale price; valid from / to null; position). Resolution order: item + unit + highest quantity reached > item > default; first match wins; no formula chains.
- `customers.price_list_id` null; `customer_item_prices` (customer, item, unit null, price, valid to null) = the exception that beats every list.
- `quote_lines` / `sales_order_lines` gain `list_price_centimes` null, `discount_bp` null (0–10000), `price_rule_id` null; trigger: when `discount_bp` is set, `unit_price_centimes` must equal the rounded net (else `invalid_event`). Order lines copy the three from the quote line.
- `companies.rep_max_discount_bp` (default 0).
- Functions: `app.price_for(customer, item, unit, qty, on date)` (needs `sale_prices.view`; answers in the company's current HT / TTC mode like `app.item_sale_price_now`), `app.price_list_preview(list)`.
- Rights: read with `sale_prices.view`; write with new `pricelists.manage`. Never sent to the shop phone.

**`0090_customer_credit`**
- `customers` gains `credit_limit_centimes` null, `max_overdue_days` null, `credit_hold` boolean, `credit_note_text` null. Written only through `customers.set_credit` (new `credit.manage`, PIN, audited); not a key of `customers.update`.
- `sales_orders.credit_state` (`ok` | `blocked` | `released`), `credit_released_by / at`, `credit_snapshot` (the figures at the decision).
- `app.customer_exposure(customer)` -> open invoices, pending instruments, delivered not invoiced, open orders, oldest overdue days, limit, state `green` | `orange` (above 80 %, a company setting) | `red`. Built on `app.document_open` (`0074` / `0076`); needs `payments.view`. A second function gives **only the colour** to holders of `sales.own` (no amount).
- Triggers: BEFORE INSERT on `sales_orders` sets `credit_state`; BEFORE UPDATE on `delivery_notes` to `posted` raises `credit_blocked` when the order is blocked or the customer is on hold. A counter sale paid in cash at once is not blocked (builder reads how the counter path posts, then writes the case).
- `app.release_order_credit(order)` (`credit.override`, PIN, replay-safe).
- `payments.set_status` to `bounced` sets `credit_hold` in the same transaction (one audit line).

**`0091_sales_reps`**
- `customers.salesperson_user_id` null; `quotes.salesperson_user_id`, `sales_orders.salesperson_user_id` (filled for existing rows from `created_by`).
- Code `sales.own` (requires `sale_prices.view`): the customer, quote, order and delivery read functions answer rows of his customers only; `quotes.create | update | send` allowed on them; nothing else. Template `rep` = `sales.own`, `chatter.post`. A draft from a rep carries `source = rep`, device time and server time.
- `delivery_zones` (name, position) + `customers.zone_id`, `customers.visit_note` (used by reps now, by rounds later).
- `orders.aggregate` gains the dimension `salesperson` (asked by V-14, listed missing in STATUS).

**`0092_instrument_portfolio`**
- `payments.due_date` is already nullable for cheques: shown as "date d'encaissement convenue".
- `bank_deposits` (id, company, number per year, bank text, deposited on, status `draft` | `done`, total) + `bank_deposit_lines` (payment). Marking a deposit done sets each payment `deposited` through the existing status function (PIN, one event id per slip).
- Read: `app.instruments_portfolio(filters)` (direction in / out, state, due this week / late / bounced, by customer), `app.customer_statement(customer, from, to)` (invoices, credit notes, payments, running balance; opening balance included).
- `app.late_supplier_bills(as of)` (§3; `supplier_payments.view`).

**`0093_delivery_returns`**
- `delivery_returns` (id, company, number BR per year at post, delivery note, customer, status `draft` | `posted` | `cancelled`, reason `refus` | `erreur` | `abime` | `perime` | `autre`, return date, location) + lines (delivery note line, quantity in its unit and base, `return_to` `stock` | `damaged`, batch null).
- Post: stock back by a `customer_return` movement at the cost the delivery left at (builder reads how `0029` values a credit-note return and uses the same rule); refused if the returned total would exceed delivered − already returned − already credited; refused once the line is fully invoiced (then: credit note).
- `app.order_line_invoicing` (`0077`) learns "delivered = posted notes − posted returns". Hand-checked case with both policies.

**`0094_delivery_rounds`**
- `delivery_rounds` (id, company, number, round date, vehicle location, driver user, helper employee null, status `preparee` | `chargee` | `en_route` | `rentree` | `cloturee`, loaded transfer ids, km start / end null).
- `round_stops` (round, position, customer, delivery note null, outcome null | `livre` | `partiel` | `refuse` | `absent`, outcome at device + server time, receiver name text, proof file id (kind `drive`, encrypted, linked to the note), signature file id null, note, GPS null — **off by default**).
- `round_collections` (stop, method cash / cheque / lcn, amount, instrument fields, photo, status `a_confirmer` | `confirme` | `rejete`, payment id once confirmed). **Not a payment** until the office confirms (G-11).
- `round_cash_checks` (round, expected cash = sum of drafts, counted cash typed by the office, difference, closed by, PIN).
- Functions: `app.round_load_list(round)` (items × quantities of its notes, by unit, total weight), `app.round_close(round)` (refused while a stop has no outcome, a collection waits, or the vehicle still holds stock).
- Codes: `rounds.manage` (office), `rounds.drive` (driver: his rounds of today only; amounts due per stop, no line prices, no other customer).

**`0095_batch_expiry_and_trace`**: `companies.expiry_alert_days` (default 30); `app.batches_expiring(days)`; `app.batch_trace(batch)`; delivery post refuses an expired batch (`batch_expired`) unless `stock.correct` holder overrides with a reason; BL PDF prints lot and date.

**`0096_commissions`**: `rep_commission_rates` (user, from date, bp on invoiced or on collected); `app.commission_report(from, to)` behind new `commissions.view` (owner template only).

## 5. Ops

`items.save` (keys `barcodes`, conversion `label` / flags, `weightGrams`), `items.find_by_code`.
`price_lists.list | get | save | archive | preview`, `price_list_rules.save | delete`, `customer_prices.list | save | delete`, `prices.for_line` (one or many lines in one call), `quotes.create | update` accept `listPriceCentimes`, `discountBp`.
`customers.set_credit`, `customers.exposure`, `customers.credit_colour`, `orders.release_credit`, `orders.list` filter `credit_blocked`.
`customers.set_salesperson`, `delivery_zones.list | save`, `rep.customers`, `rep.orders` (thin lists for the phone width).
`instruments.list`, `bank_deposits.list | get | save | done | pdf`, `customers.statement` (+ PDF), `bills.late_list`.
`delivery_returns.list | get | create | post | cancel` (+ PDF BR).
`rounds.list | get | save | add_notes | reorder | load | depart | return | close | load_list_pdf`, `round_stops.mine | set_outcome | add_proof`, `round_collections.draft | confirm | reject`, `rounds.cash_check`.
`batches.expiring | trace`. `commissions.rates_save | report`.

## 6. Permissions

| Code | Lets you | Phone role |
|---|---|---|
| `pricelists.manage` (needs `sale_prices.view`) | write lists, rules, customer prices, the rep discount cap | no |
| `credit.manage` (needs `payments.view`) | set ceiling, days, hold (PIN) | no |
| `credit.override` (needs `credit.manage`) | release a blocked order, lift a hold (PIN) | no |
| `sales.own` (needs `sale_prices.view`) | see own customers, draft quotes for them, see the credit colour | rep: yes |
| `rounds.manage` (needs `sales.view`, `stock.post`) | build, load, close rounds; confirm collections needs `payments.record` | no |
| `rounds.drive` | see own round, set outcomes, add proof, draft collections | driver: yes |
| `commissions.view` | the commission report | no |

Existing codes keep their meaning: `sales.manage` confirms orders and may go under the list price; `sales.post` + PIN posts notes and returns; `payments.record` + PIN records money and deposit slips; `stock.post` transfers; `costs.view` margins.
Templates: **rep** = `sales.own`, `chatter.post`. **driver** = `rounds.drive`, `expenses.draft`. **ventes** gains `pricelists.manage`. **finance** gains `credit.manage`. Owner holds `credit.override`, `commissions.view`. The Checker reads prices and credit, changes neither.

**Who confirms what**

| Step | Machine check | Checker | Owner / PIN |
|---|---|---|---|
| Price list rule | one rule per item + unit + quantity + period; price ≥ 0 | — | — (audited) |
| Line under the list price | discount ≤ rep cap for `sales.own` | — | `sales.manage` may exceed; shown to the owner |
| Credit ceiling | — | — | `credit.manage` + PIN |
| Blocked order | exposure recomputed at release | — | `credit.override` + PIN |
| Rep draft -> order | price, credit, stock re-checked on the server | first invoice per customer (existing) | office confirms |
| Bon de retour | ≤ delivered − returned − credited | — | `sales.post` + PIN |
| Deposit slip | each instrument `recorded`, same direction | — | `payments.record` + PIN |
| Driver's collection | amount > 0; cheque needs number + photo | — | office confirms = `payments.record` + PIN |
| Round close | every stop decided, vehicle empty, cash counted | — | `rounds.manage` + PIN when the cash differs |

## 7. Screens

Copied screens keep their catalogue id. "M-" = Mosaid-only, our own baselines. **Cataloguer first** where the reference has the screen but it was never captured (needs the trial sign-in and, for features that are off, Ali's OK to tick them on the trial account).

| Id | Screen | Build |
|---|---|---|
| V-03 / V-05 | Quote and order lines: columns **Qté de conditionnements · Conditionnement** (in the catalogue), **Remise %** (optional column, not captured), price proposed from the list, orange mark when under it; order form: red strip "Bloquée — crédit" + **Débloquer** (PIN) | copy + M- strip |
| V-11 / I-31 | Product form: **Code-barres** field, **Conditionnement** table (Conditionnement · Quantité contenue · Unité · Achats · Ventes), weight | copy (both in the catalogue) |
| I-55 | Conditionnements de produits list | copy |
| V-2x "Listes de prix" | List + form (rules table) under Ventes › Produits › Listes de prix | **cataloguer first** (feature off in the reference); else M-V-30 in the same look |
| V-07 / K-10 | Customer form, tab Ventes & Achats: **Vendeur**, Conditions de paiement, Liste de prix, zone; tab Comptabilité: **Limite de crédit** (in Odoo 17 behind a setting that is off: cataloguer first), jours de retard, En attente | copy + M- fields |
| M-V-31 | Customer credit card: exposure bar (factures · effets en attente · livré non facturé · commandes), colour, last payments | M- |
| V-14 | Analyse par vendeurs | copy (needs the `salesperson` dimension) |
| M-V-40 | **Mes clients / Ma commande** (rep, phone width): customer cards with the colour, photo catalogue with + / −, carton or piece, send | M-, phone width first |
| C-14 / C-16 / C-62 | Balance âgée, Rapports de relance, Niveaux de relance | copy (Comptabilité lane); relance sends nothing in v1 |
| M-C-80 | **Portefeuille** (cheques and LCN): list by due date, filters À déposer cette semaine · En retard · Impayés · Fournisseurs; kanban by state | M- |
| M-C-81 | **Remise en banque**: pick instruments, slip PDF, Valider (PIN) | M- |
| M-C-82 | Relevé client (PDF + on screen) | M- |
| M-C-83 | Factures fournisseurs hors délai (list for the accountant) | M- |
| I-11 + M-I-60 | Delivery note: button **Retourner** -> bon de retour form (lines, quantity, stock / abîmé, reason) | **cataloguer first** for the dialog; else M- |
| I-15 / "Retours" card of I-01 | Bons de retour list | copy |
| I-41, I-51, I-52 | Stock by depot, depots, locations; transfer depot -> depot | copy (Inventaire lane, W7) |
| CB-01 / CB-10 | Code-barres home and operations cards | copy |
| M-CB-20 | Scan screen: prepare a BL (scan = +1 on the line, red on a wrong item), receive, count | M- (the reference's was never opened; cataloguer may capture it without validating) |
| M-I-70 | Lots: "Périment bientôt" list, trace of a lot | M- (lots are off in the reference) |
| M-TR-10 | **Tournées**: list / kanban by state / calendar; form: vehicle, driver, stops in order (drag), load list, Charger · Départ · Retour · Clôturer | M- |
| M-TR-20 | **Ma tournée** (driver, phone width): stops as shop-front photos, big buttons Livré · Partiel · Refusé · Absent, camera for the signed BL, number pad for cash, cheque by photo | M-, phone width first |
| M-TR-30 | Retour de tournée: collections to confirm, cash counted vs expected, stock left in the truck | M- |
| M-V-50 | Commissions report (pivot) | M- |

## 8. Tests (acceptance), review stops, slices

**Written first, by hand:**
- Price: one item, base price, a list with a carton rule and a "from 10 cartons" rule, a customer exception, a dated rule that ended yesterday; HT company then TTC company -> the proposed price for eight calls, to the centime. A line with `discount_bp` whose net is one centime off is refused. Existing quote suites green, untouched.
- Credit: ceiling 100 000; open invoice 60 000, cheque of 30 000 `recorded`, delivered not invoiced 5 000 -> an order of 6 000 is born blocked, one of 5 000 is not; clearing the cheque lowers the exposure by 30 000; a pending cheque is counted once whether it is allocated to an invoice or not (the case pins it); bounce -> hold; release with PIN writes the snapshot. Two orders confirmed at the same moment (PG16) cannot both pass under the ceiling.
- Return: note of 10, return 3, invoice -> 7 invoiceable under both policies; return after full invoice refused; stock value back at the leaving cost.
- Round: 3 notes loaded, 1 delivered, 1 partial (return 2), 1 refused (cancel) -> vehicle stock, depot stock and invoiceable quantities to the unit; cash 1 500 drafted, 1 400 counted -> difference 100 flagged, payments recorded = what the office confirmed.

**DB:** a rep reads nothing of another rep's customers (customers, quotes, orders, notes, statement, colour); `sales.own` never returns a cost, an exposure amount or another customer's price; the shop phone gets no price list; credit fields refuse `customers.update`; release and set_credit refused without PIN; the driver reads only today's own round and no line price; a collection draft never moves the receivable; a deposit slip cannot hold a cleared or bounced instrument; expired batch refused; company wall on every new table; every `*_once` replay returns the first result.
**API:** every op for every template role incl. rep and driver; read-only company (trial ended) reads and cannot write; replays on rep drafts, outcomes, proofs, collections; barcode lookup of an unknown or other-company code = not found.
**Web:** e2e office day (list price proposed -> discount -> blocked order -> owner releases -> note -> return -> monthly invoice from the notes -> cheque recorded -> deposit slip -> statement PDF) and rep path at phone width; scan path with typed codes + Enter; gates 1-3 on copied screens; our own baselines on every M- screen at both sizes.

**Review stops:** `0089`, `0090`, `0091`, `0092`, `0093`, `0094`. Builder and checker are different agents on each.

| Slice | What | Needs | Size |
|---|---|---|---|
| G0 | No code. Ali: one wholesaler lends its price list(s), a month of BLs and invoices, its cheque / LCN register, a customer statement (outside git). Accountant / lawyer answers of §10 | — | — |
| G1 | `0087`, `0088`: barcodes, packaging labels | — | S |
| G2 | `0089`: price lists, customer prices, line discount | G1 | L |
| G3 | `0090`: credit ceiling, block, release, hold | — (reads `0074` / `0076`) | M |
| G4 | `0091`: reps, own-rows rule, zones, `salesperson` dimension | G3 (colour) | M |
| G5 | `0092`: portfolio, deposit slip, statement, late bills list | — | S |
| G6 | `0093`: bon de retour | — (reads `0077`) | M |
| G7 | `0094`: rounds, driver, collections, cash check | G6; Drive (built) | L |
| G8 | `0095`: expiry list, trace, expired refusal | — | S |
| G9 | `0096`: commissions report | G4 | S |
| GW1 | Web: packaging + barcode on product and lines, price lists, discount column | G1, G2; cataloguer | M |
| GW2 | Web: credit on the customer, blocked order strip + release | G3 | S |
| GW3 | Web: rep phone screens, Vendeur fields, V-14 | G4 | M |
| GW4 | Web: Portefeuille, remise en banque, relevé | G5; Comptabilité (W3) | M |
| GW5 | Web: bon de retour; scan screen | G6, G1; Inventaire (W7) | M |
| GW6 | Web: Tournées, Ma tournée, retour de tournée | G7 | L |
| GW7 | Web: lots lists; commissions | G8, G9 | S |

**Size of the layer: XL in total. The "order core" (G1–G6, GW1–GW5) is about two L and is the pilot part.** Rounds (G7 + GW6, one L + one L) and the rest come after the pilot starts.

## 9. Where it fits (plan-new-apps §7)

- **Pilot gate, wholesaler:** G1–G6 + GW1–GW5 on top of the common base (Ventes, Comptabilité, Achats, Inventaire with several depots, Drive, roles / devices). G8 only for dated goods. Signed BL = photo attached to the note through "Documents N" (W12b), no new code.
- **After the pilot starts:** rounds and driver (G7 / GW6), the phone outbox (P2), commissions, AI order capture, WhatsApp orders.
- **API lane:** sector track, steps A22–A29 of §7. None waits on the Projets -> Marchés chain, so they fill the time that chain spends in review or waiting for Ali's files.
- **Why G2 early:** it changes the quote and order lines the web lane is finishing now; every week later is more fixtures to redo.

## 10. Risks, costs, For Ali

**Risks**
1. **Three sectors in one pilot.** This layer adds about two L before the gate and two more after. Brake: per-sector gates and staggered starts (§7 of plan-new-apps).
2. **Credit figure wrong = sales blocked for nothing, or not blocked.** Brake: one exposure function on `document_open`, hand-checked case, snapshot kept at each decision, no ceiling = no check.
3. **Rep row rule leaks** (a rep reads a colleague's customers or a cost). Brake: REVIEW STOP with a role matrix; the rule lives in the read functions, not in the web.
4. **No connection in the field.** Online only until the phone outbox exists. Paper order book stays the fallback; say it to the pilot company before it starts.
5. **Rounds touch stock, money and proof at once.** Brake: no new stock or money path (G-11), after the pilot starts, own review.
6. **Price list complexity creep** (formulas, cascades, promotions). Brake: fixed price or one discount, first match wins; anything else is refused in review.
7. **Legal warnings read as advice.** Everything in §3 beyond the DGI notice is second-hand. Brake: warnings quote their source and say "voir le comptable"; nothing is computed.
8. **Personal data:** customer signature, shop-front photo, GPS, drivers' positions. GPS off; lawyer first.
9. **Scanner habits:** a keyboard scanner types into whatever has the focus. Brake: one scan input that re-takes the focus; codes checked on the server.

**Costs:** build = zero in services, zero new libraries. Hardware (scanners, label printer) is the customer's. Monthly, once deployed: Drive space for signed-BL photos.

**Decide**
1. Is the wholesaler's pilot gate the "order core" only, with rounds and the driver phone after the start (recommended)?
2. Which wholesaler, and what does it sell? Dated goods (food, cosmetics…) put lots / expiry (G8) in the gate.
3. Does it invoice every sale, or BL + one invoice a month (the design's open question)? The second makes the bon de retour (G6) a must — I assumed it.
4. Credit: do cheques and LCN not yet cleared count in what the customer owes (recommended: yes)? Do open orders count (recommended: yes)?
5. Who may release a blocked order: the owner only (recommended), or finance too?
6. Reps: see only their own customers (recommended) or all? May a rep give a discount, and up to what %?
7. Does a bounced cheque put the customer on hold by itself (recommended)?
8. Barcodes: keyboard scanner only for the pilot (recommended), or phone camera too (may need a library = your OK)?
9. OK for the cataloguer to tick "Listes de prix", "Remises", "Limite de crédit" and "Lots" **on the trial account** to capture the real screens? Otherwise they are drawn in the same look.
10. Wholesale pack: paid option or in every plan?

**Legal / expert checks**
- Accountant: loi 69-21 (is the pilot company inside, which group, which delay with which customers, the fine); cash sales of 20 000 DH or more and stamp duty on cash; discount and free units on the invoice; VAT timing on cheques and LCN; how a bounced cheque and its fees are booked; monthly invoice from BLs — any limit.
- Lawyer: post-dated and guarantee cheques; proof value of a photographed signed BL; CNDP (signature, shop-front photo, GPS); loi 104-12 on prices per customer group.
- If food: ONSSA authorisation of the depot, what the traceability record must hold and for how long.

**Provide when the slice comes:** price list(s), a month of BLs / invoices / returns, the cheque and LCN register, one customer statement, a few product barcodes (all outside git, `C:\dev\erp-data\…`).

## Sources (checked 2026-11-18)

Official page read: https://www.finances.gov.ma/fr/Pages/detail-actualite.aspx?fiche=7218
Official, extract only or PDF not readable here: https://www.finances.gov.ma/fr/Pages/textes-juridiques.aspx · https://www.tax.gov.ma/wps/wcm/connect/ed4fcb09-def8-4b5f-b260-7e40e0e1ceff/Guide+SIMPL_D%C3%A9lais+de+paiement.pdf?MOD=AJPERES · https://www.onssa.gov.ma/wp-content/uploads/2021/11/LOI.28-07.FR.pdf · https://www.onssa.gov.ma/wp-content/uploads/2021/11/DEC.2-10-473.FR.pdf
Secondary: https://medias24.com/2024/12/27/loi-sur-les-delais-de-paiement-quelle-dates-retenir-pour-eviter-les-penalites/ · https://medias24.com/2023/06/25/delais-de-paiement-ce-qui-va-changer-pour-les-entreprises-des-le-1er-juillet-youssef-alaoui/ · https://upsilon-consulting.com/loi-69-21-delais-paiement/ · https://fr.hespress.com/414120-414120.html · https://fnh.ma/article/actualite-economique/fisc-au-dela-de-20-000-dh-le-paiement-par-cash-n-est-plus-tolere · https://wafir.ma/fr/impots-fiscalite/droits-timbre
Could not be read: https://www.fiscamaroc.com/dispositions-communes-208/article-193-sanction-pour-infraction-aux-dispositions-relatives-au-reglement-des-transactions-284.htm (certificate error) · https://faolex.fao.org/docs/pdf/mor106652.pdf (scanned PDF)

Not verified, builder must check: whether delivery post already refuses an expired batch; how the counter-sale path posts (credit trigger); the cost a credit-note return comes back at (`0029`) for the bon de retour; whether a supplier return path exists (`0026`); whether a product category table exists when `0089` is cut; whether the credit and discount rules can live in triggers without restating `app.confirm_quote` / the line writers (if not, say so before writing: the number rule of plan-new-apps §7 then decides); BarcodeDetector support per browser (MDN).

## Ali's decisions (2026-11-18)

1. **Pilot wholesaler = distributor of materials for aménagement and BTP** (same trade as the construction pilot; no food/cosmetics → G8 expiry list stays after the pilot unless a product needs lots).
2. **Invoice every sale** (not BL + monthly invoice): each delivery/sale gets its invoice; the "one invoice from several BLs" path stays available but is not the default.
3. **Delivery rounds + driver phone after the pilot starts** (G7 outside the gate).
4. **Credit:** uncashed cheques/LCN and open orders count as owed. **Release of a blocked order: Admin** — implement as a permission (e.g. `credit.release`) held by the Admin template (and owner), not hard-wired to the owner.
5. **Reps: flexible** — whether a rep sees only own customers, and the maximum discount, are settings (per role, overridable per person), not fixed rules. Defaults: own customers only, max discount 0 % until the owner/admin sets it.
6. **OK to tick price lists, discounts, credit limit and lots on the Odoo TRIAL account** to capture those screens (trial only, ZZ-TEST records).
7. **Construction company does private fit-out: BTP quotes with sections (C5) come first after its start.**
8. **Pilot start: ONE date for all three companies** (workshop, wholesaler, construction) — not three waves. The single pilot gate = the common base + all three sector lists in plan-new-apps §7; the date is set by the slowest (construction / Marchés).
9. **Credit limit = warn only, like Odoo (replaces decision 4's blocking):** over the limit, the quote/order shows Odoo's orange warning (V-46) and can still be confirmed — no blocked state, no PIN release, no `credit.release` permission. Uncashed cheques/LCN and open orders still count in the amount owed shown in the warning. G3 shrinks accordingly (warning + figures only).

---

## Verdict G1/G2 (Fable, 2026-11-18)

Read: `feature/wholesale-api` (7982734, 3593505, b9147fe, 33ece2b, ae5aeec; base ffd3493): `0087`, `0088` (function list), `0089` (whole file), `api/src/registry/wholesale.ts` (whole file), the `0028` / `0029` / `0077` line writers it sits on, the other waiting migrations (`0068`, `0080`, `0098`, `0099`, `0100`) for clashes, catalogue V-40..V-49 and I-86..I-104. **I ran no test**; the figures in STATUS are the builder's. No code edited.

**Verdict: FIX FIRST (four fixes inside `0089` and its tests, same branch; then Sonnet re-reads F1–F4 and it merges; no second Fable verdict).** G1 (`0087`, `0088`) is fine as built. The price function is sound: one resolver for the proposal, the preview and the check; company wall on every table; no direct write; net rule in a trigger; no invoice function restated; quantity breaks behave as the reference (I-100: 3 cartons of 10 reach the "from 10 units" rule).

### Fixes before the merge

- **F1 — the discount limit stops at the order; the invoice walks past it.** `app.create_invoice` and `app.update_invoice_draft` (`sales.manage`, the same right that writes quotes and orders) take typed prices through `app._write_invoice_lines` (`0029`), with or without an order, and nothing compares them with the proposal. `_invoice_over_order` only catches invoicing too much, not too cheap. Ali's decision 2 makes the invoice the normal sale document, so today every person the limit binds can go round it. Fix **without restating an invoice function** (G-2 holds): a BEFORE INSERT trigger on `invoice_lines` that runs the same check (`_price_resolve` with the invoice's customer and its `prices_include_vat`, `my_max_discount_bp()`), for `kind = 'invoice'` only (never a credit note), lines with an item only. A line tied to an order line, in the same unit, at the order line's net or above, is not re-checked (it was checked when the order was written; a later price rise must not block invoicing it). Tests: direct invoice one centime under -> `discount_over_limit` for ventes, accepted for the owner; invoice of an order at the order's price passes after the list price went up; under the order's price is checked; `update_invoice_draft` the same; `create_invoice_from_delivery_notes` and credit notes untouched.
- **F2 — `pricelists.manage` leaves the `ventes` template (admin and owner only; the owner may tick it on a role).** Whoever writes price lists also writes the proposal: a holder can save a customer price of 1 DH and the limit says nothing. And two holders in the same role can raise each other's person limit. So the limit only means something for people who cannot edit prices. Replaces §6 "ventes gains `pricelists.manage`". Touches the `0089` template insert, `db/src/permissions.ts`, `web/src/apps/permissions.ts`, the matrix lists and the rights test.
- **F3 — a fixed-price rule must name an item** (`invalid_event` in `save_price_list_rule` + a CHECK on the table). Today "every item = 5 DH" can be saved by one wrong click and becomes the proposal of the whole catalogue. A discount on every item stays allowed.
- **F4 — editing a quote must not re-judge the lines nobody touched.** `_write_quote_lines` re-checks every line against today's prices and the editor's limit, so an office person cannot change a quantity on a quote where the owner granted 15 % on another line, nor edit any old quote after a price rise. A line identical to a stored line of the same quote (item, unit, quantity, net) is skipped by the check. Test with both cases.
- Same pass, small: the net-rule trigger also fires on UPDATE OF `unit_price_centimes`, `list_price_centimes`, `discount_bp` (no writer updates them today; cheap lock).

### Rulings on the builder's doubts

1. **Strict limit: confirmed.** Any item line whose net is under the server's proposal is a discount; 0 % for every role but the owner until someone sets it (decision 5). No proposal (no sale price, no rule) = no check, so a company with no prices typed sees no change. **Pilot seed: the migration seeds nothing. The pilot set-up script, run as the owner, sets the Admin role to 100 % (no cap: the admin edits the price lists anyway) and leaves ventes and every other role at 0 %** until the company's owner gives his figure on set-up day. The web line shows the person's maximum (`prices.for_line` already returns it).
2. **Who sets limits: OK as built** (holder of `pricelists.manage`; never the owner role or an owner; never your own role or yourself unless you are the owner), **with F2**, which makes the holders admin + owner. Two admins can still raise each other: accepted, every change is in the audit.
3. **Minimum quantity: OK** — in base units when the rule names no unit (the reference, I-100), in the named unit otherwise; order item rule > every-item rule, unit rule > no unit, highest quantity, position. **VAT mode: OK to skip, do not convert.** A rule or customer price stored in the other mode for an item with no sale VAT rate is skipped; we never guess a rate. It only happens after a company switched HT / TTC. GW2 shows it: a label on a list typed in the other mode, and "TVA de vente manquante" on a rule whose preview price is empty.
4. **Not done:**
   - Document PDF "Prix · Remise % · Net": **needed for the pilot gate, not for this merge.** Slice **G2b** (API, no migration): quote, order and invoice PDFs show the two extra columns only when a line carries a discount; the invoice reads them from its order line; an invoice with no order prints the net only.
   - `for_sale` / `for_purchase`: **not enforced on the server, by decision.** They filter the unit picker in the web (GW1).
   - Chatter on a price list: **after the pilot.** Every write is already in the audit.

### Accepted as built (written down so nobody "fixes" them later)

- A line without an item (free text) is not checked.
- The list price and discount on a line are display: the server checks the net against its own proposal, not that the list price shown is the proposal.
- `create_quote_from_estimate` is not checked (needs `costs.view`; its price comes from cost + margin).
- The check uses today's proposal, not the document date; the quantity break is per line, not summed over the lines of an item.
- The limit is counted under the proposed net (after the rule's own discount).

### Merge order

`C2a (0080)` -> `MP1 (0068 + 0100)` -> `RH-folder fix (0101)` (Verdict MP1, unchanged) -> `A3d (0099)` (free on either side of MP1) -> **wholesale (`0087`–`0089`) as soon as F1–F4 are re-read; it need not wait for A3d** -> **`MCP (0098)` last.**
- Checked: `0068`, `0080`, `0098`, `0099`, `0100` restate none of `_write_quote_lines`, `_insert_sales_order`, `create_sales_order`, `save_item`, `_item_unit_in_use`, and touch no quote, order or packaging column. The only meeting point is the shared lists. `0101` does not exist on any branch yet: not read.
- MCP last because `0098` adds `permissions.connector_safe` and decides it code by code: merged last it sees every code. `pricelists.manage` stays **not** connector-safe (default false).
- Shared lists (permission codes and count, error codes, registry and contract indexes, audit / matrix / meta lists, read-ops, setup-ops, health pin, db README, STATUS): **one agent, one merge at a time**, each branch rebased on the tip just before its merge; counts taken from the test output after the rebase, never added by hand. Wholesale brings +1 permission code and +2 DB error codes; once `0101` is in, the "last migration" pin stays `0101` and wholesale no longer touches it.
- `0083` (BTP estimates) is still cut after `0089` and builds on its `_write_quote_lines` body (§4 clash note holds, now including F4).

### Web brief — outline

Names used here: **GW1 = packaging + barcodes, GW2 = price lists + discount** (the old GW1 split in two). The credit screens (old GW2) become **GW2c** and wait for G3. Both start only after wholesale is merged. The quote / order line component has one owner at a time (the shared views are being changed for W8 now).

**GW1 (S–M), Odoo look per I-86..I-104**
- Product form: unit after the prices "par Unité(s)" (I-93); tab Ventes: **Conditionnements** tags with the ratio in grey in the dropdown (I-94..I-96), link "-> Codes-barres" (I-97 / I-98); Code-barres field; weight. Ops `items.packaging`, `items.save` keys.
- Lists: Unités et conditionnements (I-88), unit form (I-89, I-91 / I-92), Codes-barres d'emballage, inline rows (I-90). Ops `packagings.list`, `barcodes.list`.
- Lines: **Unité** column on quote / order lines limited to the item's units marked for sale (I-99), purchase lines to those marked for purchase (I-101); optional columns Qté de conditionnements · Conditionnement (I-103 / I-104), drawn from the line's unit and quantity (G-4).
- Scan: on a line's product cell a typed code + Enter calls `items.find_by_code` and fills item + unit; unknown code = "introuvable". The full scan screen stays GW5.
- Settings box I-86 / I-87: drawn, always on.

**GW2 (M), Odoo look per V-40..V-49**
- Listes de prix: list with "Par défaut" (V-41), form with tab Règles (V-42, V-44), rule dialog (V-43) with **Remise** and **Prix fixe** only; Surcharge, category and country groups left out and listed in the gaps file. Preview column from `price_lists.preview`. Archive.
- Customer form: **Liste de prix** field (V-45) + M- table "Prix du client" (`customer_prices.*`).
- Lines: when customer, item, unit or quantity changes, one `prices.for_line` call for the changed lines fills Prix unitaire (the list price) and **Rem.%** (V-47; optional column V-48); the net uses the server's rounding and the line sends `listPriceCentimes`, `discountBp`, `priceRuleId`. A price the person typed is not overwritten unless he changes item, unit or quantity. Orange mark under the proposal; `discount_over_limit` -> a French message with his maximum. The I-100 case (3 cartons of 10) is an e2e step.
- Button **Remise** (V-49): only "Sur toutes les lignes de commande" (the % goes on each line); global and fixed amount left out (gaps file).
- M- screen **Limites de remise** (Ventes › Configuration): roles then people, effective %, own row read-only (`discount_limits.*`).
- Rights: nothing of this without `sale_prices.view`; write buttons only with `pricelists.manage`.
- Tests: gates 1–3 on the copied screens, own baselines on the M- screens at both sizes; e2e: proposal -> quantity break -> carton -> under the price refused for ventes -> owner sets 5 % -> accepted -> order keeps the three -> invoice under the price refused (F1).

### For Ali

1. Price lists are edited by Admin and you only, not by the sales office, unless you tick it on (F2). OK?
2. On set-up day, each pilot owner gives one number: the % his sales office may go under the price (0 until then). Admin has no cap. OK?
3. Cost: zero. No new service, no new library.
10. **Price lists (Ali, 2026-11-18): edited by Admin and the owner only** (`pricelists.manage` out of the ventes template; the owner can tick it on a role). Still open: discount limits on set-up day (default proposal: Admin uncapped, one % for the sales office given by each pilot owner).
11. **Discount limits on set-up day (Ali, 2026-11-18):** Admin uncapped (100 %); sales office (ventes) **5 %**; every other role 0 % until the owner changes it. Applied by the pilot set-up script (the migration seeds nothing).
