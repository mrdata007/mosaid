import { createHash, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { DEFAULT_PRINT_PROFILE } from '@erp/contract';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { seedCompany, type SeededCompany } from '../../db/src/seed.js';
import { openPg } from '../../db/src/db.js';
import { createTestDb, type TestDb } from '../../db/src/testing.js';
import { buildServer } from '../src/server.js';
import { renderInstrumentJobs } from '../src/pdf/instrument-routes.js';
import { parseVerifyLegalParameterArgs, verifyLegalParameter } from '../src/cli/set-legal-parameter.js';
import { bearer, fakeSessions, poolFor, testConfig } from './helpers.js';

let db: TestDb, company: SeededCompany, pool: ReturnType<typeof poolFor>, app: ReturnType<typeof buildServer>;
let cheque: string, lcn: string, bankId: string;
const rib = '007000000000000000796789';
const sessionHash = (name: string) => createHash('sha256').update('test-print-' + name).digest('hex');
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
    expect((await print(job + '/confirm', { checkedAgainstRealLeaf: mode === 'position' })).statusCode).toBe(200);
  }
}
async function livePaper() {
  const added = await op('instrument_books.create', { clientEventId: randomUUID(), bankAccountId: bankId,
    kind: 'cheque', series: randomUUID(), firstNumber: '0000900', lastNumber: '0000902' });
  expect(added.statusCode, added.body).toBe(200);
  const bookId = added.json().data.id as string;
  const saved = await op('issued.save', paper(bookId));
  expect(saved.statusCode, saved.body).toBe(200);
  return { bookId, paperId: saved.json().data.id as string, number: '0000900' };
}
async function history(id: string) {
  const result = await print('history', { id });
  expect(result.statusCode, result.body).toBe(200);
  return result.json();
}
// Stand in for B4's private transaction after it has checked the leaf and payment prerequisites.
async function begin(id: string, profileId: string, advance = true) {
  return db.asAdmin(async q => {
    await q("SELECT set_config('app.company_id',$1,true),set_config('app.user_id',$2,true)", [company.companyId, company.userIds.achats]);
    if (advance) await q("UPDATE instrument_leaves SET state='printing' WHERE company_id=$1 AND issued_instrument_id=$2", [company.companyId, id]);
    const [job] = await q<{ id: string }>('SELECT app._instrument_live_job($1,$2) AS id', [id, profileId]);
    await renderInstrumentJobs({ query: q }, [job!.id], 'live');
    return job!.id;
  });
}
// Only tests can stand in for the future, PIN-checked B4 delivery route.
async function deliverLive(ids: string[]) {
  return db.asUser({ companyId: company.companyId, userId: company.userIds.achats }, async q => {
    const bytes = await renderInstrumentJobs({ query: q }, ids, 'live');
    const hash = createHash('sha256').update(bytes).digest('hex');
    for (const id of ids) await q('SELECT app.instrument_print_delivered($1,$2)', [id, hash]);
    return bytes;
  });
}
beforeAll(async () => {
  db = await createTestDb(); company = await seedCompany(db, 'Papier essai A');
  const other = await seedCompany(db, 'Papier essai B'); pool = poolFor(db);
  const ctx = (c: SeededCompany, role: keyof SeededCompany['userIds']) => ({ companyId: c.companyId, userId: c.userIds[role], deviceId: c.deviceId });
  const staleAt = new Date(Date.now() - 61 * 60_000);
  for (const [token, co, role, verified] of [
    ['owner',company,'owner',new Date()], ['issuer',company,'achats',new Date()],
    ['other',other,'owner',new Date()], ['reader',company,'comptable_lecture',new Date()],
    ['stale',company,'achats',staleAt]
  ] as const) {
    await db.asAdmin(q => q(`INSERT INTO auth.sessions (token_hash,company_id,user_id,device_id,expires_at,pin_verified_at)
      VALUES ($1,$2,$3,$4,now()+interval '1 hour',$5)`, [sessionHash(token),co.companyId,co.userIds[role],co.deviceId,verified]));
  }
  const [connector] = await db.asAdmin(q => q<{ id: string }>(`INSERT INTO enrolled_devices(company_id,label,user_id,enrolled_by,kind)
    VALUES ($1,'Connecteur essai',$2,$2,'connector') RETURNING id`, [company.companyId,company.userIds.owner]));
  await db.asAdmin(q => q(`INSERT INTO auth.sessions(token_hash,company_id,user_id,device_id,expires_at,pin_verified_at)
    VALUES ($1,$2,$3,$4,now()+interval '1 hour',now())`, [sessionHash('connector'),company.companyId,company.userIds.owner,connector!.id]));
  app = buildServer({
    db: pool, config: testConfig({ filesMasterKey: { id: 'specimen', key: Buffer.alloc(32, 8) } }),
    sessions: fakeSessions({
      owner: { ...ctx(company, 'owner'), pinVerifiedAt: new Date(), customerSessionHash: sessionHash('owner') },
      buyer: ctx(company, 'achats'), stale: { ...ctx(company, 'achats'), pinVerifiedAt: staleAt, customerSessionHash: sessionHash('stale') },
      reader: { ...ctx(company, 'comptable_lecture'), pinVerifiedAt: new Date(), customerSessionHash: sessionHash('reader') },
      other: { ...ctx(other, 'owner'), pinVerifiedAt: new Date(), customerSessionHash: sessionHash('other') },
      connector: { ...ctx(company, 'owner'), deviceId: connector!.id, pinVerifiedAt: new Date(), customerSessionHash: sessionHash('connector') },
      shop: { ...ctx(company, 'owner'), isShop: true }
    })
  });
  await app.ready();
  const bank = await op('bank_accounts.add', { clientEventId: randomUUID(), label: 'Essai', bankName: 'Banque test', rib }, 'owner');
  expect(bank.statusCode, bank.body).toBe(200);
  bankId = bank.json().data.id;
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

it('requires a PIN and real-leaf alignment before it delivers a live PDF exactly once', async () => {
  const added = await op('instrument_books.create', { clientEventId: randomUUID(), bankAccountId: bankId,
    kind: 'cheque', firstNumber: '0000800', lastNumber: '0000809' });
  const bookId = added.json().data.id;
  const id = (await op('issued.save', paper(bookId))).json().data.id;
  const profileId = await profile('Live review');
  const payload = { profileId, papers: [{ paperId: id, number: '0000800' }] };
  expect((await print('live', payload)).json().code).toBe('pin_required');
  const scale = await specimen(profileId, 'scale');
  await print(scale + '/pdf');
  await print(scale + '/confirm');
  expect((await print('live', payload, 'owner')).json().code).toBe('profile_uncalibrated');
  const position = await specimen(profileId, 'position');
  await print(position + '/pdf');
  await print(position + '/confirm', { checkedAgainstRealLeaf: true });
  const delivered = await print('live', payload, 'owner');
  expect(delivered.statusCode, delivered.rawPayload.subarray(0, 80).toString()).toBe(200);
  expect(delivered.rawPayload.subarray(0, 5).toString()).toBe('%PDF-');
  expect(delivered.headers['cache-control']).toContain('no-store');
  expect((await print('live', payload, 'owner')).json().code).toBe('invalid_transition');
  const [job] = await db.asAdmin(q => q<{ id: string; sha256: string }>(
    'SELECT id,sha256 FROM print_jobs WHERE issued_instrument_id=$1', [id]));
  expect(job?.sha256).toBe(createHash('sha256').update(delivered.rawPayload).digest('hex'));
  await expect(db.asAdmin(q => q("UPDATE print_jobs SET result='ok' WHERE id=$1", [job!.id]))).rejects.toThrow('immutable_row');
  await expect(db.asAdmin(q => q('DELETE FROM print_jobs WHERE id=$1', [job!.id]))).rejects.toThrow('immutable_row');
});

it('recovers a lost response only on another numbered leaf, retains both reasons and gives a confirmed paper once', async () => {
  const bookId = (await op('instrument_books.create', { clientEventId: randomUUID(), bankAccountId: bankId,
    kind: 'cheque', firstNumber: '0000850', lastNumber: '0000854' })).json().data.id;
  const id = (await op('issued.save', paper(bookId))).json().data.id;
  const profileId = await profile('Reprise papier'); await calibrate(profileId);
  const live = (number: string, extra: object = {}, who = 'owner') =>
    print('live', { profileId, papers: [{ paperId: id, number, ...extra }] }, who);
  const history = async () => (await print('history', { id })).json();
  const pdf = await live('0000850');
  expect(pdf.statusCode).toBe(200);
  const [original] = await history();
  expect(original).toMatchObject({ number:'0000850', state:'printing', answer:null });
  expect(original).not.toHaveProperty('sha256');
  expect((await print('answer', { jobId:original.jobId, answer:'ok', receivedHash:'0'.repeat(64) })).json().code).toBe('invalid_transition');
  expect((await live('0000851', { previousJobId: original.jobId, reprintReason:'Réponse perdue' })).json().code).toBe('invalid_transition');
  expect((await print('answer', { jobId:original.jobId, answer:'nothing_out', reason:'Réponse perdue' }, 'owner')).statusCode).toBe(200);
  expect((await live('0000851', { previousJobId:original.jobId })).json().code).toBe('reprint_reason_required');
  const replace = { previousJobId:original.jobId, reprintReason:'Remplacement du papier resté sans PDF' };
  expect((await live('0000850',replace)).json().code).toBe('instrument_unavailable');
  expect((await live('0000851',replace,'buyer')).json().code).toBe('pin_required');
  const replacement = await live('0000851',replace);
  expect(replacement.statusCode, replacement.rawPayload.subarray(0,60).toString()).toBe(200);
  const [,second] = await history();
  expect(second).toMatchObject({ number:'0000851', reprintReason:replace.reprintReason, current:true });
  expect((await history())[0]).toMatchObject({ number:'0000850', state:'spoiled', answer:'nothing_out', current:false, reason:'Réponse perdue' });
  const answer = (jobId: string, bytes: Buffer) => print('answer', { jobId, answer:'ok', receivedHash:createHash('sha256').update(bytes).digest('hex') });
  expect((await answer(second.jobId,pdf.rawPayload)).json().code).toBe('invalid_transition');
  expect((await answer(second.jobId,replacement.rawPayload)).statusCode).toBe(200);
  const again = await live('0000852', { previousJobId:second.jobId, reprintReason:'Encre illisible' });
  expect(again.statusCode).toBe(200);
  const entries = await history();
  expect(entries[1]).toMatchObject({ state:'spoiled',answer:'ok',reason:'Encre illisible' });
  expect((await answer(entries[2].jobId,again.rawPayload)).statusCode).toBe(200);
  const handover = { clientEventId:randomUUID(),paperId:id,number:'0000852' };
  expect((await print('give',handover)).json().code).toBe('pin_required');
  expect((await print('give',handover,'owner')).json()).toEqual({ id });
  expect((await print('give',handover,'owner')).json()).toEqual({ id });
  expect((await print('give',{ ...handover,clientEventId:randomUUID() },'owner')).json().code).toBe('already_decided');
  expect((await live('0000853',{ previousJobId:entries[2].jobId,reprintReason:'Après remise' })).json().code).toBe('invalid_transition');
  expect((await history())[2].state).toBe('used');
});

it('rolls back an entire live batch on a fit error and retires a lost leaf only with a visible photo or no photo', async () => {
  const bookId=(await op('instrument_books.create',{clientEventId:randomUUID(),bankAccountId:bankId,kind:'cheque',
    firstNumber:'0000880',lastNumber:'0000882'})).json().data.id;
  const profileId=await profile('Lot vérifié'); await calibrate(profileId);
  const a=(await op('issued.save',paper(bookId))).json().data.id;
  const b=(await op('issued.save',{...paper(bookId),payeeName:'W'.repeat(200)})).json().data.id;
  const batch={profileId,papers:[{paperId:b,number:'0000881'},{paperId:a,number:'0000880'}]};
  expect((await print('live',batch,'owner')).json().code).toBe('payee_too_long');
  for (const id of [a,b]) expect((await print('history',{id})).json()).toEqual([]);
  expect((await op('issued.save',{...paper(bookId),id:b,payeeName:'Essai lot'})).statusCode).toBe(200);
  // Observe the real route on either database adapter without replacing the transaction.
  const connect = pool.connect.bind(pool);
  let deliveryQueries = 0;
  const spy = vi.spyOn(pool, 'connect').mockImplementation(async () => {
    const conn = await connect();
    return {
      ...conn,
      query<T>(sql: string, params?: unknown[]) {
        if (sql.includes('app.instrument_print_delivered')) deliveryQueries++;
        return conn.query<T>(sql, params);
      },
    };
  });
  const delivered = await print('live', batch, 'owner').finally(() => spy.mockRestore());
  expect(deliveryQueries).toBe(1);
  expect(delivered.statusCode,delivered.rawPayload.subarray(0,50).toString()).toBe(200);
  expect(delivered.rawPayload.toString('latin1')).toMatch(/\/Count\s+2\b/);
  const hash = createHash('sha256').update(delivered.rawPayload).digest('hex');
  const jobs = await db.asAdmin(q => q<{ sha256: string }>(
    'SELECT sha256 FROM print_jobs WHERE issued_instrument_id = ANY($1::uuid[])', [[a, b]]));
  expect(jobs).toEqual([{ sha256: hash }, { sha256: hash }]);
  const [row]=(await print('history',{id:a})).json();
  const lost={jobId:row.jobId,answer:'lost',reason:'Perdue avant remise'};
  expect((await print('answer',{...lost,photoFileId:randomUUID()},'owner')).statusCode).toBe(404);
  expect((await print('answer',lost,'other')).statusCode).toBe(404);
  expect((await print('answer',lost,'reader')).statusCode).toBe(403);
  expect((await print('answer',lost,'owner')).statusCode).toBe(200);
  expect((await print('history',{id:a})).json()[0]).toMatchObject({state:'lost',answer:'lost',reason:lost.reason});
});

it.each(['printing', 'printed'] as const)('requires a fresh PIN to retire a %s leaf', async state => {
  const profileId = await profile('Retrait ' + state);
  await calibrate(profileId);
  for (const answer of ['nothing_out', 'spoiled', 'lost'] as const) {
    const { paperId, number } = await livePaper();
    const delivered = await print('live', { profileId, papers: [{ paperId, number }] }, 'owner');
    expect(delivered.statusCode).toBe(200);
    const [{ jobId }] = await history(paperId);
    if (state === 'printed') {
      const receivedHash = createHash('sha256').update(delivered.rawPayload).digest('hex');
      expect((await print('answer', { jobId, answer: 'ok', receivedHash })).statusCode).toBe(200);
    }
    const reason = 'Retrait de la feuille de test';
    for (const who of ['buyer', 'stale']) {
      const refused = await print('answer', { jobId, answer, reason }, who);
      expect(refused.json().code).toBe('pin_required');
    }
    const issuer = { companyId: company.companyId, userId: company.userIds.achats, deviceId: company.deviceId };
    await expect(db.asUser(issuer, async q => {
      await q("SELECT set_config('app.cheque_session_hash',$1,true)", [sessionHash('stale')]);
      await q('SELECT app.instrument_print_answer($1,$2,$3,NULL,NULL)', [jobId, answer, reason]);
    })).rejects.toThrow('pin_required');
    expect((await history(paperId))[0].state).toBe(state);
    const fresh = await print('answer', { jobId, answer, reason }, 'owner');
    if (state === 'printed' && answer === 'nothing_out') {
      expect(fresh.json().code).toBe('invalid_transition');
    } else {
      expect(fresh.statusCode, fresh.body).toBe(200);
      expect((await history(paperId))[0].state).toBe(answer === 'lost' ? 'lost' : 'spoiled');
    }
  }
});

it.each(['future date', 'unsigned Arabic', 'bottom 16 mm', 'connector session'] as const)(
  'rejects %s at the live endpoint before consuming a leaf', async condition => {
  const { paperId, number } = await livePaper();
  const profileId = await profile('Contrôle ' + condition);
  await calibrate(profileId);
  let expected: string;
  switch (condition) {
    case 'future date':
      // A saved legacy draft must pass the date guard again when it is printed.
      await db.asAdmin(q => q('UPDATE issued_instruments SET issue_date=app.today()+1 WHERE id=$1', [paperId]));
      expected = 'cheque_future_date';
      break;
    case 'unsigned Arabic':
      // Seed an older Arabic draft independently of the current preparation gate.
      await db.asAdmin(async q => {
        await q('ALTER TABLE issued_instruments DISABLE TRIGGER issued_words_approval');
        await q("UPDATE issued_instruments SET words_lang='ar' WHERE id=$1", [paperId]);
        await q('ALTER TABLE issued_instruments ENABLE TRIGGER issued_words_approval');
      });
      expected = 'arabic_words_unconfirmed';
      break;
    case 'bottom 16 mm':
      // Generic cheque place box ends at 44.7 mm. Moving it 20 mm down leaves only 15.3 mm clear.
      await db.asAdmin(q => q(`UPDATE printer_profiles SET settings=jsonb_set(settings,'{nudges}',
        '{"place":[-200,200]}'::jsonb) WHERE id=$1`, [profileId]));
      expected = 'invalid_layout';
      break;
    case 'connector session':
      expected = 'forbidden_role';
      break;
  }
  const connector = condition === 'connector session';
  const response = await print('live', { profileId, papers: [{ paperId, number }] }, connector ? 'connector' : 'owner');
  expect(response.statusCode).toBe(connector ? 403 : 400);
  expect(response.json().code).toBe(expected);
  expect(await history(paperId)).toEqual([]);
  const leaves = await db.asAdmin(q => q('SELECT state,sent_to_printer FROM instrument_leaves WHERE issued_instrument_id=$1', [paperId]));
  expect(leaves).toEqual([{ state: 'reserved', sent_to_printer: false }]);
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
  expect((await print(position + '/confirm')).json().code).toBe('profile_uncalibrated');
  expect((await print(position + '/confirm', { checkedAgainstRealLeaf: true })).statusCode).toBe(200);
  expect((await print('profile', { bookId: cheque, printer })).json().calibrated).toBe(true);
  const edited = await print('profile/save', { bookId: cheque, printer, settings: { ...settings, dx: 5 } });
  expect(edited.json()).toMatchObject({ id, scaleOk: true, calibrated: false });
  expect((await print(position + '/confirm')).json().code).toBe('invalid_transition');
});

it('keeps live creation private and refuses even a privately-created job at every B3 PDF route', async () => {
  const profileId = await profile('Essai réel'); await calibrate(profileId);
  const saved = await op('issued.save', paper(cheque)); const id = saved.json().data.id as string;
  expect((await print(id + '/pdf')).statusCode).toBe(404);
  expect((await print('specimen', { profileId, mode: 'live', lang: 'fr', paper: paper(cheque) })).statusCode).toBe(400);
  const ctx = { companyId: company.companyId, userId: company.userIds.achats };
  await expect(db.asUser(ctx, q => q('SELECT app._instrument_live_job($1,$2)', [id, profileId]))).rejects.toThrow(/permission denied/);
  await expect(begin(id, profileId, false)).rejects.toThrow('invalid_transition');
  const job = await begin(id, profileId);
  expect((await print(job + '/pdf')).json().code).toBe('invalid_transition');
  expect((await print('batch/pdf', { ids: [job] })).json().code).toBe('invalid_transition');
  expect((await deliverLive([job])).subarray(0,5).toString()).toBe('%PDF-');
  await expect(deliverLive([job])).rejects.toThrow('invalid_transition');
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
  await expect(deliverLive([jobs[0]!, testId])).rejects.toThrow('invalid_transition');
  expect((await print('batch/pdf', { ids: [jobs[0], testId] })).json().code).toBe('invalid_transition');
  expect((await print('batch/pdf', { ids: [jobs[0], jobs[0]] })).statusCode).toBe(400);
  expect((await print('batch/pdf', { ids: Array.from({ length: 26 }, () => randomUUID()) })).statusCode).toBe(400);
  const bytes = (await deliverLive([...jobs].reverse())).toString('latin1');
  expect(bytes.match(/\/Type \/Page\b/g)).toHaveLength(2);
  const printed = [...bytes.matchAll(/<([a-f0-9]+)>/ig)].map(m => Buffer.from(m[1]!, 'hex').toString('latin1')).join('');
  expect(printed).toMatch(/AAAA[\s\S]*BBBB/);
  expect((await print(jobs[0] + '/pdf')).json().code).toBe('invalid_transition');
});

it('requires a delivered position specimen explicitly matched against a real leaf, even after scale confirmation', async () => {
  const printer = 'Position réelle';
  const id = await profile(printer);
  const saved = (await op('issued.save', paper(cheque))).json().data.id as string;
  const scale = await specimen(id, 'scale');
  expect((await print(scale + '/pdf')).statusCode).toBe(200);
  expect((await print(scale + '/confirm', { checkedAgainstRealLeaf: true })).statusCode).toBe(200);
  const position = await specimen(id, 'position');
  expect((await print(position + '/pdf')).statusCode).toBe(200);
  expect((await print(position + '/confirm', { checkedAgainstRealLeaf: false })).json().code).toBe('profile_uncalibrated');
  expect((await print('profile', { bookId: cheque, printer })).json()).toMatchObject({ generic: true, scaleOk: true, calibrated: false });
  await expect(begin(saved, id)).rejects.toThrow('profile_uncalibrated');
  expect((await print(position + '/confirm', { checkedAgainstRealLeaf: true })).statusCode).toBe(200);
  await expect(begin(saved, id)).resolves.toEqual(expect.any(String));
});

it('does not bind a changed same-bank RIB on lookup or carry its calibration through an explicit save', async () => {
  const printer = 'RIB modifié';
  const id = await profile(printer);
  await calibrate(id);
  const saved = (await op('issued.save', paper(cheque))).json().data.id as string;
  const stale = await specimen(id, 'position');
  expect((await print(stale + '/pdf')).statusCode).toBe(200);
  const state = () => db.asAdmin(q => q<{ accounts: Record<string,string>; revision: number }>('SELECT accounts,revision FROM printer_profiles WHERE id=$1', [id]));
  const before = await state();
  const edit = await op('bank_accounts.edit', { clientEventId: randomUUID(), accountId: bankId,
    label: 'Essai', bankName: 'Banque test', rib: '007000000000000000867890' }, 'owner');
  expect(edit.statusCode, edit.body).toBe(200);
  const changed = await state();
  expect(changed[0]?.accounts).toEqual(before[0]?.accounts);
  expect(changed[0]?.revision).toBe(Number(before[0]?.revision) + 1);
  expect((await print(stale + '/confirm', { checkedAgainstRealLeaf: true })).json().code).toBe('invalid_transition');
  const lookup = { bookId: cheque, printer };
  for (let i = 0; i < 2; i++) {
    expect((await print('profile', lookup)).json()).toMatchObject({ id, scaleOk: false, calibrated: false });
  }
  expect(await state()).toEqual(changed);
  await expect(begin(saved, id)).rejects.toThrow('profile_uncalibrated');
  const number = (await op('issued.get', { id: saved })).json().data.leafNumber;
  expect((await print('live', { profileId: id, papers: [{ paperId: saved, number }] }, 'owner')).json().code).toBe('profile_uncalibrated');
  expect(await history(saved)).toEqual([]);
  expect((await print('profile/save', { ...lookup, settings })).json()).toMatchObject({ id, scaleOk: false, calibrated: false });
  expect((await state())[0]?.revision).toBe(Number(changed[0]?.revision) + 1);
  expect((await print(stale + '/confirm', { checkedAgainstRealLeaf: true })).json().code).toBe('invalid_transition');
  await calibrate(id);
  await expect(begin(saved, id)).resolves.toEqual(expect.any(String));
});

it('refuses alterations and deletion of a delivered specimen, including privileged writes', async () => {
  const id = await specimen(await profile('Archives'), 'scale');
  expect((await print(id + '/pdf')).statusCode).toBe(200);
  for (const sql of ["UPDATE print_jobs SET snapshot=jsonb_set(snapshot,'{paper,payee}','\"Autre\"') WHERE id=$1",
    "UPDATE print_jobs SET sha256=repeat('a',64) WHERE id=$1", 'DELETE FROM print_jobs WHERE id=$1']) {
    await expect(db.asAdmin(q => q(sql, [id]))).rejects.toThrow('immutable_row');
  }
});

it('uses the admin CLI signature for Arabic preparation, specimens and private rendering across companies', async () => {
  const id = await profile('Signature arabe');
  await calibrate(id);
  expect((await print('issue-place')).json().arabicWordsConfirmed).toBe(false);
  expect((await op('issued.save', { ...paper(cheque), wordsLang: 'ar' })).json().code).toBe('arabic_words_unconfirmed');
  expect((await print('specimen', { profileId: id, mode: 'position', lang: 'ar' })).json().code).toBe('arabic_words_unconfirmed');
  const args = parseVerifyLegalParameterArgs(['--code','cheque_words_ar_confirmed','--valid-from','2026-12-01',
    '--verified-by','Signature fictive','--verified-at','2025-01-02T10:00:00Z','--verified-doc','test:relecture-0990']);
  const owner = { companyId: company.companyId, userId: company.userIds.owner };
  await expect(db.asUser(owner, q => q('SELECT app.admin_verify_legal_parameter($1,$2,$3,$4,$5)',
    [args.code,args.validFrom,args.verifiedBy,args.verifiedAt,args.verifiedDoc]))).rejects.toThrow(/permission denied/);
  await verifyLegalParameter(db.db, args);
  await verifyLegalParameter(db.db, args);
  await expect(verifyLegalParameter(db.db, { ...args, verifiedDoc: 'test:remplacement' })).rejects.toThrow('parameter_already_verified');
  expect((await print('issue-place', {}, 'other')).json().arabicWordsConfirmed).toBe(true);
  const arabic = await op('issued.save', { ...paper(cheque), wordsLang:'ar' });
  expect(arabic.statusCode, arabic.body).toBe(200);
  const job = await begin(arabic.json().data.id, id);
  const [row] = await db.asAdmin(q => q<{ words: string; expected: string }>("SELECT snapshot#>>'{paper,words}' AS words, app.cheque_amount_in_words(123456,'ar') AS expected FROM print_jobs WHERE id=$1", [job]));
  expect(row?.words).toBe(row?.expected);
  expect((await deliverLive([job])).toString('latin1')).toContain('/FontFile2');
  const test = await print('specimen', { profileId: id, mode:'position', lang:'ar' });
  expect((await print(test.json().id + '/pdf')).statusCode).toBe(200);
});

it('reproduces the Arabic review sheet from 0990 and reports the cheque rejection at zero', async () => {
  const sheet = readFileSync(new URL('../../docs/reviews/cheque-mots-arabe-echantillon.md', import.meta.url), 'utf8');
  const rows = [...sheet.matchAll(/^\| [\d ,]+ \| (\d+) \| (.+) \|$/gm)];
  expect(rows).toHaveLength(64);
  expect(rows[0]?.[2]).toContain('invalid_amount');
  await expect(db.db.query("SELECT app.cheque_amount_in_words(0,'ar')")).rejects.toThrow('invalid_amount');
  const cents = rows.slice(1).map(row => row[1]);
  const words = await db.db.query<{ words: string }>("SELECT app.cheque_amount_in_words(n,'ar') AS words FROM unnest($1::bigint[]) WITH ORDINALITY t(n,i) ORDER BY i", [cents]);
  expect(words.map(r => r.words)).toEqual(rows.slice(1).map(row => row[2]));
});

it.skipIf(!process.env.TEST_DATABASE_URL).each(['first print', 'reprint'] as const)(
  'allows only one concurrent %s of the same paper', async mode => {
  const { paperId, number, bookId } = await livePaper();
  const profileId = await profile('Concurrence ' + mode);
  await calibrate(profileId);
  let previousJobId: string | null = null;
  if (mode === 'reprint') {
    const delivered = await print('live', { profileId, papers: [{ paperId, number }] }, 'owner');
    expect(delivered.statusCode).toBe(200);
    previousJobId = (await history(paperId))[0].jobId;
    const receivedHash = createHash('sha256').update(delivered.rawPayload).digest('hex');
    expect((await print('answer', { jobId: previousJobId, answer: 'ok', receivedHash })).statusCode).toBe(200);
  }
  const args = [paperId, profileId, previousJobId ? '0000901' : number, previousJobId, previousJobId ? 'Essai en double' : null];
  const sql = 'SELECT app.instrument_live_begin($1,$2,$3,$4,$5) AS id';
  const first = await openPg(db.url!);
  const second = await openPg(db.url!);
  let competing: Promise<string> | undefined;
  try {
    for (const [conn, role, token] of [[first, 'owner', 'owner'], [second, 'achats', 'issuer']] as const) {
      await conn.exec("BEGIN; SET LOCAL ROLE app_user; SET LOCAL lock_timeout='20s'");
      await conn.query(`SELECT set_config('app.company_id',$1,true),set_config('app.user_id',$2,true),
        set_config('app.device_id',$3,true),set_config('app.cheque_session_hash',$4,true)`,
        [company.companyId, company.userIds[role], company.deviceId, sessionHash(token)]);
    }
    const [a] = await first.query<{ pid: number }>('SELECT pg_backend_pid() AS pid');
    const [b] = await second.query<{ pid: number }>('SELECT pg_backend_pid() AS pid');
    expect(a!.pid).not.toBe(b!.pid);
    const [winner] = await first.query<{ id: string }>(sql, args);
    competing = second.query(sql, args).then(() => 'opened', (err: Error) => err.message);
    await expect.poll(async () => (await db.db.query<{ blocked: boolean }>(
      'SELECT $1::int=ANY(pg_blocking_pids($2)) AS blocked', [a!.pid,b!.pid]))[0]?.blocked, { timeout: 10000 }).toBe(true);
    await first.exec('COMMIT');
    expect(await competing).toBe('invalid_transition');
    const jobs = await history(paperId);
    expect(jobs.map((job: { jobId: string }) => job.jobId)).toEqual(previousJobId ? [previousJobId, winner!.id] : [winner!.id]);
    const leaves = await db.db.query<{ state: string }>('SELECT state FROM instrument_leaves WHERE book_id=$1 ORDER BY number', [bookId]);
    expect(leaves.map(leaf => leaf.state)).toEqual(previousJobId ? ['spoiled','printing','free'] : ['printing','free','free']);
  } finally {
    await first.exec('ROLLBACK');
    await competing;
    await second.exec('ROLLBACK');
    await Promise.all([first.close(), second.close()]);
  }
});

it.skipIf(!process.env.TEST_DATABASE_URL).each(['specimen','live'] as const)(
  'serializes two concurrent print_open calls for a %s job and consumes exactly one delivery', async mode => {
  const profileId = await profile('Concurrent ' + mode);
  let id: string;
  if (mode === 'live') {
    await calibrate(profileId);
    const bookId = (await op('instrument_books.create', { clientEventId:randomUUID(),bankAccountId:bankId,
      kind:'cheque',firstNumber:'0000890',lastNumber:'0000891' })).json().data.id;
    const saved = await op('issued.save',paper(bookId));
    id = await begin(saved.json().data.id,profileId);
  } else id = await specimen(profileId,'scale');
  const first = await openPg(db.url!);
  const second = await openPg(db.url!);
  const hash = '1'.repeat(64);
  let competing: Promise<string> | undefined;
  try {
    for (const conn of [first,second]) {
      await conn.exec("BEGIN; SET LOCAL ROLE app_user; SET LOCAL lock_timeout='20s'");
      await conn.query("SELECT set_config('app.company_id',$1,true),set_config('app.user_id',$2,true)", [company.companyId,company.userIds.achats]);
    }
    const [a] = await first.query<{ pid: number }>('SELECT pg_backend_pid() AS pid');
    const [b] = await second.query<{ pid: number }>('SELECT pg_backend_pid() AS pid');
    expect(a!.pid).not.toBe(b!.pid);
    await first.query('SELECT app.instrument_print_open($1)', [id]);
    competing = second.query('SELECT app.instrument_print_open($1)', [id]).then(() => 'opened', (err: Error) => err.message);
    await expect.poll(async () => {
      const [wait] = await db.db.query<{ blocked: boolean }>('SELECT $1::integer=ANY(pg_blocking_pids($2)) AS blocked', [a!.pid,b!.pid]);
      return wait?.blocked;
    }, { timeout: 10000 }).toBe(true);
    await first.query('SELECT app.instrument_print_delivered($1,$2)', [id,hash]);
    await first.exec('COMMIT');
    expect(await competing).toBe('invalid_transition');
    const [job] = await db.db.query<{ sha256: string }>('SELECT sha256 FROM print_jobs WHERE id=$1',[id]);
    expect(job?.sha256).toBe(hash);
  } finally {
    await first.exec('ROLLBACK');
    await competing;
    await second.exec('ROLLBACK');
    await Promise.all([first.close(), second.close()]);
  }
});
