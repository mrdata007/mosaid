// The back-office WhatsApp inbox, customer API side (1612): signed webhooks of every type, the 503 and its retry, the bot
// that stays silent after a person, the answers' worker, the files, the alerts, the logs. FakeWhatsAppProvider only,
// invented people and numbers.
import { createHash, createHmac, randomUUID } from 'node:crypto';
import { Writable } from 'node:stream';
import Fastify from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDb, type TestDb } from '../../db/src/testing.js';
import { purgeWaInbox } from '../src/cli/purge-demo-requests.js';
import type { DbPool } from '../src/db.js';
import type { MalwareScanner } from '../src/inbox/clamav.js';
import type { LeadAlert } from '../src/lead-alert.js';
import { sniffAudio } from '../src/whatsapp/inbox-media.js';
import { parseInbox } from '../src/whatsapp/inbox-parse.js';
import { INBOX_ALERTS_PER_DAY, makeInboxAlert, sendOutcomeOf } from '../src/whatsapp/inbox.js';
import { CloudWhatsAppProvider, FakeWhatsAppProvider, WhatsAppProviderError, type SendTextRequest } from '../src/whatsapp/provider.js';
import { isPotentialVerifyCodeText } from '../src/whatsapp/sales-bot.js';
import { registerWhatsAppWebhookRoutes, WHATSAPP_WEBHOOK_ROUTE } from '../src/whatsapp/webhook.js';
import { adminApp, call, login, newStaff } from './admin-helpers.js';
import { poolFor } from './helpers.js';

const SECRET = 'wa-inbox-app-secret-0123456789abcdef';
const NUMBER_ID = '123456789012345';
const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from('invented-photo')]);
const OGG = Buffer.concat([Buffer.from('OggS'), Buffer.alloc(24), Buffer.from('OpusHead'), Buffer.alloc(16)]);
const PDF = Buffer.from('%PDF-1.4\n1 0 obj << >> endobj\n%%EOF\n', 'latin1');

type Obj = Record<string, unknown>;
const now = () => String(Math.floor(Date.now() / 1000));
const text = (body: string): Obj => ({ type: 'text', text: { body } });
/** A webhook as Meta sends it: messages and their senders' cards, statuses. */
function hook(messages: Obj[], o: { name?: string; statuses?: Obj[]; contacts?: Obj[] } = {}): string {
  const contacts = o.contacts ?? messages.filter((m) => m.type !== 'system').map((m) => ({ wa_id: m.from, user_id: m.from_user_id, profile: { name: o.name ?? 'Contact Exemple' } }));
  return JSON.stringify({
    object: 'whatsapp_business_account',
    entry: [{ changes: [{ field: 'messages', value: { metadata: { phone_number_id: NUMBER_ID }, contacts, messages: messages.map((m) => ({ id: `wamid.${randomUUID()}`, timestamp: now(), ...m })), ...(o.statuses ? { statuses: o.statuses } : {}) } }] }],
  });
}

/** Sends fail the way the test asks. */
class TestProvider extends FakeWhatsAppProvider {
  next: (() => Promise<never>) | null = null;
  override async sendText(req: SendTextRequest, signal: AbortSignal) {
    const n = this.next;
    this.next = null;
    if (n) return n();
    return super.sendText(req, signal);
  }
}

let t: TestDb;
let staff = '';
let seq = 0;
const phone = () => `21260001${String(++seq).padStart(4, '0')}`;
const uid = () => `MA.${randomUUID().replaceAll('-', '')}`;

const make = async (o: { scanner?: MalwareScanner; bot?: boolean; pool?: DbPool; timeoutMs?: number } = {}) => {
  const provider = new TestProvider();
  const logs: string[] = [];
  const alerts: { text: string; o: Parameters<LeadAlert>[1] }[] = [];
  const app = Fastify({ logger: { level: 'debug', stream: new Writable({ write: (c, _e, cb) => (logs.push(String(c)), cb()) }) } });
  const hooks = registerWhatsAppWebhookRoutes(app, {
    pool: o.pool ?? poolFor(t, 2),
    files: null as never,
    masterKey: null,
    provider,
    enabled: true,
    verifyToken: 'verify-token-0123456789',
    appSecret: SECRET,
    phoneNumberId: NUMBER_ID,
    scanner: o.scanner,
    salesBotEnabled: o.bot ?? false,
    ...(o.timeoutMs !== undefined ? { downloadTimeoutMs: o.timeoutMs } : {}),
    mediaPollMs: 3_600_000,
    replyPollMs: 3_600_000,
    alert: (message, opts) => void alerts.push({ text: message, o: opts }),
  });
  await app.ready();
  const post = async (payload: string) => {
    const r = await app.inject({
      method: 'POST',
      url: WHATSAPP_WEBHOOK_ROUTE,
      headers: { 'content-type': 'application/json', 'x-hub-signature-256': `sha256=${createHmac('sha256', SECRET).update(payload).digest('hex')}` },
      payload,
    });
    await hooks.drain();
    return r.statusCode;
  };
  const flush = async () => {
    hooks.inbox!.kickReplies();
    await hooks.drain();
  };
  return { app, provider, logs, alerts, post, flush, hooks };
};

interface Row {
  id: string;
  conversation_id: string;
  direction: string;
  kind: string;
  body: string | null;
  status: string | null;
  error_code: string | null;
  file: string | null;
  reason: string | null;
  mime: string | null;
}
const rows = (from: string | null, userId: string | null = null) =>
  t.db.query<Row>(
    `SELECT m.id, m.conversation_id, m.direction, m.kind, m.body, m.status, m.error_code, f.status AS file, f.reason, f.mime
       FROM staff.wa_messages m JOIN staff.wa_conversations c ON c.id = m.conversation_id LEFT JOIN staff.wa_media f ON f.message_id = m.id
      WHERE c.phone_e164 = $1 OR c.wa_user_id = $2 ORDER BY m.created_at, m.at`,
    [from === null ? null : `+${from}`, userId],
  );
const answer = async (conversation: string, body: string) =>
  (await t.asAdmin(async (q) => {
    await q('SET LOCAL ROLE app_staff');
    return q<{ id: string }>(`SELECT staff.wa_reply_once($1, gen_random_uuid(), $2, (staff.wa_thread($1, $2, NULL) ->> 'answersId')::uuid, $3) ->> 'messageId' AS id`, [staff, conversation, body]);
  }))[0]!.id;
const setBot = (conversation: string, paused: boolean) =>
  t.asAdmin(async (q) => {
    await q('SET LOCAL ROLE app_staff');
    await q('SELECT staff.wa_set_bot_once($1, gen_random_uuid(), $2, $3)', [staff, conversation, paused]);
  });
const one = async (id: string) => (await t.db.query<Row>('SELECT status, error_code FROM staff.wa_messages WHERE id = $1', [id]))[0]!;

beforeAll(async () => {
  t = await createTestDb();
  const [u] = await t.db.query<{ id: string }>(`SELECT staff.create_staff('wa-api@mosaid.test', 'wa', 'exploitation', 'h', 's') AS id`);
  await t.db.query('UPDATE staff.staff_users SET pw_temporary = false WHERE id = $1', [u!.id]);
  staff = createHash('sha256').update('wa-api').digest('hex');
  await t.db.query(`INSERT INTO staff.sessions (token_hash, staff_id, expires_at) VALUES ($1, $2, now() + interval '7 days')`, [staff, u!.id]);
});
afterAll(async () => {
  await t.db.close();
});

describe('receiving', () => {
  it('a signed webhook with every type of message: one line each, in order; unknown types never an error', async () => {
    const { post, app } = await make();
    const from = phone();
    const all: Obj[] = [
      text('Bonjour \u0000 صباح الخير 👋'),
      { type: 'interactive', interactive: { type: 'button_reply', button_reply: { id: 'wa_x', title: 'Tarifs' } } },
      { type: 'interactive', interactive: { type: 'list_reply', list_reply: { id: 'wa_y', title: 'BTP', description: 'd' } } },
      { type: 'button', button: { payload: 'p', text: 'Oui' } },
      { type: 'image', image: { id: 'mi', caption: 'la façade' } },
      { type: 'document', document: { id: 'md', filename: 'plan.pdf', caption: 'le plan' } },
      { type: 'audio', audio: { id: 'ma', voice: true } },
      { type: 'video', video: { id: 'mv', caption: 'la vidéo' } },
      { type: 'sticker', sticker: { id: 'ms' } },
      { type: 'location', location: { latitude: 33.5, longitude: -7.6, name: 'Dépôt', address: 'Rue 1' } },
      { type: 'contacts', contacts: [{ name: { formatted_name: 'Autre Exemple' }, phones: [{ phone: '+212 600-000009' }] }] },
      { type: 'reaction', reaction: { message_id: 'wamid.x', emoji: '👍' } },
      { type: 'unsupported', errors: [{ code: 131051 }] },
      { type: 'order_from_the_future', whatever: { a: [1, null] } },
      { type: 'text', text: null },
    ];
    expect(await post(hook(all.map((m) => ({ from, ...m }))))).toBe(200);
    expect((await rows(from)).map((r) => [r.kind, r.body])).toEqual([
      ['text', 'Bonjour  صباح الخير 👋'],
      ['button', 'Tarifs'],
      ['button', 'BTP'],
      ['button', 'Oui'],
      ['image', 'la façade'],
      ['document', 'le plan'],
      ['audio', null],
      ['video', 'la vidéo'],
      ['sticker', null],
      ['location', '33.5,-7.6 Dépôt Rue 1'],
      ['contacts', 'Autre Exemple : +212 600-000009'],
      ['reaction', '👍'],
      ['other', null],
      ['other', null],
      ['other', null],
    ]);
    // the video and the sticker are never downloaded
    expect((await rows(from)).filter((r) => r.file !== null).map((r) => r.kind)).toEqual(['image', 'document', 'audio']);
    await app.close();
  });

  it('the store fails: 503 and nothing kept; the retry is stored once, with its alert and the bot answers', async () => {
    const real = poolFor(t, 2);
    let broken = true;
    const pool: DbPool = {
      ...real,
      connect: async () => {
        const c = await real.connect();
        return { ...c, release: c.release.bind(c), query: async (sql, p) => {
          // the second message of the webhook fails: the first one must not stay either
          if (broken && sql.includes('wa_inbox_receive') && p?.[5] === 'deux') throw new Error('down');
          return c.query(sql, p);
        } };
      },
    };
    const { post, alerts, provider, app } = await make({ pool, bot: true });
    const from = phone();
    const payload = hook([{ from, ...text('un') }, { from, ...text('deux') }]);
    expect(await post(payload)).toBe(503);
    expect(await rows(from)).toEqual([]);
    expect(alerts).toEqual([]);
    broken = false;
    expect(await post(payload)).toBe(200);
    expect(await post(payload)).toBe(200);
    expect((await rows(from)).filter((r) => r.direction === 'in').map((r) => r.body)).toEqual(['un', 'deux']);
    expect(alerts).toHaveLength(1);
    // one automatic answer per message, and none for the webhook that came a third time
    expect(provider.sentInteractives.length + provider.sentTexts.length).toBe(2);
    await app.close();
  });

  it('a link code is never stored; the words around it are kept, the code hidden; the bot says nothing', async () => {
    const { post, provider, app } = await make({ bot: true });
    const from = phone();
    expect(await post(hook([{ from, ...text('MOSAID-1A2B3C4D') }, { from, ...text(' *mosaid-1a2b3c4d* ') }]))).toBe(200);
    expect(await rows(from)).toEqual([]);
    await post(hook([{ from, ...text('Bonjour, je vous envoie mon code MOSAID-1A2B3C4D pour le téléphone') }, { from, ...text('MOSAID-1A2B3C4D rappelez moi') }, { from, ...text('mosaid 1a2b3c') }]));
    const bodies = (await rows(from)).map((r) => r.body);
    expect(bodies[0]).toBe('Bonjour, je vous envoie mon code MOSAID-•••• pour le téléphone');
    expect(bodies.slice(1)).toEqual(['MOSAID-•••• rappelez moi', 'mosaid 1a2b3c']);
    expect(JSON.stringify(bodies)).not.toMatch(/1a2b3c4d/i);
    expect(provider.sentTexts.length + provider.sentInteractives.length).toBe(0);
    await app.close();
  });

  it('a code written with a colon, or nothing, before it: the menu, as for any text the bot does not know; the code is not in the inbox', async () => {
    const { post, provider, app } = await make({ bot: true });
    const from = phone();
    for (const [i, s] of ['MOSAID:1A2B3C4D', 'MOSAID1A2B3C4D'].entries()) {
      await post(hook([{ from, ...text(s) }]));
      expect(provider.sentInteractives.length + provider.sentTexts.length, s).toBe(i + 1);
    }
    const kept = await rows(from);
    expect(kept.filter((r) => r.direction === 'in').map((r) => r.body)).toEqual(['MOSAID:••••', 'MOSAID••••']);
    expect(kept.filter((r) => r.direction === 'bot')).toHaveLength(2);
    expect(JSON.stringify([kept, provider.sentInteractives, provider.sentTexts])).not.toMatch(/1A2B3C4D/i);
    await app.close();
  });

  it('system events: a new number, a new user ID; statuses with our id come back to our message', async () => {
    const ID = randomUUID();
    const p = parseInbox(
      JSON.parse(
        hook(
          [
            // the two examples of Meta's reference, then the same without / with the numbers
            { from: '212600000001', type: 'system', system: { body: 'changed', type: 'user_changed_number', wa_id: '212600000002', user_id: 'MA.b', previous_user_id: 'MA.a', parent_user_id: 'MA.ENT.b' } },
            { type: 'system', system: { body: 'changed', type: 'user_changed_user_id', user_id: 'MA.b', previous_user_id: 'MA.a' } },
            { type: 'system', system: { type: 'user_changed_number', user_id: 'MA.b', previous_user_id: 'MA.a' } },
            { type: 'system', system: { type: 'user_changed_user_id', wa_id: '212600000002', user_id: 'MA.b', previous_user_id: 'MA.a' } },
            { from: '212600000001', type: 'system', system: { type: 'user_changed_number', wa_id: '212600000002' } },
            { from: '212600000001', type: 'system', system: { type: 'something_else' } },
            { from: undefined, ...text('personne') },
          ],
          { contacts: [], statuses: [{ id: 'wamid.o', status: 'failed', biz_opaque_callback_data: ID, errors: [{ code: 131047, title: 'text of Meta' }] }] },
        ),
      ),
      NUMBER_ID,
    );
    expect(p.events).toMatchObject([
      { type: 'identity', oldPhone: '+212600000001', oldUserId: 'MA.a', newPhone: '+212600000002', newUserId: 'MA.b' },
      { type: 'identity', oldPhone: null, oldUserId: 'MA.a', newPhone: null, newUserId: 'MA.b' },
      { type: 'identity', oldPhone: null, oldUserId: 'MA.a', newPhone: null, newUserId: 'MA.b' },
      { type: 'identity', oldPhone: null, oldUserId: 'MA.a', newPhone: '+212600000002', newUserId: 'MA.b' },
      { type: 'identity', oldPhone: '+212600000001', oldUserId: null, newPhone: '+212600000002', newUserId: null },
    ]);
    expect(p.events).toHaveLength(5);
    expect(p.skipped).toBe(2);
    expect(p.statuses).toEqual([{ messageId: ID, providerMessageId: 'wamid.o', status: 'failed', errorCode: 'meta_131047' }]);
    expect(parseInbox(JSON.parse(hook([{ from: '212600000001', ...text('x') }])), '999').events).toEqual([]);
    for (const junk of [null, 'x', [], { entry: [null, { changes: [{ field: 'messages', value: { messages: [null, 3, {}] } }] }] }]) expect(parseInbox(junk).events).toEqual([]);
  });

  it('after a change without a number, the answer leaves by the new ID, never to the old number', async () => {
    const { post, flush, provider, app } = await make();
    const [from, u1, u2] = [phone(), uid(), uid()];
    await post(hook([{ from, from_user_id: u1, ...text('Bonjour') }]));
    await post(hook([{ type: 'system', system: { type: 'user_changed_user_id', user_id: u2, previous_user_id: u1 } }]));
    await post(hook([{ from_user_id: u2, ...text('Toujours moi') }], { contacts: [{ user_id: u2, profile: { name: 'Contact Exemple' } }] }));
    const [c] = await t.db.query<{ id: string }>('SELECT id FROM staff.wa_conversations WHERE wa_user_id = $1', [u2]);
    await answer(c!.id, 'Bien reçu');
    await flush();
    expect(provider.sentTexts).toHaveLength(1);
    expect(provider.sentTexts[0]).toMatchObject({ recipient: u2, body: 'Bien reçu' });
    expect(JSON.stringify(provider.sentTexts)).not.toContain(from);
    await app.close();
  });

  it('an answer goes only to the address of the person\'s last message, whoever has her old number now', async () => {
    const { post, flush, provider, app } = await make();
    const [p1, p2, p4, a1, a2, b2] = [phone(), phone(), phone(), uid(), uid(), uid()];
    const ago = (m: number) => String(Math.floor(Date.now() / 1000) - m * 60);
    await post(hook([{ from: p1, from_user_id: a1, timestamp: ago(10), ...text('Bonjour') }]));
    await post(hook([{ from: p1, timestamp: ago(9), type: 'system', system: { type: 'user_changed_number', wa_id: p2, user_id: a2, previous_user_id: a1 } }]));
    await post(hook([{ from: p2, from_user_id: a2, timestamp: ago(8), ...text('Mon nouveau numéro') }]));
    const [c] = await t.db.query<{ id: string }>('SELECT id FROM staff.wa_conversations WHERE wa_user_id = $1', [a2]);
    await answer(c!.id, 'Bien reçu');
    await post(hook([{ from: p1, timestamp: ago(6), type: 'system', system: { type: 'user_changed_number', wa_id: p4, user_id: b2 } }]));
    await flush();
    expect(provider.sentTexts).toHaveLength(1);
    expect(provider.sentTexts[0]).toMatchObject({ body: 'Bien reçu' });
    expect(JSON.stringify(provider.sentTexts)).toContain(p2);
    expect(JSON.stringify(provider.sentTexts)).not.toMatch(new RegExp(`${p1}|${p4}|${b2}`));
    await app.close();
  });

  it('two people in one conversation: the answer written on the admin site goes to who wrote the message it answers', async () => {
    const { post, flush, provider, app } = await make();
    const pool = poolFor(t);
    const admin = await adminApp(pool);
    const cookie = await login(admin.app, t, await newStaff(t, 'wa_two', 'exploitation', { temporary: false }));
    const [p1, p2, p4, a, b] = [phone(), phone(), phone(), uid(), uid()];
    const ago = (m: number) => String(Math.floor(Date.now() / 1000) - m * 60);
    await post(hook([{ from: p1, from_user_id: a, timestamp: ago(10), ...text('Bonjour') }, { from: p2, from_user_id: a, timestamp: ago(8), ...text('Votre prix ?') }]));
    await post(hook([{ from: p1, timestamp: ago(9), type: 'system', system: { type: 'user_changed_number', wa_id: p4, user_id: b } }]));
    const [c] = await t.db.query<{ id: string }>(`SELECT conversation_id AS id FROM staff.wa_messages WHERE from_phone = $1`, [`+${p2}`]);
    const url = `/admin/v1/whatsapp/conversations/${c!.id}`;
    const seen = (await call(admin.app, 'GET', url, { cookie })).body as { answersId: string };
    // the other person writes before the answer is sent
    await post(hook([{ from: p4, from_user_id: b, timestamp: ago(5), ...text('Et moi ?') }]));
    const now = (await call(admin.app, 'GET', url, { cookie })).body as { answersId: string; messages: { id: string; body: string }[] };
    expect(now.messages.find((m) => m.id === now.answersId)!.body).toBe('Et moi ?');
    const sent = await call(admin.app, 'POST', `${url}/reply`, { cookie, body: { clientEventId: randomUUID(), answersId: seen.answersId, text: 'Voici le prix' } });
    expect(sent.status).toBe(200);
    await flush();
    expect(provider.sentTexts).toHaveLength(1);
    expect(JSON.stringify(provider.sentTexts)).toContain(p2);
    expect(JSON.stringify(provider.sentTexts)).not.toMatch(new RegExp(`${p1}|${p4}|${b}`));
    await admin.app.close();
    await pool.end();
    await app.close();
  });

  it('a status that means nothing here, or an id that is not ours, is left out: the webhook is accepted', async () => {
    const { post, app } = await make();
    const from = phone();
    const statuses = [
      { id: 'wamid.s1', status: 'warning' },
      { id: 'wamid.s2', status: 'se\u0000nt' },
      { id: 'wamid.s3', status: 'read', biz_opaque_callback_data: 'not\u0000ours' },
      { id: 'wamid.s4', status: 'played' },
      { id: 'wamid.s5', status: 7 },
    ];
    expect(parseInbox(JSON.parse(hook([], { statuses }))).statuses).toEqual([
      { messageId: null, providerMessageId: 'wamid.s3', status: 'read', errorCode: null },
      { messageId: null, providerMessageId: 'wamid.s4', status: 'played', errorCode: null },
    ]);
    expect(await post(hook([{ from, ...text('un') }], { statuses }))).toBe(200);
    expect((await rows(from)).map((r) => r.body)).toContain('un');
    await app.close();
  });

  it('a link code typed another way, or in a name, is hidden; a normal sentence is left alone', () => {
    const one = (body: string, name = 'Contact Exemple') => parseInbox(JSON.parse(hook([{ from: '212600000001', ...text(body) }], { name }))).events[0] as { body: string; profileName: string; botInput: string | null };
    for (const sep of [':', ' : ', '\u2013', '\u2014', '\u2011', ' \u2014 ', '\u00a0', '.', '']) {
      const raw = `mon code Mosaid${sep}1a2B3c4D merci`;
      const e = one(raw);
      // hidden in what is stored; the bot reads the text as written: silent only by its own rule
      expect([e.body, e.botInput], JSON.stringify(sep)).toEqual([`mon code Mosaid${sep}•••• merci`, isPotentialVerifyCodeText(raw) ? null : raw]);
    }
    expect(one('Bonjour', 'Ali MOSAID-1A2B3C4D').profileName).toBe('Ali MOSAID-••••');
    for (const s of ['Mosaid pour nous', 'Mosaid : facturation, devis', 'Mosaid\u2014 bonne idée', 'Mosaid: 2026', 'mosaid.ma']) expect(one(s, s)).toMatchObject({ body: s, profileName: s, botInput: s });
  });

  it.each([
    'mosaid 0600000001 rappelez moi', 'mosaid 150000 dh par an ?', 'bghit mosaid daba', 'Mosaid-Maroc', 'mosaid-basic', 'Mosaid café Casablanca', 'Mosaid ١٥٠٠٠٠ درهم',
    'Mosaid 06 00 00 00 01', 'mosaid +212600000001', 'mosaid 20261223', 'Mosaid 23/12/2026 à 10h', 'mosaid 12345678', 'Mosaid: 15000000 DH HT', 'mosaid 2026-12-23', 'Mosaid 1500,00 dh',
    'MOSAID-0600000001', 'mosaid-pro ou mosaid-marches ?', 'Mosaid décembre', 'mosaid facade', 'Mosaid effaceed', 'mosaid demande de devis', 'MOSAID SARL AU', 'Mosaid 2 utilisateurs, 3 dépôts', 'mosaid_erp', 'mosaid1500',
    'chhal taman dyal mosaid', 'mosaid wach kayn chi demo', 'Mosaid 3afak 3ayet liya', 'mosaid bch7al f 3am', 'salam mosaid bghit nsewel 3la facture',
    'السلام عليكم، بغيت نعرف ثمن Mosaid', 'Mosaid شحال فالعام؟', 'mosaid 0600000001 عيطو ليا', 'واش Mosaid كيخدم مع المقاولات', 'Mosaid 23/12/2026 موعد', 'ثمن mosaid-pro 15000 درهم',
  ])('kept word for word: %s', async (s) => {
    const p = parseInbox(JSON.parse(hook([{ from: '212600000001', ...text(s) }, { from: '212600000001', type: 'image', image: { id: 'm', caption: s } }], { name: s }))).events;
    expect(p).toMatchObject([{ body: s, profileName: s }, { body: s }]);
  });

  it('the exact code is hidden wherever it stands, whatever its characters; written another way, when digits and letters mix', () => {
    const body = (s: string) => (parseInbox(JSON.parse(hook([{ from: '212600000001', ...text(s) }]))).events[0] as { body: string; botInput: string | null } | undefined) ?? null;
    for (const code of ['1A2B3C4D', '12345678', 'abcdefab']) {
      expect(body(`MOSAID-${code}`)).toBeNull();
      for (const [a, b] of [['voici ', ' merci'], ['رمزي ', ' شكرا'], ['(', ') ok'], ['', 'é'], ['', 'شكرا'], ['a', '.']] as const) {
        expect(body(`${a}mosaid-${code}${b}`), a + code + b).toMatchObject({ body: `${a}mosaid-••••${b}`, botInput: a === 'a' ? `${a}mosaid-${code}${b}` : null });
      }
    }
    expect(body('MOSAID-1A2B3C4D et MOSAID-12345678 ici')!.body).toBe('MOSAID-•••• et MOSAID-•••• ici');
    expect(body('mosaid 1a2b3c4d')!.body).toBe('mosaid ••••');
    expect(body('mosaid 1a2b3c4dx')!.body).toBe('mosaid 1a2b3c4dx');
  });

  it('alerts say who kind of person writes, link to the conversation, and stop at 150 a day', async () => {
    const { post, alerts, app } = await make();
    const from = phone();
    await post(hook([{ from, ...text('secret') }], { name: 'Nom Secret' }));
    const [r] = await rows(from);
    expect(alerts).toEqual([{ text: 'Un prospect vous écrit sur WhatsApp', o: { title: 'Mosaid - WhatsApp', tags: 'speech_balloon', click: `https://admin.mosaid.ma/whatsapp/${r!.conversation_id}` } }]);
    await app.close();

    const sent: string[] = [];
    let day = new Date('2026-12-23T12:00:00Z');
    const alert = makeInboxAlert((m) => void sent.push(m), () => day);
    for (let i = 0; i < INBOX_ALERTS_PER_DAY + 20; i++) alert({ conversationId: 'c', knownCustomer: true });
    expect(sent).toHaveLength(150);
    expect(sent[0]).toBe('Un client Mosaid vous écrit sur WhatsApp');
    expect(sent.at(-1)).toBe("Beaucoup de messages aujourd'hui : ouvrez la boîte WhatsApp");
    day = new Date('2026-12-24T00:00:01Z');
    alert({ conversationId: 'c', knownCustomer: true });
    expect(sent).toHaveLength(151);
  });
});

describe('the automatic answers', () => {
  it('their exact text is in the inbox; silent after a person answered or when switched off; back when switched on', async () => {
    const { post, provider, app, flush } = await make({ bot: true });
    const from = phone();
    const sent = () => provider.sentTexts.length + provider.sentInteractives.length;
    await post(hook([{ from, ...text('Bonjour') }]));
    expect(sent()).toBe(1);
    const [, bot] = await rows(from);
    const menu = provider.sentInteractives[0]!;
    expect(bot).toMatchObject({ direction: 'bot', status: 'sent' });
    expect(bot!.body!.startsWith(menu.body)).toBe(true);
    expect(bot!.body).toMatch(/\n\[.+\]$/);
    expect(provider.callbackData[0]).toBe(bot!.id);

    await answer(bot!.conversation_id, 'Je vous réponds moi-même');
    await flush();
    expect(sent()).toBe(2);
    await post(hook([{ from, ...text('tarifs') }]));
    expect(sent()).toBe(2);
    await setBot(bot!.conversation_id, false);
    await post(hook([{ from, ...text('tarifs') }]));
    expect(sent()).toBe(3);
    expect((await rows(from)).at(-1)).toMatchObject({ direction: 'bot', body: provider.sentTexts.at(-1)!.body });
    await setBot(bot!.conversation_id, true);
    await post(hook([{ from, ...text('tarifs') }]));
    expect(sent()).toBe(3);
    await app.close();
  });

  it('a person without a number is answered by WhatsApp ID; with the bot off the inbox still fills', async () => {
    const id = uid();
    const on = await make({ bot: true });
    await on.post(hook([{ from_user_id: id, ...text('tarifs') }]));
    expect(on.provider.sentTexts[0]).toMatchObject({ recipient: id });
    expect(on.provider.sentTexts[0]).not.toHaveProperty('toE164');
    await on.app.close();
    const off = await make({ bot: false });
    await off.post(hook([{ from_user_id: id, ...text('encore') }]));
    expect(off.provider.sentTexts).toEqual([]);
    expect((await rows(null, id)).map((r) => r.direction)).toEqual(['in', 'bot', 'in']);
    await off.app.close();
  });
});

describe('the answers of the team', () => {
  const start = async (m: Obj, o: Parameters<typeof make>[0] = {}) => {
    const x = await make(o);
    await x.post(hook([{ ...m, ...text('Bonjour') }]));
    const [r] = await rows((m.from as string) ?? null, (m.from_user_id as string) ?? null);
    return { ...x, conversation: r!.conversation_id };
  };

  it('sent once, by number or by WhatsApp ID, with our own id; then Meta says received, read', async () => {
    const from = phone();
    const a = await start({ from });
    const id = await answer(a.conversation, 'Voici\nla réponse');
    await a.flush();
    await a.flush();
    expect(a.provider.sentTexts).toEqual([{ toE164: `+${from}`, body: 'Voici\nla réponse' }]);
    expect(a.provider.callbackData).toEqual([id]);
    expect((await one(id)).status).toBe('sent');
    for (const status of ['read', 'delivered', 'sent']) await a.post(hook([], { statuses: [{ id: 'wamid.fake.text.1', status, biz_opaque_callback_data: id }] }));
    expect((await one(id)).status).toBe('read');
    await a.app.close();

    const user = uid();
    const b = await start({ from_user_id: user });
    await answer(b.conversation, 'Bonjour');
    await b.flush();
    expect(b.provider.sentTexts).toEqual([{ recipient: user, body: 'Bonjour' }]);
    await b.app.close();
  });

  it('refused by Meta = failed with its code; cut or 5xx = unknown; never sent again by itself', async () => {
    const x = await start({ from: phone() });
    const cases: [WhatsAppProviderError | Error, string, string][] = [
      [new WhatsAppProviderError('upstream_error', 400, '131026'), 'failed', 'meta_131026'],
      [new WhatsAppProviderError('upstream_error', 401), 'failed', 'http_401'],
      [new WhatsAppProviderError('upstream_error', 503), 'unknown', 'upstream_error'],
      [new WhatsAppProviderError('upstream_error'), 'unknown', 'upstream_error'],
      [new Error('text that must not be kept'), 'unknown', 'send_error'],
    ];
    for (const [err, status, code] of cases) {
      const id = await answer(x.conversation, 'Bonjour');
      x.provider.next = () => Promise.reject(err);
      await x.flush();
      await x.flush();
      const got = await one(id);
      expect(got.status, code).toBe(status);
      expect(sendOutcomeOf(err)).toEqual({ outcome: status, code });
      if (status === 'failed') expect(got.error_code).toBe(code);
    }
    expect(x.provider.sentTexts).toEqual([]);
    await x.app.close();
  });

  it('a send that never answers is cut and unknown; a program that died in the middle too, and nothing leaves twice', async () => {
    const x = await start({ from: phone() }, { timeoutMs: 50 });
    const id = await answer(x.conversation, 'Bonjour');
    // the real provider listens to the signal: a fetch that hangs until it is cut
    const cloud = new CloudWhatsAppProvider({
      accessToken: 'invented',
      phoneNumberId: NUMBER_ID,
      fetchFn: ((_u: unknown, init: RequestInit) => new Promise((_ok, ko) => init.signal!.addEventListener('abort', () => ko(new Error('cut'))))) as typeof fetch,
    });
    const ac = new AbortController();
    x.provider.next = () => {
      setTimeout(() => ac.abort(), 50);
      return cloud.sendText({ toE164: '+212600000001', body: 'x' }, ac.signal) as Promise<never>;
    };
    await x.flush();
    expect((await one(id)).status).toBe('unknown');

    const crashed = await answer(x.conversation, 'Deux');
    await t.db.query(`UPDATE staff.wa_messages SET status = 'sending', claimed_at = now() - interval '3 minutes' WHERE id = $1`, [crashed]);
    await x.flush();
    expect((await one(crashed)).status).toBe('unknown');
    expect(x.provider.sentTexts).toEqual([]);
    await x.post(hook([], { statuses: [{ id: 'wamid.late', status: 'delivered', biz_opaque_callback_data: crashed }] }));
    expect((await one(crashed)).status).toBe('delivered');
    await x.app.close();
  });

  it('what leaves for Meta: v26.0, to or recipient, our id; a refusal keeps the number of the error only', async () => {
    const calls: { url: string; body: Obj }[] = [];
    let res = () => new Response(JSON.stringify({ messages: [{ id: 'wamid.1' }] }), { status: 200 });
    const cloud = new CloudWhatsAppProvider({
      accessToken: 'invented',
      phoneNumberId: NUMBER_ID,
      fetchFn: (async (u: unknown, init: RequestInit) => {
        calls.push({ url: String(u), body: JSON.parse(String(init.body)) as Obj });
        return res();
      }) as typeof fetch,
    });
    const sig = new AbortController().signal;
    await cloud.sendText({ toE164: '+212600000001', body: 'a', callbackData: 'id-1' }, sig);
    await cloud.sendText({ recipient: 'MA.abc', body: 'b' }, sig);
    expect(calls[0]!.url).toBe(`https://graph.facebook.com/v26.0/${NUMBER_ID}/messages`);
    expect(calls[0]!.body).toMatchObject({ to: '+212600000001', biz_opaque_callback_data: 'id-1' });
    expect(calls[1]!.body).toMatchObject({ recipient: 'MA.abc' });
    expect(calls[1]!.body).not.toHaveProperty('to');
    res = () => new Response(JSON.stringify({ error: { code: 131047, message: 'text of Meta +212600000001' } }), { status: 400 });
    const err = await cloud.sendText({ toE164: '+212600000001', body: 'a' }, sig).catch((e: unknown) => e as WhatsAppProviderError);
    expect(err).toMatchObject({ status: 400, metaCode: '131047' });
    expect(JSON.stringify(err) + String(err)).not.toContain('text of Meta');
    await expect(cloud.sendText({ body: 'x' }, sig)).rejects.toMatchObject({ code: 'invalid_text_request' });
  });
});

describe('files', () => {
  it('kept by their first bytes: photo, PDF, voice; another type, too big, gone: refused with a reason', async () => {
    const { post, provider, app } = await make();
    const from = phone();
    provider.seedMedia('jpg', { bytes: JPEG, reportedMime: 'application/x-anything' });
    provider.seedMedia('ogg', { bytes: OGG, reportedMime: 'audio/ogg; codecs=opus' });
    provider.seedMedia('pdf', { bytes: PDF, reportedMime: 'application/pdf' });
    provider.seedMedia('html', { bytes: Buffer.from('<!doctype html><script>x</script>'), reportedMime: 'image/jpeg' });
    provider.seedMedia('big', { bytes: Buffer.concat([JPEG, Buffer.alloc(5 * 1024 * 1024)]), reportedMime: 'image/jpeg' });
    await post(
      hook([
        { from, type: 'image', image: { id: 'jpg' } },
        { from, type: 'audio', audio: { id: 'ogg' } },
        { from, type: 'document', document: { id: 'pdf', filename: 'a.pdf' } },
        { from, type: 'document', document: { id: 'html', filename: 'facture.pdf' } },
        { from, type: 'image', image: { id: 'big' } },
        { from, type: 'image', image: { id: 'nowhere' } },
      ]),
    );
    expect((await rows(from)).map((r) => [r.file, r.mime ?? r.reason])).toEqual([
      ['stored', 'image/jpeg'],
      ['stored', 'audio/ogg'],
      ['stored', 'application/pdf'],
      ['refused', 'type'],
      ['refused', 'too_big'],
      ['failed', 'gone'],
    ]);
    await app.close();
  });

  it('a virus is refused; while the scanner is down nothing is stored, and it is tried again later', async () => {
    let answerOf: Awaited<ReturnType<MalwareScanner['scan']>> = { status: 'infected' } as never;
    const scanner = { enabled: true, scan: async () => answerOf } as unknown as MalwareScanner;
    const { post, provider, app, hooks } = await make({ scanner });
    const from = phone();
    provider.seedMedia('v1', { bytes: JPEG, reportedMime: 'image/jpeg' });
    provider.seedMedia('v2', { bytes: OGG, reportedMime: 'audio/ogg' });
    await post(hook([{ from, type: 'image', image: { id: 'v1' } }]));
    answerOf = { status: 'error' } as never;
    await post(hook([{ from, type: 'audio', audio: { id: 'v2' } }]));
    expect((await rows(from)).map((r) => [r.file, r.reason])).toEqual([['refused', 'virus'], ['pending', null]]);
    answerOf = { status: 'clean' } as never;
    await t.db.query(`UPDATE staff.wa_media SET next_attempt_at = now() - interval '1 second' WHERE status = 'pending'`);
    hooks.inbox!.kickFiles();
    await hooks.drain();
    expect((await rows(from))[1]!.file).toBe('stored');
    await app.close();
  });

  it('the voice formats are told by their bytes', () => {
    const pad = Buffer.alloc(32);
    const box = (handler: string) => Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from('ftypM4A '), pad, Buffer.from('hdlr'), Buffer.alloc(8), Buffer.from(handler), pad]);
    expect(sniffAudio(OGG)).toBe('audio/ogg');
    expect(sniffAudio(Buffer.concat([Buffer.from('OggS'), Buffer.alloc(24), Buffer.from('\x80theora'), pad]))).toBeNull();
    expect(sniffAudio(Buffer.concat([Buffer.from('ID3\x04'), pad]))).toBe('audio/mpeg');
    expect(sniffAudio(Buffer.concat([Buffer.from([0xff, 0xfb, 0x90, 0x00]), pad]))).toBe('audio/mpeg');
    expect(sniffAudio(Buffer.concat([Buffer.from([0xff, 0xf1, 0x50, 0x80]), pad]))).toBe('audio/aac');
    expect(sniffAudio(Buffer.concat([Buffer.from('#!AMR\n'), pad]))).toBe('audio/amr');
    expect(sniffAudio(box('soun'))).toBe('audio/mp4');
    expect(sniffAudio(box('vide'))).toBeNull();
    for (const bad of [JPEG, PDF, Buffer.from('<html><body>hello world</body></html>'), Buffer.alloc(64, 0xff), Buffer.from('MZ')]) expect(sniffAudio(bad)).toBeNull();
  });
});

it('no phone, WhatsApp ID, name, text, file name or error text in the logs and the alerts', async () => {
  const x = await make({ bot: true });
  const from = '212600007777';
  const id = 'MA.neverlogged7777';
  x.provider.seedMedia('m-secret', { bytes: Buffer.from('not a file we keep'), reportedMime: 'x/y' });
  await x.post(hook([{ from, from_user_id: id, ...text('texte-privé') }, { from, type: 'document', document: { id: 'm-secret', filename: 'nom-de-fichier.pdf', caption: 'légende-privée' } }], { name: 'Nom-Privé' }));
  const [r] = await rows(from);
  await answer(r!.conversation_id, 'réponse-privée');
  x.provider.next = () => Promise.reject(new WhatsAppProviderError('upstream_error', 400, '131026'));
  await x.flush();
  await x.post(hook([{ from, ...text('encore') }], { statuses: [{ id: 'wamid.s', status: 'failed', recipient_id: from, errors: [{ code: 1, message: 'erreur-meta' }] }] }));
  const seen = x.logs.join('') + JSON.stringify(x.alerts);
  expect(seen).toContain('whatsapp_inbox_reply_not_sent');
  expect(seen).toContain('whatsapp_inbox_file_not_kept');
  for (const s of ['600007777', 'neverlogged', 'Nom-Priv', 'texte-priv', 'légende', 'nom-de-fichier', 'réponse-priv', 'erreur-meta', 'm-secret']) expect(seen, s).not.toContain(s);
  await x.app.close();
});

it('the nightly purge counts files, messages and conversations', async () => {
  const future = new Date(Date.now() + 400 * 86_400_000);
  const dry = await purgeWaInbox(t.db, { dryRun: true, now: future });
  expect(dry.messages).toBeGreaterThan(0);
  expect(await purgeWaInbox(t.db, { dryRun: false, now: future })).toEqual(dry);
  expect(await purgeWaInbox(t.db, { dryRun: true, now: future })).toEqual({ files: 0, messages: 0, conversations: 0 });
});
