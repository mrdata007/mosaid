// L3 Stock (0590 / 0592 / 0593), supplier returns at the database. REVIEW STOP: stock moves + the bill confirmation.
// Spec docs/specs/2026-11-25/L3-stock.md part B, invariants (numbers refer to its list):
//   1-3 stock invariants after every write; 6 same event twice = one movement set, other content -> invalid_event;
//   10 returned per receipt line (returns + credit-note returns) never above received; 11 lot-tracked item: lot
//   required, the return lowers exactly that lot; 12 cancel restores quantity and value to the cent; 13 a credit
//   note linked to a posted return confirms with NO stock movement, an unlinked one moves stock as today;
//   14 last unit out -> value 0; 15 posted immutable for every role; 16 other company -> not_found, no right ->
//   forbidden_role. Plus: a receipt with a posted return cannot be cancelled; cancel refused once a confirmed
//   credit note is linked; remaining per receipt line.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDb, expectLedgerClean, ledgerOn, type TestDb, type UserCtx } from '../src/testing.js';
import { seedInvoicing, type InvoicingCo } from './fixtures/invoicing.js';
import { expectStockInvariants, levelOf, makeLotItem } from './stock-count-invariants.js';

let t: TestDb;
let L: InvoicingCo;
let B: InvoicingCo;
let glue = '';

const uuid = () => crypto.randomUUID();
const val = async <T>(who: UserCtx, sql: string, params: unknown[] = []): Promise<T> => (await t.asUser(who, (q) => q<{ v: T }>(sql, params)))[0]!.v;
const admin = <T extends Record<string, unknown>>(sql: string, params: unknown[] = []) => t.asAdmin((q) => q<T>(sql, params));
const DATE = '2026-01-15';

interface RLine { item: string; qty: number; total: number; vat?: number; batch?: string; expiry?: string }
/** A posted receipt from the company's supplier into `location` (default warehouse). Returns receipt id and line ids. */
async function postedReceipt(c: InvoicingCo, rl: RLine[], location = c.cat.warehouse): Promise<{ id: string; lines: string[] }> {
  const id = (await admin<{ id: string }>(
    `INSERT INTO receipts (company_id, supplier_id, receipt_date, location_id, drafted_by) VALUES ($1, $2, $3, $4, $5) RETURNING id::text AS id`,
    [c.co.companyId, c.p.supplier, DATE, location, c.co.userIds.owner]))[0]!.id;
  const lines: string[] = [];
  let pos = 0;
  for (const l of rl) {
    pos += 1;
    lines.push((await admin<{ id: string }>(
      `INSERT INTO receipt_lines (company_id, receipt_id, position, item_id, unit_id, qty, line_total_centimes, vat_centimes, batch_number, expiry_date)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) RETURNING id::text AS id`,
      [c.co.companyId, id, pos, l.item, c.cat.piece, l.qty, l.total, l.vat ?? 0, l.batch ?? null, l.expiry ?? null]))[0]!.id);
  }
  await t.asUser(c.as('admin'), (q) => q('SELECT app.post_receipt($1)', [id]));
  return { id, lines };
}
const create = (who: UserCtx, receipt: string, lines: object[], e = uuid(), location: string | null = null) =>
  val<string>(who, 'SELECT app.supplier_return_create_once($1, $2, $3, $4::jsonb, NULL)::text AS v', [e, receipt, location, JSON.stringify(lines)]);
const postR = (who: UserCtx, ret: string, e = uuid()) => val<number>(who, 'SELECT app.supplier_return_post_once($1, $2) AS v', [e, ret]);
const cancelR = (who: UserCtx, ret: string, reason = 'erreur', e = uuid()) =>
  val<string>(who, 'SELECT app.supplier_return_cancel_once($1, $2, $3)::text AS v', [e, ret, reason]);
const costs = async (item: string) =>
  (await admin<{ q: string; v: string }>('SELECT total_qty_base::text AS q, total_value_centimes::text AS v FROM item_costs WHERE item_id = $1', [item]))[0]!;
const remaining = async (who: UserCtx, receipt: string) =>
  val<{ receiptLineId: string; receivedQtyBase: string; returnedQtyBase: string; remainingQtyBase: string }[] | null>(
    who, 'SELECT app.supplier_return_remaining($1) AS v', [receipt]);
const moveCount = async (c: InvoicingCo) => (await admin<{ n: number }>('SELECT count(*)::int AS n FROM stock_movements WHERE company_id = $1', [c.co.companyId]))[0]!.n;
const lastMove = async (c: InvoicingCo) =>
  (await admin<{ type: string; qty: string; value: string; source_type: string; batch: string | null }>(
    `SELECT movement_type::text AS type, qty_base::text AS qty, value_centimes::text AS value, source_type, batch_id::text AS batch
       FROM stock_movements WHERE company_id = $1 ORDER BY seq DESC LIMIT 1`, [c.co.companyId]))[0]!;

const propose = (c: InvoicingCo, header: object, lines: object[], kind: 'invoice' | 'credit_note') =>
  val<string>(c.as('magasin'), `SELECT app.propose_supplier_invoice($1, 'test/f.jpg', NULL, $2::jsonb, $3::jsonb, $4::app.payable_kind)::text AS v`,
    [uuid(), JSON.stringify(header), JSON.stringify(lines), kind]);
const confirm = (c: InvoicingCo, id: string) => val<number>(c.as('admin'), 'SELECT app.confirm_supplier_invoice($1) AS v', [id]);
/** A confirmed invoice for the receipt line (10 pieces x 1200 TTC). */
async function invoiceFor(c: InvoicingCo, receiptLine: string, item: string, qty: number, ref: string): Promise<{ bill: string; line: string }> {
  const bill = await propose(c, { supplier_id: c.p.supplier, supplier_ref: ref, invoice_date: DATE, total_centimes: qty * 1200, vat_centimes: qty * 200 },
    [{ item_id: item, unit_id: c.cat.piece, qty, line_total_centimes: qty * 1200, vat_centimes: qty * 200, vat_rate_bp: 2000, receipt_line_id: receiptLine }], 'invoice');
  await confirm(c, bill);
  const line = (await admin<{ id: string }>('SELECT id::text FROM supplier_invoice_lines WHERE supplier_invoice_id = $1', [bill]))[0]!.id;
  return { bill, line };
}
const creditNote = (c: InvoicingCo, original: string, item: string, qty: number, ref: string) =>
  propose(c, { supplier_id: c.p.supplier, supplier_ref: ref, invoice_date: DATE, total_centimes: qty * 1200, vat_centimes: qty * 200, corrects_id: original },
    [{ item_id: item, unit_id: c.cat.piece, line_total_centimes: qty * 1200, vat_centimes: qty * 200, vat_rate_bp: 2000, return_qty: qty }], 'credit_note');

beforeAll(async () => {
  t = await createTestDb();
  L = await seedInvoicing(t, 'Atelier L3 retours');
  B = await seedInvoicing(t, 'Autre L3 retours');
  glue = await makeLotItem(t, L, 'GLUE');
}, 120_000);
afterAll(async () => {
  await t.db.close();
});

describe('create and post', () => {
  it('a return out of a posted receipt: one supplier_return movement per line, numbered, invariants (1-3)', async () => {
    const r = await postedReceipt(L, [{ item: L.cat.wood, qty: 10, total: 100000 }, { item: L.cat.screw, qty: 4, total: 4000 }]);
    const ret = await create(L.as('achats'), r.id, [{ receipt_line_id: r.lines[0], qty_base: 2.5 }]);
    expect((await admin<{ s: string }>('SELECT status AS s FROM supplier_returns WHERE id = $1', [ret]))[0]!.s).toBe('draft');
    expect(await levelOf(t, L.cat.wood, L.cat.warehouse)).toBe('10.000');
    const n = await postR(L.as('achats'), ret);
    expect(n).toBe(1);
    expect(await levelOf(t, L.cat.wood, L.cat.warehouse)).toBe('7.500');
    expect(await lastMove(L)).toEqual({ type: 'supplier_return', qty: '-2.500', value: '-25000', source_type: 'supplier_return_line', batch: null });
    expect(await costs(L.cat.wood)).toEqual({ q: '7.500', v: '75000' });
    const left = (await remaining(L.as('achats'), r.id))!;
    expect(left.map((x) => [x.receivedQtyBase, x.returnedQtyBase, x.remainingQtyBase])).toEqual([['10.000', '2.500', '7.500'], ['4.000', '0.000', '4.000']]);
    await expectStockInvariants(t, L.co.companyId);
  });

  it('never more than received minus returned (10): create and post refuse over_returned', async () => {
    const r = await postedReceipt(L, [{ item: L.cat.wood, qty: 5, total: 50000 }]);
    await expect(create(L.as('achats'), r.id, [{ receipt_line_id: r.lines[0], qty_base: 5.001 }])).rejects.toThrow('over_returned');
    const a = await create(L.as('achats'), r.id, [{ receipt_line_id: r.lines[0], qty_base: 3 }]);
    const b = await create(L.as('achats'), r.id, [{ receipt_line_id: r.lines[0], qty_base: 3 }]);
    await postR(L.as('achats'), a);
    // Two drafts each fit alone; the second post finds 3 + 3 > 5.
    await expect(postR(L.as('achats'), b)).rejects.toThrow('over_returned');
    await t.asUser(L.as('achats'), (q) => q('SELECT app.supplier_return_update($1, NULL, $2::jsonb, NULL)', [b, JSON.stringify([{ receipt_line_id: r.lines[0], qty_base: 2 }])]));
    await postR(L.as('achats'), b);
    expect((await remaining(L.as('achats'), r.id))![0]!.remainingQtyBase).toBe('0.000');
    await expect(create(L.as('achats'), r.id, [{ receipt_line_id: r.lines[0], qty_base: 0.001 }])).rejects.toThrow('over_returned');
  });

  it('input rules: draft receipt -> invalid_transition; line of another receipt -> not_found; qty 0 / 4 decimals -> invalid_quantity', async () => {
    const r = await postedReceipt(L, [{ item: L.cat.wood, qty: 2, total: 20000 }]);
    const other = await postedReceipt(L, [{ item: L.cat.wood, qty: 2, total: 20000 }]);
    await expect(create(L.as('achats'), r.id, [{ receipt_line_id: other.lines[0], qty_base: 1 }])).rejects.toThrow('not_found');
    await expect(create(L.as('achats'), r.id, [{ receipt_line_id: r.lines[0], qty_base: 0 }])).rejects.toThrow('invalid_quantity');
    await expect(create(L.as('achats'), r.id, [{ receipt_line_id: r.lines[0], qty_base: 0.0001 }])).rejects.toThrow('invalid_quantity');
    await expect(create(L.as('achats'), r.id, [])).rejects.toThrow('empty_document');
    const draft = (await admin<{ id: string }>(
      `INSERT INTO receipts (company_id, supplier_id, receipt_date, location_id, drafted_by) VALUES ($1, $2, $3, $4, $5) RETURNING id::text AS id`,
      [L.co.companyId, L.p.supplier, DATE, L.cat.warehouse, L.co.userIds.owner]))[0]!.id;
    await expect(create(L.as('achats'), draft, [{ receipt_line_id: r.lines[0], qty_base: 1 }])).rejects.toThrow('invalid_transition');
  });

  it('same event twice: one return, one movement; other content -> invalid_event (6)', async () => {
    const r = await postedReceipt(L, [{ item: L.cat.screw, qty: 3, total: 3000 }]);
    const e = uuid();
    const ret = await create(L.as('achats'), r.id, [{ receipt_line_id: r.lines[0], qty_base: 1 }], e);
    expect(await create(L.as('achats'), r.id, [{ receipt_line_id: r.lines[0], qty_base: 1 }], e)).toBe(ret);
    await expect(create(L.as('achats'), r.id, [{ receipt_line_id: r.lines[0], qty_base: 2 }], e)).rejects.toThrow('invalid_event');
    const pe = uuid();
    const num = await postR(L.as('achats'), ret, pe);
    const n = await moveCount(L);
    expect(await postR(L.as('achats'), ret, pe)).toBe(num);
    expect(await moveCount(L)).toBe(n);
    await expect(postR(L.as('achats'), ret)).rejects.toThrow('already_decided');
  });

  it('rights and walls (16): magasin forbidden_role; another company not_found', async () => {
    const r = await postedReceipt(L, [{ item: L.cat.wood, qty: 1, total: 10000 }]);
    await expect(create(L.as('magasin'), r.id, [{ receipt_line_id: r.lines[0], qty_base: 1 }])).rejects.toThrow('forbidden_role');
    await expect(create(B.as('owner'), r.id, [{ receipt_line_id: r.lines[0], qty_base: 1 }])).rejects.toThrow('not_found');
    const ret = await create(L.as('owner'), r.id, [{ receipt_line_id: r.lines[0], qty_base: 1 }]);
    await expect(postR(B.as('owner'), ret)).rejects.toThrow('not_found');
    await expect(postR(L.as('production'), ret)).rejects.toThrow('forbidden_role');
    expect(await remaining(B.as('owner'), r.id)).toBeNull();
    await expect(remaining(L.as('worker'), r.id)).rejects.toThrow('forbidden_role');
    // Last unit out -> value exactly 0 for what this receipt brought (14) is covered by the cancel test below.
    await cancelR(L.as('owner'), ret);
  });
});

describe('lots (11)', () => {
  it('lot required; default = the receipt line lot; the return lowers exactly that lot', async () => {
    const r = await postedReceipt(L, [{ item: glue, qty: 4, total: 4000, batch: 'L1', expiry: '2030-01-01' }]);
    const r2 = await postedReceipt(L, [{ item: glue, qty: 4, total: 4000, batch: 'L2', expiry: '2029-01-01' }]);
    const l1 = (await admin<{ id: string }>(`SELECT id::text FROM batches WHERE item_id = $1 AND batch_number = 'L1'`, [glue]))[0]!.id;
    const l2 = (await admin<{ id: string }>(`SELECT id::text FROM batches WHERE item_id = $1 AND batch_number = 'L2'`, [glue]))[0]!.id;
    await expect(create(L.as('achats'), r.id, [{ receipt_line_id: r.lines[0], qty_base: 1, batch_id: null }])).rejects.toThrow('batch_required');
    await expect(create(L.as('achats'), r.id, [{ receipt_line_id: (await postedReceipt(L, [{ item: L.cat.wood, qty: 1, total: 1 }])).lines[0], qty_base: 1 }]))
      .rejects.toThrow('not_found');
    const ret = await create(L.as('achats'), r.id, [{ receipt_line_id: r.lines[0], qty_base: 1.5 }]);
    await postR(L.as('achats'), ret);
    expect(await levelOf(t, glue, L.cat.warehouse, l1)).toBe('2.500');
    expect(await levelOf(t, glue, L.cat.warehouse, l2)).toBe('4.000');
    // The keeper may pick another lot (the FEFO suggestion when the receipt's lot is short).
    const ret2 = await create(L.as('achats'), r.id, [{ receipt_line_id: r.lines[0], qty_base: 1, batch_id: l2 }]);
    await postR(L.as('achats'), ret2);
    expect(await levelOf(t, glue, L.cat.warehouse, l2)).toBe('3.000');
    // Lot short -> insufficient_stock, nothing moved.
    const ret3 = await create(L.as('achats'), r2.id, [{ receipt_line_id: r2.lines[0], qty_base: 3, batch_id: l1 }]);
    await expect(postR(L.as('achats'), ret3)).rejects.toThrow('insufficient_stock');
    expect(await levelOf(t, glue, L.cat.warehouse, l1)).toBe('2.500');
    await expectStockInvariants(t, L.co.companyId);
  });
});

describe('cancel (12)', () => {
  it('restores quantity and value to the cent; last unit out leaves value 0 (14); a posted return blocks the receipt cancel', async () => {
    const C = await seedInvoicing(t, 'Retour annulé');
    const r = await postedReceipt(C, [{ item: C.cat.wood, qty: 3, total: 10001 }]);
    const before = await costs(C.cat.wood);
    expect(before).toEqual({ q: '3.000', v: '10001' });
    const ret = await create(C.as('admin'), r.id, [{ receipt_line_id: r.lines[0], qty_base: 3 }]);
    await postR(C.as('admin'), ret);
    expect(await costs(C.cat.wood)).toEqual({ q: '0.000', v: '0' });
    await expect(t.asUser(C.as('admin'), (q) => q(`SELECT app.cancel_receipt_once(gen_random_uuid(), $1, 'x')`, [r.id]))).rejects.toThrow('document_linked');
    await cancelR(C.as('admin'), ret, 'renvoyé par erreur');
    expect(await costs(C.cat.wood)).toEqual(before);
    expect(await levelOf(t, C.cat.wood, C.cat.warehouse)).toBe('3.000');
    expect(await lastMove(C)).toMatchObject({ type: 'reversal', qty: '3.000', value: '10001', source_type: 'supplier_return_line' });
    await expect(cancelR(C.as('admin'), ret)).rejects.toThrow('already_decided');
    await expect(cancelR(C.as('admin'), ret, '  ')).rejects.toThrow('invalid_event');
    await expectStockInvariants(t, C.co.companyId);
    // Cancelled: the receipt may be cancelled again.
    await t.asUser(C.as('admin'), (q) => q(`SELECT app.cancel_receipt_once(gen_random_uuid(), $1, 'x')`, [r.id]));
  });

  it('posted returns are immutable for every role (15)', async () => {
    const ret = (await admin<{ id: string }>(`SELECT id::text FROM supplier_returns WHERE company_id = $1 AND status = 'posted' LIMIT 1`, [L.co.companyId]))[0]!.id;
    await expect(admin(`UPDATE supplier_returns SET note = 'x' WHERE id = $1`, [ret])).rejects.toThrow('immutable_row');
    await expect(admin(`UPDATE supplier_return_lines SET qty_base = qty_base + 1 WHERE supplier_return_id = $1`, [ret])).rejects.toThrow('immutable_row');
    await expect(admin(`DELETE FROM supplier_returns WHERE id = $1`, [ret])).rejects.toThrow('immutable_row');
    await expect(t.asUser(L.as('owner'), (q) => q(`UPDATE supplier_returns SET note = 'x' WHERE id = $1`, [ret]))).rejects.toThrow(/permission denied/);
  });
});

describe('credit notes (13, 10)', () => {
  it('a credit note linked to a posted return confirms with NO stock movement; cancel then refused (document_linked)', async () => {
    const r = await postedReceipt(L, [{ item: L.cat.screw, qty: 10, total: 12000, vat: 2000 }]);
    const inv = await invoiceFor(L, r.lines[0]!, L.cat.screw, 10, 'F-LINK');
    const ret = await create(L.as('achats'), r.id, [{ receipt_line_id: r.lines[0], qty_base: 2 }]);
    await postR(L.as('achats'), ret);
    const returnLine = (await admin<{ id: string }>('SELECT id::text FROM supplier_return_lines WHERE supplier_return_id = $1', [ret]))[0]!.id;
    const cn = await creditNote(L, inv.bill, L.cat.screw, 2, 'AV-LINK');
    const cnLine = (await admin<{ id: string }>('SELECT id::text FROM supplier_invoice_lines WHERE supplier_invoice_id = $1', [cn]))[0]!.id;
    const link = (rl: string | null) =>
      t.asUser(L.as('achats'), (q) => q('SELECT app.supplier_return_link_credit_note($1, $2::jsonb)', [cn, JSON.stringify([{ line_id: cnLine, supplier_return_line_id: rl }])]));
    // A draft return line is not linkable; a posted one is.
    await link(returnLine);
    const level = await levelOf(t, L.cat.screw, L.cat.warehouse);
    const n = await moveCount(L);
    await confirm(L, cn);
    expect(await moveCount(L)).toBe(n);
    expect(await levelOf(t, L.cat.screw, L.cat.warehouse)).toBe(level);
    expect((await admin<{ m: string | null }>('SELECT stock_movement_id::text AS m FROM supplier_invoice_lines WHERE id = $1', [cnLine]))[0]!.m).toBeNull();
    await expect(cancelR(L.as('achats'), ret)).rejects.toThrow('document_linked');
    // Returned counts the return once (not the linked credit note a second time).
    expect((await remaining(L.as('achats'), r.id))![0]!.returnedQtyBase).toBe('2.000');
    await expectStockInvariants(t, L.co.companyId);
  });

  it('link rules: another supplier / item / too much -> supplier_return_link_invalid; a confirmed link is not reused', async () => {
    const r = await postedReceipt(L, [{ item: L.cat.screw, qty: 10, total: 12000, vat: 2000 }]);
    const inv = await invoiceFor(L, r.lines[0]!, L.cat.screw, 10, 'F-RULES');
    const ret = await create(L.as('achats'), r.id, [{ receipt_line_id: r.lines[0], qty_base: 1 }]);
    const returnLine = (await admin<{ id: string }>('SELECT id::text FROM supplier_return_lines WHERE supplier_return_id = $1', [ret]))[0]!.id;
    const cn = await creditNote(L, inv.bill, L.cat.screw, 2, 'AV-RULES');
    const cnLine = (await admin<{ id: string }>('SELECT id::text FROM supplier_invoice_lines WHERE supplier_invoice_id = $1', [cn]))[0]!.id;
    const link = (rl: string) =>
      t.asUser(L.as('achats'), (q) => q('SELECT app.supplier_return_link_credit_note($1, $2::jsonb)', [cn, JSON.stringify([{ line_id: cnLine, supplier_return_line_id: rl }])]));
    await expect(link(returnLine)).rejects.toThrow('supplier_return_link_invalid'); // draft return
    await postR(L.as('achats'), ret);
    await expect(link(returnLine)).rejects.toThrow('supplier_return_link_invalid'); // 2 > 1 returned
    await expect(t.asUser(L.as('magasin'), (q) => q('SELECT app.supplier_return_link_credit_note($1, $2::jsonb)', [cn, '[]']))).rejects.toThrow('forbidden_role');
  });

  it('an unlinked credit note moves stock as today, and counts in the cap (10)', async () => {
    const r = await postedReceipt(L, [{ item: L.cat.wood, qty: 4, total: 4800, vat: 800 }]);
    const inv = await invoiceFor(L, r.lines[0]!, L.cat.wood, 4, 'F-UNL');
    const cn = await creditNote(L, inv.bill, L.cat.wood, 3, 'AV-UNL');
    const level = Number(await levelOf(t, L.cat.wood, L.cat.warehouse));
    await confirm(L, cn);
    expect(Number(await levelOf(t, L.cat.wood, L.cat.warehouse))).toBe(level - 3);
    expect((await lastMove(L))).toMatchObject({ type: 'supplier_return', qty: '-3.000', source_type: 'supplier_invoice_line' });
    expect((await remaining(L.as('achats'), r.id))![0]).toMatchObject({ returnedQtyBase: '3.000', remainingQtyBase: '1.000' });
    await expect(create(L.as('achats'), r.id, [{ receipt_line_id: r.lines[0], qty_base: 2 }])).rejects.toThrow('over_returned');
    const ret = await create(L.as('achats'), r.id, [{ receipt_line_id: r.lines[0], qty_base: 1 }]);
    await postR(L.as('achats'), ret);
    // A later credit note for that one returned piece is linked to the return by itself: no second exit.
    const cn2 = await creditNote(L, inv.bill, L.cat.wood, 1, 'AV-UNL2');
    const before = await levelOf(t, L.cat.wood, L.cat.warehouse);
    await confirm(L, cn2);
    expect(await levelOf(t, L.cat.wood, L.cat.warehouse)).toBe(before);
    // Nothing left to credit on the return and nothing left on the receipt line: a further credit-note return is over.
    const cn3 = await creditNote(L, inv.bill, L.cat.wood, 1, 'AV-UNL3');
    await expect(confirm(L, cn3)).rejects.toThrow(/over_returned|over_credit/);
    await expectStockInvariants(t, L.co.companyId);
  });
});

describe('no double exit (review fix: lead decisions a, b, c)', () => {
  const lineOf = async (bill: string) => (await admin<{ id: string }>('SELECT id::text FROM supplier_invoice_lines WHERE supplier_invoice_id = $1 ORDER BY position', [bill])).map((x) => x.id);
  const linkTo = (c: InvoicingCo, bill: string, links: { line: string; rl: string | null }[]) =>
    t.asUser(c.as('achats'), (q) => q('SELECT app.supplier_return_link_credit_note($1, $2::jsonb)', [bill, JSON.stringify(links.map((x) => ({ line_id: x.line, supplier_return_line_id: x.rl })))]));
  const returnLineOf = async (ret: string) => (await admin<{ id: string }>('SELECT id::text FROM supplier_return_lines WHERE supplier_return_id = $1', [ret]))[0]!.id;
  /** Receipt of 10 into a fresh company, invoiced 10. */
  async function setup(name: string) {
    const C = await seedInvoicing(t, name);
    const r = await postedReceipt(C, [{ item: C.cat.wood, qty: 10, total: 12000, vat: 2000 }]);
    const inv = await invoiceFor(C, r.lines[0]!, C.cat.wood, 10, `F-${name}`);
    const ret = async (q: number) => {
      const id = await create(C.as('admin'), r.id, [{ receipt_line_id: r.lines[0], qty_base: q }]);
      await postR(C.as('admin'), id);
      return id;
    };
    return { C, r, inv, ret };
  }

  it('repro 1: return 4, then an UNLINKED credit note of 4 -> auto-linked, the stock leaves once (10 -> 6)', async () => {
    const { C, inv, ret } = await setup('Double 1');
    const rt = await ret(4);
    expect(await levelOf(t, C.cat.wood, C.cat.warehouse)).toBe('6.000');
    const cn = await creditNote(C, inv.bill, C.cat.wood, 4, 'AV-D1');
    await confirm(C, cn);
    expect(await levelOf(t, C.cat.wood, C.cat.warehouse)).toBe('6.000');
    expect((await admin<{ rl: string | null; m: string | null }>('SELECT supplier_return_line_id::text AS rl, stock_movement_id::text AS m FROM supplier_invoice_lines WHERE supplier_invoice_id = $1', [cn]))[0])
      .toEqual({ rl: await returnLineOf(rt), m: null });
    await expectStockInvariants(t, C.co.companyId);
  });

  it('repro 2: return 4, link the note, then edit its lines -> the link survives, the stock leaves once (10 -> 6)', async () => {
    const { C, inv, ret } = await setup('Double 2');
    const rt = await ret(4);
    const cn = await creditNote(C, inv.bill, C.cat.wood, 4, 'AV-D2');
    const rl = await returnLineOf(rt);
    await linkTo(C, cn, [{ line: (await lineOf(cn))[0]!, rl }]);
    await t.asUser(C.as('admin'), (q) => q('SELECT app.update_supplier_invoice($1, $2::jsonb, $3::jsonb)', [cn, '{}',
      JSON.stringify([{ item_id: C.cat.wood, unit_id: C.cat.piece, line_total_centimes: 4800, vat_centimes: 800, vat_rate_bp: 2000, return_qty: 4 }])]));
    expect((await admin<{ rl: string | null }>('SELECT supplier_return_line_id::text AS rl FROM supplier_invoice_lines WHERE supplier_invoice_id = $1', [cn]))[0]!.rl).toBe(rl);
    await confirm(C, cn);
    expect(await levelOf(t, C.cat.wood, C.cat.warehouse)).toBe('6.000');
    await expectStockInvariants(t, C.co.companyId);
  });

  it('repro 3: return 2, one note with two lines of 2 linked to the same return line -> supplier_return_link_invalid', async () => {
    const { C, inv, ret } = await setup('Double 3');
    const rt = await ret(2);
    const cn = await propose(C, { supplier_id: C.p.supplier, supplier_ref: 'AV-D3', invoice_date: DATE, total_centimes: 4800, vat_centimes: 800, corrects_id: inv.bill },
      [1, 2].map(() => ({ item_id: C.cat.wood, unit_id: C.cat.piece, line_total_centimes: 2400, vat_centimes: 400, vat_rate_bp: 2000, return_qty: 2 })), 'credit_note');
    const rl = await returnLineOf(rt);
    const ls = await lineOf(cn);
    await t.asUser(C.as('achats'), (q) => q('SELECT app.supplier_return_link_credit_note($1, $2::jsonb)', [cn, JSON.stringify(ls.map((x) => ({ line_id: x, supplier_return_line_id: rl })))]));
    await expect(confirm(C, cn)).rejects.toThrow('supplier_return_link_invalid');
    expect(await levelOf(t, C.cat.wood, C.cat.warehouse)).toBe('8.000');
  });

  it('partial credits: return 10, a note of 6 then a note of 4 (both auto-linked), a third of 1 is over', async () => {
    const { C, inv, ret } = await setup('Partiel');
    await ret(10);
    const a = await creditNote(C, inv.bill, C.cat.wood, 6, 'AV-P1');
    await confirm(C, a);
    const b = await creditNote(C, inv.bill, C.cat.wood, 4, 'AV-P2');
    await confirm(C, b);
    expect(await levelOf(t, C.cat.wood, C.cat.warehouse)).toBe('0.000');
    const c = await creditNote(C, inv.bill, C.cat.wood, 1, 'AV-P3');
    await expect(confirm(C, c)).rejects.toThrow(/over_returned|over_credit/);
    await expectStockInvariants(t, C.co.companyId);
  });

  it('two posted returns with open quantity: an unlinked note is refused until the user picks (supplier_return_link_required)', async () => {
    const { C, inv, ret } = await setup('Ambigu');
    const first = await ret(2);
    await ret(3);
    const cn = await creditNote(C, inv.bill, C.cat.wood, 2, 'AV-A1');
    await expect(confirm(C, cn)).rejects.toThrow('supplier_return_link_required');
    // The picker's read (0595): both returns open, no link yet.
    const picker = await val<{ lineId: string; returnQtyBase: string; supplierReturnLineId: string | null; candidates: { returnLineId: string; openQtyBase: string }[] }[]>(
      C.as('achats'), 'SELECT app.supplier_return_credit_links($1) AS v', [cn]);
    expect(picker).toHaveLength(1);
    expect(picker[0]).toMatchObject({ returnQtyBase: '2.000', supplierReturnLineId: null });
    expect(picker[0]!.candidates.map((x) => x.openQtyBase)).toEqual(['2.000', '3.000']);
    expect(await val(B.as('owner'), 'SELECT app.supplier_return_credit_links($1) AS v', [cn])).toBeNull();
    await linkTo(C, cn, [{ line: (await lineOf(cn))[0]!, rl: await returnLineOf(first) }]);
    await confirm(C, cn);
    expect(await levelOf(t, C.cat.wood, C.cat.warehouse)).toBe('5.000');
  });
});

describe('ledger-live company (19)', () => {
  it('returns, a linked credit note and a cancel keep the ledger checks clean', async () => {
    const G = await seedInvoicing(t, 'Livre L3 retours');
    await ledgerOn(t, G.co.companyId, '2025-01-01');
    await t.asAdmin((q) => q(`UPDATE ledger_settings SET stock_posting = 'per_move' WHERE company_id = $1`, [G.co.companyId]));
    const r = await postedReceipt(G, [{ item: G.cat.wood, qty: 10, total: 12000, vat: 2000 }]);
    const ret = await create(G.as('owner'), r.id, [{ receipt_line_id: r.lines[0], qty_base: 4 }]);
    await postR(G.as('owner'), ret);
    const ret2 = await create(G.as('owner'), r.id, [{ receipt_line_id: r.lines[0], qty_base: 1 }]);
    await postR(G.as('owner'), ret2);
    await cancelR(G.as('owner'), ret2);
    await expectStockInvariants(t, G.co.companyId);
    const stock = await t.asUser(G.as('owner'), (q) =>
      q<{ code: string; diff: string }>(`SELECT code, diff_centimes::text AS diff FROM app.ledger_checks() WHERE code LIKE 'stock%'`));
    expect(stock.length).toBeGreaterThan(0);
    expect(stock.every((x) => Number(x.diff) === 0)).toBe(true);
    await expectLedgerClean(t, G.as('owner'));
  });
});
