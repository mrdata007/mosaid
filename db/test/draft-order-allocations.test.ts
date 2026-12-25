import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDb, type TestDb, type UserCtx } from '../src/testing.js';
import { seedInvoicing, type InvoicingCo } from './fixtures/invoicing.js';

type Kind = 'receipt' | 'delivery';
let t: TestDb;
let co: InvoicingCo;
let foreign: InvoicingCo;
beforeAll(async () => {
  t = await createTestDb();
  co = await seedInvoicing(t, 'TEST draft allocation');
  foreign = await seedInvoicing(t, 'TEST separate tenant');
  await t.asUser(co.as('owner'), q => q(
    "SELECT app.post_stock_movement_once(NULL, $1,$2,NULL,'receipt',80,160000,'test',NULL)",
    [co.cat.wood, co.cat.warehouse],
  ));
}, 600_000);
afterAll(async () => { await t?.db.close(); });

async function value(actor: UserCtx, sql: string, args: unknown[]) {
  const rows = await t.asUser(actor, q => q<{ v: string }>(sql, args));
  return rows[0]!.v;
}
async function movements() {
  const rows = await t.asAdmin(q => q<{ n: number }>(
    'SELECT count(*)::int AS n FROM stock_movements WHERE company_id=$1', [co.co.companyId],
  ));
  return rows[0]!.n;
}

async function order(kind: Kind, qty = 10) {
  const receipt = kind === 'receipt';
  const actor = co.as(receipt ? 'achats' : 'ventes');
  const body = JSON.stringify([{ item_id: co.cat.wood, unit_id: co.cat.piece, qty, unit_price_centimes: 1000, vat_rate_bp: 2000 }]);
  const id = receipt
    ? await value(actor, 'SELECT app.create_purchase_order_once($1,$2,$3::jsonb,NULL,NULL) AS v', [randomUUID(), co.p.supplier, body])
    : await value(actor, 'SELECT app.create_sales_order($1,$2::jsonb) AS v', [co.p.customer, body]);
  if (receipt) await value(actor, 'SELECT app.send_purchase_order($1) AS v', [id]);
  const rows = await t.asAdmin(q => q<{ id: string }>(
    receipt ? 'SELECT id FROM purchase_order_lines WHERE purchase_order_id=$1' : 'SELECT id FROM sales_order_lines WHERE sales_order_id=$1', [id],
  ));
  const line = rows[0]!.id;
  const draft = (...parts: number[]) => {
    const lines = JSON.stringify(parts.map(q => ({
      item_id: co.cat.wood, unit_id: co.cat.piece, qty: q,
      ...(receipt ? { po_line_id: line } : { sales_order_line_id: line }),
    })));
    return receipt
      ? value(actor, 'SELECT app.draft_receipt($1,$2,NULL,NULL,$3::jsonb,$4) AS v', [randomUUID(), co.p.supplier, lines, id])
      : value(actor, 'SELECT app.create_delivery_note_once($1,$2,$3::jsonb,$4,NULL,$5) AS v', [randomUUID(), co.p.customer, lines, id, co.cat.warehouse]);
  };
  const allocated = (doc: string, who = actor) =>
    value(who, 'SELECT coalesce(sum(allocated),0)::numeric(14,3)::text AS v FROM app.draft_order_allocations($1,$2) WHERE document_id=$3', [kind,id,doc]);
  const set = (ids: string[], on: boolean, versions: number[], event: string = randomUUID(), who = actor) =>
    value(who, 'SELECT app.set_draft_allocation_once($1,$2,$3::uuid[],$4::integer[],$5) AS v', [event,kind,ids,versions,on]);
  const post = (doc: string) => value(co.as('owner'), receipt
    ? 'SELECT app.post_receipt_once($1,$2,false)::text AS v'
    : 'SELECT app.post_delivery_note_once($1,$2)::text AS v', [randomUUID(), doc]);
  return { id, line, draft, allocated, set, post };
}

it('rejects stale release and reclaim after editing quantities on the same PO through either draft path', async () => {
  const o = await order('receipt');
  const id = await o.draft(2);
  const lines = (qty: number) => JSON.stringify([{
    item_id: co.cat.wood, unit_id: co.cat.piece, po_line_id: o.line, qty,
  }]);
  const version = () => value(co.as('achats'),
    'SELECT allocation_version::text AS v FROM public.receipts WHERE id = $1', [id]);
  const before = await movements();
  expect(await version()).toBe('0');
  expect(await o.allocated(id)).toBe('2.000');
  await value(co.as('owner'), "SELECT app.update_receipt_draft($1,'{}',$2::jsonb) AS v", [id, lines(7)]);
  expect(await version()).toBe('1');
  await expect(o.set([id], false, [0])).rejects.toThrow('value_changed');
  expect(await o.allocated(id)).toBe('7.000');
  const sibling = await o.draft(1);
  await expect(o.set([sibling, id], false, [0, 0])).rejects.toThrow('value_changed');
  expect(await o.allocated(sibling)).toBe('1.000');
  expect(await o.allocated(id)).toBe('7.000');
  await o.set([id], false, [1]);
  const event = randomUUID();
  const edit = () => value(co.as('owner'),
    "SELECT app.update_receipt_draft_once($1,$2,'{}',$3::jsonb) AS v", [event, id, lines(4)]);
  await edit();
  await edit();
  expect(await version()).toBe('3');
  await expect(o.set([id], true, [2])).rejects.toThrow('value_changed');
  expect(await o.allocated(id)).toBe('0.000');
  await o.set([id], true, [3]);
  expect(await o.allocated(id)).toBe('4.000');
  expect(await movements()).toBe(before);
});

describe.each(['receipt', 'delivery'] as const)('%s order allocations', kind => {
  it('caps split lines, transfers the released share to a waiting draft and never moves stock on release', async () => {
    const o = await order(kind);
    const a = await o.draft(2, 4);
    const b = await o.draft(7);
    const before = await movements();
    expect(await o.allocated(a)).toBe('6.000');
    expect(await o.allocated(b)).toBe('4.000');
    const key = randomUUID();
    expect(await o.set([a], false, [0], key)).toBe(a);
    expect(await o.set([a], false, [0], key)).toBe(a);
    await expect(o.set([b], false, [0], key)).rejects.toThrow('invalid_event');
    expect(await o.allocated(a)).toBe('0.000');
    expect(await o.allocated(b)).toBe('7.000');
    await expect(o.set([a], true, [1])).rejects.toThrow('value_changed');
    await expect(o.post(a)).rejects.toThrow('invalid_transition');
    expect(await movements()).toBe(before);
    const log = await t.asAdmin(q => q<{ user_id: string; draft: string }>(
      `SELECT user_id, new_row->>'status' AS draft FROM audit_log WHERE company_id=$1 AND row_id=$2
         AND action='update' AND old_row->>'allocation_released'='false' AND new_row->>'allocation_released'='true'`, [co.co.companyId, a]));
    expect(log).toEqual([{ user_id: co.as(kind === 'receipt' ? 'achats' : 'ventes').userId, draft: 'draft' }]);
    await o.set([b], false, [0]);
    await o.set([a], true, [1]);
    expect(await o.allocated(a)).toBe('6.000');
    await expect(o.set([a], false, [0])).rejects.toThrow('value_changed');
    expect(await movements()).toBe(before);
  });

  it('restores full remaining capacity after release, keeps posted quantities and refuses posted mutations', async () => {
    const o = await order(kind);
    const first = await o.draft(3);
    await o.set([first], false, [0]);
    await o.set([first], true, [1]);
    expect(await o.post(first)).toMatch(/^\d+$/);
    expect(await o.allocated(first)).toBe('0.000');
    const second = await o.draft(9);
    expect(await o.allocated(second)).toBe('7.000');
    await expect(o.set([first], false, [2])).rejects.toThrow('value_changed');
  });

  it('checks role, tenant, event shape and all selected versions before committing the batch', async () => {
    const o = await order(kind);
    const x = await o.draft(2);
    const y = await o.draft(3);
    const other = foreign.as('owner');
    expect(await o.allocated(x, other)).toBe('0.000');
    await expect(o.set([x], false, [0], randomUUID(), other)).rejects.toThrow('not_found');
    await expect(o.set([x], false, [0], randomUUID(), co.as('worker'))).rejects.toThrow('forbidden_role');
    await expect(o.set([x, x], false, [0, 0])).rejects.toThrow('invalid_event');
    await expect(o.set([x, y], false, [0])).rejects.toThrow('invalid_event');
    await expect(o.set([x, y], false, [0, 1])).rejects.toThrow('value_changed');
    expect(await o.allocated(x)).toBe('2.000');
    expect(await o.allocated(y)).toBe('3.000');
    expect(await o.set([x, y], false, [0, 0])).toBe(x);
    expect(await o.allocated(x)).toBe('0.000');
    expect(await o.allocated(y)).toBe('0.000');
    await o.set([x, y], true, [1, 1]);
    expect(await o.allocated(x)).toBe('2.000');
    expect(await o.allocated(y)).toBe('3.000');
  });
});
