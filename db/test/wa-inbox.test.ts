// 1612: the WhatsApp inbox of the back office. Privileges, receiving (once, by number or WhatsApp ID, merges, caps, alerts),
// files, answers (window, one send, statuses), reading, deletion, retention. Invented people and numbers only.
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { openPg, type Db } from '../src/db.js';
import { createTestDb, type TestDb } from '../src/testing.js';
import { seedInvoicing, type InvoicingCo } from './fixtures/invoicing.js';

type Q = Db['query'];
let t: TestDb;
let co: InvoicingCo;
let expl = '';
let adm = '';
let lect = '';

const LINKED_ON = '+212600000901';
const sha = (s: string) => createHash('sha256').update(s).digest('hex');

const asRole = <T>(role: 'app_auth' | 'app_staff' | 'app_user', fn: (q: Q) => Promise<T>) =>
  t.asAdmin(async (q) => {
    await q(`SET LOCAL ROLE ${role}`);
    return fn(q);
  });
const codeOf = async (p: Promise<unknown>): Promise<string> => {
  try {
    await p;
    return 'ok';
  } catch (e) {
    return String((e as Error).message);
  }
};

async function staffSession(name: string, role: string): Promise<string> {
  const [u] = await t.db.query<{ id: string }>(`SELECT staff.create_staff($1, $2, $3, 'h', 's') AS id`, [`${name}@mosaid.test`, name, role]);
  await t.db.query('UPDATE staff.staff_users SET pw_temporary = false WHERE id = $1', [u!.id]);
  const th = sha(randomBytes(16).toString('hex'));
  await t.db.query(`INSERT INTO staff.sessions (token_hash, staff_id, expires_at) VALUES ($1, $2, now() + interval '7 days')`, [th, u!.id]);
  return th;
}

interface Received {
  outcome: string;
  conversation_id: string;
  message_id: string;
  alert: boolean;
  known_customer: boolean;
  bot_allowed: boolean;
  media_pending: boolean;
  phone: string | null;
}
interface Incoming {
  id?: string;
  phone?: string | null;
  uid?: string | null;
  name?: string | null;
  kind?: string;
  body?: string | null;
  at?: string | null;
  media?: string | null;
  file?: string | null;
  noBot?: boolean;
}
const receiveSql = `SELECT outcome, conversation_id::text, message_id::text, alert, known_customer, bot_allowed, media_pending, phone
  FROM auth.wa_inbox_receive($1, $2, $3, $4, $5, $6, $7::timestamptz, $8, $9, $10)`;
const params = (m: Incoming) => [
  m.id ?? `wamid.${randomUUID()}`, m.phone ?? null, m.uid ?? null, m.name ?? null, m.kind ?? 'text',
  m.body === undefined ? 'Bonjour' : m.body, m.at ?? null, m.media ?? null, m.file ?? null, m.noBot ?? false,
];
const receive = async (m: Incoming): Promise<Received> => (await asRole('app_auth', (q) => q<Received>(receiveSql, params(m))))[0]!;

const conv = async (id: string) => (await t.db.query<Record<string, unknown>>('SELECT * FROM staff.wa_conversations WHERE id = $1', [id]))[0];
const msgs = (id: string) =>
  t.db.query<{ id: string; direction: string; kind: string; body: string | null; status: string | null; error_code: string | null }>(
    'SELECT id, direction, kind, body, status, error_code FROM staff.wa_messages WHERE conversation_id = $1 ORDER BY created_at',
    [id],
  );
/** An answer to a message; by default the one the screen would send. */
const reply = async (conversation: string, text: string, o: { event?: string; answers?: string | null } = {}) => {
  const answers = o.answers === undefined ? (await thread(conversation)).answersId : o.answers;
  return (await asRole('app_staff', (q) => q<{ r: { messageId: string; conversationId: string } }>('SELECT staff.wa_reply_once($1, $2, $3, $4, $5) AS r', [expl, o.event ?? randomUUID(), conversation, answers, text])))[0]!.r;
};
const claim = () => asRole('app_auth', (q) => q<{ message_id: string; phone: string | null; wa_user_id: string | null; body: string }>('SELECT message_id::text, phone, wa_user_id, body FROM auth.wa_reply_claim()'));
const done = (id: string, outcome: string, pid: string | null = null, error: string | null = null) =>
  asRole('app_auth', (q) => q('SELECT auth.wa_send_done($1, $2, $3, $4)', [id, outcome, pid, error]));
const status = (id: string | null, pid: string | null, s: string, error: string | null = null) =>
  asRole('app_auth', (q) => q<{ r: boolean }>('SELECT auth.wa_status($1, $2, $3, $4) AS r', [id, pid, s, error])).then((r) => r[0]!.r);
const statusOf = async (id: string) => (await t.db.query<{ status: string; error_code: string | null }>('SELECT status, error_code FROM staff.wa_messages WHERE id = $1', [id]))[0]!;
/** PGlite's clock counts in milliseconds: two statements may carry the same time. This waits for the next one. */
const nextTick = async () => {
  const [now] = await t.db.query<{ at: string }>('SELECT clock_timestamp()::text AS at');
  while (!(await t.db.query<{ later: boolean }>('SELECT clock_timestamp() > $1::timestamptz AS later', [now!.at]))[0]!.later);
};
/** What comes next in a test comes after the mark, not at the same time. */
const markRead = async (c: string, upTo: string) => {
  await asRole('app_staff', (q) => q('SELECT staff.wa_mark_read($1, $2, $3::timestamptz)', [expl, c, upTo]));
  await nextTick();
};
/** Everything so far: the function never goes past the database clock (a Date of ours would be cut to the millisecond). */
const ALL = '2099-01-01T00:00:00Z';
const unread = () => asRole('app_staff', (q) => q<{ n: number }>('SELECT staff.wa_unread($1) AS n', [expl])).then((r) => r[0]!.n);
interface Thread {
  id: string;
  unread: number;
  replyUntil: string | null;
  phone: string | null;
  answersId: string | null;
  reachable: boolean;
  botPaused: boolean;
  older: boolean;
  companies: { id: string; name: string }[];
  messages: { id: string; createdAt: string; body: string | null; kind: string; media: { status: string; reason: string | null } | null }[];
}
const thread = (c: string, before: string | null = null) =>
  asRole('app_staff', (q) => q<{ r: Thread }>('SELECT staff.wa_thread($1, $2, $3) AS r', [expl, c, before])).then((r) => r[0]!.r);

let seq = 100;
/** A new invented number. */
const phone = () => `+2126000${String(++seq).padStart(5, '0')}`;
const uid = () => `MA.${randomBytes(9).toString('hex')}`;

beforeAll(async () => {
  t = await createTestDb();
  co = await seedInvoicing(t, 'co-wa-inbox');
  expl = await staffSession('wa-expl', 'exploitation');
  adm = await staffSession('wa-adm', 'admin');
  lect = await staffSession('wa-lect', 'lecture');
  await t.db.query('UPDATE public.companies SET capture_on = true WHERE id = $1', [co.co.companyId]);
  await t.db.query(
    `INSERT INTO public.whatsapp_sender_links (company_id, user_id, phone_e164, status, active, verified_by, verified_at)
     VALUES ($1, $2, $3, 'verified', true, $2, now())`,
    [co.co.companyId, co.co.userIds.owner, LINKED_ON],
  );
});

afterAll(async () => {
  await t.db.close();
});

describe('privileges', () => {
  it('no role reads or writes the three tables', async () => {
    const rows = await t.db.query<{ who: string; tbl: string; any: boolean }>(`
      SELECT w.who, c.relname AS tbl, has_table_privilege(w.who, c.oid, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER') AS any
        FROM pg_class c, (VALUES ('app_user'), ('app_auth'), ('app_staff'), ('app_portal'), ('app_mailer'), ('app_notice_importer')) w(who)
       WHERE c.relnamespace = 'staff'::regnamespace AND c.relkind = 'r' AND c.relname LIKE 'wa\\_%'`);
    expect(rows).toHaveLength(18);
    expect(rows.filter((r) => r.any)).toEqual([]);
    for (const role of ['app_auth', 'app_staff', 'app_user'] as const) {
      expect(await codeOf(asRole(role, (q) => q('SELECT 1 FROM staff.wa_messages')))).toMatch(/permission denied/);
    }
  });

  it('auth.wa_* for app_auth only, staff.wa_* for app_staff only, helpers and the purge for nobody, app_user nothing', async () => {
    const rows = await t.db.query<{ fn: string; users: string[] | null; definer: boolean; pub: boolean }>(`
      SELECT n.nspname || '.' || p.proname AS fn, p.prosecdef AS definer,
             (SELECT array_agg(w.who ORDER BY w.who) FROM (VALUES ('app_user'), ('app_auth'), ('app_staff'), ('app_portal'), ('app_mailer')) w(who)
               WHERE has_function_privilege(w.who, p.oid, 'EXECUTE')) AS users,
             EXISTS (SELECT 1 FROM aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a WHERE a.grantee = 0) AS pub
        FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
       WHERE (n.nspname = 'staff' AND p.proname ~ '^_?wa_') OR (n.nspname = 'auth' AND p.proname ~ '^wa_') OR p.proname = 'purge_wa_inbox'`);
    const of = (who: string) => rows.filter((r) => r.users?.includes(who)).map((r) => r.fn).sort();
    expect(of('app_auth')).toEqual(['auth.wa_bot_begin', 'auth.wa_identity_changed', 'auth.wa_inbox_receive', 'auth.wa_media_claim', 'auth.wa_media_fail', 'auth.wa_media_store', 'auth.wa_reply_claim', 'auth.wa_send_done', 'auth.wa_status']);
    expect(of('app_staff')).toEqual(['staff.wa_delete_once', 'staff.wa_list', 'staff.wa_mark_read', 'staff.wa_media', 'staff.wa_reply_once', 'staff.wa_set_bot_once', 'staff.wa_thread', 'staff.wa_unread']);
    expect([...of('app_user'), ...of('app_portal'), ...of('app_mailer')]).toEqual([]);
    expect(rows.some((r) => r.pub)).toBe(false);
    expect(rows.filter((r) => r.users && !r.definer)).toEqual([]);
    expect(rows.find((r) => r.fn === 'app.purge_wa_inbox')!.users).toBeNull();
  });

  it('role lecture sees and does nothing; only admin deletes', async () => {
    const c = (await receive({ phone: phone() })).conversation_id;
    const calls: [string, unknown[]][] = [
      ['SELECT staff.wa_unread($1)', []],
      [`SELECT staff.wa_list($1, 'all', 1)`, []],
      ['SELECT staff.wa_thread($1, $2, NULL)', [c]],
      ['SELECT staff.wa_mark_read($1, $2, now())', [c]],
      ['SELECT * FROM staff.wa_media($1, $2)', [c]],
      [`SELECT staff.wa_reply_once($1, gen_random_uuid(), $2, gen_random_uuid(), 'Bonjour')`, [c]],
      ['SELECT staff.wa_set_bot_once($1, gen_random_uuid(), $2, true)', [c]],
      [`SELECT staff.wa_delete_once($1, gen_random_uuid(), $2, 'demande de la personne')`, [c]],
    ];
    for (const [sql, p] of calls) expect(await codeOf(asRole('app_staff', (q) => q(sql, [lect, ...p]))), sql).toBe('forbidden_role');
    expect(await codeOf(asRole('app_staff', (q) => q(calls[7]![0], [expl, c])))).toBe('forbidden_role');
  });
});

describe('receiving', () => {
  it('the same message twice: one row, one alert, no second answer from the bot', async () => {
    const m = { id: 'wamid.twice', phone: phone(), name: 'Contact Exemple', body: 'Bonjour, vos tarifs ?' };
    const a = await receive(m);
    expect(a).toMatchObject({ outcome: 'new', alert: true, known_customer: false, bot_allowed: true });
    const b = await receive(m);
    expect(b).toMatchObject({ outcome: 'duplicate', alert: false, bot_allowed: false, message_id: null });
    expect(await msgs(a.conversation_id)).toHaveLength(1);
  });

  it('a sender known by ID only, then by both: one conversation with the phone', async () => {
    const [p, u] = [phone(), uid()];
    const byPhone = await receive({ phone: p, body: 'avec le numéro' });
    const byId = await receive({ uid: u, body: 'sans numéro' });
    expect(byId.outcome).toBe('new');
    expect(byId.conversation_id).not.toBe(byPhone.conversation_id);
    expect(await conv(byId.conversation_id)).toMatchObject({ phone_e164: null, wa_user_id: u });
    const both = await receive({ phone: p, uid: u, body: 'les deux' });
    expect(both.conversation_id).toBe(byPhone.conversation_id);
    expect(await conv(byId.conversation_id)).toBeUndefined();
    expect(await conv(both.conversation_id)).toMatchObject({ phone_e164: p, wa_user_id: u });
    expect((await msgs(both.conversation_id)).map((x) => x.body)).toEqual(['avec le numéro', 'sans numéro', 'les deux']);
  });

  it('a phone that now belongs to another WhatsApp ID: two people are never mixed', async () => {
    const [p, u1, u2] = [phone(), uid(), uid()];
    const first = await receive({ phone: p, uid: u1, body: 'premier' });
    const second = await receive({ phone: p, uid: u2, body: 'second' });
    expect(second.conversation_id).not.toBe(first.conversation_id);
    expect(await conv(first.conversation_id)).toMatchObject({ phone_e164: null, wa_user_id: u1 });
    expect(await conv(second.conversation_id)).toMatchObject({ phone_e164: p, wa_user_id: u2 });
    expect(await msgs(first.conversation_id)).toHaveLength(1);
  });

  it('what was unread before a merge is still unread after it', async () => {
    const [p, u] = [phone(), uid()];
    const a = await receive({ phone: p });
    await markRead(a.conversation_id, ALL);
    await receive({ uid: u });
    const c = await receive({ phone: p, uid: u });
    expect((await thread(c.conversation_id)).unread).toBeGreaterThanOrEqual(2);
  });

  it('a merge where only the row that goes is unread: the badge still counts it', async () => {
    const [p, u] = [phone(), uid()];
    const stays = (await receive({ uid: u, body: 'lu' })).conversation_id;
    const goes = (await receive({ phone: p, body: 'lu aussi' })).conversation_id;
    await markRead(goes, ALL);
    await receive({ phone: p, body: 'pas encore lu' });
    await markRead(stays, ALL);
    const before = await unread();
    await asRole('app_auth', (q) => q('SELECT auth.wa_identity_changed($1, $2, $3, NULL, $4, now())', [`wamid.${randomUUID()}`, p, u, uid()]));
    expect([await conv(goes), (await msgs(stays)).length]).toEqual([undefined, 4]);
    expect(await unread()).toBe(before);
    expect((await thread(stays)).unread).toBe(1);
  });

  it('number change and ID change: the conversation follows, one line, no alert, not unread, the customer links untouched', async () => {
    const [p1, p2, u1, u2] = [phone(), phone(), uid(), uid()];
    const c = (await receive({ phone: p1, uid: u1 })).conversation_id;
    const other = (await receive({ phone: p2, body: 'ancien fil' })).conversation_id;
    await markRead(c, ALL);
    await markRead(other, ALL);
    const links = await t.db.query('SELECT * FROM public.whatsapp_sender_links ORDER BY phone_e164');
    const change = (id: string, ...a: (string | null)[]) =>
      asRole('app_auth', (q) => q<{ r: boolean }>('SELECT auth.wa_identity_changed($1, $2, $3, $4, $5, now()) AS r', [id, ...a])).then((r) => r[0]!.r);
    expect(await change('wamid.sys.1', p1, null, p2, u1)).toBe(true);
    expect(await change('wamid.sys.1', p1, null, p2, u1)).toBe(false);
    const [row] = await t.db.query<{ id: string; phone_e164: string }>('SELECT id, phone_e164 FROM staff.wa_conversations WHERE wa_user_id = $1', [u1]);
    expect(row!.phone_e164).toBe(p2);
    expect((await msgs(row!.id)).map((m) => m.body)).toEqual(['Bonjour', 'number_changed']);
    // heard before the change: an earlier holder of the new number, who keeps his thread and lets the number go
    expect((await msgs(other)).map((m) => m.body)).toEqual(['ancien fil']);
    expect(await conv(other)).toMatchObject({ phone_e164: null, wa_user_id: null });
    expect((await thread(row!.id)).unread).toBe(0);
    // a new ID without a number: the number known so far is not used any more
    expect(await change('wamid.sys.2', null, u1, null, u2)).toBe(true);
    expect(await conv(row!.id)).toMatchObject({ wa_user_id: u2, phone_e164: null });
    expect(await change('wamid.sys.3', null, null, phone(), null)).toBe(false);
    expect(await t.db.query('SELECT * FROM public.whatsapp_sender_links ORDER BY phone_e164')).toEqual(links);
  });

  it("a late change notice about a phone that is now someone else's never takes his conversation", async () => {
    const [p, u] = [phone(), uid()];
    const c = (await receive({ phone: p, uid: u })).conversation_id;
    const [r] = await asRole('app_auth', (q) => q<{ r: boolean }>("SELECT auth.wa_identity_changed($1, $2, $3, $4, $5, now() - interval '1 hour') AS r", ['wamid.sys.late', p, uid(), phone(), uid()]));
    expect(r!.r).toBe(true);
    expect(await conv(c)).toMatchObject({ phone_e164: p, wa_user_id: u });
    expect(await msgs(c)).toHaveLength(1);
  });

  describe('after a change, where an answer goes', () => {
    const change = (oldPhone: string | null, oldUid: string | null, newPhone: string | null, newUid: string | null, at = 'now()') =>
      asRole('app_auth', (q) => q<{ r: boolean }>(`SELECT auth.wa_identity_changed($1, $2, $3, $4, $5, ${at}) AS r`, [`wamid.${randomUUID()}`, oldPhone, oldUid, newPhone, newUid])).then((r) => r[0]!.r);
    /** The address the next answer really leaves for; 'refused' = the screen offers none and none is taken. */
    const goesTo = async (c: string) => {
      if ((await thread(c)).replyUntil === null) {
        expect(await codeOf(reply(c, 'Bonjour'))).toBe('window_closed');
        return 'refused';
      }
      const r = await reply(c, 'Bonjour');
      const [m] = await claim();
      expect(m!.message_id).toBe(r.messageId);
      await done(r.messageId, 'failed', null, 'meta_1');
      return [m!.phone, m!.wa_user_id];
    };
    const byId = async (u: string) => (await t.db.query<{ id: string }>('SELECT id FROM staff.wa_conversations WHERE wa_user_id = $1', [u])).map((r) => r.id);

    it('a new number or ID: no answer until the person writes again, then to where that message came from', async () => {
      const [p1, p2, u1, u2, u3] = [phone(), phone(), uid(), uid(), uid()];
      const c = (await receive({ phone: p1, uid: u1 })).conversation_id;
      expect(await change(null, u1, p2, u2)).toBe(true);
      expect(await goesTo(c)).toBe('refused');
      expect((await receive({ uid: u2 })).conversation_id).toBe(c);
      expect(await goesTo(c)).toEqual([null, u2]);
      expect((await receive({ phone: p2, uid: u2 })).conversation_id).toBe(c);
      expect(await goesTo(c)).toEqual([p2, u2]);
      expect(await change(null, u2, null, u3)).toBe(true);
      expect(await goesTo(c)).toBe('refused');
      expect((await receive({ uid: u3 })).conversation_id).toBe(c);
      expect(await goesTo(c)).toEqual([null, u3]);
      const p3 = phone();
      expect((await receive({ uid: u3, phone: p3 })).conversation_id).toBe(c);
      expect(await goesTo(c)).toEqual([p3, u3]);
    });

    it('a new number that cannot be shared: no answer before the next message, and no company of the old number', async () => {
      const [p1, u1, u2] = [phone(), uid(), uid()];
      const c = (await receive({ phone: p1, uid: u1 })).conversation_id;
      await t.db.query('INSERT INTO auth.credentials (user_id, phone_e164) VALUES ($1, $2) ON CONFLICT (user_id) DO UPDATE SET phone_e164 = excluded.phone_e164', [co.co.userIds.owner, p1]);
      expect((await thread(c)).companies).toHaveLength(1);
      expect(await change(null, u1, null, u2)).toBe(true);
      expect(await thread(c)).toMatchObject({ phone: null, companies: [], reachable: false, replyUntil: null });
      expect(await goesTo(c)).toBe('refused');
      await receive({ uid: u2 });
      expect(await thread(c)).toMatchObject({ phone: null, reachable: true, replyUntil: expect.any(String) });
      expect(await goesTo(c)).toEqual([null, u2]);
    });

    it('the new number wrote first: one conversation, its number and ID win', async () => {
      const [p1, p2, u1, u2] = [phone(), phone(), uid(), uid()];
      await receive({ phone: p1, uid: u1, body: 'avant', at: '2026-12-01T10:00:00Z' });
      await receive({ phone: p2, uid: u2, body: 'après' });
      expect(await change(null, u1, null, u2, `now() - interval '1 hour'`)).toBe(true);
      const [c, ...more] = await byId(u2);
      expect([more, await byId(u1)]).toEqual([[], []]);
      expect((await msgs(c!)).map((m) => m.body)).toEqual(['avant', 'après', 'number_changed']);
      expect(await goesTo(c!)).toEqual([p2, u2]);
      // the second notice about the same change takes nothing away
      expect(await change(p1, u1, null, u2, `now() - interval '1 hour'`)).toBe(true);
      expect(await goesTo(c!)).toEqual([p2, u2]);
    });

    it('nothing left to reach the person: the answer that waits does not leave, no new one, until he writes again', async () => {
      const [p1, u1] = [phone(), uid()];
      const c = (await receive({ phone: p1, uid: u1 })).conversation_id;
      await receive({ id: 'wamid.gone', phone: p1, uid: u1 });
      const waiting = await reply(c, 'Bonjour');
      expect(await change(p1, u1, null, null)).toBe(true);
      expect(await claim()).toEqual([]);
      expect(await statusOf(waiting.messageId)).toEqual({ status: 'failed', error_code: 'no_address' });
      expect(await codeOf(reply(c, 'Encore'))).toBe('window_closed');
      await t.db.query('UPDATE staff.wa_conversations SET bot_paused = false WHERE id = $1', [c]);
      expect(await asRole('app_auth', (q) => q(`SELECT * FROM auth.wa_bot_begin('wamid.gone', 'Menu')`))).toEqual([]);
      expect(await thread(c)).toMatchObject({ phone: null, reachable: false, replyUntil: null });
      const again = await receive({ phone: phone(), uid: uid() });
      expect((await thread(again.conversation_id)).replyUntil).not.toBeNull();
    });

    it('the old ID left out: found by the old number, only if heard before the change; nobody named: nothing is written', async () => {
      const [p1, p2, u1, u2] = [phone(), phone(), uid(), uid()];
      const c = (await receive({ phone: p1, uid: u1 })).conversation_id;
      expect(await change(p1, null, phone(), uid(), `now() - interval '1 hour'`)).toBe(true);
      expect(await conv(c)).toMatchObject({ phone_e164: p1, wa_user_id: u1 });
      expect(await msgs(c)).toHaveLength(1);
      expect(await change(p1, null, p2, u2)).toBe(true);
      expect(await conv(c)).toMatchObject({ phone_e164: p2, wa_user_id: u2 });
      expect((await thread(c)).reachable).toBe(true); // by the ID of his message: the notice did not name it
      expect(await goesTo(c)).toEqual([null, u1]);
      expect(await change(null, null, null, null)).toBe(false);
    });

    it('an old number still noted under another ID is dropped there too', async () => {
      const [p1, u9] = [phone(), uid()];
      const c = (await receive({ phone: p1, uid: u9 })).conversation_id;
      expect(await change(p1, uid(), phone(), uid())).toBe(true);
      expect(await msgs(c)).toHaveLength(1);
      expect(await goesTo(c)).toEqual([null, u9]);
    });

    it('a contact of whom only the change is known: not in the list, until he writes', async () => {
      const [p, u] = [phone(), uid()];
      const total = () => asRole('app_staff', (q) => q<{ r: { total: number } }>(`SELECT staff.wa_list($1, 'all', 1) AS r`, [expl])).then((r) => r[0]!.r.total);
      const before = await total();
      expect(await change(null, uid(), p, u)).toBe(true);
      expect(await total()).toBe(before);
      const m = await receive({ uid: u });
      expect(await total()).toBe(before + 1);
      expect(await conv(m.conversation_id)).toMatchObject({ phone_e164: p, wa_user_id: u });
      expect(await goesTo(m.conversation_id)).toEqual([null, u]);
    });

    it('a number passed on, its new holder changes it, the old ID left out: the answer that waits for the first person goes to her', async () => {
      const [p1, p2, p4, a1, a2, b2] = [phone(), phone(), phone(), uid(), uid(), uid()];
      const ago = (m: number) => `now() - interval '${m} minutes'`;
      const at = async (m: number) => (await t.db.query<{ at: string }>(`SELECT (${ago(m)})::text AS at`))[0]!.at;
      const c = (await receive({ phone: p1, uid: a1, at: await at(10) })).conversation_id;
      await change(p1, a1, p2, a2, ago(9));
      expect((await receive({ phone: p2, uid: a2, at: await at(8) })).conversation_id).toBe(c);
      const waiting = await reply(c, 'Pour la première personne');
      await change(p1, null, p4, b2, ago(6));
      expect(await claim()).toEqual([{ message_id: waiting.messageId, phone: p2, wa_user_id: a2, body: 'Pour la première personne' }]);
      await done(waiting.messageId, 'failed', null, 'meta_1');
      expect(await conv(c)).toMatchObject({ phone_e164: p2, wa_user_id: a2 });
    });

    it('the same person writes from another number, without a notice: the message before is answered by the ID only', async () => {
      const [p1, p2, u] = [phone(), phone(), uid()];
      const at = async (m: number) => (await t.db.query<{ at: string }>(`SELECT (now() - interval '${m} minutes')::text AS at`))[0]!.at;
      const first = await receive({ phone: p1, uid: u, at: await at(10) });
      const c = first.conversation_id;
      const waiting = await reply(c, 'Bonjour');
      expect((await receive({ uid: u, at: await at(9) })).conversation_id).toBe(c);
      expect((await receive({ phone: p2, uid: u, at: await at(8) })).conversation_id).toBe(c);
      expect(await claim()).toEqual([{ message_id: waiting.messageId, phone: null, wa_user_id: u, body: 'Bonjour' }]);
      await done(waiting.messageId, 'failed', null, 'meta_1');
      expect(await goesTo(c)).toEqual([p2, u]);
    });

    it('two people in one thread: each answer goes to who wrote the message it answers', async () => {
      const [p1, p2, p4, a, b] = [phone(), phone(), phone(), uid(), uid()];
      const at = async (m: number) => (await t.db.query<{ at: string }>(`SELECT (now() - interval '${m} minutes')::text AS at`))[0]!.at;
      const c = (await receive({ phone: p1, uid: a, at: await at(10) })).conversation_id;
      const first = await receive({ phone: p2, uid: a, at: await at(8) });
      await change(p1, null, p4, b, `now() - interval '9 minutes'`);
      expect((await thread(c)).answersId).toBe(first.message_id);
      const toA = await reply(c, 'Pour la première');
      const second = await receive({ phone: p4, uid: b, at: await at(5) });
      expect([first.conversation_id, second.conversation_id]).toEqual([c, c]);
      expect(await claim()).toEqual([{ message_id: toA.messageId, phone: p2, wa_user_id: a, body: 'Pour la première' }]);
      await done(toA.messageId, 'failed', null, 'meta_1');
      expect((await thread(c)).answersId).toBe(second.message_id);
      expect(await goesTo(c)).toEqual([p4, b]);
      // the second one now writes from the number of the first message: that message is answered by its ID only
      const third = await receive({ phone: p2, uid: b, at: await at(4) });
      expect(third.conversation_id).toBe(c);
      const again = await reply(c, 'Encore', { answers: first.message_id });
      expect(await claim()).toMatchObject([{ message_id: again.messageId, phone: null, wa_user_id: a }]);
      await done(again.messageId, 'failed', null, 'meta_1');
    });
  });

  // A history is delivered in every order; each time the threads must end as told: [phone, ID, messages (the oldest first),
  // where an answer leaves for]. msg(time, phone, ID) is the message "m<time>"; chg(time, old phone, old ID, new phone, new ID)
  // a change. An answer goes to the address of the person's last message, or not at all ('-').
  describe('the newest information wins, in every order of arrival', () => {
    type A = string | null;
    type Item = { t: number; ids: A[]; change: boolean };
    const msg = (t: number, p: A, u: A): Item => ({ t, ids: [p, u], change: false });
    const chg = (t: number, p1: A, u1: A, p2: A, u2: A): Item => ({ t, ids: [p1, u1, p2, u2], change: true });
    const orders = <T,>(a: T[]): T[][] => (a.length < 2 ? [a] : a.flatMap((x, i) => orders([...a.slice(0, i), ...a.slice(i + 1)]).map((r) => [x, ...r])));
    let run = 0;
    /** The threads left by one order. Names are 'P1' (a phone) and 'U1' (an ID); every run has its own. */
    const play = async (items: Item[]): Promise<[A, A, string, string][]> => {
      const n = ++run;
      const real = (x: A) => (x === null ? null : x[0] === 'P' ? `+2127${String(n).padStart(6, '0')}${x.slice(1).padStart(2, '0')}` : `MA.run${n}.${x}`);
      const name = (x: A) => (x === null ? null : x[0] === '+' ? `P${Number(x.slice(-2))}` : x.split('.')[2]!);
      const [base] = await t.db.query<{ at: string }>(`SELECT (date_trunc('second', now()) - interval '1 hour')::text AS at`);
      const at = (s: number) => `'${base!.at}'::timestamptz + interval '${s} minutes'`;
      const answers: string[] = [];
      const seen = new Map<string, string>();
      for (const i of items) {
        const id = `wamid.${randomUUID()}`;
        const v = i.ids.map(real);
        if (i.change) await asRole('app_auth', (q) => q(`SELECT auth.wa_identity_changed($1, $2, $3, $4, $5, ${at(i.t)})`, [id, ...v]));
        else {
          const [r] = await asRole('app_auth', (q) => q<{ c: string }>(`SELECT conversation_id::text AS c FROM auth.wa_inbox_receive($1, $2, $3, NULL, 'text', $4, ${at(i.t)}, NULL, NULL, true)`, [id, ...v, `m${i.t}`]));
          if ((await thread(r!.c)).replyUntil) answers.push((await reply(r!.c, 'Réponse')).messageId);
          seen.set(id, r!.c);
        }
      }
      const rows = await t.db.query<{ id: string; p: A; u: A; m: string }>(
        `SELECT c.id, c.phone_e164 AS p, c.wa_user_id AS u, string_agg(m.body, ' ' ORDER BY m.at) AS m
           FROM staff.wa_conversations c JOIN staff.wa_messages m ON m.conversation_id = c.id AND m.kind = 'text' AND m.direction = 'in'
          WHERE c.id IN (SELECT x.conversation_id FROM staff.wa_messages x WHERE x.provider_message_id = ANY($1)) GROUP BY c.id`, [[...seen.keys()]]);
      // one more for each thread that takes one, to its last message; each of the others leaves for the address of its own message
      const goes = new Map(rows.map((r) => [r.id, '-']));
      const offered = new Set<string>();
      for (const r of rows) if ((await thread(r.id)).replyUntil && offered.add(r.id)) answers.push((await reply(r.id, 'Dernière')).messageId);
      const where = await t.db.query<{ id: string; c: string; to: string }>('SELECT a.id::text, a.conversation_id::text AS c, m.body AS to FROM staff.wa_messages a JOIN staff.wa_messages m ON m.id = a.answers_id WHERE a.id = ANY($1::uuid[])', [answers]);
      for (let [m] = await claim(); m; [m] = await claim()) {
        const w = where.find((x) => x.id === m!.message_id)!;
        const from = items.find((i) => !i.change && `m${i.t}` === w.to)!.ids;
        const to = [name(m.phone), name(m.wa_user_id)].filter(Boolean);
        expect(to.length).toBeGreaterThan(0);
        expect(from).toEqual(expect.arrayContaining(to));
        if (m.body === 'Dernière') goes.set(w.c, to.join(' '));
        await done(m.message_id, 'failed', null, 'meta_1');
      }
      expect([...goes].filter(([, to]) => to !== '-').map(([c]) => c).sort()).toEqual([...offered].sort());
      return rows.map((r): [A, A, string, string] => [name(r.p), name(r.u), r.m, goes.get(r.id)!]).sort((a, b) => (a[2] < b[2] ? -1 : 1));
    };
    const show = (o: Item[]) => o.map((i) => `${i.change ? 'chg' : 'msg'}${i.t}`).join(' ');

    const HISTORIES: [string, Item[], [A, A, string, string][]][] = [
      ['same ID kept, no new number told: by the ID', [msg(1, 'P1', 'U1'), chg(2, null, null, null, 'U1')], [[null, 'U1', 'm1', 'U1']]],
      ['same ID kept, then the new number', [msg(1, 'P1', 'U1'), chg(2, null, null, null, 'U1'), msg(3, 'P2', 'U1'), msg(4, null, 'U1')], [['P2', 'U1', 'm1 m3 m4', 'U1']]],
      ['same ID kept, both numbers told', [msg(1, 'P1', 'U1'), chg(2, 'P1', null, 'P2', 'U1'), msg(3, null, 'U1')], [['P2', 'U1', 'm1 m3', 'U1']]],
      ['new ID and new number: late messages stay in the thread', [msg(1, 'P1', 'U1'), msg(2, 'P1', 'U1'), chg(3, 'P1', 'U1', 'P2', 'U2'), msg(4, 'P2', 'U2')], [['P2', 'U2', 'm1 m2 m4', 'P2 U2']]],
      ['new ID, no number told: by the new ID once he wrote', [msg(1, 'P1', 'U1'), chg(2, null, 'U1', null, 'U2'), msg(3, null, 'U2')], [[null, 'U2', 'm1 m3', 'U2']]],
      ['two notices of one change, one without the number', [msg(1, 'P1', 'U1'), chg(2, 'P1', 'U1', 'P2', 'U2'), chg(2, null, 'U1', null, 'U2')], [['P2', 'U2', 'm1', '-']]],
      ['two changes one after the other', [msg(1, 'P1', 'U1'), chg(2, 'P1', 'U1', 'P2', 'U2'), chg(3, 'P2', 'U2', 'P3', 'U3'), msg(4, null, 'U3')], [['P3', 'U3', 'm1 m4', 'U3']]],
      ['hidden numbers all along', [msg(1, null, 'U1'), chg(2, null, 'U1', null, 'U2'), msg(3, null, 'U2')], [[null, 'U2', 'm1 m3', 'U2']]],
      ['a hidden number, known in between', [msg(1, null, 'U1'), msg(2, 'P1', 'U1'), msg(3, null, 'U1'), msg(4, 'P2', 'U1')], [['P2', 'U1', 'm1 m2 m3 m4', 'P2 U1']]],
      ['a phone passes from one person to another', [msg(1, 'P1', 'U1'), msg(2, 'P1', 'U2'), msg(3, null, 'U1')], [[null, 'U1', 'm1 m3', 'U1'], ['P1', 'U2', 'm2', 'P1 U2']]],
      ['a phone passes on, and its new holder leaves it too', [msg(1, 'P1', 'U1'), msg(2, 'P1', 'U2'), msg(3, 'P2', 'U2')], [[null, 'U1', 'm1', 'U1'], ['P2', 'U2', 'm2 m3', 'P2 U2']]],
      ['a phone left by a change, taken by someone else', [msg(1, 'P1', 'U1'), chg(2, 'P1', 'U1', 'P2', 'U2'), msg(3, 'P1', 'U9'), msg(4, null, 'U2')], [['P2', 'U2', 'm1 m4', 'U2'], ['P1', 'U9', 'm3', 'P1 U9']]],
      ['a new number that was someone else\'s', [msg(1, 'P2', 'U9'), msg(2, 'P1', 'U1'), chg(3, 'P1', 'U1', 'P2', 'U2')], [[null, 'U9', 'm1', 'U9'], ['P2', 'U2', 'm2', '-']]],
      ['a new number taken by someone else since', [msg(1, 'P1', 'U1'), chg(2, 'P1', 'U1', 'P2', 'U2'), msg(3, 'P2', 'U9')], [[null, 'U2', 'm1', '-'], ['P2', 'U9', 'm3', 'P2 U9']]],
      ['the new number wrote without an ID, after the change: our contact', [msg(1, 'P1', 'U1'), chg(2, 'P1', 'U1', 'P2', 'U2'), msg(3, 'P2', null)], [['P2', 'U2', 'm1 m3', 'P2']]],
      ['the new number wrote without an ID, before the change: an earlier holder', [msg(1, 'P1', 'U1'), msg(2, 'P2', null), chg(3, 'P1', 'U1', 'P2', 'U2')], [['P2', 'U2', 'm1', '-'], [null, null, 'm2', '-']]],
      ['numbers only, no ID anywhere', [msg(1, 'P1', null), chg(2, 'P1', null, 'P2', null), msg(3, 'P2', null)], [['P2', null, 'm1 m3', 'P2']]],
      ['neither number nor ID left, then he writes from elsewhere', [msg(1, 'P1', 'U1'), chg(2, 'P1', 'U1', null, null), msg(3, 'P2', 'U2')], [[null, null, 'm1', '-'], ['P2', 'U2', 'm3', 'P2 U2']]],
      ['no old number, no old ID, a new ID: nothing says who it was, so two threads', [msg(1, 'P1', 'U1'), chg(2, null, null, 'P2', 'U2'), msg(3, 'P2', 'U2')], [['P1', 'U1', 'm1', 'P1 U1'], ['P2', 'U2', 'm3', 'P2 U2']]],
    ];
    it.each(HISTORIES)('%s', async (_name, items, threads) => {
      for (const o of orders(items)) expect(await play(o), show(o)).toEqual(threads);
    });

    it('a new ID without the old one: one thread by the old number; when the change comes first nothing links them: two threads, none to the old number', async () => {
      const [m, c] = [msg(1, 'P1', 'U1'), chg(2, 'P1', null, 'P2', 'U2')];
      expect(await play([m, c, msg(3, 'P2', 'U2')])).toEqual([['P2', 'U2', 'm1 m3', 'P2 U2']]);
      expect(await play([c, m, msg(3, 'P2', 'U2')])).toEqual([[null, 'U1', 'm1', 'U1'], ['P2', 'U2', 'm3', 'P2 U2']]);
    });

    it('a message without an ID, then an older one with an ID: nothing says it is the same person, so two threads, until he writes again', async () => {
      const [a, b] = [msg(1, 'P1', 'U1'), msg(2, 'P1', null)];
      expect(await play([a, b])).toEqual([['P1', 'U1', 'm1 m2', 'P1']]);
      expect(await play([b, a])).toEqual([[null, 'U1', 'm1', 'U1'], ['P1', null, 'm2', 'P1']]);
      expect(await play([b, a, msg(3, 'P1', 'U1')])).toEqual([['P1', 'U1', 'm1 m2 m3', 'P1 U1']]);
    });
  });

  it('a customer who wrote by ID only: once the linked number is known, his photos and documents are not kept; voice notes are', async () => {
    const u = uid();
    const photo = await receive({ uid: u, kind: 'image', body: 'légende privée', media: 'mid-p' });
    const doc = await receive({ uid: u, kind: 'document', media: 'mid-d', file: 'facture-privee.pdf' });
    const voice = await receive({ uid: u, kind: 'audio', body: null, media: 'mid-v' });
    const linked = await receive({ phone: LINKED_ON, uid: u, body: 'avec le numéro' });
    const kept = await t.db.query('SELECT kind, body FROM staff.wa_messages WHERE id = ANY($1) ORDER BY created_at', [[photo.message_id, doc.message_id, voice.message_id]]);
    expect(kept).toEqual([{ kind: 'company_document', body: 'not_kept' }, { kind: 'company_document', body: 'not_kept' }, { kind: 'audio', body: null }]);
    expect(await t.db.query('SELECT message_id::text FROM staff.wa_media WHERE message_id = ANY($1)', [[photo.message_id, doc.message_id, voice.message_id]])).toEqual([{ message_id: voice.message_id }]);
    expect((await thread(linked.conversation_id)).unread).toBeGreaterThanOrEqual(4);
    // the same through a change event
    const [u2, p2] = [uid(), phone()];
    const later = await receive({ uid: u2, kind: 'image', body: 'x', media: 'mid-l' });
    await t.db.query(`UPDATE public.whatsapp_sender_links SET phone_e164 = $1 WHERE phone_e164 = $2`, [p2, LINKED_ON]);
    await asRole('app_auth', (q) => q('SELECT auth.wa_identity_changed($1, NULL, $2, $3, $4, now())', [`wamid.${randomUUID()}`, u2, p2, uid()]));
    await t.db.query(`UPDATE public.whatsapp_sender_links SET phone_e164 = $1 WHERE phone_e164 = $2`, [LINKED_ON, p2]);
    expect((await msgs(later.conversation_id))[0]).toMatchObject({ kind: 'company_document', body: 'not_kept' });
    await t.db.query('DELETE FROM staff.wa_conversations WHERE phone_e164 = $1', [LINKED_ON]);
  });

  it('a photo or document of a linked customer: one line, no caption, no file name, no file; a voice note is kept', async () => {
    const photo = await receive({ phone: LINKED_ON, kind: 'image', body: 'légende privée', media: 'mid-1', file: 'facture-privee.pdf' });
    expect(photo).toMatchObject({ outcome: 'new', alert: false, known_customer: true, bot_allowed: false, media_pending: false, phone: LINKED_ON });
    expect(await msgs(photo.conversation_id)).toMatchObject([{ kind: 'company_document', body: 'passed' }]);
    expect(await t.db.query('SELECT 1 FROM staff.wa_media WHERE message_id = $1', [photo.message_id])).toEqual([]);
    expect((await thread(photo.conversation_id)).unread).toBe(0);
    await t.db.query('UPDATE public.companies SET capture_on = false WHERE id = $1', [co.co.companyId]);
    const off = await receive({ phone: LINKED_ON, kind: 'document', body: 'x', media: 'mid-2', file: 'b.pdf' });
    await t.db.query('UPDATE public.companies SET capture_on = true WHERE id = $1', [co.co.companyId]);
    expect(off.alert).toBe(true);
    expect((await msgs(off.conversation_id))[1]).toMatchObject({ kind: 'company_document', body: 'capture_off' });
    const voice = await receive({ phone: LINKED_ON, kind: 'audio', body: null, media: 'mid-3' });
    expect(voice.media_pending).toBe(true);
    const th = await thread(off.conversation_id);
    expect(th.unread).toBe(2);
    expect(th.companies).toEqual([{ id: co.co.companyId, name: expect.any(String) }]);
  });

  it('a reaction is stored, and alerts nobody, moves nothing', async () => {
    const p = phone();
    const a = await receive({ phone: p, at: '2026-12-01T10:00:00Z' });
    await markRead(a.conversation_id, ALL);
    const before = await conv(a.conversation_id);
    const window = (await thread(a.conversation_id)).replyUntil;
    const r = await receive({ phone: p, kind: 'reaction', body: '👍' });
    expect(r).toMatchObject({ outcome: 'new', alert: false, bot_allowed: false });
    const after = await conv(a.conversation_id);
    expect(after!.last_message_at).toEqual(before!.last_message_at);
    expect((await thread(a.conversation_id)).replyUntil).toBe(window);
    expect((await thread(a.conversation_id)).unread).toBe(0);
  });

  it("Meta's time, never later than now; a name without control or direction characters; unknown kinds become one line", async () => {
    const f = await receive({ phone: phone(), at: '2099-01-01T00:00:00Z', name: '\u202eA\u0007da \u200f', kind: 'order', body: 'x' });
    const [m] = await t.db.query<{ ok: boolean; kind: string; body: string | null }>('SELECT at <= clock_timestamp() AS ok, kind, body FROM staff.wa_messages WHERE id = $1', [f.message_id]);
    expect(m).toEqual({ ok: true, kind: 'other', body: null });
    expect((await conv(f.conversation_id))!.profile_name).toBe('Ada');
    expect((await receive({ phone: 'abc', uid: 'nope' })).outcome).toBe('invalid');
  });

  it('caps: 300 incoming messages, and 20 files, per contact in 24 h', async () => {
    const p = phone();
    const c = (await receive({ phone: p })).conversation_id;
    for (let i = 0; i < 21; i++) {
      const r = await receive({ phone: p, kind: 'image', body: null, media: `m${i}` });
      expect(r.media_pending, String(i)).toBe(i < 20);
    }
    expect(await t.db.query('SELECT f.status, f.reason, count(*)::int AS n FROM staff.wa_media f JOIN staff.wa_messages m ON m.id = f.message_id WHERE m.conversation_id = $1 GROUP BY 1, 2 ORDER BY 1', [c])).toEqual([
      { status: 'pending', reason: null, n: 20 },
      { status: 'refused', reason: 'limit', n: 1 },
    ]);
    await t.db.query(`INSERT INTO staff.wa_messages (conversation_id, direction, kind, body, at) SELECT $1, 'in', 'text', 'x', now() FROM generate_series(1, 278)`, [c]);
    expect((await receive({ phone: p })).outcome).toBe('capped');
    expect(await msgs(c)).toHaveLength(300);
    await t.db.query('DELETE FROM staff.wa_conversations WHERE id = $1', [c]);
  });

  it('caps over all contacts: 300 files and 300 MB in 24 h, 2 GB in all', async () => {
    const c = (await receive({ phone: phone() })).conversation_id;
    const fill = async (n: number, bytes: number, age: string) => {
      // the sizes only matter to the sums: the check on the real length is set aside inside this rolled-back transaction
      return `ALTER TABLE staff.wa_media DROP CONSTRAINT IF EXISTS wa_media_check1, DROP CONSTRAINT IF EXISTS wa_media_bytes_check;
        WITH m AS (INSERT INTO staff.wa_messages (conversation_id, direction, kind, at, created_at)
                   SELECT '${c}', 'in', 'image', now(), now() - interval '${age}' FROM generate_series(1, ${n}) RETURNING id)
        INSERT INTO staff.wa_media (message_id, status, mime, bytes, sha256, data)
          SELECT id, 'stored', 'image/png', ${bytes}, repeat('a', 64), '\\x00' FROM m;`;
    };
    const tryWith = async (sql: string) => {
      await t.db.exec('BEGIN');
      try {
        for (const part of sql.split(';').filter((x) => x.trim())) await t.db.query(part);
        const [r] = await t.db.query<Received>(receiveSql, params({ phone: phone(), kind: 'image', body: null, media: 'm' }));
        return r!.media_pending;
      } finally {
        await t.db.exec('ROLLBACK');
      }
    };
    expect(await tryWith(await fill(10, 1000, '1 hour'))).toBe(true);
    expect(await tryWith(await fill(300, 1000, '1 hour'))).toBe(false);
    expect(await tryWith(await fill(1, 314_572_800, '1 hour'))).toBe(false);
    expect(await tryWith(await fill(1, 314_572_800, '3 days'))).toBe(true);
    expect(await tryWith(await fill(2, 1_073_741_824, '3 days'))).toBe(false);
  });

  it('alerts: the first message, not the burst after it, again after 2 minutes, again once read', async () => {
    const p = phone();
    const a = await receive({ phone: p });
    const b = await receive({ phone: p });
    expect([a.alert, b.alert]).toEqual([true, false]);
    await t.db.query(`UPDATE staff.wa_conversations SET alerted_at = alerted_at - interval '121 seconds' WHERE id = $1`, [a.conversation_id]);
    expect((await receive({ phone: p })).alert).toBe(true);
    expect((await receive({ phone: p })).alert).toBe(false);
    const shown = (await thread(a.conversation_id)).messages;
    await markRead(a.conversation_id, shown.at(-1)!.createdAt);
    expect((await receive({ phone: p })).alert).toBe(true);
    expect((await receive({ phone: p })).alert).toBe(false);
  });

  it.skipIf(!process.env.TEST_DATABASE_URL)('two webhooks for one new sender at once: one conversation (PostgreSQL)', async () => {
    const [x, y] = [await openPg(t.url!), await openPg(t.url!)];
    try {
      const [p, u] = [phone(), uid()];
      const run = async (db: Db, m: Incoming) => {
        await db.exec('BEGIN');
        const r = await db.query<Received>(receiveSql, params(m));
        await new Promise((ok) => setTimeout(ok, 50));
        await db.exec('COMMIT');
        return r[0]!;
      };
      const [a, b] = await Promise.all([run(x, { phone: p, uid: u }), run(y, { phone: p, uid: u })]);
      expect(a.conversation_id).toBe(b.conversation_id);
      expect([a.alert, b.alert].sort()).toEqual([false, true]);
    } finally {
      await x.close();
      await y.close();
    }
  });
});

// People with a phone and an ID change them, and take numbers that others left. What Meta sends about it (messages with or
// without phone or ID, notices with or without old phone, old ID, new phone) arrives shuffled, some of it twice. Then an answer
// waits for every message received: it goes to the person who wrote THAT message, by a phone that is still hers or by an ID of
// hers, or it does not leave. One thing is always told, or nobody could know: a notice names the old phone, unless the
// person never writes without her ID and the notice carries that ID (old or unchanged). A notice may be missing altogether (the
// number changes, the ID stays): then no answer goes to the old number once she was seen on another one, or anyone else on that one.
describe('an answer never reaches someone else', () => {
  it('in 400 random histories', async () => {
    const seed = Number(process.env.WA_SEED ?? 20261223);
    let state = seed;
    const rnd = () => (state = (state * 48271) % 2147483647) / 2147483647;
    const chance = (p: number) => rnd() < p;
    await t.db.query(`UPDATE staff.wa_messages SET status = 'failed' WHERE status IN ('queued', 'sending')`);
    const count = { left: 0, byPhone: 0, stayed: 0, mixed: 0, unknown: 0 };
    for (let h = 0; h < 400; h++) {
      let phones = 3;
      let ids = 3;
      const tel = (n: number) => `+2126${String(h).padStart(4, '0')}${String(n).padStart(4, '0')}`;
      const newId = (who: number) => `MA.r${h}.${who}.${ids++}`;
      const people = [0, 1, 2].map((who) => ({ who, phone: tel(who), id: `MA.r${h}.${who}.${who}`, showsId: chance(0.5), missed: false }));
      const free: string[] = [];
      const items: { sql: string; v: (string | null)[]; at: number; who: number; told: string; notice: boolean }[] = [];
      const missing: string[] = [];
      const size = 4 + Math.floor(rnd() * 5);
      for (let at = 1; at <= size; at++) {
        const x = people[Math.floor(rnd() * 3)]!;
        if (chance(0.55)) {
          const hide = rnd();
          const v = [hide < 0.2 ? null : x.phone, !x.showsId && hide > 0.7 ? null : x.id];
          items.push({ sql: `SELECT auth.wa_inbox_receive($1, $2, $3, NULL, 'text', '${x.who}:' || $4, $5::timestamptz, NULL, NULL, false)`, v: [...v, `m${at}`], at, who: x.who, notice: false, told: `${at} person${x.who} writes from ${v.join(' / ')}` });
        } else {
          const was = { ...x };
          x.phone = free.length > 0 && chance(0.7) ? free.splice(Math.floor(rnd() * free.length), 1)[0]! : tel(phones++);
          free.push(was.phone);
          if (x.showsId && chance(0.3)) {
            x.missed = true;
            missing.push(`${at} person${x.who} changes ${was.phone} to ${x.phone}, no notice`);
            continue;
          }
          const keeps = chance(0.25);
          if (!keeps) x.id = newId(x.who);
          const noFrom = x.showsId && chance(0.4);
          const named = noFrom || x.missed; // her ID is then the only link
          const v = [noFrom ? null : was.phone, keeps ? null : named || chance(0.6) ? was.id : null, chance(0.6) ? x.phone : null, named || chance(0.85) ? x.id : null];
          items.push({ sql: 'SELECT auth.wa_identity_changed($1, $2, $3, $4, $5, $6::timestamptz)', v, at, who: x.who, notice: true, told: `${at} person${x.who} changes ${v.join(' / ')}` });
        }
      }
      const order = items.map((i, n) => ({ i, id: `wamid.r${h}.${n}`, k: rnd() }));
      for (const o of [...order]) if (chance(0.2)) order.push({ ...o, k: rnd() });
      order.sort((a, b) => a.k - b.k);
      const base = Date.now() - 3_600_000;
      for (const { i, id } of order) await t.db.query(i.sql, [id, ...i.v, new Date(base + i.at * 1000).toISOString()]);

      // whatever the thread: in half of the histories two of them become one, even when they are two people
      if (chance(0.5)) {
        const [x, y] = await t.db.query<{ c: string }>(`SELECT DISTINCT conversation_id::text AS c FROM staff.wa_messages WHERE provider_message_id LIKE $1 AND kind = 'text' ORDER BY 1`, [`wamid.r${h}.%`]);
        if (x && y) await t.db.query('SELECT staff._wa_merge($1, $2)', [x.c, y.c]);
      }
      const waiting = await t.db.query<{ id: string; m: string; c: string; who: string; at: number }>(
        `WITH n AS (SELECT m.id, m.conversation_id AS c, split_part(m.body, ':', 1) AS who, split_part(m.body, ':m', 2)::int AS at
                      FROM staff.wa_messages m WHERE m.provider_message_id LIKE $1 AND m.kind = 'text'),
              q AS (INSERT INTO staff.wa_messages (conversation_id, direction, kind, body, status, staff_id, at, answers_id)
                    SELECT n.c, 'staff', 'text', 'Réponse', 'queued', (SELECT id FROM staff.staff_users LIMIT 1), now(), n.id FROM n RETURNING id, answers_id)
         SELECT q.id::text, n.id::text AS m, n.c::text AS c, n.who, n.at FROM q JOIN n ON n.id = q.answers_id`, [`wamid.r${h}.%`]);
      const left = new Set<string>();
      for (let [m] = await claim(); m; [m] = await claim()) {
        const th = waiting.find((x) => x.id === m!.message_id)!;
        const story = `seed ${seed}, history ${h}, to person${th.who} by ${m.phone} / ${m.wa_user_id}\n${[...order.map((o) => o.i.told), ...missing].join('\n')}`;
        // the phone comes first when both are there
        if (m.phone !== null && people[Number(th.who)]!.phone !== m.phone) {
          // no longer hers: only when a notice is missing, and nothing received since could tell
          expect(people[Number(th.who)]!.missed, story).toBe(true);
          const tells = items.filter((i) => i.at > th.at && (i.who === Number(th.who) ? i.notice || (i.v[0] !== null && i.v[0] !== m!.phone) : i.v[0] === m!.phone || (i.notice && i.v[2] === m!.phone)));
          expect(tells.map((i) => i.told), story).toEqual([]);
          count.unknown++;
        } else if (m.phone !== null) count.byPhone++;
        else expect(m.wa_user_id?.split('.')[2], story).toBe(th.who);
        left.add(th.m);
        count.left++;
      }
      // the screen offers an answer exactly where one to its message leaves
      for (const c of new Set(waiting.map((x) => x.c))) {
        const th = await thread(c);
        expect(th.replyUntil !== null, `seed ${seed}, history ${h}`).toBe(left.has(th.answersId!));
        expect(th.answersId).toBe(th.messages.filter((x) => x.kind === 'text' && x.body !== 'Réponse').at(-1)!.id);
        if (new Set(waiting.filter((x) => x.c === c).map((x) => x.who)).size > 1) count.mixed++;
      }
      count.stayed += waiting.length - left.size;
      await t.db.query('DELETE FROM staff.wa_conversations WHERE id IN (SELECT conversation_id FROM staff.wa_messages WHERE provider_message_id LIKE $1)', [`wamid.r${h}.%`]);
    }
    // the check is about real answers, by both ways
    expect(count.byPhone).toBeGreaterThan(100);
    expect(count.left - count.byPhone - count.unknown).toBeGreaterThan(100);
    expect(count.unknown).toBeLessThan(count.byPhone / 5);
    expect(count.stayed).toBeGreaterThan(20);
    expect(count.mixed).toBeGreaterThan(50);
  }, 120_000);
});

describe('files', () => {
  const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from('image')]);
  const claimFile = () => asRole('app_auth', (q) => q<{ message_id: string; provider_media_id: string; attempts: number }>('SELECT message_id::text, provider_media_id, attempts FROM auth.wa_media_claim()'));
  const fail = (id: string, reason: string | null) => asRole('app_auth', (q) => q<{ r: string }>('SELECT auth.wa_media_fail($1, $2) AS r', [id, reason])).then((r) => r[0]!.r);

  beforeAll(async () => {
    await t.db.query(`UPDATE staff.wa_media SET status = 'failed', reason = 'gone' WHERE status = 'pending'`);
  });

  it('claimed once, stored with its bytes, read back by staff', async () => {
    const m = await receive({ phone: phone(), kind: 'document', body: 'voici', media: 'mid-doc', file: 'devis/../\u202e2026.pdf' });
    expect(await claimFile()).toEqual([{ message_id: m.message_id, provider_media_id: 'mid-doc', attempts: 1 }]);
    expect(await claimFile()).toEqual([]);
    const store = () => asRole('app_auth', (q) => q<{ r: string }>('SELECT auth.wa_media_store($1, $2, $3, $4) AS r', [m.message_id, 'image/png', sha('x'), PNG])).then((r) => r[0]!.r);
    expect(await store()).toBe('stored');
    expect(await store()).toBe('none');
    const [f] = await asRole('app_staff', (q) => q<{ mime: string; data: Uint8Array }>('SELECT mime, data FROM staff.wa_media($1, $2)', [expl, m.message_id]));
    expect(f!.mime).toBe('image/png');
    expect(Buffer.from(f!.data).equals(PNG)).toBe(true);
    const [row] = await t.db.query<{ file_name: string }>('SELECT file_name FROM staff.wa_media WHERE message_id = $1', [m.message_id]);
    expect(row!.file_name).toBe('devis_.._2026.pdf');
  });

  it('a number linked by a customer meanwhile: his photo is neither fetched nor stored', async () => {
    const link = (p: string, was: string) => t.db.query('UPDATE public.whatsapp_sender_links SET phone_e164 = $1 WHERE phone_e164 = $2', [p, was]);
    const [a, b] = [phone(), phone()];
    const first = await receive({ phone: a, kind: 'image', body: 'x', media: 'mid-a' });
    const second = await receive({ phone: b, kind: 'image', body: 'y', media: 'mid-b' });
    await link(a, LINKED_ON);
    // the first one is passed over, the next one is claimed
    expect((await claimFile()).map((f) => f.message_id)).toEqual([second.message_id]);
    expect((await msgs(first.conversation_id))[0]).toMatchObject({ kind: 'company_document', body: 'not_kept' });
    await link(b, a);
    const [r] = await asRole('app_auth', (q) => q<{ r: string }>('SELECT auth.wa_media_store($1, $2, $3, $4) AS r', [second.message_id, 'image/png', sha('x'), PNG]));
    await link(LINKED_ON, b);
    expect(r!.r).toBe('none');
    expect(await t.db.query('SELECT 1 FROM staff.wa_media WHERE message_id = ANY($1)', [[first.message_id, second.message_id]])).toEqual([]);
  });

  it('a refusal closes it; an outage is tried 8 times at most, and never past 7 days', async () => {
    const a = await receive({ phone: phone(), kind: 'image', media: 'v' });
    await claimFile();
    expect(await fail(a.message_id, 'virus')).toBe('refused');
    const b = await receive({ phone: phone(), kind: 'audio', media: 'o' });
    for (let i = 1; i <= 8; i++) {
      await t.db.query(`UPDATE staff.wa_media SET next_attempt_at = now() - interval '1 second' WHERE message_id = $1`, [b.message_id]);
      expect((await claimFile())[0]!.attempts).toBe(i);
      expect(await fail(b.message_id, null)).toBe(i < 8 ? 'pending' : 'failed');
    }
    const c = await receive({ phone: phone(), kind: 'image', media: 'old' });
    await t.db.query(`UPDATE staff.wa_messages SET created_at = now() - interval '7 days 1 minute' WHERE id = $1`, [c.message_id]);
    expect(await claimFile()).toEqual([]);
    expect(await t.db.query('SELECT status, reason FROM staff.wa_media WHERE message_id = ANY($1) ORDER BY reason', [[b.message_id, c.message_id]])).toEqual([
      { status: 'failed', reason: 'gone' },
      { status: 'failed', reason: 'unavailable' },
    ]);
  });
});

describe('answering', () => {
  it('the 24 h window: open one second before, closed at exactly 24 h, for the answer and for the send', async () => {
    const c = (await receive({ phone: phone() })).conversation_id;
    const at = async (age: string) => {
      await t.db.exec('BEGIN');
      try {
        await t.db.query(`UPDATE staff.wa_messages SET at = now() - $2::interval WHERE direction = 'in' AND conversation_id = $1`, [c, age]);
        const [th] = await t.db.query<{ r: Thread }>('SELECT staff.wa_thread($1, $2, NULL) AS r', [expl, c]);
        const code = await codeOf(t.db.query('SELECT staff.wa_reply_once($1, $2, $3, $4, $5)', [expl, randomUUID(), c, th!.r.answersId, 'Bonjour']));
        return { open: th!.r.replyUntil !== null, code };
      } finally {
        await t.db.exec('ROLLBACK');
      }
    };
    expect(await at('23 hours 59 minutes 59 seconds')).toEqual({ open: true, code: 'ok' });
    expect(await at('24 hours')).toEqual({ open: false, code: 'window_closed' });
    const r = await reply(c, 'Bonjour');
    await t.db.query(`UPDATE staff.wa_messages SET at = now() - interval '24 hours' WHERE direction = 'in' AND conversation_id = $1`, [c]);
    expect(await claim()).toEqual([]);
    expect(await statusOf(r.messageId)).toEqual({ status: 'failed', error_code: 'window_closed' });
    // a newer message opens the window for an answer to it, never for the one that was to the old message
    const old = (await thread(c)).answersId;
    const fresh = await receive({ phone: (await conv(c))!.phone_e164 as string });
    expect((await thread(c)).answersId).toBe(fresh.message_id);
    expect(await codeOf(reply(c, 'Bonjour', { answers: old }))).toBe('window_closed');
    expect(await codeOf(reply(c, 'Bonjour'))).toBe('ok');
    await done((await claim())[0]!.message_id, 'failed', null, 'meta_1');
  });

  it('an answer is to one incoming message of that conversation: nothing else is taken; without that message it does not leave', async () => {
    const p = phone();
    const m = await receive({ phone: p });
    const c = m.conversation_id;
    const other = await receive({ phone: phone() });
    const reaction = await receive({ phone: p, kind: 'reaction', body: '👍' });
    await asRole('app_auth', (q) => q(`SELECT auth.wa_identity_changed($1, NULL, $2, NULL, $3, now() - interval '2 hours')`, ['wamid.sys.answers', uid(), uid()]));
    const [line] = await t.db.query<{ id: string }>(`SELECT id FROM staff.wa_messages WHERE provider_message_id = 'wamid.sys.answers'`);
    const event = randomUUID();
    const first = await reply(c, 'Bonjour', { event, answers: m.message_id });
    for (const bad of [null, randomUUID(), other.message_id, reaction.message_id, line!.id, first.messageId]) expect(await codeOf(reply(c, 'Bonjour', { answers: bad })), String(bad)).toBe('not_found');
    const next = await receive({ phone: p });
    expect(await reply(c, 'Bonjour', { event, answers: m.message_id })).toEqual(first);
    expect(await codeOf(reply(c, 'Bonjour', { event, answers: next.message_id }))).toBe('invalid_event');
    expect(await t.db.query('SELECT answers_id FROM staff.wa_messages WHERE id = $1', [first.messageId])).toEqual([{ answers_id: m.message_id }]);
    await t.db.query('DELETE FROM staff.wa_messages WHERE id = $1', [m.message_id]);
    expect(await claim()).toEqual([]);
    expect(await statusOf(first.messageId)).toEqual({ status: 'failed', error_code: 'no_address' });
  });

  it('queues once (same event = same answer), switches the bot off, leaves unread what nobody was shown; the journal holds ids only', async () => {
    const p = phone();
    const c = (await receive({ phone: p, name: 'Nom Exemple' })).conversation_id;
    const event = randomUUID();
    const a = await reply(c, '  Texte confidentiel  ', { event });
    expect(await reply(c, '  Texte confidentiel  ', { event })).toEqual(a);
    expect(await codeOf(reply(c, 'autre texte', { event }))).toBe('invalid_event');
    expect(await msgs(c)).toMatchObject([{ direction: 'in' }, { direction: 'staff', body: 'Texte confidentiel', status: 'queued' }]);
    expect(await conv(c)).toMatchObject({ bot_paused: true });
    expect((await thread(c)).unread).toBe(1);
    const journal = JSON.stringify([
      await t.db.query('SELECT * FROM staff.audit_log WHERE client_event_id = $1', [event]),
      await t.db.query('SELECT * FROM staff.admin_events WHERE client_event_id = $1', [event]),
    ]);
    expect(journal).toContain('wa.reply');
    for (const secret of ['confidentiel', p, 'Nom Exemple']) expect(journal).not.toContain(secret);
    for (const bad of ['', ' \n\u200b', 'x'.repeat(4097)]) expect(await codeOf(reply(c, bad))).toBe('invalid_input');
    expect(await codeOf(reply(randomUUID(), 'Bonjour'))).toBe('not_found');
    await done((await claim())[0]!.message_id, 'failed', null, 'meta_1');
  });

  it('claimed once, oldest first; a claim left for 2 minutes is unknown and never claimed again', async () => {
    const [p, u] = [phone(), uid()];
    const c1 = (await receive({ phone: p })).conversation_id;
    const c2 = (await receive({ uid: u })).conversation_id;
    const [a, b] = [await reply(c1, 'un'), await reply(c2, 'deux')];
    expect(await claim()).toEqual([{ message_id: a.messageId, phone: p, wa_user_id: null, body: 'un' }]);
    expect(await claim()).toEqual([{ message_id: b.messageId, phone: null, wa_user_id: u, body: 'deux' }]);
    expect(await claim()).toEqual([]);
    await t.db.query(`UPDATE staff.wa_messages SET claimed_at = now() - interval '121 seconds' WHERE id = $1`, [a.messageId]);
    expect(await claim()).toEqual([]);
    expect((await statusOf(a.messageId)).status).toBe('unknown');
    expect((await statusOf(b.messageId)).status).toBe('sending');
    await done(b.messageId, 'failed', null, 'meta_131026');
    expect(await statusOf(b.messageId)).toEqual({ status: 'failed', error_code: 'meta_131026' });
  });

  it('a status never goes back; unknown becomes the truth; failed only while not delivered', async () => {
    const c = (await receive({ phone: phone() })).conversation_id;
    const send = async () => {
      const r = await reply(c, 'Bonjour');
      await claim();
      return r.messageId;
    };
    const a = await send();
    // Meta's status can come before the answer to our own request
    expect(await status(a, 'wamid.out.a', 'delivered')).toBe(true);
    await done(a, 'sent', 'wamid.out.a');
    expect((await statusOf(a)).status).toBe('delivered');
    expect(await status(null, 'wamid.out.a', 'sent')).toBe(false);
    expect(await status(null, 'wamid.out.a', 'failed', 'meta_1')).toBe(false);
    expect(await status(null, 'wamid.out.a', 'played')).toBe(true);
    expect((await statusOf(a)).status).toBe('read');
    expect(await status(null, 'wamid.out.a', 'delivered')).toBe(false);

    const b = await send();
    await done(b, 'unknown');
    expect(await status(b, 'wamid.out.b', 'delivered')).toBe(true);
    expect(await statusOf(b)).toEqual({ status: 'delivered', error_code: null });

    const d = await send();
    await done(d, 'sent', 'wamid.out.d');
    expect(await status('not-a-uuid', 'wamid.out.d', 'failed', 'meta_131047')).toBe(true);
    expect(await statusOf(d)).toEqual({ status: 'failed', error_code: 'meta_131047' });
    expect(await status(d, null, 'sent')).toBe(false);
    expect(await status(randomUUID(), 'wamid.nobody', 'read')).toBe(false);
  });

  it('the bot: its exact text is written first; silent when switched off, for a linked phone, after a deletion', async () => {
    const p = phone();
    const m = await receive({ id: 'wamid.bot.1', phone: p });
    const begin = (trigger: string) => asRole('app_auth', (q) => q<{ message_id: string; phone: string }>('SELECT message_id::text, phone FROM auth.wa_bot_begin($1, $2)', [trigger, 'Menu\n[Tarifs]']));
    const [b] = await begin('wamid.bot.1');
    expect(b!.phone).toBe(p);
    await done(b!.message_id, 'sent', 'wamid.bot.out');
    expect((await msgs(m.conversation_id))[1]).toMatchObject({ direction: 'bot', body: 'Menu\n[Tarifs]', status: 'sent' });
    const setBot = (paused: boolean) => asRole('app_staff', (q) => q('SELECT staff.wa_set_bot_once($1, $2, $3, $4)', [expl, randomUUID(), m.conversation_id, paused]));
    await setBot(true);
    expect(await begin('wamid.bot.1')).toEqual([]);
    expect((await receive({ phone: p })).bot_allowed).toBe(false);
    await setBot(false);
    expect((await receive({ phone: p })).bot_allowed).toBe(true);
    await receive({ id: 'wamid.bot.linked', phone: LINKED_ON });
    expect(await begin('wamid.bot.linked')).toEqual([]);
    expect(await begin('wamid.never')).toEqual([]);
    expect((await receive({ phone: p, noBot: true })).bot_allowed).toBe(false);
  });
});

describe('reading and deleting', () => {
  it('a message that arrives while the page is open stays unread; the badge counts conversations', async () => {
    const p = phone();
    const n = await unread();
    const c = (await receive({ phone: p })).conversation_id;
    await receive({ phone: p });
    expect(await unread()).toBe(n + 1);
    const shown = (await thread(c)).messages.at(-1)!.createdAt;
    await nextTick();
    await receive({ phone: p, body: 'entre-temps' });
    await markRead(c, shown);
    expect((await thread(c)).unread).toBe(1);
    await markRead(c, '2020-01-01T00:00:00Z');
    expect((await thread(c)).unread).toBe(1);
    await markRead(c, (await thread(c)).messages.at(-1)!.createdAt);
    expect(await unread()).toBe(n);
  });

  it('the badge counts from the conversation alone, and agrees with the messages after every kind of event', async () => {
    const [n, p, u] = [await unread(), phone(), uid()];
    const same = async (c: string) => {
      const [r] = await t.db.query<{ row: boolean; msgs: boolean }>('SELECT staff._wa_is_unread(waiting_at, read_at) AS row, staff._wa_unread(id, read_at) > 0 AS msgs FROM staff.wa_conversations WHERE id = $1', [c]);
      expect(r!.row).toBe(r!.msgs);
      return r!.row;
    };
    const c = (await receive({ phone: p })).conversation_id;
    await markRead(c, ALL);
    await receive({ phone: p, kind: 'reaction', body: '👍' });
    expect(await same(c)).toBe(false);
    await receive({ uid: u });
    await receive({ phone: p, uid: u, kind: 'reaction', body: '👍' });
    expect(await same(c)).toBe(true);
    expect(await unread()).toBe(n + 1);
    const [plan] = await t.db.query<{ src: string }>(`SELECT prosrc AS src FROM pg_proc WHERE oid = 'staff.wa_unread(text)'::regprocedure`);
    expect(plan!.src).not.toContain('wa_messages');
    expect(plan!.src).not.toContain('_wa_unread(');
  });

  it('the list: last message first, filter, preview; the thread: 50 at a time, older ones on request', async () => {
    const p = phone();
    const c = (await receive({ phone: p, name: 'Liste Exemple' })).conversation_id;
    await t.db.query(
      `INSERT INTO staff.wa_messages (conversation_id, direction, kind, body, at) SELECT $1, 'in', 'text', 'n' || i, now() - interval '2 hours' + i * interval '1 minute' FROM generate_series(1, 70) i`,
      [c],
    );
    const list = (filter: string) => asRole('app_staff', (q) => q<{ r: { total: number; rows: { id: string; unread: number; preview: { body: string } }[] } }>('SELECT staff.wa_list($1, $2, 1) AS r', [expl, filter])).then((r) => r[0]!.r);
    const all = await list('all');
    expect(all.rows[0]).toMatchObject({ id: c, name: 'Liste Exemple', unread: 71, preview: { body: 'Bonjour', direction: 'in', kind: 'text' } });
    const one = await thread(c);
    expect(one.messages).toHaveLength(50);
    expect(one.older).toBe(true);
    const two = await thread(c, one.messages[0]!.id);
    expect(two.messages).toHaveLength(21);
    expect(two.older).toBe(false);
    expect(new Set([...one.messages, ...two.messages].map((m) => m.id)).size).toBe(71);
    await markRead(c, one.messages.at(-1)!.createdAt);
    await markRead(c, ALL);
    expect((await list('unread')).rows.some((r) => r.id === c)).toBe(false);
  });

  it('delete: messages, files and conversation are gone, the journal keeps the reason and ids', async () => {
    const m = await receive({ phone: phone(), kind: 'image', media: 'x' });
    const event = randomUUID();
    const del = () => asRole('app_staff', (q) => q<{ r: unknown }>('SELECT staff.wa_delete_once($1, $2, $3, $4) AS r', [adm, event, m.conversation_id, 'demande de la personne']));
    const first = await del();
    expect(await del()).toEqual(first);
    expect(await conv(m.conversation_id)).toBeUndefined();
    expect(await msgs(m.conversation_id)).toEqual([]);
    expect(await t.db.query('SELECT 1 FROM staff.wa_media WHERE message_id = $1', [m.message_id])).toEqual([]);
    expect(await t.db.query('SELECT action, target, reason FROM staff.audit_log WHERE client_event_id = $1', [event])).toEqual([
      { action: 'wa.delete', target: m.conversation_id, reason: 'demande de la personne' },
    ]);
  });
});

describe('keeping time', () => {
  it('files 90 days, messages 12 months, then empty conversations; a dry run changes nothing', async () => {
    const purge = (dry: boolean, now: string) => t.db.query<{ files: number; messages: number; conversations: number }>('SELECT files, messages, conversations FROM app.purge_wa_inbox($1, $2::timestamptz)', [dry, now]).then((r) => r[0]!);
    await t.db.query('DELETE FROM staff.wa_conversations');
    const age = async (id: string, iso: string) => t.db.query('UPDATE staff.wa_messages SET created_at = $2::timestamptz WHERE id = $1', [id, iso]);
    const p = phone();
    const file = await receive({ phone: p, kind: 'audio', media: 'x', file: 'a.ogg' });
    await t.db.query(`UPDATE staff.wa_media SET status = 'stored', mime = 'audio/ogg', bytes = 3, sha256 = $2, data = '\\x010203' WHERE message_id = $1`, [file.message_id, sha('x')]);
    const old = await receive({ phone: phone(), body: 'ancien' });
    const refused = await receive({ phone: p, kind: 'document', media: 'y', file: 'nom-prive.exe' });
    await t.db.query(`UPDATE staff.wa_media SET status = 'refused', reason = 'type' WHERE message_id = $1`, [refused.message_id]);
    await age(refused.message_id, '2026-06-01T00:00:00Z');
    await age(file.message_id, '2026-06-01T00:00:00Z');
    await age(old.message_id, '2025-06-01T00:00:00Z');
    // 90 days to the second, 12 months to the second: still there
    expect(await purge(true, '2026-06-01T00:00:00Z')).toEqual({ files: 0, messages: 0, conversations: 0 });
    expect(await purge(true, '2026-08-30T00:00:01Z')).toEqual({ files: 1, messages: 1, conversations: 1 });
    expect(await msgs(old.conversation_id)).toHaveLength(1);
    expect(await purge(false, '2026-08-30T00:00:01Z')).toEqual({ files: 1, messages: 1, conversations: 1 });
    expect(await conv(old.conversation_id)).toBeUndefined();
    expect(await t.db.query('SELECT status, data, file_name FROM staff.wa_media WHERE message_id = $1', [file.message_id])).toEqual([{ status: 'expired', data: null, file_name: null }]);
    expect(await t.db.query('SELECT status, reason, file_name, provider_media_id FROM staff.wa_media WHERE message_id = $1', [refused.message_id])).toEqual([{ status: 'refused', reason: 'type', file_name: null, provider_media_id: null }]);
    expect((await thread(file.conversation_id)).messages.find((m) => m.id === file.message_id)!.media).toMatchObject({ status: 'expired' });
    expect(await purge(false, '2027-06-01T00:00:01Z')).toEqual({ files: 0, messages: 2, conversations: 1 });
    expect(await codeOf(asRole('app_auth', (q) => q('SELECT * FROM app.purge_wa_inbox(true, now())')))).toMatch(/permission denied/);
  });

  it('a conversation that holds only changes of number: 30 days; with a message, it stays', async () => {
    await t.db.query('DELETE FROM staff.wa_conversations');
    const purge = (dry: boolean, days: number) => t.db.query<{ conversations: number }>(`SELECT conversations FROM app.purge_wa_inbox($1, now() + $2 * interval '1 day')`, [dry, days]).then((r) => r[0]!.conversations);
    const [p, u] = [phone(), uid()];
    const kept = (await receive({ phone: p, uid: u })).conversation_id;
    for (const old of [u, uid()]) await asRole('app_auth', (q) => q('SELECT auth.wa_identity_changed($1, NULL, $2, NULL, $3, now())', [`wamid.${randomUUID()}`, old, uid()]));
    expect([await purge(true, 29), await purge(false, 29)]).toEqual([0, 0]);
    expect([await purge(true, 31), await purge(false, 31), await purge(false, 31)]).toEqual([1, 1, 0]);
    expect(await msgs(kept)).toHaveLength(2);
  });
});
