# Historical reconciliation for MOSAID

**Awaiting approval for any correction.** No customer database was examined. Counts, amounts at risk and materiality are unknown. The companion [read-only queries](reconciliation.sql) identify review candidates for one company. A candidate is not a proven accounting error.

## Evidence to gather

Use an authorized reviewer’s dedicated session on an approved reporting copy. Retain the existing company context, role restrictions and row policies. Confirm the company identifier in the first result before using any results. An empty or partially visible result cannot certify a clean ledger. Record the cutoff, source version, visible scope and counts. Keep case files in the company’s restricted records system. Never put customer exports in Git.

| Query | Review |
| --- | --- |
| 1 | Replay each receipt and matching bill in posting order. Use the cost basis at receipt, basis switches, stock on hand at confirmation, prior billed quantities, returns, posted movements and explicit unposted differences. Check total inventory and the cost of units already issued. Do not use today's on-hand quantity as a substitute. |
| 2–3 | Compare selling units and delivered base quantities after returns with each live invoice, credit note, order discount, price mode and per-document VAT calculation. Separate voids from active claims. Tie customer balances and payments back to the posted ledger. |
| 4–5 | Reconcile the supplier, order, item, unit, depot, lot, quantities, goods-received proof and payment records. Verify the factor on the transaction date. Trace suspected retry duplicates by event, receipt line and movement before treating two similar deliveries as duplicates. Include pending replacements and linked supplier credits. |
| 6 | Reconstruct the intervals that were actually known at closure using server receipt and decision times. Apply the applicable daily or hourly rate and compare with frozen run totals, WIP, finished goods and subsequent issues. Separate genuinely late messages. |
| 7 | Compare service lines against approved bills and project documents. A general expense can legitimately have no project. Have production supervisors review unresolved taps before assigning costs. |

Deleted attendance metadata, discarded offline edits and the intent behind an automatic VAT amount cannot reliably be reconstructed from current rows. Check authorized audit history, retained device drafts and source documents with the responsible supervisor. Exclude personal data from the reconciliation summary. Never infer attendance, proof, or an intended tax amount from a blank field.

## Proposed approval and correction process

1. Build one exception register per company with document IDs, affected period, original and independently recomputed quantities and amounts, evidence, confidence and reviewer. Reconcile to control totals and classify false positives separately.
2. Have accounting and the operational owner approve the case list, accounting date, treatment of closed periods and any customer or supplier communication. Payroll corrections also require the designated payroll reviewer.
3. Rehearse individually authorized corrections on a private restore. Use existing reversal, credit, rebilling, stock adjustment, project attribution and attendance correction workflows. Keep signed records, frozen run totals and posted invoices intact. Block duplicate application with a unique case reference and a recorded event ID.
4. Compare trial balance, stock valuation, VAT by rate and document, receivables, payables, project costs and payroll before and after. Have an independent reviewer sign off. Re-run the candidate queries and explain each remaining exception. Apply no correction or communication without separate authorization.
