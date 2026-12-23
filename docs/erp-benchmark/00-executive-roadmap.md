# Mosaid compared with Tryton and iDempiere: the top 10

Date: 2026-12-23. Read-only analysis of `main` after PR 890, against shallow copies of Tryton and iDempiere.

Clean room: Tryton is GPLv3 and iDempiere is GPLv2. Only rules, constraints and patterns were studied. No code was copied; every
proposal below is a native design for PostgreSQL, TypeScript and React.

## The short answer

Mosaid's base is sound, and in several places stricter than both references: the ledger cannot be edited, even by the table
owner; stock cannot go negative; each company's data is separated inside the database; a retry does not post twice.

The gaps are of three kinds:
1. A rule that exists on one path and is missing on another (items 1, 2 and 6).
2. Two people working on the same thing without knowing it (item 4).
3. One change silently undoing an earlier one (item 3).

None of them needs a new framework.

## Top 10 by impact for the effort

Effort: S = about a day of human work or less, M = a few days. "Checked" means the lead read the code path as well as the
analyst. Nothing here was reproduced against a running database during the analysis.

| # | Upgrade | What goes wrong today | Rank | Effort | Checked | State |
|---|---------|-----------------------|------|--------|---------|-------|
| 1 | Refuse to cancel a payment or expense that is matched to the bank | The match stays on a dead record, the invoice reopens, and the books disagree with the bank | P0 | S | Yes | Being built (migration 1607) |
| 2 | Refuse to switch batch tracking on a product that has stock | The stock still shows but cannot be delivered, moved or counted | P0 | S | Yes | Being built (migration 1606) |
| 3 | Name the function body a migration replaces, and keep a committed list of function bodies and rights | A new migration can quietly bring back old text. This nearly happened to customer credits; review caught it | P0 (prevention) | S | Partly | Proposed |
| 4 | Send the version you saw when saving or confirming a draft | Someone confirms figures they never saw, or the second save wipes out the first | P0 | M | Yes, for invoices | Next after the release |
| 5 | Warn before confirming an expired quote | An old price is accepted with no message | P1 | S | Yes | Proposed |
| 6 | Close the direct route to the stock function that skips the write-off PIN, and test for others like it | The API uses the safe route only, so this is a second wall that is missing, not an open door | P1 | S | Partly | Proposed |
| 7 | Record which fields changed, and audit product and location edits | A changed company bank account shows as hidden before and hidden after, and product edits leave almost no trace | P1 | S | Yes, for the bank account | Proposed |
| 8 | Expired batches: count them apart, and allow a wrong date to be corrected | Expired goods count as usable stock, so no reorder alert; a mistyped date can never be fixed | P1 | S/M | No | Proposed |
| 9 | Say when an entry moves to another month, and check the books every night | A late bill lands in the next open month without a word; a mismatch is found only when someone looks | P1 | S | No | Proposed |
| 10 | Import costs: spread freight, customs and transit over the goods received | Cost and margin are too good on every import | P1 | M | Yes, that it is missing | New feature: the owner decides, because of the feature freeze |

Just outside the top 10, all P1: cancel a wrongly confirmed supplier bill (M/L; a credit note is the workaround today), settle a small
difference on an invoice (M; the VAT treatment must be confirmed first), a history screen for the owner (M), and redo a sent quote (S).

## Suggested order

1. **With the current release:** items 1 and 2.
2. **Straight after it:** item 4, invoices first, then supplier bills, purchase orders, quotes and receipts. Item 3 goes in
   alongside, before the next round of migrations.
3. **Then the small ones together:** items 5, 6, 7 and 9.
4. **Then:** item 8.
5. **When the owner lifts the freeze:** item 10.

## Where to build them

| # | Main files | Details |
|---|------------|---------|
| 1 | `app.set_payment_status`, `app.cancel_expense` | [01-accounting.md](01-accounting.md), P0-1 |
| 2 | trigger on `public.items` | [03-inventory-costing.md](03-inventory-costing.md), P0-1 |
| 3 | new migration helper, `db/functions.lock`, `db/test/function-manifest.test.ts` | [05-architecture-hooks.md](05-architecture-hooks.md), P0-1 and P0-2 |
| 4 | `contract/src/ops/{sales,money,purchasing}.ts`, matching `api/src/registry` files, web forms | [02-documents-workflow.md](02-documents-workflow.md), P0-1 |
| 5 | `app.confirm_quote_once`, `app.accept_quote`, `web/src/apps/ventes/devis.form.ts` | [02-documents-workflow.md](02-documents-workflow.md), P1-2 |
| 6 | `db/test/permission-meta.test.ts`, one revoking migration | [05-architecture-hooks.md](05-architecture-hooks.md), P1-1 |
| 7 | `app.audit_row`, `app.audit_row_masked`, `db/test/audit.test.ts` | [04-security-audit.md](04-security-audit.md), P1 items 1 and 3 |
| 8 | `app.low_stock_items`, `app._post_delivery_note`, `web/src/apps/inventaire/lots.tsx` | [03-inventory-costing.md](03-inventory-costing.md), P1-2 and P1-3 |
| 9 | `app.ledger_close_checklist`, `web/src/apps/comptabilite/ledger/reports.tsx`, a job in `api/src/cli` | [01-accounting.md](01-accounting.md), P1-2 and P1-3 |
| 10 | new migration using `app._post_revaluation`, `contract/src/ops/inventory.ts` | [03-inventory-costing.md](03-inventory-costing.md), P1-1 |

## What not to copy

- iDempiere's Application Dictionary, or any system of configurable columns, scripts or plugins.
- A configurable record-rule engine or a column-by-column rights matrix.
- Several accounting schemas, suspense accounts, or editable draft journal entries.
- FIFO/LIFO layers, bin locations, a reservation engine, or an accounting entry for each stock movement.
- Reopening or cancelling a posted customer invoice: Moroccan numbering needs the credit note.
- More PIN prompts.

## Limits of this analysis

- Everything was read, nothing was run. Each fix must start with a test that shows the fault.
- Live data was not searched for existing cases of items 1 and 2.
- Tryton and iDempiere were sampled on the areas asked for, not audited in full.
- Supplier returns, deposits and public-tender invoicing were only skimmed.
- PR 894 (services are not stock) was not in the copy that was read.
