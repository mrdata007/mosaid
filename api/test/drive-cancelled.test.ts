// 0107 through the API: drive_documents.list / get / drive.record_documents carry linkedRecordState
// ('cancelled' for a cancelled order); drive_documents.delete_permanently needs a fresh PIN (401
// pin_required), drive.manage (403), confirmPermanent: true (400 invalid_input otherwise), a
// cancelled record (409 document_linked otherwise); a read-only company (plan gate) is refused
// (403 account_read_only) and keeps the document.
import { createHash, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Role } from '../../db/src/seed.js';
import { createTestDb, type TestDb, type UserCtx } from '../../db/src/testing.js';
import { seedInvoicing, serviceLine, type InvoicingCo } from '../../db/test/fixtures/invoicing.js';
import type { DbPool } from '../src/db.js';
import type { Session, SessionResolver } from '../src/executor.js';
import { buildServer } from '../src/server.js';
import { bearer, poolFor, testConfig, mirrorSessions } from './helpers.js';

let t: TestDb;
let A: InvoicingCo;
let R: InvoicingCo;
let pool: DbPool;
let app: ReturnType<typeof buildServer>;

const contexts = new Map<string, { s: Omit<Session, 'pinVerifiedAt'>; fresh: boolean }>();
const sessions: SessionResolver = async (_c, token) => {
  const c = contexts.get(token);
  return c ? { ...c.s, pinVerifiedAt: new Date(Date.now() - (c.fresh ? 0 : 61 * 60_000)) } : null;
};
const tok = (co: InvoicingCo, role: Role, fresh = true) => {
  const k = `${co.co.companyId}.${role}.${fresh}`;
  contexts.set(k, { s: { userId: co.co.userIds[role], companyId: co.co.companyId, deviceId: co.co.deviceId, isShop: false }, fresh });
  return k;
};
async function call(name: string, token: string, payload: object) {
  const res = await app.inject({ method: 'POST', url: `/v1/op/${name}`, headers: bearer(token), payload });
  return { status: res.statusCode, body: res.json() as { data?: unknown; code?: string } };
}
const sha = (s: string) => createHash('sha256').update(s).digest('hex');
async function one<T>(ctx: UserCtx, sql: string, params: unknown[] = []): Promise<T> {
  return (await t.asUser(ctx, (q) => q<{ v: T }>(sql, params)))[0]!.v;
}
async function linkedDoc(co: InvoicingCo, name: string, type: string, id: string): Promise<string> {
  const owner = co.as('owner');
  const folder = (await t.asAdmin((q) => q<{ id: string }>(`SELECT id::text FROM drive_folders WHERE company_id = $1 AND system_key = 'ventes'`, [co.co.companyId])))[0]!.id;
  const file = randomUUID();
  const key = await one<string>(owner, 'SELECT key_id::text AS v FROM app.drive_upload_key(gen_random_uuid(), $1)', [`k1:${'A'.repeat(80)}`]);
  await one(owner, `SELECT app.register_file($1, 'drive', 'application/pdf', 100, $2, 'aesgcm-v1', $3)::text AS v`, [file, sha(file), key]);
  return one<string>(owner, `SELECT app.drive_create_document_once($1, $2, $3, $4, $5, $6, NULL, NULL, NULL)::text AS v`, [
    randomUUID(),
    folder,
    name,
    file,
    type,
    id,
  ]);
}
/** A sales order (born confirmed), cancelled or not, and a document linked to it: never deletable. */
async function cancelledOrderDoc(co: InvoicingCo, name: string, cancel = true): Promise<{ order: string; doc: string }> {
  const owner = co.as('owner');
  const order = await one<string>(owner, 'SELECT app.create_sales_order($1, $2::jsonb)::text AS v', [co.p.customer, JSON.stringify([serviceLine(1000)])]);
  if (cancel) await t.asUser(owner, (q) => q('SELECT app.cancel_sales_order($1)', [order]));
  return { order, doc: await linkedDoc(co, name, 'sales_order', order) };
}
/** A draft invoice cancelled (never posted) and a document linked to it: deletable. */
async function draftCancelledInvoiceDoc(co: InvoicingCo, name: string): Promise<string> {
  const inv = await one<string>(co.as('office'), 'SELECT app.create_invoice($1, $2::jsonb)::text AS v', [co.p.customer, JSON.stringify([serviceLine(1000)])]);
  await t.asUser(co.as('owner'), (q) => q('SELECT app.cancel_draft_invoice($1)', [inv]));
  return linkedDoc(co, name, 'invoice', inv);
}

beforeAll(async () => {
  t = await createTestDb();
  A = await seedInvoicing(t, 'Annulés API');
  R = await seedInvoicing(t, 'Annulés lecture seule');
  pool = poolFor(t, 4);
  app = buildServer({ db: pool, config: testConfig(), sessions: mirrorSessions(sessions) });
  await app.ready();
});
afterAll(async () => {
  await app.close();
  await pool.end();
  await t.db.close();
});

describe('0107 cancelled documents through the API', () => {
  it('reads carry linkedRecordState and deletable (cancelled order: kept; draft invoice cancelled: deletable)', async () => {
    const { order, doc } = await cancelledOrderDoc(A, 'Commande annulée');
    const got = await call('drive_documents.get', tok(A, 'ventes'), { id: doc });
    expect(got.status).toBe(200);
    expect(got.body.data).toMatchObject({ id: doc, linkedType: 'sales_order', linkedRecordState: 'cancelled', deletable: false });
    const inv = await draftCancelledInvoiceDoc(A, 'Brouillon annulé');
    expect((await call('drive_documents.get', tok(A, 'owner'), { id: inv })).body.data).toMatchObject({ linkedRecordState: 'cancelled', deletable: true });
    const list = await call('drive_documents.list', tok(A, 'ventes'), {});
    expect((list.body.data as { rows: { id: string; linkedRecordState: string | null }[] }).rows.find((r) => r.id === doc)?.linkedRecordState).toBe('cancelled');
    const rec = await call('drive.record_documents', tok(A, 'ventes'), { recordType: 'sales_order', recordId: order });
    expect((rec.body.data as { rows: { linkedRecordState: string }[] }).rows.map((r) => r.linkedRecordState)).toEqual(['cancelled']);
  });

  it('delete: PIN, right, explicit confirm, then gone; the same clientEventId again = ok', async () => {
    const doc = await draftCancelledInvoiceDoc(A, 'À supprimer');
    const body = { id: doc, confirmPermanent: true, clientEventId: randomUUID() };
    expect((await call('drive_documents.delete_permanently', tok(A, 'owner', false), body)).body.code).toBe('pin_required');
    expect(await call('drive_documents.delete_permanently', tok(A, 'ventes'), body)).toEqual({ status: 403, body: { code: 'forbidden_role' } });
    expect((await call('drive_documents.delete_permanently', tok(A, 'owner'), { id: doc })).status).toBe(400);
    expect((await call('drive_documents.delete_permanently', tok(A, 'owner'), { id: doc, confirmPermanent: false })).status).toBe(400);
    expect((await call('drive_documents.delete_permanently', tok(A, 'owner'), body)).status).toBe(200);
    expect((await call('drive_documents.delete_permanently', tok(A, 'owner'), body)).status).toBe(200);
    expect((await call('drive_documents.get', tok(A, 'owner'), { id: doc })).body.data).toBeNull();
    const ev = await call('drive_events.list', tok(A, 'owner'), { documentId: doc, limit: 10 });
    expect((ev.body.data as { rows: { action: string; userName: string | null; detail: Record<string, unknown> }[] }).rows[0]).toMatchObject({
      action: 'purge',
      detail: { by: 'permanent_delete' },
    });
  });

  it('an open or a cancelled order -> 409 document_linked; read-only company -> 403 account_read_only, document kept', async () => {
    for (const cancel of [false, true]) {
      const { doc } = await cancelledOrderDoc(A, `Commande ${cancel ? 'annulée' : 'ouverte'} 2`, cancel);
      expect(await call('drive_documents.delete_permanently', tok(A, 'owner'), { id: doc, confirmPermanent: true })).toEqual({ status: 409, body: { code: 'document_linked' } });
    }
    const ro = { doc: await draftCancelledInvoiceDoc(R, 'Lecture seule') };
    await t.asAdmin((q) => q(`UPDATE companies SET plan_state = 'trial', trial_ends_on = app._casablanca_day(now()) - 5 WHERE id = $1`, [R.co.companyId]));
    expect(await call('drive_documents.delete_permanently', tok(R, 'owner'), { id: ro.doc, confirmPermanent: true })).toEqual({
      status: 403,
      body: { code: 'account_read_only' },
    });
    expect((await t.asAdmin((q) => q<{ n: number }>('SELECT count(*)::int AS n FROM drive_documents WHERE id = $1', [ro.doc])))[0]!.n).toBe(1);
  });

  it('0242 unlinked trashed document is deletable and permanently deleted; non-trashed unlinked & kept docs refused (T11-001)', async () => {
    const owner = A.as('owner');
    const folder = (await t.asAdmin((q) => q<{ id: string }>(`SELECT id::text FROM drive_folders WHERE company_id = $1 AND system_key = 'ventes'`, [A.co.companyId])))[0]!.id;
    const file = randomUUID();
    const key = await one<string>(owner, 'SELECT key_id::text AS v FROM app.drive_upload_key(gen_random_uuid(), $1)', [`k1:${'A'.repeat(80)}`]);
    await one(owner, `SELECT app.register_file($1, 'drive', 'application/pdf', 100, $2, 'aesgcm-v1', $3)::text AS v`, [file, sha(file), key]);
    const unlinked = await one<string>(owner, `SELECT app.drive_create_document_once($1, $2, $3, $4, NULL, NULL, NULL, NULL, NULL)::text AS v`, [
      randomUUID(),
      folder,
      'Sans lien corbeille',
      file,
    ]);

    // Not trashed yet -> deletable: false and 409 document_linked.
    expect((await call('drive_documents.get', tok(A, 'owner'), { id: unlinked })).body.data).toMatchObject({
      id: unlinked,
      linkedType: null,
      trashedAt: null,
      deletable: false,
    });
    expect(await call('drive_documents.delete_permanently', tok(A, 'owner'), { id: unlinked, confirmPermanent: true })).toEqual({
      status: 409,
      body: { code: 'document_linked' },
    });

    // Trash it -> deletable: true, requires PIN & drive.manage, then 200 ok.
    expect((await call('drive_documents.trash', tok(A, 'owner'), { id: unlinked })).status).toBe(200);
    expect((await call('drive_documents.get', tok(A, 'owner'), { id: unlinked })).body.data).toMatchObject({
      id: unlinked,
      linkedType: null,
      deletable: true,
    });
    const body = { id: unlinked, confirmPermanent: true, clientEventId: randomUUID() };
    expect((await call('drive_documents.delete_permanently', tok(A, 'owner', false), body)).body.code).toBe('pin_required');
    expect(await call('drive_documents.delete_permanently', tok(A, 'ventes'), body)).toEqual({ status: 403, body: { code: 'forbidden_role' } });
    expect((await call('drive_documents.delete_permanently', tok(A, 'owner'), body)).status).toBe(200);
    expect((await call('drive_documents.delete_permanently', tok(A, 'owner'), body)).status).toBe(200);
    expect((await call('drive_documents.get', tok(A, 'owner'), { id: unlinked })).body.data).toBeNull();

    // Kept accounting record (cancelled sales order) is still refused with 409 document_linked.
    const { doc: kept } = await cancelledOrderDoc(A, 'Commande annulée conservée', true);
    expect(await call('drive_documents.delete_permanently', tok(A, 'owner'), { id: kept, confirmPermanent: true })).toEqual({
      status: 409,
      body: { code: 'document_linked' },
    });
  });

  it('T11-001: drive.record_documents answers the same deletable as drive_documents.get / .list (open order: no; draft invoice cancelled: yes)', async () => {
    type Doc = { id: string; linkedType: string | null; linkedId: string | null; deletable: boolean };
    const { order, doc: openDoc } = await cancelledOrderDoc(A, 'Commande ouverte T11', false);
    const invDoc = await draftCancelledInvoiceDoc(A, 'Brouillon annulé T11');
    const list = (await call('drive_documents.list', tok(A, 'owner'), {})).body.data as { rows: Doc[] };
    for (const [doc, type, want] of [
      [openDoc, 'sales_order', false],
      [invDoc, 'invoice', true],
    ] as const) {
      const got = (await call('drive_documents.get', tok(A, 'owner'), { id: doc })).body.data as Doc;
      expect([type, got.deletable]).toEqual([type, want]);
      expect([type, list.rows.find((r) => r.id === doc)?.deletable]).toEqual([type, want]);
      const recordId = type === 'sales_order' ? order : got.linkedId;
      const rec = (await call('drive.record_documents', tok(A, 'owner'), { recordType: type, recordId })).body.data as { rows: Doc[] };
      expect([type, rec.rows.find((r) => r.id === doc)?.deletable]).toEqual([type, want]);
    }
  });
});
