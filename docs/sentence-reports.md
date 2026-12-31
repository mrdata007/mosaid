# Reports from one sentence

Write « Un rapport des ventes par client depuis janvier » in the written assistant: a report opens under the answer, can be regrouped in one tap, and downloads as Excel or PDF.

| What | One line per |
|---|---|
| Ventes facturées (posted invoices, credit notes taken off) | client, mois |
| Commandes clients | client, vendeur, mois |
| Devis | client, mois |
| Bons de commande | fournisseur, mois |
| Factures fournisseurs (confirmed, credit notes taken off) | fournisseur, mois |
| Dépenses (confirmed) | catégorie, fournisseur, mois |
| Dû par les clients / aux fournisseurs, as of today, with the late part | client / fournisseur |

Each takes a period (except what is owed) and one customer's or supplier's name.

## Rules

1. **The AI fills in a form, nothing else** (`ReportSpec`, `contract/src/ops/report-spec.ts`): what, one line per, from, to, a name. It never writes a query and never sees a figure (same wall as docs/assistant-cards.md).
2. **One read for the screen and the files** (`reportRead` and `reportFigures`, `sentence-reports.ts`), so they cannot differ. Each uses an existing right: a person who may not open Dépenses gets no expenses report.
3. **What was understood is written on the report**: title, period, name. A wrong date is seen, not hidden.
4. Files are written in the export journal, at most 10 a minute, like the other exports.

| Risk | Answer | Test |
|---|---|---|
| The assistant asks for something that does not exist | refused; a grouping that does not fit becomes the usual one | `api/test/sentence-reports.test.ts` |
| Someone reads what their screens refuse, or another company | same rights on the card and in the file | same |
| The file and the screen differ | compared for every report | same |
| A figure reaches the AI | it never passes through the chat | `web/e2e/real-api/assistant-cards.spec.ts` |

## Limits

- Tried with a scripted model only: whether the real one picks the right report and dates is not proven yet (see docs/assistant-cards.md).
- Only the reports above; no comparison of two periods, no free formula, nothing saved: ask again to get it again.
- An expense whose shop is not a known supplier counts under « Non précisé » by supplier.
- The card shows 8 lines; the file holds up to 2,000 (the total always counts all).
