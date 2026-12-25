// Ledger Task 7 (0236): stock and production post to the ledger, once a month (default) or per movement.
// Plan: docs/superpowers/plans/2026-11-20-plan-ledger-cgnc.md, D3 + D4 + Task 7.
// Money is the stored value of each movement (hand-computed below, never recomputed by the ledger).
//   monthly, March 2025: goods opening 50 000 + receipt 100 000 - delivery 40 000 = 110 000 (3111);
//     raw material received 300 000, 207 000 issued to a run = 93 000 (3121); run output 277 000 (3151).
//     Entry: Dr 3111 110 000, 3121 93 000, 3151 277 000 / Cr 8900 50 000, 6114 60 000, 61241 93 000, 71321 277 000.
//   per_move: one entry per movement, read from the sign of the stored value.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedCatalog, seedChair, seedCompany, seedProduction, type Role, type SeededCatalog, type SeededCompany } from '../src/seed.js';
import { createTestDb, expectLedgerClean, ledgerOn, lockPeriodForTest, type TestDb, type UserCtx } from '../src/testing.js';

let t: TestDb;
const as = (c: SeededCompany, role: Role): UserCtx => ({ userId: c.userIds[role], companyId: c.companyId });

interface Co {
  co: SeededCompany;
  cat: SeededCatalog;
  chair: string;
  raw: string;
  project: string;
  owner: UserCtx;
}
let M: Co; // monthly (default mode)
let P: Co; // per_move, basis ht
let X: Co; // per_move, basis ttc
let Z: Co; // ledger off
let S: Co; // monthly, books start 2025-03-01 (stock before it belongs to the carry-in)
let F: Co; // monthly, books start 2025-03-01, goods sold in the month they were entered

async function adm<T>(c: Co, fn: (q: TestDb['db']['query']) => Promise<T>): Promise<T> {
  return t.asAdmin(async (q) => {
    await q(`SELECT set_config('app.user_id', $1, true)`, [c.owner.userId]);
    await q(`SELECT set_config('app.company_id', $1, true)`, [c.co.companyId]);
    return fn(q);
  });
}
async function rows<T extends object>(sql: string, params: unknown[] = []): Promise<T[]> {
  return t.asAdmin((q) => q<T>(sql, params));
}

async function company(name: string, o: { basis?: 'ht' | 'ttc'; mode?: 'monthly' | 'per_move'; live?: boolean; start?: string }): Promise<Co> {
  const co = await seedCompany(t, name);
  const cat = await seedCatalog(t, co.companyId);
  const prod = await seedProduction(t, co.companyId);
  const chair = await seedChair(t, co.companyId, cat, prod.product);
  const owner = as(co, 'owner');
  const raw = (
    await rows<{ id: string }>(
      `INSERT INTO items (company_id, code, name, photo_path, base_unit_id) VALUES ($1, 'RAW', 'Matière', 'test/raw.jpg', $2) RETURNING id::text AS id`,
      [co.companyId, cat.piece],
    )
  )[0]!.id;
  const project = (
    await rows<{ id: string }>(
      `INSERT INTO projects (company_id, number, year, name, photo_path, created_by) VALUES ($1, 1, 2025, 'Chantier', 'file:x', $2) RETURNING id::text AS id`,
      [co.companyId, co.userIds.owner],
    )
  )[0]!.id;
  await rows(`UPDATE companies SET cost_basis = $2::app.cost_basis WHERE id = $1`, [co.companyId, o.basis ?? 'ht']);
  if (o.live !== false) {
    await ledgerOn(t, co.companyId, o.start);
    if (o.mode === 'per_move') await rows(`UPDATE ledger_settings SET stock_posting = 'per_move' WHERE company_id = $1`, [co.companyId]);
  }
  const c: Co = { co, cat, chair, raw, project, owner };
  if (o.live !== false) {
    // RAW is a raw material (frozen before its first movement); WOOD and SCREW stay goods; CHAIR is finished (product link).
    await rows(`INSERT INTO ledger_item_natures (company_id, item_id, nature) VALUES ($1, $2, 'raw_material')`, [co.companyId, raw]);
  }
  return c;
}

/** Internal posting (any movement type), dated. Value NULL for outbound types and returns. */
async function mv(
  c: Co, type: string, item: string, qty: number, value: number | null, at = new Date().toISOString(),
  opts: { location?: string; project?: string | null; vat?: number } = {},
): Promise<string> {
  const r = await adm(c, (q) =>
    q<{ id: string }>(
      `SELECT app._post_stock_movement($1, $2, NULL, $3::app.movement_type, $4::numeric, $5::bigint, 'test', NULL, $6, $7::timestamptz, $8::bigint)::text AS id`,
      [item, opts.location ?? c.cat.warehouse, type, qty, value, opts.project ?? null, at, opts.vat ?? 0],
    ),
  );
  return r[0]!.id;
}
const own = <T>(c: Co, fn: (q: TestDb['db']['query']) => Promise<T>) => t.asUser(c.owner, fn);

interface Line { code: string; debit: string; credit: string; project: string | null }
async function entryLines(entryId: string): Promise<Line[]> {
  return rows<Line>(
    `SELECT a.code, l.debit_centimes::text AS debit, l.credit_centimes::text AS credit, l.project_id::text AS project
       FROM ledger_lines l JOIN ledger_accounts a ON a.id = l.account_id WHERE l.entry_id = $1 ORDER BY l.line_no`,
    [entryId],
  );
}
async function entriesOf(source: string): Promise<{ id: string; journal: string; date: string }[]> {
  return rows(
    `SELECT e.id::text, j.code AS journal, e.entry_date::text AS date FROM ledger_entries e JOIN ledger_journals j ON j.id = e.journal_id
      WHERE e.source_type = 'stock_movement' AND e.source_id = $1 ORDER BY e.seq`,
    [source],
  );
}
async function reason(source: string): Promise<string | undefined> {
  return (await rows<{ reason: string }>(`SELECT reason FROM ledger_source_events WHERE source_type = 'stock_movement' AND source_id = $1`, [source]))[0]?.reason;
}
/** Dr / Cr summary of the single entry of one movement, e.g. 'ST Dr 3111 / Cr 6114 100000'. */
async function pair(source: string): Promise<string> {
  const es = await entriesOf(source);
  expect(es.length).toBe(1);
  const ls = await entryLines(es[0]!.id);
  const dr = ls.find((l) => l.debit !== '0')!;
  const cr = ls.find((l) => l.credit !== '0')!;
  expect(dr.debit).toBe(cr.credit);
  return `${es[0]!.journal} Dr ${dr.code} / Cr ${cr.code} ${dr.debit}`;
}
async function countEntries(c: Co, journal?: string): Promise<number> {
  return Number((await rows<{ n: string }>(
    `SELECT count(*)::text AS n FROM ledger_entries e JOIN ledger_journals j ON j.id = e.journal_id
      WHERE e.company_id = $1 AND e.source_type IN ('stock_movement', 'stock_month') AND ($2::text IS NULL OR j.code = $2)`,
    [c.co.companyId, journal ?? null],
  ))[0]!.n);
}
async function stockChecks(c: Co, asOf: string | null = null) {
  return t.asUser(c.owner, (q) =>
    q<{ code: string; expected_centimes: string; actual_centimes: string; diff_centimes: string; blocking: boolean }>(
      'SELECT code, expected_centimes::text, actual_centimes::text, diff_centimes::text, blocking FROM app._ledger_checks_stock($1::date)', [asOf]),
  );
}
async function expectStockClean(c: Co, asOf: string | null = null): Promise<void> {
  const r = await stockChecks(c, asOf);
  expect(r.length).toBeGreaterThan(0);
  expect(r.filter((x) => x.diff_centimes !== '0')).toEqual([]);
  await expectLedgerClean(t, c.owner);
}
const periodOf = async (c: Co, day: string): Promise<string> =>
  (await adm(c, (q) => q<{ id: string }>(`SELECT app._ledger_ensure_period($1, $2::date)::text AS id`, [c.co.companyId, day])))[0]!.id;
const monthEntry = async (c: Co, period: string): Promise<string | null> =>
  (await adm(c, (q) => q<{ id: string | null }>(`SELECT app._ledger_post_stock_month($1, $2)::text AS id`, [c.co.companyId, period])))[0]!.id;
const shown = (ls: Line[]): string[] => ls.map((l) => (l.debit !== '0' ? `Dr ${l.code} ${l.debit}` : `Cr ${l.code} ${l.credit}`)).sort();

beforeAll(async () => {
  t = await createTestDb();
  M = await company('Stock mensuel', { mode: 'monthly' });
  P = await company('Stock par mouvement', { mode: 'per_move' });
  X = await company('Stock TTC', { mode: 'per_move', basis: 'ttc' });
  Z = await company('Stock sans livre', { live: false });
  S = await company('Stock avant départ', { mode: 'monthly', start: '2025-03-01' });
  F = await company('Premier mois', { mode: 'monthly', start: '2025-03-01' });
}, 120_000);

afterAll(async () => {
  await t.db.close();
});

describe('monthly mode (default)', () => {
  const movements: string[] = [];

  it('the default is monthly; during March no stock entry is written, every movement has a monthly_stock source event', async () => {
    expect((await rows<{ s: string }>(`SELECT stock_posting AS s FROM ledger_settings WHERE company_id = $1`, [M.co.companyId]))[0]!.s).toBe('monthly');
    const d = (n: number) => `2025-03-${String(n).padStart(2, '0')}T10:00:00Z`;
    movements.push(await mv(M, 'opening', M.cat.wood, 5, 50000, d(1)));
    movements.push(await mv(M, 'receipt', M.cat.wood, 10, 100000, d(3)));
    movements.push(await mv(M, 'delivery', M.cat.wood, 4, null, d(5)));
    movements.push(await mv(M, 'receipt', M.raw, 30, 300000, d(6)));
    movements.push(await mv(M, 'issue_production', M.raw, 20.7, null, d(10), { project: M.project }));
    movements.push(await mv(M, 'production_output', M.chair, 2, 277000, d(20)));
    expect(await countEntries(M)).toBe(0);
    for (const id of movements) expect(await reason(id)).toBe('monthly_stock');
    // natures were frozen at the first movement, in this mode too
    const n = await rows<{ code: string; nature: string }>(
      `SELECT i.code, n.nature FROM ledger_item_natures n JOIN items i ON i.id = n.item_id WHERE n.company_id = $1 ORDER BY i.code`, [M.co.companyId]);
    expect(n).toEqual([{ code: 'CHAIR', nature: 'finished' }, { code: 'RAW', nature: 'raw_material' }, { code: 'WOOD', nature: 'goods' }]);
    await expectLedgerClean(t, M.owner);
  });

  it('the pure builder ignores the mode and writes no entry', async () => {
    const j = (await rows<{ j: { journal: string; late: string; lines: { account_id: string; debit?: number; credit?: number }[] } }>(
      `SELECT app._ledger_lines_stock_movement($1) AS j`, [movements[1]]))[0]!.j;
    expect(j.journal).toBe('ST');
    expect(j.late).toBe('slide');
    expect(j.lines.length).toBe(2);
    expect(await countEntries(M)).toBe(0);
  });

  it('March month entry: the plan numbers, journal ST, dated the last day', async () => {
    const march = await periodOf(M, '2025-03-15');
    const id = await monthEntry(M, march);
    expect(id).toEqual(expect.any(String));
    const e = (await rows<{ journal: string; date: string; origin: string; total: string; key: string }>(
      `SELECT j.code AS journal, e.entry_date::text AS date, e.origin, e.total_centimes::text AS total, e.source_event AS key
         FROM ledger_entries e JOIN ledger_journals j ON j.id = e.journal_id WHERE e.id = $1`, [id]))[0]!;
    expect(e).toEqual({ journal: 'ST', date: '2025-03-31', origin: 'month_end', total: '480000', key: 'lock' });
    expect(shown(await entryLines(id!))).toEqual(
      ['Cr 61241 93000', 'Cr 6114 60000', 'Cr 71321 277000', 'Cr 8900 50000', 'Dr 3111 110000', 'Dr 3121 93000', 'Dr 3151 277000'].sort());
    // calling it twice -> the same entry, nothing new
    expect(await monthEntry(M, march)).toBe(id);
    expect(await countEntries(M, 'ST')).toBe(1);
    // the month lock (Task 10) numbers it with the others: simulated by locking the month
    await lockPeriodForTest(t, M.co.companyId, 2025, 3);
    await expectStockClean(M);
  });

  it('April: one delivery of goods worth 30 000 -> Dr 6114 / Cr 3111 30 000 (nothing in March moves)', async () => {
    await mv(M, 'delivery', M.cat.wood, 3, null, '2025-04-10T10:00:00Z');
    const april = await periodOf(M, '2025-04-15');
    const id = await monthEntry(M, april);
    expect(shown(await entryLines(id!))).toEqual(['Cr 3111 30000', 'Dr 6114 30000']);
    expect(await countEntries(M, 'ST')).toBe(2);
    await lockPeriodForTest(t, M.co.companyId, 2025, 4);
    await expectStockClean(M);
  });

  it('a month with no movement -> no entry', async () => {
    const sept = await periodOf(M, '2025-09-15');
    expect(await monthEntry(M, sept)).toBeNull();
    expect(await countEntries(M, 'ST')).toBe(2);
  });

  it('a late bill that revalues March stock in May (+6 000): March and April stay as they are, May carries the 6 000', async () => {
    const may = await periodOf(M, '2025-05-15');
    await adm(M, async (q) => {
      await q(
        `INSERT INTO stock_movements (company_id, item_id, location_id, movement_type, qty_base, value_centimes, vat_centimes, source_type, occurred_at, reason, created_by)
         VALUES ($1, $2, NULL, 'revaluation', 0, 6000, 0, 'stock_correction', '2025-05-05T10:00:00Z', 'facture tardive', $3)`,
        [M.co.companyId, M.cat.wood, M.co.userIds.owner]);
      await q(`UPDATE item_costs SET total_value_centimes = total_value_centimes + 6000 WHERE company_id = $1 AND item_id = $2`, [M.co.companyId, M.cat.wood]);
    });
    const id = await monthEntry(M, may);
    expect(shown(await entryLines(id!))).toEqual(['Cr 6114 6000', 'Dr 3111 6000']);
    expect(await countEntries(M, 'ST')).toBe(3);
    await lockPeriodForTest(t, M.co.companyId, 2025, 5);
    await expectStockClean(M);
  });

  // Task 10 (0238): the month lock calls the function with its own log id, so its key is lock:<log id> (a fresh key per lock; the
  // unlock reverses the entry). The two-argument call used here keeps the key 'lock' and, on a month already locked, still writes a
  // month_end entry numbered at once. A call with a fresh key then finds the books at the target and writes nothing more.
  it('on an already locked month the entry goes in as a month_end entry and is numbered at once', async () => {
    await mv(M, 'delivery', M.cat.wood, 1, null, '2025-05-20T10:00:00Z'); // dated in locked May: caught by the next target
    await mv(M, 'delivery', M.cat.wood, 1, null, '2025-06-20T10:00:00Z');
    const june = await periodOf(M, '2025-06-15');
    await lockPeriodForTest(t, M.co.companyId, 2025, 6);
    const id = await monthEntry(M, june);
    expect(id).toEqual(expect.any(String));
    const e = (await rows<{ number: string | null; date: string }>(`SELECT number::text, entry_date::text AS date FROM ledger_entries WHERE id = $1`, [id]))[0]!;
    expect(e.number).toEqual(expect.any(String));
    expect(e.date).toBe('2025-06-30');
    // both deliveries (May 20 and June 20) are in June's target: 2 x 10 750 (CMUP 86 000 / 8 after the +6 000)
    expect(shown(await entryLines(id!))).toEqual(['Cr 3111 21500', 'Dr 6114 21500']);
    expect((await rows<{ key: string }>(`SELECT source_event AS key FROM ledger_entries WHERE id = $1`, [id]))[0]!.key).toBe('lock');
    const fresh = await adm(M, (q) => q<{ id: string | null }>(`SELECT app._ledger_post_stock_month($1, $2, $3)::text AS id`, [M.co.companyId, june, randomUUID()]));
    expect(fresh[0]!.id).toBeNull();
    await expectStockClean(M);
  });

  it('the checks: one row per stock account, monthly rows are information, info rows never block', async () => {
    const r = await stockChecks(M);
    const codes = r.map((x) => x.code);
    for (const c of ['stock:3111', 'stock:3121', 'stock:3122', 'stock:3123', 'stock:3151', 'stock_today:3111', 'damaged_stock_value', 'open_runs_value', 'received_not_billed', 'bought_finished_items'])
      expect(codes).toContain(c);
    expect(r.filter((x) => x.blocking).map((x) => x.code)).toEqual(['stock:3111', 'stock:3121', 'stock:3122', 'stock:3123', 'stock:3151']);
    // today's value (all movements) = target at the last lock here (every movement is before it)
    const s = r.find((x) => x.code === 'stock:3111')!;
    expect(s.expected_centimes).toBe(s.actual_centimes);
    // a movement after the last locked month shows in "today", not as a difference
    await mv(M, 'delivery', M.cat.wood, 1, null, '2025-08-05T10:00:00Z');
    const r2 = await stockChecks(M);
    expect(r2.find((x) => x.code === 'stock:3111')!.diff_centimes).toBe('0');
    expect(Number(r2.find((x) => x.code === 'stock_today:3111')!.actual_centimes)).toBe(Number(s.actual_centimes) - 10750);
  });

  it('a stock account that disagrees with the target is reported (a difference on the books)', async () => {
    const acc = (await rows<{ id: string }>(`SELECT id::text FROM ledger_accounts WHERE company_id = $1 AND code = '3111'`, [M.co.companyId]))[0]!.id;
    const other = (await rows<{ id: string }>(`SELECT id::text FROM ledger_accounts WHERE company_id = $1 AND code = '6114'`, [M.co.companyId]))[0]!.id;
    await rows(
      `SELECT app._ledger_post($1, 'OD', '2025-07-01', '2025-07-01', 'auto', 'test', gen_random_uuid(), 'x', 'oops', $2::jsonb, 'refuse')`,
      [M.co.companyId, JSON.stringify([{ account_id: acc, debit: 700 }, { account_id: other, credit: 700 }])]);
    const r = await stockChecks(M);
    expect(r.find((x) => x.code === 'stock:3111')!.diff_centimes).toBe('700');
  });
});

describe('per_move mode', () => {
  let wood1: string;

  it('receipt of 10 goods (120 000 TTC, 20 000 VAT, basis ht -> value 100 000) -> ST Dr 3111 / Cr 6114; delivery of 4 -> Dr 6114 / Cr 3111 40 000', async () => {
    wood1 = await mv(P, 'receipt', P.cat.wood, 10, 120000, undefined, { vat: 20000 });
    expect(await pair(wood1)).toBe('ST Dr 3111 / Cr 6114 100000');
    const del = await mv(P, 'delivery', P.cat.wood, 4, null);
    expect(await pair(del)).toBe('ST Dr 6114 / Cr 3111 40000');
    const today = (await rows<{ d: string }>('SELECT app.today()::text AS d'))[0]!.d;
    expect((await entriesOf(wood1))[0]!.date).toBe(today);
    await expectStockClean(P);
  });

  it('a revaluation of +6 000 (revalue_item) -> Dr 3111 / Cr 6114 6 000; a manual correction and its reversal post', async () => {
    const ev = randomUUID();
    const id = (await own(P, (q) => q<{ id: string }>(`SELECT app.revalue_item_once($1, $2, 60000, 66000, 'facture')::text AS id`, [ev, P.cat.wood])))[0]!.id;
    expect(await pair(id)).toBe('ST Dr 3111 / Cr 6114 6000');
    const adj = await mv(P, 'adjustment', P.cat.wood, 1, null);
    expect((await pair(adj)).startsWith('ST Dr 3111 / Cr 6114 ')).toBe(true);
    const rev = (await own(P, (q) => q<{ id: string }>(`SELECT app.reverse_stock_movement_once($1, $2, 'erreur')::text AS id`, [randomUUID(), adj])))[0]!.id;
    expect((await pair(rev)).startsWith('ST Dr 6114 / Cr 3111 ')).toBe(true);
    await expectStockClean(P);
  });

  it('raw material issued to a run 207 000 -> Dr 61241 (with the project) / Cr 3121; the return mirrors it', async () => {
    await mv(P, 'receipt', P.raw, 30, 300000);
    const out = await mv(P, 'issue_production', P.raw, 20.7, null, undefined, { project: P.project });
    expect(await pair(out)).toBe('ST Dr 61241 / Cr 3121 207000');
    const l = await entryLines((await entriesOf(out))[0]!.id);
    expect(l.find((x) => x.code === '61241')!.project).toBe(P.project);
    const back = await mv(P, 'return_production', P.raw, 20.7, null, undefined, { project: P.project });
    expect(await pair(back)).toBe('ST Dr 3121 / Cr 61241 207000');
    await expectStockClean(P);
  });

  it('run output 277 000 -> Dr 3151 / Cr 71321; delivery of one finished chair -> Dr 71321 / Cr 3151 138 500', async () => {
    const o = await mv(P, 'production_output', P.chair, 2, 277000);
    expect(await pair(o)).toBe('ST Dr 3151 / Cr 71321 277000');
    const d = await mv(P, 'delivery', P.chair, 1, null);
    expect(await pair(d)).toBe('ST Dr 71321 / Cr 3151 138500');
    await expectStockClean(P);
  });

  it('customer return mirrors a delivery, supplier return mirrors a receipt', async () => {
    const cr = await mv(P, 'customer_return', P.cat.wood, 1, null);
    expect((await pair(cr)).startsWith('ST Dr 3111 / Cr 6114 ')).toBe(true);
    const sr = await mv(P, 'supplier_return', P.cat.wood, 1, null);
    expect((await pair(sr)).startsWith('ST Dr 6114 / Cr 3111 ')).toBe(true);
    await expectStockClean(P);
  });

  it('stock opening 50 000 -> journal AN: Dr 3111 / Cr 8900', async () => {
    const o = await mv(P, 'opening', P.cat.screw, 5, 50000);
    expect(await pair(o)).toBe('AN Dr 3111 / Cr 8900 50000');
    await expectStockClean(P);
  });

  it('transfer between two stores and scrap into the damaged store post nothing (reason transfer); counting the damaged store down posts Dr 6114 / Cr 3111', async () => {
    const before = await countEntries(P);
    await own(P, (q) => q(`SELECT app.transfer_stock_once($1, $2, $3, $4, NULL, 1)`, [randomUUID(), P.cat.wood, P.cat.warehouse, P.cat.vehicle]));
    await own(P, (q) => q(`SELECT app.scrap_stock_once($1, $2, $3, NULL, 1, 'cassé')`, [randomUUID(), P.cat.wood, P.cat.warehouse]));
    expect(await countEntries(P)).toBe(before);
    const legs = await rows<{ id: string; type: string }>(
      `SELECT id::text, movement_type::text AS type FROM stock_movements WHERE company_id = $1 AND movement_type IN ('transfer_out', 'transfer_in', 'to_damaged')`, [P.co.companyId]);
    expect(legs.length).toBe(4);
    for (const l of legs) expect(await reason(l.id)).toBe('transfer');
    const adj = await mv(P, 'adjustment', P.cat.wood, -1, null, undefined, { location: P.cat.damaged });
    expect((await pair(adj)).startsWith('ST Dr 6114 / Cr 3111 ')).toBe(true);
    await expectStockClean(P);
    const dmg = (await stockChecks(P)).find((x) => x.code === 'damaged_stock_value')!;
    expect(dmg.blocking).toBe(false);
    expect(dmg.diff_centimes).toBe('0');
  });

  it('receipt cancelled: the reversal row posts the mirror', async () => {
    const r = await mv(P, 'receipt', P.cat.screw, 2, 20000);
    expect(await pair(r)).toBe('ST Dr 3111 / Cr 6114 20000');
    const rev = (await own(P, (q) => q<{ id: string }>(`SELECT app.reverse_stock_movement_once($1, $2, 'annulée')::text AS id`, [randomUUID(), r])))[0]!.id;
    expect(await pair(rev)).toBe('ST Dr 6114 / Cr 3111 20000');
    await expectStockClean(P);
  });

  it('nature frozen: an item received as goods, later a product\'s stock item: its next delivery still posts 6114 / 3111; the reversal of its first receipt too', async () => {
    const nu = (await rows<{ id: string }>(
      `INSERT INTO items (company_id, code, name, photo_path, base_unit_id) VALUES ($1, 'NEWG', 'Nouveau', 'test/n.jpg', $2) RETURNING id::text AS id`,
      [P.co.companyId, P.cat.piece]))[0]!.id;
    const first = await mv(P, 'receipt', nu, 10, 100000);
    expect(await pair(first)).toBe('ST Dr 3111 / Cr 6114 100000');
    await rows(`INSERT INTO products (company_id, name, photo_path, stock_item_id) VALUES ($1, 'P2', 'test/p2.jpg', $2)`, [P.co.companyId, nu]);
    const second = await mv(P, 'receipt', nu, 2, 20000);
    expect(await pair(second)).toBe('ST Dr 3111 / Cr 6114 20000');
    const del = await mv(P, 'delivery', nu, 1, null);
    expect(await pair(del)).toBe('ST Dr 6114 / Cr 3111 10000');
    const rev = (await own(P, (q) => q<{ id: string }>(`SELECT app.reverse_stock_movement_once($1, $2, 'annulée')::text AS id`, [randomUUID(), first])))[0]!.id;
    expect(await pair(rev)).toBe('ST Dr 6114 / Cr 3111 100000');
    await expectStockClean(P);
  });

  it('a reversal copies the variation account of the entry it reverses; its stock side follows the reclass (books stay equal to the item value)', async () => {
    const it = (await rows<{ id: string }>(
      `INSERT INTO items (company_id, code, name, photo_path, base_unit_id) VALUES ($1, 'CONS', 'Conso', 'test/c.jpg', $2) RETURNING id::text AS id`,
      [P.co.companyId, P.cat.piece]))[0]!.id;
    const first = await mv(P, 'receipt', it, 4, 40000);
    await mv(P, 'receipt', it, 1, 10000); // so the first receipt can be reversed
    expect(await pair(first)).toBe('ST Dr 3111 / Cr 6114 40000');
    await own(P, (q) => q(`SELECT app.set_item_ledger_nature_once($1, $2, 'consumable')`, [randomUUID(), it])); // reclass entry, today
    const rev = (await own(P, (q) => q<{ id: string }>(`SELECT app.reverse_stock_movement_once($1, $2, 'annulée')::text AS id`, [randomUUID(), first])))[0]!.id;
    expect(await pair(rev)).toBe('ST Dr 6114 / Cr 3122 40000'); // variation of the first entry, stock of the new nature
    const next = await mv(P, 'receipt', it, 1, 10000);
    expect(await pair(next)).toBe('ST Dr 3122 / Cr 61242 10000'); // the new nature for new movements
    await expectStockClean(P);
  });

  it('direct-use site: a receipt into the site store posts two entries (in, then consumed with the project)', async () => {
    const project = (await own(P, (q) => q<{ id: string }>(`SELECT app.create_chantier_once($1, NULL, 'Villa', NULL, '{}'::jsonb, 'direct', NULL)::text AS id`, [randomUUID()])))[0]!.id;
    const site = (await rows<{ id: string }>('SELECT site_location_id::text AS id FROM chantiers WHERE project_id = $1', [project]))[0]!.id;
    const r = await mv(P, 'receipt', P.cat.wood, 2, 20000, undefined, { location: site });
    expect(await pair(r)).toBe('ST Dr 3111 / Cr 6114 20000');
    const use = (await rows<{ id: string }>(`SELECT id::text FROM stock_movements WHERE company_id = $1 AND source_type = 'site_direct' AND source_id = $2`, [P.co.companyId, r]))[0]!.id;
    expect(await pair(use)).toBe('ST Dr 6114 / Cr 3111 20000');
    const l = await entryLines((await entriesOf(use))[0]!.id);
    expect(l.find((x) => x.code === '6114')!.project).toBe(project);
    await expectStockClean(P);
  });

  it('a movement worth 0 -> no entry, reason zero', async () => {
    const z = await mv(P, 'receipt', P.cat.wood, 1, 0);
    expect(await entriesOf(z)).toEqual([]);
    expect(await reason(z)).toBe('zero');
    await expectStockClean(P);
  });

  it('the poster is idempotent: the same movement again returns the same entry and writes nothing', async () => {
    const before = await countEntries(P);
    const e = (await entriesOf(wood1))[0]!.id;
    const again = (await rows<{ id: string }>(`SELECT app._ledger_from_stock_movement($1)::text AS id`, [wood1]))[0]!.id;
    expect(again).toBe(e);
    expect(await countEntries(P)).toBe(before);
  });

  it('per_move mode: the month function writes nothing', async () => {
    expect(await monthEntry(P, await periodOf(P, '2025-03-15'))).toBeNull();
  });

  it('a movement dated in a locked month slides to the first open day (doc date kept)', async () => {
    const today = (await rows<{ y: string; m: string }>(`SELECT extract(year FROM app.today())::text AS y, extract(month FROM app.today())::text AS m`))[0]!;
    await lockPeriodForTest(t, P.co.companyId, Number(today.y), Number(today.m));
    const id = await mv(P, 'receipt', P.cat.wood, 1, 7000);
    const e = (await rows<{ date: string; doc: string }>(
      `SELECT entry_date::text AS date, doc_date::text AS doc FROM ledger_entries WHERE source_type = 'stock_movement' AND source_id = $1`, [id]))[0]!;
    expect(e.date > e.doc).toBe(true);
    await expectStockClean(P);
  });
});

/** The poster's before_start branch is only reachable with the entry guard of 0237 switched off (the guard refuses such a movement). */
async function unguarded<T>(fn: () => Promise<T>): Promise<T> {
  await rows('ALTER TABLE stock_movements DISABLE TRIGGER ledger_pause_guard');
  try {
    return await fn();
  } finally {
    await rows('ALTER TABLE stock_movements ENABLE TRIGGER ledger_pause_guard');
  }
}

describe('stock before books_start (verdict F1)', () => {
  it('the first month entry counts against 8900 only the openings dated on/after books_start; the carry-in owns the earlier stock', async () => {
    const pre = await unguarded(() => mv(S, 'opening', S.cat.wood, 2, 20000, '2025-02-10T10:00:00Z'));
    expect(await reason(pre)).toBe('before_start');
    // the carry-in of Task 8, simulated: books the pre-start stock at books_start
    await rows(
      `SELECT app._ledger_post($1, 'AN', '2025-03-01', '2025-03-01', 'opening', 'test', gen_random_uuid(), 'carry', 'report', $2::jsonb, 'refuse')`,
      [S.co.companyId, JSON.stringify([
        { account_id: (await rows<{ id: string }>(`SELECT id::text FROM ledger_accounts WHERE company_id = $1 AND code = '3111'`, [S.co.companyId]))[0]!.id, debit: 20000 },
        { account_id: (await rows<{ id: string }>(`SELECT id::text FROM ledger_accounts WHERE company_id = $1 AND code = '8900'`, [S.co.companyId]))[0]!.id, credit: 20000 }])]);
    await mv(S, 'opening', S.cat.wood, 1, 10000, '2025-03-05T10:00:00Z');
    await mv(S, 'receipt', S.cat.wood, 1, 5000, '2025-03-06T10:00:00Z');
    const id = await monthEntry(S, await periodOf(S, '2025-03-15'));
    expect(shown(await entryLines(id!))).toEqual(['Cr 6114 5000', 'Cr 8900 10000', 'Dr 3111 15000']);
    await lockPeriodForTest(t, S.co.companyId, 2025, 3);
    const r = (await stockChecks(S)).find((x) => x.code === 'stock:3111')!;
    expect(r.diff_centimes).toBe('0');
    expect(r.actual_centimes).toBe('35000');
  });
});

describe('goods sold in the month they were entered (1623)', () => {
  it('8900 takes the opening whole and the cost of what was sold goes to the variation; the same after an unlock', async () => {
    const kept = await mv(F, 'opening', F.cat.wood, 10, 100000, '2025-03-02T10:00:00Z');
    expect(kept).toEqual(expect.any(String));
    await mv(F, 'delivery', F.cat.wood, 4, null, '2025-03-10T10:00:00Z');
    const entry = ['Cr 8900 100000', 'Dr 3111 60000', 'Dr 6114 40000'];
    const lock = () => own(F, (q) => q(`SELECT app.lock_period_once($1, 2025, 3)`, [randomUUID()]));
    const live = async () => {
      const [e] = await rows<{ id: string }>(
        `SELECT e.id::text FROM ledger_entries e WHERE e.company_id = $1 AND e.source_type = 'stock_month' AND e.reverses_id IS NULL
            AND NOT EXISTS (SELECT 1 FROM ledger_entries x WHERE x.reverses_id = e.id)`, [F.co.companyId]);
      return shown(await entryLines(e!.id));
    };
    await lock();
    expect(await live()).toEqual(entry);
    await own(F, (q) => q(`SELECT app.unlock_period_once($1, 2025, 3, 'oubli')`, [randomUUID()]));
    await mv(F, 'delivery', F.cat.wood, 6, null, '2025-03-20T10:00:00Z');
    await lock();
    // everything sold: no stock left, the whole cost in the month
    expect(await live()).toEqual(['Cr 8900 100000', 'Dr 6114 100000']);
    expect((await stockChecks(F)).filter((x) => x.diff_centimes !== '0')).toEqual([]);
  });
});

describe('basis, switch and isolation', () => {
  it('basis ttc: a receipt of 120 000 TTC -> Dr 3111 120 000', async () => {
    const r = await mv(X, 'receipt', X.cat.wood, 10, 120000, undefined, { vat: 20000 });
    expect(await pair(r)).toBe('ST Dr 3111 / Cr 6114 120000');
    await expectStockClean(X);
  });

  it('a movement dated before books_start -> no entry, reason before_start (the check shows it until the carry-in of Task 8 books it)', async () => {
    const old = await unguarded(() => mv(X, 'receipt', X.cat.wood, 1, 5000, '2024-06-01T10:00:00Z'));
    expect(await entriesOf(old)).toEqual([]);
    expect(await reason(old)).toBe('before_start');
    expect((await stockChecks(X)).find((x) => x.code === 'stock:3111')!.diff_centimes).toBe('-5000');
  });

  it('a company whose ledger is off: no entry, no source event, no check row', async () => {
    const r = await mv(Z, 'receipt', Z.cat.wood, 3, 30000);
    expect(await entriesOf(r)).toEqual([]);
    expect(await reason(r)).toBeUndefined();
    expect(await stockChecks(Z)).toEqual([]);
  });

  it('the internal functions are not granted to app_user; the checks need ledger.view', async () => {
    await expect(own(M, (q) => q(`SELECT app._ledger_post_stock_month($1, $2)`, [M.co.companyId, randomUUID()]))).rejects.toThrow(/permission denied/);
    await expect(own(M, (q) => q(`SELECT app._ledger_from_stock_movement($1)`, [randomUUID()]))).rejects.toThrow(/permission denied/);
    await expect(t.asUser(as(M.co, 'office'), (q) => q('SELECT * FROM app._ledger_checks_stock()'))).rejects.toThrow('forbidden_role');
  });

  it('the checks run inside a READ ONLY transaction (they never lock or write)', async () => {
    await t.db.exec('BEGIN READ ONLY');
    try {
      await t.db.query('SET LOCAL ROLE app_user');
      await t.db.query(`SELECT set_config('app.user_id', $1, true)`, [M.owner.userId]);
      await t.db.query(`SELECT set_config('app.company_id', $1, true)`, [M.owner.companyId]);
      const r = await t.db.query<{ code: string }>('SELECT code FROM app._ledger_checks_stock()');
      expect(r.length).toBeGreaterThan(5);
    } finally {
      await t.db.exec('ROLLBACK');
    }
  });

  it('company isolation: each company sees only its own stock rows; entries of one company never carry another one\'s accounts', async () => {
    const bad = await rows<{ n: string }>(
      `SELECT count(*)::text AS n FROM ledger_lines l JOIN ledger_entries e ON e.id = l.entry_id
        JOIN ledger_accounts a ON a.id = l.account_id WHERE a.company_id <> e.company_id`);
    expect(bad[0]!.n).toBe('0');
    const mine = (await stockChecks(P)).find((x) => x.code === 'stock:3111')!;
    const theirs = (await stockChecks(X)).find((x) => x.code === 'stock:3111')!;
    expect(mine.actual_centimes).not.toBe(theirs.actual_centimes);
  });

  it('no account number is written inside the function bodies', async () => {
    const src = (await rows<{ s: string }>(
      `SELECT string_agg(pg_get_functiondef(p.oid), ' ') AS s FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = 'app' AND p.proname IN ('_ledger_lines_stock_movement', '_ledger_from_stock_movement', '_ledger_post_stock_month', '_ledger_checks_stock')`))[0]!.s;
    expect(src).not.toMatch(/'(3111|3121|3122|3123|3151|6114|61241|71321|8900)'/);
  });
});
