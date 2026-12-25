// Plan 3 Task 13: expenses by photo, other project costs.
//   propose_expense (expenses.draft, shop-safe): never moves cash, never fails on content
//   (needs_check + reason, what was sent kept in `sent`), idempotent on client_event_id; the drafting
//   role cannot read it back (expenses.view). confirm_expense (expenses.confirm): numbered (series
//   'expense'), cash -> cash ledger ('expense', -), project open. Confirmed rows immutable except
//   project_id.
//   project_actuals.other_centimes = confirmed supplier-invoice lines without an item on the project
//   (invoices +, credit notes -) + confirmed expenses on the project, on the company basis (TTC, or
//   total - VAT under 'ht').
//
// Hand-computed (project of Plan 2 Task 8: materials 207000 + labour 70000 = 277000):
//   expense 24000 / 4000, 'Transport' line 6000 / 1000, supplier credit-note line 1200 / 200.
//   ttc: other = 24000 + 6000 - 1200 = 28800; total 305800; sale 600000 - VAT 100000 = 500000;
//        margin 500000 - 305800 = 194200; bp = 194200 x 10000 / 500000 = 3884.
//   ht:  other = 20000 + 5000 - 1000 = 24000.
// Fixed past dates; test rate 2000 bp (test value only).
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedCatalog, seedCompany, seedPartners, seedProduction, type Role, type SeededCatalog, type SeededCompany, type SeededPartners } from '../src/seed.js';
import { createTestDb, type TestDb, type UserCtx } from '../src/testing.js';
import { useAndConfirm } from './fixtures/estimate.js';
import { acceptPendingSteps } from './fixtures/steps.js';
import { useSeedCostBasis } from '../src/seed.js';

// S4: new companies are 'ht' (0727). This suite models an outside-VAT company, stock valued TTC: its pinned
// numbers include the VAT, so it seeds 'ttc' explicitly (the HT behaviour is in cost-basis-default.test.ts).
useSeedCostBasis('ttc');

let t: TestDb;
let B: SeededCompany;

beforeAll(async () => {
  t = await createTestDb();
  B = await seedCompany(t, 'Atelier B');
});

afterAll(async () => {
  await t.db.close();
});

interface Co {
  co: SeededCompany;
  cat: SeededCatalog;
  p: SeededPartners;
  as: (role: Role) => UserCtx;
  register: string;
  category: string;
}

let n = 0;
async function fresh(basis: 'ttc' | 'ht' = 'ttc'): Promise<Co> {
  n += 1;
  const co = await seedCompany(t, `Atelier X${n}`);
  const as = (role: Role): UserCtx => ({ userId: co.userIds[role], companyId: co.companyId });
  if (basis === 'ht') await t.asUser(as('owner'), (q) => q(`SELECT app.set_company_cost_basis('ht')`));
  const cat = await seedCatalog(t, co.companyId);
  const p = await seedPartners(t, co);
  const register = await val<string>(as('admin'), `SELECT app.create_cash_register('Caisse')::text AS v`);
  await t.asUser(as('admin'), (q) => q(`SELECT app.post_cash_movement($1, 'opening', 100000, '2025-01-01')`, [register]));
  const category = (
    await t.asUser(as('admin'), (q) =>
      q<{ id: string }>(
        `INSERT INTO expense_categories (company_id, name, icon) VALUES ($1, 'Carburant', 'icons/fuel.svg') RETURNING id::text AS id`,
        [co.companyId],
      ),
    )
  )[0]!.id;
  return { co, cat, p, as, register, category };
}

async function val<T>(c: UserCtx, sql: string, params: unknown[] = []): Promise<T> {
  const rows = await t.asUser(c, (q) => q<{ v: T }>(sql, params));
  return rows[0]!.v;
}

const propose = (c: UserCtx, fields: object, event = crypto.randomUUID(), photo: string | null = 'test/ticket.jpg', ai: string | null = null): Promise<string> =>
  val<string>(c, 'SELECT app.propose_expense($1, $2, $3, $4::jsonb)::text AS v', [event, photo, ai, JSON.stringify(fields)]);

const confirm = (c: UserCtx, id: string, fields: object): Promise<number> =>
  val<number>(c, 'SELECT app.confirm_expense($1, $2::jsonb) AS v', [id, JSON.stringify(fields)]);

async function balance(register: string): Promise<number> {
  const rows = await t.asAdmin((q) =>
    q<{ b: string }>('SELECT coalesce(sum(amount_centimes), 0)::text AS b FROM cash_movements WHERE register_id = $1', [register]),
  );
  return Number(rows[0]!.b);
}

async function expense(id: string): Promise<{ status: string; check_reason: string | null; number: number | null; sent: unknown }> {
  const rows = await t.asAdmin((q) =>
    q<{ status: string; check_reason: string | null; number: number | null; sent: unknown }>(
      'SELECT status::text, check_reason, number, sent FROM expenses WHERE id = $1',
      [id],
    ),
  );
  return rows[0]!;
}

async function createProject(c: UserCtx, name: string): Promise<string> {
  return val<string>(c, `SELECT app.create_project($1, 'test/p.jpg')::text AS v`, [name]);
}

describe('proposal (driver, shop-safe)', () => {
  let c: Co;

  beforeAll(async () => {
    c = await fresh();
  });

  it('driver proposes {24000, 4000} -> proposed; cash unchanged; driver reads 0 rows; same client_event_id -> 1 row', async () => {
    const event = crypto.randomUUID();
    const id = await propose(c.as('driver'), { total_centimes: 24000, vat_centimes: 4000 }, event);
    expect(await expense(id)).toMatchObject({ status: 'proposed', check_reason: null, number: null });
    expect(await balance(c.register)).toBe(100000);
    expect((await t.asUser(c.as('driver'), (q) => q('SELECT id FROM expenses'))).length).toBe(0);
    expect(await propose(c.as('driver'), { total_centimes: 1 }, event)).toBe(id);
    const count = await t.asAdmin((q) => q<{ n: number }>('SELECT count(*)::int AS n FROM expenses WHERE client_event_id = $1', [event]));
    expect(count[0]!.n).toBe(1);
  });

  it('no photo -> invalid_event; an unknown key -> invalid_event; no client_event_id -> invalid_event', async () => {
    await expect(propose(c.as('driver'), { total_centimes: 1 }, crypto.randomUUID(), null)).rejects.toThrow('invalid_event');
    await expect(propose(c.as('driver'), { total_centimes: 1 }, crypto.randomUUID(), '  ')).rejects.toThrow('invalid_event');
    await expect(propose(c.as('driver'), { amount: 1 })).rejects.toThrow('invalid_event');
    await expect(
      t.asUser(c.as('driver'), (q) => q(`SELECT app.propose_expense(NULL, 'test/t.jpg', NULL, '{}'::jsonb)`)),
    ).rejects.toThrow('invalid_event');
  });

  it("total_centimes 'abc' -> needs_check / unreadable, what was sent kept; VAT above total -> needs_check / invalid_amount", async () => {
    const id = await propose(c.as('driver'), { total_centimes: 'abc', vat_centimes: 4000 });
    expect(await expense(id)).toMatchObject({
      status: 'needs_check',
      check_reason: 'unreadable',
      sent: { total_centimes: 'abc', vat_centimes: 4000 },
    });
    const id2 = await propose(c.as('driver'), { total_centimes: 1000, vat_centimes: 1001 });
    expect(await expense(id2)).toMatchObject({ status: 'needs_check', check_reason: 'invalid_amount' });
    const id3 = await propose(c.as('driver'), { total_centimes: 1000, category_id: crypto.randomUUID() });
    expect(await expense(id3)).toMatchObject({ status: 'needs_check', check_reason: 'unknown_category' });
    expect(await balance(c.register)).toBe(100000);
  });

  it('worker (no expenses.draft) -> forbidden_role; office may propose but not confirm', async () => {
    await expect(propose(c.as('worker'), { total_centimes: 1 })).rejects.toThrow('forbidden_role');
    const id = await propose(c.as('office'), { total_centimes: 1 });
    await expect(confirm(c.as('office'), id, {})).rejects.toThrow('forbidden_role');
    expect((await t.asUser(c.as('office'), (q) => q('SELECT id FROM expenses'))).length).toBe(0);
  });

  it('categories: every member reads them; only expenses.confirm writes', async () => {
    expect((await t.asUser(c.as('driver'), (q) => q('SELECT id FROM expense_categories'))).length).toBe(1);
    expect((await t.asUser(c.as('worker'), (q) => q('SELECT id FROM expense_categories'))).length).toBe(1);
    await expect(
      t.asUser(c.as('office'), (q) =>
        q(`INSERT INTO expense_categories (company_id, name, icon) VALUES ($1, 'X', 'icons/x.svg')`, [c.co.companyId]),
      ),
    ).rejects.toThrow(/row-level security/);
    expect((await t.asUser(c.as('office'), (q) => q(`UPDATE expense_categories SET name = 'Y' RETURNING id`))).length).toBe(0);
  });
});

describe('confirmation (admin)', () => {
  let c: Co;
  let PRJ: string;

  beforeAll(async () => {
    c = await fresh();
    PRJ = await createProject(c.as('owner'), 'Chantier');
  });

  it('confirmed from a register holding 100000, on PRJ -> number 1; register 76000; ledger expense -24000', async () => {
    const id = await propose(c.as('driver'), { total_centimes: 24000, vat_centimes: 4000 });
    const num = await confirm(c.as('admin'), id, {
      expense_date: '2025-03-10',
      category_id: c.category,
      paid_from: 'cash',
      cash_register_id: c.register,
      project_id: PRJ,
    });
    expect(num).toBe(1);
    expect(await balance(c.register)).toBe(76000);
    const led = await t.asAdmin((q) =>
      q<{ kind: string; a: string; s: string }>(
        `SELECT kind, amount_centimes::text AS a, source_type AS s FROM cash_movements WHERE register_id = $1 AND kind = 'expense'`,
        [c.register],
      ),
    );
    expect(led).toEqual([{ kind: 'expense', a: '-24000', s: 'expense' }]);
    expect(await expense(id)).toMatchObject({ status: 'confirmed', number: 1 });
    await expect(confirm(c.as('admin'), id, {})).rejects.toThrow('already_decided');
  });

  it('VAT 24001 on 24000 -> invalid_amount; total 0 -> invalid_amount; no date / future date -> invalid_date; cash without register -> invalid_event', async () => {
    const id = await propose(c.as('driver'), { total_centimes: 24000, vat_centimes: 4000 });
    const base = { expense_date: '2025-03-10', paid_from: 'bank' };
    await expect(confirm(c.as('admin'), id, { ...base, vat_centimes: 24001 })).rejects.toThrow('invalid_amount');
    await expect(confirm(c.as('admin'), id, { ...base, total_centimes: 0, vat_centimes: 0 })).rejects.toThrow('invalid_amount');
    await expect(confirm(c.as('admin'), id, { paid_from: 'bank' })).rejects.toThrow('invalid_date');
    await expect(confirm(c.as('admin'), id, { ...base, expense_date: '2999-01-01' })).rejects.toThrow('invalid_date');
    await expect(confirm(c.as('admin'), id, { ...base, paid_from: 'cash' })).rejects.toThrow('invalid_event');
    await expect(confirm(c.as('admin'), id, { ...base, cash_register_id: c.register })).rejects.toThrow('invalid_event');
    await expect(confirm(c.as('admin'), id, { ...base, vat_rate_bp: 10001 })).rejects.toThrow('invalid_rate');
    await expect(confirm(c.as('admin'), id, { ...base, total_centimes: '1' })).rejects.toThrow('invalid_event');
    await expect(confirm(c.as('admin'), id, { ...base, colour: 'red' })).rejects.toThrow('invalid_event');
    expect(await expense(id)).toMatchObject({ status: 'proposed' });
  });

  it('cash above the register balance -> insufficient_cash, nothing confirmed', async () => {
    const id = await propose(c.as('driver'), { total_centimes: 76001, vat_centimes: 0 });
    await expect(
      confirm(c.as('admin'), id, { expense_date: '2025-03-11', paid_from: 'cash', cash_register_id: c.register }),
    ).rejects.toThrow('insufficient_cash');
    expect(await expense(id)).toMatchObject({ status: 'proposed', number: null });
    expect(await balance(c.register)).toBe(76000);
  });

  it('onto a cancelled project -> project_closed', async () => {
    const dead = await createProject(c.as('owner'), 'Abandonné');
    await t.asUser(c.as('owner'), (q) => q(`SELECT app.cancel_project($1, 'test')`, [dead]));
    const id = await propose(c.as('driver'), { total_centimes: 1000, vat_centimes: 0 });
    await expect(confirm(c.as('admin'), id, { expense_date: '2025-03-12', paid_from: 'bank', project_id: dead })).rejects.toThrow(
      'project_closed',
    );
  });

  it('a rejected expense counts nowhere; rejecting twice -> already_decided; its AI proposal is rejected', async () => {
    const ai = await val<string>(c.as('driver'), `SELECT app.log_ai_proposal('expense', NULL, 'test-model', 1, 1, 0, '{}'::jsonb)::text AS v`);
    const id = await propose(c.as('driver'), { total_centimes: 5000, vat_centimes: 0, project_id: PRJ, paid_from: 'cash' }, crypto.randomUUID(), 'test/t.jpg', ai);
    await t.asUser(c.as('admin'), (q) => q('SELECT app.reject_expense($1)', [id]));
    await expect(t.asUser(c.as('admin'), (q) => q('SELECT app.reject_expense($1)', [id]))).rejects.toThrow('already_decided');
    await expect(confirm(c.as('admin'), id, {})).rejects.toThrow('already_decided');
    expect(await expense(id)).toMatchObject({ status: 'rejected', number: null });
    expect(await balance(c.register)).toBe(76000);
    const st = await t.asAdmin((q) => q<{ s: string }>('SELECT status::text AS s FROM ai_proposals WHERE id = $1', [ai]));
    expect(st[0]!.s).toBe('rejected');
    const other = await t.asUser(c.as('owner'), (q) => q<{ o: string }>('SELECT (app.project_actuals($1)).other_centimes::text AS o', [PRJ]));
    expect(other[0]!.o).toBe('24000');
    // One AI proposal, one document.
    await expect(propose(c.as('driver'), { total_centimes: 1 }, crypto.randomUUID(), 'test/t.jpg', ai)).rejects.toThrow('document_linked');
  });

  it('confirmed: as app_owner, update total / delete -> immutable_row; project_id may change (assign_cost_to_project)', async () => {
    const id = (await t.asAdmin((q) => q<{ id: string }>(`SELECT id::text FROM expenses WHERE company_id = $1 AND number = 1`, [c.co.companyId])))[0]!.id;
    for (const sql of ['UPDATE expenses SET total_centimes = 1 WHERE id = $1', 'DELETE FROM expenses WHERE id = $1']) {
      await expect(
        t.asAdmin(async (q) => {
          await q('SET LOCAL ROLE app_owner');
          await q(sql, [id]);
        }),
      ).rejects.toThrow('immutable_row');
    }
    const P2 = await createProject(c.as('owner'), 'Autre chantier');
    await t.asUser(c.as('owner'), (q) => q(`SELECT app.assign_cost_to_project('expense', $1, $2)`, [id, P2]));
    const o = async (prj: string): Promise<string> =>
      (await t.asUser(c.as('owner'), (q) => q<{ o: string }>('SELECT (app.project_actuals($1)).other_centimes::text AS o', [prj])))[0]!.o;
    expect([await o(PRJ), await o(P2)]).toEqual(['0', '24000']);
    await expect(t.asUser(c.as('owner'), (q) => q(`SELECT app.assign_cost_to_project('payment', $1, $2)`, [id, P2]))).rejects.toThrow(
      'invalid_event',
    );
    await expect(t.asUser(c.as('office'), (q) => q(`SELECT app.assign_cost_to_project('expense', $1, $2)`, [id, PRJ]))).rejects.toThrow(
      'forbidden_role',
    );
    const proposed = await propose(c.as('driver'), { total_centimes: 1 });
    await expect(t.asUser(c.as('owner'), (q) => q(`SELECT app.assign_cost_to_project('expense', $1, $2)`, [proposed, PRJ]))).rejects.toThrow(
      'invalid_transition',
    );
  });

  it("B's admin on A's expense -> not_found", async () => {
    const id = await propose(c.as('driver'), { total_centimes: 1 });
    const bAdmin: UserCtx = { userId: B.userIds.admin, companyId: B.companyId };
    await expect(confirm(bAdmin, id, { expense_date: '2025-03-10', paid_from: 'bank' })).rejects.toThrow('not_found');
    await expect(t.asUser(bAdmin, (q) => q('SELECT app.reject_expense($1)', [id]))).rejects.toThrow('not_found');
    expect((await t.asUser(bAdmin, (q) => q('SELECT id FROM expenses'))).length).toBe(0);
  });
});

describe('other project costs in project_actuals', () => {
  /** Plan 2 Task 8 actuals in a fresh company: materials 207000, labour 70000 -> cost 277000. */
  async function projectWithCost(basis: 'ttc' | 'ht'): Promise<{ c: Co; project: string }> {
    const c = await fresh(basis);
    const prod = await seedProduction(t, c.co.companyId);
    const office: UserCtx = { ...c.as('office'), deviceId: c.co.deviceId };
    const worker: UserCtx = { ...c.as('worker'), deviceId: c.co.deviceId };
    const project = await createProject(office, 'Bureau Idrissi');
    for (const [qty, value] of [
      ['10', 100000],
      ['30', 360000],
    ] as const) {
      await t.asUser(office, (q) =>
        q(`SELECT app.post_stock_movement_once(NULL, $1, $2, NULL, 'receipt', $3::numeric, $4::bigint, 'test', NULL)`, [c.cat.wood, c.cat.warehouse, qty, value]),
      );
    }
    const run = await val<string>(office, 'SELECT app.create_production_run($1, 1::numeric, $2)::text AS v', [prod.product, project]);
    await useAndConfirm(t, { office, worker }, run, c.cat.wood, c.cat.piece, '20', prod.e1);
    const ret = await val<string>(worker, `SELECT app.propose_material_usage($1, $2, $3, $4, 2, 'returned', 'tap_count', $5)::text AS v`, [
      crypto.randomUUID(),
      run,
      c.cat.wood,
      c.cat.piece,
      prod.e1,
    ]);
    await t.asUser(office, (q) => q('SELECT app.confirm_material_usage($1)', [ret]));
    const day = Date.UTC(2026, 2, 3, 7, 0, 0);
    const at = (m: number): string => new Date(day + m * 60_000).toISOString();
    const ev = (step: string, emp: string, kind: string, when: string): Promise<unknown> =>
      t.asUser(worker, (q) =>
        q('SELECT app.record_step_event($1, $2, $3, $4, $5::app.step_event_kind, $6::timestamptz)', [crypto.randomUUID(), run, step, emp, kind, when]),
      );
    await ev(prod.s1, prod.e1, 'start', at(0));
    await ev(prod.s1, prod.e1, 'finish', at(300));
    await ev(prod.s2, prod.e2, 'start', at(0));
    await ev(prod.s2, prod.e2, 'finish', at(600));
    await acceptPendingSteps(t, office, run);
    return { c, project };
  }

  /** Expense 24000 / 4000, 'Transport' line 6000 / 1000, supplier credit-note line 1200 / 200, all on the project. */
  async function addOtherCosts(c: Co, project: string): Promise<void> {
    const admin = c.as('admin');
    const e = await propose(c.as('driver'), { total_centimes: 24000, vat_centimes: 4000 });
    await confirm(admin, e, { expense_date: '2025-03-10', paid_from: 'bank', project_id: project });
    const supplierDoc = async (kind: string, ref: string, total: number, vat: number, description: string): Promise<void> => {
      const id = await val<string>(
        admin,
        `SELECT app.propose_supplier_invoice($1, 'test/f.jpg', NULL, $2::jsonb, $3::jsonb, $4::app.payable_kind)::text AS v`,
        [
          crypto.randomUUID(),
          JSON.stringify({ supplier_id: c.p.supplier, supplier_ref: ref, invoice_date: '2025-03-10', total_centimes: total, vat_centimes: vat }),
          JSON.stringify([{ description, line_total_centimes: total, vat_centimes: vat, vat_rate_bp: 2000, project_id: project }]),
          kind,
        ],
      );
      await t.asUser(admin, (q) => q('SELECT app.confirm_supplier_invoice($1)', [id]));
    };
    await supplierDoc('invoice', 'F-T1', 6000, 1000, 'Transport');
    await supplierDoc('credit_note', 'AV-T1', 1200, 200, 'Remise transport');
  }

  const actuals = async (c: Co, project: string): Promise<Record<string, number>> => {
    const r = (
      await t.asUser(c.as('owner'), (q) =>
        q<Record<string, string>>(
          `SELECT other_centimes::text AS other, total_cost_centimes::text AS total, gross_margin_centimes::text AS margin,
                  gross_margin_bp::text AS bp
             FROM app.project_actuals($1)`,
          [project],
        ),
      )
    )[0]!;
    return Object.fromEntries(Object.entries(r).map(([k, v]) => [k, Number(v)]));
  };

  it('ttc: accepted at 600000 / VAT 100000 -> other 28800, total 305800, margin 194200, 3884 bp', async () => {
    const { c, project } = await projectWithCost('ttc');
    await t.asUser(c.as('office'), (q) => q('SELECT app.accept_project($1, 600000, 100000)', [project]));
    expect(await actuals(c, project)).toEqual({ other: 0, total: 277000, margin: 223000, bp: 4460 });
    await addOtherCosts(c, project);
    expect(await actuals(c, project)).toEqual({ other: 28800, total: 305800, margin: 194200, bp: 3884 });
  });

  it('ht: the same three documents -> other 24000', async () => {
    const { c, project } = await projectWithCost('ht');
    await t.asUser(c.as('office'), (q) => q('SELECT app.accept_project($1, 600000, 100000)', [project]));
    await addOtherCosts(c, project);
    expect((await actuals(c, project)).other).toBe(24000);
  });

  it('a project with no such documents: unchanged (277000, 4460 bp at sale 500000)', async () => {
    const { c, project } = await projectWithCost('ttc');
    await t.asUser(c.as('office'), (q) => q('SELECT app.accept_project($1, 500000)', [project]));
    expect(await actuals(c, project)).toEqual({ other: 0, total: 277000, margin: 223000, bp: 4460 });
  });
});
