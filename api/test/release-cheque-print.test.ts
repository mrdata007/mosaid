// Release-bar API flow tests: CHEQUE / LCN BOOKS, DRAFT ISSUANCE & SPECIMEN PRINT (B1-B3 on origin/main)
// Covers workflow catalogue rows for:
//   - Issued cheque/LCN books, draft issuance with RAS reservation, over-allocation block, cancel & PIN-gated leaf void
//   - Cheque/LCN printer profile calibration & specimen PDF delivery (bank-code detection without RIB leak, scale/position
//     specimens, confirmation, nudge invalidation, and B3 refusal of live mode before B4/handover merges)
// Synthetic Moroccan test values only.
import { createHash, randomUUID } from 'node:crypto';
import { DEFAULT_PRINT_PROFILE } from '@erp/contract';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDb, type TestDb } from '../../db/src/testing.js';
import { seedInvoicing, type InvoicingCo } from '../../db/test/fixtures/invoicing.js';
import { instrumentBill } from '../../db/test/fixtures/issued-instruments.js';
import type { DbPool } from '../src/db.js';
import { buildServer } from '../src/server.js';
import { bearer, fakeSessions, poolFor, testConfig } from './helpers.js';

let db: TestDb;
let a: InvoicingCo;
let b: InvoicingCo;
let pool: DbPool;
let app: ReturnType<typeof buildServer>;
let bankAccountId = '';
let chequeBookId = '';

const rib = '007000000000000000006789';
const settings = { ...DEFAULT_PRINT_PROFILE, sheet: 'exact' as const };

async function op(name: string, who: string, payload: object = {}, lang = 'fr') {
  const res = await app.inject({
    method: 'POST',
    url: `/v1/op/${name}`,
    headers: { ...bearer(who), 'accept-language': lang },
    payload,
  });
  return { status: res.statusCode, body: res.json() as { data?: unknown; code?: string; detail?: string } };
}
async function print(path: string, payload: object = {}, who = 'buyer') {
  return app.inject({
    method: 'POST',
    url: `/v1/instrument-print/${path}`,
    headers: bearer(who),
    payload,
  });
}

beforeAll(async () => {
  db = await createTestDb();
  a = await seedInvoicing(db, 'Atelier Chèques Fictif A');
  b = await seedInvoicing(db, 'Atelier Chèques Fictif B');
  pool = poolFor(db, 2);

  const ctx = (co: InvoicingCo, role: keyof typeof co.co.userIds) => ({ ...co.as(role), deviceId: co.co.deviceId });
  app = buildServer({
    db: pool,
    config: testConfig({ filesMasterKey: { id: 'rel-cheque-print', key: Buffer.alloc(32, 8) } }),
    sessions: fakeSessions({
      owner: { ...ctx(a, 'owner'), pinVerifiedAt: new Date() },
      buyer: ctx(a, 'achats'),
      buyerWithPin: { ...ctx(a, 'achats'), pinVerifiedAt: new Date() },
      reader: ctx(a, 'comptable_lecture'),
      readerWithPin: { ...ctx(a, 'comptable_lecture'), pinVerifiedAt: new Date() },
      office: ctx(a, 'office'),
      other: { ...ctx(b, 'owner'), pinVerifiedAt: new Date() },
      shop: { ...ctx(a, 'owner'), isShop: true },
    }),
  });
  await app.ready();

  const bank = await op('bank_accounts.add', 'owner', {
    clientEventId: randomUUID(),
    label: 'Compte principal fictif',
    bankName: 'Banque Fictive',
    rib,
  });
  expect(bank.status, JSON.stringify(bank.body)).toBe(200);
  bankAccountId = (bank.body.data as { id: string }).id;
}, 300_000);

afterAll(async () => {
  await app?.close();
  await pool?.end();
  await db?.db.close();
});

describe('release-cheque-print: books, draft issuance, leaf void & specimen calibration', () => {
  it('issued cheque/LCN books: create book, reserve supplier bill with RAS, block over-allocation, cancel, and void leaf with PIN', async () => {
    // Bank accounts list exposes labels only (never RIB)
    const accounts = await op('instrument_books.accounts', 'buyer');
    expect(accounts.status).toBe(200);
    expect(JSON.stringify(accounts.body)).not.toContain(rib);

    // Create cheque book
    const createdBook = await op('instrument_books.create', 'buyer', {
      clientEventId: randomUUID(),
      kind: 'cheque',
      bankAccountId,
      series: 'REL',
      firstNumber: '0000500',
      lastNumber: '0000504',
    });
    expect(createdBook.status, JSON.stringify(createdBook.body)).toBe(200);
    chequeBookId = (createdBook.body.data as { id: string }).id;

    // Prepare draft cheque allocating a supplier bill with RAS withholding
    const documentId = await instrumentBill(db, a, 120_000, 20_000, 'EQUIPMENT_WORKS');
    const fiscal = { grossCentimes: 120_000, certificateRef: 'RAS-REL-01' };
    const draftInput = {
      clientEventId: randomUUID(),
      bookId: chequeBookId,
      supplierId: a.p.supplier,
      payeeName: 'Fournisseur Fictif SARL',
      place: 'Rabat',
      issueDate: '2026-09-10',
      amountCentimes: 100_000,
      allocations: [{ documentId, amountCentimes: 100_000, fiscal }],
    };

    // Future date on cheque refused with bilingual legal error
    expect(await op('issued.save', 'buyer', { ...draftInput, clientEventId: randomUUID(), issueDate: '2099-01-01' })).toMatchObject({
      status: 400,
      body: { code: 'cheque_future_date' },
    });

    const saved = await op('issued.save', 'buyer', draftInput);
    expect(saved.status, JSON.stringify(saved.body)).toBe(200);
    const issuedId = (saved.body.data as { id: string }).id;
    // Replay idempotency
    expect(await op('issued.save', 'buyer', draftInput)).toEqual(saved);

    // Reservation includes gross RAS amount and blocks a second cheque on the same bill
    expect(await op('issued.document_reserved', 'reader', { documentId })).toEqual({ status: 200, body: { data: { reservedCentimes: 120_000 } } });
    expect(await op('issued.save', 'buyer', { ...draftInput, clientEventId: randomUUID() })).toMatchObject({
      status: 400,
      body: { code: 'over_allocated' },
    });

    // Cancel frees reservation
    expect(await op('issued.cancel', 'buyer', { id: issuedId, reason: 'Erreur bénéficiaire' })).toEqual({ status: 200, body: { data: { ok: true } } });
    expect(await op('issued.document_reserved', 'reader', { documentId })).toEqual({ status: 200, body: { data: { reservedCentimes: 0 } } });

    // Void leaf requires fresh PIN and cheques.issue; accountant/office/shop/other tenant walls hold
    const book = await op('instrument_books.get', 'reader', { id: chequeBookId });
    const freeLeaf = (book.body.data as { leaves: { id: string; state: string }[] }).leaves.find((l) => l.state === 'free')!;
    const voidInput = { leafId: freeLeaf.id, state: 'lost', reason: 'Feuillet perdu test' };
    expect(await op('leaves.void', 'readerWithPin', voidInput)).toMatchObject({ status: 403, body: { code: 'forbidden_role' } });
    expect(await op('leaves.void', 'buyer', voidInput)).toMatchObject({ status: 401, body: { code: 'pin_required' } });
    expect(await op('leaves.void', 'buyerWithPin', voidInput)).toEqual({ status: 200, body: { data: { ok: true } } });
    expect(await op('instrument_books.get', 'other', { id: chequeBookId })).toMatchObject({ status: 404, body: { code: 'not_found' } });
    expect(await op('issued.list', 'office')).toMatchObject({ status: 403, body: { code: 'forbidden_role' } });
    expect(await op('issued.list', 'shop')).toMatchObject({ status: 403, body: { code: 'forbidden_role' } });
  });

  it('cheque/LCN printer calibration & specimen PDF: resolve bank code without leaking RIB, deliver scale & position specimens, and enforce B3 live-print guard', async () => {
    const printer = 'Imprimante Bureau Fictive';

    // Lookup resolves bank code 007 (Attijariwafa) from sealed RIB without leaking RIB
    const lookup = await print('profile', { bookId: chequeBookId, printer });
    expect(lookup.statusCode).toBe(200);
    expect(lookup.json()).toMatchObject({ id: null, bankCode: '007', bankFamily: 'Attijariwafa', layout: { kind: 'cheque' }, scaleOk: false, calibrated: false });
    expect(lookup.body).not.toContain(rib);

    // Role & tenant walls
    expect((await print('profile', { bookId: chequeBookId, printer }, 'other')).statusCode).toBe(404);
    expect((await print('profile', { bookId: chequeBookId, printer }, 'reader')).statusCode).toBe(403);
    expect((await print('profile', { bookId: chequeBookId, printer }, 'shop')).statusCode).toBe(403);

    // Save profile
    const savedProfile = await print('profile/save', { bookId: chequeBookId, printer, settings });
    expect(savedProfile.statusCode, savedProfile.body).toBe(200);
    const profileId = (savedProfile.json() as { id: string }).id;

    // Position specimen blocked until scale specimen is delivered & confirmed
    expect((await print('specimen', { profileId, mode: 'position', lang: 'fr' })).json()).toMatchObject({ code: 'profile_uncalibrated' });

    // Scale specimen -> PDF -> confirm
    const scaleJob = ((await print('specimen', { profileId, mode: 'scale', lang: 'fr' })).json() as { id: string }).id;
    const scalePdf = await print(`${scaleJob}/pdf`);
    expect(scalePdf.statusCode).toBe(200);
    expect(scalePdf.headers['content-type']).toBe('application/pdf');
    expect(scalePdf.headers['cache-control']).toContain('no-store');
    expect(scalePdf.rawPayload.subarray(0, 5).toString()).toBe('%PDF-');
    const [recorded] = await db.asAdmin((q) => q<{ sha256: string }>('SELECT sha256 FROM print_jobs WHERE id = $1', [scaleJob]));
    expect(recorded!.sha256).toBe(createHash('sha256').update(scalePdf.rawPayload).digest('hex'));
    expect((await print(`${scaleJob}/confirm`)).statusCode).toBe(200);

    // Position specimen -> PDF -> confirm against real leaf -> calibrated = true
    const posJob = ((await print('specimen', { profileId, mode: 'position', lang: 'fr' })).json() as { id: string }).id;
    expect((await print(`${posJob}/pdf`)).statusCode).toBe(200);
    expect((await print(`${posJob}/confirm`)).json()).toMatchObject({ code: 'profile_uncalibrated' });
    expect((await print(`${posJob}/confirm`, { checkedAgainstRealLeaf: true })).statusCode).toBe(200);
    expect((await print('profile', { bookId: chequeBookId, printer })).json()).toMatchObject({ id: profileId, scaleOk: true, calibrated: true });

    // Nudging settings invalidates calibration; B3 refuses mode=live on specimen endpoint
    expect((await print('profile/save', { bookId: chequeBookId, printer, settings: { ...settings, dx: 5 } })).json()).toMatchObject({
      id: profileId,
      scaleOk: true,
      calibrated: false,
    });
    expect((await print('specimen', { profileId, mode: 'live', lang: 'fr' })).statusCode).toBe(400);
  });
});
