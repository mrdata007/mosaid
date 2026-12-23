// The WhatsApp inbox routes of the admin program (1612): roles, the guard, list, conversation, read mark, answer, bot
// switch, file headers, deletion, and nothing personal in the logs. Invented people and numbers.
import { createHash, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AdminWaListAnswer, AdminWaThreadAnswer, z } from '@erp/contract';
import { createTestDb, type TestDb } from '../../db/src/testing.js';
import type { DbPool } from '../src/db.js';
import { adminApp, call, H, login, newStaff, type AdminApp } from './admin-helpers.js';
import { poolFor } from './helpers.js';

const BASE = '/admin/v1/whatsapp';
const PDF = Buffer.from('%PDF-1.4\n%%EOF\n', 'latin1');

let t: TestDb;
let pool: DbPool;
let A: AdminApp;
let expl = '';
let adm = '';
let lect = '';

const receive = (phone: string | null, uid: string | null, body: string | null, o: { kind?: string; media?: string; file?: string; name?: string } = {}) =>
  t
    .asAdmin(async (q) => {
      await q('SET LOCAL ROLE app_auth');
      return q<{ c: string; m: string }>(
        `SELECT conversation_id::text AS c, message_id::text AS m FROM auth.wa_inbox_receive($1, $2, $3, $4, $5, $6, now(), $7, $8, false)`,
        [`wamid.${randomUUID()}`, phone, uid, o.name ?? null, o.kind ?? 'text', body, o.media ?? null, o.file ?? null],
      );
    })
    .then((r) => r[0]!);
const store = (message: string, mime: string, data: Buffer) =>
  t.asAdmin(async (q) => {
    await q('SET LOCAL ROLE app_auth');
    await q('SELECT auth.wa_media_store($1, $2, $3, $4)', [message, mime, createHash('sha256').update(data).digest('hex'), data]);
  });
const get = (url: string, cookie: string) => call(A.app, 'GET', `${BASE}${url}`, { cookie });
const post = (url: string, body: object, cookie: string) => call(A.app, 'POST', `${BASE}${url}`, { cookie, body });
const thread = async (id: string) => (await get(`/conversations/${id}`, expl)).body as unknown as z.output<typeof AdminWaThreadAnswer>;

beforeAll(async () => {
  t = await createTestDb();
  pool = poolFor(t);
  A = await adminApp(pool, {}, 'debug');
  expl = await login(A.app, t, await newStaff(t, 'wa_expl', 'exploitation', { temporary: false }));
  adm = await login(A.app, t, await newStaff(t, 'wa_adm', 'admin', { temporary: false }));
  lect = await login(A.app, t, await newStaff(t, 'wa_lect', 'lecture', { temporary: false }));
});
afterAll(async () => {
  await A.app.close();
  await pool.end();
  await t.db.close();
});

describe('who may', () => {
  it('lecture is refused everywhere, exploitation cannot delete, a call without the guard header never arrives', async () => {
    const { c, m } = await receive('+212600020001', null, 'Bonjour');
    const all: ['GET' | 'POST', string][] = [
      ['GET', '/unread'],
      ['GET', '/conversations'],
      ['GET', `/conversations/${c}`],
      ['GET', `/messages/${m}/file`],
      ['POST', `/conversations/${c}/read`],
      ['POST', `/conversations/${c}/reply`],
      ['POST', `/conversations/${c}/bot`],
      ['POST', `/conversations/${c}/delete`],
    ];
    for (const [method, url] of all) {
      const r = await call(A.app, method, BASE + url, { cookie: lect, ...(method === 'POST' ? { body: {} } : {}) });
      expect([r.status, r.body], url).toEqual([403, { code: 'forbidden_role' }]);
      const headers = H();
      delete headers['x-mosaid-admin'];
      const bare = await call(A.app, method, BASE + url, { cookie: adm, headers, ...(method === 'POST' ? { body: {} } : {}) });
      expect(bare.status, url).toBeGreaterThanOrEqual(400);
      expect(Object.keys(bare.body), url).toEqual(['code']);
    }
    const del = { clientEventId: randomUUID(), reason: 'la personne a demandé la suppression' };
    expect((await post(`/conversations/${c}/delete`, del, expl)).body).toEqual({ code: 'forbidden_role' });
  });
});

describe('the inbox', () => {
  it('list, badge, conversation, read mark', async () => {
    const before = (await get('/unread', expl)).body.unread as number;
    const { c } = await receive('+212600020002', null, 'Vos tarifs ?', { name: 'Contact Exemple' });
    await receive(null, 'MA.adminroute1', 'sans numéro');
    expect((await get('/unread', expl)).body).toEqual({ unread: before + 2 });
    const list = (await get('/conversations?filter=unread', expl)).body as unknown as z.output<typeof AdminWaListAnswer>;
    expect(list.rows[0]).toMatchObject({ name: null, phone: null, unread: 1 });
    expect(list.rows[1]).toMatchObject({ id: c, name: 'Contact Exemple', phone: '+212600020002', companies: [], preview: { direction: 'in', kind: 'text', body: 'Vos tarifs ?', status: null } });
    const th = await thread(c);
    expect(th).toMatchObject({ botPaused: false, unread: 1, older: false });
    expect(new Date(th.replyUntil!).getTime()).toBeGreaterThan(Date.now() + 23 * 3_600_000);
    expect((await post(`/conversations/${c}/read`, { upTo: th.messages[0]!.createdAt }, expl)).body).toEqual({ ok: true });
    expect((await thread(c)).unread).toBe(0);
    for (const bad of ['/conversations?filter=x', '/conversations?page=0', `/conversations/${c}?before=x`]) expect((await get(bad, expl)).status, bad).toBe(400);
    for (const none of ['/conversations/x', `/conversations/${randomUUID()}`, `/messages/${randomUUID()}/file`]) expect((await get(none, expl)).status, none).toBe(404);
    expect((await post(`/conversations/${c}/read`, { upTo: 'hier' }, expl)).status).toBe(400);
  });

  it('an answer is queued once; closed window 409; the longest text of WhatsApp fits; bot switch', async () => {
    const { c, m } = await receive('+212600020003', null, 'Bonjour');
    expect((await thread(c)).answersId).toBe(m);
    const body = { clientEventId: randomUUID(), answersId: m, text: 'Bonjour,\nvoici la réponse' };
    const first = await post(`/conversations/${c}/reply`, body, expl);
    expect(first.status).toBe(200);
    expect((await post(`/conversations/${c}/reply`, body, expl)).body).toEqual(first.body);
    const long = await post(`/conversations/${c}/reply`, { clientEventId: randomUUID(), answersId: m, text: 'ش'.repeat(4096) }, expl);
    expect(long.status).toBe(200);
    for (const text of ['', ' \n ', 'x'.repeat(4097), 'a\u0000b']) expect((await post(`/conversations/${c}/reply`, { clientEventId: randomUUID(), answersId: m, text }, expl)).status).toBe(400);
    expect((await post(`/conversations/${c}/reply`, { clientEventId: randomUUID(), text: 'à qui ?' }, expl)).status).toBe(400);
    expect((await post(`/conversations/${c}/reply`, { clientEventId: randomUUID(), answersId: randomUUID(), text: 'à qui ?' }, expl)).status).toBe(404);
    const th = await thread(c);
    expect(th.botPaused).toBe(true);
    expect(th.messages.map((m) => [m.direction, m.status, m.staffName])).toEqual([
      ['in', null, null],
      ['staff', 'queued', 'Staff wa_expl'],
      ['staff', 'queued', 'Staff wa_expl'],
    ]);
    expect((await post(`/conversations/${c}/bot`, { clientEventId: randomUUID(), paused: false }, expl)).body).toEqual({ data: { conversationId: c, paused: false } });
    expect((await thread(c)).botPaused).toBe(false);
    await t.db.query(`UPDATE staff.wa_messages SET at = now() - interval '25 hours' WHERE direction = 'in' AND conversation_id = $1`, [c]);
    const closed = await post(`/conversations/${c}/reply`, { clientEventId: randomUUID(), answersId: m, text: 'trop tard' }, expl);
    expect([closed.status, closed.body]).toEqual([409, { code: 'window_closed' }]);
    expect((await thread(c)).replyUntil).toBeNull();
  });

  it('a file: its own type, a download with a name we made up, nosniff, never cached', async () => {
    const { c, m } = await receive('+212600020004', null, null, { kind: 'document', media: 'mid', file: 'nom"privé.html' });
    expect((await get(`/messages/${m}/file`, expl)).status).toBe(404); // not fetched yet
    await store(m, 'application/pdf', PDF);
    const r = await A.app.inject({ method: 'GET', url: `${BASE}/messages/${m}/file`, headers: { ...H(), cookie: expl } });
    expect(r.statusCode).toBe(200);
    expect(r.rawPayload.equals(PDF)).toBe(true);
    expect(r.headers).toMatchObject({
      'content-type': 'application/pdf',
      'content-disposition': `attachment; filename="whatsapp-${m.slice(0, 8)}.pdf"`,
      'x-content-type-options': 'nosniff',
      'cache-control': 'no-store',
      'content-security-policy': "default-src 'none'; frame-ancestors 'none'; base-uri 'none'",
    });
    expect((await thread(c)).messages[0]!.media).toEqual({ status: 'stored', reason: null, mime: 'application/pdf', fileName: 'nom"privé.html', bytes: PDF.length });
  });

  it('delete: an admin, with a reason; then it is gone', async () => {
    const { c } = await receive('+212600020005', null, 'à effacer');
    expect((await post(`/conversations/${c}/delete`, { clientEventId: randomUUID(), reason: 'court' }, adm)).status).toBe(400);
    const del = { clientEventId: randomUUID(), reason: 'la personne a demandé la suppression' };
    expect((await post(`/conversations/${c}/delete`, del, adm)).body).toEqual({ data: { conversationId: c } });
    expect((await post(`/conversations/${c}/delete`, del, adm)).status).toBe(200);
    expect((await get(`/conversations/${c}`, adm)).status).toBe(404);
  });
});

it('no number, name, text or file name in the logs', () => {
  const logs = A.logs.join('');
  for (const s of ['21260002', 'Contact Exemple', 'tarifs', 'réponse', 'nom\\"', 'à effacer']) expect(logs, s).not.toContain(s);
});
