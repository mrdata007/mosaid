// 1484 over HTTP: the registry maps the nested print options to columns, the candidate list is guarded, and the
// duplicate link keeps to its own company.
import { createHash, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { seedCompany, type SeededCompany } from '../../db/src/seed.js';
import { createTestDb, type TestDb } from '../../db/src/testing.js';
import { buildServer } from '../src/server.js';
import { bearer, fakeSessions, poolFor, testConfig } from './helpers.js';

let db: TestDb, company: SeededCompany, other: SeededCompany, pool: ReturnType<typeof poolFor>, app: ReturnType<typeof buildServer>;
let chequeBook: string, lcnBook: string, otherBook: string;
const rib = '007000000000000000006789';
const hash = (name: string) => createHash('sha256').update('test-fields-' + name).digest('hex');
const op = (name: string, payload: object, who = 'buyer') => app.inject({
  method: 'POST', url: '/v1/op/' + name, payload, headers: { ...bearer(who), 'accept-language': 'fr' },
});
const data = async (name: string, payload: object, who = 'buyer') => {
  const res = await op(name, payload, who);
  expect(res.statusCode, res.body).toBe(200);
  return res.json().data;
};
const paper = (bookId: string, extra: object = {}) => ({
  clientEventId: randomUUID(), bookId, issueDate: '2025-01-02', place: 'Rabat', amountCentimes: 123456, payeeName: 'Bénéficiaire essai', wordsLang: 'fr', ...extra,
});
const lcnPaper = (bookId: string, extra: object = {}) => paper(bookId, { drawerName: 'Tireur SARL', dueDate: '2025-02-02', ...extra });
const get = (id: string) => data('issued.get', { id }, 'owner');
const book = async (kind: string, first: string, last: string, bankAccountId: string, who = 'owner') =>
  (await data('instrument_books.create', { clientEventId: randomUUID(), kind, bankAccountId, series: randomUUID(), firstNumber: first, lastNumber: last }, who)).id as string;
const leaves = async (id: string, who = 'owner') => (await data('instrument_books.get', { id }, who)).leaves as { id: string; number: string; state: string }[];
let bankId: string;

beforeAll(async () => {
  db = await createTestDb(); company = await seedCompany(db, 'Champs API A'); other = await seedCompany(db, 'Champs API B'); pool = poolFor(db);
  const ctx = (c: SeededCompany, role: keyof SeededCompany['userIds']) => ({ companyId: c.companyId, userId: c.userIds[role], deviceId: c.deviceId });
  for (const [token, co, role] of [['owner', company, 'owner'], ['buyer', company, 'achats'], ['reader', company, 'comptable_lecture'], ['other', other, 'owner']] as const) {
    await db.asAdmin(q => q(`INSERT INTO auth.sessions (token_hash,company_id,user_id,device_id,expires_at,pin_verified_at)
      VALUES ($1,$2,$3,$4,now()+interval '1 hour',now())`, [hash(token), co.companyId, co.userIds[role], co.deviceId]));
  }
  app = buildServer({
    db: pool, config: testConfig({ filesMasterKey: { id: 'specimen', key: Buffer.alloc(32, 8) } }),
    sessions: fakeSessions({
      owner: { ...ctx(company, 'owner'), pinVerifiedAt: new Date(), customerSessionHash: hash('owner') },
      buyer: { ...ctx(company, 'achats'), pinVerifiedAt: new Date(), customerSessionHash: hash('buyer') },
      reader: { ...ctx(company, 'comptable_lecture'), pinVerifiedAt: new Date(), customerSessionHash: hash('reader') },
      other: { ...ctx(other, 'owner'), pinVerifiedAt: new Date(), customerSessionHash: hash('other') },
    }),
  });
  await app.ready();
  bankId = (await data('bank_accounts.add', { clientEventId: randomUUID(), label: 'Essai', bankName: 'Banque test', rib }, 'owner')).id;
  chequeBook = await book('cheque', '0000100', '0000110', bankId);
  lcnBook = await book('lcn', '0100', '0110', bankId);
  const otherBank = (await data('bank_accounts.add', { clientEventId: randomUUID(), label: 'Autre', bankName: 'Banque autre', rib }, 'other')).id;
  otherBook = await book('cheque', '0000100', '0000110', otherBank, 'other');
}, 300_000);
afterAll(async () => { await app?.close(); await pool?.end(); await db?.db.close(); });

it('saves and returns cause, remarks, invoice date, payment delay and due date, with every option off by default', async () => {
  const id = (await data('issued.save', paper(chequeBook, {
    cause: 'Facture F-14', remarks: 'En main propre', invoiceDate: '2024-12-02', paymentDelayDays: 30, dueDate: '2025-01-02',
  }))).id;
  expect(await get(id)).toMatchObject({ cause: 'Facture F-14', remarks: 'En main propre', invoiceDate: '2024-12-02', paymentDelayDays: 30,
    dueDate: '2025-01-02', duplicateOfLeafId: null, printOptions: { crossed: false, payableAtSight: false, acceptanceDate: null, bonPourAval: false },
    drawee: { name: null, address: null, branch: null } });
  const bare = (await data('issued.save', paper(chequeBook))).id;
  expect(await get(bare)).toMatchObject({ cause: null, remarks: null, invoiceDate: null, paymentDelayDays: null,
    printOptions: { crossed: false, payableAtSight: false, acceptanceDate: null, bonPourAval: false } });
  const listed = (await data('issued.list', {}, 'owner')) as { id: string }[];
  expect(listed.some(row => row.id === id)).toBe(true);
});

it('maps the ticked print options of a cheque and of an LCN, and refuses the other kind\'s options', async () => {
  const cheque = (await data('issued.save', paper(chequeBook, { printOptions: { crossed: true, payableAtSight: true } }))).id;
  expect((await get(cheque)).printOptions).toEqual({ crossed: true, payableAtSight: true, acceptanceDate: null, bonPourAval: false });
  const half = (await data('issued.save', paper(chequeBook, { printOptions: { crossed: true, payableAtSight: false } }))).id;
  expect((await get(half)).printOptions).toEqual({ crossed: true, payableAtSight: false, acceptanceDate: null, bonPourAval: false });
  const lcn = (await data('issued.save', lcnPaper(lcnBook, {
    draweeName: 'Tiré SA', draweeAddress: '12 rue du Port', draweeBranch: 'Agence Maarif', printOptions: { acceptanceDate: '2025-01-10', bonPourAval: true },
  }))).id;
  expect(await get(lcn)).toMatchObject({ drawerName: 'Tireur SARL', dueDate: '2025-02-02',
    drawee: { name: 'Tiré SA', address: '12 rue du Port', branch: 'Agence Maarif' },
    printOptions: { crossed: false, payableAtSight: false, acceptanceDate: '2025-01-10', bonPourAval: true } });
  for (const [body, code] of [
    [paper(chequeBook, { printOptions: { acceptanceDate: '2025-01-10' } }), 'invalid_event'],
    [paper(chequeBook, { printOptions: { bonPourAval: true } }), 'invalid_event'],
    [paper(chequeBook, { draweeName: 'Tiré SA' }), 'invalid_event'],
    [lcnPaper(lcnBook, { printOptions: { crossed: true } }), 'invalid_event'],
    [lcnPaper(lcnBook, { printOptions: { payableAtSight: true } }), 'invalid_event'],
    [lcnPaper(lcnBook, { printOptions: { acceptanceDate: '2025-03-01' } }), 'invalid_date'],
    [lcnPaper(lcnBook, { printOptions: { acceptanceDate: '2024-12-31' } }), 'invalid_date'],
    [paper(chequeBook, { dueDate: '2025-01-01' }), 'invalid_date'],
  ] as const) {
    const res = await op('issued.save', body);
    expect(res.statusCode, JSON.stringify(body)).toBe(400);
    expect(res.json(), JSON.stringify(body)).toEqual({ code });
  }
  // The contract refuses an unknown option or a malformed value before it reaches the database.
  expect((await op('issued.save', paper(chequeBook, { printOptions: { nonEndossable: true } }))).statusCode).toBe(400);
  expect((await op('issued.save', paper(chequeBook, { paymentDelayDays: 3651 }))).statusCode).toBe(400);
});

it('lists the spoiled and lost leaves a new paper can replace, links one once and shows the link', async () => {
  const id = await book('cheque', '0000800', '0000806', bankId);
  const [, torn, lost] = await leaves(id);
  expect(await data('issued.duplicate_candidates', { bookId: id })).toEqual([]);
  await data('leaves.void', { leafId: torn!.id, state: 'spoiled', reason: 'Déchiré' }, 'owner');
  await data('leaves.void', { leafId: lost!.id, state: 'lost', reason: 'Perdu' }, 'owner');
  const found = (await data('issued.duplicate_candidates', { bookId: id })) as { number: string; state: string; leafId: string }[];
  expect(found.map(c => [c.number, c.state])).toEqual([['0000801', 'spoiled'], ['0000802', 'lost']]);
  const replacement = (await data('issued.save', paper(id, { duplicateOfLeafId: torn!.id }))).id;
  expect(await get(replacement)).toMatchObject({ duplicateOfLeafId: torn!.id, duplicateOfLeafNumber: '0000801' });
  expect(((await data('issued.duplicate_candidates', { bookId: id })) as { number: string }[]).map(c => c.number)).toEqual(['0000802']);
  const again = await op('issued.save', paper(id, { duplicateOfLeafId: torn!.id }));
  expect(again.statusCode).toBe(400); expect(again.json()).toEqual({ code: 'invalid_event' });
  const free = (await leaves(id)).find(l => l.state === 'free')!;
  const notSpoiled = await op('issued.save', paper(id, { duplicateOfLeafId: free.id }));
  expect(notSpoiled.statusCode).toBe(409); expect(notSpoiled.json()).toEqual({ code: 'invalid_transition' });
});

it('keeps the duplicate link inside the company and behind the preparation right', async () => {
  const foreign = (await leaves(otherBook, 'other'))[0]!;
  await data('leaves.void', { leafId: foreign.id, state: 'spoiled', reason: 'Déchiré' }, 'other');
  const own = await book('cheque', '0000900', '0000902', bankId);
  const refused = await op('issued.save', paper(own, { duplicateOfLeafId: foreign.id }));
  expect(refused.statusCode).toBe(404); expect(refused.json()).toEqual({ code: 'not_found' });
  const hidden = await op('issued.duplicate_candidates', { bookId: otherBook });
  expect(hidden.statusCode).toBe(404);
  expect(await data('issued.duplicate_candidates', { bookId: otherBook }, 'other')).toHaveLength(1);
  const reader = await op('issued.duplicate_candidates', { bookId: own }, 'reader');
  expect(reader.statusCode).toBe(403); expect(reader.json()).toEqual({ code: 'forbidden_role' });
  const readerSave = await op('issued.save', paper(own, { remarks: 'x' }), 'reader');
  expect(readerSave.statusCode).toBe(403);
});
