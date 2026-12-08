// 1483 Bank letters, API half: POST /v1/bank-letters/*. The ordre de virement (OV-YYYY-NNNN) and the demande de chéquier
// (DC-YYYY-NNNN) as real PDFs: letterhead, bank, RIBs, total in figures and words, gap-free numbers, reprint with a reason,
// the refusals (RIB, mixed accounts, rights, other company) and the audit trail.
import { createHash, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { openPg } from '../../db/src/db.js';
import { seedCompany, type SeededCompany } from '../../db/src/seed.js';
import { createTestDb, type TestDb } from '../../db/src/testing.js';
import { buildServer } from '../src/server.js';
import { bearer, fakeSessions, poolFor, testConfig } from './helpers.js';

let db: TestDb;
let co: SeededCompany;
let other: SeededCompany;
let pool: ReturnType<typeof poolFor>;
let app: ReturnType<typeof buildServer>;
let bank1: string;
let bank2: string;
let supplierA: string;
let supplierB: string;
const year = new Date().getFullYear();
const today = new Date().toISOString().slice(0, 10);
const sessionHash = (n: string) => createHash('sha256').update('bank-letters-' + n).digest('hex');
// The published iban.com example RIB (key 21) and a second one built with the same MOD 97 rule.
const RIB1 = '011519000001205000534921';
const key = (first22: string) => String(97n - ((BigInt(first22) * 100n) % 97n)).padStart(2, '0');
const RIB2 = '0070000000000000000067' + key('0070000000000000000067');
const RIB_S1 = '0640000000000000000011' + key('0640000000000000000011');

const post = (path: string, payload: object = {}, who = 'owner') =>
  app.inject({ method: 'POST', url: '/v1/bank-letters/' + path, payload, headers: bearer(who) });
const op = (name: string, payload: object, who = 'owner') =>
  app.inject({ method: 'POST', url: '/v1/op/' + name, payload, headers: bearer(who) });

const WIN = new Map([[0x97, '—'], [0x96, '–'], [0x92, '’'], [0x80, '€'], [0xb0, '°']]);
function pdfText(buf: Buffer): string {
  const pieces: string[] = [];
  for (const m of buf.toString('latin1').matchAll(/\[((?:<[0-9a-fA-F]*>\s*-?[\d.]*\s*)+)\]\s*TJ/g)) {
    let piece = '';
    for (const h of m[1]!.matchAll(/<([0-9a-fA-F]*)>/g)) for (const b of Buffer.from(h[1]!, 'hex')) piece += WIN.get(b) ?? String.fromCharCode(b);
    pieces.push(piece);
  }
  return pieces.join('\n');
}

async function supplier(c: SeededCompany, name: string): Promise<string> {
  const [r] = await db.asUser({ companyId: c.companyId, userId: c.userIds.owner, deviceId: c.deviceId }, (q) =>
    q<{ id: string }>(`SELECT app.create_supplier($1, 'test/f.jpg')::text AS id`, [name]));
  return r!.id;
}
async function transfer(supplierId: string, amount: number, bankAccountId: string, who = 'owner'): Promise<string> {
  const res = await op('supplier_payments.record', { clientEventId: randomUUID(), supplierId, method: 'transfer', amountCentimes: amount, paidOn: today, bankAccountId }, who);
  expect(res.statusCode, res.body).toBe(200);
  return res.json().data.id as string;
}
const order = (paymentIds: string[], extra: object = {}, who = 'owner') =>
  post('transfer-order', { clientEventId: randomUUID(), paymentIds, city: 'Casablanca', agency: 'Maarif', ...extra }, who);
const numberOf = (res: { headers: Record<string, unknown> }) => String(res.headers['x-bank-letter-number']);

beforeAll(async () => {
  db = await createTestDb();
  co = await seedCompany(db, 'Atelier lettres');
  other = await seedCompany(db, 'Autre atelier');
  pool = poolFor(db);
  const ctx = (c: SeededCompany, role: keyof SeededCompany['userIds']) => ({ companyId: c.companyId, userId: c.userIds[role], deviceId: c.deviceId });
  for (const [token, c, role] of [['owner', co, 'owner'], ['buyer', co, 'achats'], ['reader', co, 'comptable_lecture'], ['sales', co, 'ventes'], ['other', other, 'owner']] as const) {
    await db.asAdmin((q) => q(`INSERT INTO auth.sessions (token_hash,company_id,user_id,device_id,expires_at,pin_verified_at)
      VALUES ($1,$2,$3,$4,now()+interval '1 hour',now())`, [sessionHash(token), c.companyId, c.userIds[role], c.deviceId]));
  }
  app = buildServer({
    db: pool, config: testConfig({ filesMasterKey: { id: 'specimen', key: Buffer.alloc(32, 8) } }),
    sessions: fakeSessions({
      owner: { ...ctx(co, 'owner'), pinVerifiedAt: new Date(), customerSessionHash: sessionHash('owner') },
      buyer: { ...ctx(co, 'achats'), pinVerifiedAt: new Date(), customerSessionHash: sessionHash('buyer') },
      reader: { ...ctx(co, 'comptable_lecture'), pinVerifiedAt: new Date(), customerSessionHash: sessionHash('reader') },
      sales: { ...ctx(co, 'ventes'), pinVerifiedAt: new Date(), customerSessionHash: sessionHash('sales') },
      other: { ...ctx(other, 'owner'), pinVerifiedAt: new Date(), customerSessionHash: sessionHash('other') },
    }),
  });
  await app.ready();
  await db.asAdmin((q) => q(`INSERT INTO company_legal_details (company_id, legal_name, legal_form, ice, tax_id, trade_register, trade_register_city, address, city)
    VALUES ($1, 'Atelier lettres SARL', 'SARL', '001122334000055', '12345678', '98765', 'Casablanca', '12 rue des Artisans', 'Casablanca')`, [co.companyId]));
  for (const [label, rib] of [['Compte principal', RIB1], ['Compte secondaire', RIB2]] as const) {
    const res = await op('bank_accounts.add', { clientEventId: randomUUID(), label, bankName: 'Banque test', rib });
    expect(res.statusCode, res.body).toBe(200);
    if (rib === RIB1) bank1 = res.json().data.id; else bank2 = res.json().data.id;
  }
  supplierA = await supplier(co, 'Bois du Nord SARL');
  supplierB = await supplier(co, 'Quincaillerie Atlas');
}, 120_000);
afterAll(async () => {
  await app?.close();
  await pool?.end();
  await db?.db.close();
});

it('validates a supplier RIB: 24 digits (spaces allowed) and a good key, nothing else is stored', async () => {
  for (const bad of ['0115 1900 0001 2050 0053 49', RIB1.slice(0, 22) + '00', 'ABCDEFGHIJKLMNOPQRSTUVWX', RIB1 + '1', '']) {
    const res = await post('supplier-rib', { supplierId: supplierA, rib: bad });
    expect(res.statusCode, bad).toBe(400);
    expect(res.json()).toEqual({ code: 'invalid_input' });
  }
  const ok = await post('supplier-rib', { supplierId: supplierA, rib: '011 519 0000012050005349 21', bankName: 'BMCE' });
  expect(ok.statusCode, ok.body).toBe(200);
  expect((await post('supplier-rib', { supplierId: supplierB, rib: RIB_S1 })).statusCode).toBe(200);
  const stored = await db.asAdmin((q) => q<{ rib: string }>('SELECT rib FROM public.supplier_bank_details WHERE supplier_id = $1', [supplierA]));
  expect(stored).toEqual([{ rib: RIB1 }]);
});

it('previews the order and makes the PDF: letterhead, bank, RIBs, 12 345,67 in figures and words, OV-YYYY-0001', async () => {
  const p1 = await transfer(supplierA, 1234567, bank1);
  const preview = await post('transfer-order/preview', { paymentIds: [p1] });
  expect(preview.statusCode, preview.body).toBe(200);
  const body = preview.json();
  expect(body).toMatchObject({ totalCentimes: 1234567, defaultCity: 'Casablanca', debit: { label: 'Compte principal', ribLast4: expect.any(String) } });
  expect(body.totalWordsFr).toMatch(/douze mille trois cent quarante-cinq dirhams et soixante-sept centimes/);
  expect(body.lines[0]).toMatchObject({ beneficiary: 'Bois du Nord SARL', rib: RIB1, ribOk: true, bankName: 'BMCE' });
  expect(JSON.stringify(body)).not.toContain('rib_enc'); // the sealed envelope never reaches the browser

  const res = await order([p1]);
  expect(res.statusCode, res.body).toBe(200);
  expect(res.headers['content-type']).toContain('application/pdf');
  expect(numberOf(res)).toBe(`OV-${year}-0001`);
  const text = pdfText(res.rawPayload);
  expect(text).toContain('Atelier lettres SARL');
  expect(text).toContain('ICE : 001122334000055');
  expect(text).toContain('Banque test');
  expect(text).toContain('Agence : Maarif');
  expect(text).toContain(`Objet : Ordre de virement N° OV-${year}-0001`);
  expect(text).toContain('Par le débit de notre compte n° 011 519 0000012050005349 21');
  expect(text).toContain('Bois du Nord SARL');
  expect(text).toContain('12 345,67');
  expect(text).toContain('douze mille trois cent quarante-cinq dirhams et soixante-sept centimes');
  expect(text).toContain('Le gérant');
  // The letter is a document: the payment is untouched.
  const pay = await db.asAdmin((q) => q<{ status: string }>('SELECT status FROM public.payments WHERE id = $1', [p1]));
  expect(pay[0]!.status).toBe('cleared');
});

it('numbers gap-free: a refused order consumes nothing; a replay and a reprint keep the number', async () => {
  const noRib = await supplier(co, 'Fournisseur sans RIB');
  const pBad = await transfer(noRib, 5000, bank1);
  const refused = await order([pBad]);
  expect(refused.statusCode).toBe(409);
  expect(refused.json()).toEqual({ code: 'rib_missing', detail: 'Fournisseur sans RIB' });

  const p2 = await transfer(supplierB, 99900, bank1);
  const event = randomUUID();
  const made = await order([p2], {}, 'buyer'); // achats records supplier payments
  expect(made.statusCode, made.body).toBe(200);
  expect(numberOf(made)).toBe(`OV-${year}-0002`);
  const id = String(made.headers['x-bank-letter-id']);

  // The same event again: the same letter, nothing new.
  const replayBody = { clientEventId: event, paymentIds: [await transfer(supplierA, 100, bank1)], city: 'Rabat' };
  const first = await post('transfer-order', replayBody);
  const again = await post('transfer-order', replayBody);
  expect(numberOf(first)).toBe(`OV-${year}-0003`);
  expect(numberOf(again)).toBe(`OV-${year}-0003`);
  const prints = await db.asAdmin((q) => q<{ n: number }>('SELECT count(*)::int AS n FROM public.bank_letter_prints WHERE letter_id = $1', [String(first.headers['x-bank-letter-id'])]));
  expect(prints[0]!.n).toBe(1);

  // A payment already in an order cannot be ordered twice.
  const dup = await order(JSON.parse(JSON.stringify(replayBody.paymentIds)));
  expect(dup.statusCode).toBe(409);
  expect(dup.json()).toEqual({ code: 'already_in_letter', detail: `OV-${year}-0003` });

  // Reprint: a reason is asked; the number stays; every print is one row with its reason.
  expect((await post(`${id}/reprint`, {})).statusCode).toBe(400);
  expect((await post(`${id}/reprint`, { reason: 'x' })).statusCode).toBe(400);
  const reprint = await post(`${id}/reprint`, { reason: 'Premier exemplaire taché' }, 'buyer');
  expect(reprint.statusCode, reprint.body).toBe(200);
  expect(numberOf(reprint)).toBe(`OV-${year}-0002`);
  expect(pdfText(reprint.rawPayload)).toContain(`Objet : Ordre de virement N° OV-${year}-0002`);
  const rows = await db.asAdmin((q) => q<{ reason: string | null }>('SELECT reason FROM public.bank_letter_prints WHERE letter_id = $1 ORDER BY printed_at, id', [id]));
  expect(rows).toEqual([{ reason: null }, { reason: 'Premier exemplaire taché' }]);

  const list = await post('list', { kind: 'transfer_order' });
  expect(list.statusCode).toBe(200);
  expect(list.json().map((r: { displayNumber: string; printCount: number }) => [r.displayNumber, r.printCount])).toEqual([
    [`OV-${year}-0003`, 1], [`OV-${year}-0002`, 2], [`OV-${year}-0001`, 1],
  ]);
});

it('blocks payments debited from different bank accounts, and anything that is not a supplier transfer', async () => {
  const a = await transfer(supplierA, 1000, bank1);
  const b = await transfer(supplierA, 1000, bank2);
  for (const path of ['transfer-order/preview', 'transfer-order']) {
    const res = await post(path, path === 'transfer-order' ? { clientEventId: randomUUID(), paymentIds: [a, b], city: 'Casablanca' } : { paymentIds: [a, b] });
    expect(res.statusCode, path).toBe(409);
    expect(res.json()).toEqual({ code: 'mixed_debit_accounts' });
  }
  const cheque = await op('supplier_payments.record', { clientEventId: randomUUID(), supplierId: supplierA, method: 'cheque', amountCentimes: 100, paidOn: today, bankAccountId: bank1, instrument: { instrumentNumber: '0001234', bankName: 'Banque' } });
  expect(cheque.statusCode, cheque.body).toBe(200);
  const res = await post('transfer-order/preview', { paymentIds: [cheque.json().data.id] });
  expect(res.statusCode).toBe(409);
  expect(res.json()).toEqual({ code: 'not_a_transfer' });
});

it('asks the rights of the supplier payments and keeps companies apart', async () => {
  const p = await transfer(supplierB, 777, bank1);
  for (const who of ['reader', 'sales']) {
    for (const [path, body] of [
      ['transfer-order/preview', { paymentIds: [p] }],
      ['transfer-order', { clientEventId: randomUUID(), paymentIds: [p], city: 'Casablanca' }],
      ['supplier-rib', { supplierId: supplierB, rib: RIB_S1 }],
    ] as const) {
      const res = await post(path, body, who);
      expect(res.statusCode, `${who} ${path}`).toBe(403);
      expect(res.json()).toEqual({ code: 'forbidden_role' });
    }
  }
  expect((await post('list', { kind: 'transfer_order' }, 'sales')).statusCode).toBe(403);
  expect((await post('transfer-candidates', {}, 'sales')).statusCode).toBe(403);
  expect((await post('transfer-candidates', {}, 'reader')).statusCode).toBe(200); // the reader may look, not make
  expect((await post('transfer-order/preview', {}, 'owner')).statusCode).toBe(400);
  expect((await app.inject({ method: 'POST', url: '/v1/bank-letters/list', payload: { kind: 'transfer_order' } })).statusCode).toBe(401);

  const letters = await post('list', { kind: 'transfer_order' });
  const someLetter = letters.json()[0].id as string;
  expect((await post(`${someLetter}/reprint`, { reason: 'Autre société' }, 'other')).statusCode).toBe(404);
  expect((await post(`${someLetter}/reprint`, { reason: 'Sans droit' }, 'reader')).statusCode).toBe(403);
  expect((await post('transfer-order/preview', { paymentIds: [p] }, 'other')).statusCode).toBe(404);
  expect((await post('supplier-rib', { supplierId: supplierA, rib: RIB1 }, 'other')).statusCode).toBe(404);
  expect((await post('list', { kind: 'transfer_order' }, 'other')).json()).toEqual([]);
  expect((await post('transfer-candidates', {}, 'other')).json()).toEqual([]);
});

it('leaves a trail in the audit log: who and when, never the RIBs', async () => {
  const rows = await db.asAdmin((q) => q<{ table_name: string; new_row: Record<string, unknown> }>(
    `SELECT table_name, new_row FROM public.audit_log WHERE company_id = $1 AND table_name IN ('bank_letters','bank_letter_prints','supplier_bank_details') ORDER BY id`, [co.companyId]));
  expect(new Set(rows.map((r) => r.table_name))).toEqual(new Set(['bank_letters', 'bank_letter_prints', 'supplier_bank_details']));
  expect(JSON.stringify(rows)).not.toContain(RIB1);
  expect(JSON.stringify(rows)).not.toContain(RIB_S1);
  expect(rows.find((r) => r.table_name === 'bank_letters')!.new_row).toMatchObject({ kind: 'transfer_order', snapshot: '[masqué]' });
});

it('makes the book request DC-YYYY-NNNN, suggests a new book when few leaves remain, and keeps its number on reprint', async () => {
  const cheque = await op('instrument_books.create', { clientEventId: randomUUID(), kind: 'cheque', bankAccountId: bank1, series: 'A', firstNumber: '0000500', lastNumber: '0000503' });
  expect(cheque.statusCode, cheque.body).toBe(200);
  const lcn = await op('instrument_books.create', { clientEventId: randomUUID(), kind: 'lcn', bankAccountId: bank1, firstNumber: '0000010', lastNumber: '0000060' });
  expect(lcn.statusCode, lcn.body).toBe(200);
  const books = await post('books', {});
  expect(books.statusCode).toBe(200);
  const byId = new Map<string, { freeLeaves: number; suggest: boolean }>(books.json().map((b: { id: string; freeLeaves: number; suggest: boolean }) => [b.id, b]));
  expect(byId.get(cheque.json().data.id)).toMatchObject({ freeLeaves: 4, suggest: true });
  expect(byId.get(lcn.json().data.id)).toMatchObject({ freeLeaves: 51, suggest: false });

  const preview = await post('book-request/preview', { bookId: cheque.json().data.id });
  expect(preview.statusCode, preview.body).toBe(200);
  expect(preview.json()).toMatchObject({ freeLeaves: 4, book: { kind: 'cheque' }, defaultCity: 'Casablanca' });
  const request = (bookId: string, who = 'owner') => post('book-request', { clientEventId: randomUUID(), bookId, quantity: 25, city: 'Casablanca' }, who);
  const res = await request(cheque.json().data.id);
  expect(res.statusCode, res.body).toBe(200);
  expect(numberOf(res)).toBe(`DC-${year}-0001`);
  const text = pdfText(res.rawPayload);
  expect(text).toContain(`Objet : Demande de chéquier N° DC-${year}-0001`);
  expect(text).toContain('25 formules de chèque');
  expect(text).toContain('011 519 0000012050005349 21');
  expect(text).toContain('Le gérant');
  const lcnRes = await request(lcn.json().data.id);
  expect(numberOf(lcnRes)).toBe(`DC-${year}-0002`);
  expect(pdfText(lcnRes.rawPayload)).toContain("Demande de carnet d'effets (LCN)");

  const id = String(res.headers['x-bank-letter-id']);
  expect((await post(`${id}/reprint`, { reason: 'Perdu en route' })).statusCode).toBe(200);
  const list = await post('list', { kind: 'book_request' });
  expect(list.json().map((r: { displayNumber: string; quantity: number; printCount: number }) => [r.displayNumber, r.quantity, r.printCount])).toEqual([
    [`DC-${year}-0002`, 25, 1], [`DC-${year}-0001`, 25, 2],
  ]);
  // The reader cannot ask the bank for a book; the other company cannot see this book.
  expect((await request(cheque.json().data.id, 'reader')).statusCode).toBe(403);
  expect((await request(cheque.json().data.id, 'other')).statusCode).toBe(404);
  expect((await post('books', {}, 'sales')).statusCode).toBe(403);
});

it('refuses a reprint when the debit account RIB changed since the letter was made', async () => {
  const p = await transfer(supplierA, 4200, bank2);
  const made = await order([p]);
  expect(made.statusCode, made.body).toBe(200);
  const id = String(made.headers['x-bank-letter-id']);
  const edited = await op('bank_accounts.edit', { clientEventId: randomUUID(), accountId: bank2, label: 'Compte secondaire', bankName: 'Banque test', rib: RIB1 });
  expect(edited.statusCode, edited.body).toBe(200);
  const reprint = await post(`${id}/reprint`, { reason: 'Après changement de RIB' });
  expect(reprint.statusCode).toBe(409);
  expect(reprint.json()).toEqual({ code: 'rib_changed', detail: 'Compte secondaire' });
});
