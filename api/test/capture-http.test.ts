// HTTP end-to-end integration tests for Mosaid Capture (1579):
//   - POST /v1/op/capture.list, capture.get, capture.approve (receipt -> expense proposal);
//   - inbox.view-only user (without inbox.submit) succeeds on capture.list and capture.get, refused on capture.upload;
//   - POST /v1/op/inbox.confirm_not_hr refused with not_ready while hr_gate = 'pending' on a capture item;
//   - capture.approve rejects invalid amounts (vat > total) and future expense_date over HTTP;
//   - capture.list tab partitioning (waiting_hr / to_validate / done) with strict Zod output validation.
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDb, type TestDb } from '../../db/src/testing.js';
import { seedInvoicing, type InvoicingCo } from '../../db/test/fixtures/invoicing.js';
import type { DbPool } from '../src/db.js';
import { parseMasterKey, type MasterKey } from '../src/files/crypto.js';
import { diskStore } from '../src/files/store.js';
import { FakeCaptureReader } from '../src/inbox/capture-reader.js';
import { runInboxOnce } from '../src/inbox/worker.js';
import { buildServer } from '../src/server.js';
import { bearer, fakeSessions, poolFor, testConfig } from './helpers.js';

let t: TestDb;
let C: InvoicingCo;
let pool: DbPool;
let app: ReturnType<typeof buildServer>;
let dir: string;
let master: MasterKey;

const OWNER_TOK = 'cap-http-owner';
const VIEW_ONLY_TOK = 'cap-http-view-only';
const SUBMIT_ONLY_TOK = 'cap-http-submit-only';
const jpeg = () => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from(`HTTP-${randomUUID()}\n`)]);
const admin = <T extends Record<string, unknown>>(sql: string, params: unknown[] = []) =>
  t.asAdmin((q) => q<T>(sql, params));
const asAuth = <T extends Record<string, unknown>>(sql: string, params: unknown[] = []) =>
  t.asAdmin(async (q) => {
    await q('SET LOCAL ROLE app_auth');
    return q<T>(sql, params);
  });

const op = async (name: string, token: string, payload: object = {}) => {
  const res = await app.inject({ method: 'POST', url: `/v1/op/${name}`, headers: bearer(token), payload });
  return { status: res.statusCode, body: res.json() as { data?: unknown; code?: string } };
};

async function uploadFile(token: string, body: Buffer = jpeg()): Promise<string> {
  const id = randomUUID();
  const res = await app.inject({
    method: 'POST',
    url: `/v1/files?id=${id}&kind=inbox`,
    headers: { ...bearer(token), 'content-type': 'application/octet-stream' },
    payload: body,
  });
  expect(res.statusCode, res.body).toBe(200);
  return id;
}

async function uploadCapture(token: string, mode: string): Promise<string> {
  const fileId = await uploadFile(token);
  const res = await op('capture.upload', token, { clientEventId: randomUUID(), fileIds: [fileId], mode });
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return (res.body.data as { id: string }).id;
}

beforeAll(async () => {
  t = await createTestDb();
  C = await seedInvoicing(t, 'CapHttp Co');
  await admin(
    `INSERT INTO role_permissions (company_id, role_id, permission_code)
     SELECT r.company_id, r.id, tp.permission_code FROM company_roles r
       JOIN template_role_permissions tp ON tp.template_key = r.template_key AND tp.permission_code LIKE 'inbox.%'
      WHERE r.company_id = $1 ON CONFLICT DO NOTHING`,
    [C.co.companyId],
  );
  await admin(`UPDATE public.companies SET capture_on = true, plan_state = 'active', plan_tier = 'pro' WHERE id = $1`, [C.co.companyId]);

  // Create a dedicated user whose role holds ONLY inbox.view (NO inbox.submit) + expenses.view.
  const viewerUserId = randomUUID();
  const viewerRoleId = randomUUID();
  await admin(`INSERT INTO public.users (id, display_name) VALUES ($1, 'Lecteur Seul')`, [viewerUserId]);
  await admin(`INSERT INTO public.company_roles (id, company_id, name) VALUES ($1, $2, 'Lecteur capture')`, [viewerRoleId, C.co.companyId]);
  await admin(
    `INSERT INTO public.role_permissions (company_id, role_id, permission_code)
     VALUES ($1, $2, 'inbox.view'), ($1, $2, 'expenses.view')`,
    [C.co.companyId, viewerRoleId],
  );
  await admin(`INSERT INTO public.memberships (company_id, user_id, role_id) VALUES ($1, $2, $3)`, [
    C.co.companyId,
    viewerUserId,
    viewerRoleId,
  ]);

  // Create a dedicated user whose role holds ONLY inbox.submit (NO inbox.view).
  const submitterUserId = randomUUID();
  const submitterRoleId = randomUUID();
  await admin(`INSERT INTO public.users (id, display_name) VALUES ($1, 'Envoi Seul')`, [submitterUserId]);
  await admin(`INSERT INTO public.company_roles (id, company_id, name) VALUES ($1, $2, 'Envoi capture')`, [submitterRoleId, C.co.companyId]);
  await admin(
    `INSERT INTO public.role_permissions (company_id, role_id, permission_code)
     VALUES ($1, $2, 'inbox.submit')`,
    [C.co.companyId, submitterRoleId],
  );
  await admin(`INSERT INTO public.memberships (company_id, user_id, role_id) VALUES ($1, $2, $3)`, [
    C.co.companyId,
    submitterUserId,
    submitterRoleId,
  ]);

  dir = mkdtempSync(join(tmpdir(), 'mosaid-cap-http-'));
  master = parseMasterKey(randomBytes(32).toString('base64'), 'cap-http')!;
  pool = poolFor(t, 4);
  const sessions: Record<string, { userId: string; companyId: string; deviceId: string; pinVerifiedAt: Date }> = {
    [OWNER_TOK]: { userId: C.co.userIds.owner, companyId: C.co.companyId, deviceId: C.co.deviceId, pinVerifiedAt: new Date() },
    [VIEW_ONLY_TOK]: { userId: viewerUserId, companyId: C.co.companyId, deviceId: C.co.deviceId, pinVerifiedAt: new Date() },
    [SUBMIT_ONLY_TOK]: { userId: submitterUserId, companyId: C.co.companyId, deviceId: C.co.deviceId, pinVerifiedAt: new Date() },
  };
  app = buildServer({ db: pool, config: testConfig({ logLevel: 'error', filesDir: dir, filesMasterKey: master }), sessions: fakeSessions(sessions) });
  await app.ready();
});

afterAll(async () => {
  await app?.close();
  await pool?.end();
  await t?.db.close();
  if (dir) rmSync(dir, { recursive: true, force: true });
});

describe('capture HTTP endpoints', () => {
  it('confirm_not_hr is refused while hr_gate = pending on a capture item, and pending appears in waiting_hr', async () => {
    const id = await uploadCapture(OWNER_TOK, 'receipt');

    // Refused while pending
    const refused = await op('inbox.confirm_not_hr', OWNER_TOK, { id });
    expect(refused.status).toBeGreaterThanOrEqual(400);
    expect(refused.body.code).toBe('not_ready');

    // Pending item appears in waiting_hr tab
    const waiting = await op('capture.list', OWNER_TOK, { filter: 'waiting_hr' });
    expect(waiting.status, JSON.stringify(waiting.body)).toBe(200);
    expect((waiting.body.data as { id: string }[]).map((r) => r.id)).toContain(id);

    // After gate-worker marks it unknown, human confirm_not_hr succeeds and moves it to to_validate (received)
    await asAuth(`SELECT * FROM auth.inbox_apply_hr_gate($1::uuid, 'unknown', 'photo_no_text')`, [id]);
    const confirmed = await op('inbox.confirm_not_hr', OWNER_TOK, { id });
    expect(confirmed.status, JSON.stringify(confirmed.body)).toBe(200);

    const toVal = await op('capture.list', OWNER_TOK, { filter: 'to_validate' });
    expect(toVal.status, JSON.stringify(toVal.body)).toBe(200);
    expect((toVal.body.data as { id: string }[]).map((r) => r.id)).toContain(id);
  });

  it('end-to-end receipt: list, get, reject bad amounts/date, approve -> expense proposal, inbox.view-only access', async () => {
    const id = await uploadCapture(OWNER_TOK, 'receipt');
    await asAuth(`SELECT * FROM auth.inbox_apply_hr_gate($1::uuid, 'clear', 'test')`, [id]);
    const out = await runInboxOnce({ pool, files: diskStore(dir), masterKey: master, reader: null, captureReader: new FakeCaptureReader(), batch: 10 });
    expect(out[id]).toBe('needs_check');

    // inbox.view-only user (without inbox.submit) can list and get, cannot upload
    const vList = await op('capture.list', VIEW_ONLY_TOK, { filter: 'to_validate' });
    expect(vList.status, JSON.stringify(vList.body)).toBe(200);
    expect((vList.body.data as { id: string }[]).map((r) => r.id)).toContain(id);

    const vGet = await op('capture.get', VIEW_ONLY_TOK, { id });
    expect(vGet.status, JSON.stringify(vGet.body)).toBe(200);
    expect(vGet.body.data).toMatchObject({ id, mode: 'receipt', full: true });

    const vUpload = await op('capture.upload', VIEW_ONLY_TOK, { clientEventId: randomUUID(), fileIds: [randomUUID()], mode: 'receipt' });
    expect(vUpload.status).toBe(403);
    expect(vUpload.body.code).toBe('forbidden_role');

    // Approve rejects vat > total and future date over HTTP
    const badVat = await op('capture.approve', OWNER_TOK, {
      clientEventId: randomUUID(),
      id,
      target: 'expense',
      fields: { total_centimes: 10000, vat_centimes: 12000, expense_date: '2026-12-01' },
    });
    expect(badVat.status).toBeGreaterThanOrEqual(400);
    expect(badVat.body.code).toBe('invalid_amount');

    const badDate = await op('capture.approve', OWNER_TOK, {
      clientEventId: randomUUID(),
      id,
      target: 'expense',
      fields: { total_centimes: 10000, vat_centimes: 2000, expense_date: '2099-05-01' },
    });
    expect(badDate.status).toBeGreaterThanOrEqual(400);
    expect(badDate.body.code).toBe('invalid_input');

    // Valid approve creates proposed expense and moves item to done tab
    const okApprove = await op('capture.approve', OWNER_TOK, {
      clientEventId: randomUUID(),
      id,
      target: 'expense',
      fields: { total_centimes: 24000, vat_centimes: 4000, expense_date: '2026-12-01', paid_from: 'cash' },
    });
    expect(okApprove.status, JSON.stringify(okApprove.body)).toBe(200);
    const expId = (okApprove.body.data as { id: string }).id;

    const done = await op('capture.list', OWNER_TOK, { filter: 'done' });
    expect(done.status, JSON.stringify(done.body)).toBe(200);
    expect((done.body.data as { id: string; linkedExpenseId: string }[]).find((r) => r.id === id)?.linkedExpenseId).toBe(expId);
  });

  it('POST /v1/op/capture.accuracy: 200 for owner and inbox.view, 403 for inbox.submit-only', async () => {
    const ownerRes = await op('capture.accuracy', OWNER_TOK, { days: 30 });
    expect(ownerRes.status, JSON.stringify(ownerRes.body)).toBe(200);
    expect(ownerRes.body.data).toMatchObject({
      windowDays: 30,
      supplierInvoices: expect.objectContaining({ approvedUnchanged: 0, approvedEdited: 0, rejected: 0, pendingDraft: 0, totalDecided: 0, unchangedPct: null }),
      byMode: {
        receipt: expect.objectContaining({ approvedUnchanged: 0, approvedEdited: 0, rejected: 0, pendingDraft: 1, totalDecided: 0, unchangedPct: null }),
      },
      total: expect.objectContaining({ approvedUnchanged: 0, approvedEdited: 0, rejected: 0, pendingDraft: 1, totalDecided: 0, unchangedPct: null }),
    });

    const viewRes = await op('capture.accuracy', VIEW_ONLY_TOK, {});
    expect(viewRes.status, JSON.stringify(viewRes.body)).toBe(200);
    expect(viewRes.body.data).toMatchObject({ windowDays: null });

    const submitRes = await op('capture.accuracy', SUBMIT_ONLY_TOK, { days: 30 });
    expect(submitRes.status).toBe(403);
    expect(submitRes.body.code).toBe('forbidden_role');
  });
});
