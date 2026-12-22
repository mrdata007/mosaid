import type { TestDb, UserCtx } from '../../src/testing.js';

/**
 * Give a test company's supplier its IF. seedPartners already gives it an ICE: with both, the VAT of an expense bought
 * from it is recoverable (app._ledger_expense_rule) and counts in the VAT summaries (1599).
 */
export async function giveFixtureSupplierTaxId(t: TestDb, supplier: string): Promise<void> {
  await t.asAdmin((q) => q(`UPDATE public.suppliers SET tax_id = '12345678' WHERE id = $1`, [supplier]));
}

/** Give a test company's expense category an explicit CGNC posting account. */
export async function mapFixtureExpenseCategory(t: TestDb, owner: UserCtx, category: string): Promise<void> {
  await t.asUser(owner, (q) => q(
    `SELECT app.save_ledger_rule('expense_default', 'expense_category', $1, NULL,
              (SELECT id FROM public.ledger_accounts WHERE company_id = $2 AND code = '6145'), true)`,
    [category, owner.companyId],
  ));
}
