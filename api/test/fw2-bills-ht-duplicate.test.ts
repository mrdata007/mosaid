// FW2 (UX audit 2026-12-01), lead follow-ups on #251, through the API on a migrated database:
// - MOS-UX-012: the Checker's bill lines carry their HT, computed by the server (checks.get and checks.waiting:
//   TTC line total minus its VAT), so the web never does money arithmetic;
// - MOS-UX-007: bills.list searched by reference compares as bills.confirm's duplicate_document does (case and outer
//   spaces ignored), so the warning while typing finds exactly what the confirmation will refuse.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Role } from '../../db/src/seed.js';
import { createTestDb, type TestDb } from '../../db/src/testing.js';
import { seedInvoicing, type InvoicingCo } from '../../db/test/fixtures/invoicing.js';
import type { DbPool } from '../src/db.js';
import type { Session, SessionResolver } from '../src/executor.js';
import { buildServer } from '../src/server.js';
import { bearer, poolFor, testConfig, mirrorSessions } from './helpers.js';

let t: TestDb;
let L: InvoicingCo;
let pool: DbPool;
let app: ReturnType<typeof buildServer>;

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
type Body = { data?: unknown; code?: string };
async function op(name: string, token: string, payload: object = {}): Promise<{ status: number; body: Body }> {
  const res = await app.inject({ method: 'POST', url: `/v1/op/${name}`, headers: bearer(token), payload });
  return { status: res.statusCode, body: res.json() as Body };
}
async function data<T>(name: string, token: string, payload: object = {}): Promise<T> {
  const r = await op(name, token, payload);
  if (r.status !== 200) throw new Error(`${name}: ${r.status} ${JSON.stringify(r.body)}`);
  return r.body.data as T;
}

/** A bill with its PDF (no Checker needed to confirm it). */
async function billWithFile(ref: string): Promise<string> {
  const fileId = randomUUID();
  await t.asUser(L.as('achats'), (q) => q("SELECT app.register_file($1, 'document', 'application/pdf', 1000, $2)", [fileId, 'b'.repeat(64)]));
  const { id } = await data<{ id: string }>('bills.propose', tok('achats'), {
    clientEventId: randomUUID(), fileId, kind: 'invoice',
    header: { supplierId: L.p.supplier, supplierRef: ref, invoiceDate: '2026-01-12', totalCentimes: 120000, vatCentimes: 20000 },
    lines: [{ description: 'Profilés alu', qty: 1, lineTotalCentimes: 120000, vatCentimes: 20000, vatRateBp: 2000 }],
  });
  return id;
}

beforeAll(async () => {
  t = await createTestDb();
  L = await seedInvoicing(t, 'Atelier FW2', { live: true });
  pool = poolFor(t, 4);
  app = buildServer({ db: pool, config: testConfig(), sessions: mirrorSessions(sessions) });
  await app.ready();
});
afterAll(async () => {
  await app.close();
  await pool.end();
  await t.db.close();
});

describe('FW2 MOS-UX-012: the HT of a bill line comes from the server', () => {
  it('checks.get sends htCentimes = TTC line total - VAT for each line', async () => {
    const { id } = await data<{ id: string }>('bills.propose', tok('achats'), {
      clientEventId: randomUUID(),
      header: { supplierId: L.p.supplier, supplierRef: 'HT-1', invoiceDate: '2026-01-10', totalCentimes: 180000, vatCentimes: 30000 },
      lines: [
        { description: 'Profilés', qty: 2, lineTotalCentimes: 120000, vatCentimes: 20000, vatRateBp: 2000 },
        { description: 'Joints', qty: 1, lineTotalCentimes: 60000, vatCentimes: 10000, vatRateBp: 2000 },
      ],
    });
    const { checkId } = await data<{ checkId: string }>('bills.request_check', tok('achats'), { billId: id });
    const got = await data<{ bill: { lines: { lineTotalCentimes: number; vatCentimes: number; unitPriceCentimes: number; htCentimes: number }[] } }>('checks.get', tok('checker'), { checkId });
    expect(got.bill.lines).toEqual([
      expect.objectContaining({ lineTotalCentimes: 120000, vatCentimes: 20000, unitPriceCentimes: 60000, htCentimes: 100000 }),
      expect.objectContaining({ lineTotalCentimes: 60000, vatCentimes: 10000, htCentimes: 50000 }),
    ]);
    // checks.waiting keeps its exact shape (money-a3 compares it whole): the lines as asked carry no HT
    const waiting = await data<{ id: string; bill: { lines: object[] } | null }[]>('checks.waiting', tok('checker'), { includePartnerName: true });
    expect(waiting.find((w) => w.id === checkId)!.bill!.lines[0]).not.toHaveProperty('htCentimes');
  });

  it('a check of another subject is returned as before (no bill lines added)', async () => {
    const waiting = await data<{ id: string; subjectType: string }[]>('checks.waiting', tok('checker'), {});
    const other = waiting.find((w) => w.subjectType !== 'supplier_invoice');
    if (!other) return;
    const got = await data<{ bill: unknown }>('checks.get', tok('checker'), { checkId: other.id });
    expect(got.bill).toBeNull();
  });
});

describe('FW2 MOS-UX-007: the reference search matches as duplicate_document does', () => {
  it('a posted FA-ALUM-2026-001 is found by " fa-alum-2026-001 ", and confirming that number again is refused', async () => {
    const posted = await billWithFile('FA-ALUM-2026-001');
    await data('bills.confirm', tok('achats'), { clientEventId: randomUUID(), billId: posted });
    const list = await data<{ rows: { id: string; supplierRef: string; status: string }[] }>('bills.list', tok('achats'), { search: { field: 'reference', text: ' fa-alum-2026-001 ' } });
    expect(list.rows.map((r) => [r.id, r.status])).toEqual([[posted, 'confirmed']]);
    // the same number in another case is what the server refuses: the search found exactly that one
    const again = await billWithFile('fa-alum-2026-001');
    const refused = await op('bills.confirm', tok('achats'), { clientEventId: randomUUID(), billId: again });
    expect(refused).toMatchObject({ status: 409, body: { code: 'duplicate_document' } });
    // another number is not found
    expect((await data<{ rows: unknown[] }>('bills.list', tok('achats'), { search: { field: 'reference', text: 'FA-ALUM-2026-002' } })).rows).toEqual([]);
  });
});
