import { createHash, randomUUID } from 'node:crypto';
import { DEFAULT_PRINT_PROFILE } from '@erp/contract';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { seedCompany, type SeededCompany } from '../../db/src/seed.js';
import { createTestDb, type TestDb } from '../../db/src/testing.js';
import { buildServer } from '../src/server.js';
import { renderInstrumentJobs } from '../src/pdf/instrument-routes.js';
import { bearer, fakeSessions, poolFor, testConfig } from './helpers.js';

let db: TestDb, company: SeededCompany, pool: ReturnType<typeof poolFor>, app: ReturnType<typeof buildServer>;
let cheque: string, lcn: string;
const rib = '007000000000000000006789';
const settings = { ...DEFAULT_PRINT_PROFILE, sheet: 'exact' as const };
const route = (path: string, payload: object = {}, who = 'buyer', lang = 'fr') => app.inject({
  method: 'POST', url: path, payload,
  headers: { ...bearer(who), 'accept-language': lang }
});
const op = (name: string, payload: object, who = 'buyer', lang = 'fr') => route('/v1/op/' + name, payload, who, lang);
const print = (path: string, payload: object = {}, who = 'buyer') => route('/v1/instrument-print/' + path, payload, who);
const paper = (bookId: string, date = '2025-01-02') => ({
  clientEventId: randomUUID(), bookId, issueDate: date, place: 'Rabat',
  amountCentimes: 123456, payeeName: 'Bénéficiaire essai', wordsLang: 'fr'
});
async function profile(printer: string) {
  const res = await print('profile/save', { bookId: cheque, printer, settings });
  expect(res.statusCode, res.body).toBe(200);
  return res.json<{ id: string }>().id;
}
async function specimen(profileId: string, mode: 'position' | 'scale') {
  const res = await print('specimen', { profileId, lang: 'fr', mode });
  expect(res.statusCode, res.body).toBe(200);
  return res.json<{ id: string }>().id;
}
async function calibrate(id: string) {
  for (const mode of ['scale', 'position'] as const) {
    const job = await specimen(id, mode);
    expect((await print(job + '/pdf')).statusCode).toBe(200);
    expect((await print(job + '/confirm')).statusCode).toBe(200);
  }
}
// Stand in for B4's private transaction after it has checked the leaf and payment prerequisites.
async function begin(id: string, profileId: string, advance = true) {
  return db.asAdmin(async q => {
    await q("SELECT set_config('app.company_id',$1,true),set_config('app.user_id',$2,true)", [company.companyId, company.userIds.achats]);
    if (advance) await q("UPDATE instrument_leaves SET state='printing' WHERE company_id=$1 AND issued_instrument_id=$2", [company.companyId, id]);
    const [job] = await q<{ id: string }>('SELECT app._instrument_live_job($1,$2) AS id', [id, profileId]);
    await renderInstrumentJobs({ query: q }, [job!.id]);
    return job!.id;
  });
}
beforeAll(async () => {
  db = await createTestDb(); company = await seedCompany(db, 'Papier essai A');
  const other = await seedCompany(db, 'Papier essai B'); pool = poolFor(db);
  const ctx = (c: SeededCompany, role: keyof SeededCompany['userIds']) => ({ companyId: c.companyId, userId: c.userIds[role], deviceId: c.deviceId });
  app = buildServer({
    db: pool, config: testConfig({ filesMasterKey: { id: 'specimen', key: Buffer.alloc(32, 8) } }),
    sessions: fakeSessions({
      owner: { ...ctx(company, 'owner'), pinVerifiedAt: new Date() }, buyer: ctx(company, 'achats'),
      reader: ctx(company, 'comptable_lecture'), other: ctx(other, 'owner'), shop: { ...ctx(company, 'owner'), isShop: true }
    })
  });
  await app.ready();
  const bank = await op('bank_accounts.add', { clientEventId: randomUUID(), label: 'Essai', bankName: 'Banque test', rib }, 'owner');
  expect(bank.statusCode, bank.body).toBe(200);
  for (const kind of ['cheque', 'lcn']) {
    const response = await op('instrument_books.create', {
      clientEventId: randomUUID(), kind, bankAccountId: bank.json().data.id,
      firstNumber: '0000100', lastNumber: '0000110'
    });
    expect(response.statusCode, response.body).toBe(200);
    if (kind === 'cheque') cheque = response.json().data.id; else lcn = response.json().data.id;
  }
});
afterAll(async () => { await app?.close(); await pool?.end(); await db?.db.close(); });

it('maps only a cheque future issue date to the agreed field error in both languages', async () => {
  for (const [language, detail] of Object.entries({ "fr": "Un chèque est payable à vue : sa date ne peut pas être dans le futur. Pour payer plus tard, choisissez une LCN avec une échéance.", "ar": "الشيك مستحق الأداء عند الاطلاع: لا يمكن أن يكون تاريخه في المستقبل. للأداء لاحقاً، اختر كمبيالة (LCN) بتاريخ استحقاق." })) {
    const res = await op('issued.save', paper(cheque, '2099-01-01'), 'buyer', language);
    expect(res.statusCode).toBe(400); expect(res.json()).toEqual({ code: 'cheque_future_date', detail });
  }
  expect((await op('issued.save', { ...paper(lcn, '2099-01-01'), dueDate: '2099-02-01' })).json()).toEqual({ code: 'invalid_date' });
  expect((await op('issued.save', paper(cheque))).statusCode).toBe(200);
});

it('resolves a sealed RIB to only its bank code, and restricts profiles to an authorized issuer', async () => {
  const body = { bookId: cheque, printer: 'Bureau essai' };
  const res = await print('profile', body);
  expect(res.json()).toMatchObject({ id: null, bankCode: '007', bankFamily: 'Attijariwafa', layout: { kind: 'cheque' }, scaleOk: false, calibrated: false });
  expect(res.body).not.toContain(rib);
  for (const [who, status] of [['other', 404], ['reader', 403], ['shop', 403], ['unknown', 401]] as const)
    expect((await print('profile', body, who)).statusCode).toBe(status);
  expect((await print('profile/save', { ...body, settings: { ...settings, dx: 1 } })).statusCode).toBe(400);
  expect((await print('profile/save', { ...body, settings: { ...settings, nudges: { date: [0, 160] } } })).json()).toEqual({ code: 'invalid_layout' });
  expect((await print('profile', body)).json().id).toBeNull();
});

it('calibrates only after two delivered sheets and invalidates a stale confirmation after a nudge', async () => {
  const printer = 'Imprimante essai'; const id = await profile(printer);
  expect((await print('specimen', { profileId: id, mode: 'position', lang: 'fr' })).json().code).toBe('profile_uncalibrated');
  const scale = await specimen(id, 'scale');
  expect((await print(scale + '/confirm')).json().code).toBe('invalid_transition');
  expect((await print(scale + '/pdf', {}, 'other')).statusCode).toBe(404);
  const pdf = await print(scale + '/pdf'); expect(pdf.statusCode, pdf.body.slice(0, 80)).toBe(200);
  expect(pdf.headers['cache-control']).toContain('no-store'); expect(pdf.headers['content-type']).toBe('application/pdf');
  expect(pdf.rawPayload.subarray(0, 5).toString()).toBe('%PDF-');
  const [job] = await db.asAdmin(q => q<{ sha256: string; issued_instrument_id: string | null }>('SELECT sha256,issued_instrument_id FROM print_jobs WHERE id=$1', [scale]));
  expect(job).toEqual({ sha256: createHash('sha256').update(pdf.rawPayload).digest('hex'), issued_instrument_id: null });
  expect((await print(scale + '/pdf')).json().code).toBe('invalid_transition');
  expect((await print(scale + '/confirm')).statusCode).toBe(200);
  const position = await specimen(id, 'position');
  expect((await print(position + '/pdf')).statusCode).toBe(200);
  expect((await print(position + '/confirm')).statusCode).toBe(200);
  expect((await print('profile', { bookId: cheque, printer })).json().calibrated).toBe(true);
  const edited = await print('profile/save', { bookId: cheque, printer, settings: { ...settings, dx: 5 } });
  expect(edited.json()).toMatchObject({ id, scaleOk: true, calibrated: false });
  expect((await print(position + '/confirm')).json().code).toBe('invalid_transition');
});

it('requires a saved instrument, a printing leaf and a private begin before delivering live bytes once', async () => {
  const profileId = await profile('Essai réel'); await calibrate(profileId);
  const saved = await op('issued.save', paper(cheque)); const id = saved.json().data.id as string;
  expect((await print(id + '/pdf')).statusCode).toBe(404);
  expect((await print('specimen', { profileId, mode: 'live', lang: 'fr', paper: paper(cheque) })).statusCode).toBe(400);
  const ctx = { companyId: company.companyId, userId: company.userIds.achats };
  await expect(db.asUser(ctx, q => q('SELECT app._instrument_live_job($1,$2)', [id, profileId]))).rejects.toThrow(/permission denied/);
  await expect(begin(id, profileId, false)).rejects.toThrow('invalid_transition');
  const job = await begin(id, profileId); const response = await print(job + '/pdf');
  expect(response.statusCode, response.body.slice(0, 80)).toBe(200);
  expect((await print(job + '/pdf')).json().code).toBe('invalid_transition');
  const [snapshot] = await db.asAdmin(q => q<{ words: string; amount: number }>("SELECT snapshot#>>'{paper,words}' AS words,(snapshot#>>'{paper,amountCentimes}')::int AS amount FROM print_jobs WHERE id=$1", [job]));
  expect(snapshot).toEqual({ amount: 123456, words: 'mille deux cent trente-quatre dirhams et cinquante-six centimes' });
});

it('rolls back a failed fit before the leaf leaves its reservation', async () => {
  const profileId = await profile('Nom long'); await calibrate(profileId);
  const saved = await op('issued.save', { ...paper(cheque), payeeName: 'W'.repeat(200) });
  const id = saved.json().data.id as string;
  await expect(begin(id, profileId)).rejects.toThrow('payee_too_long');
  const [state] = await db.asAdmin(q => q(
    'SELECT f.state, f.sent_to_printer, (SELECT count(*)::int FROM print_jobs WHERE issued_instrument_id=$1) AS jobs FROM instrument_leaves f WHERE issued_instrument_id=$1', [id]));
  expect(state).toEqual({ state: 'reserved', sent_to_printer: false, jobs: 0 });
});

it('delivers a batch once in ascending leaf order and rolls back mixed jobs', async () => {
  const profileId = await profile('Lot essai'); await calibrate(profileId);
  const jobs: string[] = [];
  for (const payeeName of ['AAAA', 'BBBB']) {
    const res = await op('issued.save', { ...paper(cheque), payeeName });
    jobs.push(await begin(res.json().data.id, profileId));
  }
  const testId = await specimen(profileId, 'position');
  expect((await print('batch/pdf', { ids: [jobs[0], testId] })).json().code).toBe('invalid_input');
  expect((await print('batch/pdf', { ids: [jobs[0], jobs[0]] })).statusCode).toBe(400);
  expect((await print('batch/pdf', { ids: Array.from({ length: 26 }, () => randomUUID()) })).statusCode).toBe(400);
  const pdf = await print('batch/pdf', { ids: [...jobs].reverse() });
  expect(pdf.statusCode, pdf.body.slice(0, 80)).toBe(200);
  const bytes = pdf.rawPayload.toString('latin1');
  expect(bytes.match(/\/Type \/Page\b/g)).toHaveLength(2);
  const printed = [...bytes.matchAll(/<([a-f0-9]+)>/ig)].map(m => Buffer.from(m[1]!, 'hex').toString('latin1')).join('');
  expect(printed).toMatch(/AAAA[\s\S]*BBBB/);
  expect((await print(jobs[0] + '/pdf')).json().code).toBe('invalid_transition');
});
