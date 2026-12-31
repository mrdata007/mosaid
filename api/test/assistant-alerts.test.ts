// The assistant's alerts (1634), the whole way: a phone says yes, the round looks as that person, the phone's service gets a
// sealed alert. Who is rung and when, what it says (numbers only), who is never rung, what happens when something breaks.
import { createDecipheriv, createECDH, hkdfSync, randomBytes } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Role } from '../../db/src/seed.js';
import { createTestDb, type TestDb } from '../../db/src/testing.js';
import { approveInvoiceText, createInvoice, postInvoice, seedInvoicing, serviceLine, type InvoicingCo } from '../../db/test/fixtures/invoicing.js';
import { alertOf, helloText } from '../src/assistant-alerts/text.js';
import { makeAssistantRound } from '../src/assistant-alerts/worker.js';
import type { DbPool } from '../src/db.js';
import { parseMasterKey } from '../src/files/crypto.js';
import { buildServer } from '../src/server.js';
import { alertKeys } from '../src/team-chat/alerts.js';
import { bearer, fakeSessions, poolFor, testConfig } from './helpers.js';

const master = parseMasterKey(randomBytes(32).toString('base64'), 't1')!;
const phone = createECDH('prime256v1');
phone.generateKeys();
const secret = randomBytes(16);
const at = (name: string) => `https://fcm.googleapis.com/fcm/send/${name}`;
const yes = (name: string, o: object = {}) =>
  ({ endpoint: at(name), p256dh: phone.getPublicKey().toString('base64url'), auth: secret.toString('base64url'), lang: 'fr', marches: true, business: true, hello: false, ...o });
const open = (body: Uint8Array) => {
  const b = Buffer.from(body);
  const server = b.subarray(21, 86);
  const ikm = Buffer.from(hkdfSync('sha256', phone.computeSecret(server), secret, Buffer.concat([Buffer.from('WebPush: info\0'), phone.getPublicKey(), server]), 32));
  const d = createDecipheriv('aes-128-gcm', Buffer.from(hkdfSync('sha256', ikm, b.subarray(0, 16), 'Content-Encoding: aes128gcm\0', 16)), Buffer.from(hkdfSync('sha256', ikm, b.subarray(0, 16), 'Content-Encoding: nonce\0', 12)));
  d.setAuthTag(b.subarray(-16));
  return JSON.parse(Buffer.concat([d.update(b.subarray(86, -16)), d.final()]).toString().replace(/\x02$/, '')) as Record<string, string>;
};

describe('the words', () => {
  it('French agrees with the number, Arabic says "label: number", nothing else than numbers', () => {
    expect(alertOf('business', { late: 2, stock: 1, papers: 3 }, 'fr', 'Atlas')).toEqual({
      title: 'À voir aujourd’hui · Atlas', body: '2 clients en retard de paiement, 1 produit à commander, 3 documents à renouveler', go: 'assistant', lang: 'fr' });
    expect(alertOf('business', { late: 1, stock: 0, papers: 0, warnings: 2 }, 'fr', 'Atlas').body).toBe('2 opérations à vérifier, 1 client en retard de paiement');
    expect(alertOf('business', { late: 0, stock: 0, papers: 0, warnings: 1 }, 'ar', 'Atlas').body).toBe('عمليات يجب التحقق منها: 1');
    expect(alertOf('business', { late: 0, stock: 4, papers: 0 }, 'fr', 'Atlas').body).toBe('4 produits à commander');
    expect(alertOf('business', { late: 2, stock: 1, papers: 0 }, 'ar', 'Atlas').body).toBe('زبناء متأخرون عن الأداء: 2، منتجات يجب طلبها: 1');
    expect(alertOf('deadlines', { in2: 1, in7: 0, tenderId: 'x' }, 'fr', 'Atlas')).toMatchObject({ body: '1 marché suivi dans 2 jours', go: 'deadlines', id: 'x' });
    expect(alertOf('deadlines', { in2: 1, in7: 2, tenderId: null }, 'fr', 'Atlas')).not.toHaveProperty('id');
    expect(alertOf('tenders', { count: 1 }, 'fr', 'Atlas').body).toBe('1 nouveau marché pour votre société');
    expect(alertOf('tenders', { count: 3 }, 'fr', 'Atlas').body).toBe('3 nouveaux marchés pour votre société');
    expect(helloText('ar', 'Atlas')).toMatchObject({ go: 'settings', lang: 'ar' });
  });
});

describe('from the yes to the phone', () => {
  let t: TestDb;
  let A: InvoicingCo;
  let B: InvoicingCo;
  let pool: DbPool;
  let app: ReturnType<typeof buildServer>;
  let today = '';
  let monday = '';
  let clock = new Date();
  let answer = 201;
  let logs: string[] = [];
  let sent: { url: string; headers: Record<string, string>; body: Uint8Array }[] = [];
  let round: ReturnType<typeof makeAssistantRound>;
  /** The same server with FINANCE_AGENT=on (1636). */
  let withAgent: ReturnType<typeof makeAssistantRound>;
  let agentApp: ReturnType<typeof buildServer>;

  const admin = <R = Record<string, unknown>>(sql: string, params: unknown[] = []) => t.asAdmin((q) => q<R>(sql, params));
  const shift = (iso: string, n: number) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
  /** An hour of Casablanca (the database knows its offset). */
  const go = async (day: string, time: string) => {
    clock = new Date((await admin<{ v: string }>(`SELECT to_char((($1 || ' ' || $2)::timestamp AT TIME ZONE 'Africa/Casablanca') AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS v`, [day, time]))[0]!.v);
    sent = [];
    const report = await round();
    return { report, said: sent.map((s) => ({ to: s.url.split('/').pop(), ...open(s.body) }) as Record<string, string>) };
  };
  const op = async <T = Record<string, unknown>>(name: string, token: string, payload: object = {}) => {
    const res = await app.inject({ method: 'POST', url: `/v1/op/${name}`, headers: bearer(token), payload });
    const j = res.json() as { data: T; code?: string };
    return { status: res.statusCode, data: j.data, code: j.code };
  };
  const on = async (token: string, name: string, o: object = {}) => {
    expect(await op('assistant_alerts.set', token, yes(name, o))).toMatchObject({ status: 200 });
    // said yes long ago
    await admin(`UPDATE assistant_alert_phones SET created_at = now() - interval '30 days' WHERE endpoint = $1`, [at(name)]);
  };
  const paper = (co: InvoicingCo, expires: string) => admin(
    `INSERT INTO drive_documents (company_id, folder_id, name, owner_id, doc_type, expires_on)
     SELECT $1, f.id, 'Attestation secrète', $2, 'attestation_cnss', $3::date FROM drive_folders f WHERE f.company_id = $1 AND f.system_key = 'societe'`,
    [co.co.companyId, co.co.userIds.owner, expires]);
  const tender = async (co: InvoicingCo, day: string, time = '10:00', stage = 'etude') => (await admin<{ id: string }>(
    `INSERT INTO tenders (company_id, reference, buyer_name, object, nature, stage, submission_deadline, created_by)
     VALUES ($1, $2, 'Commune Test', 'Chaussée', 'travaux', $3, ($4 || ' ' || $5)::timestamp AT TIME ZONE 'Africa/Casablanca', $6) RETURNING id::text AS id`,
    [co.co.companyId, `T-${crypto.randomUUID().slice(0, 8)}`, stage, day, time, co.co.userIds.owner]))[0]!.id;
  const publish = (refs: string[]) => t.asAdmin(async (q) => {
    await q('SET LOCAL ROLE app_notice_importer');
    const id = (await q<{ v: string }>('SELECT app.notice_import_begin()::text AS v'))[0]!.v;
    await q('SELECT app.notice_import_publish($1, $2::jsonb)', [id, JSON.stringify(refs.map((ref) => ({
      org: 'alerte', ref, reference: `${ref}/2026`, procedure: 'aoo', nature: 'travaux', object: `Réfection de la voirie lot ${ref}`, buyer_name: `Commune ${ref}`,
      place: 'Salé', estimate_centimes: 140_400_000, submission_deadline_local: `${shift(monday, 40)}T15:00` })))]);
    await q('SELECT app.notice_import_end($1, 1, 0, 0, NULL)', [id]);
  });

  beforeAll(async () => {
    t = await createTestDb();
    A = await seedInvoicing(t, 'Alpha');
    B = await seedInvoicing(t, 'Beta');
    today = (await admin<{ d: string }>(`SELECT to_char(app._casablanca_day(now()), 'YYYY-MM-DD') AS d`))[0]!.d;
    monday = shift(today, (8 - new Date(`${today}T00:00:00Z`).getUTCDay()) % 7);
    pool = poolFor(t, 4);
    const roles: Role[] = ['owner', 'worker', 'finance', 'magasin', 'ventes'];
    const sessions = fakeSessions({
      ...Object.fromEntries(roles.map((r) => [r, { userId: A.co.userIds[r], companyId: A.co.companyId, deviceId: A.co.deviceId }])),
      bOwner: { userId: B.co.userIds.owner, companyId: B.co.companyId, deviceId: B.co.deviceId },
    });
    app = buildServer({ db: pool, config: testConfig({ filesMasterKey: master }), sessions });
    await app.ready();
    const make = (financeAgent?: 'on') => makeAssistantRound({
      pool, ...(financeAgent ? { financeAgent } : {}), keys: alertKeys(master)!, contact: 'https://mosaid.ma', now: () => clock,
      log: { warn: (o, msg) => { logs.push(JSON.stringify([msg, o])); } },
      fetch: async (url, init) => {
        sent.push({ url, headers: init.headers, body: init.body });
        if (answer === 0) throw new TypeError('fetch failed');
        return { status: answer };
      },
    });
    round = make();
    withAgent = make('on');
    agentApp = buildServer({ db: pool, config: testConfig({ filesMasterKey: master, financeAgent: 'on' }), sessions });
    await agentApp.ready();
  });
  afterAll(async () => {
    await app.close();
    await agentApp.close();
    await pool.end();
    await t.db.close();
  });
  beforeEach(async () => {
    answer = 201;
    logs = [];
    for (const table of ['assistant_alert_phones', 'assistant_alert_state', 'drive_documents', 'tenders']) await admin(`DELETE FROM ${table}`);
  });

  it('says what the person may ask for; refuses an address that is no alert service, and a kind without the right', async () => {
    expect((await op('assistant_alerts.get', 'owner')).data).toEqual({ me: A.co.userIds.owner, company: A.co.companyId, key: alertKeys(master)!.publicKey, canMarches: true, canBusiness: true, marches: false, business: false });
    expect((await op('assistant_alerts.get', 'worker')).data).toMatchObject({ canMarches: false, canBusiness: false });
    expect((await op('assistant_alerts.set', 'worker', yes('w'))).status).toBe(403);
    expect((await op('assistant_alerts.set', 'owner', { ...yes('x'), endpoint: 'https://127.0.0.1/fcm/send/aaaaaaaaaa' })).status).toBe(400);
    await on('owner', 'patron', { marches: false });
    expect((await op('assistant_alerts.get', 'owner', { endpoint: at('patron') })).data).toMatchObject({ marches: false, business: true });
    expect((await op('assistant_alerts.get', 'finance', { endpoint: at('patron') })).data).toMatchObject({ marches: false, business: false });
    await op('assistant_alerts.set', 'owner', yes('patron', { marches: false, business: false }));
    expect(await admin('SELECT 1 FROM assistant_alert_phones')).toHaveLength(0);
  });

  it('the hello comes once, sealed for the phone, and only after a tap', async () => {
    await on('owner', 'patron', { hello: true });
    await on('bOwner', 'beta');
    expect((await go(monday, '03:00')).said).toEqual([{ to: 'patron', title: 'Mosaid · Alpha', body: 'Les alertes sont activées sur cet appareil.', go: 'settings', lang: 'fr' }]);
    expect(sent[0]!.headers).toMatchObject({ 'content-encoding': 'aes128gcm', urgency: 'normal', topic: 'assistant-hello' });
    expect((await go(monday, '03:01')).said).toEqual([]);
  });

  it('the morning: late customers, papers; numbers only, each company its own, once a day, silent when nothing is new', async () => {
    const inv = await createInvoice(t, A.as('office'), A.p.customer, [serviceLine(10000)], shift(today, -60));
    await approveInvoiceText(t, A, inv);
    await postInvoice(t, A.as('office'), inv);
    await paper(A, shift(monday, 10));
    await paper(A, shift(monday, 200));
    await on('owner', 'patron');
    await on('bOwner', 'beta');
    expect((await go(monday, '07:59')).said).toEqual([]);
    const first = await go(monday, '08:01');
    expect(first.said).toEqual([{ to: 'patron', title: 'À voir aujourd’hui · Alpha', body: '1 client en retard de paiement, 1 document à renouveler', go: 'assistant', lang: 'fr' }]);
    expect((await go(monday, '08:02')).report).toEqual({ looked: 0, sent: 0, failed: 0 });
    expect((await go(shift(monday, 1), '08:01')).said).toEqual([]); // Tuesday, the same list
    await paper(A, shift(monday, 15));
    expect((await go(shift(monday, 2), '09:00')).said[0]).toMatchObject({ body: '1 client en retard de paiement, 2 documents à renouveler' });
    expect((await go(shift(monday, 3), '12:30')).said).toEqual([]); // the morning is over
    await paper(A, shift(monday, 16));
    expect((await go(shift(monday, 6), '09:00')).said).toEqual([]); // Sunday
    expect((await go(shift(monday, 7), '09:00')).said).toHaveLength(1);
    expect((await go(shift(monday, 14), '09:00')).said).toHaveLength(1); // Monday: the reminder of what is left
    expect((await op('assistant_alerts.today', 'owner')).data).toMatchObject({ late: 1, deadlines: 0 });
  });

  it('nobody is told of what their screens do not show', async () => {
    await on('finance', 'compta', { marches: false });
    await on('owner', 'patron', { marches: false });
    const [fin] = await admin<{ late: boolean; papers: boolean }>(
      `SELECT bool_or(permission_code = 'payments.view') AS late, bool_or(permission_code = 'drive.view') AS papers FROM role_permissions WHERE role_id = $1`, [A.co.roleIds.finance]);
    expect(fin!.late).toBe(true);
    await admin(`DELETE FROM role_permissions WHERE role_id = $1 AND permission_code = 'payments.view'`, [A.co.roleIds.finance]);
    try {
      const { said } = await go(monday, '08:01');
      expect(said.filter((s) => s.to === 'patron')).toMatchObject([{ body: '1 client en retard de paiement' }]);
      expect(said.filter((s) => s.to === 'compta')).toEqual([]);
      expect((await op('assistant_alerts.today', 'finance')).data).toMatchObject({ late: null });
    } finally {
      await admin(`INSERT INTO role_permissions (company_id, role_id, permission_code) VALUES ($1, $2, 'payments.view')`, [A.co.companyId, A.co.roleIds.finance]);
    }
    expect((await op('assistant_alerts.today', 'worker')).data).toEqual({ late: null, stock: null, papers: null, deadlines: null });
  });

  it('low stock goes to who can order or put it right, not to who only reads it', async () => {
    const [item] = await admin<{ id: string }>(`SELECT id::text AS id FROM items WHERE company_id = $1 AND item_type IS DISTINCT FROM 'service' AND active LIMIT 1`, [A.co.companyId]);
    await admin(`UPDATE items SET min_qty_base = 999999 WHERE id = $1`, [item!.id]);
    await on('magasin', 'depot', { marches: false });
    expect((await go(monday, '08:01')).said).toMatchObject([{ to: 'depot', body: '1 produit à commander' }]);
    expect((await op('assistant_alerts.today', 'magasin')).data).toMatchObject({ late: null, stock: 1 });
    await op('assistant_alerts.today', 'worker').then((r) => expect(r.data).toMatchObject({ stock: null }));
    await admin(`UPDATE items SET min_qty_base = NULL WHERE id = $1`, [item!.id]);
  });

  it('deadlines: seven and two days before, for the tenders still in hand; one alone opens itself', async () => {
    const d = shift(monday, 9);
    const one = await tender(A, d, '23:30');
    const dropped = await tender(A, d);
    await admin(`UPDATE tenders SET stage = 'annule', cancel_reason = 'test' WHERE id = $1`, [dropped]);
    await on('owner', 'patron', { business: false });
    await on('bOwner', 'beta', { business: false });
    const heard: string[] = [];
    for (let i = 0; i <= 9; i++) for (const s of (await go(shift(monday, i), '08:05')).said) heard.push(`${i}:${s.to}:${s.body}:${s.id}`);
    expect(heard).toEqual([`2:patron:1 marché suivi dans 7 jours:${one}`, `7:patron:1 marché suivi dans 2 jours:${one}`]);
  });

  it('new tenders: once, after the morning collection, only those that match; none with the pack off', async () => {
    await publish(['8001']);
    await admin(`UPDATE tender_notices SET first_seen_at = $1::date - 20`, [monday]);
    await t.asUser(A.as('owner'), (q) => q(`SELECT app.reco_alert_save_once(gen_random_uuid(), NULL, '{"label":"Voirie","words":["voirie"]}'::jsonb, NULL)`));
    await on('owner', 'patron');
    await on('bOwner', 'beta');
    await publish(['8002', '8003']);
    await admin(`UPDATE tender_notices SET first_seen_at = ($1 || ' 09:00')::timestamp AT TIME ZONE 'Africa/Casablanca' WHERE portal_ref IN ('8002', '8003')`, [monday]);
    expect((await go(monday, '12:10')).said).toEqual([]);
    expect((await go(monday, '12:20')).said).toEqual([{ to: 'patron', title: 'Marchés publics · Alpha', body: '2 nouveaux marchés pour votre société', go: 'tenders', lang: 'fr' }]);
    expect((await go(monday, '15:00')).said).toEqual([]);
    expect((await go(shift(monday, 1), '12:20')).said).toEqual([]); // told already
    await publish(['8005']);
    const [alone] = await admin<{ id: string }>(`UPDATE tender_notices SET first_seen_at = ($1 || ' 12:30')::timestamp AT TIME ZONE 'Africa/Casablanca' WHERE portal_ref = '8005' RETURNING id::text AS id`, [shift(monday, 1)]);
    await admin(`UPDATE assistant_alert_state SET last_day = last_day - 1 WHERE kind = 'tenders'`);
    expect((await go(shift(monday, 1), '13:00')).said).toMatchObject([{ body: '1 nouveau marché pour votre société', go: 'tenders', id: alone!.id }]);
    await publish(['8004']);
    await admin(`UPDATE tender_notices SET first_seen_at = ($1 || ' 09:00')::timestamp AT TIME ZONE 'Africa/Casablanca' WHERE portal_ref = '8004'`, [shift(monday, 2)]);
    await admin(`UPDATE companies SET construction_pack = false WHERE id = $1`, [A.co.companyId]);
    expect((await op('assistant_alerts.get', 'owner', { endpoint: at('patron') })).data).toMatchObject({ canMarches: false, marches: false, canBusiness: true });
    expect((await op('assistant_alerts.today', 'owner')).data).toMatchObject({ deadlines: null });
    expect((await go(shift(monday, 2), '12:20')).said).toEqual([]);
    await admin(`UPDATE companies SET construction_pack = true WHERE id = $1`, [A.co.companyId]);
  });

  it('gone people, revoked phones and closed accounts are silent; the phone of the next person is theirs alone', async () => {
    await paper(A, monday);
    await on('owner', 'patron');
    await on('finance', 'compta', { marches: false });
    const seat = (active: boolean) => admin(`UPDATE memberships SET active = $3 WHERE company_id = $1 AND user_id = $2`, [A.co.companyId, A.co.userIds.finance, active]);
    await seat(false);
    expect((await go(monday, '08:01')).said.map((s) => s.to)).toEqual(['patron']);
    await seat(true);
    await admin('DELETE FROM assistant_alert_state');
    await admin(`UPDATE enrolled_devices SET revoked_at = now() WHERE id = $1`, [A.co.deviceId]);
    expect((await go(monday, '08:02')).report.looked).toBe(0);
    await admin(`UPDATE enrolled_devices SET revoked_at = NULL WHERE id = $1`, [A.co.deviceId]);
    await admin(`UPDATE companies SET plan_state = 'locked' WHERE id = $1`, [A.co.companyId]);
    expect((await go(monday, '08:03')).report.looked).toBe(0);
    await admin(`UPDATE companies SET plan_state = 'active' WHERE id = $1`, [A.co.companyId]);
    await admin(`DELETE FROM assistant_alert_phones WHERE endpoint = $1`, [at('compta')]);
    await on('finance', 'patron', { marches: false });
    expect(await admin('SELECT user_id::text AS u FROM assistant_alert_phones')).toEqual([{ u: A.co.userIds.finance }]);
  });

  it('a dead address is forgotten; a service that is down is logged without a name, and does not ring twice', async () => {
    await paper(A, monday);
    await on('owner', 'patron', { marches: false });
    answer = 500;
    expect((await go(monday, '08:01')).report).toMatchObject({ sent: 0, failed: 1 });
    expect(logs.join()).toContain('push_500');
    expect(logs.join()).not.toMatch(/patron|Alpha|fcm/);
    answer = 201;
    expect((await go(monday, '08:02')).said).toEqual([]);
    answer = 410;
    await go(shift(monday, 7), '08:01');
    expect(await admin('SELECT 1 FROM assistant_alert_phones')).toHaveLength(0);
  });

  it('the odd entries of the night (1636): counted only with the agent on, for who may see them; rung once; gone once decided', async () => {
    const list = async (token: string, server = agentApp) => {
      const res = await server.inject({ method: 'POST', url: '/v1/op/assistant_alerts.today', headers: bearer(token), payload: {} });
      return (res.json() as { data: Record<string, number | null> }).data;
    };
    const plain = round;
    // the mistake: 25 000 DH taken in cash from one customer, yesterday
    const [reg] = await t.asUser(A.as('owner'), (q) => q<{ id: string }>(`SELECT app.create_cash_register('Caisse 1636', NULL)::text AS id`));
    await t.asUser(A.as('owner'), (q) => q(`SELECT app.record_customer_payment($1, 'cash', 2500000, $2::date, '{}'::jsonb, $3, '[]'::jsonb, NULL, NULL)`, [A.p.customer, shift(today, -1), reg!.id]));
    await admin(`ALTER TABLE payments DISABLE TRIGGER payments_immutable`);
    await admin(`UPDATE payments SET created_at = ($2::date + time '12:00') AT TIME ZONE 'Africa/Casablanca' WHERE company_id = $1`, [A.co.companyId, shift(today, -1)]);
    await admin(`ALTER TABLE payments ENABLE TRIGGER payments_immutable`);
    expect(await list('owner')).not.toHaveProperty('warnings'); // the company has not switched it on
    for (const co of [A, B])
      await admin(`INSERT INTO finance_agent_settings (company_id, enabled, enabled_by, enabled_at, notice_version) VALUES ($1, true, $2, now() - interval '3 days', '2026-11-27')`, [co.co.companyId, co.co.userIds.owner]);
    expect(await list('owner')).toMatchObject({ warnings: 0 });
    for (const co of [A, B])
      await t.asAdmin(async (q) => {
        await q('SET LOCAL ROLE app_auth');
        expect((await q<{ r: object }>('SELECT finance.run_alerts($1, $2::date) AS r', [co.co.companyId, shift(today, -1)]))[0]!.r).toMatchObject({ status: 'ok' });
      });
    const found = await admin<{ id: string; rule: string }>(`SELECT id::text AS id, rule FROM finance_alerts WHERE company_id = $1`, [A.co.companyId]);
    expect(found.map((f) => f.rule)).toEqual(['A6_cash_sale']);

    expect(await list('owner')).toMatchObject({ warnings: 1 });
    expect(await list('bOwner')).toMatchObject({ warnings: 0 });
    expect(await list('worker')).not.toHaveProperty('warnings');
    expect(await list('magasin')).not.toMatchObject({ warnings: 1 }); // no right to payments
    expect(await list('owner', app)).not.toHaveProperty('warnings'); // server without the agent

    await on('owner', 'patron', { marches: false });
    await on('magasin', 'depot', { marches: false });
    try {
      round = withAgent;
      const first = (await go(monday, '08:01')).said;
      expect(first.find((s) => s.to === 'patron')!.body).toMatch(/^1 opération à vérifier/);
      expect(first.filter((s) => s.to === 'depot' && /vérifier/.test(s.body!))).toEqual([]);
      expect((await go(shift(monday, 1), '08:01')).said).toEqual([]); // the same one does not ring again
      await admin('DELETE FROM assistant_alert_state');
      round = plain;
      expect((await go(monday, '08:03')).said.filter((s) => /vérifier/.test(s.body!))).toEqual([]);
    } finally {
      round = plain;
    }
    await t.asUser(A.as('owner'), (q) => q(`SELECT app.finance_alert_decide_once(gen_random_uuid(), $1, 'normal', 'Vérifié', 'on')`, [found[0]!.id]));
    expect(await list('owner')).toMatchObject({ warnings: 0 });
  });

  it('two servers at the same minute ring once; the web cannot reach the server\'s functions', async () => {
    await paper(A, monday);
    await on('owner', 'patron', { marches: false });
    await go(monday, '07:00');
    clock = new Date((await admin<{ v: string }>(`SELECT to_char((($1 || ' 08:01')::timestamp AT TIME ZONE 'Africa/Casablanca') AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS v`, [monday]))[0]!.v);
    await Promise.all([round(), round()]);
    expect(sent).toHaveLength(1);
    for (const sql of [`SELECT * FROM auth.assistant_alerts_due(now(), 5)`, `SELECT * FROM auth.assistant_alert_phones('${A.co.companyId}', '${A.co.userIds.owner}', 'business')`, 'SELECT * FROM auth.assistant_alert_hello()', 'SELECT * FROM app._assistant_live_phones()', 'SELECT * FROM assistant_alert_phones', 'SELECT * FROM assistant_alert_state', 'SELECT * FROM finance_alerts'])
      await expect(t.asUser(A.as('owner'), (q) => q(sql)), sql).rejects.toThrow(/permission denied/);
  });
});
