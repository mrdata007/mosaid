// 1614: payments, cancellations and cash expenses are recorded in any order. A later payment whose stored result would change gets a
// note, and the books and the VAT return still come out. The money typed is the money that moves, whatever the rates.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { createTestDb, expectLedgerClean, ledgerOn, type TestDb } from '../src/testing.js';
import { approveInvoiceText, createInvoice, postInvoice, seedInvoicing, serviceLine, type InvoicingCo } from './fixtures/invoicing.js';

let db: TestDb;
beforeAll(async () => {
  db = await createTestDb();
});
afterAll(async () => {
  await db.db.close();
});
const owner = <T extends object>(c: InvoicingCo, sql: string, args: unknown[] = []) => db.asUser(c.as('owner'), (q) => q<T>(sql, args));
const admin = <T extends object>(sql: string, args: unknown[] = []) => db.asAdmin((q) => q<T>(sql, args));
const start = '2026-08-01';

/** The same draws at each run. */
function draws(seed: number) {
  const next = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
  const int = (a: number, b: number) => a + Math.floor(next() * (b - a + 1));
  return { int, chance: (p: number) => next() < p, pick: <T>(all: readonly T[]) => all[int(0, all.length - 1)]! };
}
type Draws = ReturnType<typeof draws>;

async function company(live: boolean) {
  const c = await seedInvoicing(db, randomUUID());
  await admin('UPDATE companies SET prices_include_vat=false WHERE id=$1', [c.co.companyId]);
  await owner(c, "SELECT app.set_company_cost_basis('ht')");
  await admin("UPDATE suppliers SET tax_id='12233' WHERE id=$1", [c.p.supplier]);
  await owner(c, "SELECT app.set_cgi_party('supplier',$1,'INDIVIDUAL_SUPPLIER',true,NULL,NULL)", [c.p.supplier]);
  if (live) await ledgerOn(db, c.co.companyId, start);
  const [box] = await owner<{ id: string }>(c, "SELECT app.create_cash_register('Caisse') AS id");
  await owner(c, "SELECT app.post_cash_movement($1,'opening',100000000,$2)", [box!.id, start]);
  return { c, box: box!.id };
}
type Line = { gross: number; vat: number; rate: number };
function split(d: Draws, total: number, parts: number): Line[] {
  let left = total;
  return Array.from({ length: parts }, (_, i) => {
    const gross = i === parts - 1 ? left : d.int(1, left - (parts - i));
    left -= gross;
    const rate = [2000, 1000, 0][i]!;
    return { gross, vat: Math.round((gross * rate) / (10_000 + rate)), rate };
  });
}
async function bill(c: InvoicingCo, operation: string, lines: Line[]) {
  const sum = (k: 'gross' | 'vat') => lines.reduce((s, l) => s + l[k], 0);
  const [row] = await owner<{ id: string }>(c, "SELECT app.propose_supplier_invoice($1,'scan/f.jpg',NULL,$2::jsonb,$3::jsonb,'invoice') AS id", [
    randomUUID(), JSON.stringify({ supplier_id: c.p.supplier, supplier_ref: randomUUID(), invoice_date: start, total_centimes: sum('gross'), vat_centimes: sum('vat') }),
    JSON.stringify(lines.map((l) => ({ description: 'Pose', line_total_centimes: l.gross, vat_centimes: l.vat, vat_rate_bp: l.rate }))),
  ]);
  await owner(c, "SELECT app.set_cgi_operation('out',$1,$2)", [row!.id, operation]);
  await owner(c, 'SELECT app.confirm_supplier_invoice($1)', [row!.id]);
  return row!.id;
}
type Advice = { grossCentimes: number; withheldCentimes: number; netCentimes: number };
const advice = async (c: InvoicingCo, direction: 'in' | 'out', doc: string, day: string, money: number | null) =>
  (await owner<{ v: Advice | null }>(c, 'SELECT app.withholding_advice($1,$2,$3,$4,NULL,NULL) AS v', [direction, doc, day, money]))[0]!.v;
const pay = async (c: InvoicingCo, doc: string | null, day: string, net: number, fiscal: object, box: string | null = null, direction: 'in' | 'out' = 'out') =>
  (await owner<{ id: string }>(c, `SELECT app.record_${direction === 'out' ? 'supplier' : 'customer'}_payment_once($1,$2,$3,$4,$5,'{}',$6,$7::jsonb) AS id`, [
    randomUUID(), direction === 'out' ? c.p.supplier : c.p.customer, box ? 'cash' : 'transfer', net, day, box,
    JSON.stringify(doc ? [{ document_id: doc, amount_centimes: net, fiscal }] : []),
  ]))[0]!.id;
const openOf = async (c: InvoicingCo, direction: 'in' | 'out', doc: string) =>
  (await owner<{ v: number }>(c, 'SELECT open_centimes::int AS v FROM app.document_open($1,ARRAY[$2::uuid],app.today())', [direction, doc]))[0]!.v;

it.each([false, true])('records everything in any order (books on: %s)', async (live) => {
  let worst = 0;
  let notes = 0;
  for (let round = 1; round <= 8; round++) {
    const d = draws(round * 97);
    const { c, box } = await company(live);
    const total = (operation: string) => (operation === 'LISTED_SERVICE' ? d.pick([d.int(100_000, 500_000), 2_600_000]) : d.int(300_000, 1_500_000));
    const bills: { id: string; vat: number; large: boolean }[] = [];
    for (const operation of ['EQUIPMENT_WORKS', 'GOODS', 'GOODS', 'LISTED_SERVICE', 'LISTED_SERVICE', 'LISTED_SERVICE', 'LISTED_SERVICE']) {
      const lines = split(d, total(operation), d.int(1, 3));
      bills.push({ id: await bill(c, operation, lines), vat: lines.reduce((s, l) => s + l.vat, 0), large: lines.reduce((s, l) => s + l.gross, 0) >= 2_000_000 });
    }
    const day = () => `2026-${d.pick(['08', '09'])}-${String(d.int(1, 28)).padStart(2, '0')}`;
    const payOne = async ({ id: doc, large }: (typeof bills)[number], money: number) => {
      const on = day();
      const a = d.chance(0.75) ? await advice(c, 'out', doc, on, money) : null;
      const cash = !a && !large && d.chance(0.5); // a large bill is not paid in cash (art. 193)
      if (a && a.netCentimes > 0) return pay(c, doc, on, a.netCentimes, { gross_centimes: a.grossCentimes, certificate_ref: 'R' });
      return pay(c, doc, on, money, { without_withholding: true }, cash ? box : null);
    };
    const payments: string[] = [];
    for (let step = 0; step < 22; step++) {
      if (payments.length > 2 && d.chance(0.2)) {
        const [gone] = payments.splice(d.int(0, payments.length - 1), 1);
        await owner(c, "SELECT app.set_payment_status_once($1,$2,'out','cancelled',app.today())", [randomUUID(), gone]);
      } else if (d.chance(0.12)) {
        payments.push(await pay(c, null, day(), d.int(1_000_000, 3_000_000), {}, box));
      } else {
        const b = d.pick(bills);
        const open = await openOf(c, 'out', b.id);
        if (open > 0) payments.push(await payOne(b, d.chance(0.4) ? open : d.int(1, open)));
      }
    }
    for (const b of bills) {
      for (let open = await openOf(c, 'out', b.id); open > 0; open = await openOf(c, 'out', b.id)) await payOne(b, open);
      const [settled] = await admin<{ vat: number }>("SELECT sum((fiscal_evidence->>'vat')::bigint)::int AS vat FROM payment_allocations WHERE supplier_invoice_id=$1 AND released_at IS NULL", [b.id]);
      worst = Math.max(worst, Math.abs(settled!.vat - b.vat));
    }
    notes += (await admin<{ n: number }>('SELECT count(*)::int AS n FROM record_notes WHERE company_id=$1 AND cgi_recheck_allocation_id IS NOT NULL AND deleted_at IS NULL', [c.co.companyId]))[0]!.n;
    if (live) {
      await expectLedgerClean(db, c.as('owner'));
      for (const month of [8, 9]) await owner(c, 'SELECT app.declare_vat_return_once($1,2026,$2)', [randomUUID(), month]);
      await expectLedgerClean(db, c.as('owner'));
    }
  }
  if (process.env.SHOW_ORDER) process.stdout.write(`\nORDER live=${live} worst=${worst} notes=${notes}\n`);
  expect(notes).toBeGreaterThan(0);
  // VAT of a bill, all its payments added: a few centimes of rounding when they were typed out of order
  expect(worst).toBeLessThanOrEqual(3);
}, 600_000);

it('the money typed is the money that moves: several rates, parts, small amounts, both directions', async () => {
  const { c } = await company(true);
  await owner(c, "SELECT app.set_cgi_party('customer',$1,'PUBLIC_ENTITY',true,NULL,NULL)", [c.p.customer]);
  const d = draws(7);
  const day = '2026-09-10';
  let parts = 0;
  for (let i = 0; i < 24; i++) {
    const direction = i % 4 === 3 ? 'in' as const : 'out' as const;
    const lines = split(d, d.int(600_000, 2_000_000), d.int(1, direction === 'in' ? 2 : 3));
    let doc: string;
    if (direction === 'out') doc = await bill(c, d.pick(['EQUIPMENT_WORKS', 'LISTED_SERVICE']), lines);
    else {
      doc = await createInvoice(db, c.as('owner'), c.p.customer, lines.map((l) => serviceLine(l.gross, 'Conseil', { vat_rate_bp: l.rate })), day);
      await owner(c, "SELECT app.set_cgi_operation('in',$1,'LISTED_SERVICE')", [doc]);
      await approveInvoiceText(db, c, doc);
      await postInvoice(db, c.as('owner'), doc);
    }
    for (let n = 0; n < 3; n++) {
      const all = await advice(c, direction, doc, day, null);
      if (!all) break; // no VAT left, or a bill without VAT
      const money = d.pick([1, 7, d.int(1, 5000), d.int(1, all.netCentimes), all.netCentimes, all.netCentimes + 1]);
      const a = await advice(c, direction, doc, day, money);
      if (!a) continue; // a few centimes: no VAT in them
      if (money < all.netCentimes) {
        expect(a.netCentimes).toBe(money);
        parts++;
      } else expect(a).toEqual(all);
      // recording what the line proposes is always accepted
      if (a.netCentimes > 0) await pay(c, doc, day, a.netCentimes, { gross_centimes: a.grossCentimes, certificate_ref: 'R' }, null, direction);
      if (a.grossCentimes === all.grossCentimes) break;
    }
  }
  expect(parts).toBeGreaterThan(15);
  await expectLedgerClean(db, c.as('owner'));
}, 300_000);
