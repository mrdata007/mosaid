# Learned habits: "as the last times"

When a receipt is confirmed (Mosaid Finance > Dépenses), its category and how it was paid come already chosen if the last expenses of the same shop all had them. The form says so under the field: « Comme les 3 dernières fois chez Station Afriquia. »

## Rules

1. **It proposes, a person decides.** Nothing is confirmed, booked or paid without « Confirmer ». The receipt's own answer and the person's choice always win.
2. **Nothing is stored.** The habit is read from the confirmed expenses themselves (`app.expense_habit`, migration 1638). Doing it the new way twice changes it; a cancelled expense teaches nothing; after a year without one it is forgotten.
3. **Twice in a row at least**, each value on its own.
4. **Only a shop recognised for certain:** same supplier, or same ICE, or same name apart from capitals, accents and punctuation. Two different ICE are two shops, even under one name.
5. **No AI, no cost.** AI sessions are refused.

| Risk | Answer | Test |
|---|---|---|
| Money leaves the wrong cash box unseen | the choice is shown, with its reason, before the confirmation; PIN above the usual amount as before | `web/src/apps/finance/__tests__/expenses.test.tsx` |
| One company learns from another | read inside the person's company only | `db/test/expense-habit.test.ts` |
| Somebody learns of a cash box or bank account they may not see | the form uses only what its own lists show them | `expenses.test.tsx` |
| Somebody without the right asks | needs « voir » and « confirmer » the expenses | `expense-habit.test.ts`, `api/test/expense-receipt-confirm.test.ts` |
| Everything together, in a real browser | | `web/e2e/real-api/expense-habit.spec.ts` |

## Limits

- Receipts only. The lines of a supplier's bill read from a photo do not learn their product: today no screen lets a person say which product such a line is, so there is nothing to learn from yet.
- A shop whose name is read differently each time, without an ICE, is not recognised: the form then asks as before.
