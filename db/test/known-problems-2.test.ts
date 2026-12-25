// 1621: a customer who keeps withholding the amount of before a credit note, the rounding of settled bills, bank matches undone,
// a bounce recorded by hand, services on notes, opening stock, archived workers, and the catalogue of the stock functions.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDb, expectLedgerClean, lockPeriodForTest, type TestDb } from '../src/testing.js';
import { approveInvoiceText, seedInvoicing, type InvoicingCo } from './fixtures/invoicing.js';
import { day, line, world } from './fixtures/vat-world.js';

let t: TestDb;
beforeAll(async () => { t = await createTestDb(); });
afterAll(async () => { await t.db.close(); });
const sql = <T extends object = { v: string }>(c: InvoicingCo, text: string, args: unknown[] = []) => t.asUser(c.as('owner'), (q) => q<T>(text, args));
const val = async (c: InvoicingCo, text: string, args: unknown[] = []) => (await sql(c, text, args))[0]!.v;

describe('customer withholding after a credit note', () => {
  /** 12 000 DH with 2 000 of VAT, 75 % withheld (1 500), then a credit note of one fifth: 9 600 left, 1 200 to withhold. */
  const credited = async (first = false) => {
    const w = await world(t);
    await w.owner("SELECT app.set_cgi_party('customer',$1,'PUBLIC_ENTITY',true,NULL,NULL)", [w.c.p.customer]);
    const id = await w.invoice([line(1_200_000, 2000)], day(8, 2), 'LISTED_SERVICE');
    let n = 0;
    const pay = (gross: number, ras: number, on = day(9, 10)) =>
      w.pay(id, gross - ras, on, { direction: 'in', fiscal: { gross_centimes: gross, certificate_ref: `ATT-${++n}` } });
    if (first) await pay(400_000, 50_000, day(8, 3));
    await w.invoiceCredit(id, 2000, 0.2, day(8, 5));
    const excess = async () => Number(await val(w.c, 'SELECT excess_centimes::text AS v FROM app.invoice_withheld_excess($1)', [id]));
    return { w, id, pay, excess };
  };

  it('each of three instalments is recorded with the old amount, the excess is said and the books agree', async () => {
    const { w, id, pay, excess } = await credited();
    for (const slip of [49_998, 50_002, 45_000, 60_000, 100_000]) await expect(pay(320_000, slip), String(slip)).rejects.toThrow('net_settlement_mismatch');
    await pay(320_000, 50_000);
    await pay(320_000, 50_000);
    await expect(pay(320_000, 50_100)).rejects.toThrow('net_settlement_mismatch'); // over 1 500 in all
    await pay(320_000, 50_000);
    expect(await w.openOf(id, 'in')).toBe(0);
    expect(await excess()).toBe(30_000);
    await w.declare(8);
    await w.declare(9);
    await expectLedgerClean(t, w.c.as('owner'));
  });

  it('the amount of the new invoice stays accepted before and after an instalment at the old one', async () => {
    const { w, id, pay, excess } = await credited();
    await pay(320_000, 40_000);
    await pay(320_000, 50_000);
    await pay(320_000, 40_000);
    expect(await w.openOf(id, 'in')).toBe(0);
    expect(await excess()).toBe(10_000);
    await expectLedgerClean(t, w.c.as('owner'));
  });

  it('an instalment paid before the credit note: the old amount again on each of those left', async () => {
    const { w, id, pay, excess } = await credited(true); // 4 000 paid with 500, 5 600 left
    await expect(pay(280_000, 49_000)).rejects.toThrow('net_settlement_mismatch');
    await pay(280_000, 50_000);
    await pay(280_000, 50_000);
    expect(await w.openOf(id, 'in')).toBe(0);
    expect(await excess()).toBe(30_000);
    await expectLedgerClean(t, w.c.as('owner'));
  });

  it('only the rates in force before and after a credit note, to the centime of the rounding', async () => {
    const { w, id } = await credited();
    const taken: number[] = [];
    // 12,5 % of the instalment today, the same share of the 12 000 DH of before (15,625 %), and nothing beside them
    for (const ras of [12_499, 12_500, 12_501, 15_624, 15_625, 15_626, 42_500, 42_501]) {
      const payment = await w.pay(id, 100_001 - ras, day(9, 10), { direction: 'in', fiscal: { gross_centimes: 100_001, certificate_ref: `T-${ras}` } }).catch((e: Error) => {
        expect(e.message).toContain('net_settlement_mismatch');
      });
      if (!payment) continue;
      taken.push(ras);
      await w.owner("SELECT app.set_payment_status_once($1,$2,'in','cancelled',$3::date)", [randomUUID(), payment, day(9, 10)]);
    }
    expect(taken).toEqual([12_500, 15_625]);
  });

  it('two credit notes: the rate of before the first, of between them and of today', async () => {
    const w = await world(t);
    await w.owner("SELECT app.set_cgi_party('customer',$1,'PUBLIC_ENTITY',true,NULL,NULL)", [w.c.p.customer]);
    const id = await w.invoice([line(1_200_000, 2000), line(1_100_000, 1000)], day(8, 2), 'LISTED_SERVICE');
    let n = 0;
    const pay = (gross: number, ras: number) => w.pay(id, gross - ras, day(9, 10), { direction: 'in', fiscal: { gross_centimes: gross, certificate_ref: `D-${++n}` } });
    await w.invoiceCredit(id, 2000, 0.5, day(8, 5)); // 17 000 left, 2 000 of VAT
    await w.invoiceCredit(id, 2000, 0.25, day(8, 6)); // 14 000 left, 1 500 of VAT
    const part = (vat: number, of: number) => Math.round((100_000 * vat * 0.75) / of);
    const rates = [part(300_000, 2_300_000), part(200_000, 1_700_000), part(300_000, 1_400_000), part(200_000, 1_400_000), part(150_000, 1_400_000)];
    for (const ras of rates) for (const off of [-1, 1]) await expect(pay(100_000, ras + off), String(ras + off)).rejects.toThrow('net_settlement_mismatch');
    for (const ras of rates) await pay(100_000, ras);
    await expectLedgerClean(t, w.c.as('owner'));
  });

  it('without a credit note nothing changes: the exact amount only', async () => {
    const w = await world(t);
    await w.owner("SELECT app.set_cgi_party('customer',$1,'PUBLIC_ENTITY',true,NULL,NULL)", [w.c.p.customer]);
    const id = await w.invoice([line(1_200_000, 2000)], day(8, 2), 'LISTED_SERVICE');
    const pay = (ras: number) => w.pay(id, 400_000 - ras, day(9, 1), { direction: 'in', fiscal: { gross_centimes: 400_000, certificate_ref: `B-${ras}` } });
    await expect(pay(50_001)).rejects.toThrow('net_settlement_mismatch');
    await pay(50_000);
  });
});

it('a settled bill leaves nothing on 34552 when its last payment is a few centimes', async () => {
  const w = await world(t);
  const lines = [line(19_040, 1000), line(287_682, 2000), line(22_297, 1000)];
  const id = await w.bill(lines, day(8, 1));
  await w.pay(id, 8, day(8, 12), { cash: true });
  await w.pay(id, 31_731, day(8, 18));
  await w.pay(id, 45_391, day(8, 4));
  await w.pay(id, 1, day(8, 24));
  await w.pay(id, await w.openOf(id), day(8, 16));
  const back = await w.deducted(id);
  expect(back[2000]).toEqual([lines[1]!.vat, 0]);
  expect(back[1000]).toEqual([lines[0]!.vat + lines[2]!.vat, 0]);
  const below = await w.admin('SELECT 1 FROM app._ledger_vat_ded_state($1,$2::date) WHERE r_doc=$3 AND (r_vat<0 OR r_base<0)', [w.company, day(12, 31), id]);
  expect(below).toEqual([]);
  await w.declare(8);
  expect(await w.recoverable()).toBe(0);
  await expectLedgerClean(t, w.c.as('owner'));
});

it('the base of a rate counts its lines too small to have VAT, whatever the number of payments', async () => {
  const w = await world(t);
  const bases = async (id: string) => Object.fromEntries((await w.admin<{ rate: number; base: number }>(
    'SELECT r_rate AS rate,sum(r_base)::int AS base FROM app._ledger_vat_ded_state($1,$2::date) WHERE r_doc=$3 GROUP BY 1', [w.company, day(12, 31), id])).map((r) => [r.rate, r.base]));
  const net = (lines: ReturnType<typeof line>[], rate: number) => lines.filter((l) => l.rate === rate).reduce((x, l) => x + l.gross - l.vat, 0);
  const cases: [ReturnType<typeof line>[], number[]][] = [
    [[line(40, 1000), line(2, 1000), line(74_013, 2000)], [56_609, 1_792, 3_110, 8_441]],
    [[line(296_703, 2000), line(57_791, 1000), line(2, 1000)], [217, 8, 172]],
    [[line(129_054, 1000), line(145_962, 2000), line(287_515, 1000), line(3, 1000)], [4, 3]],
    [[line(58_455, 1000), line(36, 2000), line(5, 1000), line(23, 2000)], [27_394, 71, 12_262, 1_686]],
    [[line(58_455, 1000), line(5, 1000)], []],
  ];
  for (const [lines, first] of cases) {
    const id = await w.bill(lines, day(8, 1));
    for (const [i, x] of first.entries()) await w.pay(id, x, day(8, 20 - 3 * i));
    await w.pay(id, await w.openOf(id), day(8, 12));
    const got = await bases(id);
    for (const rate of new Set(lines.map((l) => l.rate))) expect(got[rate], JSON.stringify(lines)).toBe(net(lines, rate));
  }
  // a credit note with a line too small to have VAT
  const lines = [line(58_455, 1000)];
  const id = await w.bill(lines, day(8, 1));
  await w.pay(id, 20_000, day(8, 4));
  await w.bill([line(1_100, 1000), line(5, 1000)], day(8, 6), id);
  await w.pay(id, await w.openOf(id), day(8, 12));
  expect((await bases(id))[1000]).toBe(net(lines, 1000) - 1_005);
  await w.declare(8);
  expect(await w.recoverable()).toBe(0);
  await expectLedgerClean(t, w.c.as('owner'));
});

describe('bank matches', () => {
  /** A company on the cash basis with its books on, one bank account and a statement of September. */
  async function bank() {
    const w = await world(t, { regime: 'encaissement' });
    const [account, key] = [randomUUID(), randomUUID()];
    await t.asAdmin(async (q) => {
      await q('INSERT INTO company_file_keys(id,company_id,wrapped_key) VALUES ($1,$2,$3)', [key, w.company, 'test:' + Buffer.alloc(60).toString('base64')]);
      await q(`INSERT INTO bank_accounts(company_id,id,label,bank_name,rib_key_id,rib_enc,rib_last4) VALUES ($1,$2,'Compte fictif','Banque fictive',$3,$4,'0000')`,
        [w.company, account, key, Buffer.concat([Buffer.from('MSDRV1\0\0'), Buffer.alloc(56)])]);
    });
    const lines = async (rows: [string, string, number][]) => {
      const id = await val(w.c, "SELECT app.bank_statement_grid_once($1,$2,$3,$4,0,$5,$6)::text AS v", [
        randomUUID(), account, day(9, 1), day(9, 30), rows.reduce((s, r) => s + r[2], 0), JSON.stringify(rows.map(([on, label, amount]) => [on, label, String(amount), null]))]);
      return (await sql<{ id: string }>(w.c, 'SELECT id::text FROM app.bank_lines($1)', [id])).map((l) => l.id);
    };
    const choices = (l: string) => sql<{ target_id: string; action: string }>(w.c, 'SELECT target_id::text,action FROM app.bank_line_choices($1)', [l]);
    const confirm = (l: string, id: string, amount: number, action: string, kind = 'payment') =>
      sql(w.c, 'SELECT app.bank_confirm_once($1,$2,$3)', [randomUUID(), l, JSON.stringify([{ kind, id, amount: String(amount), action }])]);
    const matches = (l: string) => sql<{ id: string; action: string }>(w.c, 'SELECT id::text,action FROM app.bank_line_matches($1)', [l]);
    const undo = async (l: string, event = randomUUID()) => val(w.c, 'SELECT app.bank_undo_once($1,$2)::text AS v', [event, (await matches(l))[0]!.id]);
    const books = () => w.admin('SELECT account_id,sum(debit_centimes-credit_centimes)::bigint AS v FROM ledger_lines WHERE company_id=$1 GROUP BY 1 HAVING sum(debit_centimes-credit_centimes)<>0 ORDER BY 1', [w.company]);
    const status = async (ids: string[]) => (await w.admin<{ s: string }>("SELECT status::text||' '||status_changed_on AS s FROM payments WHERE id=ANY($1::uuid[]) ORDER BY instrument_number", [ids])).map((r) => r.s);
    const cheque = (number: string, amount: number, doc?: string, on = day(8, 20)) =>
      val(w.c, "SELECT app.record_customer_payment_once($1,$2,'cheque',$3,$4,$5,NULL,$6::jsonb)::text AS v", [randomUUID(), w.c.p.customer, amount, on,
        JSON.stringify({ number, bank_name: 'Banque fictive', drawer_name: 'Client fictif' }), JSON.stringify(doc ? [{ document_id: doc, amount_centimes: amount }] : [])]);
    return { w, lines, choices, confirm, matches, undo, books, status, cheque };
  }

  it('undoing a cleared cheque brings the cheque, the books and the VAT back, and it can be matched again', async () => {
    const b = await bank();
    const id = await b.w.invoice([line(120_000, 2000)], day(8, 2));
    const cheque = await b.cheque('CH-771', 120_000, id, day(9, 1));
    const [credit] = await b.lines([[day(9, 4), 'REMISE CH-771', 120_000]]);
    const before = { books: await b.books(), status: await b.status([cheque]) };
    await b.confirm(credit!, cheque, 120_000, 'clear');
    expect(await b.status([cheque])).toEqual(['cleared 2026-09-04']);
    const cleared = await b.books();
    const event = randomUUID();
    const match = await b.undo(credit!, event);
    expect({ books: await b.books(), status: await b.status([cheque]) }).toEqual(before);
    expect(await b.matches(credit!)).toEqual([]);
    expect(await sql(b.w.c, 'SELECT app.bank_undo_once($1,$2)::text AS v', [event, match])).toEqual([{ v: match }]);
    await expect(sql(b.w.c, 'SELECT app.bank_undo_once($1,$2)', [randomUUID(), match])).rejects.toThrow('invalid_transition');
    await expectLedgerClean(t, b.w.c.as('owner'));
    expect(await b.choices(credit!)).toContainEqual({ target_id: cheque, action: 'clear' });
    await b.confirm(credit!, cheque, 120_000, 'clear');
    expect(await b.books()).toEqual(cleared);
    await b.undo(credit!); // twice in a row: still back to its first day
    expect(await b.status([cheque])).toEqual(before.status);
    await expectLedgerClean(t, b.w.c.as('owner'));
  });

  it('a cheque given to a supplier and a deposit slip come back too, the slip as a whole', async () => {
    const b = await bank();
    const bill = await b.w.bill([line(60_000, 2000)], day(8, 2));
    const out = await val(b.w.c, "SELECT app.record_supplier_payment_once($1,$2,'cheque',60000,$3,'{\"number\":\"5512\"}',NULL,$4::jsonb)::text AS v",
      [randomUUID(), b.w.c.p.supplier, day(8, 21), JSON.stringify([{ document_id: bill, amount_centimes: 60_000 }])]);
    const papers = [await b.cheque('CH-1', 50_000), await b.cheque('CH-2', 70_000)];
    const slip = await val(b.w.c, 'SELECT app.save_bank_deposit($1)::text AS v', [JSON.stringify({ payment_ids: papers })]);
    await sql(b.w.c, 'SELECT app.bank_deposit_done_once($1,$2,$3)', [randomUUID(), slip, day(8, 25)]);
    const [debit, credit] = await b.lines([[day(9, 2), 'CHQ 5512', -60_000], [day(9, 3), 'REMISE', 120_000]]);
    const before = [await b.books(), await b.status([out]), await b.status(papers)];
    await b.confirm(debit!, out, 60_000, 'clear');
    await b.confirm(credit!, slip, 120_000, 'clear', 'deposit');
    expect(await b.matches(credit!)).toHaveLength(2);
    await b.undo(credit!);
    expect(await b.matches(credit!)).toEqual([]);
    expect(await b.status(papers)).toEqual(['deposited 2026-08-25', 'deposited 2026-08-25']);
    await b.undo(debit!);
    expect([await b.books(), await b.status([out]), await b.status(papers)]).toEqual(before);
    await expectLedgerClean(t, b.w.c.as('owner'));
  });

  it('never in a declared month nor in a locked one, and not once the cheque has bounced', async () => {
    const b = await bank();
    const [one, two] = [await b.cheque('CH-10', 10_000), await b.cheque('CH-20', 20_000)];
    const [l1, l2] = await b.lines([[day(9, 4), 'CH-10', 10_000], [day(9, 5), 'CH-20', 20_000]]);
    await b.confirm(l1!, one, 10_000, 'clear');
    await b.confirm(l2!, two, 20_000, 'clear');
    await sql(b.w.c, "SELECT app.set_payment_status($1,'bounced',$2)", [two, day(9, 20)]);
    await expect(b.undo(l2!)).rejects.toThrow('instrument_bounced');
    await b.w.declare(8);
    await b.w.declare(9);
    await expect(b.undo(l1!)).rejects.toThrow('document_linked');
    const c = await bank();
    const cheque = await c.cheque('CH-30', 30_000);
    const [l3] = await c.lines([[day(9, 4), 'CH-30', 30_000]]);
    await c.confirm(l3!, cheque, 30_000, 'clear');
    await lockPeriodForTest(t, c.w.company, 2026, 9);
    await expect(c.undo(l3!)).rejects.toThrow('period_locked');
    expect(await c.status([cheque])).toEqual(['cleared 2026-09-04']);
  });

  it('not while its money is given back to the customer; once the refund is cancelled, yes', async () => {
    const b = await bank();
    const cheque = await b.cheque('CH-40', 40_000);
    const [credit] = await b.lines([[day(9, 4), 'CH-40', 40_000]]);
    await b.confirm(credit!, cheque, 40_000, 'clear');
    const [account] = await b.w.admin<{ id: string }>('SELECT id FROM bank_accounts WHERE company_id=$1', [b.w.company]);
    const refund = await val(b.w.c, "SELECT app.record_customer_refund_once($1,$2,NULL,'transfer',40000,$3,NULL,$4,NULL)::text AS v", [randomUUID(), b.w.c.p.customer, day(9, 10), account!.id]);
    await expect(b.undo(credit!)).rejects.toThrow('refund_linked');
    expect(await b.status([cheque])).toEqual(['cleared 2026-09-04']);
    await sql(b.w.c, "SELECT app.cancel_customer_refund_once($1,$2,$3,'Erreur')", [randomUUID(), refund, day(9, 12)]);
    await b.undo(credit!);
    expect(await b.status([cheque])).toEqual(['recorded 2026-08-20']);
    await expectLedgerClean(t, b.w.c.as('owner'));
  });

  it('a bounce recorded by hand is offered on the bank line of the return, linked once and undone, the payment untouched', async () => {
    const b = await bank();
    const cheque = await b.cheque('X4471', 25_000);
    await sql(b.w.c, "SELECT app.set_payment_status($1,'cleared',$2)", [cheque, day(9, 2)]);
    await sql(b.w.c, "SELECT app.set_payment_status($1,'bounced',$2)", [cheque, day(9, 20)]);
    const [back, again, plain] = await b.lines([[day(9, 4), 'REJET X4471', -25_000], [day(9, 5), 'REJET X4471', -25_000], [day(9, 6), 'VIR X4471', -25_000]]);
    const before = [await b.books(), await b.status([cheque])];
    expect(await b.choices(back!)).toEqual([{ target_id: cheque, action: 'link' }]);
    expect(await b.choices(plain!)).toEqual([]);
    await expect(b.confirm(back!, cheque, 24_000, 'link')).rejects.toThrow('invalid_amount');
    await expect(b.confirm(back!, cheque, 25_000, 'bounce')).rejects.toThrow('invalid_transition');
    await b.confirm(back!, cheque, 25_000, 'link');
    expect((await b.matches(back!)).map((m) => m.action)).toEqual(['link']);
    expect([await b.books(), await b.status([cheque])]).toEqual(before);
    expect(await b.choices(again!)).toEqual([]);
    await expect(b.confirm(again!, cheque, 25_000, 'link')).rejects.toThrow('invalid_amount');
    await b.undo(back!);
    expect(await b.matches(back!)).toEqual([]);
    expect([await b.books(), await b.status([cheque])]).toEqual(before);
    expect(await b.choices(again!)).toEqual([{ target_id: cheque, action: 'link' }]);
  });
});

describe('sales, stock and workshop', () => {
  let c: InvoicingCo;
  let pose: string;
  let approved = false;
  beforeAll(async () => {
    c = await seedInvoicing(t, 'Atelier fictif');
    pose = await val(c, 'SELECT app.save_item($1::jsonb)::text AS v', [JSON.stringify({ name: 'Pose', base_unit_id: c.cat.piece, item_type: 'service', invoice_policy: 'order' })]);
    await sql(c, "SELECT app.post_stock_movement_once(NULL,$1,$2,NULL,'opening',100,3800000,'test',NULL)", [c.chair, c.cat.warehouse]);
  });
  const sold = (item: string, qty: number, price: number, ol?: string) => ({ item_id: item, qty, unit_price_centimes: price, vat_rate_bp: 2000, ...(ol ? { sales_order_line_id: ol } : {}) });
  const order = async (lines: object[]) => {
    const id = await val(c, 'SELECT app.create_sales_order($1,$2::jsonb)::text AS v', [c.p.customer, JSON.stringify(lines)]);
    return { id, lines: (await t.asAdmin((q) => q<{ id: string }>('SELECT id::text FROM sales_order_lines WHERE sales_order_id=$1 ORDER BY position', [id]))).map((r) => r.id) };
  };
  type Order = Awaited<ReturnType<typeof order>>;
  const note = async (o: Order, lines: [string, number, string][]) => {
    const id = await val(c, 'SELECT app.create_delivery_note($1,$2::jsonb,$3,NULL,$4)::text AS v',
      [c.p.customer, JSON.stringify(lines.map(([item_id, qty, ol]) => ({ item_id, qty, sales_order_line_id: ol }))), o.id, c.cat.warehouse]);
    await sql(c, 'SELECT app.post_delivery_note($1)', [id]);
    return id;
  };
  const post = async (id: string) => {
    if (!approved) await approveInvoiceText(t, c, id);
    approved = true;
    await sql(c, 'SELECT app.post_invoice($1,$2)', [id, c.cat.warehouse]);
    return id;
  };
  const invoice = async (o: Order, lines: object[]) => post(await val(c, 'SELECT app.create_invoice($1,$2::jsonb,NULL,NULL,$3)::text AS v', [c.p.customer, JSON.stringify(lines), o.id]));
  const fromNotes = (...notes: string[]) => val(c, 'SELECT app.create_invoice_from_delivery_notes_once($1,$2::uuid[],NULL)::text AS v', [randomUUID(), notes]);
  const linesOf = (id: string) => t.asAdmin((q) => q<{ item_id: string; qty: number; ttc: number }>('SELECT item_id::text,qty::float8 AS qty,ttc_centimes::int AS ttc FROM invoice_lines WHERE invoice_id=$1 ORDER BY position', [id]));
  const credit = async (id: string, qty: number, to?: 'stock' | 'damaged') => {
    const [l] = await t.asAdmin((q) => q<{ id: string }>('SELECT id::text FROM invoice_lines WHERE invoice_id=$1 ORDER BY position LIMIT 1', [id]));
    const n = await val(c, 'SELECT app.create_credit_note($1,$2::jsonb)::text AS v', [id, JSON.stringify([{ invoice_line_id: l!.id, qty, ...(to ? { return_to: to } : {}) }])]);
    await sql(c, 'SELECT app.post_credit_note_once($1,$2)', [randomUUID(), n]);
  };

  it('a note that repeats a service already invoiced is invoiced for its goods, and a service only for what is left', async () => {
    const o = await order([sold(c.chair, 10, 10_000), sold(pose, 3, 50_000)]);
    const [chair, work] = [o.lines[0]!, o.lines[1]!];
    const first = await fromNotes(await note(o, [[c.chair, 4, chair], [pose, 1, work]]));
    expect((await linesOf(first)).map((l) => [l.item_id, l.qty])).toEqual([[c.chair, 4], [pose, 1]]);
    // The two notes say 2 and 2 with 2 left: counted once, the second time nothing.
    const [n2, n3] = [await note(o, [[c.chair, 3, chair], [pose, 2, work]]), await note(o, [[c.chair, 3, chair], [pose, 2, work]])];
    const second = await linesOf(await fromNotes(n2, n3));
    expect(second.map((l) => [l.item_id, l.qty])).toEqual([[c.chair, 3], [pose, 2], [c.chair, 3]]);
    const [left] = await sql<{ v: string }>(c, 'SELECT string_agg(to_invoice::float8::text, \',\') AS v FROM app.order_line_invoicing($1::uuid[])', [o.lines]);
    expect(left!.v).toBe('0,0');
    const [all] = await t.asAdmin((q) => q<{ v: number }>("SELECT sum(l.ttc_centimes)::int AS v FROM invoice_lines l JOIN sales_order_lines s ON s.id=l.sales_order_line_id WHERE s.sales_order_id=$1", [o.id]));
    const [whole] = await t.asAdmin((q) => q<{ v: number }>('SELECT ttc_centimes::int AS v FROM sales_orders WHERE id=$1', [o.id]));
    expect(all!.v).toBe(whole!.v);
  });

  it('a note with nothing but services already invoiced has nothing to invoice; goods above the order stay refused', async () => {
    const o = await order([sold(c.chair, 2, 10_000), sold(pose, 1, 50_000)]);
    await invoice(o, [sold(pose, 1, 50_000, o.lines[1]), sold(c.chair, 2, 10_000, o.lines[0])]);
    await expect(fromNotes(await note(o, [[pose, 1, o.lines[1]!]]))).rejects.toThrow('empty_document');
    await expect(fromNotes(await note(o, [[c.chair, 2, o.lines[0]!]]))).rejects.toThrow('over_invoiced');
  });

  it('no opening stock on a service, by hand or by a count', async () => {
    await expect(sql(c, "SELECT app.post_stock_movement_once(NULL,$1,$2,NULL,'opening',5,1000,'test',NULL)", [pose, c.cat.warehouse])).rejects.toThrow('no_stock_item');
    expect(await t.asAdmin((q) => q('SELECT 1 FROM stock_movements WHERE item_id=$1', [pose]))).toEqual([]);
  });

  it('goods come back up to what was delivered, never more', async () => {
    await t.asAdmin((q) => q("UPDATE items SET invoice_policy='order' WHERE id=$1", [c.chair]));
    const o = await order([sold(c.chair, 10, 10_000)]);
    const id = await invoice(o, [sold(c.chair, 10, 10_000, o.lines[0])]);
    await expect(credit(id, 1, 'stock')).rejects.toThrow('over_credit');
    const dn = await note(o, [[c.chair, 2, o.lines[0]!]]);
    await expect(credit(id, 3, 'stock')).rejects.toThrow('over_credit');
    await credit(id, 2, 'stock');
    await expect(credit(id, 1, 'damaged')).rejects.toThrow('over_credit');
    await expect(sql(c, "SELECT app.cancel_delivery_note_once($1,$2,'essai')", [randomUUID(), dn])).rejects.toThrow('document_linked');
  });

  it('a credit note on the invoice of an order lowers the credit in use by its amount, with or without goods back', async () => {
    const used = async () => Number(await val(c, 'SELECT exposure_centimes::text AS v FROM app.customer_exposure($1)', [c.p.customer]));
    for (const to of [undefined, 'stock'] as const) {
      const o = await order([sold(c.chair, 10, 10_000)]);
      await note(o, [[c.chair, 10, o.lines[0]!]]);
      const id = await invoice(o, [sold(c.chair, 10, 10_000, o.lines[0])]);
      const before = await used();
      await credit(id, 4, to);
      expect(await used()).toBe(before - (4 * (await linesOf(id))[0]!.ttc) / 10);
    }
  });

  it('an archived worker is refused at the station, except to end the step he is on; an answer is still replayed', async () => {
    const run = await val(c, "SELECT app.create_production_run($1,1::numeric)::text AS v", [c.prod.product]);
    const step = (await t.asAdmin((q) => q<{ id: string }>('SELECT id::text FROM product_steps WHERE product_id=$1 ORDER BY 1 LIMIT 1', [c.prod.product])))[0]!.id;
    const tap = (who: string, kind: string, event = randomUUID()) => val(c, 'SELECT app.record_step_event($1,$2,$3,$4,$5::app.step_event_kind,now())::text AS v', [event, run, step, who, kind]);
    const use = (who: string) => val(c, "SELECT app.propose_material_usage($1,$2,$3,$4,1::numeric,'used','tap_count',$5)::text AS v", [randomUUID(), run, c.cat.screw, c.cat.piece, who]);
    const event = randomUUID();
    const started = await tap(c.prod.e1, 'start', event);
    await use(c.prod.e1);
    await t.asAdmin((q) => q('UPDATE employees SET active=false WHERE id=ANY($1::uuid[])', [[c.prod.e1, c.prod.e2]]));
    expect(await tap(c.prod.e1, 'start', event)).toBe(started);
    await expect(tap(c.prod.e2, 'start')).rejects.toThrow('not_found');
    await expect(tap(c.prod.e2, 'finish')).rejects.toThrow('not_found');
    await expect(use(c.prod.e1)).rejects.toThrow('not_found');
    await tap(c.prod.e1, 'finish');
    await expect(tap(c.prod.e1, 'start')).rejects.toThrow('not_found');
    const other = await seedInvoicing(t, 'Autre atelier fictif');
    await expect(tap(other.prod.e1, 'start')).rejects.toThrow('not_found');
  });
});

it('stock movements: the application calls the replay-safe function only', async () => {
  const rows = await t.asAdmin((q) => q<{ f: string }>(
    `SELECT p.proname AS f FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
      WHERE n.nspname='app' AND p.proname ~ '^_?post_stock_movement' AND has_function_privilege('app_user',p.oid,'EXECUTE') ORDER BY 1`));
  expect(rows.map((r) => r.f)).toEqual(['post_stock_movement_once']);
});
