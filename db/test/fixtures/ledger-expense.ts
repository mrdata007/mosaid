import type { TestDb, UserCtx } from '../../src/testing.js';

/** Give a test company's expense category an explicit CGNC posting account. */
export async function mapFixtureExpenseCategory(t: TestDb, owner: UserCtx, category: string): Promise<void> {
  await t.asUser(owner, (q) => q(
    `SELECT app.save_ledger_rule('expense_default', 'expense_category', $1, NULL,
              (SELECT id FROM public.ledger_accounts WHERE company_id = $2 AND code = '6145'), true)`,
    [category, owner.companyId],
  ));
}
