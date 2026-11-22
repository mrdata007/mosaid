import type { TestDb, UserCtx } from '../../src/testing.js';

/** Give a test company's expense category an explicit CGNC posting account. */
export async function mapFixtureExpenseCategory(t: TestDb, owner: UserCtx, category: string): Promise<void> {
  await t.asUser(owner, (q) => q(
    `SELECT app.save_ledger_rule('expense_default', 'expense_category', $1, NULL,
              (SELECT id FROM public.ledger_accounts WHERE company_id = $2 AND code = '6145'), true)`,
    [category, owner.companyId],
  ));
}

/** A fake category for tests that only need to confirm an expense. */
export async function createMappedFixtureExpenseCategory(t: TestDb, owner: UserCtx): Promise<string> {
  const result = await t.asAdmin((q) => q<{ id: string }>(
    `INSERT INTO public.expense_categories (company_id, name, icon)
      VALUES ($1, 'Frais de test', 'icons/box.svg') RETURNING id::text AS id`,
    [owner.companyId],
  ));
  const id = result[0]!.id;
  await mapFixtureExpenseCategory(t, owner, id);
  return id;
}
