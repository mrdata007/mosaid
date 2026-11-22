// Migration 0317 (VAT per-rate lock). Codex re-review 2, blocking case: a transfer declared in January, then a fully disallowed cash
// payment in February froze -1 at 10 % and +1 at 20 % (the loss was split over the whole bill's weights, not over the payment's own
// gross VAT per rate). Rule held here: a per-rate deduction already declared never changes in a later month; a disallowance only
// removes what the payment itself brought, per rate; no rate goes negative without a real reversal. Invented amounts, 2025 dates.
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDb, expectLedgerClean, ledgerOn, type TestDb, type UserCtx } from '../src/testing.js';
import { seedInvoicing, type InvoicingCo } from './fixtures/invoicing.js';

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
    `SELECT app.record_supplier_payment($1, $2::app.payment_method, $3, $4::date, '{}'::jsonb, $5, $6::jsonb, NULL, NULL)::text AS v`,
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
  });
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
