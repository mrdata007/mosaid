import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { createTestDb, type TestDb } from '../../db/src/testing.js';
import { seedInvoicing, type InvoicingCo } from '../../db/test/fixtures/invoicing.js';
import { instrumentAccount, instrumentBill } from '../../db/test/fixtures/issued-instruments.js';
import { buildServer } from '../src/server.js';
import { bearer, fakeSessions, poolFor, testConfig } from './helpers.js';

let db: TestDb;
let a: InvoicingCo;
let pool: ReturnType<typeof poolFor>;
let app: ReturnType<typeof buildServer>;
let account: string;
const empty = { clientEventId: randomUUID(), kind: 'cheque', firstNumber: '0000500', lastNumber: '0000502' };

beforeAll(async () => {
  db = await createTestDb();
  a = await seedInvoicing(db, 'Carnet API A');
  const b = await seedInvoicing(db, 'Carnet API B');
  account = await instrumentAccount(db, a);
  const session = (co: InvoicingCo, role: keyof typeof co.co.userIds) => ({ ...co.as(role), deviceId: co.co.deviceId });
  pool = poolFor(db);
  app = buildServer({ db: pool, config: testConfig(), sessions: fakeSessions({
    buyer: session(a, 'achats'), reader: session(a, 'comptable_lecture'), office: session(a, 'office'),
    buyerWithPin: { ...session(a, 'achats'), pinVerifiedAt: new Date() },
    readerWithPin: { ...session(a, 'comptable_lecture'), pinVerifiedAt: new Date() },
    other: session(b, 'owner'), shop: { ...session(a, 'owner'), isShop: true },
  }) });
  await app.ready();
});
afterAll(async () => {
  await app?.close(); await pool?.end(); await db?.db.close();
});

async function op(name: string, who: string, payload: object = {}) {
  const response = await app.inject({ method: 'POST', url: '/v1/op/' + name, headers: bearer(who), payload });
  return { status: response.statusCode, body: response.json() };
}
async function createBook(series: string) {
  const book = await op('instrument_books.create', 'buyer', { ...empty, clientEventId: randomUUID(), bankAccountId: account, series });
  expect(book).toMatchObject({ status: 200, body: { data: { id: expect.any(String) } } });
  return book.body.data.id as string;
}

it('returns the centime-exact RAS reservation and identifies the paper blocking the next cheque', async () => {
  const bookId = await createBook('RAS');
  const documentId = await instrumentBill(db, a, 120000, 20000, 'EQUIPMENT_WORKS');
  const fiscal = { grossCentimes: 120000, certificateRef: 'RAS-200' };
  const input = { clientEventId: randomUUID(), bookId, supplierId: a.p.supplier, payeeName: 'Fournisseur essai',
    place: 'Rabat', issueDate: '2026-09-10', amountCentimes: 100000,
    allocations: [{ documentId, amountCentimes: 100000, fiscal }] };
  const created = await op('issued.save', 'buyer', input);
  expect(created.status).toBe(200);
  const id = created.body.data.id as string;
  expect(await op('issued.save', 'buyer', input)).toEqual(created);
  expect(await op('issued.get', 'reader', { id })).toMatchObject({ status: 200, body: { data: {
    state: 'prepared', leafNumber: '0000500', amountCentimes: 100000, wordsText: null, paymentId: null,
    allocations: [{ documentId, amountCentimes: 100000, grossCentimes: 120000, fiscal }],
  } } });
  expect(await op('issued.document_reserved', 'reader', { documentId })).toEqual({ status: 200, body: { data: { reservedCentimes: 120000 } } });
  expect(await op('issued.save', 'buyer', { ...input, clientEventId: randomUUID() })).toEqual({
    status: 400, body: { code: 'over_allocated', detail: id + ' 0000500' },
  });
  expect(await op('issued.cancel', 'buyer', { id, reason: 'Doublon' })).toEqual({ status: 200, body: { data: { ok: true } } });
  expect((await op('issued.get', 'reader', { id })).body.data).toMatchObject({
    state: 'cancelled', preparedBy: a.co.userIds.achats, preparedAt: expect.any(String),
    cancelledBy: a.co.userIds.achats, cancelledAt: expect.any(String), cancelReason: 'Doublon',
  });
  expect(await op('issued.document_reserved', 'reader', { documentId })).toEqual({ status: 200, body: { data: { reservedCentimes: 0 } } });
});

it('allows the accountant to read the book, honours issuer and shop restrictions and exposes only bank labels', async () => {
  const expectedAccounts = { status: 200, body: { data: [{ id: account, label: 'Compte essai', bankName: 'Banque essai' }] } };
  expect(await op('instrument_books.accounts', 'buyer')).toEqual(expectedAccounts);
  // #509: read-only user with supplier_payments.view sees bank labels on Carnets, still 403 on create/edit.
  expect(await op('instrument_books.accounts', 'reader')).toEqual(expectedAccounts);
  expect(await op('instrument_books.accounts', 'office')).toEqual({ status: 403, body: { code: 'forbidden_role' } });
  expect(await op('instrument_books.accounts', 'shop')).toEqual({ status: 403, body: { code: 'forbidden_role' } });
  expect(await op('instrument_books.create', 'reader', { ...empty, clientEventId: randomUUID(), bankAccountId: account, series: 'DENY' }))
    .toEqual({ status: 403, body: { code: 'forbidden_role' } });
  const id = await createBook('VOID');
  const first = await op('instrument_books.get', 'reader', { id });
  expect(first.status).toBe(200);
  expect(first.body.data).toMatchObject({ createdBy: a.co.userIds.achats, createdAt: expect.any(String) });
  const leafId = first.body.data.leaves[0].id as string;
  const voidLeaf = { leafId, state: 'lost', reason: 'Perte déclarée' };
  expect(await op('leaves.void', 'readerWithPin', voidLeaf)).toEqual({ status: 403, body: { code: 'forbidden_role' } });
  for (const state of ['spoiled', 'lost']) {
    expect(await op('leaves.void', 'buyer', { ...voidLeaf, state })).toEqual({ status: 401, body: { code: 'pin_required' } });
  }
  expect((await op('instrument_books.get', 'reader', { id })).body.data.leaves[0].state).toBe('free');
  expect(await op('leaves.void', 'buyerWithPin', voidLeaf)).toEqual({ status: 200, body: { data: { ok: true } } });
  expect((await op('instrument_books.get', 'reader', { id })).body.data.leaves[0]).toMatchObject({
    id: leafId, state: 'lost', spoiledReason: 'Perte déclarée', spoiledBy: a.co.userIds.achats, spoiledAt: expect.any(String),
  });
  expect(await op('instrument_books.get', 'other', { id })).toEqual({ status: 404, body: { code: 'not_found' } });
  expect(await op('issued.list', 'office')).toEqual({ status: 403, body: { code: 'forbidden_role' } });
  expect(await op('issued.list', 'shop')).toEqual({ status: 403, body: { code: 'forbidden_role' } });
  expect(await op('instrument_books.create', 'buyer', { ...empty, bankAccountId: account, series: 'VOID' }))
    .toEqual({ status: 409, body: { code: 'number_taken' } });
});
