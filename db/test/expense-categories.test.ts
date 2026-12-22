// 1595: the categories of the confirm-an-expense dialog.
//   app.expense_category_choices() (expenses.view): active categories by name, are the books on, and per category the very
//     answer 0321 gives at confirmation (an active, postable account linked to the category itself).
//   app.create_expense_category(name) (expenses.confirm): the same name again -> the same category; nothing is linked.
// Test values only.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Role } from '../src/seed.js';
import { createTestDb, ledgerOn, type TestDb, type UserCtx } from '../src/testing.js';
import { seedInvoicing, type InvoicingCo } from './fixtures/invoicing.js';

interface Choices {
  accounting: boolean;
  categories: { id: string; name: string; hasAccount: boolean }[];
}

let t: TestDb;
let A: InvoicingCo;
let B: InvoicingCo;
let L: InvoicingCo; // ledger on

beforeAll(async () => {
  t = await createTestDb();
  A = await seedInvoicing(t, 'Atelier CAT-A');
  B = await seedInvoicing(t, 'Atelier CAT-B');
  L = await seedInvoicing(t, 'Atelier CAT-L');
  await ledgerOn(t, L.co.companyId);
});
afterAll(async () => {
  await t.db.close();
});

async function val<T>(c: UserCtx, sql: string, params: unknown[] = []): Promise<T> {
  return (await t.asUser(c, (q) => q<{ v: T }>(sql, params)))[0]!.v;
}
const as = (c: InvoicingCo, role: Role): UserCtx => c.as(role);
const choices = (c: UserCtx) => val<Choices>(c, 'SELECT app.expense_category_choices() AS v');
const create = (c: UserCtx, name: string | null) => val<string>(c, 'SELECT app.create_expense_category($1)::text AS v', [name]);
const count = async (c: InvoicingCo) =>
  (await t.asAdmin((q) => q<{ n: number }>('SELECT count(*)::int AS n FROM expense_categories WHERE company_id = $1', [c.co.companyId])))[0]!.n;
const account = async (c: InvoicingCo, code: string) =>
  (await t.asAdmin((q) => q<{ id: string }>('SELECT id::text FROM ledger_accounts WHERE company_id = $1 AND code = $2', [c.co.companyId, code])))[0]!.id;
const link = (category: string, accountId: string) =>
  val<string>(as(L, 'owner'), `SELECT app.save_ledger_rule('expense_default', 'expense_category', $1, NULL, $2)::text AS v`, [category, accountId]);

/** Confirms a new 100,00 expense from the bank with this category: 'ok' or the database's refusal. */
async function confirmWith(category: string | null): Promise<string> {
  const id = await val<string>(as(L, 'driver'), `SELECT app.propose_expense($1, 'test/t.jpg', NULL, '{"total_centimes": 10000, "vat_centimes": 0}'::jsonb)::text AS v`, [randomUUID()]);
  const fields = { expense_date: '2026-10-05', paid_from: 'bank', category_id: category };
  try {
    await val<number>(as(L, 'admin'), 'SELECT app.confirm_expense($1, $2::jsonb) AS v', [id, JSON.stringify(fields)]);
    return 'ok';
  } catch (e) {
    return (e as Error).message;
  }
}

describe('expense_category_choices', () => {
  it('a company without categories: an empty list, books off; then its active categories by name, never those of another company', async () => {
    expect(await choices(as(B, 'admin'))).toEqual({ accounting: false, categories: [] });
    const péage = await create(as(A, 'admin'), 'Péage');
    const carburant = await create(as(A, 'admin'), 'carburant');
    const old = await create(as(A, 'admin'), 'Ancienne');
    await t.asAdmin((q) => q('UPDATE expense_categories SET active = false WHERE id = $1', [old]));
    expect(await choices(as(A, 'owner'))).toEqual({
      accounting: false,
      categories: [
        { id: carburant, name: 'carburant', hasAccount: false },
        { id: péage, name: 'Péage', hasAccount: false },
      ],
    });
    expect(await choices(as(B, 'owner'))).toEqual({ accounting: false, categories: [] });
  });

  it('needs expenses.view: refused to office, driver and worker', async () => {
    for (const role of ['office', 'driver', 'worker'] as const) await expect(choices(as(A, role)), role).rejects.toThrow('forbidden_role');
  });

  it('books on: hasAccount is exactly what the confirmation accepts, also for an admin who cannot read the accounts', async () => {
    expect(await val<boolean>(as(L, 'admin'), `SELECT app.has_permission('ledger.view') AS v`)).toBe(false);
    const linked = await create(as(L, 'admin'), 'Carburant');
    const bare = await create(as(L, 'admin'), 'Divers');
    const closed = await create(as(L, 'admin'), 'Compte fermé');
    await link(linked, await account(L, '61251'));
    await link(closed, await account(L, '61252'));
    await t.asAdmin((q) => q(`UPDATE ledger_accounts SET active = false WHERE company_id = $1 AND code = '61252'`, [L.co.companyId]));

    const now = await choices(as(L, 'admin'));
    expect(now.accounting).toBe(true);
    expect(now.categories.map((c) => [c.name, c.hasAccount])).toEqual([['Carburant', true], ['Compte fermé', false], ['Divers', false]]);
    for (const c of now.categories) {
      expect(await confirmWith(c.id), c.name).toBe(c.hasAccount ? 'ok' : 'expense_category_account_required');
    }
    expect(await confirmWith(null)).toBe('expense_category_account_required');
    expect(now.categories.some((c) => c.id === bare)).toBe(true);
  });
});

describe('create_expense_category', () => {
  it('the same name again (letter case, extra spaces) answers the same category; an inactive one comes back; one row', async () => {
    const before = await count(B);
    const id = await create(as(B, 'admin'), '  Frais   de  péage ');
    expect(await create(as(B, 'owner'), 'frais de péage')).toBe(id);
    expect(await create(as(B, 'admin'), 'FRAIS DE péage')).toBe(id);
    await t.asAdmin((q) => q('UPDATE expense_categories SET active = false WHERE id = $1', [id]));
    expect((await choices(as(B, 'admin'))).categories).toEqual([]);
    expect(await create(as(B, 'admin'), 'Frais de péage')).toBe(id);
    expect((await choices(as(B, 'admin'))).categories).toEqual([{ id, name: 'Frais de péage', hasAccount: false }]);
    expect(await count(B)).toBe(before + 1);
  });

  it('the same name in two companies is two categories', async () => {
    expect(await create(as(A, 'admin'), 'Hôtel')).not.toBe(await create(as(B, 'admin'), 'Hôtel'));
  });

  it('refuses an empty name, more than 80 characters and control characters; writes nothing', async () => {
    const before = await count(A);
    for (const bad of [null, '', '   ', 'x'.repeat(81), 'a\u0007b']) await expect(create(as(A, 'admin'), bad), String(bad)).rejects.toThrow('invalid_input');
    expect(await count(A)).toBe(before);
    expect(await create(as(A, 'admin'), 'y'.repeat(80))).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('needs expenses.confirm: refused to office, driver and worker; writes nothing', async () => {
    const before = await count(A);
    for (const role of ['office', 'driver', 'worker'] as const) await expect(create(as(A, role), 'Refusé'), role).rejects.toThrow('forbidden_role');
    expect(await count(A)).toBe(before);
  });

  it('links no account: with the books on a new category still waits for ledger.rule_save', async () => {
    const id = await create(as(L, 'owner'), 'Parking');
    expect((await choices(as(L, 'owner'))).categories.find((c) => c.id === id)?.hasAccount).toBe(false);
    expect(await confirmWith(id)).toBe('expense_category_account_required');
  });
});

it('both functions: definer, owned by app_owner, fixed search_path, app_user only', async () => {
  const rows = await t.asAdmin((q) =>
    q<{ name: string; definer: boolean; owner: string; pinned: boolean; app_user: boolean; everyone: boolean }>(
      `SELECT p.proname AS name, p.prosecdef AS definer, pg_get_userbyid(p.proowner) AS owner,
              EXISTS (SELECT 1 FROM unnest(p.proconfig) c WHERE c LIKE 'search_path=%') AS pinned,
              has_function_privilege('app_user', p.oid, 'EXECUTE') AS app_user,
              EXISTS (SELECT 1 FROM aclexplode(p.proacl) x WHERE x.grantee = 0) AS everyone
         FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = 'app' AND p.proname IN ('expense_category_choices', 'create_expense_category') ORDER BY 1`,
    ),
  );
  const safe = { definer: true, owner: 'app_owner', pinned: true, app_user: true, everyone: false };
  expect(rows).toEqual([{ name: 'create_expense_category', ...safe }, { name: 'expense_category_choices', ...safe }]);
});
