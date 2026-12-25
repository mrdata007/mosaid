// G11 (0931): closing a run never puts finished goods into stock at 0 DH by default.
// Before: a run of P (linked to CHAIR) with no confirmed material line and no worked minutes closed and posted
// CHAIR +2 for 0 DH (CMUP 0, no ledger entry: the movement is skipped as 'zero'). Now:
//   * no line, no minutes, no typed cost -> run_no_cost; nothing closes, nothing frozen, no movement, no lot;
//   * typed cost (p_declared_cost_centimes = the TOTAL value): posted at that value, cost_declared on the run,
//     both rows in audit_log; refused (invalid_event) when <= 0, on a product without a stock item, or where
//     the recorded costs are not 0;
//   * a basis worth 0 (a line of an item at CMUP 0) still closes at 0 (warned on the web, not blocked);
//   * recorded costs unchanged (golden numbers of run-close.test.ts): WOOD 10 for 120000 (CMUP 12000), 4 used
//     -> 48000, E1 60 min at 6000/h -> 6000, output CHAIR +2 for 54000, CMUP 27000. Labour only (E1 60 min) -> 6000.
//   * ledger on (per_move): the typed cost posts Dr 3151 / Cr 71321 at that value; the recorded case 54000;
//     the refusal posts nothing.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedCatalog, seedChair, seedCompany, seedProduction, type Role, type SeededCatalog, type SeededCompany, type SeededProduction } from '../src/seed.js';
import { createTestDb, expectLedgerClean, ledgerOn, type TestDb, type UserCtx } from '../src/testing.js';
import { useAndConfirm } from './fixtures/estimate.js';
import { acceptPendingSteps } from './fixtures/steps.js';

let t: TestDb;

beforeAll(async () => {
  t = await createTestDb();
});

afterAll(async () => {
  await t.db.close();
});

interface Co {
  co: SeededCompany;
  cat: SeededCatalog;
  prod: SeededProduction;
  chair: string;
  as: (role: Role) => UserCtx;
}

let n = 0;
/** A company whose product P is linked to CHAIR (unless `stock` is false). */
async function fresh(o: { stock?: boolean; ledger?: boolean } = {}): Promise<Co> {
  n += 1;
  const co = await seedCompany(t, `Atelier G11-${n}`);
  const cat = await seedCatalog(t, co.companyId);
  const prod = await seedProduction(t, co.companyId);
  const chair = o.stock === false ? '' : await seedChair(t, co.companyId, cat, prod.product);
  if (o.ledger) {
    await t.asAdmin((q) => q(`UPDATE companies SET cost_basis = 'ht'::app.cost_basis WHERE id = $1`, [co.companyId]));
    await ledgerOn(t, co.companyId);
    await t.asAdmin((q) => q(`UPDATE ledger_settings SET stock_posting = 'per_move' WHERE company_id = $1`, [co.companyId]));
  }
  return { co, cat, prod, chair, as: (role) => ({ userId: co.userIds[role], companyId: co.companyId, deviceId: co.deviceId }) };
}

async function newRun(s: Co, qty = '2'): Promise<string> {
  const rows = await t.asUser(s.as('office'), (q) =>
    q<{ id: string }>('SELECT app.create_production_run($1, $2::numeric, NULL)::text AS id', [s.prod.product, qty]),
  );
  return rows[0]!.id;
}

const DAY = Date.UTC(2026, 2, 10, 7, 0, 0); // 08:00 Casablanca
const at = (m: number): string => new Date(DAY + m * 60_000).toISOString();

/** E works on run / step from minute `from` to minute `to` of DAY; the office accepts the late taps. */
async function work(s: Co, run: string, step: string, employee: string, from: number, to: number): Promise<void> {
  for (const [kind, m] of [
    ['start', from],
    ['finish', to],
  ] as const) {
    await t.asUser(s.as('worker'), (q) =>
      q('SELECT app.record_step_event($1, $2, $3, $4, $5::app.step_event_kind, $6::timestamptz)', [crypto.randomUUID(), run, step, employee, kind, at(m)]),
    );
  }
  await acceptPendingSteps(t, s.as('office'), run);
}

const close = (c: UserCtx, run: string, declared: number | null = null, qty: string | null = null) =>
  t.asUser(c, (q) => q('SELECT app.close_production_run($1, $2::numeric, NULL, NULL, $3::bigint)', [run, qty, declared]));
/** The runs.close op's function; without a typed cost, the 6-argument call of the API before G11. */
const closeLot = (c: UserCtx, run: string, lot: string, declared: number | null = null) =>
  declared === null
    ? t.asUser(c, (q) => q('SELECT app.close_production_run_lot($1, NULL, NULL, NULL, $2, NULL)', [run, lot]))
    : t.asUser(c, (q) => q('SELECT app.close_production_run_lot($1, NULL, NULL, NULL, $2, NULL, $3::bigint)', [run, lot, declared]));

async function receive(s: Co, item: string, qty: string, value: number): Promise<void> {
  await t.asUser(s.as('office'), (q) =>
    q(`SELECT app.post_stock_movement_once(NULL, $1, $2, NULL, 'receipt', $3::numeric, $4::bigint, 'test', NULL)`, [item, s.cat.warehouse, qty, value]),
  );
}

async function runState(run: string): Promise<{ status: string; declared: boolean; out: string | null; frozen: number }> {
  const r = await t.asAdmin((q) =>
    q<{ status: string; declared: boolean; out: string | null; frozen: number }>(
      `SELECT r.status::text AS status, r.cost_declared AS declared, r.output_movement_id::text AS out,
              (SELECT count(*)::int FROM run_step_totals x WHERE x.run_id = r.id) AS frozen
         FROM production_runs r WHERE r.id = $1`,
      [run],
    ),
  );
  return r[0]!;
}

async function outputs(s: Co): Promise<{ qty: string; value: number }[]> {
  const rows = await t.asAdmin((q) =>
    q<{ qty: string; value: string }>(
      `SELECT qty_base::text AS qty, value_centimes::text AS value FROM stock_movements
        WHERE company_id = $1 AND movement_type = 'production_output' ORDER BY seq`,
      [s.co.companyId],
    ),
  );
  return rows.map((r) => ({ qty: r.qty, value: Number(r.value) }));
}

async function cmup(s: Co, item: string): Promise<number | null> {
  const r = await t.asUser(s.as('owner'), (q) => q<{ v: string }>('SELECT cmup_centimes::text AS v FROM item_cmup WHERE item_id = $1', [item]));
  return r[0] ? Number(r[0].v) : null;
}

/** Ledger entries of the run's production_output, as 'Dr <code> / Cr <code> <amount>'. */
async function outputEntries(s: Co): Promise<string[]> {
  const rows = await t.asAdmin((q) =>
    q<{ dr: string; cr: string; amount: string }>(
      `SELECT (SELECT a.code FROM ledger_lines l JOIN ledger_accounts a ON a.id = l.account_id WHERE l.entry_id = e.id AND l.debit_centimes > 0) AS dr,
              (SELECT a.code FROM ledger_lines l JOIN ledger_accounts a ON a.id = l.account_id WHERE l.entry_id = e.id AND l.credit_centimes > 0) AS cr,
              (SELECT sum(l.debit_centimes)::text FROM ledger_lines l WHERE l.entry_id = e.id) AS amount
         FROM ledger_entries e JOIN stock_movements m ON m.id = e.source_id
        WHERE e.company_id = $1 AND e.source_type = 'stock_movement' AND m.movement_type = 'production_output'
        ORDER BY e.seq`,
      [s.co.companyId],
    ),
  );
  return rows.map((r) => `Dr ${r.dr} / Cr ${r.cr} ${r.amount}`);
}

describe('G11: nothing recorded against the run -> refused, never 0 DH', () => {
  it('no line, no minutes, no typed cost -> run_no_cost: still open, nothing frozen, no movement (the bug: CHAIR +2 at 0 DH)', async () => {
    const s = await fresh();
    const run = await newRun(s);
    // the 1-argument call of every older caller (on main: closes, CHAIR +2 for 0 DH)
    await expect(t.asUser(s.as('office'), (q) => q('SELECT app.close_production_run($1)', [run]))).rejects.toThrow('run_no_cost');
    await expect(close(s.as('office'), run)).rejects.toThrow('run_no_cost');
    expect(await runState(run)).toEqual({ status: 'open', declared: false, out: null, frozen: 0 });
    expect(await outputs(s)).toEqual([]);
    expect(await cmup(s, s.chair)).toBeNull();
  });

  it('a lot-tracked CHAIR through close_production_run_lot: run_no_cost and the new lot is rolled back with it', async () => {
    const s = await fresh();
    await t.asAdmin((q) => q('UPDATE items SET tracks_batches = true WHERE id = $1', [s.chair]));
    const run = await newRun(s);
    await expect(closeLot(s.as('office'), run, 'OF-G11')).rejects.toThrow('run_no_cost');
    const lots = await t.asAdmin((q) => q<{ n: number }>('SELECT count(*)::int AS n FROM batches WHERE item_id = $1', [s.chair]));
    expect(lots[0]!.n).toBe(0);
    expect((await runState(run)).status).toBe('open');
  });

  it('a reversed line does not count: the run is back to nothing recorded -> run_no_cost', async () => {
    const s = await fresh();
    await receive(s, s.cat.wood, '10', 120000);
    const run = await newRun(s);
    await useAndConfirm(t, { office: s.as('office'), worker: s.as('worker') }, run, s.cat.wood, s.cat.piece, '4', s.prod.e1);
    const usage = (await t.asAdmin((q) => q<{ id: string }>(`SELECT id::text FROM material_usages WHERE run_id = $1`, [run])))[0]!.id;
    await t.asUser(s.as('office'), (q) => q(`SELECT app.reverse_material_usage($1, 'erreur')`, [usage]));
    await expect(close(s.as('office'), run)).rejects.toThrow('run_no_cost');
  });

  it('a product without a stock item still closes with nothing recorded (nothing enters stock); a typed cost there -> invalid_event', async () => {
    const s = await fresh({ stock: false });
    const run = await newRun(s);
    await expect(close(s.as('office'), run, 5000)).rejects.toThrow('invalid_event');
    await close(s.as('office'), run);
    expect(await runState(run)).toEqual({ status: 'closed', declared: false, out: null, frozen: 0 });
    expect(await outputs(s)).toEqual([]);
  });
});

describe('G11: valuer au coût saisi (typed total cost)', () => {
  it('typed 30000 for 2 chairs -> CHAIR +2 for 30000, CMUP 15000, cost_declared; run and movement audited', async () => {
    const s = await fresh();
    const run = await newRun(s);
    await close(s.as('office'), run, 30000);
    expect(await outputs(s)).toEqual([{ qty: '2.000', value: 30000 }]);
    expect(await cmup(s, s.chair)).toBe(15000);
    const st = await runState(run);
    expect(st).toMatchObject({ status: 'closed', declared: true });
    const audit = await t.asAdmin((q) =>
      q<{ table_name: string; action: string; who: string; declared: boolean | null; value: string | null }>(
        `SELECT table_name, action, user_id::text AS who, (new_row->>'cost_declared')::boolean AS declared, new_row->>'value_centimes' AS value
           FROM audit_log WHERE company_id = $1 AND (row_id = $2 OR row_id = $3) AND action IN ('insert', 'update')
          ORDER BY id`,
        [s.co.companyId, run, st.out],
      ),
    );
    expect(audit.find((a) => a.table_name === 'production_runs' && a.action === 'update' && a.declared === true)).toMatchObject({ who: s.co.userIds.office });
    expect(audit.find((a) => a.table_name === 'stock_movements' && a.action === 'insert')).toMatchObject({ value: '30000', who: s.co.userIds.office });
  });

  it('through close_production_run_lot (the runs.close op): a new lot, at the typed cost', async () => {
    const s = await fresh();
    await t.asAdmin((q) => q('UPDATE items SET tracks_batches = true WHERE id = $1', [s.chair]));
    const run = await newRun(s);
    await closeLot(s.as('office'), run, 'OF-G11', 12345);
    const out = await t.asAdmin((q) =>
      q<{ n: string; value: string }>(
        `SELECT b.batch_number AS n, m.value_centimes::text AS value FROM production_runs r
           JOIN stock_movements m ON m.id = r.output_movement_id JOIN batches b ON b.id = m.batch_id WHERE r.id = $1`,
        [run],
      ),
    );
    expect(out).toEqual([{ n: 'OF-G11', value: '12345' }]);
  });

  it('0 or negative typed cost -> invalid_event; a worker -> forbidden_role; run still open', async () => {
    const s = await fresh();
    const run = await newRun(s);
    await expect(close(s.as('office'), run, 0)).rejects.toThrow('invalid_event');
    await expect(close(s.as('office'), run, -100)).rejects.toThrow('invalid_event');
    await expect(close(s.as('worker'), run, 100)).rejects.toThrow('forbidden_role');
    expect((await runState(run)).status).toBe('open');
  });

  it('recorded costs (54000) are never overwritten by a typed cost -> invalid_event', async () => {
    const s = await fresh();
    await receive(s, s.cat.wood, '10', 120000);
    const run = await newRun(s);
    await useAndConfirm(t, { office: s.as('office'), worker: s.as('worker') }, run, s.cat.wood, s.cat.piece, '4', s.prod.e1);
    await work(s, run, s.prod.s1, s.prod.e1, 0, 60);
    await expect(close(s.as('office'), run, 99999)).rejects.toThrow('invalid_event');
    expect((await runState(run)).status).toBe('open');
  });
});

describe('G11: recorded costs unchanged (golden numbers)', () => {
  it('WOOD 4 used (48000) + E1 60 min (6000) -> CHAIR +2 for 54000, CMUP 27000, cost_declared false', async () => {
    const s = await fresh();
    await receive(s, s.cat.wood, '10', 120000);
    const run = await newRun(s);
    await useAndConfirm(t, { office: s.as('office'), worker: s.as('worker') }, run, s.cat.wood, s.cat.piece, '4', s.prod.e1);
    await work(s, run, s.prod.s1, s.prod.e1, 0, 60);
    await close(s.as('office'), run);
    expect(await outputs(s)).toEqual([{ qty: '2.000', value: 54000 }]);
    expect(await cmup(s, s.chair)).toBe(27000);
    expect(await runState(run)).toMatchObject({ status: 'closed', declared: false, frozen: 1 });
  });

  it('labour only (E1 60 min, no line) -> CHAIR +2 for 6000', async () => {
    const s = await fresh();
    const run = await newRun(s);
    await work(s, run, s.prod.s1, s.prod.e1, 0, 60);
    await close(s.as('office'), run);
    expect(await outputs(s)).toEqual([{ qty: '2.000', value: 6000 }]);
  });

  it('a basis worth 0 (SCREW at CMUP 0, no minutes): closes at 0 as before (warned on the web); or at a typed cost', async () => {
    const s = await fresh();
    await receive(s, s.cat.screw, '100', 0);
    const r1 = await newRun(s);
    await useAndConfirm(t, { office: s.as('office'), worker: s.as('worker') }, r1, s.cat.screw, s.cat.piece, '4', s.prod.e1);
    await close(s.as('office'), r1);
    const r2 = await newRun(s);
    await useAndConfirm(t, { office: s.as('office'), worker: s.as('worker') }, r2, s.cat.screw, s.cat.piece, '4', s.prod.e1);
    await close(s.as('office'), r2, 8000);
    expect(await outputs(s)).toEqual([
      { qty: '2.000', value: 0 },
      { qty: '2.000', value: 8000 },
    ]);
    expect((await runState(r1)).declared).toBe(false);
    expect((await runState(r2)).declared).toBe(true);
  });
});

describe('G11: ledger on (per_move)', () => {
  it('refusal posts nothing; typed cost -> Dr 3151 / Cr 71321 30000; recorded costs -> 54000; ledger clean', async () => {
    const s = await fresh({ ledger: true });
    const bare = await newRun(s);
    await expect(close(s.as('office'), bare)).rejects.toThrow('run_no_cost');
    expect(await outputEntries(s)).toEqual([]);
    await close(s.as('office'), bare, 30000);
    expect(await outputEntries(s)).toEqual(['Dr 3151 / Cr 71321 30000']);

    await receive(s, s.cat.wood, '10', 120000);
    const run = await newRun(s);
    await useAndConfirm(t, { office: s.as('office'), worker: s.as('worker') }, run, s.cat.wood, s.cat.piece, '4', s.prod.e1);
    await work(s, run, s.prod.s1, s.prod.e1, 0, 60);
    await close(s.as('office'), run);
    expect(await outputEntries(s)).toEqual(['Dr 3151 / Cr 71321 30000', 'Dr 3151 / Cr 71321 54000']);
    await expectLedgerClean(t, s.as('owner'));
  });
});
