// 1615: the VAT of a bill or an invoice that has a credit note. Once settled, the VAT of each rate is bill less credits, whatever the
// order of the payments and the credits; the return, the books and the stored shares agree on the way.
import { randomUUID } from 'node:crypto';
import { copyFileSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { migrate } from '../src/migrate.js';
import { createTestDb, expectLedgerClean, MIGRATIONS_DIR, type TestDb } from '../src/testing.js';
import { day, line, sum, world, type Line, type World } from './fixtures/vat-world.js';

let db: TestDb;
beforeAll(async () => {
  db = await createTestDb();
});
afterAll(async () => {
  await db.db.close();
});

const LAST = 11; // the last month declared: later days are "today" (releases)
const declareAll = async (w: World, from = 8) => {
  for (let m = from; m <= LAST; m++) await w.declare(m);
};

describe.each([1, 2, 3])('%i rate(s), settled', (count) => {
  const lines = [line(120_000, 2000), line(110_000, 1000), line(100_000, 0)].slice(0, count);
  const credits = [line(60_000, 2000)];
  const total = sum(lines, 'gross');
  const net = Object.fromEntries(lines.filter((l) => l.vat).map((l) => [l.rate, l.rate === 2000 ? l.vat - 10_000 : l.vat]));
  const partial = Math.round(total * 0.45);

  it.each(['before', 'between', 'after'] as const)('purchase, the credit note %s the payments', async (when) => {
    const w = await world(db);
    const id = await w.bill(lines, day(8, 2));
    if (when === 'before') await w.bill(credits, day(8, 3), id);
    if (when === 'after') await w.pay(id, total, day(8, 10));
    else {
      await w.pay(id, partial, day(8, 10));
      if (when === 'between') await w.bill(credits, day(9, 5), id);
      await w.pay(id, 5_001, day(9, 10));
      await w.pay(id, await w.openOf(id), day(10, 5));
    }
    if (when === 'after') await w.bill(credits, day(9, 5), id);
    else for (const [rate, vat] of Object.entries(net)) expect((await w.shares(id))[Number(rate)]!.vat).toBe(vat);
    expect(await w.deducted(id)).toEqual(Object.fromEntries(Object.entries(net).map(([rate, vat]) => [rate, [vat, 0]])));
    expect(await w.recheckNotes()).toBe(0);
    await declareAll(w);
    expect(await w.recoverable()).toBe(0);
    await expectLedgerClean(db, w.c.as('owner'));
  });

  it.each(['encaissement', 'debit'])('sale, VAT %s: the return and the stored shares', async (regime) => {
    const w = await world(db, { regime });
    // an exempt line asks for its legal basis: the taxed rates only
    const taxed = lines.filter((l) => l.rate);
    const id = await w.invoice(taxed, day(8, 2));
    await w.pay(id, Math.round(sum(taxed, 'gross') * 0.45), day(8, 10), { direction: 'in' });
    await w.invoiceCredit(id, 2000, 0.5, day(9, 5));
    await w.pay(id, await w.openOf(id, 'in'), day(10, 5), { direction: 'in' });
    for (const l of taxed) expect((await w.shares(id))[l.rate]!.vat).toBe(net[l.rate]);
    const figures = async (month: number) => (await w.owner<{ rate: number; vat: number }>(
      "SELECT vat_rate_bp AS rate,sum(vat_centimes)::int AS vat FROM app.ledger_vat_return(2026,$1) WHERE side='collected' GROUP BY 1", [month]));
    const byMonth = [await figures(8), await figures(9), await figures(10)];
    for (const l of taxed) expect(byMonth.flat().filter((f) => f.rate === l.rate).reduce((s, f) => s + f.vat, 0)).toBe(net[l.rate]);
    // on invoices: the whole invoice in its month, the credit note in its own, nothing for the payments
    if (regime === 'debit') expect(byMonth.map((m) => m.reduce((s, f) => s + f.vat, 0))).toEqual([sum(taxed, 'vat'), -10_000, 0]);
    await expectLedgerClean(db, w.c.as('owner'));
  });
});

describe('the row of the credit note never counts twice', () => {
  const lines = [line(120_000, 2000), line(100_000, 0)];
  const credits = [line(60_000, 2000)];
  /** Paid in part, credited: the 20 % line is paid beyond its new amount and the row takes 2 000 back. */
  const setup = async (declared: boolean) => {
    const w = await world(db);
    const id = await w.bill(lines, day(8, 2));
    const first = await w.pay(id, 132_000, day(8, 10));
    if (declared) await w.declare(8);
    await w.bill(credits, day(9, 5), id);
    if (declared) await w.declare(9);
    expect(await w.correction(id)).toBe(-2_000);
    await w.agree(id, credits, lines);
    return { w, id, first };
  };

  it.each([false, true])('a later payment, a second credit note (returns declared on the way: %s)', async (declared) => {
    const { w, id } = await setup(declared);
    await w.pay(id, 10_000, day(10, 5));
    expect(await w.correction(id)).toBe(0);
    await w.agree(id, credits, lines);
    if (declared) await w.declare(10);
    const second = [line(24_000, 2000)];
    await w.bill(second, day(11, 3), id);
    expect(await w.correction(id)).toBe(-4_000);
    await w.agree(id, [...credits, ...second], lines);
    await declareAll(w, declared ? 11 : 8);
    expect(await w.recoverable()).toBe(0);
    await expectLedgerClean(db, w.c.as('owner'));
  });

  it.each([false, true])('a release, then the bill paid again (returns declared: %s)', async (declared) => {
    const { w, id, first } = await setup(declared);
    const second = await w.pay(id, 28_000, day(10, 5));
    if (declared) await w.declare(10);
    await w.release(first);
    await w.agree(id, credits, lines);
    // the second payment alone gave 2 000 back: nothing is deducted for it, never less than zero
    expect(await w.deducted(id)).toEqual({});
    await w.pay(id, await w.openOf(id), (await w.admin<{ d: string }>('SELECT app.today()::text AS d'))[0]!.d);
    await w.agree(id, credits, lines);
    expect(await w.correction(id)).toBe(0);
    expect((await w.shares(id))[2000]!.vat).toBe(10_000);
    void second;
  });

  it.each([false, true])('a cancelled payment (returns declared: %s)', async (declared) => {
    const { w, id } = await setup(declared);
    const second = await w.pay(id, 28_000, day(10, 5));
    if (declared) await w.declare(10);
    await w.cancel(second, day(11, 4));
    expect(await w.correction(id)).toBe(-2_000);
    await w.agree(id, credits, lines);
    await declareAll(w, declared ? 11 : 8);
    // half of the bill is still to pay on the other line: all the VAT left was deducted
    expect(await w.recoverable()).toBe(0);
    await expectLedgerClean(db, w.c.as('owner'));
  });
});

it('a credit note dated in a declared, locked month goes to the first open one', async () => {
  const w = await world(db);
  const id = await w.bill([line(1_200_000, 2000)], day(8, 2));
  await w.pay(id, 1_200_000, day(8, 10), { cash: true });
  await w.declare(8);
  await w.declare(9);
  for (const m of [8, 9]) await w.owner('SELECT app.lock_period_once($1,2026,$2)', [randomUUID(), m]);
  const filed = await w.admin('SELECT id,lines,deductions,entry_id FROM vat_returns WHERE company_id=$1 ORDER BY period_end', [w.company]);
  const entries = await w.admin<{ id: string }>('SELECT id FROM ledger_entries WHERE company_id=$1', [w.company]);
  const credit = await w.bill([line(600_000, 2000)], day(9, 5), id);
  // 100 000 of VAT left: 41 666 deducted, 58 334 lost, as before the credit note (83 333 and 116 667 of 200 000)
  expect(await w.deducted(id)).toEqual({ 2000: [100_000, 58_334] });
  expect(await w.lostInBooks(id)).toBe(58_334);
  const [entry] = await w.admin<{ day: string; doc: string }>("SELECT entry_date::text AS day,doc_date::text AS doc FROM ledger_entries WHERE company_id=$1 AND source_id=$2 AND source_event='confirm:credit'", [w.company, credit]);
  expect(entry).toEqual({ day: day(10, 1), doc: day(10, 1) });
  const rows = await w.owner<{ flag: string | null; vat: number; lost: number }>('SELECT flag,vat_centimes::int AS vat,lost_centimes::int AS lost FROM app.ledger_vat_deductions(2026,10)');
  expect(rows).toEqual([{ flag: 'credit_note', vat: -41_667, lost: -58_333 }]);
  await w.declare(10);
  expect(await w.recoverable()).toBe(0);
  expect((await w.admin('SELECT id,lines,deductions,entry_id FROM vat_returns WHERE company_id=$1 ORDER BY period_end', [w.company])).slice(0, 2)).toEqual(filed);
  expect(await w.admin('SELECT id FROM ledger_entries WHERE company_id=$1 AND id=ANY($2::uuid[])', [w.company, entries.map((e) => e.id)])).toHaveLength(entries.length);
  await expectLedgerClean(db, w.c.as('owner'));
});

it('VAT withheld: never negative, what was withheld in excess counts first, the bill says it', async () => {
  const w = await world(db);
  const id = await w.bill([line(120_000, 2000), line(110_000, 1000)], day(8, 2), undefined, 'EQUIPMENT_WORKS');
  const excess = async () => (await w.owner<{ v: number }>('SELECT app.bill_withheld_excess($1)::int AS v', [id]))[0]!.v;
  const advice = async (on: string) => (await w.owner<{ v: { grossCentimes: number; withheldCentimes: number; netCentimes: number } | null }>("SELECT app.withholding_advice('out',$1,$2,NULL,NULL,NULL) AS v", [id, on]))[0]!.v;
  const half = { gross_centimes: 138_000, certificate_ref: 'R1' };
  await w.pay(id, 120_000, day(8, 10), { fiscal: half }); // 18 000 of VAT withheld
  expect(await excess()).toBe(0);
  await w.bill([line(84_000, 2000)], day(9, 5), id); // 6 000 of VAT left at 20 %, 10 000 at 10 %
  expect(await excess()).toBe(2_000); // 18 000 withheld, 16 000 of VAT on the whole bill
  // the last payment has -6 000 + 4 000 of VAT: nothing is withheld, nothing more than the open amount is paid
  expect(await w.openOf(id)).toBe(8_000);
  expect(await advice(day(10, 5))).toBeNull();
  await expect(w.pay(id, 8_001, day(10, 5))).rejects.toThrow('over_allocated');
  await w.pay(id, 8_000, day(10, 5));
  const [ras] = await w.admin<{ least: number; total: number }>("SELECT min((fiscal_evidence->>'ras')::int) AS least,sum((fiscal_evidence->>'ras')::int)::int AS total FROM payment_allocations WHERE supplier_invoice_id=$1", [id]);
  expect(ras).toEqual({ least: 0, total: 18_000 });
  expect(await w.openOf(id)).toBe(0);
  expect(await excess()).toBe(2_000);
  await expectLedgerClean(db, w.c.as('owner'));
});

describe('VAT withheld in excess: the exact figure, or nothing', () => {
  const said = async (w: World, id: string, role: 'owner' | 'office' = 'owner') =>
    (await db.asUser(w.c.as(role), (q) => q<{ v: number }>('SELECT app.bill_withheld_excess($1)::int AS v', [id])))[0]!.v;

  it('two rates, the credit note settles the bill; only for the people who see supplier payments', async () => {
    const w = await world(db);
    const lines = [line(1_200_000, 2000), line(1_100_000, 1000)];
    const credits = [line(1_000_000, 2000)];
    const id = await w.bill(lines, day(8, 2), undefined, 'EQUIPMENT_WORKS');
    await w.pay(id, 1_300_000 - 169_566, day(8, 10), { fiscal: { gross_centimes: 1_300_000, certificate_ref: 'R1' } });
    await w.bill(credits, day(9, 5), id);
    expect(await w.openOf(id)).toBe(0);
    expect(await w.deducted(id)).toEqual({ 1000: [100_000, 0], 2000: [33_333, 0] });
    expect(await said(w, id)).toBe(169_566 - 133_333);
    expect(await said(w, id, 'office')).toBe(0);
  });

  it('a payment made whole counts: 100 000 withheld, 150 000 of VAT left, nothing in excess', async () => {
    const w = await world(db);
    const id = await w.bill([line(1_200_000, 2000)], day(8, 2), undefined, 'EQUIPMENT_WORKS');
    await w.pay(id, 600_000, day(8, 10), { fiscal: { without_withholding: true } });
    await w.pay(id, 500_000, day(8, 12), { fiscal: { gross_centimes: 600_000, certificate_ref: 'R2' } });
    await w.bill([line(300_000, 2000)], day(9, 5), id);
    expect(await said(w, id)).toBe(0);
    await w.bill([line(600_000, 2000)], day(9, 6), id);
    expect(await said(w, id)).toBe(50_000);
  });

  it('a later payment withholds only what was not withheld yet', async () => {
    const w = await world(db);
    const id = await w.bill([line(120_000, 2000), line(220_000, 1000)], day(8, 2), undefined, 'EQUIPMENT_WORKS');
    await w.pay(id, 170_000 - 20_000, day(8, 10), { fiscal: { gross_centimes: 170_000, certificate_ref: 'R1' } }); // half of 40 000
    await w.bill([line(120_000, 2000)], day(9, 5), id); // 20 000 of VAT left, all of it withheld
    expect(await said(w, id)).toBe(0);
    await w.pay(id, 20_000, day(9, 10));
    await w.pay(id, await w.openOf(id), day(10, 5));
    const [ras] = await w.admin<{ n: number; total: number }>("SELECT count(*)::int AS n,sum((fiscal_evidence->>'ras')::int)::int AS total FROM payment_allocations WHERE supplier_invoice_id=$1", [id]);
    expect(ras).toEqual({ n: 3, total: 20_000 });
  });

  it('one centime stays to pay when the VAT is more than the payment', async () => {
    const w = await world(db);
    const id = await w.bill([line(120_000, 2000), line(100_000, 0)], day(8, 2), undefined, 'EQUIPMENT_WORKS');
    await w.pay(id, 100_000, day(8, 10), { fiscal: { gross_centimes: 110_000, certificate_ref: 'R1' } });
    await w.bill([line(100_000, 0)], day(9, 5), id);
    // 10 000 to pay: the line without VAT gives 50 000 back, the other takes 60 000 with its 10 000 of VAT
    const [advice] = await w.owner<{ v: { grossCentimes: number; withheldCentimes: number; netCentimes: number } }>("SELECT app.withholding_advice('out',$1,$2,NULL,NULL,NULL) AS v", [id, day(10, 5)]);
    expect(advice!.v).toMatchObject({ grossCentimes: 10_000, withheldCentimes: 9_999, netCentimes: 1 });
    await w.pay(id, 1, day(10, 5), { fiscal: { gross_centimes: 10_000, certificate_ref: 'R2' } });
    expect(await w.openOf(id)).toBe(0);
  });
});

describe('the VAT given back comes off the prorata at which it was deducted', () => {
  // half of the bill paid (100 000 of VAT), then 150 000 of the 200 000 of VAT credited
  const lines = [line(1_200_000, 2000), line(1_800_000, 0)];
  const credits = [line(900_000, 2000)];

  it.each([[5000, 10_000, 25_000], [10_000, 5000, 50_000], [0, 10_000, 0], [5000, 5000, 25_000]])('%i then %i: %i in all, given back once', async (before, after, all) => {
    for (const sameMonth of [false, true]) {
      const w = await world(db, { prorata: before });
      const id = await w.bill(lines, day(8, 2));
      await w.pay(id, 1_500_000, day(8, 10));
      await w.declare(8);
      if (sameMonth) await w.setProrata(after);
      await w.bill(credits, day(9, 5), id);
      if (!sameMonth) {
        await w.declare(9);
        expect(await w.filed()).toEqual([all * 2, 0 - all]);
        await w.setProrata(after);
      }
      await w.pay(id, 600_000, day(sameMonth ? 9 : 10, 10));
      expect(await w.openOf(id)).toBe(0);
      await declareAll(w, sameMonth ? 9 : 10);
      expect(await w.filed()).toEqual([all * 2, 0 - all, 0, 0]);
      expect(await w.recoverable()).toBe(0);
      await expectLedgerClean(db, w.c.as('owner'));
    }
  });

  it('several payments at different percentages, one of them in cash, then two credit notes', async () => {
    const w = await world(db, { prorata: 5000 });
    const id = await w.bill([line(1_800_000, 2000)], day(8, 2));
    await w.pay(id, 900_000, day(8, 10)); // 150 000 at 50 %
    await w.declare(8);
    await w.setProrata(10_000);
    await w.pay(id, 900_000, day(9, 10), { cash: true }); // 150 000 at 100 %, of which 66 667 lost
    await w.declare(9);
    expect(await w.filed()).toEqual([75_000, 83_333]);
    await w.setProrata(8000);
    await w.bill([line(450_000, 2000)], day(10, 5), id); // a quarter comes off each
    await w.declare(10);
    expect((await w.filed())[2]).toBe(-18_750 - 20_833);
    expect(await w.lostInBooks(id)).toBe(50_000);
    await w.bill([line(450_000, 2000)], day(11, 5), id); // half in all
    await w.declare(11);
    expect((await w.filed()).reduce((s, v) => s + v, 0)).toBe(37_500 + 41_666);
    expect(await w.recoverable()).toBe(0);
    await expectLedgerClean(db, w.c.as('owner'));
  });

  it('a line paid at one percentage, another at the next: each gives its own back', async () => {
    const at = async (moves: { line: string; p: number; vat: number; lost?: number }[], vat: number, lost = 0) =>
      Object.fromEntries((await db.asAdmin((q) => q<{ p: number; vat: number; lost: number }>(
        'SELECT prorata AS p,vat::int AS vat,lost::int AS lost FROM app._cgi_credit_prorata($1::jsonb,$2,$3)', [JSON.stringify(moves.map((m) => ({ lost: 0, ...m }))), vat, lost]))).map((x) => [x.p, [x.vat, x.lost]]));
    // the third payment (100 %) gives back 300 of line a, paid at 50 %, and pays 300 of line b
    expect(await at([{ line: 'a', p: 5000, vat: 500 }, { line: 'a', p: 10_000, vat: -300 }, { line: 'b', p: 10_000, vat: 300 }], 500)).toEqual({ 5000: [-300, 0], 10_000: [300, 0] });
    // line b, already paid at 100 %, gives nothing back for line a
    expect(await at([{ line: 'a', p: 5000, vat: 500 }, { line: 'b', p: 10_000, vat: 300 }, { line: 'a', p: 10_000, vat: -300 }], 500)).toEqual({ 5000: [-300, 0], 10_000: [300, 0] });
    // no line to give it back from: the rate, in proportion
    expect(await at([{ line: 'a', p: 5000, vat: 600, lost: 60 }, { line: 'b', p: 10_000, vat: 300, lost: 300 }, { line: 'c', p: 2000, vat: -90, lost: -36 }], 810, 324)).toEqual({ 5000: [-60, -6], 10_000: [-30, -30], 2000: [90, 36] });
    // more VAT once the bill is settled: shared the same way, however much it is
    expect(await at([{ line: 'a', p: 5000, vat: 300 }, { line: 'a', p: 0, vat: 100 }], 480)).toEqual({ 5000: [60, 0], 0: [20, 0] });
    expect(await at([{ line: 'a', p: 5000, vat: 3 }, { line: 'a', p: 0, vat: 1 }], 400)).toEqual({ 5000: [297, 0], 0: [99, 0] });
    // the payment that was given back is gone: nothing stays below zero
    expect(await at([{ line: 'a', p: 5000, vat: -300 }, { line: 'b', p: 10_000, vat: 100 }], 150)).toEqual({ 5000: [300, 0], 10_000: [50, 0] });
  });
});

it('a bill credited away in small credit notes gives all its VAT back', async () => {
  const w = await world(db);
  const id = await w.bill([line(100, 2000), line(1_000, 0)], day(8, 2));
  await w.pay(id, 1_100, day(8, 10)); // 17 centimes of VAT
  for (const gross of [33, 33, 34]) await w.bill([line(gross, 2000)], day(9, 5), id); // 6 + 6 + 6
  const left = Object.values(await w.deducted(id)).reduce((s, [vat]) => s + vat!, 0);
  expect(Math.abs(left)).toBeLessThanOrEqual(1);
  await declareAll(w);
  expect(await w.recoverable()).toBe(0);
  await expectLedgerClean(db, w.c.as('owner'));
});

describe('a bill dated before the books', () => {
  it('its payments keep their own shares, no row of the credit note', async () => {
    const w = await world(db, { live: false });
    const id = await w.bill([line(1_200_000, 2000)], day(7, 2));
    await w.owner("SELECT app.ledger_activate_once($1,'2026-08-01',true)", [randomUUID()]);
    await w.pay(id, 300_000, day(8, 10));
    await w.declare(8);
    await w.bill([line(300_000, 2000)], day(9, 5), id);
    expect(await w.correction(id)).toBe(0);
    await w.pay(id, 600_000, day(9, 10));
    expect(await w.openOf(id)).toBe(0);
    expect(await w.deducted(id)).toEqual({ 2000: [150_000, 0] });
    await w.declare(9);
    expect(await w.filed()).toEqual([0, 150_000]);
    await expectLedgerClean(db, w.c.as('owner'));
  });
});

it('VAT lost to the cash limit: a line given back takes its share along, a release too', async () => {
  const w = await world(db);
  const lines = [line(1_200_000, 2000), line(700_000, 0)];
  const credits = [line(900_000, 2000)];
  const id = await w.bill(lines, day(8, 2));
  await w.pay(id, 950_000, day(8, 10), { cash: true }); // 100 000 of VAT, 47 368 lost
  expect(await w.lostInBooks(id)).toBe(47_368);
  await w.bill(credits, day(9, 5), id);
  expect(await w.lostInBooks(id)).toBe(23_684);
  const last = await w.pay(id, 50_000, day(10, 5));
  expect((await w.shares(id))[2000]).toMatchObject({ vat: 50_000, lost: 23_684 });
  await w.agree(id, credits, lines);
  await w.release(last);
  await w.agree(id, credits, lines);

  // paid twice in cash, credited, then the second payment released: the first one alone
  const b = await w.bill([line(1_800_000, 2000)], day(8, 2));
  await w.pay(b, 900_000, day(9, 10), { cash: true });
  const second = await w.pay(b, 900_000, day(9, 11), { cash: true });
  await w.bill([line(900_000, 2000)], day(10, 5), b);
  await w.release(second);
  await w.agree(b, [line(900_000, 2000)], [line(1_800_000, 2000)]);
  await expectLedgerClean(db, w.c.as('owner'));
});

it('the books turned on later: the same VAT lost, no event left behind', async () => {
  const w = await world(db, { live: false });
  const id = await w.bill([line(1_200_000, 2000)], day(8, 2));
  await w.pay(id, 1_200_000, day(8, 10), { cash: true });
  await w.bill([line(600_000, 2000)], day(9, 5), id);
  await w.owner("SELECT app.ledger_activate_once($1,'2026-08-01',true)", [randomUUID()]);
  expect(await w.lostInBooks(id)).toBe(58_334);
  await declareAll(w);
  expect(await w.recoverable()).toBe(0);
  await expectLedgerClean(db, w.c.as('owner'));
});

it('the books off: the VAT summary of settled documents is bill less credits', async () => {
  const w = await world(db, { live: false });
  const lines = [line(120_000, 2000), line(110_000, 1000)];
  const [sale, purchase] = [await w.invoice(lines, day(8, 2)), await w.bill(lines, day(8, 2))];
  await w.pay(sale, 138_000, day(8, 10), { direction: 'in' });
  await w.pay(purchase, 230_000, day(8, 10));
  await w.invoiceCredit(sale, 2000, 0.5, day(9, 5));
  await w.bill([line(60_000, 2000)], day(9, 5), purchase);
  await w.pay(sale, 32_000, day(10, 5), { direction: 'in' });
  const rows = await w.owner<{ side: string; vat: number }>("SELECT side,vat_centimes::int AS vat FROM app.vat_settled_summary_range('2026-08-01','2026-10-31')");
  expect(rows).toEqual([{ side: 'collected', vat: 20_000 }, { side: 'deductible', vat: 20_000 }]);
});

/** The same draws at each run. */
function draws(seed: number) {
  const next = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
  const int = (a: number, b: number) => a + Math.floor(next() * (b - a + 1));
  return { int, chance: (p: number) => next() < p, pick: <T>(all: readonly T[]) => all[int(0, all.length - 1)]! };
}

it('random bills, payments, cash and credit notes: every settled bill is bill less credits, per rate', async () => {
  let settled = 0;
  let negative = 0;
  for (let round = 1; round <= 6; round++) {
    const w = await world(db);
    const d = draws(round * 1615);
    const bills: { id: string; lines: Line[]; credits: Line[] }[] = [];
    for (let i = 0; i < 5; i++) {
      const lines = [line(d.int(50_000, 500_000), 2000), line(d.int(50_000, 500_000), 1000), line(d.int(50_000, 500_000), 0)].slice(0, d.int(2, 3));
      bills.push({ id: await w.bill(lines, day(8, 1)), lines, credits: [] });
    }
    for (const month of [8, 9, 10, 11]) {
      for (let step = 1; step <= 7; step++) {
        const b = d.pick(bills);
        const open = await w.openOf(b.id);
        if (d.chance(0.35)) {
          const l = d.pick(b.lines);
          const left = { gross: l.gross, vat: l.vat };
          for (const x of b.credits.filter((y) => y.rate === l.rate)) { left.gross -= x.gross; left.vat -= x.vat; }
          if (left.gross < 20) continue;
          const gross = d.int(Math.round(left.gross * d.pick([0.1, 0.8])), left.gross - 5);
          const credit = { gross, vat: Math.min(left.vat, Math.round((gross * l.rate) / (10_000 + l.rate))), rate: l.rate };
          await w.bill([credit], day(month, step * 3), b.id);
          b.credits.push(credit);
        } else if (open > 0) await w.pay(b.id, d.chance(0.15) ? open : d.int(Math.ceil(open * 0.4), Math.ceil(open * 0.9)), day(month, step * 3), { cash: d.chance(0.4) });
        await w.agree(b.id, b.credits, b.lines);
      }
      if (month === 11) for (const b of bills) {
        const open = await w.openOf(b.id);
        if (open > 0) await w.pay(b.id, open, day(11, 28));
        await w.agree(b.id, b.credits, b.lines);
        settled++;
      }
      await w.declare(month);
    }
    negative += (await w.admin<{ n: number }>("SELECT count(*)::int AS n FROM payment_allocations WHERE company_id=$1 AND jsonb_path_exists(fiscal_evidence,'$.lines[*] ? (@.ht < 0)')", [w.company]))[0]!.n;
    expect(await w.recoverable()).toBe(0);
    await expectLedgerClean(db, w.c.as('owner'));
  }
  if (process.env.SHOW_ORDER) process.stdout.write(`\nCREDIT settled=${settled} payments giving a line back=${negative}\n`);
  expect(settled).toBe(30);
  expect(negative).toBeGreaterThan(5);
}, 600_000);

it('without a credit note nothing of the rule is used: evidence, entries, rows of the return', async () => {
  const w = await world(db);
  const doc = await w.bill([line(900_000, 2000), line(300_000, 1000)], day(8, 1));
  const first = await w.pay(doc, 700_000, day(8, 5), { cash: true });
  await w.release(first);
  await w.pay(doc, 500_000, day(9, 5));
  await w.pay(doc, 700_000, day(10, 5), { cash: true });
  expect(await w.admin("SELECT id FROM payment_allocations WHERE company_id=$1 AND (fiscal_evidence::text LIKE '%credit_rule%' OR fiscal_evidence::text LIKE '%\"back\"%')", [w.company])).toEqual([]);
  expect(await w.admin("SELECT id FROM ledger_source_events WHERE company_id=$1 AND source_event LIKE '%:credit'", [w.company])).toEqual([]);
  expect(await w.admin("SELECT r_doc FROM app._ledger_vat_ded_state($1,'2100-01-01') WHERE r_kind='bill' AND r_pay IS NULL", [w.company])).toEqual([]);
});

it('settlements recorded before 1615 are replayed as they were calculated', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'credit-note-vat-'));
  let t: TestDb | undefined;
  try {
    const file = readdirSync(MIGRATIONS_DIR).find((f) => f.startsWith('1615_'))!;
    for (const f of readdirSync(MIGRATIONS_DIR)) if (/^\d{4}_.*\.sql$/.test(f) && f < file) copyFileSync(join(MIGRATIONS_DIR, f), join(dir, f));
    t = await createTestDb(dir);
    const w = await world(t);
    const id = await w.bill([line(120_000, 2000), line(100_000, 0)], day(8, 2));
    await w.pay(id, 132_000, day(8, 10));
    await w.declare(8);
    await w.bill([line(60_000, 2000)], day(9, 5), id);
    const last = await w.pay(id, 28_000, day(10, 5));
    await w.declare(9);
    const stored = () => w.admin('SELECT id,fiscal_evidence FROM payment_allocations WHERE company_id=$1 ORDER BY id', [w.company]);
    const filed = () => w.admin('SELECT id,lines,deductions FROM vat_returns WHERE company_id=$1 AND period_end<$2 ORDER BY period_end', [w.company, day(10, 1)]);
    const [evidence, returns] = [await stored(), await filed()];
    copyFileSync(join(MIGRATIONS_DIR, file), join(dir, file));
    expect(await migrate(t.db, dir)).toEqual(['1615']);
    // the same result again: no payment of the bill asks to be recalculated
    const [same] = await w.admin<{ v: boolean }>(
      `SELECT NOT app._cgi_result_changed(a.fiscal_evidence,a.fiscal_evidence,app._cgi_replay_frozen(p,a),true,true) AS v
         FROM payment_allocations a JOIN payments p ON p.id=a.payment_id WHERE p.id=$1`, [last]);
    expect(same).toEqual({ v: true });
    expect(await stored()).toEqual(evidence);
    expect(await w.recheckNotes()).toBe(0);
    // the difference is a row of the first month not declared yet
    expect(await filed()).toEqual(returns);
    const rows = await w.owner<{ flag: string | null; vat: number }>('SELECT flag,vat_centimes::int AS vat FROM app.ledger_vat_deductions(2026,10) WHERE vat_centimes<>0');
    expect(rows).toEqual([{ flag: 'credit_note', vat: -2_000 }]);
    await declareAll(w, 10);
    expect(await filed()).toEqual(returns);
    expect(await w.recoverable()).toBe(0);
    await expectLedgerClean(t, w.c.as('owner'));
  } finally {
    await t?.db.close();
    rmSync(dir, { recursive: true, force: true });
  }
}, 300_000);

it('books already on before 1615: the entries are there, returns and months can be declared and locked, what is closed stays', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'credit-note-vat-'));
  let t: TestDb | undefined;
  try {
    const file = readdirSync(MIGRATIONS_DIR).find((f) => f.startsWith('1615_'))!;
    for (const f of readdirSync(MIGRATIONS_DIR)) if (/^\d{4}_.*\.sql$/.test(f) && f < file) copyFileSync(join(MIGRATIONS_DIR, f), join(dir, f));
    t = await createTestDb(dir);
    const paidInCash = async (w: World) => {
      const id = await w.bill([line(1_200_000, 2000)], day(8, 2));
      await w.pay(id, 1_200_000, day(8, 10), { cash: true });
      await w.bill([line(600_000, 2000)], day(9, 5), id);
      return id;
    };
    const lock = (w: World, m: number) => w.owner('SELECT app.lock_period_once($1,2026,$2)', [randomUUID(), m]);
    // nothing declared; August and September declared and locked; September locked only; paused; books not started; no credit note
    const [open, closed, locked, paused, off, plain] = [await world(t), await world(t), await world(t), await world(t, { live: false }), await world(t, { live: false }), await world(t)];
    await paused.owner("SELECT app.ledger_activate_once($1,'2026-08-01',true)", [randomUUID()]);
    const bill = new Map<World, string>();
    for (const w of [open, closed, locked, paused, off]) bill.set(w, await paidInCash(w));
    await plain.pay(await plain.bill([line(1_200_000, 2000)], day(8, 2)), 1_200_000, day(8, 10), { cash: true });
    for (const m of [8, 9]) { await closed.declare(m); await lock(closed, m); await lock(locked, m); }
    await paused.owner('SELECT app.ledger_pause()');
    const all = [open, closed, locked, paused, off, plain];
    const books = (w: World) => w.admin<{ id: string }>(
      'SELECT e.id,e.entry_date::text AS day,(SELECT jsonb_agg(to_jsonb(l) ORDER BY l.line_no) FROM ledger_lines l WHERE l.entry_id=e.id) AS lines FROM ledger_entries e WHERE e.company_id=$1 ORDER BY e.seq', [w.company]);
    const rest = (w: World) => Promise.all([
      w.admin('SELECT * FROM vat_returns WHERE company_id=$1 ORDER BY period_end', [w.company]),
      w.admin('SELECT id,fiscal_evidence FROM payment_allocations WHERE company_id=$1 ORDER BY id', [w.company]),
      w.admin('SELECT start_date::text,status FROM fiscal_periods WHERE company_id=$1 ORDER BY 1', [w.company])]);
    const before = [];
    for (const w of all) before.push({ books: await books(w), rest: await rest(w) });

    copyFileSync(join(MIGRATIONS_DIR, file), join(dir, file));
    expect(await migrate(t.db, dir)).toEqual(['1615']);
    const added = [];
    for (const [i, w] of all.entries()) {
      const now = await books(w);
      expect(now.slice(0, before[i]!.books.length)).toEqual(before[i]!.books);
      expect((await rest(w)).slice(0, 2)).toEqual(before[i]!.rest.slice(0, 2));
      added.push(now.slice(before[i]!.books.length).map((e) => (e as unknown as { day: string }).day));
    }
    expect(added).toEqual([[day(9, 5)], [day(10, 1)], [day(10, 1)], [], [], []]);
    expect(await migrate(t.db, dir)).toEqual([]);

    for (const w of [open, closed, locked]) {
      expect(await w.lostInBooks(bill.get(w)!)).toBe(58_334);
      await expectLedgerClean(t, w.c.as('owner'));
    }
    await lock(open, 8);
    await open.owner('SELECT app.unlock_period_once($1,2026,8,$2)', [randomUUID(), 'test']);
    await declareAll(open);
    await declareAll(closed, 10);
    await paused.owner('SELECT app.ledger_resume_once($1)', [randomUUID()]);
    await declareAll(paused);
    await off.owner("SELECT app.ledger_activate_once($1,'2026-08-01',true)", [randomUUID()]);
    await declareAll(off);
    for (const w of [open, closed, paused, off]) {
      expect(await w.lostInBooks(bill.get(w)!)).toBe(58_334);
      expect(await w.recoverable()).toBe(0);
      await expectLedgerClean(t, w.c.as('owner'));
    }
  } finally {
    await t?.db.close();
    rmSync(dir, { recursive: true, force: true });
  }
}, 300_000);
