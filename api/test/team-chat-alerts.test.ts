// Alerts of Messages (1629): the encryption against the example of RFC 8291, the server's key, and the whole way from a
// message to the phone's service: who is rung, what the alert says, a dead address, a service that is down.
import { createDecipheriv, createECDH, createPublicKey, hkdfSync, randomBytes, verify } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { isPushAddress } from '@erp/contract';
import { seedCompany, type Role, type SeededCompany } from '../../db/src/seed.js';
import { createTestDb, type TestDb } from '../../db/src/testing.js';
import type { DbPool } from '../src/db.js';
import { parseMasterKey } from '../src/files/crypto.js';
import { buildServer } from '../src/server.js';
import { alertKeys, alertText, encryptAlert, vapidHeader } from '../src/team-chat/alerts.js';
import { bearer, fakeSessions, poolFor, testConfig } from './helpers.js';

const raw = (s: string) => Buffer.from(s, 'base64url');
const master = () => parseMasterKey(randomBytes(32).toString('base64'), 't1')!;

describe('encryption and signature', () => {
  it('gives the bytes of the example in RFC 8291, appendix A', () => {
    const sealed = encryptAlert(
      'When I grow up, I want to be a watermelon',
      { p256dh: 'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4', auth: 'BTBZMqHH6r4Tts7J_aSIgg' },
      { privateKey: raw('yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw'), salt: raw('DGv6ra1nlYgDCS1FRnbzlw') },
    );
    expect(sealed.toString('base64url')).toBe(
      'DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN',
    );
  });

  it('one key per master key, the same after a restart; the signature is good for the service it names', () => {
    const m = master();
    const keys = alertKeys(m)!;
    expect(alertKeys(m)!.publicKey).toBe(keys.publicKey);
    expect(alertKeys(master())!.publicKey).not.toBe(keys.publicKey);
    expect(alertKeys(null)).toBeNull();
    const [, jwt, k] = /^vapid t=([^,]+), k=(.+)$/.exec(vapidHeader(keys, 'https://fcm.googleapis.com/fcm/send/abc', 'https://mosaid.ma', new Date('2026-12-27T00:00:00Z')))!;
    expect(k).toBe(keys.publicKey);
    const [h, c, s] = jwt!.split('.') as [string, string, string];
    expect(JSON.parse(raw(c).toString())).toEqual({ aud: 'https://fcm.googleapis.com', exp: 1798372800, sub: 'https://mosaid.ma' });
    const p = raw(k!);
    const pub = createPublicKey({ key: { kty: 'EC', crv: 'P-256', x: p.subarray(1, 33).toString('base64url'), y: p.subarray(33).toString('base64url') }, format: 'jwk' });
    expect(verify('sha256', Buffer.from(`${h}.${c}`), { key: pub, dsaEncoding: 'ieee-p1363' }, raw(s))).toBe(true);
  });

  it('writes to the known alert services only', () => {
    for (const ok of ['https://fcm.googleapis.com/fcm/send/x', 'https://web.push.apple.com/x', 'https://db5p.notify.windows.com/w/?token=x', 'https://updates.push.services.mozilla.com/wpush/v2/x']) expect(isPushAddress(ok), ok).toBe(true);
    for (const no of ['http://fcm.googleapis.com/x', 'https://fcm.googleapis.com:8443/x', 'https://a:b@fcm.googleapis.com/x', 'https://fcm.googleapis.com.evil.ma/x', 'https://evilnotify.windows.com.ma/', 'https://127.0.0.1/x', 'https://postgres:5432/', 'x']) expect(isPushAddress(no), no).toBe(false);
  });

  it('says who and where, never what, in the phone\'s language', () => {
    const base = { chatId: 'c', authorName: 'Omar Alaoui' };
    expect(alertText({ ...base, lang: 'fr', title: null })).toMatchObject({ title: 'Omar Alaoui', body: 'Nouveau message' });
    expect(alertText({ ...base, lang: 'fr', title: 'Livraisons' })).toMatchObject({ title: 'Livraisons', body: 'Nouveau message de Omar Alaoui' });
    expect(alertText({ ...base, lang: 'ar', title: 'Livraisons' })).toMatchObject({ title: 'Livraisons', body: 'رسالة جديدة من Omar Alaoui' });
  });
});

describe('from a message to the phone', () => {
  let t: TestDb;
  let A: SeededCompany;
  let pool: DbPool;
  let app: ReturnType<typeof buildServer>;
  let chat = '';
  let answer = 201;
  let logs = '';
  const sent: { url: string; headers: Record<string, string>; body: Uint8Array }[] = [];
  const phone = createECDH('prime256v1');
  phone.generateKeys();
  const secret = randomBytes(16);
  const endpoint = 'https://fcm.googleapis.com/fcm/send/ventes-phone';
  const yes = { endpoint, p256dh: phone.getPublicKey().toString('base64url'), auth: secret.toString('base64url'), lang: 'fr' };

  const op = async <T = Record<string, unknown>>(name: string, token: string, payload: object = {}) => {
    const res = await app.inject({ method: 'POST', url: `/v1/op/${name}`, headers: bearer(token), payload });
    const j = res.json() as { data: T; code?: string };
    return { status: res.statusCode, data: j.data, code: j.code };
  };
  const write = (body: string) => op<{ id: string }>('team_chat.send', 'achats', { chatId: chat, clientEventId: crypto.randomUUID(), body, files: [] });
  /** Alerts leave after the answer: on a busy machine what must come is waited for, not timed. */
  const SLOW = { timeout: 15_000, interval: 50 };
  const settle = () => new Promise((r) => setTimeout(r, 400));
  const open = (body: Uint8Array) => {
    const b = Buffer.from(body);
    const server = b.subarray(21, 86);
    const ikm = Buffer.from(hkdfSync('sha256', phone.computeSecret(server), secret, Buffer.concat([Buffer.from('WebPush: info\0'), phone.getPublicKey(), server]), 32));
    const d = createDecipheriv('aes-128-gcm', Buffer.from(hkdfSync('sha256', ikm, b.subarray(0, 16), 'Content-Encoding: aes128gcm\0', 16)), Buffer.from(hkdfSync('sha256', ikm, b.subarray(0, 16), 'Content-Encoding: nonce\0', 12)));
    d.setAuthTag(b.subarray(-16));
    return JSON.parse(Buffer.concat([d.update(b.subarray(86, -16)), d.final()]).toString().replace(/\x02$/, '')) as Record<string, string>;
  };

  beforeAll(async () => {
    t = await createTestDb();
    A = await seedCompany(t, 'Alertes');
    pool = poolFor(t, 4);
    const roles: Role[] = ['owner', 'achats', 'ventes', 'worker'];
    app = buildServer({
      db: pool,
      config: testConfig({ filesMasterKey: master(), logLevel: 'warn' }),
      sessions: fakeSessions(Object.fromEntries(roles.map((r) => [r, { userId: A.userIds[r], companyId: A.companyId, deviceId: A.deviceId }]))),
      pushFetch: async (url, init) => {
        sent.push({ url, headers: init.headers, body: init.body });
        if (answer === 0) throw new TypeError('fetch failed');
        return { status: answer };
      },
      pushDelayMs: 50,
      logStream: { write: (s: string) => { logs += s; return true; } } as never,
    });
    await app.ready();
    await op('company.set_team_chat', 'owner', { on: true });
    chat = (await op<{ id: string }>('team_chat.open', 'achats', { userId: A.userIds.ventes })).data.id;
  });
  afterAll(async () => {
    await app.close();
    await pool.end();
    await t.db.close();
  });

  it('gives the public key to the office staff only; refuses an address that is no alert service', async () => {
    expect((await op<{ key: string }>('team_chat.push_key', 'ventes')).data.key).toMatch(/^B[A-Za-z0-9_-]{86}$/);
    expect((await op('team_chat.push_key', 'worker')).status).toBe(403);
    expect((await op('team_chat.push_on', 'worker', yes)).status).toBe(403);
    expect((await op('team_chat.push_on', 'ventes', { ...yes, endpoint: 'https://127.0.0.1/fcm/send/aaaaaaaaaa' })).status).toBe(400);
    expect((await op('team_chat.push_on', 'ventes', yes)).status).toBe(200);
    for (const name of ['team_chat.alerts', 'team_chat.push_gone']) expect((await op(name, 'achats')).status).toBe(404);
  });

  it('rings the phone with who wrote, sealed for that phone', async () => {
    expect((await write('le code est 4821')).status).toBe(200);
    expect(sent).toHaveLength(0); // after the answer, not before it
    await settle();
    expect(sent).toHaveLength(1);
    expect(sent[0]!.url).toBe(endpoint);
    expect(sent[0]!.headers).toMatchObject({ 'content-encoding': 'aes128gcm', urgency: 'high', topic: chat.replaceAll('-', '') });
    const said = open(sent[0]!.body);
    expect(said).toMatchObject({ body: 'Nouveau message', chat, lang: 'fr' });
    expect(JSON.stringify(said)).not.toContain('4821');
  });

  it('a note under a record (1631): the person named is rung; neither the text nor which record', async () => {
    const [cu] = await t.asAdmin((q) => q<{ id: string }>(
      `INSERT INTO customers (company_id, name, photo_path, created_by) VALUES ($1, 'Hôtel Atlas', 'test/p.jpg', $2) RETURNING id::text AS id`, [A.companyId, A.userIds.owner]));
    const ref = { recordType: 'customer', recordId: cu!.id };
    expect((await op<{ userId: string }[]>('team_chat.work_people', 'achats', ref)).data.map((p) => p.userId)).toContain(A.userIds.ventes);
    const before = sent.length;
    expect((await op('notes.post', 'achats', { ...ref, body: '@Ventes le code est 4821', clientEventId: crypto.randomUUID(), mentions: [A.userIds.ventes] })).status).toBe(200);
    await settle();
    expect(sent).toHaveLength(before + 1);
    const said = open(sent.at(-1)!.body);
    expect(said).toMatchObject({ body: 'Vous a cité dans une note', work: cu!.id });
    expect(JSON.stringify(said)).not.toMatch(/4821|Atlas/);
    const state = () => op<{ workUnread: number }>('team_chat.state', 'ventes');
    expect((await state()).data.workUnread).toBe(1);
    expect((await op<object[]>('team_chat.work', 'ventes')).data).toMatchObject([{ ...ref, label: 'Hôtel Atlas', named: true, unread: 1 }]);
    expect((await op('team_chat.work_read', 'ventes', ref)).status).toBe(200);
    expect((await state()).data.workUnread).toBe(0);
    expect((await op('team_chat.work_alerts', 'achats', { noteId: cu!.id })).status).toBe(404); // never a client's
  });

  it('a service that is down: the message is sent all the same, the log names nobody; a dead address is forgotten', async () => {
    const read = () => op('team_chat.read', 'ventes', { chatId: chat, seq: '999' });
    for (const [status, code] of [[0, 'TypeError'], [500, 'push_500']] as const) {
      await read();
      answer = status;
      expect((await write('encore')).status).toBe(200);
      await vi.waitFor(() => expect(logs).toContain(code), SLOW);
    }
    expect(logs).not.toContain('ventes-phone');
    await read();
    answer = 410;
    await write('encore');
    await vi.waitFor(async () => expect(await t.asAdmin((q) => q('SELECT 1 FROM team_chat_push'))).toHaveLength(0), SLOW);
    const before = sent.length;
    await read();
    await write('encore');
    await settle();
    expect(sent).toHaveLength(before);
  });

  it('switched off: nothing leaves', async () => {
    await op('team_chat.push_on', 'ventes', yes);
    const before = sent.length;
    await op('team_chat.read', 'ventes', { chatId: chat, seq: '999' });
    await write('dernier');
    await op('company.set_team_chat', 'owner', { on: false });
    await settle();
    expect(sent).toHaveLength(before);
  });
});
