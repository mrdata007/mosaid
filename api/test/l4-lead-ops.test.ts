// L4 lead changes on shared ops (PR #54):
//   expenses.list: optional inclusive from / to on expense_date and an offset; old callers unchanged.
//   vat.summary: { year, month } or an inclusive { from, to } (0601); a whole month by range = by month.
//   runBatch: the internal 1,000-row export page, only in the export.read batch and only for the paged lists.
// Fixed past dates, test values only.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDb, type TestDb } from '../../db/src/testing.js';
import { seedInvoicing, type InvoicingCo } from '../../db/test/fixtures/invoicing.js';
import { giveFixtureSupplierTaxId } from '../../db/test/fixtures/ledger-expense.js';
import type { DbPool } from '../src/db.js';
import { EXPORT_PAGE_LIMIT, runBatch, type ExecDeps } from '../src/executor.js';
import { monthDays } from '../src/rows.js';
import { REGISTRY } from '../src/registry/index.js';
import { buildServer } from '../src/server.js';
import { bearer, fakeSessions, poolFor, testConfig } from './helpers.js';

let t: TestDb;
let A: InvoicingCo;
let B: InvoicingCo;
let pool: DbPool;
let app: ReturnType<typeof buildServer>;
let proposedId = '';
const ctx = (c: InvoicingCo, role: 'admin' | 'office' | 'driver') => ({ userId: c.co.userIds[role], companyId: c.co.companyId, deviceId: c.co.deviceId });
let sessions: ReturnType<typeof fakeSessions>;

type Body = { data?: unknown; code?: string };
async function op(name: string, token: string, payload: object = {}): Promise<{ status: number; body: Body }> {
  const res = await app.inject({ method: 'POST', url: `/v1/op/${name}`, headers: bearer(token), payload });
  return { status: res.statusCode, body: res.json() as Body };
}
async function data<T>(name: string, token: string, payload: object = {}): Promise<T> {
  const r = await op(name, token, payload);
  if (r.status !== 200) throw new Error(`${name}: ${r.status} ${JSON.stringify(r.body)}`);
  return r.body.data as T;
}

async function expense(c: InvoicingCo, total: number, vat: number, date: string | null): Promise<string> {
  const id = (
    await t.asUser(ctx(c, 'driver'), (q) =>
      q<{ id: string }>('SELECT app.propose_expense($1, $2, NULL, $3::jsonb)::text AS id', [
        randomUUID(),
        'test/ticket.jpg',
        JSON.stringify({ total_centimes: total, vat_centimes: vat }),
      ]),
    )
  )[0]!.id;
  if (date) {
    // 1599: vat.summary counts an expense only when its VAT is recoverable (a supplier with an ICE and an IF)
    await t.asUser(ctx(c, 'admin'), (q) => q(`SELECT app.confirm_expense($1, $2::jsonb)`, [id, JSON.stringify({ expense_date: date, paid_from: 'bank', supplier_id: c.p.supplier })]));
  }
  return id;
}

beforeAll(async () => {
  t = await createTestDb();
  A = await seedInvoicing(t, 'Atelier L4-A');
  B = await seedInvoicing(t, 'Atelier L4-B');
  for (const c of [A, B]) await giveFixtureSupplierTaxId(t, c.p.supplier);
  sessions = fakeSessions({ admin: ctx(A, 'admin'), office: ctx(A, 'office'), driver: ctx(A, 'driver'), other: ctx(B, 'admin') });
  pool = poolFor(t, 4);
  app = buildServer({ db: pool, config: testConfig(), sessions });
  await app.ready();
  // March 2025: the 1st, the 10th twice, the 20th; April the 2nd; one proposal without a date.
  await expense(A, 12000, 2000, '2025-03-01');
  await expense(A, 6000, 1000, '2025-03-10');
  await expense(A, 1200, 200, '2025-03-10');
  await expense(A, 2400, 400, '2025-03-20');
  await expense(A, 3600, 600, '2025-04-02');
  proposedId = await expense(A, 999, 0, null);
  await expense(B, 50000, 5000, '2025-03-10');
});
afterAll(async () => {
  await app.close();
  await pool.end();
  await t.db.close();
});

type Expense = { id: string; status: string; expenseDate: string | null; totalCentimes: number };

describe('expenses.list: inclusive range and offset', () => {
  it('old callers: {} and { status, limit } answer as before (the dateless proposal included)', async () => {
    const all = await data<Expense[]>('expenses.list', 'admin', {});
    expect(all).toHaveLength(6);
    expect(all.some((e) => e.id === proposedId && e.expenseDate === null)).toBe(true);
    const confirmed = await data<Expense[]>('expenses.list', 'admin', { status: 'confirmed', limit: 2 });
    expect(confirmed.map((e) => e.expenseDate)).toEqual(['2025-04-02', '2025-03-20']);
  });

  it('from / to are inclusive on expense_date; an expense without a date is left out', async () => {
    const march = await data<Expense[]>('expenses.list', 'admin', { from: '2025-03-01', to: '2025-03-31' });
    expect(march.map((e) => e.expenseDate)).toEqual(['2025-03-20', '2025-03-10', '2025-03-10', '2025-03-01']);
    expect(march.map((e) => e.totalCentimes).reduce((a, b) => a + b, 0)).toBe(12000 + 6000 + 1200 + 2400);
    expect((await data<Expense[]>('expenses.list', 'admin', { from: '2025-03-10', to: '2025-03-10' })).map((e) => e.totalCentimes).sort()).toEqual([1200, 6000]);
    expect((await data<Expense[]>('expenses.list', 'admin', { from: '2025-04-01' })).map((e) => e.expenseDate)).toEqual(['2025-04-02']);
    expect((await data<Expense[]>('expenses.list', 'admin', { to: '2025-03-01' })).map((e) => e.expenseDate)).toEqual(['2025-03-01']);
    expect(await data('expenses.list', 'admin', { from: '2025-05-01', to: '2025-05-31' })).toEqual([]);
  });

  it('offset pages the same order without gaps or repeats', async () => {
    const range = { from: '2025-03-01', to: '2025-04-30' };
    const whole = await data<Expense[]>('expenses.list', 'admin', range);
    const pages: Expense[] = [];
    for (let offset = 0; offset < 10; offset += 2) pages.push(...(await data<Expense[]>('expenses.list', 'admin', { ...range, offset, limit: 2 })));
    expect(pages.map((e) => e.id)).toEqual(whole.map((e) => e.id));
    expect(await data('expenses.list', 'admin', { ...range, offset: 5 })).toEqual([]);
  });

  it('bad input -> 400; another company sees only its own; no expenses.view -> 403', async () => {
    expect((await op('expenses.list', 'admin', { offset: -1 })).status).toBe(400);
    expect((await op('expenses.list', 'admin', { from: '2025-02-30' })).status).toBe(400);
    expect((await op('expenses.list', 'admin', { limit: 201 })).status).toBe(400);
    expect((await data<Expense[]>('expenses.list', 'other', { from: '2025-03-01', to: '2025-03-31' })).map((e) => e.totalCentimes)).toEqual([50000]);
    expect((await op('expenses.list', 'office', { from: '2025-03-01' })).body.code).toBe('forbidden_role');
  });
});

type Vat = { lines: { side: string; source: string; vatRateBp: number | null; baseHtCentimes: number; vatCentimes: number }[]; settled: { side: string; vatCentimes: number }[]; openingSettled: { side: string; vatCentimes: number }[] };

describe('vat.summary: { year, month } or { from, to }', () => {
  it('a whole month by range = the same month (March and April 2025, an empty month)', async () => {
    for (const [year, month] of [[2025, 3], [2025, 4], [2025, 2]] as const) {
      const [from, to] = monthDays(year, month);
      const byMonth = await data<Vat>('vat.summary', 'admin', { year, month });
      expect(await data<Vat>('vat.summary', 'admin', { from, to }), from).toEqual(byMonth);
    }
    expect(await data<Vat>('vat.summary', 'admin', { year: 2025, month: 3 })).toEqual({
      lines: [{ side: 'deductible', source: 'expense', vatRateBp: null, baseHtCentimes: 10000 + 5000 + 1000 + 2000, vatCentimes: 3600 }],
      settled: [{ side: 'deductible', vatCentimes: 3600 }],
      openingSettled: [],
    });
  });

  it('a partial month sums only its days (both ends counted)', async () => {
    expect(await data<Vat>('vat.summary', 'admin', { from: '2025-03-02', to: '2025-03-10' })).toEqual({
      lines: [{ side: 'deductible', source: 'expense', vatRateBp: null, baseHtCentimes: 5000 + 1000, vatCentimes: 1200 }],
      settled: [{ side: 'deductible', vatCentimes: 1200 }],
      openingSettled: [],
    });
    expect(await data<Vat>('vat.summary', 'admin', { from: '2025-03-21', to: '2025-04-01' })).toEqual({ lines: [], settled: [], openingSettled: [] });
  });

  it('refuses a reversed range, mixed shapes and out-of-range years (400); no vat.view -> 403', async () => {
    expect((await op('vat.summary', 'admin', { from: '2025-03-02', to: '2025-03-01' })).status).toBe(400);
    expect((await op('vat.summary', 'admin', { year: 2025, month: 3, from: '2025-03-01', to: '2025-03-31' })).status).toBe(400);
    expect((await op('vat.summary', 'admin', { from: '1999-12-31', to: '2000-01-31' })).status).toBe(400);
    expect((await op('vat.summary', 'admin', { from: '2025-03-01' })).status).toBe(400);
    expect((await op('vat.summary', 'office', { from: '2025-03-01', to: '2025-03-31' })).body.code).toBe('forbidden_role');
  });

  it('monthDays: first and last day, leap years included', () => {
    expect(monthDays(2024, 2)).toEqual(['2024-02-01', '2024-02-29']);
    expect(monthDays(2025, 2)).toEqual(['2025-02-01', '2025-02-28']);
    expect(monthDays(2025, 4)).toEqual(['2025-04-01', '2025-04-30']);
    expect(monthDays(2025, 12)).toEqual(['2025-12-01', '2025-12-31']);
  });
});

describe('runBatch: the internal export page', () => {
  const deps = (): ExecDeps => ({ pool, sessions, now: () => new Date() });
  const exportGate = { name: 'export.read', shop: true, stepUp: false };
  const customers = REGISTRY.get('customers.list')!;

  beforeAll(async () => {
    await t.asAdmin((q) =>
      q(`INSERT INTO customers(company_id,created_by,photo_path,name) SELECT $1,$2,'seed','Page ' || lpad(n::text,5,'0') FROM generate_series(1,1100) n`, [
        A.co.companyId,
        A.co.userIds.owner,
      ]),
    );
  });

  const page = (gate: typeof exportGate, input: object, exportPage: boolean, entry = customers) =>
    runBatch(deps(), 'admin', gate, {}, (tx) => tx.run(entry, input, { exportPage }) as Promise<{ rows: { name: string }[]; total: number }>, {
      commit: false,
      allowEntry: () => true,
    });
  const query = { search: { field: 'name', text: 'Page ' }, sort: { field: 'name', dir: 'asc' } };

  it('export.read + a paged list: 1,000 rows from the offset, the public input still at limit 80', async () => {
    const first = await page(exportGate, { ...query, limit: 80, offset: 0 }, true);
    expect(first.total).toBe(1100);
    expect(first.rows).toHaveLength(EXPORT_PAGE_LIMIT);
    expect(first.rows[0]!.name).toBe('Page 00001');
    expect(first.rows.at(-1)!.name).toBe('Page 01000');
    const rest = await page(exportGate, { ...query, limit: 80, offset: 1000 }, true);
    expect(rest.rows.map((r) => r.name)).toEqual(Array.from({ length: 100 }, (_, i) => `Page ${String(1001 + i).padStart(5, '0')}`));
  });

  it('without the option: the public 80', async () => {
    expect((await page(exportGate, { ...query, offset: 0 }, false)).rows).toHaveLength(80);
  });

  it('the public input is checked as sent: limit 81 -> 400 even with the option', async () => {
    await expect(page(exportGate, { ...query, limit: 81 }, true)).rejects.toMatchObject({ status: 400, code: 'invalid_input' });
  });

  it('refused (a bug, 500) in any other batch or for an op outside the paged lists', async () => {
    await expect(page({ ...exportGate, name: 'imports.run' }, query, true)).rejects.toThrow('export_page_refused:customers.list');
    await expect(page(exportGate, {}, true, REGISTRY.get('expenses.list')!)).rejects.toThrow('export_page_refused:expenses.list');
  });

  it('the caller gates still apply: a role without the list right (driver: no partners.view) -> 403', async () => {
    await expect(
      runBatch(deps(), 'driver', exportGate, {}, (tx) => tx.run(customers, { ...query, limit: 80 }, { exportPage: true }), {
        commit: false,
        allowEntry: () => true,
      }),
    ).rejects.toThrow('forbidden_role');
  });
});
