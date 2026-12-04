// Ledger Task 10 (0238): fiscal months, legal numbers, advances to 4421, month-end stock entry with a key per lock,
// year close (accrual, closing entry, a-nouveaux pair) and reopen.
// Plan: docs/superpowers/plans/2026-11-20-plan-ledger-cgnc.md (Task 10, D3 monthly mode, D4 customer advances, D5).
// Made-up amounts, fixed past dates (2025). Every case ends with expectLedgerClean (blocking rows only).
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Role } from '../src/seed.js';
import { createTestDb, expectLedgerClean, ledgerOn, type TestDb, type UserCtx } from '../src/testing.js';
import { approveInvoiceText, createInvoice, postInvoice, seedInvoicing, serviceLine, type InvoicingCo } from './fixtures/invoicing.js';

let t: TestDb;

async function rows<T extends object>(sql: string, params: unknown[] = []): Promise<T[]> {
  return t.asAdmin((q) => q<T>(sql, params));
}
async function val<T>(c: UserCtx, sql: string, params: unknown[] = []): Promise<T> {
  const r = await t.asUser(c, (q) => q<{ v: T }>(sql, params));
  return r[0]!.v;
}
const owner = (c: InvoicingCo): UserCtx => c.as('owner');

interface Co extends InvoicingCo {
  id: string;
}
let n = 0;
async function mk(name: string, o: { start?: string; mode?: 'monthly' | 'per_move'; live?: boolean } = {}): Promise<Co> {
  n += 1;
  const c = await seedInvoicing(t, `${name} ${n}`);
  if (o.live !== false) {
    await ledgerOn(t, c.co.companyId, o.start ?? '2025-03-01');
    if (o.mode === 'per_move') await rows(`UPDATE ledger_settings SET stock_posting = 'per_move' WHERE company_id = $1`, [c.co.companyId]);
  }
  // Supplier bills need the supplier's IF and the HT cost basis (VAT recovered).
  await rows(`UPDATE suppliers SET tax_id = '12345678' WHERE id = $1`, [c.p.supplier]);
  await t.asUser(owner(c), (q) => q(`SELECT app.set_company_cost_basis('ht')`));
  return { ...c, id: c.co.companyId };
}

const lock = (c: Co, y: number, m: number, ev = randomUUID(), who: Role = 'owner'): Promise<string> =>
  val<string>(c.as(who), 'SELECT app.lock_period_once($1, $2, $3)::text AS v', [ev, y, m]);
const unlock = (c: Co, y: number, m: number, reason = 'correction', ev = randomUUID(), who: Role = 'owner'): Promise<string> =>
  val<string>(c.as(who), 'SELECT app.unlock_period_once($1, $2, $3, $4)::text AS v', [ev, y, m, reason]);
const closeYear = (c: Co, year: string, ev = randomUUID(), who: Role = 'owner'): Promise<string> =>
  val<string>(c.as(who), 'SELECT app.close_fiscal_year_once($1, $2)::text AS v', [ev, year]);
const reopenYear = (c: Co, year: string, reason = 'erreur', ev = randomUUID(), who: Role = 'owner'): Promise<string> =>
  val<string>(c.as(who), 'SELECT app.reopen_fiscal_year_once($1, $2, $3)::text AS v', [ev, year, reason]);
const yearId = async (c: Co, startDate: string): Promise<string> =>
  (await rows<{ id: string }>(`SELECT id::text FROM fiscal_years WHERE company_id = $1 AND start_date = $2::date`, [c.id, startDate]))[0]!.id;
const periodId = async (c: Co, day: string): Promise<string> =>
  (await rows<{ id: string }>(`SELECT app._ledger_ensure_period($1, $2::date)::text AS id`, [c.id, day]))[0]!.id;
const countOf = async (logId: string): Promise<number> =>
  Number((await rows<{ n: string }>(`SELECT numbered_count::text AS n FROM ledger_period_events WHERE id = $1`, [logId]))[0]!.n);

const postInv = async (c: Co, price: number, date: string): Promise<string> => {
  const inv = await createInvoice(t, c.as('office'), c.p.customer, [serviceLine(price)], date);
  await approveInvoiceText(t, c, inv);
  await postInvoice(t, c.as('office'), inv, c.cat.warehouse);
  return inv;
};

/** A stock movement (any type) dated `at`, as the stock engine posts it. */
async function mv(c: Co, type: string, qty: number, value: number | null, at: string, item = c.cat.wood): Promise<string> {
  return t.asAdmin(async (q) => {
    await q(`SELECT set_config('app.user_id', $1, true)`, [c.co.userIds.owner]);
    await q(`SELECT set_config('app.company_id', $1, true)`, [c.id]);
    const r = await q<{ id: string }>(
      `SELECT app._post_stock_movement($1, $2, NULL, $3::app.movement_type, $4::numeric, $5::bigint, 'test', NULL, NULL, $6::timestamptz, 0)::text AS id`,
      [item, c.cat.warehouse, type, qty, value, at],
    );
    return r[0]!.id;
  });
}

let receiptNo = 0;
/** A posted receipt (supplier = the company's) of `qty` pieces worth `value`, its movement dated `day`; no bill yet. Returns the receipt line. */
async function receive(c: Co, qty: number, value: number, day: string): Promise<string> {
  const move = await mv(c, 'receipt', qty, value, `${day}T10:00:00Z`);
  receiptNo += 1;
  return t.asAdmin(async (q) => {
    const location = (await q<{ id: string }>(`SELECT location_id::text AS id FROM stock_movements WHERE id = $1`, [move]))[0]!.id;
    const rc = (
      await q<{ id: string }>(
        `INSERT INTO receipts (company_id, supplier_id, receipt_date, location_id, drafted_by)
         VALUES ($1, $2, $3::date, $4, $5) RETURNING id::text AS id`,
        [c.id, c.p.supplier, day, location, c.co.userIds.owner],
      )
    )[0]!.id;
    const line = (
      await q<{ id: string }>(
        `INSERT INTO receipt_lines (company_id, receipt_id, position, item_id, unit_id, qty, qty_base, line_total_centimes, vat_centimes)
         VALUES ($1, $2, 1, $3, $4, $5, $5, $6, 0) RETURNING id::text AS id`,
        [c.id, rc, c.cat.wood, c.cat.piece, qty, value],
      )
    )[0]!.id;
    await q(`UPDATE receipt_lines SET stock_movement_id = $2 WHERE id = $1`, [line, move]);
    await q(
      `UPDATE receipts SET status = 'posted', number = $2, year = 2025, posted_by = $3, posted_at = $4::timestamptz WHERE id = $1`,
      [rc, receiptNo, c.co.userIds.owner, `${day}T12:00:00Z`],
    );
    return line;
  });
}

let refNo = 0;
/** A confirmed supplier bill. `lines` are bill lines (service line by default). Returns the bill id. */
async function bill(c: Co, total: number, vat: number, date: string, lines: object[] | null = null): Promise<string> {
  const header = { supplier_id: c.p.supplier, supplier_ref: `F-${(refNo += 1)}`, invoice_date: date, total_centimes: total, vat_centimes: vat };
  const body = lines ?? [{ description: 'Sous-traitance', line_total_centimes: total, vat_centimes: vat, vat_rate_bp: 2000 }];
  const id = await val<string>(
    c.as('achats'),
    `SELECT app.propose_supplier_invoice($1, 'test/f.jpg', NULL, $2::jsonb, $3::jsonb, 'invoice'::app.payable_kind)::text AS v`,
    [randomUUID(), JSON.stringify(header), JSON.stringify(body)],
  );
  await t.asUser(c.as('achats'), (q) => q('SELECT app.confirm_supplier_invoice($1)', [id]));
  return id;
}

/** A synthetic entry on accounts no document check looks at (3488 / 4488), any journal, as an automatic one. */
async function synth(c: Co, journal: string, day: string, amount: number): Promise<string> {
  return t.asAdmin(async (q) => {
    const acc = async (code: string): Promise<string> =>
      (await q<{ id: string }>(`SELECT id::text FROM ledger_accounts WHERE company_id = $1 AND code = $2`, [c.id, code]))[0]!.id;
    const r = await q<{ id: string }>(
      `SELECT app._ledger_post($1, $2, $3::date, $3::date, 'auto', 'test', $4, 'x', 'divers', $5::jsonb, 'refuse')::text AS id`,
      [c.id, journal, day, randomUUID(), JSON.stringify([
        { account_id: await acc('3488'), debit: amount },
        { account_id: await acc('4488'), credit: amount },
      ])],
    );
    return r[0]!.id;
  });
}

interface EntryRow {
  id: string;
  journal: string;
  date: string;
  number: string | null;
  origin: string;
  event: string;
  type: string;
  reverses: string | null;
}
async function entries(c: Co, where = 'true', params: unknown[] = []): Promise<EntryRow[]> {
  return rows<EntryRow>(
    `SELECT e.id::text, j.code AS journal, e.entry_date::text AS date, e.number::text AS number, e.origin, e.source_event AS event,
            e.source_type AS type, e.reverses_id::text AS reverses
       FROM ledger_entries e JOIN ledger_journals j ON j.id = e.journal_id
      WHERE e.company_id = $1 AND (${where}) ORDER BY e.entry_date, e.seq`,
    [c.id, ...params],
  );
}
const shownLines = async (entry: string): Promise<string[]> =>
  (
    await rows<{ dr: string; cr: string; code: string; customer: string | null; supplier: string | null }>(
      `SELECT l.debit_centimes::text AS dr, l.credit_centimes::text AS cr, a.code, l.customer_id::text AS customer, l.supplier_id::text AS supplier
         FROM ledger_lines l JOIN ledger_accounts a ON a.id = l.account_id WHERE l.entry_id = $1 ORDER BY l.line_no`,
      [entry],
    )
  )
    .map((x) => (Number(x.dr) > 0 ? `Dr ${x.code} ${x.dr}` : `Cr ${x.code} ${x.cr}`) + (x.customer ? ' C' : '') + (x.supplier ? ' S' : ''))
    .sort();
async function balance(c: Co, code: string, upTo: string | null = null): Promise<number> {
  return Number(
    (
      await rows<{ b: string }>(
        `SELECT coalesce(sum(l.debit_centimes - l.credit_centimes), 0)::text AS b
           FROM ledger_lines l JOIN ledger_accounts a ON a.id = l.account_id
          WHERE l.company_id = $1 AND a.code = $2 AND ($3::date IS NULL OR l.entry_date <= $3::date)`,
        [c.id, code, upTo],
      )
    )[0]!.b,
  );
}
interface CheckRow {
  code: string;
  diff: string;
  blocking: boolean;
}
const blockingDiffs = async (c: Co, asOf: string | null): Promise<CheckRow[]> =>
  (
    await t.asUser(owner(c), (q) =>
      q<CheckRow>(`SELECT code, diff_centimes::text AS diff, blocking FROM app.ledger_checks($1::date) WHERE blocking`, [asOf]),
    )
  ).filter((r) => r.diff !== '0');

beforeAll(async () => {
  t = await createTestDb();
}, 120_000);
afterAll(async () => {
  await t.db.close();
});

// ---------------------------------------------------------------------------------------------
// Numbering, order, replay, unlock
// ---------------------------------------------------------------------------------------------

describe('legal numbers, one month at a time', () => {
  let N: Co;
  let marchLog = '';
  let aprilLog = '';
  const marchEvent = randomUUID();

  beforeAll(async () => {
    N = await mk('Numeros', { start: '2025-03-01', mode: 'per_move' });
    // March: 3 VT entries, 2 ST entries posted out of date order. April: 1 VT, 1 ST.
    await postInv(N, 20000, '2025-03-05'); // invoice dates cannot go backwards, stock movements can
    await postInv(N, 10000, '2025-03-12');
    await postInv(N, 30000, '2025-03-20');
    await mv(N, 'receipt', 5, 60000, '2025-03-15T10:00:00Z');
    await mv(N, 'receipt', 5, 50000, '2025-03-08T10:00:00Z');
    await postInv(N, 40000, '2025-04-10');
    await mv(N, 'receipt', 5, 70000, '2025-04-12T10:00:00Z');
  }, 120_000);

  it('locking April before March -> invalid_transition; a month not finished -> invalid_date', async () => {
    await expect(lock(N, 2025, 4)).rejects.toThrow('invalid_transition');
    const today = (await rows<{ d: string }>(`SELECT app.today()::text AS d`))[0]!.d;
    await expect(lock(N, Number(today.slice(0, 4)), Number(today.slice(5, 7)))).rejects.toThrow('invalid_date');
    await expect(lock(N, 2025, 13)).rejects.toThrow('invalid_date');
    await expect(lock(N, 2024, 5)).rejects.toThrow('invalid_date'); // before books_start: no month
  });

  it('only a holder of periods.close may lock; a company with the ledger off -> ledger_not_live', async () => {
    await expect(lock(N, 2025, 3, randomUUID(), 'office')).rejects.toThrow('forbidden_role');
    const off = await mk('Sans livre', { live: false });
    await expect(lock(off, 2025, 3)).rejects.toThrow('ledger_not_live');
  });

  it('refuses to number the restored journal during a month lock', async () => {
    await t.db.exec('CREATE SCHEMA numbering_recovery_hold');
    try {
      await expect(lock(N, 2025, 3)).rejects.toThrow('recovery_numbering_hold');
      const march = await entries(N, "e.entry_date < '2025-04-01'");
      expect(march).toHaveLength(5);
      expect(march.every(e => e.number === null)).toBe(true);
    } finally {
      await t.db.exec('DROP SCHEMA numbering_recovery_hold');
    }
  });

  it('March: VT numbers 1, 2, 3 in (date, seq) order, ST 1, 2; the same event again -> the same log row', async () => {
    marchLog = await val<string>(owner(N), 'SELECT app.lock_period_once($1, 2025, 3)::text AS v', [marchEvent]);
    expect(await countOf(marchLog)).toBe(5);
    const vt = await entries(N, `j.code = 'VT' AND e.entry_date < '2025-04-01'`);
    expect(vt.map((e) => [e.date, e.number])).toEqual([['2025-03-05', '1'], ['2025-03-12', '2'], ['2025-03-20', '3']]);
    const st = await entries(N, `j.code = 'ST' AND e.entry_date < '2025-04-01'`);
    expect(st.map((e) => [e.date, e.number])).toEqual([['2025-03-08', '1'], ['2025-03-15', '2']]);
    // the replay
    expect(await val<string>(owner(N), 'SELECT app.lock_period_once($1, 2025, 3)::text AS v', [marchEvent])).toBe(marchLog);
    expect((await rows<{ n: string }>(`SELECT count(*)::text AS n FROM ledger_period_events WHERE company_id = $1 AND action = 'lock'`, [N.id]))[0]!.n).toBe('1');
    // the same event for another month is a different request
    await expect(val<string>(owner(N), 'SELECT app.lock_period_once($1, 2025, 4)::text AS v', [marchEvent])).rejects.toThrow('invalid_event');
    await expectLedgerClean(t, owner(N));
  });

  it('after the lock: a payment dated in March -> period_locked; a number cannot be changed; a late stock movement slides to the first open day', async () => {
    await expect(
      val<string>(
        N.as('office'),
        `SELECT app.record_customer_payment($1, 'transfer'::app.payment_method, 1000, '2025-03-25'::date, '{}'::jsonb, NULL, '[]'::jsonb, NULL, NULL)::text AS v`,
        [N.p.customer],
      ),
    ).rejects.toThrow('period_locked');
    await expect(rows(`UPDATE ledger_entries SET number = number + 100 WHERE company_id = $1`, [N.id])).rejects.toThrow('immutable_row');
    await expect(rows(`UPDATE ledger_entries SET entry_date = entry_date WHERE company_id = $1 AND number = 1`, [N.id])).rejects.toThrow('immutable_row');
  });

  it('guard: an ordinary entry written straight into a locked month fails period_locked; a month_end one is allowed through its own writers only', async () => {
    const journal = (await rows<{ id: string }>(`SELECT id::text FROM ledger_journals WHERE company_id = $1 AND code = 'OD'`, [N.id]))[0]!.id;
    await expect(
      rows(
        `INSERT INTO ledger_entries (company_id, journal_id, entry_date, doc_date, origin, source_type, source_id, source_event, total_centimes)
         VALUES ($1, $2, '2025-03-10', '2025-03-10', 'auto', 'test', $3, 'late', 100)`,
        [N.id, journal, randomUUID()],
      ),
    ).rejects.toThrow('period_locked');
    // an ordinary writer using origin 'opening' (or 'accrual', 'month_end') is not exempt: only the period functions' own source types are
    for (const origin of ['opening', 'accrual', 'month_end', 'closing', 'carry_forward']) {
      await expect(
        rows(
          `INSERT INTO ledger_entries (company_id, journal_id, entry_date, doc_date, origin, source_type, source_id, source_event, total_centimes)
           VALUES ($1, $2, '2025-03-10', '2025-03-10', $4, 'ledger_manual', $3, 'late', 100)`,
          [N.id, journal, randomUUID(), origin],
        ),
      ).rejects.toThrow('period_locked');
    }
    await expect(
      rows(
        `INSERT INTO ledger_entries (company_id, journal_id, entry_date, doc_date, origin, source_type, source_id, source_event, total_centimes)
         VALUES ($1, $2, '2025-03-10', '2025-03-10', 'opening', 'customer_opening', $3, 'move', 100)`,
        [N.id, journal, randomUUID()],
      ),
    ).rejects.toThrow('period_locked');
  });

  it('April continues the numbers: VT 4, ST 3', async () => {
    aprilLog = await lock(N, 2025, 4);
    expect(await countOf(aprilLog)).toBe(2);
    expect((await entries(N, `j.code = 'VT' AND e.entry_date >= '2025-04-01'`)).map((e) => e.number)).toEqual(['4']);
    expect((await entries(N, `j.code = 'ST' AND e.entry_date >= '2025-04-01'`)).map((e) => e.number)).toEqual(['3']);
    const p = await t.asUser(owner(N), (q) => q<{ status: string; unnumbered: string; start: string }>(
      `SELECT status, unnumbered::text, start_date::text AS start FROM app.ledger_periods() WHERE start_date IN ('2025-03-01', '2025-04-01', '2025-05-01') ORDER BY start_date`));
    expect(p).toEqual([
      { status: 'locked', unnumbered: '0', start: '2025-03-01' },
      { status: 'locked', unnumbered: '0', start: '2025-04-01' },
      { status: 'open', unnumbered: '0', start: '2025-05-01' },
    ]);
    await expectLedgerClean(t, owner(N));
  });

  it('unlock: March while April is locked -> invalid_transition; owner only; reason required; April ok; the event again -> same row', async () => {
    await expect(unlock(N, 2025, 3)).rejects.toThrow('invalid_transition');
    await expect(unlock(N, 2025, 4, 'x', randomUUID(), 'finance')).rejects.toThrow('forbidden_role');
    await expect(unlock(N, 2025, 4, '   ')).rejects.toThrow('invalid_event');
    const ev = randomUUID();
    const log = await unlock(N, 2025, 4, 'facture oubliée', ev);
    expect(await unlock(N, 2025, 4, 'facture oubliée', ev)).toBe(log);
    const per = (await rows<{ status: string }>(`SELECT status FROM fiscal_periods WHERE id = $1`, [await periodId(N, '2025-04-15')]))[0]!;
    expect(per.status).toBe('open');
    const l = (await rows<{ reason: string; action: string }>(`SELECT reason, action FROM ledger_period_events WHERE id = $1`, [log]))[0]!;
    expect(l).toEqual({ reason: 'facture oubliée', action: 'unlock' });
    // numbers already given stay
    expect((await entries(N, `j.code = 'VT' AND e.entry_date >= '2025-04-01'`)).map((e) => e.number)).toEqual(['4']);
    // unlocking an open month again
    await expect(unlock(N, 2025, 4)).rejects.toThrow('invalid_transition');
  });

  it('relock: an entry added after the unlock is numbered after the old ones', async () => {
    await postInv(N, 15000, '2025-04-20');
    expect((await entries(N, `j.code = 'VT' AND e.entry_date >= '2025-04-01'`)).map((e) => e.number)).toEqual(['4', null]);
    const log = await lock(N, 2025, 4);
    expect(await countOf(log)).toBe(1);
    expect((await entries(N, `j.code = 'VT' AND e.entry_date >= '2025-04-01'`)).map((e) => e.number)).toEqual(['4', '5']);
    await expectLedgerClean(t, owner(N));
  });

  it('area checks: no hole in the numbers, none unnumbered in a locked month; a hole shows (and only that row blocks)', async () => {
    const q1 = () =>
      t.asUser(owner(N), (q) => q<{ code: string; diff: string; blocking: boolean }>(`SELECT code, diff_centimes::text AS diff, blocking FROM app._ledger_checks_periods()`));
    expect(await q1()).toEqual([
      { code: 'number_gaps', diff: '0', blocking: true },
      { code: 'unnumbered_locked', diff: '0', blocking: false },
    ]);
    await t.asAdmin(async (q) => {
      const acc = async (code: string): Promise<string> => (await q<{ id: string }>(`SELECT id::text FROM ledger_accounts WHERE company_id = $1 AND code = $2`, [N.id, code]))[0]!.id;
      const journal = (await q<{ id: string }>(`SELECT id::text FROM ledger_journals WHERE company_id = $1 AND code = 'OD'`, [N.id]))[0]!.id;
      const year = (await q<{ id: string }>(`SELECT fiscal_year_id::text AS id FROM fiscal_periods WHERE id = $1`, [await periodId(N, '2025-05-10')]))[0]!.id;
      const id = randomUUID();
      await q(
        `WITH h AS (
           INSERT INTO ledger_entries (id, company_id, journal_id, entry_date, doc_date, origin, source_type, source_id, source_event, total_centimes, number, fiscal_year_id)
           VALUES ($1, $2, $3, '2025-05-10', '2025-05-10', 'auto', 'test', $4, 'hole', 100, 9, $5) RETURNING id)
         INSERT INTO ledger_lines (company_id, entry_id, line_no, account_id, debit_centimes, credit_centimes, entry_date)
         SELECT $2, h.id, v.no, CASE WHEN v.no = 1 THEN $6::uuid ELSE $7::uuid END, CASE WHEN v.no = 1 THEN 100 ELSE 0 END,
                CASE WHEN v.no = 2 THEN 100 ELSE 0 END, '2025-05-10' FROM h CROSS JOIN (VALUES (1), (2)) v (no)`,
        [id, N.id, journal, randomUUID(), year, await acc('3488'), await acc('4488')],
      );
    });
    expect((await q1()).find((r) => r.code === 'number_gaps')).toEqual({ code: 'number_gaps', diff: '1', blocking: true });
  });
});

// ---------------------------------------------------------------------------------------------
// Advances move to 4421
// ---------------------------------------------------------------------------------------------

describe('customer advances at month end (D4)', () => {
  let A: Co;
  let customer2 = '';

  beforeAll(async () => {
    A = await mk('Avances', { start: '2025-03-01' });
    customer2 = (
      await rows<{ id: string }>(
        `INSERT INTO customers (company_id, name, photo_path, legal_name, ice, city, legal_rev, created_by)
         VALUES ($1, 'Client 2', 'test/partner.jpg', 'Client 2 SARL', '000000000000009', 'Casablanca', 1, $2) RETURNING id::text AS id`,
        [A.id, A.co.userIds.owner],
      )
    )[0]!.id;
  });

  it('C paid 120000 by transfer on 20 March, 50000 allocated: the lock writes Dr 3421 / Cr 4421 70000 on 31 March and the mirror on 1 April', async () => {
    const inv = await postInv(A, 50000, '2025-03-10'); // ttc 60000
    await val<string>(
      A.as('office'),
      `SELECT app.record_customer_payment($1, 'transfer'::app.payment_method, 120000, '2025-03-20'::date, '{}'::jsonb, NULL, $2::jsonb, NULL, NULL)::text AS v`,
      [A.p.customer, JSON.stringify([{ document_id: inv, amount_centimes: 50000 }])],
    );
    const log = await lock(A, 2025, 3);
    const adv = await entries(A, `e.source_type = 'advance_move' AND e.reverses_id IS NULL`);
    expect(adv.map((e) => [e.date, e.journal, e.origin, e.event.endsWith(':mirror')])).toEqual([
      ['2025-03-31', 'OD', 'month_end', false],
      ['2025-04-01', 'OD', 'month_end', true],
    ]);
    expect(adv[0]!.event).toBe(`lock:${log}`);
    expect(await shownLines(adv[0]!.id)).toEqual(['Cr 4421 70000 C', 'Dr 3421 70000 C']);
    expect(await shownLines(adv[1]!.id)).toEqual(['Cr 3421 70000 C', 'Dr 4421 70000 C']);
    expect(adv[0]!.number).not.toBeNull(); // numbered with the month
    expect(adv[1]!.number).toBeNull(); // April is open
    expect(await balance(A, '4421', '2025-03-31')).toBe(-70000);
    expect(await balance(A, '4421')).toBe(0);
    expect(await blockingDiffs(A, '2025-03-31')).toEqual([]);
    expect(await blockingDiffs(A, null)).toEqual([]);
    // customer 2 has no payment: no line of his
    expect((await rows<{ n: string }>(`SELECT count(*)::text AS n FROM ledger_lines WHERE company_id = $1 AND customer_id = $2`, [A.id, customer2]))[0]!.n).toBe('0');
    await expectLedgerClean(t, owner(A));
  });

  it('M8: a customer with an open invoice and a smaller unallocated payment has no advance: nothing moves', async () => {
    const D = await mk('Avance nulle', { start: '2025-03-01' });
    await postInv(D, 50000, '2025-03-10'); // open: 50 000 owed
    await val<string>(
      D.as('office'),
      `SELECT app.record_customer_payment($1, 'transfer'::app.payment_method, 30000, '2025-03-20'::date, '{}'::jsonb, NULL, '[]'::jsonb, NULL, NULL)::text AS v`,
      [D.p.customer],
    );
    await lock(D, 2025, 3);
    expect(await entries(D, `e.source_type = 'advance_move'`)).toEqual([]);
    expect(await balance(D, '4421')).toBe(0);
    expect(await balance(D, '3421')).toBe(20000); // still the open balance, not a credit
    await expectLedgerClean(t, owner(D));
  });

  it('M8 case E: open invoice 50000, unallocated cleared payment 110000 -> the lock moves 60000 (the net credit), not 110000', async () => {
    const E = await mk('Avance partielle', { start: '2025-03-01' });
    await postInv(E, 50000, '2025-03-10'); // 50000 owed, open
    await val<string>(
      E.as('office'),
      `SELECT app.record_customer_payment($1, 'transfer'::app.payment_method, 110000, '2025-03-20'::date, '{}'::jsonb, NULL, '[]'::jsonb, NULL, NULL)::text AS v`,
      [E.p.customer],
    );
    await lock(E, 2025, 3);
    const adv = await entries(E, `e.source_type = 'advance_move' AND e.reverses_id IS NULL`);
    expect(await shownLines(adv[0]!.id)).toEqual(['Cr 4421 60000 C', 'Dr 3421 60000 C']);
    await expectLedgerClean(t, owner(E));
  });

  it('unlock reverses the pair (same origin and dates); the relock writes a new pair under a new key', async () => {
    const before = await entries(A, `e.source_type = 'advance_move'`);
    await unlock(A, 2025, 3);
    const rev = await entries(A, `e.source_type = 'period_reversal'`);
    expect(rev.length).toBe(2);
    expect(rev.map((e) => [e.date, e.origin, e.journal]).sort()).toEqual([['2025-03-31', 'month_end', 'OD'], ['2025-04-01', 'month_end', 'OD']]);
    expect(rev.map((e) => e.reverses).sort()).toEqual(before.map((e) => e.id).sort());
    expect(await balance(A, '4421', '2025-03-31')).toBe(0);
    await expectLedgerClean(t, owner(A));
    const log = await lock(A, 2025, 3);
    const adv = await entries(A, `e.source_type = 'advance_move' AND e.reverses_id IS NULL`);
    expect(adv.filter((e) => e.event === `lock:${log}`).length).toBe(1);
    expect(await balance(A, '4421', '2025-03-31')).toBe(-70000);
    expect(await balance(A, '4421')).toBe(0);
    // the reversal of the month entry is numbered at this lock, after the old numbers
    const od = (await entries(A, `j.code = 'OD' AND e.entry_date = '2025-03-31'`)).map((e) => e.number);
    expect(od.every((x) => x !== null)).toBe(true);
    expect(od.map(Number)).toEqual([...od.map(Number)].sort((a, b) => a - b));
    await expectLedgerClean(t, owner(A));
  });
});

// ---------------------------------------------------------------------------------------------
// Stock entry of the month (monthly mode): key per lock, reversal at unlock, late movements
// ---------------------------------------------------------------------------------------------

describe('monthly stock entry', () => {
  let M: Co;
  const stockRows = async (asOf: string | null) =>
    t.asUser(owner(M), (q) =>
      q<{ code: string; diff: string }>(`SELECT code, diff_centimes::text AS diff FROM app._ledger_checks_stock($1::date) WHERE blocking`, [asOf]),
    );

  beforeAll(async () => {
    M = await mk('Stock', { start: '2025-03-01', mode: 'monthly' });
    await mv(M, 'receipt', 10, 100000, '2025-03-03T10:00:00Z');
    await mv(M, 'delivery', 4, null, '2025-03-05T10:00:00Z'); // 40 000 at the average cost
  }, 120_000);

  it('the March lock writes the stock entry before numbering: Dr 3111 / Cr 6114 60000, journal ST, numbered, key lock:<log>', async () => {
    const log = await lock(M, 2025, 3);
    const e = (await entries(M, `e.source_type = 'stock_month'`))[0]!;
    expect(e).toMatchObject({ journal: 'ST', date: '2025-03-31', origin: 'month_end', event: `lock:${log}`, number: '1' });
    expect(await shownLines(e.id)).toEqual(['Cr 6114 60000', 'Dr 3111 60000']);
    expect(await countOf(log)).toBe(1);
    expect(await blockingDiffs(M, null)).toEqual([]);
    expect(await blockingDiffs(M, '2025-03-31')).toEqual([]);
  });

  it('C5(1) a receipt dated in March added after the lock: checks clean, the April lock succeeds and April carries it', async () => {
    await mv(M, 'receipt', 2, 24000, '2025-03-20T10:00:00Z'); // created now, dated in locked March: monthly, no entry
    expect(await blockingDiffs(M, null)).toEqual([]);
    expect(await blockingDiffs(M, '2025-03-31')).toEqual([]);
    expect((await stockRows(null)).filter((r) => r.diff !== '0')).toEqual([]);
    await lock(M, 2025, 4);
    const apr = (await entries(M, `e.source_type = 'stock_month' AND e.entry_date = '2025-04-30'`))[0]!;
    expect(await shownLines(apr.id)).toEqual(['Cr 6114 24000', 'Dr 3111 24000']);
    expect(apr.number).toBe('2');
    expect(await blockingDiffs(M, null)).toEqual([]);
    expect(await blockingDiffs(M, '2025-04-30')).toEqual([]);
    expect(await blockingDiffs(M, '2025-03-31')).toEqual([]);
  });

  it('C5(2) lock, unlock, add a movement in the month, relock: stock rows 0 at that month end, the new entry is numbered after the old ones', async () => {
    const old = (await entries(M, `e.source_type = 'stock_month' AND e.entry_date = '2025-04-30'`))[0]!;
    await unlock(M, 2025, 4);
    const rev = (await entries(M, `e.source_type = 'period_reversal'`))[0]!;
    expect(rev).toMatchObject({ journal: 'ST', date: '2025-04-30', origin: 'month_end', reverses: old.id, number: null });
    expect(await shownLines(rev.id)).toEqual(['Cr 3111 24000', 'Dr 6114 24000']);
    expect(await blockingDiffs(M, null)).toEqual([]); // the month is open again, the books are back at March
    await mv(M, 'receipt', 1, 10000, '2025-04-15T10:00:00Z');
    expect(await blockingDiffs(M, null)).toEqual([]);
    const log = await lock(M, 2025, 4);
    const fresh = (await entries(M, `e.source_type = 'stock_month' AND e.source_event = $2`, [`lock:${log}`]))[0]!;
    expect(fresh.event).not.toBe(old.event);
    expect(await shownLines(fresh.id)).toEqual(['Cr 6114 34000', 'Dr 3111 34000']); // the 24 000 of March and the 10 000 of April
    const numbers = (await entries(M, `j.code = 'ST' AND e.entry_date = '2025-04-30'`)).map((e) => Number(e.number));
    expect(numbers.length).toBe(3);
    expect(numbers[0]).toBe(2);
    expect(numbers[1]).toBeGreaterThan(2);
    expect(numbers[2]).toBeGreaterThan(numbers[1]!);
    expect((await stockRows('2025-04-30')).filter((r) => r.diff !== '0')).toEqual([]);
    expect(await blockingDiffs(M, '2025-04-30')).toEqual([]);
    expect(await blockingDiffs(M, null)).toEqual([]);
  });

  it('C5(3) a month whose first lock posted nothing, unlock, add a movement, relock: the entry is present', async () => {
    const may = await periodId(M, '2025-05-15');
    const log1 = await lock(M, 2025, 5);
    expect(await entries(M, `e.source_type = 'stock_month' AND e.entry_date = '2025-05-31'`)).toEqual([]);
    expect((await rows<{ reason: string }>(`SELECT reason FROM ledger_source_events WHERE company_id = $1 AND source_type = 'stock_month' AND source_id = $2 AND source_event = $3`, [M.id, may, `lock:${log1}`]))[0]!.reason).toBe('zero');
    await unlock(M, 2025, 5);
    await mv(M, 'receipt', 1, 5000, '2025-05-10T10:00:00Z');
    const log2 = await lock(M, 2025, 5);
    const e = (await entries(M, `e.source_type = 'stock_month' AND e.entry_date = '2025-05-31'`))[0]!;
    expect(e.event).toBe(`lock:${log2}`);
    expect(await shownLines(e.id)).toEqual(['Cr 6114 5000', 'Dr 3111 5000']);
    expect(await blockingDiffs(M, '2025-05-31')).toEqual([]);
    await expectLedgerClean(t, owner(M));
  });

  it('M3: ledger_mismatch says which check differs', async () => {
    const Q = await mk('Ecart', { start: '2025-03-01' });
    await t.asAdmin(async (q) => {
      const acc = async (code: string): Promise<string> => (await q<{ id: string }>(`SELECT id::text FROM ledger_accounts WHERE company_id = $1 AND code = $2`, [Q.id, code]))[0]!.id;
      await q(`SELECT app._ledger_post($1, 'VT', '2025-03-10', '2025-03-10', 'auto', 'test', $2, 'x', 'écart', $3::jsonb, 'refuse')`, [
        Q.id, randomUUID(), JSON.stringify([{ account_id: await acc('3421'), debit: 700, customer_id: Q.p.customer }, { account_id: await acc('4488'), credit: 700 }]),
      ]);
    });
    let detail = '';
    let message = '';
    try {
      await lock(Q, 2025, 3);
    } catch (e) {
      message = (e as Error).message;
      detail = String((e as { detail?: string }).detail ?? '');
    }
    expect(message).toBe('ledger_mismatch');
    expect(detail).toContain('receivables');
    expect(detail).toContain('700');
  });

  it('Fix A: the check after the flip (_ledger_mismatch_detail_lock) is clean on good books and still sees a real difference', async () => {
    const R = await mk('RecheckLock', { start: '2025-03-01' });
    const detail = async (day: string): Promise<string | null> =>
      (await t.asUser(owner(R), async (q) => {
          await q('SET LOCAL ROLE app_owner'); // internal function: not granted to app_user (the lock calls it as its owner)
          return q<{ v: string | null }>(`SELECT app._ledger_mismatch_detail_lock($1::date) AS v`, [day]);
        }))[0]!.v;
    const full = async (day: string): Promise<string | null> =>
      (await t.asUser(owner(R), async (q) => {
          await q('SET LOCAL ROLE app_owner'); // internal function: not granted to app_user (the lock calls it as its owner)
          return q<{ v: string | null }>(`SELECT app._ledger_mismatch_detail($1::date) AS v`, [day]);
        }))[0]!.v;
    expect(await detail('2025-03-31')).toBeNull();
    expect(await full('2025-03-31')).toBeNull();
    await t.asAdmin(async (q) => {
      const acc = async (code: string): Promise<string> => (await q<{ id: string }>(`SELECT id::text FROM ledger_accounts WHERE company_id = $1 AND code = $2`, [R.id, code]))[0]!.id;
      await q(`SELECT app._ledger_post($1, 'VT', '2025-03-10', '2025-03-10', 'auto', 'test', $2, 'x', 'écart', $3::jsonb, 'refuse')`, [
        R.id, randomUUID(), JSON.stringify([{ account_id: await acc('3421'), debit: 700, customer_id: R.p.customer }, { account_id: await acc('4488'), credit: 700 }]),
      ]);
    });
    const d = await detail('2025-03-31');
    expect(d).toContain('receivables');
    expect(d).toContain('700');
    expect(d).toBe(await full('2025-03-31'));
  });

  it('Speed A review: the check after the flip covers treasury (a cheque-account difference blocks the lock and the recheck)', async () => {
    const T = await mk('RecheckTreasury', { start: '2025-03-01' });
    await t.asAdmin(async (q) => {
      const acc = async (code: string): Promise<string> => (await q<{ id: string }>(`SELECT id::text FROM ledger_accounts WHERE company_id = $1 AND code = $2`, [T.id, code]))[0]!.id;
      await q(`SELECT app._ledger_post($1, 'OD', '2025-03-10', '2025-03-10', 'auto', 'test', $2, 'x', 'écart', $3::jsonb, 'refuse')`, [
        T.id, randomUUID(), JSON.stringify([{ account_id: await acc('51111'), debit: 900 }, { account_id: await acc('4488'), credit: 900 }]),
      ]);
    });
    const d = (
      await t.asUser(owner(T), async (q) => {
        await q('SET LOCAL ROLE app_owner');
        return q<{ v: string | null }>(`SELECT app._ledger_mismatch_detail_lock('2025-03-31'::date) AS v`);
      })
    )[0]!.v;
    expect(d).toContain('cheques_in_hand');
    expect(d).toContain('900');
    await expect(lock(T, 2025, 3)).rejects.toThrow('ledger_mismatch');
  });

  it('the old two-argument call still works and keeps the key "lock" (a month already locked: month_end entry numbered at once)', async () => {
    const june = await periodId(M, '2025-06-15');
    await mv(M, 'receipt', 1, 7000, '2025-06-10T10:00:00Z');
    await lock(M, 2025, 6);
    // a fresh key finds the books already at the target: nothing more to post
    const again = await t.asAdmin((q) => q<{ id: string | null }>(`SELECT app._ledger_post_stock_month($1, $2, $3)::text AS id`, [M.id, june, randomUUID()]));
    expect(again[0]!.id).toBeNull();
  });

  it('H1: a movement edited after the lock (project_id set) does not change the expected stock; the next month locks', async () => {
    const project = (
      await rows<{ id: string }>(
        `INSERT INTO projects (company_id, number, year, name, photo_path, created_by) VALUES ($1, 1, 2025, 'Chantier', 'file:x', $2) RETURNING id::text AS id`,
        [M.id, M.co.userIds.owner],
      )
    )[0]!.id;
    const move = await mv(M, 'receipt', 1, 9000, '2025-07-05T10:00:00Z');
    await mv(M, 'issue_production', 1, null, '2025-07-06T10:00:00Z');
    await lock(M, 2025, 7);
    await rows(`UPDATE stock_movements SET project_id = $2 WHERE id = $1`, [move, project]);
    await rows(`UPDATE stock_movements SET project_id = $2 WHERE company_id = $1 AND movement_type = 'issue_production'`, [M.id, project]);
    expect(await blockingDiffs(M, null)).toEqual([]);
    expect(await blockingDiffs(M, '2025-07-31')).toEqual([]);
    expect((await stockRows('2025-07-31')).filter((r) => r.diff !== '0')).toEqual([]);
    await mv(M, 'receipt', 1, 1000, '2025-08-05T10:00:00Z');
    await lock(M, 2025, 8); // the gate of August checks as of 31 August with July's stored target
    expect(await blockingDiffs(M, null)).toEqual([]);
  });
});

// ---------------------------------------------------------------------------------------------
// Nature change around a lock (verdict F1): the reclass entry is dated today, the stored target is by the natures at the lock
// ---------------------------------------------------------------------------------------------

describe('item nature change and the month lock (monthly mode)', () => {
  const setNature = (c: Co, nature: string): Promise<unknown> =>
    t.asUser(owner(c), (q) => q('SELECT app.set_item_ledger_nature_once($1, $2, $3)', [randomUUID(), c.cat.wood, nature]));
  const allClean = async (c: Co, days: string[]): Promise<void> => {
    expect(await blockingDiffs(c, null)).toEqual([]);
    for (const d of days) expect(await blockingDiffs(c, d)).toEqual([]);
  };

  it('a change made after the March lock, then the April lock: the lock succeeds and every check is clean', async () => {
    const c = await mk('Nature apres', { start: '2025-03-01' });
    await mv(c, 'receipt', 10, 100000, '2025-03-03T10:00:00Z');
    await lock(c, 2025, 3);
    await setNature(c, 'packaging');
    await allClean(c, ['2025-03-31']);
    await lock(c, 2025, 4);
    await allClean(c, ['2025-03-31', '2025-04-30']);
    await expectLedgerClean(t, owner(c));
  });

  it('a change made before the first lock of a caught-up month (dated after the month end): the locks succeed', async () => {
    const c = await mk('Nature avant', { start: '2025-03-01' });
    await mv(c, 'receipt', 10, 100000, '2025-03-03T10:00:00Z');
    await mv(c, 'receipt', 1, 5000, '2025-04-03T10:00:00Z');
    await setNature(c, 'packaging');
    await lock(c, 2025, 3);
    await allClean(c, ['2025-03-31']);
    await lock(c, 2025, 4);
    await allClean(c, ['2025-03-31', '2025-04-30']);
    await expectLedgerClean(t, owner(c));
  });

  it('a change after the lock of April, unlock April, relock April, then May: all clean', async () => {
    const c = await mk('Nature deverrouillage', { start: '2025-03-01' });
    await mv(c, 'receipt', 10, 100000, '2025-03-03T10:00:00Z');
    await lock(c, 2025, 3);
    await lock(c, 2025, 4);
    await setNature(c, 'packaging');
    await allClean(c, ['2025-04-30']);
    await unlock(c, 2025, 4);
    await allClean(c, ['2025-03-31']);
    await lock(c, 2025, 4);
    await allClean(c, ['2025-03-31', '2025-04-30']);
    await lock(c, 2025, 5);
    await allClean(c, ['2025-04-30', '2025-05-31']);
    await expectLedgerClean(t, owner(c));
  });
});

// ---------------------------------------------------------------------------------------------
// Year close
// ---------------------------------------------------------------------------------------------

describe('year close, a-nouveaux, reopen', () => {
  let Y: Co;
  let yr = '';
  let receiptLine = '';
  let before = new Map<string, number>();
  let closeLog = '';

  const balanceSheet = async (c: Co, upTo: string): Promise<Map<string, number>> => {
    const r = await rows<{ k: string; b: string }>(
      `SELECT a.code || ':' || coalesce(l.customer_id::text, '') || ':' || coalesce(l.supplier_id::text, '') || ':' || coalesce(l.cash_register_id::text, '') AS k,
              sum(l.debit_centimes - l.credit_centimes)::text AS b
         FROM ledger_lines l JOIN ledger_accounts a ON a.id = l.account_id
        WHERE l.company_id = $1 AND l.entry_date <= $2::date AND a.code ~ '^[1-5]'
        GROUP BY 1 HAVING sum(l.debit_centimes - l.credit_centimes) <> 0`,
      [c.id, upTo],
    );
    return new Map(r.map((x) => [x.k, Number(x.b)]));
  };

  beforeAll(async () => {
    Y = await mk('Cloture', { start: '2025-10-01', mode: 'monthly' });
    await postInv(Y, 720000, '2025-10-10'); // typed with VAT: sales 600 000 HT
    await bill(Y, 300000, 50000, '2025-10-15'); // purchases 250 000 HT (6126)
    await mv(Y, 'receipt', 4, 20000, '2025-10-05T10:00:00Z'); // October stock: Cr 6114 20 000
    receiptLine = await receive(Y, 3, 30000, '2025-12-20'); // December receipt, no bill by 31 December: Cr 6114 30 000 at the Dec lock
    await synth(Y, 'OD', '2025-12-15', 8000); // an OD entry in December, numbered at its lock
  }, 180_000);

  it('closing with an open month -> invalid_transition; ledger off -> ledger_not_live', async () => {
    await lock(Y, 2025, 10);
    await lock(Y, 2025, 11);
    yr = await yearId(Y, '2025-01-01');
    await expect(closeYear(Y, yr)).rejects.toThrow('invalid_transition');
    await expect(closeYear(Y, randomUUID())).rejects.toThrow('not_found');
    await expect(closeYear(Y, yr, randomUUID(), 'office')).rejects.toThrow('forbidden_role');
  });

  it('December lock: the stock entry exists before the closing; the OD entry is numbered 1', async () => {
    await lock(Y, 2025, 12);
    const dec = await entries(Y, `e.source_type = 'stock_month' AND e.entry_date = '2025-12-31'`);
    expect(dec.length).toBe(1);
    expect(dec[0]!.number).not.toBeNull();
    expect((await entries(Y, `j.code = 'OD' AND e.entry_date >= '2025-12-01'`)).map((e) => e.number)).toEqual(['1']);
    expect(await blockingDiffs(Y, null)).toEqual([]);
    before = await balanceSheet(Y, '2025-12-31');
  });

  it('close: accrual 4417 for the unbilled receipt, closing entry to 1191, OD numbers continue, nothing unnumbered, mirror, next year', async () => {
    closeLog = await closeYear(Y, yr);
    const acc = (await entries(Y, `e.source_type = 'year_close' AND e.source_event LIKE 'accrual:%' AND e.reverses_id IS NULL`))[0]!;
    expect(acc).toMatchObject({ journal: 'OD', date: '2025-12-31', origin: 'accrual', number: '2' });
    expect(await shownLines(acc.id)).toEqual(['Cr 4417 30000 S', 'Dr 6111 30000']);
    const clo = (await entries(Y, `e.source_type = 'year_close' AND e.source_event LIKE 'closing:%' AND e.reverses_id IS NULL`))[0]!;
    expect(clo).toMatchObject({ journal: 'OD', date: '2025-12-31', origin: 'closing', number: '3' });
    expect(await shownLines(clo.id)).toEqual(
      ['Cr 1191 370000', 'Cr 6111 30000', 'Cr 6126 250000', 'Dr 6114 50000', 'Dr 7124 600000'].sort(),
    );
    // classes 6 and 7 of the year are at zero
    const c67 = await rows<{ b: string }>(
      `SELECT coalesce(sum(l.debit_centimes - l.credit_centimes), 0)::text AS b FROM ledger_lines l JOIN ledger_accounts a ON a.id = l.account_id
        WHERE l.company_id = $1 AND l.entry_date <= '2025-12-31' AND a.code ~ '^[67]'`,
      [Y.id],
    );
    expect(c67[0]!.b).toBe('0');
    expect(await rows(`SELECT 1 FROM ledger_entries WHERE company_id = $1 AND entry_date <= '2025-12-31' AND number IS NULL`, [Y.id])).toEqual([]);
    // the OD numbers of 2025 run 1..4 (OD entry, accrual, closing, carry_forward) with no gap
    const od = (await entries(Y, `j.code = 'OD' AND e.entry_date <= '2025-12-31' AND e.number IS NOT NULL`)).map((e) => Number(e.number)).sort((a, b) => a - b);
    expect(od).toEqual([1, 2, 3, 4]);
    // mirror on the first open day of 2026
    const mir = (await entries(Y, `e.source_type = 'year_close' AND e.source_event LIKE 'mirror:%'`))[0]!;
    expect(mir).toMatchObject({ date: '2026-01-01', origin: 'accrual', number: null });
    expect(await shownLines(mir.id)).toEqual(['Cr 6111 30000', 'Dr 4417 30000 S']);
    expect(await rows(`SELECT 1 FROM fiscal_years WHERE company_id = $1 AND start_date = '2026-01-01'`, [Y.id])).toHaveLength(1);
    const y = (await rows<{ status: string; closing: string | null }>(`SELECT status, closing_entry_id::text AS closing FROM fiscal_years WHERE id = $1`, [yr]))[0]!;
    expect(y).toEqual({ status: 'closed', closing: clo.id });
    expect(await countOf(closeLog)).toBe(4);
  });

  it('the a-nouveaux pair: balance sheet at zero on 31 December, numbered AN 1 on 1 January with the same balances, cumulative balances unchanged', async () => {
    const carry = (await entries(Y, `e.origin = 'carry_forward' AND e.reverses_id IS NULL`))[0]!;
    expect(carry).toMatchObject({ journal: 'OD', date: '2025-12-31', number: '4' });
    // after the zeroing entry every class 1-5 account (per partner) is at zero on 31 December
    expect((await balanceSheet(Y, '2025-12-31')).size).toBe(0);
    const open = (await entries(Y, `e.origin = 'opening' AND e.entry_date = '2026-01-01'`))[0]!;
    expect(open).toMatchObject({ journal: 'AN', number: '1' });
    const lines = await shownLines(open.id);
    // one line per account and partner: 3421 per customer, 4411 per supplier, stock, 4417 net zero (not there)
    expect(lines.some((l) => /^Dr 3421 \d+ C$/.test(l))).toBe(true);
    expect(lines.some((l) => /^Cr 4411 \d+ S$/.test(l))).toBe(true);
    expect(lines.some((l) => l.startsWith('Cr 1191 370000'))).toBe(true);
    // cumulative balances at 1 January = before the close + the result that moved to 1191
    const after = await balanceSheet(Y, '2026-01-01');
    const diff = new Map<string, number>();
    for (const k of new Set([...before.keys(), ...after.keys()])) {
      const d = (after.get(k) ?? 0) - (before.get(k) ?? 0);
      if (d !== 0) diff.set(k, d);
    }
    expect([...diff.entries()].map(([k, v]) => [k.split(':')[0], v])).toEqual([['1191', -370000]]);
    expect(await blockingDiffs(Y, null)).toEqual([]);
    expect(await blockingDiffs(Y, '2026-01-01')).toEqual([]);
    // plan rev 5 M2: as of the last day of the closed year the zeroing entry is left out, so the checks agree with the documents
    expect(await blockingDiffs(Y, '2025-12-31')).toEqual([]);
    await expectLedgerClean(t, owner(Y));
  });

  it('after the close: unlocking December -> year_closed; closing again -> year_closed; the checklist reads', async () => {
    await expect(unlock(Y, 2025, 12)).rejects.toThrow('year_closed');
    await expect(closeYear(Y, yr)).rejects.toThrow('year_closed');
    const list = await t.asUser(owner(Y), (q) => q<{ code: string }>(`SELECT code FROM app.ledger_close_checklist($1)`, [yr]));
    expect(list.map((r) => r.code)).toEqual(['income_tax', 'wages', 'stock_count', 'open_runs', 'damaged_stock', 'received_not_billed']);
    const rnb = await t.asUser(owner(Y), (q) => q<{ v: string; done: boolean }>(`SELECT value_centimes::text AS v, done FROM app.ledger_close_checklist($1) WHERE code = 'received_not_billed'`, [yr]));
    expect(rnb[0]).toEqual({ v: '30000', done: false });
  });

  it('the bill of that receipt, dated and confirmed in 2026: 6111 of 2026 nets to 0 for it', async () => {
    const goods = [{ item_id: Y.cat.wood, unit_id: Y.cat.piece, qty: 3, line_total_centimes: 36000, vat_centimes: 6000, vat_rate_bp: 2000, receipt_line_id: receiptLine }];
    await bill(Y, 36000, 6000, '2026-01-05', goods);
    expect(await balance(Y, '6111', '2026-12-31')).toBe(0);
    expect(await balance(Y, '4417')).toBe(0);
    await expectLedgerClean(t, owner(Y));
  });

  it('reopen: owner only, newest closed year; the reversals keep each origin and are numbered at once; the books return', async () => {
    await expect(reopenYear(Y, yr, 'x', randomUUID(), 'finance')).rejects.toThrow('forbidden_role');
    await expect(reopenYear(Y, yr, ' ')).rejects.toThrow('invalid_event');
    const ev = randomUUID();
    await t.db.exec('CREATE SCHEMA numbering_recovery_hold');
    try {
      await expect(reopenYear(Y, yr, 'revoir les stocks', ev)).rejects.toThrow('recovery_numbering_hold');
      const uncovered = await entries(Y, "e.source_type = 'period_reversal'");
      expect(uncovered).toHaveLength(0);
    } finally {
      await t.db.exec('DROP SCHEMA numbering_recovery_hold');
    }
    const log = await reopenYear(Y, yr, 'revoir les stocks', ev);
    expect(await reopenYear(Y, yr, 'revoir les stocks', ev)).toBe(log);
    const rev = await entries(Y, `e.source_type = 'period_reversal' AND e.source_event = $2`, [`reopen:${log}`]);
    expect(rev.length).toBe(5);
    const byOrigin = (o: string) => rev.filter((e) => e.origin === o);
    expect(byOrigin('closing').length).toBe(1);
    expect(byOrigin('carry_forward').length).toBe(1);
    expect(byOrigin('opening').length).toBe(1);
    expect(byOrigin('accrual').length).toBe(2); // the accrual and its mirror
    // numbered at once, except the mirror (an ordinary entry of an open month)
    expect(rev.filter((e) => e.number === null).map((e) => e.origin)).toEqual(['accrual']);
    expect(byOrigin('opening')[0]!.journal).toBe('AN');
    expect(await countOf(log)).toBe(4);
    // the 2025 books are back to what they were before the close (classes 6 and 7 are back, the balance sheet as it was)
    expect((await balanceSheet(Y, '2025-12-31')).size).toBe(before.size);
    expect(await balance(Y, '1191')).toBe(0);
    const y = (await rows<{ status: string; closing: string | null }>(`SELECT status, closing_entry_id::text AS closing FROM fiscal_years WHERE id = $1`, [yr]))[0]!;
    expect(y).toEqual({ status: 'open', closing: null });
    await expect(reopenYear(Y, yr)).rejects.toThrow('invalid_transition');
  });

  it('the close again after a reopen uses new keys and works (December stays locked)', async () => {
    const log = await closeYear(Y, yr);
    expect(log).not.toBe(closeLog);
    expect(await balance(Y, '1191')).toBe(-370000);
    expect((await balanceSheet(Y, '2025-12-31')).size).toBe(0);
    await expectLedgerClean(t, owner(Y));
  });
});

describe('year close, January already locked; the 8900 rule; a loss; a late bill', () => {
  it('January 2026 locked before the close: the a-nouveaux opening entry is still written and numbered; a December bill after the close lands in 2026 flagged', async () => {
    const J = await mk('Janvier', { start: '2025-12-01' });
    await postInv(J, 100000, '2025-12-10');
    await receive(J, 2, 20000, '2025-12-12');
    const coveredLine = await receive(J, 1, 5000, '2025-12-14');
    // a bill dated in January, confirmed BEFORE the close, does not cover a receipt as of 31 December
    await bill(J, 6000, 1000, '2026-01-05', [{ item_id: J.cat.wood, unit_id: J.cat.piece, qty: 1, line_total_centimes: 6000, vat_centimes: 1000, vat_rate_bp: 2000, receipt_line_id: coveredLine }]);
    await lock(J, 2025, 12);
    await lock(J, 2026, 1); // January is locked while 2025 is still open
    const yr = await yearId(J, '2025-01-01');
    await closeYear(J, yr);
    const acc = (await entries(J, `e.source_type = 'year_close' AND e.source_event LIKE 'accrual:%'`))[0]!;
    expect(await shownLines(acc.id)).toEqual(['Cr 4417 25000 S', 'Dr 6111 25000']); // both receipts: the bill is dated 2026
    const open = (await entries(J, `e.origin = 'opening' AND e.entry_date = '2026-01-01'`))[0]!;
    expect(open).toMatchObject({ journal: 'AN', number: '1' });
    // the mirror slides to the first open day: February
    const mir = (await entries(J, `e.source_type = 'year_close' AND e.source_event LIKE 'mirror:%'`))[0]!;
    expect(mir.date).toBe('2026-02-01');
    // a service bill dated in December, confirmed after the close: first open day of 2026, flagged
    const late = await bill(J, 12000, 2000, '2025-12-20');
    const e = (await rows<{ date: string; doc: string; crossed: boolean }>(
      `SELECT entry_date::text AS date, doc_date::text AS doc, crossed_year AS crossed FROM ledger_entries WHERE company_id = $1 AND source_type = 'supplier_invoice' AND source_id = $2`,
      [J.id, late],
    ))[0]!;
    expect(e).toEqual({ date: '2026-02-01', doc: '2025-12-20', crossed: true });
    await expectLedgerClean(t, owner(J));
  });

  it('closing a first year while 8900 shows 1500 -> ledger_mismatch', async () => {
    const F = await mk('Ouverture', { start: '2025-12-01' });
    await t.asAdmin(async (q) => {
      const acc = async (code: string): Promise<string> => (await q<{ id: string }>(`SELECT id::text FROM ledger_accounts WHERE company_id = $1 AND code = $2`, [F.id, code]))[0]!.id;
      await q(`SELECT app._ledger_post($1, 'AN', '2025-12-01', '2025-12-01', 'opening', 'test', $2, 'o', 'ouverture', $3::jsonb, 'refuse')`, [
        F.id, randomUUID(), JSON.stringify([{ account_id: await acc('3488'), debit: 1500 }, { account_id: await acc('8900'), credit: 1500 }]),
      ]);
    });
    await lock(F, 2025, 12);
    await expect(closeYear(F, await yearId(F, '2025-01-01'))).rejects.toThrow('ledger_mismatch');
  });

  it('a loss goes to 1199; a year with nothing to carry closes without entries', async () => {
    const L = await mk('Perte', { start: '2025-12-01' });
    await bill(L, 12000, 2000, '2025-12-10'); // 10 000 HT charge, no sales
    await lock(L, 2025, 12);
    const yr = await yearId(L, '2025-01-01');
    await closeYear(L, yr);
    const clo = (await entries(L, `e.origin = 'closing'`))[0]!;
    expect(await shownLines(clo.id)).toEqual(['Cr 6126 10000', 'Dr 1199 10000']);
    expect(await balance(L, '1199')).toBe(10000);
    await expectLedgerClean(t, owner(L));

    const E = await mk('Vide', { start: '2025-12-01' });
    await lock(E, 2025, 12);
    const log = await closeYear(E, await yearId(E, '2025-01-01'));
    expect(await countOf(log)).toBe(0);
    expect(await entries(E, `true`)).toEqual([]);
  });
});

// ---------------------------------------------------------------------------------------------
// Timing
// ---------------------------------------------------------------------------------------------

describe('timing', () => {
  it('a month lock on a company with 5 000 entries of that month, a year of history and real documents', async () => {
    const T = await mk('Temps', { start: '2025-02-01', mode: 'monthly' });
    // some real documents so every check has work to do
    for (let i = 0; i < 5; i += 1) await postInv(T, 10000 + i, `2025-02-${String(10 + i).padStart(2, '0')}`);
    await mv(T, 'receipt', 10, 100000, '2025-02-03T10:00:00Z');
    await lock(T, 2025, 2);
    const total = Number(process.env.T10_LOAD ?? 5000);
    const loadStart = performance.now();
    await t.asAdmin(async (q) => {
      const acc = async (code: string): Promise<string> => (await q<{ id: string }>(`SELECT id::text FROM ledger_accounts WHERE company_id = $1 AND code = $2`, [T.id, code]))[0]!.id;
      const [a, b] = [await acc('3488'), await acc('4488')];
      const journal = (await q<{ id: string }>(`SELECT id::text FROM ledger_journals WHERE company_id = $1 AND code = 'OD'`, [T.id]))[0]!.id;
      await q(
        `INSERT INTO ledger_entries (id, company_id, journal_id, entry_date, doc_date, origin, source_type, source_id, source_event, label, total_centimes)
         SELECT md5('load' || g::text)::uuid, $1, $2, date '2025-03-01' + (g % 28), date '2025-03-01' + (g % 28), 'auto', 'load',
                md5('src' || g::text)::uuid, 'x', 'charge ' || g, 1000 + g
           FROM generate_series(1, $3::int) g`,
        [T.id, journal, total],
      );
      await q(
        `INSERT INTO ledger_lines (company_id, entry_id, line_no, account_id, debit_centimes, credit_centimes, label, entry_date)
         SELECT $1, md5('load' || g::text)::uuid, v.no, CASE WHEN v.no = 1 THEN $2::uuid ELSE $3::uuid END,
                CASE WHEN v.no = 1 THEN 1000 + g ELSE 0 END, CASE WHEN v.no = 2 THEN 1000 + g ELSE 0 END, 'charge', date '2025-03-01' + (g % 28)
           FROM generate_series(1, $4::int) g CROSS JOIN (VALUES (1), (2)) AS v (no)`,
        [T.id, a, b, total],
      );
    });
    // a freshly bulk-loaded table has no statistics (autovacuum does this in production); without them the planner picks a nested loop
    await t.asAdmin((q) => q('ANALYZE ledger_entries'));
    await t.asAdmin((q) => q('ANALYZE ledger_lines'));
    console.log(`load inserted in ${Math.round(performance.now() - loadStart)} ms`);
    const started = performance.now();
    const log = await lock(T, 2025, 3);
    const ms = Math.round(performance.now() - started);
    // eslint-disable-next-line no-console
    console.log(`TIMING month lock: ${total} entries (${total * 2} lines) in the month, ${ms} ms on ${t.url ? "Postgres 16" : "PGlite"}`);
    expect(await countOf(log)).toBe(total);
    const od = (await entries(T, `j.code = 'OD' AND e.entry_date >= '2025-03-01'`)).map((e) => Number(e.number));
    expect(od[0]).toBe(1);
    expect(od[od.length - 1]).toBe(total);
    expect(new Set(od).size).toBe(total);
    expect(ms).toBeLessThan(10000); // the 3 s target is for Postgres 16 (see the report); PGlite (WASM) is several times slower
    await expectLedgerClean(t, owner(T));
  }, 600_000);
});
