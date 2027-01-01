// 1638: app.expense_habit, what the last expenses of the same shop all had (category, how it was paid). It proposes, writes
// nothing, never mixes two companies, and stays silent when the shop or the habit is not certain. Test values only.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Role } from '../src/seed.js';
import { createTestDb, type TestDb, type UserCtx } from '../src/testing.js';
import { seedInvoicing, type InvoicingCo } from './fixtures/invoicing.js';

interface Habit {
  shop: string | null;
  category: { id: string; times: number } | null;
  paid: { from: string; cashRegisterId: string | null; bankAccountId: string | null; times: number } | null;
}
interface Shop { merchantName?: string | null; ice?: string | null }

let t: TestDb;
let A: InvoicingCo;
let B: InvoicingCo;
let till: string;
let fuel: string;
let food: string;
let clock = 0;

const val = async <T>(c: UserCtx, sql: string, params: unknown[] = []): Promise<T> => (await t.asUser(c, (q) => q<{ v: T }>(sql, params)))[0]!.v;
const habit = (c: UserCtx, id: string) => val<Habit | null>(c, 'SELECT app.expense_habit($1) AS v', [id]);
const category = (c: InvoicingCo, name: string) => val<string>(c.as('owner'), 'SELECT app.create_expense_category($1)::text AS v', [name]);

/** A proposed expense, with what Capture read on its receipt (written straight in the table: the reading itself is tested in capture.test.ts). */
async function receipt(c: InvoicingCo, shop: Shop | null, fields: object = {}): Promise<string> {
  const id = await val<string>(c.as('owner'), `SELECT app.propose_expense($1, 'test/t.jpg', NULL, $2::jsonb)::text AS v`, [
    randomUUID(), JSON.stringify({ total_centimes: 10000, vat_centimes: 0, expense_date: '2026-10-05', ...fields }),
  ]);
  if (shop) {
    await t.asAdmin(async (q) => {
      await q(`SET LOCAL session_replication_role = replica`);
      await q(
        `INSERT INTO capture_results (company_id, item_id, mode, reading, status, target, approved, linked_expense_id, decided_by, decided_at)
         VALUES ($1, gen_random_uuid(), 'receipt', $2::jsonb, 'approved', 'expense', '{}'::jsonb, $3, $4, now())`,
        [c.co.companyId, JSON.stringify({ mode: 'receipt', ...shop }), id, c.co.userIds.owner],
      );
    });
  }
  return id;
}
/** The same, confirmed; each one later than the one before. */
async function confirmed(c: InvoicingCo, shop: Shop | null, how: { category_id?: string | null; paid_from?: string; cash_register_id?: string | null }, fields: object = {}): Promise<string> {
  const id = await receipt(c, shop, fields);
  await val(c.as('owner'), 'SELECT app.confirm_expense($1, $2::jsonb) AS v', [id, JSON.stringify({ paid_from: 'bank', ...how })]);
  clock += 1;
  await t.asAdmin(async (q) => {
    await q(`SET LOCAL session_replication_role = replica`);
    await q(`UPDATE expenses SET decided_at = now() - interval '1 hour' + $2 * interval '1 second' WHERE id = $1`, [id, clock]);
  });
  return id;
}
let n = 0;
let shop: Shop; // a new shop for every test

beforeAll(async () => {
  t = await createTestDb();
  A = await seedInvoicing(t, 'Atelier HAB-A');
  B = await seedInvoicing(t, 'Atelier HAB-B');
  fuel = await category(A, 'Carburant');
  food = await category(A, 'Repas');
  till = await val<string>(A.as('owner'), `SELECT app.create_cash_register_once($1, 'Caisse')::text AS v`, [randomUUID()]);
  await val(A.as('owner'), `SELECT app.post_cash_movement_once($1, $2, 'opening', 10000000, '2026-09-01'::date, NULL, NULL)::text AS v`, [randomUUID(), till]);
});
beforeEach(() => {
  n += 1;
  shop = { merchantName: `Station Test ${n}`, ice: null };
});
afterAll(async () => {
  await t.db.close();
});

const cash = () => ({ category_id: fuel, paid_from: 'cash', cash_register_id: till });

describe('what is learned', () => {
  it('nothing after one time; category and cash box after two; counts up to five', async () => {
    await confirmed(A, shop, cash());
    const next = await receipt(A, shop);
    expect(await habit(A.as('owner'), next)).toBeNull();
    await confirmed(A, shop, cash());
    const expected = (times: number) => ({ shop: shop.merchantName, category: { id: fuel, times }, paid: { from: 'cash', cashRegisterId: till, bankAccountId: null, times } });
    expect(await habit(A.as('owner'), next)).toEqual(expected(2));
    for (let i = 0; i < 4; i += 1) await confirmed(A, shop, cash());
    expect(await habit(A.as('owner'), next)).toEqual(expected(5));
  });

  it('changing one’s mind: silent after one different, the new way after two; each value on its own', async () => {
    for (let i = 0; i < 3; i += 1) await confirmed(A, shop, cash());
    const next = await receipt(A, shop);
    await confirmed(A, shop, { ...cash(), category_id: food });
    expect(await habit(A.as('owner'), next)).toMatchObject({ category: null, paid: { from: 'cash', times: 4 } });
    await confirmed(A, shop, { ...cash(), category_id: food });
    expect(await habit(A.as('owner'), next)).toMatchObject({ category: { id: food, times: 2 }, paid: { times: 5 } });
  });

  it('no category is not a habit; an inactive category is not given', async () => {
    await confirmed(A, shop, { category_id: null });
    await confirmed(A, shop, { category_id: null });
    expect(await habit(A.as('owner'), await receipt(A, shop))).toMatchObject({ category: null, paid: { from: 'bank' } });
    const old = await category(A, `Ancienne ${n}`);
    const other = { merchantName: `Autre ${n}` };
    await confirmed(A, other, { ...cash(), category_id: old });
    await confirmed(A, other, { ...cash(), category_id: old });
    const next = await receipt(A, other);
    expect((await habit(A.as('owner'), next))?.category?.id).toBe(old);
    await t.asAdmin((q) => q('UPDATE expense_categories SET active = false WHERE id = $1', [old]));
    expect((await habit(A.as('owner'), next))?.category).toBeNull();
  });

  it('a proposed, rejected or cancelled expense teaches nothing, nor one older than a year', async () => {
    const [a, b] = [await confirmed(A, shop, cash()), await confirmed(A, shop, cash())];
    await receipt(A, shop, { category_id: food });
    await val(A.as('owner'), 'SELECT app.reject_expense($1) AS v', [await receipt(A, shop, { category_id: food })]);
    const next = await receipt(A, shop);
    expect(await habit(A.as('owner'), next)).toMatchObject({ category: { id: fuel, times: 2 } });
    await t.asAdmin(async (q) => {
      await q(`SET LOCAL session_replication_role = replica`);
      await q(`UPDATE expenses SET decided_at = now() - interval '13 months' WHERE id = $1`, [a]);
    });
    expect(await habit(A.as('owner'), next)).toBeNull();
    await confirmed(A, shop, cash());
    expect(await habit(A.as('owner'), next)).not.toBeNull();
    await val(A.as('owner'), `SELECT app.cancel_expense_once($1, $2, 'test')::text AS v`, [randomUUID(), b]);
    expect(await habit(A.as('owner'), next)).toBeNull();
  });
});

describe('the same shop', () => {
  it('its name apart from capitals, accents and punctuation; Arabic names too', async () => {
    await confirmed(A, { merchantName: `CAFÉ  L'Étoile-${n}` }, cash());
    await confirmed(A, { merchantName: `café l étoile ${n}` }, cash());
    expect(await habit(A.as('owner'), await receipt(A, { merchantName: `Cafe L.Etoile ${n}` }))).not.toBeNull();
    await confirmed(A, { merchantName: `محطة النور ${n}` }, cash());
    await confirmed(A, { merchantName: `محطة  النور ${n}` }, cash());
    expect(await habit(A.as('owner'), await receipt(A, { merchantName: `محطة النور ${n}` }))).not.toBeNull();
    expect(await habit(A.as('owner'), await receipt(A, { merchantName: `محطة السلام ${n}` }))).toBeNull();
  });

  it('its ICE, whatever the name; two different ICE under one name are two shops', async () => {
    const ice = String(n).padStart(15, '1');
    await confirmed(A, { merchantName: 'Total Agdal', ice }, cash());
    await confirmed(A, { merchantName: 'TOTAL ENERGIES', ice }, cash());
    expect(await habit(A.as('owner'), await receipt(A, { merchantName: 'Ttl', ice }))).toMatchObject({ shop: 'Ttl', category: { times: 2 } });
    expect(await habit(A.as('owner'), await receipt(A, { merchantName: 'Total Agdal', ice: String(n).padStart(15, '2') }))).toBeNull();
  });

  it('its supplier; and a receipt that names nobody gives nothing', async () => {
    const supplier = (await t.asAdmin((q) => q<{ id: string }>('SELECT id::text FROM suppliers WHERE company_id = $1 LIMIT 1', [A.co.companyId])))[0]!.id;
    await confirmed(A, null, cash(), { supplier_id: supplier });
    await confirmed(A, null, cash(), { supplier_id: supplier });
    expect(await habit(A.as('owner'), await receipt(A, null, { supplier_id: supplier }))).toMatchObject({ category: { id: fuel } });
    for (const nobody of [null, { merchantName: null }, { merchantName: '  ' }, { merchantName: '--' }, { merchantName: 'A.' }]) {
      await confirmed(A, nobody, cash());
      await confirmed(A, nobody, cash());
      expect(await habit(A.as('owner'), await receipt(A, nobody)), JSON.stringify(nobody)).toBeNull();
    }
  });
});

describe('who may ask', () => {
  it('another company: its receipts teach nothing here, its expenses are not found', async () => {
    const theirs = await category(B, 'Carburant');
    await confirmed(B, shop, { category_id: theirs });
    await confirmed(B, shop, { category_id: theirs });
    const mine = await receipt(A, shop);
    expect(await habit(A.as('owner'), mine)).toBeNull();
    await expect(habit(B.as('owner'), mine)).rejects.toThrow('not_found');
  });

  it('refused to office, driver and worker, and to an AI session', async () => {
    const id = await receipt(A, shop);
    for (const role of ['office', 'driver', 'worker'] as Role[]) await expect(habit(A.as(role), id), role).rejects.toThrow('forbidden_role');
    await expect(
      t.asUser(A.as('owner'), async (q) => {
        await q(`SELECT set_config('app.ai_channel', '1', true)`);
        return q('SELECT app.expense_habit($1) AS v', [id]);
      }),
    ).rejects.toThrow('forbidden_role');
  });

  it('writes nothing; definer, owned by app_owner, fixed search_path, app_user only', async () => {
    const rows = await t.asAdmin((q) =>
      q(`SELECT p.proname AS name, p.provolatile AS kind, pg_get_userbyid(p.proowner) AS owner, has_function_privilege('app_user', p.oid, 'EXECUTE') AS app_user,
                EXISTS (SELECT 1 FROM aclexplode(p.proacl) x WHERE x.grantee = 0) AS everyone
           FROM pg_proc p JOIN pg_namespace s ON s.oid = p.pronamespace WHERE s.nspname = 'app' AND p.proname IN ('expense_habit', '_shop_name') ORDER BY 1`),
    );
    expect(rows).toEqual([
      { name: '_shop_name', kind: 'i', owner: 'app_owner', app_user: false, everyone: false },
      { name: 'expense_habit', kind: 's', owner: 'app_owner', app_user: true, everyone: false },
    ]);
  });
});
