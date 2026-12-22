// 1605: the letterhead through the API: upload, rights, company wall, the quote and invoice PDFs, removal.
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { LETTERHEAD_PATH } from '@erp/contract';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Role } from '../../db/src/seed.js';
import { createTestDb, type TestDb } from '../../db/src/testing.js';
import { approveInvoiceText, seedInvoicing, type InvoicingCo } from '../../db/test/fixtures/invoicing.js';
import type { DbPool } from '../src/db.js';
import type { Session, SessionResolver } from '../src/executor.js';
import { buildServer } from '../src/server.js';
import { bearer, mirrorSessions, poolFor, testConfig } from './helpers.js';
import { a4Jpeg, a4Png } from './letterhead-pictures.js';
import { pdfTextLayer } from './pdf-text.js';

let t: TestDb;
let A: InvoicingCo;
let B: InvoicingCo;
let pool: DbPool;
let app: ReturnType<typeof buildServer>;
const dir = mkdtempSync(join(tmpdir(), 'erp-letterhead-'));
const contexts = new Map<string, Omit<Session, 'pinVerifiedAt'>>();
const sessions: SessionResolver = async (_c, token) => {
  const c = contexts.get(token);
  return c ? { ...c, pinVerifiedAt: new Date() } : null;
};
const tok = (c: InvoicingCo, role: Role) => {
  const k = `${c.co.companyId}.${role}`;
  contexts.set(k, { userId: c.co.userIds[role], companyId: c.co.companyId, deviceId: c.co.deviceId, isShop: false });
  return k;
};
const upload = async (token: string, picture: Buffer, id = randomUUID()) => {
  const res = await app.inject({ method: 'POST', url: `${LETTERHEAD_PATH}?id=${id}`, headers: { ...bearer(token), 'content-type': 'application/octet-stream' }, payload: picture });
  return { status: res.statusCode, body: res.json() as { fileId?: string; code?: string } };
};
const op = async <T>(name: string, token: string, payload: object = {}) => {
  const res = await app.inject({ method: 'POST', url: `/v1/op/${name}`, headers: bearer(token), payload });
  return { status: res.statusCode, body: res.json() as { data?: T; code?: string } };
};
const current = async (token: string) => (await op<{ fileId: string | null }>('company.letterhead_get', token)).body.data?.fileId;
const print = async (token: string, kind: string, id: string) => {
  const made = await app.inject({ method: 'POST', url: `/v1/documents/${kind}/${id}/pdf`, headers: bearer(token), payload: {} });
  expect(made.statusCode, made.body).toBe(200);
  const { fileId } = made.json() as { fileId: string };
  const file = await app.inject({ method: 'GET', url: `/v1/files/${fileId}`, headers: bearer(token) });
  return { fileId, pdf: file.rawPayload };
};
const hasPicture = (pdf: Buffer) => pdf.includes('/Subtype /Image');

beforeAll(async () => {
  t = await createTestDb();
  A = await seedInvoicing(t, 'Papier Co A');
  B = await seedInvoicing(t, 'Papier Co B');
  pool = poolFor(t, 4);
  app = buildServer({ db: pool, config: testConfig({ filesDir: dir }), sessions: mirrorSessions(sessions) });
  await app.ready();
});
afterAll(async () => {
  await app.close();
  await pool.end();
  await t.db.close();
  rmSync(dir, { recursive: true, force: true });
});

const lines = [{ description: 'Chaise chêne', qty: 1, unitPriceCentimes: 10000, vatRateBp: 2000 }];

describe('company letterhead (1605)', () => {
  it('only company.edit sets or removes it; a refused picture changes nothing; each company has its own', async () => {
    const owner = tok(A, 'owner');
    expect(await current(owner)).toBeNull();
    expect((await upload('nobody', a4Png())).status).toBe(401);
    expect(await upload(tok(A, 'ventes'), a4Png())).toEqual({ status: 403, body: expect.objectContaining({ code: 'forbidden_role' }) });
    expect((await op('company.letterhead_remove', tok(A, 'ventes'))).status).toBe(403);
    for (const bad of [Buffer.from('<svg/>'), Buffer.from('https://exemple.test/fond.png'), Buffer.alloc(0), a4Png({ width: 1000, height: 1000 })]) {
      expect(await upload(owner, bad)).toMatchObject({ status: 400, body: { code: 'invalid_file' } });
    }
    expect(await current(owner)).toBeNull();

    const set = await upload(owner, a4Png());
    expect(set.status).toBe(200);
    expect(await current(tok(A, 'ventes'))).toBe(set.body.fileId);
    expect(await current(tok(B, 'owner'))).toBeNull();
    const seen = (token: string) => app.inject({ method: 'GET', url: `/v1/files/${set.body.fileId}`, headers: bearer(token) });
    expect((await seen(owner)).statusCode).toBe(200);
    expect((await seen(tok(B, 'owner'))).statusCode).toBe(404);
    // the internal step cannot be reached with a file nobody checked
    expect((await op('documents.letterhead_set', owner, { fileId: set.body.fileId })).status).toBe(404);
    expect((await op('company.letterhead_remove', owner)).body.data).toEqual({ ok: true });
    expect(await current(owner)).toBeNull();
  });

  it('a posted invoice and a quote: plain, then on the letterhead, then plain again with the first bytes', async () => {
    const owner = tok(A, 'owner');
    const office = tok(A, 'office');
    const inv = (await op<{ id: string }>('invoices.create', office, { clientEventId: randomUUID(), customerId: A.p.customer, lines })).body.data!.id;
    await approveInvoiceText(t, A, inv);
    expect((await op('invoices.post', office, { invoiceId: inv })).status).toBe(200);
    const quote = (await op<{ id: string }>('quotes.create', tok(A, 'ventes'), { clientEventId: randomUUID(), customerId: A.p.customer, lines })).body.data!.id;

    const plain = await print(owner, 'invoice', inv);
    expect(hasPicture(plain.pdf)).toBe(false);
    expect(hasPicture((await print(owner, 'quote', quote)).pdf)).toBe(false);

    expect((await upload(owner, a4Png({ alpha: true }))).status).toBe(200);
    const headed = await print(owner, 'invoice', inv);
    expect(headed.fileId).not.toBe(plain.fileId);
    expect(hasPicture(headed.pdf)).toBe(true);
    expect(pdfTextLayer(headed.pdf)).toContain('ICE : ');
    expect((await print(owner, 'invoice', inv)).fileId).toBe(headed.fileId); // asked again: the same file
    expect(hasPicture((await print(tok(A, 'ventes'), 'quote', quote)).pdf)).toBe(true); // without company.edit

    expect((await upload(owner, a4Jpeg())).status).toBe(200); // another picture
    expect((await print(owner, 'invoice', inv)).fileId).not.toBe(headed.fileId);

    expect((await op('company.letterhead_remove', owner)).status).toBe(200);
    const again = await print(owner, 'invoice', inv);
    expect(again.fileId).toBe(plain.fileId);
    expect(Buffer.compare(again.pdf, plain.pdf)).toBe(0);
  });

  it('the upload has its own low limit per minute', async () => {
    const codes: number[] = [];
    for (let i = 0; i < 25; i++) codes.push((await upload('nobody', Buffer.from('x'))).status);
    expect(codes).toContain(429);
  });
});
