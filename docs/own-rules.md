# The owner's own rules: "warn me above X DH"

In Comptabilité > Réglages finance, the owner types a limit for any of four things. Each night the finance agent warns about what went above it, in the same list, assistant and morning alert as its other warnings (docs/assistant-alerts.md).

| Rule | Warns when |
|---|---|
| `B1_bill` | a supplier's bill (TTC) is confirmed above the limit |
| `B2_expense` | an expense (TTC) is confirmed above the limit |
| `B3_payment` | a payment to a supplier is recorded above the limit, unless cancelled or bounced |
| `B4_till` | a cash box holds more than the limit at the end of the day; once a month per cash box |

## Rules

1. **A warning only.** Nothing is blocked, changed or sent to a client or supplier.
2. **Strictly above.** An amount equal to the limit is fine. An empty field switches the rule off; past warnings stay.
3. **Only the owner** sets or sees the limits, and each change is kept in the history (`audit_log`). No PIN: a limit moves no money.
4. **A warning is seen only by those who may already see the bill, expense, payment or cash box** (`finance_rule_permissions`).
5. **Works once the finance agent is switched on**, for what is recorded after that; imported history is left out.
6. **At most 10 warnings a night per rule**, the largest first. **No AI, no cost.**

| Risk | Answer | Test |
|---|---|---|
| One company's limit or warnings reach another | each query stays in one company; the table is closed to direct reading | `db/test/finance-own-rules.test.ts`, `api/test/isolation-gate.test.ts` |
| Somebody else changes a limit to hide something | owner only, traced | `finance-own-rules.test.ts` |
| The same warning every morning | one per document; once a month per cash box | `finance-own-rules.test.ts` |
| Everything together, in a real browser | | `web/e2e/real-api/assistant-alerts.spec.ts` |

## Limits

- Four rules, chosen from a list: no free sentence.
- A bill split in two to stay under the limit is not seen here (the "peut-être en double" warning may see it).
