// Excel / CSV export of the cheque lists (GCE gap row 39): instruments.list (filters applied), bank_deposits.list,
// issued.list. Read only. Test values only.
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import Fastify from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Role } from '../../db/src/seed.js';
import { createTestDb, type TestDb } from '../../db/src/testing.js';
import { seedInvoicing, type InvoicingCo } from '../../db/test/fixtures/invoicing.js';
import type { DbPool } from '../src/db.js';
import { mapDbError } from '../src/errors.js';
import type { Session, SessionResolver } from '../src/executor.js';
import { registerExportRoutes } from '../src/export/routes.js';
import { diskStore } from '../src/files/store.js';
import { webCookies } from '../src/http.js';
import { buildServer } from '../src/server.js';
import { bearer, mirrorSessions, poolFor, testConfig } from './helpers.js';

let t: TestDb;
let L: InvoicingCo;
let pool: DbPool;
let app: ReturnType<typeof buildServer>;
const exportApp = Fastify();
let clock = Date.now();

const contexts = new Map<string, Omit<Session, 'pinVerifiedAt'>>();
const sessions: SessionResolver = async (_c, token) => {
  const c = contexts.get(token);
  return c ? { ...c, pinVerifiedAt: new Date() } : null;
};
const tok = (role: Role) => {
  const k = `${L.co.companyId}.${role}`;
  contexts.set(k, { userId: L.co.userIds[role], companyId: L.co.companyId, deviceId: L.co.deviceId, isShop: false });
  return k;
};
async function call(name: string, token: string, payload: object = {}) {
  const res = await app.inject({ method: 'POST', url: `/v1/op/${name}`, headers: bearer(token), payload });
  return { status: res.statusCode, body: res.json() as { data?: unknown; code?: string } };
}
async function data<T>(name: string, token: string, payload: object = {}): Promise<T> {
  const r = await call(name, token, payload);
  if (r.status !== 200) throw new Error(`${name} ${r.status} ${JSON.stringify(r.body)}`);
  return r.body.data as T;
}
const pay = async (method: string, amountCentimes: number, paidOn: string, number: string, bankName: string, dueDate?: string) =>
  (
    await data<{ id: string }>('payments.record', tok('finance'), {
      clientEventId: randomUUID(),
      customerId: L.p.customer,
      method,
      amountCentimes,
      paidOn,
      instrument: { instrumentNumber: number, bankName, drawerName: 'Client Test', ...(dueDate ? { dueDate } : {}) },
    })
  ).id;

beforeAll(async () => {
  t = await createTestDb();
  L = await seedInvoicing(t, 'Export effets API');
  pool = poolFor(t, 4);
  app = buildServer({ db: pool, config: testConfig(), sessions: mirrorSessions(sessions) });
  await app.ready();
  exportApp.setErrorHandler((err, _req, reply) => {
    const mapped = mapDbError(err);
    if (!mapped) console.error(err);
    return reply.code(mapped?.status ?? 500).send({ code: mapped?.code ?? 'internal' });
  });
  registerExportRoutes(exportApp, { pool, sessions: mirrorSessions(sessions), now: () => new Date((clock += 61_000)), files: diskStore(mkdtempSync(join(tmpdir(), 'erp-print-'))), cookies: webCookies(false), ipMax: 10_000 });
  await exportApp.ready();
  await pay('cheque', 100000, '2025-06-01', 'A-1', 'BMCE', '2025-06-05');
  await pay('cheque', 250000, '2025-06-02', 'A-2', 'CIH', '2025-06-10');
});
afterAll(async () => {
  await exportApp.close();
  await app.close();
  await pool.end();
  await t.db.close();
});

describe('Excel / CSV export of the cheque lists', () => {
  const post = (payload: object, role: Role) =>
    exportApp.inject({ method: 'POST', url: '/v1/export/list', payload, headers: bearer(tok(role)) });

  it('instruments.list: one CSV line per instrument, money as dirhams, the filter applied', async () => {
    const res = await post({ op: 'instruments.list', lang: 'fr', format: 'csv', query: { bankName: 'CIH' }, columns: ['instrument', 'amount', 'status'] }, 'finance');
    expect(res.statusCode, res.body.slice(0, 300)).toBe(200);
    const lines = res.body.trimEnd().split('\r\n');
    expect(lines).toHaveLength(2);
    expect(lines[1]).toBe('A-2;2500,00;En portefeuille');
  });

  it('instruments.list: the Arabic labels and the whole list when no filter', async () => {
    const res = await post({ op: 'instruments.list', lang: 'ar', format: 'csv', query: {}, columns: ['instrument', 'status'] }, 'finance');
    expect(res.statusCode, res.body.slice(0, 300)).toBe(200);
    const lines = res.body.trimEnd().split('\r\n');
    expect(lines).toHaveLength(3);
    expect(lines[1]).toBe('A-1;في المحفظة');
  });

  it('bank_deposits.list (payments.view) and issued.list (supplier_payments.view) export in Excel and CSV', async () => {
    for (const lang of ['fr', 'ar'] as const) {
      expect((await post({ op: 'bank_deposits.list', lang, format: 'csv', query: {} }, 'finance')).statusCode).toBe(200);
      expect((await post({ op: 'issued.list', lang, format: 'csv', query: {} }, 'achats')).statusCode).toBe(200);
    }
    expect((await post({ op: 'issued.list', lang: 'fr', format: 'xlsx', query: {} }, 'achats')).statusCode).toBe(200);
    expect((await post({ op: 'instruments.list', lang: 'fr', format: 'xlsx', query: {} }, 'finance')).statusCode).toBe(200);
  });

  it('issued.list: a supplier payment by cheque without a paper is a line of the file, as on the screen (1596)', async () => {
    await data('supplier_payments.record', tok('finance'), {
      clientEventId: randomUUID(), supplierId: L.p.supplier, method: 'cheque', amountCentimes: 249995, paidOn: '2025-06-03',
      instrument: { instrumentNumber: '0900002', dueDate: '2025-06-20' },
    });
    const columns = ['kind', 'number', 'payee', 'issueDate', 'dueDate', 'outcomeOn', 'bankDebitDate', 'amount', 'status'];
    const fr = await post({ op: 'issued.list', lang: 'fr', format: 'csv', query: {}, columns }, 'achats');
    expect(fr.statusCode, fr.body.slice(0, 300)).toBe(200);
    expect(fr.body.trimEnd().split('\r\n').slice(1)).toEqual(['Chèque;0900002;Fournisseur 1;03/06/2025;20/06/2025;;;2499,95;Remis (en circulation)']);
    const ar = await post({ op: 'issued.list', lang: 'ar', format: 'csv', query: {}, columns: ['number', 'status'] }, 'achats');
    expect(ar.body.trimEnd().split('\r\n').slice(1)).toEqual(['0900002;مسلَّم (متداول)']);
  });

  it('the export keeps the op rights: no payments.view, no portfolio file', async () => {
    expect((await post({ op: 'instruments.list', lang: 'fr', format: 'csv', query: {} }, 'worker')).statusCode).toBe(403);
    expect((await post({ op: 'issued.list', lang: 'fr', format: 'csv', query: {} }, 'ventes')).statusCode).toBe(403);
  });
});
