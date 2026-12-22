// Instrument follow-up through the API (GCE gap rows 22, 27, 30, 37, 39; migration 1486): the portfolio
// filters of instruments.list, instruments.totals (integer centimes by status), the issued follow-up carried by
// instruments.alerts. (The Excel/CSV export has its own file: instrument-export.test.ts.)
// Read only: nothing here changes a payment state. Test values only.
import { randomUUID } from 'node:crypto';
import { instrumentsAlerts, isIssuedPaper, issuedFollowStatus, issuedList } from '@erp/contract';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Role } from '../../db/src/seed.js';
import { createTestDb, type TestDb } from '../../db/src/testing.js';
import { seedInvoicing, type InvoicingCo } from '../../db/test/fixtures/invoicing.js';
import { instrumentAccount } from '../../db/test/fixtures/issued-instruments.js';
import type { DbPool } from '../src/db.js';
import type { Session, SessionResolver } from '../src/executor.js';
import { buildServer } from '../src/server.js';
import { bearer, mirrorSessions, poolFor, testConfig } from './helpers.js';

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

type Row = { paymentId: string; amountCentimes: number; bankName: string | null; depositedOn?: string | null; bankAccountId?: string | null };
type Totals = { rows: { status: string; count: number; totalCentimes: number }[] };

beforeAll(async () => {
  t = await createTestDb();
  L = await seedInvoicing(t, 'Suivi effets API');
  pool = poolFor(t, 4);
  app = buildServer({ db: pool, config: testConfig(), sessions: mirrorSessions(sessions) });
  await app.ready();
  await pay('cheque', 100000, '2025-06-01', 'A-1', 'BMCE', '2025-06-05');
  await pay('cheque', 250000, '2025-06-02', 'A-2', 'CIH', '2025-06-10');
  await pay('lcn', 400000, '2025-06-03', 'A-3', 'BMCE', '2025-07-01');
});
afterAll(async () => {
  await app.close();
  await pool.end();
  await t.db.close();
});

describe('instruments.list filters', () => {
  it('no filter answers the whole portfolio, with the new depositedOn / bankAccountId keys', async () => {
    const rows = await data<Row[]>('instruments.list', tok('ventes'));
    expect(rows.map((r) => r.amountCentimes)).toEqual([100000, 250000, 400000]);
    expect(rows[0]).toMatchObject({ depositedOn: null, bankAccountId: null });
  });

  it('filters by bank, amount range and day ranges, all on the server', async () => {
    const ask = async (f: object) => (await data<Row[]>('instruments.list', tok('ventes'), f)).map((r) => r.amountCentimes);
    expect(await ask({ bankName: 'bmce' })).toEqual([100000, 400000]);
    expect(await ask({ minCentimes: 200000 })).toEqual([250000, 400000]);
    expect(await ask({ minCentimes: 100000, maxCentimes: 250000 })).toEqual([100000, 250000]);
    expect(await ask({ issueFrom: '2025-06-02', issueTo: '2025-06-02' })).toEqual([250000]);
    expect(await ask({ dueFrom: '2025-06-06', dueTo: '2025-06-30' })).toEqual([250000]);
    expect(await ask({ depositFrom: '2025-06-01' })).toEqual([]);
    expect(await ask({ bankAccountId: randomUUID() })).toEqual([]);
    expect(await ask({ statuses: ['cleared'] })).toEqual([]);
  });

  it('refuses a malformed filter (strict input), and money out keeps its right', async () => {
    expect((await call('instruments.list', tok('ventes'), { minCentimes: -5 })).status).toBe(400);
    expect((await call('instruments.list', tok('ventes'), { minCentimes: 1.5 })).status).toBe(400);
    expect((await call('instruments.list', tok('ventes'), { issueFrom: 'hier' })).status).toBe(400);
    expect((await call('instruments.list', tok('ventes'), { colour: 'red' })).status).toBe(400);
    expect(await call('instruments.list', tok('ventes'), { direction: 'out' })).toEqual({ status: 403, body: { code: 'forbidden_role' } });
  });
});

describe('instruments.totals', () => {
  it('integer centimes by status, all six statuses, following the filters', async () => {
    const all = await data<Totals>('instruments.totals', tok('ventes'));
    expect(all.rows.map((r) => r.status)).toEqual(['recorded', 'deposited', 'cleared', 'bounced', 'cancelled', 'endorsed']);
    expect(all.rows[0]).toEqual({ status: 'recorded', count: 3, totalCentimes: 750000 });
    expect(all.rows.slice(1).every((r) => r.count === 0 && r.totalCentimes === 0)).toBe(true);
    const bmce = await data<Totals>('instruments.totals', tok('ventes'), { bankName: 'BMCE' });
    expect(bmce.rows[0]).toEqual({ status: 'recorded', count: 2, totalCentimes: 500000 });
    expect(Number.isInteger(bmce.rows[0]!.totalCentimes)).toBe(true);
  });

  it('keeps the rights of instruments.list; an unknown key is refused', async () => {
    expect(await call('instruments.totals', tok('ventes'), { direction: 'out' })).toEqual({ status: 403, body: { code: 'forbidden_role' } });
    expect((await call('instruments.totals', tok('ventes'), { statuses: ['recorded'] })).status).toBe(400);
    expect((await data<Totals>('instruments.totals', tok('achats'), { direction: 'out' })).rows.every((r) => r.count === 0)).toBe(true);
  });
});

describe('instruments.alerts issuedFollowup', () => {
  it('is carried for supplier_payments.view, empty here, and null without it', async () => {
    const out = await data<{ issuedFollowup: { inCirculation: { count: number }; dueSoon: { items: unknown[] }; cashedThisMonth: { count: number } } | null }>(
      'instruments.alerts',
      tok('achats'),
    );
    expect(out.issuedFollowup).toMatchObject({ inCirculation: { count: 0 }, dueSoon: { items: [] }, cashedThisMonth: { count: 0 } });
    const ventes = await data<{ issuedFollowup: unknown }>('instruments.alerts', tok('ventes'));
    expect(ventes.issuedFollowup ?? null).toBeNull();
  });

  it('reflects supplier cheque/LCN and non-supplier outcomes recorded via /v1/instrument-print/outcome (#504)', async () => {
    const owner = tok('owner');
    const day = (await t.asAdmin((q) => q<{ d: string }>('SELECT app.today()::text AS d')))[0]!.d;
    const plus = (n: number) => new Date(Date.parse(day + 'T00:00:00Z') + n * 86_400_000).toISOString().slice(0, 10);
    const bankAccountId = await instrumentAccount(t, L);

    const chequeBook = (
      await data<{ id: string }>('instrument_books.create', owner, {
        clientEventId: randomUUID(),
        bankAccountId,
        kind: 'cheque',
        series: 'AFU',
        firstNumber: '0009001',
        lastNumber: '0009020',
      })
    ).id;
    const lcnBook = (
      await data<{ id: string }>('instrument_books.create', owner, {
        clientEventId: randomUUID(),
        bankAccountId,
        kind: 'lcn',
        series: 'AFL',
        firstNumber: '0000000201',
        lastNumber: '0000000220',
      })
    ).id;

    const savePaper = async (fields: object) =>
      (
        await data<{ id: string }>('issued.save', owner, {
          clientEventId: randomUUID(),
          wordsLang: 'fr',
          place: 'Rabat',
          issueDate: day,
          ...fields,
        })
      ).id;
    const printPost = async (path: string, payload: object) => {
      const res = await app.inject({ method: 'POST', url: `/v1/instrument-print/${path}`, headers: bearer(owner), payload });
      expect(res.statusCode, res.body).toBe(200);
      return res.json();
    };
    const give = (paperId: string, number: string) =>
      printPost('give', { clientEventId: randomUUID(), paperId, number, handwritten: true });
    const outcome = (paperId: string, kind: 'cashed' | 'rejected' | 'cancelled', reason?: string) =>
      printPost('outcome', { clientEventId: randomUUID(), paperId, outcome: kind, on: day, ...(reason ? { reason } : {}) });

    type IssuedFollowup = {
      inCirculation: { count: number; totalCentimes: number };
      dueSoon: { count: number; totalCentimes: number; items: { id: string; instrumentNumber: string }[] };
      cashedThisMonth: { count: number; totalCentimes: number };
    };
    const alerts = async () =>
      (await data<{ issuedFollowup: IssuedFollowup }>('instruments.alerts', tok('achats'), { asOf: day })).issuedFollowup;

    // Supplier cheque (cashed), supplier LCN (rejected), supplier cheque (cancelled)
    const s1 = await savePaper({ bookId: chequeBook, supplierId: L.p.supplier, amountCentimes: 110000, dueDate: plus(1) });
    const s2 = await savePaper({ bookId: lcnBook, supplierId: L.p.supplier, amountCentimes: 120000, dueDate: plus(2) });
    const s3 = await savePaper({ bookId: chequeBook, supplierId: L.p.supplier, amountCentimes: 130000, dueDate: plus(1) });
    await give(s1, '0009001');
    await give(s2, '0000000201');
    await give(s3, '0009002');

    const beforeOutcomes = await alerts();
    expect(beforeOutcomes.inCirculation).toEqual({ count: 3, totalCentimes: 360000 });
    expect(beforeOutcomes.dueSoon.count).toBe(3);
    expect(beforeOutcomes.dueSoon.totalCentimes).toBe(360000);
    expect(beforeOutcomes.cashedThisMonth).toEqual({ count: 0, totalCentimes: 0 });

    await outcome(s1, 'cashed');
    await outcome(s2, 'rejected', 'Provision insuffisante');
    await outcome(s3, 'cancelled');

    const afterSupplier = await alerts();
    expect(afterSupplier.inCirculation).toEqual({ count: 0, totalCentimes: 0 });
    expect(afterSupplier.dueSoon).toEqual({ count: 0, totalCentimes: 0, items: [] });
    expect(afterSupplier.cashedThisMonth).toEqual({ count: 1, totalCentimes: 110000 });

    // Non-supplier cheques: cashed, rejected, cancelled
    const n1 = await savePaper({ bookId: chequeBook, payeeName: 'Tiers 1', amountCentimes: 140000, dueDate: plus(1) });
    const n2 = await savePaper({ bookId: chequeBook, payeeName: 'Tiers 2', amountCentimes: 150000, dueDate: plus(2) });
    const n3 = await savePaper({ bookId: chequeBook, payeeName: 'Tiers 3', amountCentimes: 160000, dueDate: plus(2) });
    await give(n1, '0009003');
    await give(n2, '0009004');
    await give(n3, '0009005');
    await outcome(n1, 'cashed');
    await outcome(n2, 'rejected', 'Signature non conforme');
    await outcome(n3, 'cancelled');

    const afterNonSupplier = await alerts();
    expect(afterNonSupplier.inCirculation).toEqual({ count: 0, totalCentimes: 0 });
    expect(afterNonSupplier.dueSoon).toEqual({ count: 0, totalCentimes: 0, items: [] });
    expect(afterNonSupplier.cashedThisMonth).toEqual({ count: 2, totalCentimes: 250000 });
  });
});

describe('issued.list, issuedFollowup and circulationVsBalance count the same cheques (1596)', () => {
  it('supplier payments by cheque / LCN are listed and counted; a cheque written here and recorded as a payment is one', async () => {
    const owner = tok('owner');
    const today = (await t.asAdmin((q) => q<{ d: string }>('SELECT app.today()::text AS d')))[0]!.d;
    // what the web does with an answer: the strict contract, unknown keys refused
    const read = async (who: string) => {
      const rows = issuedList.output.parse(await data('issued.list', who));
      const alerts = instrumentsAlerts.output.parse(await data('instruments.alerts', who, { asOf: today }));
      const out = rows.filter((r) => issuedFollowStatus(r) === 'in_circulation');
      const sum = (of: typeof out) => ({ count: of.length, totalCentimes: of.reduce((n, r) => n + r.amountCentimes, 0) });
      const box = alerts.circulationVsBalance!;
      expect(alerts.issuedFollowup!.inCirculation).toEqual(sum(out));
      expect({ count: box.inCirculationCount, totalCentimes: box.inCirculationCentimes }).toEqual(sum(out.filter((r) => r.kind === 'cheque')));
      return { rows, out };
    };
    const paySupplier = async (method: 'cheque' | 'lcn', amountCentimes: number, instrumentNumber: string, dueDate?: string) =>
      (await data<{ id: string }>('supplier_payments.record', owner, {
        clientEventId: randomUUID(), supplierId: L.p.supplier, method, amountCentimes, paidOn: today, instrument: { instrumentNumber, ...(dueDate ? { dueDate } : {}) },
      })).id;
    const before = await read(owner);
    expect(before.rows.every(isIssuedPaper)).toBe(true);

    const cheque = await paySupplier('cheque', 91000, 'CHQ 77');
    const lcn = await paySupplier('lcn', 92000, 'LCN 78', today);
    const alone = await read(tok('achats'));
    expect(alone.out.map((r) => r.id).sort()).toEqual([...before.out.map((r) => r.id), cheque, lcn].sort());
    expect(alone.rows.filter((r) => !isIssuedPaper(r)).map((r) => [r.id, r.leafNumber, r.payeeName, r.issueDate, r.dueDate]).sort()).toEqual(
      [[cheque, 'CHQ 77', 'Fournisseur 1', today, null], [lcn, 'LCN 78', 'Fournisseur 1', today, today]].sort());

    // « Préparer un chèque »: a free payee, handed over; then the owner records the supplier payment with its number
    const books = await data<{ id: string; kind: string }[]>('instrument_books.list', owner);
    const paper = (await data<{ id: string }>('issued.save', owner, {
      clientEventId: randomUUID(), bookId: books.find((b) => b.kind === 'cheque')!.id, payeeName: 'Vernis Rif', amountCentimes: 93000,
      wordsLang: 'fr', place: 'Rabat', issueDate: today,
    })).id;
    const number = (await data<{ leafNumber: string }>('issued.get', owner, { id: paper })).leafNumber;
    const res = await app.inject({ method: 'POST', url: '/v1/instrument-print/give', headers: bearer(owner), payload: { clientEventId: randomUUID(), paperId: paper, number, handwritten: true } });
    expect(res.statusCode, res.body).toBe(200);
    const payment = await paySupplier('cheque', 93000, number);
    const both = await read(owner);
    expect(both.out).toHaveLength(alone.out.length + 1);
    expect(both.rows.find((r) => r.id === paper)).toMatchObject({ leafNumber: number, state: 'given', outcome: null });
    expect(both.rows.some((r) => r.id === payment)).toBe(false);

    // the bank debits the payment: its paper is cashed, and leaves the header and the box together
    await data('supplier_payments.set_status', owner, { clientEventId: randomUUID(), paymentId: payment, status: 'cleared', statusOn: today });
    const cashed = await read(owner);
    expect(cashed.out).toHaveLength(alone.out.length);
    expect(cashed.rows.find((r) => r.id === paper)).toMatchObject({ outcome: 'cashed', outcomeOn: today });
    expect(await call('issued.list', tok('ventes'))).toEqual({ status: 403, body: { code: 'forbidden_role' } });
  });
});
