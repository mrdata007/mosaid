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
import { approveInvoiceText, createInvoice, postInvoice, seedInvoicing, serviceLine, type InvoicingCo } from './fixtures/invoicing.js';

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

describe('0107 deliberate permanent delete', () => {
  it('refused: no drive.manage, no confirm, open order, posted invoice, payment, unlinked; other company', async () => {
    const open = await order();
    const dOpen = await doc(c.as('owner'), 'Commande ouverte', ['sales_order', open]);
    const inv = await createInvoice(t, c.as('office'), c.p.customer, [serviceLine(1500)]);
    await approveInvoiceText(t, c, inv);
    await postInvoice(t, c.as('office'), inv);
    const dInv = await doc(c.as('owner'), 'Facture validée', ['invoice', inv]);
    const pay = await one<string>(c.as('owner'), `SELECT app.record_customer_payment($1, 'transfer', 100, '2026-01-02')::text AS v`, [c.p.customer]);
    const dPay = await doc(c.as('owner'), 'Paiement', ['payment', pay]);
    const dFree = await doc(c.as('owner'), 'Sans lien');
    const cancelled = await order();
    await cancelOrder(cancelled);
    const dCan = await doc(c.as('owner'), 'Annulée', ['sales_order', cancelled]);

    await expect(del(c.as('ventes'), dCan.doc)).rejects.toThrow(/forbidden_role/);
    await expect(del(c.as('owner'), dCan.doc, false)).rejects.toThrow(/invalid_event/);
    await expect(del(c.as('owner'), dCan.doc, null)).rejects.toThrow(/invalid_event/);
    for (const d of [dOpen, dInv, dPay, dFree]) await expect(del(c.as('owner'), d.doc)).rejects.toThrow(/document_linked/);
    await expect(del({ userId: B.userIds.owner, companyId: B.companyId }, dCan.doc)).rejects.toThrow(/not_found/);
    expect(await count('SELECT count(*)::int AS n FROM drive_documents WHERE id = ANY($1::uuid[])', [[dOpen.doc, dInv.doc, dPay.doc, dFree.doc, dCan.doc]])).toBe(5);
    // app_user alone still cannot delete a version, even with the switch set.
    await expect(
      t.asUser(c.as('owner'), async (q) => {
        await q(`SELECT set_config('app.drive_delete_doc', $1, true)`, [dCan.doc]);
        return q('DELETE FROM drive_document_versions WHERE document_id = $1', [dCan.doc]);
      }),
    ).rejects.toThrow(/permission denied/);
  });

  it('allowed for a cancelled order: rows gone, bytes queued, storage lowered, one log line without content', async () => {
    const o = await order();
    await cancelOrder(o);
    const d = await doc(c.as('owner'), 'Bon annulé confidentiel', ['sales_order', o], 3000);
    const used = Number((await admin<{ b: string }>('SELECT bytes_used::text AS b FROM company_storage WHERE company_id = $1', [c.co.companyId]))[0]!.b);
    await del(c.as('admin'), d.doc);
    expect(await count('SELECT count(*)::int AS n FROM drive_documents WHERE id = $1', [d.doc])).toBe(0);
    expect(await count('SELECT count(*)::int AS n FROM drive_document_versions WHERE document_id = $1', [d.doc])).toBe(0);
    expect(await count('SELECT count(*)::int AS n FROM files WHERE id = $1', [d.file])).toBe(0);
    expect(await admin('SELECT reason FROM drive_purge_queue WHERE file_id = $1', [d.file])).toEqual([{ reason: 'deleted' }]);
    expect(Number((await admin<{ b: string }>('SELECT bytes_used::text AS b FROM company_storage WHERE company_id = $1', [c.co.companyId]))[0]!.b)).toBe(used - 3000);
    const log = await admin<{ user_id: string; action: string; detail: Record<string, unknown> }>(
      'SELECT user_id::text, action, detail FROM drive_events WHERE document_id = $1 ORDER BY seq DESC LIMIT 1',
      [d.doc],
    );
    expect(log).toEqual([{ user_id: c.co.userIds.admin, action: 'purge', detail: { by: 'permanent_delete', files: 1, linked_type: 'sales_order' } }]);
    expect(JSON.stringify(log)).not.toContain('confidentiel');
  });
});
