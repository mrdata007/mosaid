// Migration 0317 (VAT per-rate lock). Codex re-review 2, blocking case: a transfer declared in January, then a fully disallowed cash
// payment in February froze -1 at 10 % and +1 at 20 % (the loss was split over the whole bill's weights, not over the payment's own
// gross VAT per rate). Rule held here: a per-rate deduction already declared never changes in a later month; a disallowance only
// removes what the payment itself brought, per rate; no rate goes negative without a real reversal. Invented amounts, 2025 dates.
import { randomUUID } from 'node:crypto';
import { copyFileSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { openPg } from '../src/db.js';
import { migrate } from '../src/migrate.js';
import { createTestDb, expectLedgerClean, ledgerOn, MIGRATIONS_DIR, type TestDb, type UserCtx } from '../src/testing.js';
import { approveInvoiceText, createInvoice, postInvoice, seedInvoicing, serviceLine, type InvoicingCo } from './fixtures/invoicing.js';

// Restrict only the test database bootstrap for the historical fixture. All phases
// still run the real checksum-tracked migrator on the selected database engine.
const migrationPrefix = vi.hoisted(() => ({ directory: undefined as string | undefined }));
vi.mock('../src/migrate.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../src/migrate.js')>();
  return {
    ...real,
    migrate: (db: Parameters<typeof real.migrate>[0], dir: string) => real.migrate(db, migrationPrefix.directory ?? dir),
  };
});

let t: TestDb;

async function rows<T extends object>(sql: string, params: unknown[] = []): Promise<T[]> {
  return t.asAdmin((q) => q<T>(sql, params));
}
async function val<T>(c: UserCtx, sql: string, params: unknown[] = []): Promise<T> {
  const r = await t.asUser(c, (q) => q<{ v: T }>(sql, params));
  return r[0]!.v;
}

interface Co extends InvoicingCo {
  register: string;
}
let seq = 0;
async function fresh(mode: 'excess' | 'all' | 'off'): Promise<Co> {
  seq += 1;
  const c = await seedInvoicing(t, `RateLock ${seq}`);
  await rows('UPDATE companies SET prices_include_vat = false WHERE id = $1', [c.co.companyId]);
  await t.asUser(c.as('owner'), (q) => q(`SELECT app.set_company_cost_basis('ht')`));
  await rows(`UPDATE suppliers SET tax_id = '12345678' WHERE id = $1`, [c.p.supplier]);
  const register = await val<string>(c.as('admin'), `SELECT app.create_cash_register('Caisse')::text AS v`);
  await ledgerOn(t, c.co.companyId, '2025-01-01');
  await t.asUser(c.as('admin'), (q) => q(`SELECT app.post_cash_movement($1, 'opening', 100000000, '2025-01-01'::date)`, [register]));
  await t.asUser(c.as('owner'), (q) => q('SELECT app.save_ledger_settings($1::jsonb)', [JSON.stringify({ cash_deduction_mode: mode })]));
  return { ...c, register };
}

type BillLine = { description: string; line_total_centimes: number; vat_centimes: number; vat_rate_bp: number };
let billSeq = 0;
async function confirmedBill(c: Co, date: string, lines: BillLine[]): Promise<string> {
  billSeq += 1;
  const header = {
    supplier_id: c.p.supplier,
    supplier_ref: `RL-${billSeq}`,
    invoice_date: date,
    total_centimes: lines.reduce((s, l) => s + l.line_total_centimes, 0),
    vat_centimes: lines.reduce((s, l) => s + l.vat_centimes, 0),
  };
  const id = await val<string>(
    c.as('achats'),
    `SELECT app.propose_supplier_invoice($1, 'test/f.jpg', NULL, $2::jsonb, $3::jsonb, 'invoice'::app.payable_kind)::text AS v`,
    [randomUUID(), JSON.stringify(header), JSON.stringify(lines)],
  );
  await val(c.as('achats'), 'SELECT app.confirm_supplier_invoice($1) AS v', [id]);
  return id;
}
const suppPay = (c: Co, method: 'cash' | 'transfer', amount: number, on: string, bill: string | null): Promise<string> =>
  val<string>(
    c.as('admin'),
    `SELECT app.record_supplier_payment_once(gen_random_uuid(), $1, $2::app.payment_method, $3, $4::date, '{}'::jsonb, $5, $6::jsonb)::text AS v`,
    [c.p.supplier, method, amount, on, method === 'cash' ? c.register : null, JSON.stringify(bill ? [{ document_id: bill, amount_centimes: amount }] : [])],
  );

type VatRow = { side: string; line: string; vat_rate_bp: number | null; vat_centimes: string };
const vatReturn = (c: Co, year: number, period: number): Promise<VatRow[]> =>
  t.asUser(c.as('owner'), (q) => q<VatRow>('SELECT side, line, vat_rate_bp, vat_centimes::text FROM app.ledger_vat_return($1, $2, NULL)', [year, period]));
const releve = (c: Co, year: number, period: number): Promise<{ rate: number; vat: string; lost: string }[]> =>
  t.asUser(c.as('owner'), (q) => q<{ rate: number; vat: string; lost: string }>(`SELECT vat_rate_bp AS rate, vat_centimes::text AS vat, lost_centimes::text AS lost FROM app.ledger_vat_deductions($1, $2)`, [year, period]));
const declare = (c: Co, year: number, period: number): Promise<unknown> =>
  t.asUser(c.as('owner'), (q) => q('SELECT app.declare_vat_return_once($1, $2, $3)', [randomUUID(), year, period]));
/** Deductible VAT per rate of a return (the declaration lines). */
const byRate = (r: VatRow[], rates: number[]): number[] =>
  rates.map((rate) => r.filter((x) => x.side === 'deductible' && x.vat_rate_bp === rate).reduce((s, x) => s + Number(x.vat_centimes), 0));
const totalDeductible = (r: VatRow[]): number => Number(r.find((x) => x.side === 'total' && x.line === 'deductible')?.vat_centimes ?? 0);
const releveByRate = async (c: Co, y: number, m: number, rates: number[]): Promise<number[]> => {
  const rel = await releve(c, y, m);
  for (const x of rel) expect(Number(x.vat)).toBeGreaterThanOrEqual(0);
  return rates.map((rate) => rel.filter((x) => x.rate === rate).reduce((s, x) => s + Number(x.vat), 0));
};

beforeAll(async () => {
  t = await createTestDb();
  // the old per-document loops (test-only), to compare the set-based rows with under late allocations (0318)
  await t.db.exec(readFileSync(new URL('./fixtures/ledger-vat-reference.sql', import.meta.url), 'utf8'));
});
afterAll(async () => {
  await t.db.close();
});

const codexLines: BillLine[] = [
  { description: 'R10', line_total_centimes: 1100011, vat_centimes: 100001, vat_rate_bp: 1000 },
  { description: 'R20', line_total_centimes: 600006, vat_centimes: 100001, vat_rate_bp: 2000 },
];

describe('0317: a disallowed payment takes back only what it brought, per rate', () => {
  for (const mode of ['all', 'excess'] as const) {
    it(`Codex's case, mode ${mode}: transfer 9 declared in January, then 1 700 008 cash on 3 February above the daily ceiling -> February 10 % = 0, 20 % = 0`, async () => {
      const c = await fresh(mode);
      const bill = await confirmedBill(c, '2025-01-02', codexLines);
      await suppPay(c, 'transfer', 9, '2025-01-03', bill);
      const jan = await vatReturn(c, 2025, 1);
      expect(byRate(jan, [1000, 2000])).toEqual([1, 0]);
      await declare(c, 2025, 1);
      if (mode === 'excess') await suppPay(c, 'cash', 500000, '2025-02-03', null); // uses the day's ceiling up first
      await suppPay(c, 'cash', 1700008, '2025-02-03', bill);
      const feb = await vatReturn(c, 2025, 2);
      expect(byRate(feb, [1000, 2000])).toEqual([0, 0]);
      expect(totalDeductible(feb)).toBe(0);
      expect(await releveByRate(c, 2025, 2, [1000, 2000])).toEqual([0, 0]);
      await declare(c, 2025, 2);
      // frozen: the declared return reads the same, and January did not move
      expect(byRate(await vatReturn(c, 2025, 2), [1000, 2000])).toEqual([0, 0]);
      expect(byRate(await vatReturn(c, 2025, 1), [1000, 2000])).toEqual([1, 0]);
      const frozen = await rows<{ vat: string }>(
        `SELECT sum((d->>'vat')::bigint - (d->>'lost')::bigint)::text AS vat FROM vat_returns r CROSS JOIN LATERAL jsonb_array_elements(r.deductions) d
          WHERE r.company_id = $1 AND r.period_end = '2025-02-28' AND (d->>'rate')::int IN (1000, 2000) GROUP BY (d->>'rate')::int ORDER BY (d->>'rate')::int`,
        [c.co.companyId],
      );
      expect(frozen.map((r) => r.vat)).toEqual(['0', '0']);
      await expectLedgerClean(t, c.as('owner'));
    });
  }

  it('partly disallowed (daily ceiling half used): no rate goes below zero, the total is as before, relevé = declaration lines, frozen', async () => {
    const c = await fresh('excess');
    const bill = await confirmedBill(c, '2025-01-02', codexLines);
    await suppPay(c, 'transfer', 9, '2025-01-03', bill);
    await declare(c, 2025, 1);
    await suppPay(c, 'cash', 250000, '2025-02-03', null);
    await suppPay(c, 'cash', 700000, '2025-02-03', bill); // 450 000 of it above the ceiling
    const feb = await vatReturn(c, 2025, 2);
    const r = byRate(feb, [1000, 2000]);
    expect(r[0]).toBeGreaterThanOrEqual(0);
    expect(r[1]).toBeGreaterThanOrEqual(0);
    const share = rdiv(700009, 200002, 1700017) - rdiv(9, 200002, 1700017);
    const lost = rdiv(share, 450000, 700000);
    expect(r[0]! + r[1]!).toBe(share - lost);
    expect(await releveByRate(c, 2025, 2, [1000, 2000])).toEqual(r);
    await declare(c, 2025, 2);
    expect(byRate(await vatReturn(c, 2025, 2), [1000, 2000])).toEqual(r);
    await expectLedgerClean(t, c.as('owner'));
  });
});

// ---- property: random multi-rate bills, partial transfers and cash, three ceiling modes, declared month by month ----------------
let seed = 1;
const rnd = (): number => {
  seed = (seed * 1103515245 + 12345) & 0x7fffffff;
  return seed / 0x7fffffff;
};
const ri = (a: number, b: number): number => a + Math.floor(rnd() * (b - a + 1));
/** round half up of a * b / d, exact in integers */
function rdiv(a: number, b: number, d: number): number {
  return Number((2n * BigInt(a) * BigInt(b) + BigInt(d)) / (2n * BigInt(d)));
}

interface Pay {
  bill: number | null; // index of the bill, null = unallocated cash payment to the supplier
  method: 'cash' | 'transfer';
  amount: number;
  month: number;
  day: number;
  idx: number;
}
const DAY = 500000;
const MONTH = 5000000;

/** The expected deductible VAT per month, independent of the database: cumulative entitlement per bill, loss per payment. */
function expectedPerMonth(mode: string, bills: { total: number; vat: number }[], pays: Pay[]): number[] {
  const out = [0, 0, 0, 0];
  const cash = pays.filter((p) => p.method === 'cash');
  const key = (p: Pay): number => p.month * 100 + p.day;
  const cum = bills.map(() => 0);
  const prev = bills.map(() => 0);
  for (const p of [...pays].sort((a, b) => key(a) - key(b) || a.idx - b.idx)) {
    let over = 0;
    if (p.method === 'cash' && mode !== 'off') {
      const before = cash.filter((q) => key(q) < key(p) || (key(q) === key(p) && q.idx < p.idx));
      const day = before.filter((q) => key(q) === key(p)).reduce((s, q) => s + q.amount, 0);
      const month = before.filter((q) => q.month === p.month).reduce((s, q) => s + q.amount, 0);
      over = Math.max(Math.min(p.amount, Math.max(0, day + p.amount - DAY)), Math.min(p.amount, Math.max(0, month + p.amount - MONTH)));
      if (mode === 'all' && over > 0) over = p.amount;
    }
    if (p.bill === null) continue; // an unallocated payment has no VAT to deduct (it only uses up the ceiling)
    const b = bills[p.bill]!;
    cum[p.bill]! += p.amount;
    const sCum = cum[p.bill]! >= b.total ? b.vat : Math.min(b.vat, Math.max(0, rdiv(cum[p.bill]!, b.vat, b.total)));
    const share = sCum - prev[p.bill]!;
    prev[p.bill] = sCum;
    const loss = over > 0 ? rdiv(share, over, p.amount) : 0;
    out[p.month - 1]! += share - loss;
  }
  return out;
}

describe('0317: property, random bills over four declared months', () => {
  const RATES = [700, 1000, 2000];
  for (const mode of ['excess', 'all', 'off'] as const) {
    for (const s of [11, 29, 47]) {
      it(`mode ${mode}, seed ${s}: per-rate deductions never fall, no rate negative, each month and the life total equal the model to the centime`, { timeout: 240_000 }, async () => {
        seed = s * 7919;
        const c = await fresh(mode);
        const bills: { total: number; vat: number; byRate: Record<number, number> }[] = [];
        const ids: string[] = [];
        const nBills = ri(3, 4);
        for (let i = 0; i < nBills; i += 1) {
          let rates = RATES.filter(() => rnd() < 0.75);
          if (rates.length < 2) rates = [1000, 2000];
          const lines: BillLine[] = rates.map((r) => {
            const ttc = ri(100000, 2000000) + ri(0, 99);
            return { description: `L${r}`, line_total_centimes: ttc, vat_centimes: rdiv(ttc, r, 10000 + r), vat_rate_bp: r };
          });
          ids.push(await confirmedBill(c, '2025-01-02', lines));
          bills.push({
            total: lines.reduce((a, l) => a + l.line_total_centimes, 0),
            vat: lines.reduce((a, l) => a + l.vat_centimes, 0),
            byRate: Object.fromEntries(lines.map((l) => [l.vat_rate_bp, l.vat_centimes])),
          });
        }
        // payments: each bill paid in 3-6 parts at random days, the last part sometimes left unpaid; plus loose cash payments
        const pays: Pay[] = [];
        bills.forEach((b, bi) => {
          let left = b.total;
          const parts = ri(3, 6);
          for (let k = 0; k < parts && left > 0; k += 1) {
            const amt = k === parts - 1 && rnd() < 0.7 ? left : Math.min(left, ri(1, Math.max(2, Math.floor(b.total / 2))));
            left -= amt;
            pays.push({ bill: bi, method: rnd() < 0.55 ? 'cash' : 'transfer', amount: amt, month: ri(1, 4), day: ri(3, 28), idx: 0 });
          }
        });
        for (let k = 0, n = ri(1, 3); k < n; k += 1) pays.push({ bill: null, method: 'cash', amount: ri(100000, 600000), month: ri(1, 4), day: ri(3, 28), idx: 0 });
        pays.sort((a, b) => a.month * 100 + a.day - (b.month * 100 + b.day));
        pays.forEach((p, i) => (p.idx = i));
        for (const p of pays) {
          const d = `2025-${String(p.month).padStart(2, '0')}-${String(p.day).padStart(2, '0')}`;
          await suppPay(c, p.method, p.amount, d, p.bill === null ? null : ids[p.bill]!);
        }
        const expected = expectedPerMonth(mode, bills, pays);
        let cumRates = [0, 0, 0];
        let life = 0;
        for (const m of [1, 2, 3, 4]) {
          const ret = await vatReturn(c, 2025, m);
          const pm = byRate(ret, RATES);
          expect(await releveByRate(c, 2025, m, RATES), `relevé = declaration lines, month ${m}`).toEqual(pm);
          // a month adds to each rate (never subtracts): cumulative per rate never decreases without a reversal
          for (const v of pm) expect(v, `no negative rate, month ${m}`).toBeGreaterThanOrEqual(0);
          expect(pm.reduce((a, b) => a + b, 0)).toBe(totalDeductible(ret));
          expect(totalDeductible(ret), `month ${m} total`).toBe(expected[m - 1]);
          cumRates = cumRates.map((v, i) => v + pm[i]!);
          life += totalDeductible(ret);
          await declare(c, 2025, m);
          // the declared month reads the same afterwards
          expect(byRate(await vatReturn(c, 2025, m), RATES)).toEqual(pm);
        }
        // life total = model; a rate never gets more than the VAT of its bills
        expect(life).toBe(expected.reduce((a, b) => a + b, 0));
        RATES.forEach((r, i) => expect(cumRates[i]!).toBeLessThanOrEqual(bills.reduce((a, b) => a + (b.byRate[r] ?? 0), 0)));
        await expectLedgerClean(t, c.as('owner'));
      });
    }
  }
});

// ---- 0318: frozen per-rate figures never move (Codex 0317 re-review, late allocation of an earlier-dated payment) ------------------
const allocate = (c: Co, pay: string, bill: string, amount: number): Promise<string> =>
  val<string>(c.as('admin'), 'SELECT app.allocate_payment_once($1, $2, $3, $4, $5)::text AS v', [randomUUID(), 'out', pay, bill, amount]);
type DedRow = { period_end: string; doc: string; pay: string | null; rate: number; vat: string; lost: string };
const frozenRows = (c: Co): Promise<DedRow[]> =>
  rows<DedRow>(
    `SELECT r.period_end::text AS period_end, d->>'doc' AS doc, d->>'pay' AS pay, (d->>'rate')::int AS rate, (d->>'vat')::bigint::text AS vat,
            coalesce((d->>'lost')::bigint, 0)::text AS lost
       FROM vat_returns r CROSS JOIN LATERAL jsonb_array_elements(r.deductions) d
      WHERE r.company_id = $1 ORDER BY r.period_end, d->>'doc', d->>'pay', (d->>'rate')::int`,
    [c.co.companyId],
  );
/** A (document, payment) frozen in one return never shows again in a later return unless something happened to that payment. */
function expectNoRefrozenPayment(fr: DedRow[]): void {
  const first = new Map<string, string>();
  for (const r of fr) {
    if (!r.pay) continue;
    const k = `${r.doc}|${r.pay}`;
    const f = first.get(k);
    if (f === undefined) first.set(k, r.period_end);
    else if (f !== r.period_end) throw new Error(`payment ${r.pay} frozen in ${f} moves again in ${r.period_end}: rate ${r.rate} vat ${r.vat} lost ${r.lost}`);
  }
}

describe('0318: a late allocation of an earlier-dated payment never re-splits a declared transfer', () => {
  for (const mode of ['all', 'excess'] as const) {
    it(`Codex's 0317 repro, mode ${mode}: cash of 3 January allocated after January is declared -> February 10 % = 0, 20 % = 0, transfer untouched`, async () => {
      const c = await fresh(mode);
      const bill = await confirmedBill(c, '2025-01-02', codexLines);
      if (mode === 'excess') await suppPay(c, 'cash', 500000, '2025-01-03', null); // uses the day's ceiling up first
      const cash = await suppPay(c, 'cash', 1700008, '2025-01-03', null); // recorded, not allocated
      const transfer = await suppPay(c, 'transfer', 9, '2025-01-04', bill);
      expect(byRate(await vatReturn(c, 2025, 1), [1000, 2000])).toEqual([1, 0]);
      await declare(c, 2025, 1);
      await allocate(c, cash, bill, 1700008); // the only new business event
      const feb = await vatReturn(c, 2025, 2);
      expect(byRate(feb, [1000, 2000])).toEqual([0, 0]);
      expect(totalDeductible(feb)).toBe(0);
      expect(await releveByRate(c, 2025, 2, [1000, 2000])).toEqual([0, 0]);
      await declare(c, 2025, 2);
      expect(byRate(await vatReturn(c, 2025, 2), [1000, 2000])).toEqual([0, 0]);
      expect(byRate(await vatReturn(c, 2025, 1), [1000, 2000])).toEqual([1, 0]);
      const fr = await frozenRows(c);
      const febRows = fr.filter((r) => r.period_end === '2025-02-28');
      // no adjustment to the transfer at any rate; the cash loses exactly its own gross VAT per rate
      expect(febRows.filter((r) => r.pay === transfer)).toEqual([]);
      const cashRows = febRows.filter((r) => r.pay === cash);
      expect(cashRows.map((r) => r.rate)).toEqual([1000, 2000]);
      for (const r of cashRows) expect(r.lost).toBe(r.vat);
      expect(cashRows.reduce((s, r) => s + Number(r.vat), 0)).toBe(200001);
      const perRate = [1000, 2000].map((rate) => febRows.filter((r) => r.rate === rate).reduce((s, r) => s + Number(r.vat) - Number(r.lost), 0));
      expect(perRate).toEqual([0, 0]);
      expectNoRefrozenPayment(fr);
      await expectLedgerClean(t, c.as('owner'));
    });
  }

  it('a late allocation that is fully deductible (transfer dated before the declared one) lands whole in the next month, the declared transfer does not move', async () => {
    const c = await fresh('all');
    const bill = await confirmedBill(c, '2025-01-02', codexLines);
    const early = await suppPay(c, 'transfer', 850004, '2025-01-03', null);
    const transfer = await suppPay(c, 'transfer', 9, '2025-01-04', bill);
    const jan = byRate(await vatReturn(c, 2025, 1), [1000, 2000]);
    await declare(c, 2025, 1);
    await allocate(c, early, bill, 850004);
    const feb = byRate(await vatReturn(c, 2025, 2), [1000, 2000]);
    for (const v of feb) expect(v).toBeGreaterThanOrEqual(0);
    expect(feb[0]! + feb[1]!).toBe(rdiv(850013, 200002, 1700017) - rdiv(9, 200002, 1700017));
    await declare(c, 2025, 2);
    expect(byRate(await vatReturn(c, 2025, 1), [1000, 2000])).toEqual(jan);
    const fr = await frozenRows(c);
    expect(fr.filter((r) => r.period_end === '2025-02-28' && r.pay === transfer)).toEqual([]);
    expectNoRefrozenPayment(fr);
    await expectLedgerClean(t, c.as('owner'));
  });
});

const filedReturns = (c: Co): Promise<{ filed: string }[]> =>
  rows<{ filed: string }>("SELECT (to_jsonb(r) - 'ras_settlement')::text AS filed FROM vat_returns r WHERE r.company_id = $1 ORDER BY r.period_start", [c.co.companyId]);
const signedReleve = (c: Co, month: number): Promise<{ rate: number; vat: string; lost: string }[]> =>
  t.asUser(c.as('owner'), (q) => q<{ rate: number; vat: string; lost: string }>(
    'SELECT vat_rate_bp AS rate, vat_centimes::text AS vat, lost_centimes::text AS lost FROM app.ledger_vat_deductions(2025, $1) ORDER BY vat_rate_bp, vat_centimes',
    [month],
  ));

describe('0318 STOP: absence of a rounded detail does not make a previously counted allocation new', () => {
  it.each(['all', 'excess', 'off'] as const)('preserves an unchanged filed allocation with zero detail, ceiling %s', async (mode) => {
    const c = await fresh(mode);
    const bill = await confirmedBill(c, '2025-01-02', [
      { description: 'R10', line_total_centimes: 11000, vat_centimes: 1000, vat_rate_bp: 1000 },
      { description: 'R20', line_total_centimes: 12000, vat_centimes: 2000, vat_rate_bp: 2000 },
    ]);
    if (mode === 'excess') await suppPay(c, 'cash', 500000, '2025-01-03', null);
    const zero = await suppPay(c, 'cash', 1, '2025-01-03', bill);
    const transfer = await suppPay(c, 'transfer', 3, '2025-01-04', bill);
    await declare(c, 2025, 1);
    expect(byRate(await vatReturn(c, 2025, 1), [1000, 2000])).toEqual([0, 1]);
    const jan = await frozenRows(c);
    expect(jan.map((row) => row.pay)).toContain(transfer);
    expect(jan.map((row) => row.pay)).not.toContain(zero);
    const [filedJan] = await filedReturns(c);

    const draft = byRate(await vatReturn(c, 2025, 2), [1000, 2000]);
    const draftRows = await signedReleve(c, 2);
    await declare(c, 2025, 2);
    expect((await filedReturns(c))[0]).toEqual(filedJan);
    const febRows = (await frozenRows(c)).filter((row) => row.period_end === '2025-02-28');
    // Check row identity as well as totals: a fabricated +1 and -1 cancel when ceilings are off.
    expect({ draft, draftRows, febRows }).toEqual({ draft: [0, 0], draftRows: [], febRows: [] });
    await expectLedgerClean(t, c.as('owner'));
  });

  it('does not create positive VAT after a rounded zero followed by a fully disallowed cash allocation', async () => {
    const c = await fresh('all');
    const bill = await confirmedBill(c, '2025-01-02', [
      { description: 'R10', line_total_centimes: 1100000, vat_centimes: 100000, vat_rate_bp: 1000 },
      { description: 'R20', line_total_centimes: 1200000, vat_centimes: 200000, vat_rate_bp: 2000 },
    ]);
    const zero = await suppPay(c, 'transfer', 1, '2025-01-03', bill);
    await suppPay(c, 'cash', 700001, '2025-01-04', bill);
    await declare(c, 2025, 1);
    expect(byRate(await vatReturn(c, 2025, 1), [1000, 2000])).toEqual([0, 0]);
    expect((await frozenRows(c)).map((row) => row.pay)).not.toContain(zero);
    const [filedJan] = await filedReturns(c);

    const draft = byRate(await vatReturn(c, 2025, 2), [1000, 2000]);
    const draftRows = await signedReleve(c, 2);
    await declare(c, 2025, 2);
    expect((await filedReturns(c))[0]).toEqual(filedJan);
    const febRows = (await frozenRows(c)).filter((row) => row.period_end === '2025-02-28');
    expect({ draft, draftRows, febRows }).toEqual({ draft: [0, 0], draftRows: [], febRows: [] });
    await expectLedgerClean(t, c.as('owner'));
  });
});

async function withHistoricalVatDb(
  fixture: 316 | 317 | 318 | 325 | '0325-preview',
  run: (upgrade: () => Promise<void>) => Promise<void>,
): Promise<void> {
  const version = fixture === '0325-preview' ? 325 : fixture;
  const current = t;
  const dir = mkdtempSync(join(tmpdir(), 'ledger-vat-history-'));
  let historical: TestDb | undefined;
  try {
    const files = readdirSync(MIGRATIONS_DIR).filter((file) => /^\d{4}_.*\.sql$/.test(file));
    const prerequisites = version === 325 ? ['0542', '0543'] : [];
    for (const file of files.filter((file) => Number(file.slice(0, 4)) <= version || prerequisites.includes(file.slice(0, 4)))) {
      copyFileSync(join(MIGRATIONS_DIR, file), join(dir, file));
    }
    if (version === 318) copyFileSync(new URL('./fixtures/0318-preview.sql', import.meta.url), join(dir, '0318_ledger_vat_frozen_rates.sql'));
    if (fixture === '0325-preview') copyFileSync(new URL('./fixtures/0325-preview.sql', import.meta.url), join(dir, '0325_ras_receivable_routing.sql'));
    migrationPrefix.directory = dir;
    try {
      historical = await createTestDb();
    } finally {
      migrationPrefix.directory = undefined;
    }
    t = historical;
    const last = String(version).padStart(4, '0');
    expect(await rows('SELECT version FROM schema_migrations WHERE version >= $1 ORDER BY version', [last]))
      .toEqual([last, ...prerequisites].map(version => ({ version })));
    await run(async () => {
      const upgrades = files.filter((file) => Number(file.slice(0, 4)) >= Math.min(version + 1, 318));
      for (const file of upgrades) copyFileSync(join(MIGRATIONS_DIR, file), join(dir, file));
      const applied = await migrate(t.db, dir);
      if (version <= 318) expect(applied).toContain('0318');
      if (fixture === '0325-preview') expect(applied).toContain('0325');
      expect(applied).toContain('0326');
      expect(await migrate(t.db, dir)).toEqual([]);
    });
  } finally {
    t = current;
    await historical?.db.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

it('0318 STOP: upgrades populated 0317 filings without moving old values or creating VAT in empty March', { timeout: 120_000 }, async () => {
  await withHistoricalVatDb(317, async (upgrade) => {
    const c = await fresh('all');
    const bill = await confirmedBill(c, '2025-01-02', codexLines);
    const cash = await suppPay(c, 'cash', 1700008, '2025-01-03', null);
    await suppPay(c, 'transfer', 9, '2025-01-04', bill);
    // A distinct, fully deductible transfer exercises the real reversal path later.
    const otherBill = await confirmedBill(c, '2025-01-05', [
      { description: 'R20 reversal', line_total_centimes: 12000, vat_centimes: 2000, vat_rate_bp: 2000 },
    ]);
    const reversible = await suppPay(c, 'transfer', 12000, '2025-01-06', otherBill);
    await declare(c, 2025, 1);
    await allocate(c, cash, bill, 1700008);
    await declare(c, 2025, 2);
    expect(byRate(await vatReturn(c, 2025, 1), [1000, 2000])).toEqual([1, 2000]);
    expect(byRate(await vatReturn(c, 2025, 2), [1000, 2000])).toEqual([-1, 1]);
    const stored = await filedReturns(c);
    const publicReturn = (month: number) => t.asUser(c.as('owner'), (q) =>
      q('SELECT * FROM app.ledger_vat_return(2025, $1, NULL) ORDER BY side, line, vat_rate_bp', [month]));
    const publicFigures = async () => [await publicReturn(1), await publicReturn(2)];
    const figures = await publicFigures();
    expect(byRate(await vatReturn(c, 2025, 3), [1000, 2000])).toEqual([0, 0]);
    expect(await signedReleve(c, 3)).toEqual([]);
    await expectLedgerClean(t, c.as('owner'));

    await upgrade();
    expect(await filedReturns(c)).toEqual(stored);
    expect(await publicFigures()).toEqual(figures);

    const march = byRate(await vatReturn(c, 2025, 3), [1000, 2000]);
    const marchRows = await signedReleve(c, 3);
    // The settled balance must be valid even though the historic filings have offsetting rates.
    const marchResult = await declare(c, 2025, 3).then(() => 'declared', (error: Error) => error.message);
    expect({ march, marchRows, marchResult }).toEqual({ march: [0, 0], marchRows: [], marchResult: 'declared' });
    expect((await frozenRows(c)).filter((row) => row.period_end === '2025-03-31')).toEqual([]);

    const filedThroughMarch = await filedReturns(c);
    await val(c.as('admin'), "SELECT app.set_payment_status($1, 'cancelled'::app.payment_status, '2025-04-08'::date) AS v", [reversible]);
    expect(byRate(await vatReturn(c, 2025, 4), [1000, 2000])).toEqual([0, -2000]);
    await declare(c, 2025, 4);
    expect((await filedReturns(c)).slice(0, 3)).toEqual(filedThroughMarch);
    expect(await publicFigures()).toEqual(figures);
    await expectLedgerClean(t, c.as('owner'));
  });
});

it('0318 reverses the signed shares actually filed under 0316 after an idle return', { timeout: 120_000 }, async () => {
  await withHistoricalVatDb(316, async (upgrade) => {
    const c = await fresh('all');
    const bill = await confirmedBill(c, '2025-01-02', codexLines);
    await suppPay(c, 'transfer', 9, '2025-01-03', bill);
    await declare(c, 2025, 1);
    const cash = await suppPay(c, 'cash', 1700008, '2025-02-03', bill);
    await declare(c, 2025, 2);
    // 0316 assigned the extra centime of gross and cash loss to opposite rates.
    expect((await frozenRows(c)).filter((row) => row.pay === cash).map(({ rate, vat, lost }) => ({ rate, vat, lost }))).toEqual([
      { rate: 1000, vat: '100000', lost: '100001' },
      { rate: 2000, vat: '100001', lost: '100000' },
    ]);
    expect(byRate(await vatReturn(c, 2025, 2), [1000, 2000])).toEqual([-1, 1]);
    const filed = await filedReturns(c);

    await upgrade();
    expect(await signedReleve(c, 3)).toEqual([]);
    expect(byRate(await vatReturn(c, 2025, 3), [1000, 2000])).toEqual([0, 0]);
    await declare(c, 2025, 3);
    const throughMarch = await filedReturns(c);
    expect(throughMarch.slice(0, 2)).toEqual(filed);

    await val(c.as('admin'), "SELECT app.set_payment_status($1, 'cancelled'::app.payment_status, '2025-04-08'::date) AS v", [cash]);
    expect(await signedReleve(c, 4)).toEqual([
      { rate: 1000, vat: '1', lost: '-100001' },
      { rate: 2000, vat: '-1', lost: '-100000' },
    ]);
    expect(byRate(await vatReturn(c, 2025, 4), [1000, 2000])).toEqual([1, -1]);
    await declare(c, 2025, 4);
    expect((await frozenRows(c)).filter((row) => row.period_end === '2025-04-30').map(({ pay, rate, vat, lost }) => ({ pay, rate, vat, lost }))).toEqual([
      { pay: cash, rate: 1000, vat: '-100000', lost: '-100001' },
      { pay: cash, rate: 2000, vat: '-100001', lost: '-100000' },
    ]);
    expect((await filedReturns(c)).slice(0, 3)).toEqual(throughMarch);

    const replacement = await suppPay(c, 'transfer', 1700008, '2025-05-08', null);
    await allocate(c, replacement, bill, 1700008);
    expect(byRate(await vatReturn(c, 2025, 5), [1000, 2000])).toEqual([100000, 100001]);
    await declare(c, 2025, 5);
    expect((await filedReturns(c)).slice(0, 3)).toEqual(throughMarch);
    await expectLedgerClean(t, c.as('owner'));
  });
});


const setSupplierTaxId = (c: Co, taxId: string | null) =>
  rows('UPDATE suppliers SET tax_id = $2 WHERE id = $1', [c.p.supplier, taxId]);

async function expectSameTimestampFiling(upgrade?: () => Promise<void>, excluded = false): Promise<void> {
  const c = await fresh('off');
  if (excluded) await setSupplierTaxId(c, null);
  const bill = await confirmedBill(c, '2025-01-02', codexLines);
  const early = await suppPay(c, 'transfer', 9, '2025-01-03', null);
  const filed = await suppPay(c, 'transfer', 9, '2025-01-04', bill);
  const allocation = await t.asUser(c.as('owner'), async (q) => {
    await q('SELECT app.declare_vat_return_once($1, 2025, 1)', [randomUUID()]);
    const result = await q<{ id: string }>('SELECT app.allocate_payment_once($1, $2, $3, $4, 9)::text AS id', [
      randomUUID(), 'out', early, bill,
    ]);
    return result[0]!.id;
  });
  expect(await rows(
    `SELECT a.created_at = r.declared_at AS tied
       FROM payment_allocations a JOIN vat_returns r ON a.company_id = r.company_id
      WHERE a.id = $1 AND r.period_end = '2025-01-31'`,
    [allocation],
  )).toEqual([{ tied: true }]);
  const filedJanuary = await filedReturns(c);
  if (upgrade) await upgrade();
  if (excluded) await setSupplierTaxId(c, '12345678');
  expect(await filedReturns(c)).toEqual(filedJanuary);
  expect(byRate(await vatReturn(c, 2025, 1), [1000, 2000])).toEqual(excluded ? [0, 0] : [1, 0]);
  const expectedFebruary = excluded ? [1, 1] : [0, 1];
  expect(byRate(await vatReturn(c, 2025, 2), [1000, 2000])).toEqual(expectedFebruary);
  await declare(c, 2025, 2);
  expect((await filedReturns(c)).slice(0, 1)).toEqual(filedJanuary);
  expect(byRate(await vatReturn(c, 2025, 2), [1000, 2000])).toEqual(expectedFebruary);
  const detail = await frozenRows(c);
  if (!excluded) expect(detail.map(({ period_end, pay, rate, vat }) => ({ period_end, pay, rate, vat }))).toEqual([
    { period_end: '2025-01-31', pay: filed, rate: 1000, vat: '1' },
    { period_end: '2025-01-31', pay: filed, rate: 2000, vat: '0' },
    { period_end: '2025-02-28', pay: early, rate: 1000, vat: '0' },
    { period_end: '2025-02-28', pay: early, rate: 2000, vat: '1' },
  ]);
  await expectLedgerClean(t, c.as('owner'));
}

it('native 0318 distinguishes a late allocation from filing at the same transaction timestamp', async () => {
  await expectSameTimestampFiling();
});

it('0317 upgrade to 0318 distinguishes a late allocation from filing at the same transaction timestamp', { timeout: 120_000 }, async () => {
  await withHistoricalVatDb(317, expectSameTimestampFiling);
});

it('0317 upgrade recovers excluded entitlement with a same-transaction timestamp tie', { timeout: 120_000 }, async () => {
  await withHistoricalVatDb(317, (upgrade) => expectSameTimestampFiling(upgrade, true));
});

describe.skipIf(!process.env.TEST_DATABASE_URL)('0317 upgrade with a filing concurrent with an uncommitted allocation', () => {
  it.each(['distinct payments', 'same payment', 'excluded supplier'] as const)('%s', { timeout: 120_000 }, async (fixture) => {
    await withHistoricalVatDb(317, async (upgrade) => {
      const c = await fresh('off');
      const excluded = fixture === 'excluded supplier';
      if (excluded) await setSupplierTaxId(c, null);
      const bill = await confirmedBill(c, '2025-01-02', codexLines);
      const early = await suppPay(c, 'transfer', fixture === 'same payment' ? 18 : 9, '2025-01-03', null);
      const filed = fixture === 'same payment' ? early : await suppPay(c, 'transfer', 9, '2025-01-04', bill);
      if (fixture === 'same payment') await allocate(c, filed, bill, 9);
      const owner = c.as('owner');
      const conn = await openPg(t.url!);
      const { lateId, january } = await (async () => {
        try {
          await conn.exec('BEGIN');
          await conn.exec('SET LOCAL ROLE app_user');
          await conn.query(
            "SELECT set_config('app.user_id', $1, true), set_config('app.company_id', $2, true), set_config('app.device_id', $3, true)",
            [owner.userId, owner.companyId, owner.deviceId ?? ''],
          );
          const [late] = await conn.query<{ id: string }>(
            'SELECT app.allocate_payment_once($1, $2, $3, $4, 9)::text AS id', [randomUUID(), 'out', early, bill],
          );
          await t.asUser(owner, async (q) => {
            await q("SET LOCAL lock_timeout = '3s'");
            await q('SELECT app.declare_vat_return_once($1, 2025, 1)', [randomUUID()]);
          });
          const january = await filedReturns(c);
          expect(byRate(await vatReturn(c, 2025, 1), [1000, 2000])).toEqual(excluded ? [0, 0] : [1, 0]);
          await conn.exec('COMMIT');
          return { lateId: late!.id, january };
        } finally {
          await conn.close();
        }
      })();
      expect(await rows(
        `SELECT a.created_at <= r.declared_at AS allocation_timestamp_precedes_filing
           FROM payment_allocations a JOIN vat_returns r ON a.company_id = r.company_id
          WHERE a.id = $1 AND r.period_end = '2025-01-31'`,
        [lateId],
      )).toEqual([{ allocation_timestamp_precedes_filing: true }]);

      await upgrade();
      if (excluded) await setSupplierTaxId(c, '12345678');
      expect(await filedReturns(c)).toEqual(january);
      const expectedFebruary = excluded ? [1, 1] : [0, 1];
      expect(byRate(await vatReturn(c, 2025, 2), [1000, 2000])).toEqual(expectedFebruary);
      await declare(c, 2025, 2);
      expect(byRate(await vatReturn(c, 2025, 2), [1000, 2000])).toEqual(expectedFebruary);
      expect((await filedReturns(c)).slice(0, 1)).toEqual(january);
      if (!excluded) expect((await frozenRows(c)).filter((row) => row.period_end === '2025-02-28').map(({ pay, rate, vat, lost }) => ({
        pay, rate, vat, lost,
      }))).toEqual([
        { pay: early, rate: 1000, vat: '0', lost: '0' },
        { pay: early, rate: 2000, vat: '1', lost: '0' },
      ]);
      await expectLedgerClean(t, owner);
    });
  });
});

it('0318 preserves an idle checkpoint through a partial release and a replacement allocation', async () => {
  const c = await fresh('off');
  const bill = await confirmedBill(c, '2025-01-02', codexLines);
  const first = await suppPay(c, 'transfer', 9, '2025-01-03', null);
  await allocate(c, first, bill, 9);
  const second = await suppPay(c, 'transfer', 9, '2025-01-04', null);
  const released = await allocate(c, second, bill, 9);
  await declare(c, 2025, 1);
  expect(byRate(await vatReturn(c, 2025, 1), [1000, 2000])).toEqual([1, 1]);
  expect(await signedReleve(c, 2)).toEqual([]);
  await declare(c, 2025, 2);
  const frozen = await filedReturns(c);
  // The normal release operation uses the Casablanca business day of the transaction.
  const today = await val<string>(c.as('admin'), 'SELECT app.today()::text AS v');
  const [year, month] = today.split('-').map(Number);
  await val(c.as('admin'), 'SELECT app.release_allocation_once($1, $2, $3) AS v', [randomUUID(), 'out', released]);
  expect(byRate(await vatReturn(c, year!, month!), [1000, 2000])).toEqual([0, -1]);

  const replacement = await suppPay(c, 'transfer', 18, today, null);
  await allocate(c, replacement, bill, 18);
  expect(byRate(await vatReturn(c, year!, month!), [1000, 2000])).toEqual([1, 0]);
  expect(await filedReturns(c)).toEqual(frozen);
  await expectLedgerClean(t, c.as('owner'));
});

it.each(['transfer', 'cash'] as const)('0318 releases the first filed %s allocation without re-splitting its survivor', async (method) => {
  const c = await fresh(method === 'cash' ? 'all' : 'off');
  const bill = await confirmedBill(c, '2025-01-02', codexLines);
  const first = await suppPay(c, method, method === 'cash' ? 1700008 : 9, '2025-01-03', null);
  const released = await allocate(c, first, bill, 9);
  const survivor = await suppPay(c, 'transfer', 9, '2025-01-04', bill);
  await declare(c, 2025, 1);
  const frozen = await filedReturns(c);
  type PaymentShare = Pick<DedRow, 'pay' | 'rate' | 'vat' | 'lost'>;
  const financialShares = (detail: PaymentShare[], pay: string) => detail.filter((row) => row.pay === pay)
    .map(({ rate, vat, lost }) => ({ rate, vat: Number(vat), lost: Number(lost) }));
  const initial = await frozenRows(c);
  const firstShares = financialShares(initial, first);
  expect(firstShares).toEqual([
    { rate: 1000, vat: 1, lost: method === 'cash' ? 1 : 0 },
    { rate: 2000, vat: 0, lost: 0 },
  ]);
  expect(financialShares(initial, survivor)).toEqual([
    { rate: 1000, vat: 0, lost: 0 },
    { rate: 2000, vat: 1, lost: 0 },
  ]);

  const today = await t.asUser(c.as('admin'), async (q) => {
    await q('SELECT app.release_allocation_once($1, $2, $3)', [randomUUID(), 'out', released]);
    const [day] = await q<{ today: string }>('SELECT app.today()::text AS today');
    return day!.today;
  });
  const [year, month] = today.split('-').map(Number);
  const draft = () => rows<PaymentShare>(
    `SELECT d->>'pay' AS pay, (d->>'rate')::int AS rate, d->>'vat' AS vat, d->>'lost' AS lost
       FROM app._ledger_vat_compute($1, $2, $3, 'monthly') f
       CROSS JOIN LATERAL jsonb_array_elements(f.o_ded) d
      ORDER BY (d->>'rate')::int`,
    [c.co.companyId, year, month],
  );
  const reversal = await draft();
  expect(financialShares(reversal, first)).toEqual(firstShares.map(({ rate, vat, lost }) => ({
    rate, vat: 0 - vat, lost: 0 - lost,
  })));
  expect(reversal.filter((row) => row.pay !== first)).toEqual([]);
  expect(byRate(await vatReturn(c, year!, month!), [1000, 2000])).toEqual([method === 'cash' ? 0 : -1, 0]);

  const replacement = await suppPay(c, 'transfer', 18, today, null);
  await allocate(c, replacement, bill, 18);
  const afterReplacement = await draft();
  expect(financialShares(afterReplacement, first)).toEqual(financialShares(reversal, first));
  expect(financialShares(afterReplacement, survivor)).toEqual([]);
  expect(financialShares(afterReplacement, replacement)).toEqual([
    { rate: 1000, vat: 2, lost: 0 },
    { rate: 2000, vat: 0, lost: 0 },
  ]);
  expect(byRate(await vatReturn(c, year!, month!), [1000, 2000])).toEqual([method === 'cash' ? 2 : 1, 0]);
  expect(await filedReturns(c)).toEqual(frozen);
  await expectLedgerClean(t, c.as('owner'));
});

// ---- 0318 property: payments recorded first, some allocated only after later months are declared, in random orders ---------------
interface LPay {
  bill: number | null; // the bill it pays (null = loose cash, never allocated)
  method: 'cash' | 'transfer';
  amount: number;
  month: number;
  day: number;
  idx: number; // recording order
  late: boolean; // recorded unallocated, allocated after month allocAfter is declared
  allocAfter: number;
  allocated: boolean;
  rank: number | null; // the month whose declaration first counted the allocation (model of the frozen order)
  id?: string;
}
const keyOf = (p: LPay): number => p.month * 100 + p.day;

/** Cash above the ceiling for each cash payment (by payment day, then recording order), independent of the database. */
function overOf(mode: string, pays: LPay[]): Map<number, number> {
  const out = new Map<number, number>();
  const cash = pays.filter((p) => p.method === 'cash');
  for (const p of cash) {
    let over = 0;
    if (mode !== 'off') {
      const before = cash.filter((q) => keyOf(q) < keyOf(p) || (keyOf(q) === keyOf(p) && q.idx < p.idx));
      const day = before.filter((q) => keyOf(q) === keyOf(p)).reduce((s, q) => s + q.amount, 0);
      const month = before.filter((q) => q.month === p.month).reduce((s, q) => s + q.amount, 0);
      over = Math.max(Math.min(p.amount, Math.max(0, day + p.amount - DAY)), Math.min(p.amount, Math.max(0, month + p.amount - MONTH)));
      if (mode === 'all' && over > 0) over = p.amount;
    }
    out.set(p.idx, over);
  }
  return out;
}

/** Cumulative deductible VAT at the end of month m: per bill, the allocations already frozen first (in the order they were frozen),
 *  then the others by payment date; the entitlement is the exact cumulative one, a cash payment loses its share x over / amount. */
function modelCum(bills: { total: number; vat: number }[], pays: LPay[], over: Map<number, number>, m: number): { total: number; counted: LPay[] } {
  let total = 0;
  const counted: LPay[] = [];
  bills.forEach((b, bi) => {
    const list = pays
      .filter((p) => p.bill === bi && p.allocated && p.month <= m)
      .sort((x, y) => (x.rank ?? 99) - (y.rank ?? 99) || keyOf(x) - keyOf(y) || x.idx - y.idx);
    let cum = 0;
    let prev = 0;
    for (const p of list) {
      cum += p.amount;
      const sCum = cum >= b.total ? b.vat : Math.min(b.vat, Math.max(0, rdiv(cum, b.vat, b.total)));
      const share = sCum - prev;
      prev = sCum;
      const o = over.get(p.idx) ?? 0;
      total += share - (o > 0 ? rdiv(share, o, p.amount) : 0);
      counted.push(p);
    }
  });
  return { total, counted };
}

describe('0318: property, late allocations of earlier-dated payments after each declaration', () => {
  const RATES = [700, 1000, 2000];
  for (const mode of ['excess', 'all', 'off'] as const) {
    for (const s of [5, 17, 31, 73]) {
      it(`mode ${mode}, seed ${s}: declared per-rate figures never move, no payment is re-split, each month and the life total equal the model`, { timeout: 300_000 }, async () => {
        seed = s * 104729;
        const c = await fresh(mode);
        const bills: { total: number; vat: number; byRate: Record<number, number> }[] = [];
        const ids: string[] = [];
        for (let i = 0, nBills = ri(2, 4); i < nBills; i += 1) {
          let rates = RATES.filter(() => rnd() < 0.75);
          if (rates.length < 2) rates = [1000, 2000];
          const lines: BillLine[] = rates.map((r) => {
            const ttc = ri(100000, 1500000) + ri(0, 99);
            return { description: `L${r}`, line_total_centimes: ttc, vat_centimes: rdiv(ttc, r, 10000 + r), vat_rate_bp: r };
          });
          ids.push(await confirmedBill(c, '2025-01-02', lines));
          bills.push({
            total: lines.reduce((a, l) => a + l.line_total_centimes, 0),
            vat: lines.reduce((a, l) => a + l.vat_centimes, 0),
            byRate: Object.fromEntries(lines.map((l) => [l.vat_rate_bp, l.vat_centimes])),
          });
        }
        const pays: LPay[] = [];
        const add = (p: Omit<LPay, 'idx' | 'allocated' | 'rank'>): void => {
          pays.push({ ...p, idx: 0, allocated: !p.late && p.bill !== null, rank: null });
        };
        bills.forEach((b, bi) => {
          // 15-45 % of each bill is kept for late payments (1-3 of them), the rest paid in 2-5 parts at random days
          const reserved = Math.floor((b.total * ri(15, 45)) / 100);
          let left = b.total - reserved;
          for (let k = 0, parts = ri(2, 5); k < parts && left > 0; k += 1) {
            const amt = k === parts - 1 && rnd() < 0.7 ? left : Math.min(left, ri(1000, Math.max(1001, Math.floor(b.total / 3))));
            left -= amt;
            add({ bill: bi, method: rnd() < 0.55 ? 'cash' : 'transfer', amount: amt, month: ri(1, 4), day: ri(3, 28), late: false, allocAfter: 0 });
          }
          let res = reserved;
          for (let k = 0, n = ri(1, 3); k < n && res >= 1000; k += 1) {
            const amt = k === n - 1 ? res : ri(1000, Math.max(1000, res - 1000));
            res -= amt;
            const month = ri(1, 4);
            add({ bill: bi, method: rnd() < 0.6 ? 'cash' : 'transfer', amount: amt, month, day: ri(3, 28), late: true, allocAfter: ri(month, 4) });
          }
        });
        for (let k = 0, n = ri(1, 3); k < n; k += 1) add({ bill: null, method: 'cash', amount: ri(100000, 600000), month: ri(1, 4), day: ri(3, 28), late: false, allocAfter: 0 });
        pays.sort((a, b) => keyOf(a) - keyOf(b));
        pays.forEach((p, i) => (p.idx = i));
        for (const p of pays) {
          const d = `2025-${String(p.month).padStart(2, '0')}-${String(p.day).padStart(2, '0')}`;
          p.id = await suppPay(c, p.method, p.amount, d, p.bill === null || p.late ? null : ids[p.bill]!);
        }
        const over = overOf(mode, pays);
        const fullyLost = new Set(pays.filter((p) => p.method === 'cash' && over.get(p.idx) === p.amount).map((p) => p.id!));
        const declared: number[][] = [];
        let modelDeclared = 0;
        let life = 0;
        for (const m of [1, 2, 3, 4, 5]) {
          const ret = await vatReturn(c, 2025, m);
          const pm = byRate(ret, RATES);
          expect(await releveByRate(c, 2025, m, RATES), `relevé = declaration lines, month ${m}`).toEqual(pm);
          for (const v of pm) expect(v, `no negative rate, month ${m}`).toBeGreaterThanOrEqual(0);
          const mc = modelCum(bills, pays, over, Math.min(m, 4));
          expect(totalDeductible(ret), `month ${m} total = model`).toBe(mc.total - modelDeclared);
          life += totalDeductible(ret);
          await declare(c, 2025, m);
          modelDeclared = mc.total;
          for (const p of mc.counted) if (p.rank === null) p.rank = m;
          declared.push(pm);
          // every declared month reads the same, per rate
          for (let k = 1; k <= m; k += 1) expect(byRate(await vatReturn(c, 2025, k), RATES), `month ${k} after declaring ${m}`).toEqual(declared[k - 1]);
          // late allocations of payments dated on or before this month, in a random order
          const due = pays.filter((p) => p.late && !p.allocated && p.allocAfter === m);
          for (let i = due.length - 1; i > 0; i -= 1) {
            const j = ri(0, i);
            [due[i], due[j]] = [due[j]!, due[i]!];
          }
          for (const p of due) {
            await allocate(c, p.id!, ids[p.bill!]!, p.amount);
            p.allocated = true;
          }
        }
        expect(pays.filter((p) => p.late && !p.allocated)).toEqual([]);
        // the life total equals the model (everything paid, every payment counted once)
        expect(life).toBe(modelCum(bills, pays, over, 4).total);
        const fr = await frozenRows(c);
        expectNoRefrozenPayment(fr);
        // the set-based rows equal the old per-document loop (same frozen order) at every month end
        for (const d of ['2025-01-31', '2025-02-28', '2025-03-31', '2025-04-30', '2025-05-31']) {
          const x = (
            await rows<{ a: number; b: number }>(
              `SELECT (SELECT count(*) FROM (SELECT * FROM app._ledger_vat_ded_rows($1, $2::date) EXCEPT ALL SELECT * FROM app._ref_vat_ded_rows($1, $2::date, NULL)) x)::int AS a,
                      (SELECT count(*) FROM (SELECT * FROM app._ref_vat_ded_rows($1, $2::date, NULL) EXCEPT ALL SELECT * FROM app._ledger_vat_ded_rows($1, $2::date)) y)::int AS b`,
              [c.co.companyId, d],
            )
          )[0]!;
          expect({ onlyNew: x.a, onlyOld: x.b }, `reference loop at ${d}`).toEqual({ onlyNew: 0, onlyOld: 0 });
        }
        // a fully disallowed cash payment nets to zero at every rate (its loss is exactly its own gross VAT, rate by rate)
        for (const r of fr) if (r.pay && fullyLost.has(r.pay)) expect(r.lost, `fully disallowed ${r.pay} at ${r.rate}`).toBe(r.vat);
        const cumRates = RATES.map((_, i) => declared.reduce((a, d) => a + d[i]!, 0));
        RATES.forEach((r, i) => expect(cumRates[i]!).toBeLessThanOrEqual(bills.reduce((a, b) => a + (b.byRate[r] ?? 0), 0)));
        await expectLedgerClean(t, c.as('owner'));
      });
    }
  }
});

it('upgrades the populated 0318 preview, preserving the original filing and migration dates', { timeout: 120_000 }, async () => {
  await withHistoricalVatDb(318, async (upgrade) => {
    const c = await fresh('all');
    const bill = await confirmedBill(c, '2025-01-02', codexLines);
    await suppPay(c, 'transfer', 9, '2025-01-04', bill);
    await declare(c, 2025, 1);
    const filed = await filedReturns(c);
    const installed = () => rows("SELECT applied_at::text FROM schema_migrations WHERE version='0318'");
    const original = await installed();
    await upgrade();
    expect(await filedReturns(c)).toEqual(filed);
    expect(await installed()).toEqual(original);
    expect(byRate(await vatReturn(c, 2025, 2), [1000, 2000])).toEqual([0, 0]);
    await declare(c, 2025, 2);
    expect(await rows('SELECT period_end::text FROM app.vat_deduction_checkpoints WHERE company_id=$1 ORDER BY period_end', [c.co.companyId]))
      .toEqual([{ period_end: '2025-01-31' }, { period_end: '2025-02-28' }]);
    await expectLedgerClean(t, c.as('owner'));
  });
});

async function recordOnHistoricalRasAccount(c: Co): Promise<void> {
  const office = c.as('office');
  const invoice = await createInvoice(t, office, c.p.customer, [serviceLine(100000)], '2025-01-02');
  await approveInvoiceText(t, c, invoice);
  await postInvoice(t, office, invoice);
  const chooseRas = (code: string) => t.asUser(c.as('owner'), (q) => q(
    "SELECT app.save_ledger_rule('vat_withheld',NULL,NULL,NULL,(SELECT id FROM ledger_accounts WHERE company_id=app.current_company_id() AND code=$1))", [code]));
  await chooseRas('34581');
  await val(office, 'SELECT app.record_vat_withholding_once($1,$2,175,$3,$4) AS v', [randomUUID(), invoice, '2025-01-04', 'ATT-0325']);
  await chooseRas('34553');
}

it('0325 alone freezes the deduction allocation and settles RAS on its original account in the same return', { timeout: 120_000 }, async () => {
  await withHistoricalVatDb(325, async () => {
    const c = await fresh('all');
    const bill = await confirmedBill(c, '2025-01-02', codexLines);
    await suppPay(c, 'transfer', 9, '2025-01-04', bill);
    await recordOnHistoricalRasAccount(c);
    const event = randomUUID();
    const file = () => val<string>(c.as('owner'), 'SELECT app.declare_vat_return_once($1,2025,1) AS v', [event]);
    const returnId = await file();
    expect(await file()).toBe(returnId);
    expect(await rows(`SELECT a.code, s.credit::text, l.credit_centimes::text AS journal_credit
      FROM vat_returns r JOIN app.vat_deduction_checkpoints h ON (h.company_id,h.return_id,h.period_end)=(r.company_id,r.id,r.period_end)
      CROSS JOIN LATERAL jsonb_to_recordset(r.ras_settlement) s(account_id uuid, credit bigint)
      JOIN ledger_accounts a ON a.id=s.account_id JOIN ledger_lines l ON l.account_id=s.account_id
      WHERE r.id=$1 AND l.entry_id=r.entry_id AND jsonb_array_length(h.allocations)>0`, [returnId]))
      .toEqual([{ code: '34581', credit: '175', journal_credit: '175' }]);
    expect(byRate(await vatReturn(c, 2025, 2), [1000,2000])).toEqual([0,0]);
    await expectLedgerClean(t, c.as('owner'));
  });
});

it('backfills a missing 0325 filing checkpoint from signed deductions without rewriting January', { timeout: 120_000 }, async () => {
  await withHistoricalVatDb('0325-preview', async (upgrade) => {
    const c = await fresh('all');
    const bill = await confirmedBill(c, '2025-01-02', codexLines);
    const cash = await suppPay(c, 'cash', 1700008, '2025-01-03', null);
    await suppPay(c, 'transfer', 9, '2025-01-04', bill);
    await recordOnHistoricalRasAccount(c);
    await declare(c, 2025, 1);
    const checkpoints = () => rows('SELECT period_end::text AS ending FROM app.vat_deduction_checkpoints WHERE company_id=$1 ORDER BY period_end', [c.co.companyId]);
    expect(await checkpoints()).toEqual([]);
    const signedJanuary = () => rows(`SELECT to_jsonb(r)::text AS filing,
        (SELECT jsonb_agg(to_jsonb(l) ORDER BY l.line_no)::text FROM ledger_lines l
          WHERE (l.company_id,l.entry_id)=(r.company_id,r.entry_id)) AS journal
      FROM vat_returns r WHERE r.company_id=$1 AND r.year=2025 AND r.period_no=1`, [c.co.companyId]);
    const january = await signedJanuary();
    expect(january).toHaveLength(1);
    const installed = () => rows("SELECT applied_at::text FROM schema_migrations WHERE version='0325'");
    const previewDate = await installed();
    await allocate(c, cash, bill, 1700008);
    await upgrade();
    expect(await installed()).toEqual(previewDate);
    expect(await checkpoints()).toEqual([{ ending: '2025-01-31' }]);
    expect(await signedJanuary()).toEqual(january);
    expect(byRate(await vatReturn(c, 2025, 2), [1000, 2000])).toEqual([0, 0]);
    await declare(c, 2025, 2);
    expect(await signedJanuary()).toEqual(january);
    await expectLedgerClean(t, c.as('owner'));
  });
});
