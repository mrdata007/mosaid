// 0107 (REVIEW STOP: permanent deletion; Ali 2026-11-18: "keep the cancelled ones too and show it as
// cancelled, only they can choose if they want it deleted or not"):
//   - the keep rule now holds cancelled records: the bin purge never removes a document of a
//     cancelled sales order (even one put in the bin before it was linked)
//   - app.drive_linked_state: draft / active / cancelled / missing / NULL
//   - app.drive_delete_permanently: drive.manage, confirm, only a cancelled record of a deletable
//     type (an open order, a posted invoice, a payment, an unlinked document -> document_linked);
//     rows gone, bytes queued ('deleted'), storage lowered, one log line without content; company
//     wall; app_user still cannot delete a version by itself
import { createHash, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedCompany, type SeededCompany } from '../src/seed.js';
import { createTestDb, type TestDb, type UserCtx } from '../src/testing.js';
import { approveInvoiceText, chairLine, createInvoice, postInvoice, seedInvoicing, serviceLine, type InvoicingCo } from './fixtures/invoicing.js';

let t: TestDb;
let c: InvoicingCo;
let B: SeededCompany;
let folder = '';

const DAY = 86_400_000;
const sha = (s: string) => createHash('sha256').update(s).digest('hex');
const admin = <T extends Record<string, unknown>>(sql: string, params: unknown[] = []) => t.asAdmin((q) => q<T>(sql, params));
async function one<T>(ctx: UserCtx, sql: string, params: unknown[] = []): Promise<T> {
  return (await t.asUser(ctx, (q) => q<{ v: T }>(sql, params)))[0]!.v;
}
const count = async (sql: string, params: unknown[] = []) => (await admin<{ n: number }>(sql, params))[0]!.n;
async function doc(ctx: UserCtx, name: string, link: [string, string] | null = null, bytes = 1000): Promise<{ doc: string; file: string }> {
  const file = randomUUID();
  const key = await one<string>(ctx, 'SELECT key_id::text AS v FROM app.drive_upload_key(gen_random_uuid(), $1)', [`k1:${'A'.repeat(80)}`]);
  await one(ctx, `SELECT app.register_file($1, 'drive', 'application/pdf', $2, $3, 'aesgcm-v1', $4)::text AS v`, [file, bytes, sha(file), key]);
  const id = await one<string>(ctx, 'SELECT app.drive_create_document_once($1, $2, $3, $4, $5, $6, NULL, NULL, NULL)::text AS v', [
    randomUUID(),
    folder,
    name,
    file,
    link?.[0] ?? null,
    link?.[1] ?? null,
  ]);
  return { doc: id, file };
}
const order = () =>
  one<string>(c.as('owner'), 'SELECT app.create_sales_order($1, $2::jsonb)::text AS v', [c.p.customer, JSON.stringify([serviceLine(1000)])]);
const cancelOrder = (o: string) => t.asUser(c.as('owner'), (q) => q('SELECT app.cancel_sales_order($1)', [o]));
const state = (type: string, id: string) =>
  one<string | null>(c.as('owner'), 'SELECT app.drive_linked_state(app.current_company_id(), $1::app.chatter_record_type, $2) AS v', [type, id]);
const del = (ctx: UserCtx, d: string, confirm: boolean | null = true) =>
  t.asUser(ctx, (q) => q('SELECT app.drive_delete_permanently($1, $2)', [d, confirm]));
const purge = (at: Date) =>
  admin<{ document_id: string | null }>('SELECT document_id::text FROM app.purge_drive(false, $1::timestamptz)', [at.toISOString()]);

beforeAll(async () => {
  t = await createTestDb();
  c = await seedInvoicing(t, 'Annulés');
  B = await seedCompany(t, 'Annulés B');
  folder = (await admin<{ id: string }>(`SELECT id::text FROM drive_folders WHERE company_id = $1 AND system_key = 'ventes'`, [c.co.companyId]))[0]!.id;
});

afterAll(async () => {
  await t.db.close();
});

describe('0107 cancelled records are kept and shown', () => {
  it('linked state: active, cancelled, draft, missing, none', async () => {
    const o = await order();
    expect(await state('sales_order', o)).toBe('active');
    await cancelOrder(o);
    expect(await state('sales_order', o)).toBe('cancelled');
    const q = await one<string>(c.as('owner'), 'SELECT app.create_quote($1, $2::jsonb)::text AS v', [c.p.customer, JSON.stringify([serviceLine(500)])]);
    expect(await state('quote', q)).toBe('draft');
    expect(await state('invoice', randomUUID())).toBe('missing');
    expect(await one(c.as('owner'), 'SELECT app.drive_linked_state(app.current_company_id(), NULL, NULL) AS v')).toBeNull();
    // Another company's id never says anything.
    expect(await one(c.as('owner'), `SELECT app.drive_linked_state($1, 'sales_order', $2) AS v`, [B.companyId, o])).toBeNull();
  });

  it('a document of a cancelled order cannot go to the bin, and the purge never removes one already there', async () => {
    const o = await order();
    await cancelOrder(o);
    const kept = await doc(c.as('owner'), 'Commande annulée', ['sales_order', o]);
    await expect(t.asUser(c.as('owner'), (q) => q('SELECT app.drive_trash_document($1)', [kept.doc]))).rejects.toThrow(/document_linked/);
    // In the bin before it was linked (old data): the purge re-checks and keeps it.
    const binned = await doc(c.as('owner'), 'Déjà en corbeille');
    await t.asUser(c.as('owner'), (q) => q('SELECT app.drive_trash_document($1)', [binned.doc]));
    await admin(`UPDATE drive_documents SET linked_type = 'sales_order', linked_id = $2 WHERE id = $1`, [binned.doc, o]);
    const gone = (await purge(new Date(Date.now() + 40 * DAY))).map((r) => r.document_id);
    expect(gone).not.toContain(binned.doc);
    expect(gone).not.toContain(kept.doc);
    expect(await count('SELECT count(*)::int AS n FROM drive_document_versions WHERE document_id = ANY($1::uuid[])', [[binned.doc, kept.doc]])).toBe(2);
  });
});

// Records cancelled from their draft vs posted / confirmed then cancelled, per type (QA: 10-year keeping).
const deletable = (type: string, id: string) =>
  one<boolean>(c.as('owner'), 'SELECT app.drive_doc_deletable(app.current_company_id(), $1::app.chatter_record_type, $2) AS v', [type, id]);
const draftInvoice = () => createInvoice(t, c.as('office'), c.p.customer, [serviceLine(1500)]);
const po = () =>
  one<string>(c.as('achats'), 'SELECT app.create_purchase_order($1, $2::jsonb, NULL)::text AS v', [
    c.p.supplier,
    JSON.stringify([{ item_id: c.cat.wood, unit_id: c.cat.piece, qty: 1, unit_price_centimes: 500, vat_rate_bp: 2000 }]),
  ]);
/** A draft receipt; on a sent order's line when given (its price comes from the order line). */
const receipt = (order: string | null = null, poLine: string | null = null) =>
  one<string>(c.as('magasin'), 'SELECT app.draft_receipt($1, $2, $3, NULL, $4::jsonb, $5)::text AS v', [
    randomUUID(),
    c.p.supplier,
    `test/bl-${randomUUID()}.jpg`,
    JSON.stringify([{ item_id: c.cat.wood, unit_id: c.cat.piece, qty: 1, ...(poLine ? { po_line_id: poLine } : {}) }]),
    order,
  ]);
/** A draft delivery note of one chair, on a confirmed order of two chairs. */
const deliveryNote = async () => {
  const o = await one<string>(c.as('ventes'), 'SELECT app.create_sales_order($1, $2::jsonb)::text AS v', [
    c.p.customer,
    JSON.stringify([chairLine(c, 2, 40000)]),
  ]);
  return one<string>(c.as('ventes'), 'SELECT app.create_delivery_note($1, $2::jsonb, $3, NULL, $4)::text AS v', [
    c.p.customer,
    JSON.stringify([{ item_id: c.chair, qty: 1 }]),
    o,
    c.cat.warehouse,
  ]);
};
const expense = (fields: object = { total_centimes: 24000, vat_centimes: 4000 }) =>
  one<string>(c.as('owner'), `SELECT app.propose_expense($1, 'test/t.jpg', NULL, $2::jsonb)::text AS v`, [randomUUID(), JSON.stringify(fields)]);
const run = (sql: string, params: unknown[], role: 'owner' | 'admin' | 'ventes' | 'achats' | 'finance' = 'admin') => t.asUser(c.as(role), (q) => q(sql, params));

describe('0107 deliberate permanent delete: only a record cancelled from its draft', () => {
  it('per type: cancelled from draft -> deletable; posted / confirmed then cancelled -> kept', async () => {
    await admin(`SELECT app.post_stock_movement_once(NULL, $1, $2, NULL, 'opening', 20, 760000, 'test', NULL)`, [c.chair, c.cat.warehouse]).catch(async () =>
      t.asUser(c.as('admin'), (q) => q(`SELECT app.post_stock_movement_once(NULL, $1, $2, NULL, 'opening', 20, 760000, 'test', NULL)`, [c.chair, c.cat.warehouse])),
    );
    const got: Record<string, [boolean, boolean]> = {};
    // invoice: a draft cancelled; a posted one cannot be cancelled at all (credit note) -> kept.
    const i1 = await draftInvoice();
    await run('SELECT app.cancel_draft_invoice($1)', [i1], 'owner');
    const i2 = await draftInvoice();
    await approveInvoiceText(t, c, i2);
    await postInvoice(t, c.as('office'), i2);
    got.invoice = [await deletable('invoice', i1), await deletable('invoice', i2)];
    // purchase order: draft cancelled vs sent (numbered) then cancelled.
    const p1 = await po();
    await run('SELECT app.cancel_purchase_order($1)', [p1], 'achats');
    const p2 = await po();
    await run('SELECT app.send_purchase_order($1)', [p2], 'achats');
    await run('SELECT app.cancel_purchase_order($1)', [p2], 'achats');
    got.purchase_order = [await deletable('purchase_order', p1), await deletable('purchase_order', p2)];
    // receipt: draft cancelled vs posted then cancelled.
    const r1 = await receipt();
    await run(`SELECT app.cancel_receipt_once(gen_random_uuid(), $1, 'erreur')`, [r1]);
    const p3 = await po();
    await run('SELECT app.send_purchase_order($1)', [p3], 'achats');
    const p3Line = (await admin<{ id: string }>('SELECT id::text FROM purchase_order_lines WHERE purchase_order_id = $1', [p3]))[0]!.id;
    const r2 = await receipt(p3, p3Line);
    await run('SELECT app.post_receipt($1)', [r2]);
    await run(`SELECT app.cancel_receipt_once(gen_random_uuid(), $1, 'erreur')`, [r2]);
    got.receipt = [await deletable('receipt', r1), await deletable('receipt', r2)];
    // delivery note: draft cancelled vs posted then cancelled.
    const d1 = await deliveryNote();
    await run(`SELECT app.cancel_delivery_note_once(NULL, $1, 'erreur')`, [d1], 'ventes');
    const d2 = await deliveryNote();
    await run('SELECT app.post_delivery_note($1)', [d2], 'ventes');
    await run(`SELECT app.cancel_delivery_note_once(NULL, $1, 'erreur')`, [d2], 'ventes');
    got.delivery_note = [await deletable('delivery_note', d1), await deletable('delivery_note', d2)];
    // expense: rejected (never confirmed) vs confirmed then cancelled.
    const e1 = await expense();
    await run('SELECT app.reject_expense($1)', [e1]);
    const e2 = await expense();
    await run(`SELECT app.confirm_expense($1, '{"expense_date": "2025-03-12", "paid_from": "bank"}'::jsonb)`, [e2], 'finance');
    await run(`SELECT app.cancel_expense($1, 'doublon')`, [e2], 'finance');
    got.expense = [await deletable('expense', e1), await deletable('expense', e2)];
    // sales order: born confirmed (numbered) -> never.
    const o = await order();
    await cancelOrder(o);
    got.sales_order = [false, await deletable('sales_order', o)];
    expect(got).toEqual({
      invoice: [true, false],
      purchase_order: [true, false],
      receipt: [true, false],
      delivery_note: [true, false],
      expense: [true, false],
      sales_order: [false, false],
    });
    // The keep rule holds every one of them out of the purge; the delete follows `deletable`.
    for (const [type, ok, kept] of [
      ['receipt', r1, r2],
      ['delivery_note', d1, d2],
      ['purchase_order', p1, p2],
      ['expense', e1, e2],
      ['invoice', i1, i2],
    ] as const) {
      const yes = await doc(c.as('owner'), `${type} brouillon annulé`, [type, ok]);
      const no = await doc(c.as('owner'), `${type} validé puis annulé`, [type, kept]);
      await expect(del(c.as('owner'), no.doc), type).rejects.toThrow(/document_linked/);
      await del(c.as('owner'), yes.doc);
      expect(await count('SELECT count(*)::int AS n FROM drive_documents WHERE id = ANY($1::uuid[])', [[yes.doc, no.doc]]), type).toBe(1);
    }
  });

  it('refused: no drive.manage, no confirm, open order, cancelled order, posted invoice, payment, unlinked; other company', async () => {
    const open = await order();
    const dOpen = await doc(c.as('owner'), 'Commande ouverte', ['sales_order', open]);
    const inv = await draftInvoice();
    await approveInvoiceText(t, c, inv);
    await postInvoice(t, c.as('office'), inv);
    const dInv = await doc(c.as('owner'), 'Facture validée', ['invoice', inv]);
    const pay = await one<string>(c.as('owner'), `SELECT app.record_customer_payment($1, 'transfer', 100, '2026-01-02')::text AS v`, [c.p.customer]);
    const dPay = await doc(c.as('owner'), 'Paiement', ['payment', pay]);
    const dFree = await doc(c.as('owner'), 'Sans lien');
    const cancelledOrder = await order();
    await cancelOrder(cancelledOrder);
    const dOrder = await doc(c.as('owner'), 'Commande annulée', ['sales_order', cancelledOrder]);
    const draftCancelled = await draftInvoice();
    await run('SELECT app.cancel_draft_invoice($1)', [draftCancelled], 'owner');
    const dCan = await doc(c.as('owner'), 'Brouillon annulé', ['invoice', draftCancelled]);

    await expect(del(c.as('ventes'), dCan.doc)).rejects.toThrow(/forbidden_role/);
    await expect(del(c.as('owner'), dCan.doc, false)).rejects.toThrow(/invalid_event/);
    await expect(del(c.as('owner'), dCan.doc, null)).rejects.toThrow(/invalid_event/);
    for (const d of [dOpen, dOrder, dInv, dPay, dFree]) await expect(del(c.as('owner'), d.doc)).rejects.toThrow(/document_linked/);
    await expect(del({ userId: B.userIds.owner, companyId: B.companyId }, dCan.doc)).rejects.toThrow(/not_found/);
    expect(await count('SELECT count(*)::int AS n FROM drive_documents WHERE id = ANY($1::uuid[])', [[dOpen.doc, dOrder.doc, dInv.doc, dPay.doc, dFree.doc, dCan.doc]])).toBe(6);
    // app_user alone still cannot delete a version, even with the switch set.
    await expect(
      t.asUser(c.as('owner'), async (q) => {
        await q(`SELECT set_config('app.drive_delete_doc', $1, true)`, [dCan.doc]);
        return q('DELETE FROM drive_document_versions WHERE document_id = $1', [dCan.doc]);
      }),
    ).rejects.toThrow(/permission denied/);
  });

  it('allowed: rows gone, bytes queued, storage lowered, one log line without content; same event again = ok', async () => {
    const inv = await draftInvoice();
    await run('SELECT app.cancel_draft_invoice($1)', [inv], 'owner');
    const d = await doc(c.as('owner'), 'Brouillon annulé confidentiel', ['invoice', inv], 3000);
    const used = Number((await admin<{ b: string }>('SELECT bytes_used::text AS b FROM company_storage WHERE company_id = $1', [c.co.companyId]))[0]!.b);
    const ev = randomUUID();
    await t.asUser(c.as('admin'), (q) => q('SELECT app.drive_delete_permanently($1, true, $2)', [d.doc, ev]));
    // The same event again (a lost answer, "Réessayer"): ok, nothing more; another document with it -> invalid_event.
    await t.asUser(c.as('admin'), (q) => q('SELECT app.drive_delete_permanently($1, true, $2)', [d.doc, ev]));
    await expect(t.asUser(c.as('admin'), (q) => q('SELECT app.drive_delete_permanently($1, true, $2)', [randomUUID(), ev]))).rejects.toThrow(/invalid_event/);
    expect(await count('SELECT count(*)::int AS n FROM drive_documents WHERE id = $1', [d.doc])).toBe(0);
    expect(await count('SELECT count(*)::int AS n FROM drive_document_versions WHERE document_id = $1', [d.doc])).toBe(0);
    expect(await count('SELECT count(*)::int AS n FROM files WHERE id = $1', [d.file])).toBe(0);
    expect(await admin('SELECT reason FROM drive_purge_queue WHERE file_id = $1', [d.file])).toEqual([{ reason: 'deleted' }]);
    expect(Number((await admin<{ b: string }>('SELECT bytes_used::text AS b FROM company_storage WHERE company_id = $1', [c.co.companyId]))[0]!.b)).toBe(used - 3000);
    const log = await admin<{ user_id: string; action: string; detail: Record<string, unknown> }>(
      'SELECT user_id::text, action, detail FROM drive_events WHERE document_id = $1 ORDER BY seq DESC',
      [d.doc],
    );
    expect(log[0]).toEqual({ user_id: c.co.userIds.admin, action: 'purge', detail: { by: 'permanent_delete', files: 1, linked_type: 'invoice' } });
    expect(log.filter((l) => l.action === 'purge')).toHaveLength(1);
    expect(JSON.stringify(log)).not.toContain('confidentiel');
  });

  it('0242 unlinked trashed document can be permanently deleted; non-trashed unlinked & kept records stay refused (T11-001)', async () => {
    expect(await one<boolean>(c.as('owner'), 'SELECT app.drive_doc_deletable(app.current_company_id(), NULL, NULL) AS v')).toBe(true);
    // Another company's id still returns false.
    expect(await one<boolean>(c.as('owner'), 'SELECT app.drive_doc_deletable($1, NULL, NULL) AS v', [B.companyId])).toBe(false);

    const d = await doc(c.as('owner'), 'Fichier corbeille sans lien', null, 2500);
    // Not trashed yet -> still refused.
    await expect(del(c.as('owner'), d.doc)).rejects.toThrow(/document_linked/);

    // Move to bin, then permanently delete.
    await t.asUser(c.as('owner'), (q) => q('SELECT app.drive_trash_document($1)', [d.doc]));
    const used = Number((await admin<{ b: string }>('SELECT bytes_used::text AS b FROM company_storage WHERE company_id = $1', [c.co.companyId]))[0]!.b);
    const ev = randomUUID();
    await t.asUser(c.as('owner'), (q) => q('SELECT app.drive_delete_permanently($1, true, $2)', [d.doc, ev]));
    // Replay with same event id -> ok.
    await t.asUser(c.as('owner'), (q) => q('SELECT app.drive_delete_permanently($1, true, $2)', [d.doc, ev]));

    expect(await count('SELECT count(*)::int AS n FROM drive_documents WHERE id = $1', [d.doc])).toBe(0);
    expect(await count('SELECT count(*)::int AS n FROM drive_document_versions WHERE document_id = $1', [d.doc])).toBe(0);
    expect(await count('SELECT count(*)::int AS n FROM files WHERE id = $1', [d.file])).toBe(0);
    expect(await admin('SELECT reason FROM drive_purge_queue WHERE file_id = $1', [d.file])).toEqual([{ reason: 'deleted' }]);
    expect(Number((await admin<{ b: string }>('SELECT bytes_used::text AS b FROM company_storage WHERE company_id = $1', [c.co.companyId]))[0]!.b)).toBe(used - 2500);
    const log = await admin<{ user_id: string; action: string; detail: Record<string, unknown> }>(
      'SELECT user_id::text, action, detail FROM drive_events WHERE document_id = $1 ORDER BY seq DESC',
      [d.doc],
    );
    expect(log[0]).toEqual({ user_id: c.co.userIds.owner, action: 'purge', detail: { by: 'permanent_delete', files: 1, linked_type: null } });

    // 10-year kept accounting record (posted invoice) is still refused.
    const inv = await draftInvoice();
    await approveInvoiceText(t, c, inv);
    await postInvoice(t, c.as('office'), inv);
    const dKept = await doc(c.as('owner'), 'Facture comptabilisée', ['invoice', inv]);
    await expect(del(c.as('owner'), dKept.doc)).rejects.toThrow(/document_linked/);
  });

  it('1617 (#117): a lock holds against the permanent delete; a document in the bin cannot be locked but an old one can be unlocked', async () => {
    const lock = (d: string, on: boolean) => t.asUser(c.as('owner'), (q) => q('SELECT app.drive_lock_document($1, $2)', [d, on]));
    const rows = (d: string) => count('SELECT count(*)::int AS n FROM drive_documents WHERE id = $1', [d]);
    // A document of a cancelled draft is deletable without passing by the bin: the lock must hold here.
    const inv = await draftInvoice();
    await run('SELECT app.cancel_draft_invoice($1)', [inv], 'owner');
    const linked = await doc(c.as('owner'), 'Brouillon verrouillé', ['invoice', inv]);
    await lock(linked.doc, true);
    await expect(del(c.as('owner'), linked.doc)).rejects.toThrow(/invalid_transition/);
    expect(await rows(linked.doc)).toBe(1);
    await lock(linked.doc, false);
    await del(c.as('owner'), linked.doc);
    expect(await rows(linked.doc)).toBe(0);

    const binned = await doc(c.as('owner'), 'En corbeille');
    await t.asUser(c.as('owner'), (q) => q('SELECT app.drive_trash_document($1)', [binned.doc]));
    await expect(lock(binned.doc, true)).rejects.toThrow(/invalid_transition/);
    // Locked in the bin before 1617.
    await admin('UPDATE drive_documents SET locked = true WHERE id = $1', [binned.doc]);
    await expect(del(c.as('owner'), binned.doc)).rejects.toThrow(/invalid_transition/);
    await lock(binned.doc, false);
    await del(c.as('owner'), binned.doc);
    expect(await rows(binned.doc)).toBe(0);
  });
});
