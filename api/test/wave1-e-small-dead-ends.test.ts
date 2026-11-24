// Wave 1 Group E API end-to-end tests:
// - BUG-007: POST /v1/op/timesheets.log with employeeId: null succeeds for an unlinked Owner (no 404).
// - BUG-020: POST /v1/op/payments.record with method: 'cash', cashRegisterId: null works for Finance & Ventes.
// - BUG-046: quotes.create preserves listPriceCentimes + discountBp and quote PDF prints Rem. % + gross price.
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Role } from '../../db/src/seed.js';
import { createTestDb, type TestDb } from '../../db/src/testing.js';
import { seedInvoicing, type InvoicingCo } from '../../db/test/fixtures/invoicing.js';
import type { DbPool } from '../src/db.js';
import type { Session, SessionResolver } from '../src/executor.js';
import { buildServer } from '../src/server.js';
import { bearer, poolFor, testConfig } from './helpers.js';

let t: TestDb;
let L: InvoicingCo;
let pool: DbPool;
let dir: string;
let app: ReturnType<typeof buildServer>;

const contexts = new Map<string, { ctx: Omit<Session, 'pinVerifiedAt'>; fresh: boolean }>();
const sessions: SessionResolver = async (_c, token) => {
  const c = contexts.get(token);
  return c ? { ...c.ctx, pinVerifiedAt: new Date(Date.now() - (c.fresh ? 0 : 61 * 60_000)) } : null;
};
const tok = (c: InvoicingCo, role: Role, fresh = true) => {
  const k = `${c.co.companyId}.${role}.${fresh}`;
  contexts.set(k, { ctx: { userId: c.co.userIds[role], companyId: c.co.companyId, deviceId: c.co.deviceId, isShop: false }, fresh });
  return k;
};
async function op<T = unknown>(name: string, token: string, payload: object = {}) {
  const res = await app.inject({ method: 'POST', url: `/v1/op/${name}`, headers: bearer(token), payload });
  return { status: res.statusCode, body: res.json() as { data?: T; code?: string } };
}

const WIN = new Map([[0x97, '—'], [0x96, '–'], [0x92, '’'], [0x80, '€']]);
function pdfText(buf: Buffer): string {
  const s = buf.toString('latin1');
  const pieces: string[] = [];
  for (const m of s.matchAll(/\[((?:<[0-9a-fA-F]*>\s*-?[\d.]*\s*)+)\]\s*TJ/g)) {
    let piece = '';
    for (const h of m[1]!.matchAll(/<([0-9a-fA-F]*)>/g)) {
      const bytes = Buffer.from(h[1]!, 'hex');
      for (const b of bytes) piece += WIN.get(b) ?? String.fromCharCode(b);
    }
    pieces.push(piece);
  }
  return pieces.join('\n');
}

beforeAll(async () => {
  t = await createTestDb();
  L = await seedInvoicing(t, 'Wave1E API');
  pool = poolFor(t, 4);
  dir = mkdtempSync(join(tmpdir(), 'erp-wave1e-'));
  app = buildServer({ db: pool, config: testConfig({ filesDir: dir }), sessions });
  await app.ready();
});

afterAll(async () => {
  await app?.close();
  await pool?.end();
  await t?.db.close();
  if (dir) rmSync(dir, { recursive: true, force: true });
});

describe('Wave 1 Group E API flows', () => {
  it('BUG-007: Owner without an employees row logs task timesheet via POST /v1/op/timesheets.log -> 200', async () => {
    const owner = tok(L, 'owner');
    const proj = await op<{ id: string }>('projects.create', owner, { clientEventId: randomUUID(), name: 'Annexe Test' });
    expect(proj.status).toBe(200);
    const task = await op<{ id: string }>('tasks.create', owner, {
      clientEventId: randomUUID(),
      projectId: proj.body.data!.id,
      title: 'Découpe alu',
    });
    expect(task.status).toBe(200);

    const logged = await op<{ id: string }>('timesheets.log', owner, {
      clientEventId: randomUUID(),
      employeeId: null,
      projectId: proj.body.data!.id,
      taskId: task.body.data!.id,
      workDate: '2026-03-03',
      minutes: 210,
      note: 'Découpe profilés aluminium lot 1',
    });
    expect(logged.status).toBe(200);
    expect(logged.body.data?.id).toMatch(/^[0-9a-f-]{36}$/);

    const list = await op<{ rows: { id: string; minutes: number }[]; totals: { minutes: number } }>('timesheets.list', owner, {
      taskId: task.body.data!.id,
    });
    expect(list.status).toBe(200);
    expect(list.body.data?.rows).toEqual([expect.objectContaining({ id: logged.body.data!.id, minutes: 210 })]);
    expect(list.body.data?.totals.minutes).toBe(210);
  });

  it('BUG-020: customer cash payment works with 0 registers for Finance and Ventes and updates dashboard cashCentimes', async () => {
    const fin = tok(L, 'finance');
    const ventes = tok(L, 'ventes');

    const p1 = await op<{ id: string }>('payments.record', fin, {
      clientEventId: randomUUID(),
      customerId: L.p.customer,
      method: 'cash',
      amountCentimes: 120_000,
      paidOn: '2026-03-05',
      cashRegisterId: null,
      allocations: [],
    });
    expect(p1.status).toBe(200);

    const p2 = await op<{ id: string }>('payments.record', ventes, {
      clientEventId: randomUUID(),
      customerId: L.p.customer,
      method: 'cash',
      amountCentimes: 30_000,
      paidOn: '2026-03-05',
      cashRegisterId: null,
      allocations: [],
    });
    expect(p2.status).toBe(200);

    const dash = await op<{ cash: { cashCentimes: number } | null }>('accounting.dashboard', fin, {});
    expect(dash.status).toBe(200);
    expect(dash.body.data?.cash?.cashCentimes).toBe(150_000);
  });

  it('BUG-046: quote keeps typed Rem.% and gross listPriceCentimes on quotes.get and prints Rem. % on PDF', async () => {
    const owner = tok(L, 'owner');
    const created = await op<{ id: string }>('quotes.create', owner, {
      customerId: L.p.customer,
      lines: [
        { description: 'Profilé aluminium', qty: 2, unitPriceCentimes: 40500, listPriceCentimes: 45000, discountBp: 1000, vatRateBp: 2000 },
        { description: 'Vitrage', qty: 3, unitPriceCentimes: 30400, listPriceCentimes: 32000, discountBp: 500, vatRateBp: 2000 },
      ],
    });
    expect(created.status).toBe(200);
    const quoteId = created.body.data!.id;

    const fetched = await op<{ lines: { unitPriceCentimes: number; listPriceCentimes: number | null; discountBp: number | null }[] }>('quotes.get', owner, { quoteId });
    expect(fetched.status).toBe(200);
    expect(fetched.body.data?.lines.map((l) => [l.unitPriceCentimes, l.listPriceCentimes, l.discountBp])).toEqual([
      [40500, 45000, 1000],
      [30400, 32000, 500],
    ]);

    const pdfRes = await app.inject({ method: 'POST', url: `/v1/documents/quote/${quoteId}/pdf`, headers: bearer(owner) });
    expect(pdfRes.statusCode).toBe(200);
    const { fileId } = pdfRes.json() as { fileId: string };
    const getRes = await app.inject({ method: 'GET', url: `/v1/files/${fileId}`, headers: bearer(owner) });
    expect(getRes.statusCode).toBe(200);
    const text = pdfText(getRes.rawPayload);
    expect(text).toContain('Rem. %');
    expect(text).toContain('450,00');
    expect(text).toContain('10 %');
    expect(text).toContain('320,00');
    expect(text).toContain('5 %');
  });
});
