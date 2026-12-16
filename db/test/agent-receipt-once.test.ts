import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { createTestDb, type TestDb, type UserCtx } from '../src/testing.js';
import { seedInvoicing, type InvoicingCo } from './fixtures/invoicing.js';

let db: TestDb;
let local: InvoicingCo;
let other: InvoicingCo;
beforeAll(async () => {
  db = await createTestDb();
  local = await seedInvoicing(db, 'Synthetic receipt');
  other = await seedInvoicing(db, 'Separate company');
  await db.asAdmin(q => q(`UPDATE items SET item_type='stockable', active=true, tracks_batches=false
    WHERE company_id=$1 AND id IN ($2,$3)`, [local.co.companyId, local.cat.wood, local.cat.screw]));
}, 600_000);
afterAll(async () => { await db?.db.close(); });

async function id(actor: UserCtx, sql: string, args: unknown[]) {
  const [result] = await db.asUser(actor, q => q<{ id: string }>(sql, args));
  return result!.id;
}

async function order(sent = true) {
  const { cat, p } = local;
  const actor = local.as('achats');
  const po = await id(actor, 'SELECT app.create_purchase_order_once($1,$2,$3::jsonb,NULL,NULL) AS id', [
    randomUUID(), p.supplier, JSON.stringify([
      { item_id: cat.wood, unit_id: cat.piece, qty: 4, unit_price_centimes: 1200, vat_rate_bp: 2000 },
      { item_id: cat.screw, unit_id: cat.box, qty: 1, unit_price_centimes: 6000, vat_rate_bp: 2000 },
    ]),
  ]);
  if (sent) await db.asUser(actor, q => q('SELECT app.send_purchase_order($1)', [po]));
  const [wood, screws] = await db.asAdmin(q => q<{ id: string }>(
    'SELECT id FROM purchase_order_lines WHERE purchase_order_id=$1 ORDER BY position', [po]));
  // The catalogue defines one box as 100 pieces. The guarded path uses base units.
  const lines = [
    { item_id: cat.wood, unit_id: cat.piece, qty: 4, po_line_id: wood!.id },
    { item_id: cat.screw, unit_id: cat.piece, qty: 100, po_line_id: screws!.id },
  ];
  const today = await id(actor, 'SELECT app.today()::text AS id', []);
  const event = randomUUID();
  const draft = (opts: {
    as?: UserCtx; event?: string; supplier?: string; photo?: string; lines?: object[]; location?: string | null; day?: string | null;
  } = {}) => id(opts.as ?? actor, 'SELECT app.draft_receipt_once($1,$2,$3,$4::jsonb,$5,$6,$7) AS id', [
    opts.event ?? event, opts.supplier ?? p.supplier, opts.photo ?? null, JSON.stringify(opts.lines ?? lines), po,
    opts.location === undefined ? cat.warehouse : opts.location, opts.day === undefined ? today : opts.day,
  ]);
  const receipts = () => db.asAdmin(q => q(
    `SELECT id, status, number, posted_by, drafted_by, supplier_id, location_id, receipt_date::text, needs_check
     FROM receipts WHERE purchase_order_id=$1 ORDER BY drafted_at`, [po]));
  return { po, actor, today, event, lines, draft, receipts };
}

it('drafts exactly the open base quantities after a partial receipt and replays without another stock movement', async () => {
  const { po, actor, today, lines, draft, receipts } = await order();
  const first = await id(local.as('magasin'), 'SELECT app.draft_receipt($1,$2,NULL,NULL,$3::jsonb,$4) AS id', [
    randomUUID(), local.p.supplier, JSON.stringify([{ ...lines[0], qty: 1 }]), po,
  ]);
  await db.asUser(local.as('admin'), q => q('SELECT app.post_receipt($1)', [first]));
  const movements = () => db.asAdmin(q => q('SELECT id FROM stock_movements WHERE company_id=$1 ORDER BY seq', [local.co.companyId]));
  const before = await movements();
  await expect(draft()).rejects.toThrow('value_changed');
  const remaining = [{ ...lines[0]!, qty: 3 }, lines[1]!];
  const created = await draft({ lines: remaining });
  const snapshot = await receipts();
  expect(snapshot).toEqual([
    expect.objectContaining({ id: first, status: 'posted' }),
    { id: created, status: 'draft', number: null, posted_by: null, drafted_by: actor.userId,
      supplier_id: local.p.supplier, location_id: local.cat.warehouse, receipt_date: today, needs_check: false },
  ]);
  expect(await db.asAdmin(q => q(`SELECT item_id, unit_id, qty::int, qty_base::int, po_line_id,
    line_total_centimes, vat_centimes, stock_movement_id FROM receipt_lines WHERE receipt_id=$1 ORDER BY position`, [created])))
    .toEqual(remaining.map(line => ({ ...line, qty_base: line.qty, line_total_centimes: null, vat_centimes: null, stock_movement_id: null })));
  await db.db.exec(readFileSync(new URL('../migrations/1550_agent_receipt_draft_once.sql', import.meta.url), 'utf8'));
  expect(await draft({ lines: remaining })).toBe(created);
  await expect(draft({ event: randomUUID(), lines: remaining })).rejects.toThrow('value_changed');
  expect(await receipts()).toEqual(snapshot);
  expect(await movements()).toEqual(before);
});

it('binds a guarded event to the original actor and payload', async () => {
  const { draft, lines, receipts } = await order();
  const created = await draft();
  const snapshot = await receipts();
  await expect(draft({ as: local.as('owner') })).rejects.toThrow('invalid_event');
  await expect(draft({ lines: [{ ...lines[0], qty: 3 }, lines[1]!] })).rejects.toThrow('invalid_event');
  expect(await draft()).toBe(created);
  expect(await receipts()).toEqual(snapshot);
});

it('keeps the legacy five-argument replay separate from a guarded event', async () => {
  const { po, actor, event, lines, draft, receipts } = await order();
  const args = [event, local.p.supplier, JSON.stringify(lines), po];
  const legacy = await id(actor, 'SELECT app.draft_receipt($1,$2,NULL,NULL,$3::jsonb,$4) AS id', args);
  expect(await id(actor, 'SELECT app.draft_receipt_once($1,$2,NULL,$3::jsonb,$4) AS id', args)).toBe(legacy);
  await expect(draft()).rejects.toThrow('invalid_event');
  await expect(draft({ event: randomUUID() })).rejects.toThrow('value_changed');
  expect(await receipts()).toEqual([expect.objectContaining({ id: legacy, status: 'draft' })]);
});

it('rejects omitted, reordered, substituted or priced lines and stale or incomplete guards', async () => {
  const { lines, draft, receipts } = await order();
  const [a, b] = [lines[0]!, lines[1]!];
  for (const changed of [[a], [b, a], [a, a], [a, { ...b, qty: 1, unit_id: local.cat.box }], [{ ...a, item_id: b.item_id }, b]]) {
    await expect(draft({ lines: changed })).rejects.toThrow('value_changed');
  }
  for (const extra of [{ line_total_centimes: 100, vat_centimes: 0 }, { unit_price_centimes: 100 }, { description: 'extra' }]) {
    await expect(draft({ lines: [{ ...a, ...extra }, b] })).rejects.toThrow('invalid_event');
  }
  await expect(draft({ photo: 'test/photo.jpg' })).rejects.toThrow('invalid_event');
  await expect(draft({ location: null })).rejects.toThrow('invalid_event');
  await expect(draft({ day: null })).rejects.toThrow('invalid_event');
  await expect(draft({ location: local.cat.vehicle })).rejects.toThrow('value_changed');
  await expect(draft({ day: '2000-01-01' })).rejects.toThrow('value_changed');
  expect(await receipts()).toEqual([]);
});

it('requires a sent order, sufficient permissions and the same company', async () => {
  const unsent = await order(false);
  await expect(unsent.draft()).rejects.toThrow('value_changed');
  expect(await unsent.receipts()).toEqual([]);
  const { draft, receipts } = await order();
  await expect(draft({ as: local.as('magasin') })).rejects.toThrow('forbidden_role');
  await expect(draft({ as: other.as('owner'), supplier: other.p.supplier, location: other.cat.warehouse })).rejects.toThrow('not_found');
  expect(await receipts()).toEqual([]);
});
