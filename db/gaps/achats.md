# Achats — what the database backs and what it lacks (updated 2026-11-18, step A3c, no migration)

Screen ids from `replica/odoo-catalogue/achats.md`; rows A-1 … A-18 of
`docs/superpowers/plans/2026-11-18-web-next-ops-audit.md`. Every read below needs `purchases.view`
(which needs `purchase_prices.view` and `partners.view`); the Checker, ventes, worker and the shop phone
do not have it (403, test `api/test/achats-a3c.test.ts`).

Rules (computed in SQL, one statement per page, one CTE text repeated in list / aggregate / calendar /
kpis and checked identical by the test):
- **received** = base qty on POSTED receipt lines of the order line (`app.po_remaining`'s rule).
- **billed** = base qty matched on CONFIRMED bills through those receipt lines (`app._receipt_line_invoiced_qty`'s rule).
- `receiptStatus`: `nothing` (no line received) / `full` (every line received >= ordered) / `partial`.
- `billingStatus`: `to_bill` (a line has received > billed) / `fully_billed` (nothing left to bill and
  something received: Odoo's rule, coordinator ruling 2026-11-18) / `nothing_to_bill` (nothing received).
  Cancelled orders follow the same rule.
- "late" = sent, not fully received, expected date before today (Africa/Casablanca).

| Screen | Audit | Ops / data | State |
|---|---|---|---|
| Demandes de prix / Bons de commande lists | A-1, A-2 | `purchase_orders.list`: + `htCentimes`, `buyerName`, `receiptStatus`, `billingStatus`; filters `mine`, `to_receive` (sent and not full), `to_bill` | live |
| KPI header | A-3 | `purchase_orders.kpis` (to send / waiting / late, mine; last 7 days: avg TTC, bought TTC, lead days, sent count) | live |
| Pivot / graph, Analyse des achats | A-4 | `purchase_orders.aggregate` (supplier / status / month / year / item; count, HT, VAT, TTC, ordered / received qty; 2000 cells + truncated). Same filters as the list, except no status filter = cancelled hidden (as orders.aggregate): totals = list totals for the same statuses | live. Compare-with-previous-period: the web calls it twice |
| Calendar | A-5 | `purchase_orders.calendar` (order date, 92 days, 500 rows + truncated, list filters) | live |
| PO form read | A-6 | `purchase_orders.get`: + `createdByName`, statuses, `receipts[]`, `bills[]` (through receipt lines), per line `poLineId`, `itemName`, `orderedQtyBase`, `receivedQty`, `billedQty` | live. Référence fournisseur, conditions de paiement, incoterm, position fiscale: no column (stub) |
| Historique des achats (line icon) | A-14 | `items.purchase_history` (sent / closed order lines, newest first, optional supplier, limit <= 20, HT unit price) | live |
| PO number "PO-…" | — | no printed number for orders (`app._doc_display_number` knows DV / BC / BL only) | follow-up: needs a migration, Fable to rule. Until then the web shows year + number |
| Listes de prix fournisseur | A-15 | none | stub |
