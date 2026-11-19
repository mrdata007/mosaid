# Brief: money and stock review (Gemini 4 Carbon)

Follow `.agents/rules/reviewer.md` (read-only, one report file). This brief only sets the **scope**.

## Goal
Find every way the app can **create, lose or double-count money or stock**, or let **two people acting at once both win**. Bugs only, no style.

## Scope (branch `feature/plan-4b-web`, committed code only)
Review the code **as it stands on this branch**, not just the diff against `main`. Ignore uncommitted files (`git status`): Claude is working on them.

**Database (most of the logic lives here):** `db/migrations/`
- Stock: `0006_stock`, `0020_stock_corrections`, `0021_run_close`, `0022_usage_batches`, `0054_stock_events`, `0102_stock_prod_ops`
- Buying: `0025_purchasing`, `0026_supplier_invoices`, `0052_purchase_events`, `0053_over_receipt_note`, `0075_bill_without_file`, `0099_achats_a3d`
- Selling and invoices: `0028_sales_documents`, `0029_invoices`, `0077_invoice_policy`, `0089_price_lists`
- Cash and payments: `0032_cash`, `0033_payments`, `0034_expenses_and_vat_summary`, `0055_remaining_ops`
- Shared money guards: `0016_vat`, `0047_money_events`, `0074_document_open_and_money_once`, `0076_money_a3b`
- Later migrations **redefine** functions from earlier ones. Always judge the **last** definition of a function.

**API:** `api/src/` (ops registry, `executor.ts`, `errors.ts`, `rows.ts`)
**Existing tests, to see what is already covered:** `db/test/*concurrent*`, `db/test/{stock,invoices,payments,supplier-invoices,money-a3b,invoice-policy}*.test.ts`, `api/test/{money-*,stock-*,invoice-policy}*.test.ts`

## Rules the code must keep (from `DECISIONS.md`)
- Money = **integer centimes**, DH. No floats, no rounding drift. VAT per lot and rate, as decided.
- Amounts TTC by default; a company's cost basis can be HT, and only before its first stock entry.
- Stock cost = weighted average (CMUP). Expired batches are never drawn automatically (FEFO skips them).
- Every money or stock write is **idempotent**: same `clientEventId` with the same content gives the first result, with other content gives `invalid_event`. Money writes ask the PIN (step-up).
- Totals, VAT and scores are computed **server-side only**.
- Costs, margins and stock value are hidden unless the role grants them. Company A never sees company B.

## Hunt list (check each, say "OK" or give a finding)
1. **Races:** two calls at once on the same invoice, payment, cheque, credit note, receipt or stock line. Is the row locked (`FOR UPDATE` / `FOR NO KEY UPDATE`) **before** the read that decides? Is lock order the same everywhere (deadlocks)?
2. **Double effects:** a replayed event, a retry after a timeout, or confirm + cancel at once. Can stock move twice, can an invoice be paid twice, can allocations be released twice?
3. **Over-allocation:** paying, invoicing, receiving or delivering more than is open, across several lines or documents.
4. **Reversals:** cancel, bounce, credit note, `stock.reverse`, revalue. Does every one undo exactly what the original did, once?
5. **Arithmetic:** overflow (`QTY_MAX`, price × qty > 10^12), integer division, VAT rounding per line vs per total, negative quantities or amounts, unit conversions.
6. **CMUP:** average cost after returns, scrap, reversals, zero or negative stock, HT vs TTC basis.
7. **Rights on money paths:** a function marked `SECURITY DEFINER` that skips the permission or company check; a read that leaks costs or margins to a role without the grant.
8. **Error mapping:** a database error that reaches the user as a 500, or leaves a half-written state.

## Output
`docs/reviews/feature-plan-4b-web-2026-11-18-gemini-money-stock.md`, in the rulebook's finding format. Put High findings first. For each race, give the two calls and their order. End with the hunt list 1-8 marked OK / finding / not checked.
