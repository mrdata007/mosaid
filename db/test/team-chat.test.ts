// 1628 Messages (team chat): the switch, who may use it, the wall between companies and between people, the order of
// messages under many writers at once, deletion, groups, monitoring and its log, files.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Db } from '../src/db.js';
import { seedCompany, type Role, type SeededCompany } from '../src/seed.js';
import { createTestDb, type TestDb, type UserCtx } from '../src/testing.js';

let t: TestDb;
let A: SeededCompany;
let B: SeededCompany;
let direct = ''; // achats <-> ventes
let group = ''; // finance runs it: achats, rh

const ctx = (c: SeededCompany, role: Role): UserCtx => ({ userId: c.userIds[role], companyId: c.companyId, deviceId: c.deviceId });
const as = <T = Record<string, unknown>>(c: UserCtx, sql: string, params: unknown[] = []) => t.asUser(c, (q: Db['query']) => q<T>(sql, params));
const one = async <T>(c: UserCtx, sql: string, params: unknown[] = []): Promise<T> => (await as<{ v: T }>(c, sql, params))[0]!.v;
const admin = <T = Record<string, unknown>>(sql: string, params: unknown[] = []) => t.asAdmin((q) => q<T>(sql, params));
const a = (role: Role) => ctx(A, role);

interface Line {
  id: string;
  seq: string;
  author_id: string;
  body: string | null;
  deleted: boolean;
  files: { fileId: string; name: string }[];
}
const send = (c: UserCtx, chat: string, body: string, files: string[] = [], ev = randomUUID()) =>
  one<string>(c, 'SELECT app.team_chat_send($1, $2, $3, $4::uuid[], $5::text[])::text AS v', [chat, ev, body, files, files.map((_, i) => `f${i}.jpg`)]);
const thread = (c: UserCtx, chat: string, before: string | null = null, limit = 50) => as<Line>(c, 'SELECT * FROM app.team_chat_thread($1, $2, $3)', [chat, before, limit]);
const watch = (c: UserCtx, chat: string) => as<Line>(c, 'SELECT * FROM app.team_chat_monitor_thread($1, NULL, 50)', [chat]);
const state = async (c: UserCtx, chat: string | null = null) =>
  (await as<{ enabled: boolean; unread: string; list_mark: string; chat_mark: string | null }>(c, 'SELECT * FROM app.team_chat_state($1)', [chat]))[0]!;
const open = (c: UserCtx, person: string) => one<string>(c, 'SELECT app.team_chat_open($1)::text AS v', [person]);
const setSwitch = (c: UserCtx, on: boolean) => as(c, 'SELECT app.set_company_team_chat($1)', [on]);

/** What a phone gives when its person says yes: address, two keys, language. */
const phone = (name: string, lang = 'fr') => [`https://fcm.googleapis.com/fcm/send/${name}-0123456789`, 'B'.repeat(87), 'a'.repeat(22), lang];
const ringOn = (c: UserCtx, name: string, lang = 'fr') => as(c, 'SELECT app.team_chat_push_on($1, $2, $3, $4)', phone(name, lang));
/** The phones the server would ring for a message, by name. */
const rings = async (c: UserCtx, message: string) =>
  (await as<{ endpoint: string }>(c, 'SELECT * FROM app.team_chat_alerts($1)', [message])).map((r) => r.endpoint.replace(/^.*send\/(.*)-0123456789$/, '$1')).sort();

async function file(c: UserCtx): Promise<string> {
  const id = randomUUID();
  const key = (await as<{ key_id: string }>(c, 'SELECT key_id::text FROM app.team_chat_upload_key($1, $2)', [randomUUID(), `k1:${'A'.repeat(80)}`]))[0]!.key_id;
  await as(c, 'SELECT app.register_team_chat_file($1, $2, 10, $3, $4)', [id, 'image/jpeg', 'a'.repeat(64), key]);
  return id;
}
const sees = async (c: UserCtx, id: string): Promise<boolean> => {
  const row = (await as(c, 'SELECT 1 FROM files WHERE id = $1', [id])).length === 1;
  const opened = await as(c, 'SELECT * FROM app.team_chat_open_file($1)', [id]).then((r) => r.length === 1, () => false);
  expect(opened).toBe(row); // the policy and the opener always agree
  return row;
};

beforeAll(async () => {
  t = await createTestDb();
  A = await seedCompany(t, 'Atelier A');
  B = await seedCompany(t, 'Atelier B');
  await setSwitch(ctx(A, 'owner'), true);
  await setSwitch(ctx(B, 'owner'), true);
  direct = await open(a('achats'), A.userIds.ventes);
  group = await one<string>(a('finance'), 'SELECT app.team_chat_group_create($1, $2, $3::uuid[])::text AS v', [randomUUID(), ' Chantier Fès ', [A.userIds.achats, A.userIds.rh]]);
});
afterAll(async () => {
  await t.db.close();
});

// Every function the app may call, with a call naming a given chat / message / person of company A.
const CALLS: Record<string, [string, () => unknown[]]> = {
  team_chat_people: ['SELECT * FROM app.team_chat_people(NULL)', () => []],
  team_chat_list: ['SELECT * FROM app.team_chat_list()', () => []],
  team_chat_get: ['SELECT * FROM app.team_chat_get($1)', () => [group]],
  team_chat_thread: ['SELECT * FROM app.team_chat_thread($1, NULL, 10)', () => [group]],
  team_chat_open: ['SELECT app.team_chat_open($1)', () => [A.userIds.owner]],
  team_chat_group_create: ['SELECT app.team_chat_group_create($1, $2, $3::uuid[])', () => [randomUUID(), 'x', [A.userIds.owner]]],
  team_chat_group_rename: ['SELECT app.team_chat_group_rename($1, $2)', () => [group, 'x']],
  team_chat_group_add: ['SELECT app.team_chat_group_add($1, $2::uuid[])', () => [group, [A.userIds.owner]]],
  team_chat_group_remove: ['SELECT app.team_chat_group_remove($1, $2)', () => [group, A.userIds.rh]],
  team_chat_send: [`SELECT app.team_chat_send($1, $2, 'x', '{}', '{}')`, () => [group, randomUUID()]],
  team_chat_delete: ['SELECT app.team_chat_delete($1)', () => [randomUUID()]],
  team_chat_read: ['SELECT app.team_chat_read($1, 1)', () => [group]],
  team_chat_monitor_list: ['SELECT * FROM app.team_chat_monitor_list(NULL, 10)', () => []],
  team_chat_monitor_thread: ['SELECT * FROM app.team_chat_monitor_thread($1, NULL, 10)', () => [group]],
  team_chat_monitor_log: ['SELECT * FROM app.team_chat_monitor_log(10)', () => []],
  team_chat_upload_key: ['SELECT * FROM app.team_chat_upload_key($1, $2)', () => [randomUUID(), `k1:${'A'.repeat(80)}`]],
  register_team_chat_file: [`SELECT app.register_team_chat_file($1, 'image/jpeg', 10, $2, $1)`, () => [randomUUID(), 'a'.repeat(64)]],
  team_chat_open_file: ['SELECT * FROM app.team_chat_open_file($1)', () => [randomUUID()]],
  team_chat_push_on: ['SELECT app.team_chat_push_on($1, $2, $3, $4)', () => phone('calls')],
  team_chat_push_gone: ['SELECT app.team_chat_push_gone($1, $2)', () => [randomUUID(), 'https://fcm.googleapis.com/x']],
  team_chat_alerts: ['SELECT * FROM app.team_chat_alerts($1)', () => [randomUUID()]],
  // 1631 (team-chat-work.test.ts)
  team_chat_work: ['SELECT * FROM app.team_chat_work()', () => []],
  team_chat_work_people: [`SELECT * FROM app.team_chat_work_people('customer', $1)`, () => [randomUUID()]],
  team_chat_work_read: [`SELECT app.team_chat_work_read('customer', $1)`, () => [randomUUID()]],
};
// answer without content: the state (needs the right), whether it is on, the owner's switch; 1631: zero notes without the right, and the phones to
// alert for a note, asked by whoever wrote it, with or without Messages
const NO_WALL = ['team_chat_state', 'team_chat_on', 'set_company_team_chat', 'team_chat_work_state', 'team_chat_work_alerts'];

describe('rights, switch, wall', () => {
  it('the list above holds every function app_user may call', async () => {
    const rows = await admin<{ n: string }>(
      `SELECT p.proname AS n FROM pg_proc p JOIN pg_namespace s ON s.oid = p.pronamespace
        WHERE s.nspname = 'app' AND p.proname ~ 'team_chat' AND has_function_privilege('app_user', p.oid, 'EXECUTE') AND p.proname <> '_team_chat_file_visible'`,
    );
    expect(rows.map((r) => r.n).sort()).toEqual([...Object.keys(CALLS), ...NO_WALL].sort());
  });

  it('no table is readable or writable by the app directly', async () => {
    for (const tb of ['team_chats', 'team_chat_members', 'team_chat_messages', 'team_chat_files', 'team_chat_monitor_log', 'team_chat_push', 'record_note_tells']) {
      await expect(as(ctx(A, 'owner'), `SELECT * FROM ${tb}`)).rejects.toThrow('permission denied');
      await expect(as(ctx(A, 'owner'), `DELETE FROM ${tb}`)).rejects.toThrow('permission denied');
    }
  });

  it('workers, drivers, reps, site chiefs, the outside accountant and the shop role are refused every call', async () => {
    for (const role of ['worker', 'magasin', 'driver', 'rep', 'chef_chantier', 'comptable_lecture'] as const) {
      for (const [n, [sql, p]] of Object.entries(CALLS)) {
        await expect(as(a(role), sql, p()), `${role} ${n}`).rejects.toThrow('forbidden_role');
      }
      await expect(state(a(role))).rejects.toThrow('forbidden_role');
    }
  });

  it('a draft-only role (shop phone) can never be given the right', async () => {
    await expect(as(a('owner'), 'SELECT app.set_role_permissions($1, $2::text[])', [A.roleIds.magasin, ['team_chat.use']])).rejects.toThrow();
  });

  it('an AI connector is refused every call, the owner included', async () => {
    for (const [n, [sql, p]] of Object.entries(CALLS)) {
      await expect(
        t.asUser(a('owner'), async (q) => {
          await q(`SET LOCAL app.ai_channel = '1'`);
          return q(sql, p());
        }),
        n,
      ).rejects.toThrow('forbidden_role');
    }
  });

  it('switch off: every call is refused, nothing is lost; only the owner turns it', async () => {
    await expect(setSwitch(a('admin'), false)).rejects.toThrow('forbidden_role');
    await setSwitch(a('owner'), false);
    for (const [n, [sql, p]] of Object.entries(CALLS)) await expect(as(a('owner'), sql, p()), n).rejects.toThrow('team_chat_off');
    const off = await state(a('achats'));
    expect({ ...off, unread: Number(off.unread) }).toEqual({ enabled: false, unread: 0, list_mark: '', chat_mark: null });
    await setSwitch(a('owner'), true);
    expect((await as(a('finance'), 'SELECT * FROM app.team_chat_get($1)', [group])).length).toBe(1);
  });

  it('off for a new company', async () => {
    const id = (await admin<{ v: boolean }>(`INSERT INTO companies (name) VALUES ('Neuve') RETURNING team_chat AS v`))[0]!;
    expect(id.v).toBe(false);
  });

  it('another company: its owner gets not_found for every chat, person and file of A, and sees none of them', async () => {
    const m = await send(a('achats'), direct, 'prix secret');
    const bo = ctx(B, 'owner');
    for (const n of ['team_chat_get', 'team_chat_thread', 'team_chat_open', 'team_chat_group_create', 'team_chat_group_rename', 'team_chat_group_add', 'team_chat_group_remove', 'team_chat_send', 'team_chat_read', 'team_chat_monitor_thread']) {
      const [sql, p] = CALLS[n]!;
      await expect(as(bo, sql, p()), n).rejects.toThrow('not_found');
    }
    await expect(as(bo, 'SELECT app.team_chat_delete($1)', [m])).rejects.toThrow('not_found');
    expect(await as(bo, 'SELECT * FROM app.team_chat_list()')).toEqual([]);
    expect(await as(bo, 'SELECT * FROM app.team_chat_monitor_list(NULL, 50)')).toEqual([]);
    const people = await as<{ user_id: string }>(bo, 'SELECT user_id::text FROM app.team_chat_people(NULL)');
    expect(people.every((x) => Object.values(B.userIds).includes(x.user_id))).toBe(true);
  });

  it('a person outside the chat: not_found, the owner included (only monitoring opens it)', async () => {
    for (const role of ['owner', 'admin', 'rh'] as const) {
      for (const n of ['get', 'thread', 'send', 'read']) {
        const [sql] = CALLS[`team_chat_${n}`]!;
        await expect(as(a(role), sql, n === 'send' ? [direct, randomUUID()] : [direct]), `${role} ${n}`).rejects.toThrow('not_found');
      }
    }
    expect((await state(a('rh'), direct)).chat_mark).toBeNull();
  });

  it('the people list: office staff only, without oneself', async () => {
    const ids = (await as<{ user_id: string }>(a('achats'), 'SELECT user_id::text FROM app.team_chat_people(NULL)')).map((x) => x.user_id);
    expect(ids.sort()).toEqual((['owner', 'admin', 'ventes', 'finance', 'rh', 'production', 'checker', 'office'] as const).map((r) => A.userIds[r]).sort());
    await expect(open(a('achats'), A.userIds.worker)).rejects.toThrow('not_found');
    await expect(open(a('achats'), A.userIds.achats)).rejects.toThrow('invalid_event');
  });
});

describe('writing', () => {
  it('one chat per pair, whoever opens it; sent again after a lost answer = one message', async () => {
    expect(await open(a('ventes'), A.userIds.achats)).toBe(direct);
    const ev = randomUUID();
    const m1 = await send(a('ventes'), direct, 'bonjour', [], ev);
    expect(await send(a('ventes'), direct, ' bonjour ', [], ev)).toBe(m1);
    await expect(send(a('ventes'), direct, 'autre', [], ev)).rejects.toThrow('invalid_event');
    expect((await thread(a('achats'), direct)).filter((l) => l.body === 'bonjour').length).toBe(1);
  });

  it('refuses an empty or too long message; keeps Arabic and line breaks', async () => {
    await expect(send(a('ventes'), direct, ' \n ')).rejects.toThrow('invalid_event');
    await expect(send(a('ventes'), direct, 'x'.repeat(4001))).rejects.toThrow('invalid_event');
    await send(a('ventes'), direct, 'السلام\nعليكم');
    expect((await thread(a('achats'), direct))[0]!.body).toBe('السلام\nعليكم');
  });

  // at the same moment, on real parallel connections: team-chat.concurrent.test.ts
  it('80 messages from four people: no gap, one order, paging without a hole, reading clears the count', async () => {
    const g = await one<string>(a('admin'), 'SELECT app.team_chat_group_create($1, $2, $3::uuid[])::text AS v', [randomUUID(), 'Foule', [A.userIds.achats, A.userIds.ventes, A.userIds.rh]]);
    const roles = ['admin', 'achats', 'ventes', 'rh'] as const;
    for (let i = 0; i < 80; i++) await send(a(roles[i % 4]!), g, `m${i}`);
    const lines = await thread(a('rh'), g, null, 100);
    expect(lines.map((l) => Number(l.seq))).toEqual(Array.from({ length: 80 }, (_, i) => 80 - i));
    expect(new Set(lines.map((l) => l.body)).size).toBe(80);
    // paging meets no hole
    const p1 = await thread(a('rh'), g, null, 30);
    const p2 = await thread(a('rh'), g, p1.at(-1)!.seq, 100);
    expect([...p1, ...p2].map((l) => l.id)).toEqual(lines.map((l) => l.id));
    await as(a('rh'), 'SELECT app.team_chat_read($1, 80)', [g]);
    const list = await as<{ id: string; unread: string }>(a('rh'), 'SELECT * FROM app.team_chat_list()');
    expect(Number(list.find((c) => c.id === g)!.unread)).toBe(0);
  });

  it('unread and marks: move for the reader, not for the writer; reading clears them and cannot go past the end', async () => {
    await as(a('achats'), 'SELECT app.team_chat_read($1, 999999)', [direct]);
    const before = await state(a('achats'), direct);
    await send(a('ventes'), direct, 'nouveau');
    const after = await state(a('achats'), direct);
    expect(Number(after.unread)).toBe(Number(before.unread) + 1);
    expect(after.chat_mark).not.toBe(before.chat_mark);
    expect(after.list_mark).not.toBe(before.list_mark);
    await as(a('achats'), 'SELECT app.team_chat_read($1, 999999)', [direct]);
    await send(a('ventes'), direct, 'encore');
    expect(Number((await state(a('achats'))).unread)).toBe(Number(before.unread) + 1);
  });

  it('own message only, 24 hours: deleted for the chat, still readable by monitoring', async () => {
    const m = await send(a('ventes'), direct, 'erreur');
    await expect(as(a('achats'), 'SELECT app.team_chat_delete($1)', [m])).rejects.toThrow('forbidden_role');
    await expect(as(a('rh'), 'SELECT app.team_chat_delete($1)', [m])).rejects.toThrow('not_found');
    await as(a('ventes'), 'SELECT app.team_chat_delete($1)', [m]);
    for (const r of ['achats', 'ventes'] as const) {
      const l = (await thread(a(r), direct)).find((x) => x.id === m)!;
      expect([l.deleted, l.body]).toEqual([true, null]);
    }
    const top = (await as<{ id: string; last_body: string | null; last_deleted: boolean }>(a('achats'), 'SELECT * FROM app.team_chat_list()')).find((c) => c.id === direct)!;
    expect([top.last_body, top.last_deleted]).toEqual([null, true]);
    expect((await watch(a('owner'), direct)).find((x) => x.id === m)).toMatchObject({ deleted: true, body: 'erreur' });
    const old = await send(a('ventes'), direct, 'vieux');
    await admin(`UPDATE team_chat_messages SET created_at = now() - interval '25 hours' WHERE id = $1`, [old]);
    await expect(as(a('ventes'), 'SELECT app.team_chat_delete($1)', [old])).rejects.toThrow('forbidden_role');
  });
});

describe('groups', () => {
  it('only the person who runs it renames, adds, removes; a newcomer reads from then on', async () => {
    await send(a('finance'), group, 'avant');
    for (const [sql, p] of [
      ['SELECT app.team_chat_group_rename($1, $2)', [group, 'x']],
      ['SELECT app.team_chat_group_add($1, $2::uuid[])', [group, [A.userIds.production]]],
      ['SELECT app.team_chat_group_remove($1, $2)', [group, A.userIds.rh]],
    ] as [string, unknown[]][]) await expect(as(a('achats'), sql, p)).rejects.toThrow('forbidden_role');
    await expect(as(a('finance'), 'SELECT app.team_chat_group_add($1, $2::uuid[])', [group, [A.userIds.driver]])).rejects.toThrow('not_found');
    await expect(as(a('finance'), 'SELECT app.team_chat_group_add($1, $2::uuid[])', [group, [B.userIds.owner]])).rejects.toThrow('not_found');
    await as(a('finance'), 'SELECT app.team_chat_group_add($1, $2::uuid[])', [group, [A.userIds.production]]);
    await send(a('finance'), group, 'après');
    expect((await thread(a('production'), group)).map((l) => l.body)).toEqual(['après']);
    expect(Number((await state(a('production'))).unread)).toBe(1);
    expect((await thread(a('achats'), group)).map((l) => l.body)).toEqual(['après', 'avant']);
  });

  it('taken out = no access at once; back in = from then on; the one who runs it leaves = the oldest seat runs it', async () => {
    await as(a('finance'), 'SELECT app.team_chat_group_remove($1, $2)', [group, A.userIds.rh]);
    await expect(thread(a('rh'), group)).rejects.toThrow('not_found');
    await expect(send(a('rh'), group, 'x')).rejects.toThrow('not_found');
    await send(a('finance'), group, 'pendant');
    await as(a('finance'), 'SELECT app.team_chat_group_add($1, $2::uuid[])', [group, [A.userIds.rh]]);
    expect(await thread(a('rh'), group)).toEqual([]);
    await as(a('finance'), 'SELECT app.team_chat_group_remove($1, $2)', [group, A.userIds.finance]);
    await as(a('achats'), 'SELECT app.team_chat_group_rename($1, $2)', [group, 'Chantier Fès']);
  });

  it('a one-to-one chat takes nobody more', async () => {
    await expect(as(a('achats'), 'SELECT app.team_chat_group_add($1, $2::uuid[])', [direct, [A.userIds.rh]])).rejects.toThrow('invalid_event');
  });
});

describe('monitoring', () => {
  it('owner yes; admin only once the owner gives the right; each look is one line of a log nobody can change', async () => {
    await expect(watch(a('admin'), direct)).rejects.toThrow('forbidden_role');
    const codes = (await admin<{ c: string }>('SELECT permission_code AS c FROM role_permissions WHERE role_id = $1', [A.roleIds.admin])).map((r) => r.c);
    await as(a('owner'), 'SELECT app.set_role_permissions($1, $2::text[])', [A.roleIds.admin, [...codes, 'team_chat.monitor']]);
    expect((await watch(a('admin'), direct)).length).toBeGreaterThan(0);
    await watch(a('admin'), direct);
    const log = await as<{ viewer_name: string; chat_id: string; people: unknown[] }>(a('owner'), 'SELECT * FROM app.team_chat_monitor_log(100)');
    expect(log.filter((l) => l.chat_id === direct && l.viewer_name === 'Salma Benjelloun').length).toBe(1);
    expect(log[0]!.people.length).toBe(2);
    // the list names chats and people, never a word of a message
    expect(Object.keys((await as(a('admin'), 'SELECT * FROM app.team_chat_monitor_list($1, 50)', ['berrada']))[0]!).sort()).toEqual(['id', 'kind', 'last_at', 'messages', 'people', 'title']);
    await expect(admin('DELETE FROM team_chat_monitor_log')).rejects.toThrow('immutable_row');
    await expect(admin('UPDATE team_chat_monitor_log SET at = now()')).rejects.toThrow('immutable_row');
    // looking does not sit in the chat: no write, and the people of the chat keep their unread
    await expect(send(a('admin'), direct, 'x')).rejects.toThrow('not_found');
  });

  it('nothing of a chat reaches the audit log', async () => {
    const r = await admin<{ n: string }>(`SELECT count(*)::text AS n FROM audit_log WHERE table_name LIKE 'team_chat%' OR new_row::text LIKE '%prix secret%'`);
    expect(Number(r[0]!.n)).toBe(0);
  });
});

describe('files', () => {
  it('loose: its sender only; sent: the people of the chat and monitoring; never twice, never somebody else’s', async () => {
    const f = await file(a('ventes'));
    expect([await sees(a('ventes'), f), await sees(a('achats'), f), await sees(a('owner'), f)]).toEqual([true, false, false]);
    await expect(send(a('achats'), direct, '', [f])).rejects.toThrow('invalid_event');
    const m = await send(a('ventes'), direct, '', [f]);
    expect((await thread(a('achats'), direct))[0]!.files).toMatchObject([{ fileId: f, name: 'f0.jpg' }]);
    await watch(a('owner'), direct);
    expect([await sees(a('achats'), f), await sees(a('rh'), f), await sees(a('owner'), f), await sees(ctx(B, 'owner'), f)]).toEqual([true, false, true, false]);
    await expect(send(a('ventes'), direct, 'bis', [f])).rejects.toThrow('invalid_event');
    await as(a('ventes'), 'SELECT app.team_chat_delete($1)', [m]);
    expect([await sees(a('achats'), f), await sees(a('ventes'), f), await sees(a('owner'), f)]).toEqual([false, false, true]);
    await setSwitch(a('owner'), false);
    expect(await sees(a('owner'), f)).toBe(false);
    await setSwitch(a('owner'), true);
  });

  it('a monitor opens a file only with their own look at that chat in the log, less than an hour old; a person of the chat needs none', async () => {
    const chat = await one<string>(a('ventes'), 'SELECT app.team_chat_group_create($1, $2, $3::uuid[])::text AS v', [randomUUID(), 'Fichiers', [A.userIds.achats]]);
    const f = await file(a('ventes'));
    await send(a('ventes'), chat, 'photo', [f]);
    expect([await sees(a('owner'), f), await sees(a('achats'), f)]).toEqual([false, true]);
    // an old look, and somebody else's look
    const look = (role: Role, ago: string) => admin(`INSERT INTO team_chat_monitor_log (company_id, chat_id, viewer_user_id, at) VALUES ($1, $2, $3, now() - $4::interval)`, [A.companyId, chat, A.userIds[role], ago]);
    await look('owner', '61 minutes');
    await look('admin', '1 minute');
    expect(await sees(a('owner'), f)).toBe(false);
    await watch(a('owner'), chat);
    expect(await sees(a('owner'), f)).toBe(true);
  });

  it('a newcomer of a group does not open the files sent before; plain (not encrypted) files are refused', async () => {
    const f = await file(a('achats'));
    await send(a('achats'), group, 'photo', [f]);
    await as(a('achats'), 'SELECT app.team_chat_group_add($1, $2::uuid[])', [group, [A.userIds.checker]]);
    expect(await sees(a('checker'), f)).toBe(false);
    await expect(admin(`INSERT INTO files (id, company_id, kind, mime, bytes, sha256, created_by) VALUES (gen_random_uuid(), $1, 'chat', 'image/jpeg', 1, $2, $3)`, [A.companyId, 'a'.repeat(64), A.userIds.owner])).rejects.toThrow('files_chat_encrypted');
  });
});

describe('alerts on the phone (1629)', () => {
  let g = '';
  const later = (role: Role, minutes: number) =>
    admin(`UPDATE team_chat_members SET alerted_at = alerted_at - make_interval(mins => $3) WHERE chat_id = $1 AND user_id = $2`, [g, A.userIds[role], minutes]);
  const read = (role: Role) => as(a(role), 'SELECT app.team_chat_read($1, 999)', [g]);
  beforeAll(async () => {
    g = await one<string>(a('ventes'), 'SELECT app.team_chat_group_create($1, $2, $3::uuid[])::text AS v', [randomUUID(), 'Alertes', [A.userIds.achats, A.userIds.finance]]);
    await ringOn(a('achats'), 'achats-1', 'ar');
    await ringOn(a('achats'), 'achats-2');
    await ringOn(a('ventes'), 'ventes');
    await ringOn(a('rh'), 'rh'); // not in the group
    await ringOn(ctx(B, 'owner'), 'other-company');
  });

  it('every phone of the others who said yes, never the author, somebody outside the chat or another company; who wrote, not what', async () => {
    const m = await send(a('ventes'), g, 'secret 4821');
    const rows = await as(a('ventes'), 'SELECT * FROM app.team_chat_alerts($1)', [m]);
    expect(rows.map((r) => r.lang).sort()).toEqual(['ar', 'fr']);
    expect(rows[0]).toMatchObject({ chat_id: g, title: 'Alertes' });
    expect(JSON.stringify(rows)).not.toContain('4821');
    expect(rows.map((r) => String(r.endpoint)).every((e) => e.includes('achats'))).toBe(true);
    expect(await rings(a('ventes'), m)).toEqual([]); // asked again: nothing twice
  });

  it('one alert until the person reads, then one a minute at most; nobody who has read already', async () => {
    expect(await rings(a('ventes'), await send(a('ventes'), g, '2'))).toEqual([]);
    await later('achats', 2);
    expect(await rings(a('ventes'), await send(a('ventes'), g, '3'))).toEqual(['achats-1', 'achats-2']);
    await read('achats');
    expect(await rings(a('ventes'), await send(a('ventes'), g, '4'))).toEqual(['achats-1', 'achats-2']);
    await read('achats');
    const m = await send(a('ventes'), g, '5');
    await read('achats');
    expect(await rings(a('ventes'), m)).toEqual([]);
  });

  it('only the author may ask, not for a deleted message', async () => {
    const m = await send(a('ventes'), g, '6');
    for (const role of ['achats', 'owner'] as const) await expect(rings(a(role), m)).rejects.toThrow('not_found');
    await expect(rings(ctx(B, 'owner'), m)).rejects.toThrow('not_found');
    await as(a('ventes'), 'SELECT app.team_chat_delete($1)', [m]);
    expect(await rings(a('ventes'), m)).toEqual([]);
  });

  it('a phone taken over by a colleague rings for the colleague only; a dead address is forgotten; ten phones a person', async () => {
    await read('achats');
    await ringOn(a('finance'), 'achats-2');
    expect(await rings(a('ventes'), await send(a('ventes'), g, '7'))).toEqual(['achats-1', 'achats-2']);
    expect(await admin(`SELECT user_id FROM team_chat_push WHERE endpoint LIKE '%achats-2%'`)).toEqual([{ user_id: A.userIds.finance }]);
    const [dead] = await admin<{ id: string; endpoint: string }>(`SELECT id, endpoint FROM team_chat_push WHERE endpoint LIKE '%achats-2%'`);
    await as(ctx(B, 'owner'), 'SELECT app.team_chat_push_gone($1, $2)', [dead!.id, dead!.endpoint]);
    expect(await admin('SELECT 1 FROM team_chat_push WHERE id = $1', [dead!.id])).toHaveLength(1); // not from another company
    await as(a('ventes'), 'SELECT app.team_chat_push_gone($1, $2)', [dead!.id, dead!.endpoint]);
    expect(await admin('SELECT 1 FROM team_chat_push WHERE id = $1', [dead!.id])).toHaveLength(0);
    for (let i = 0; i < 12; i++) await ringOn(a('rh'), `many-${i}`);
    const kept = await admin<{ endpoint: string }>('SELECT endpoint FROM team_chat_push WHERE user_id = $1', [A.userIds.rh]);
    expect(kept).toHaveLength(10);
    expect(kept.some((k) => k.endpoint.includes('many-11'))).toBe(true);
  });

  it('a revoked phone, somebody without the right any more and somebody taken out ring no more; a bad address is refused', async () => {
    await read('achats');
    await admin('UPDATE enrolled_devices SET revoked_at = now() WHERE id = $1', [A.deviceId]);
    expect(await rings(a('ventes'), await send(a('ventes'), g, '8'))).toEqual([]);
    await admin('UPDATE enrolled_devices SET revoked_at = NULL WHERE id = $1', [A.deviceId]);
    await read('achats');
    await admin(`DELETE FROM role_permissions WHERE company_id = $1 AND role_id = $2 AND permission_code = 'team_chat.use'`, [A.companyId, A.roleIds.achats]);
    expect(await rings(a('ventes'), await send(a('ventes'), g, '9'))).toEqual([]);
    await admin(`INSERT INTO role_permissions (company_id, role_id, permission_code) VALUES ($1, $2, 'team_chat.use')`, [A.companyId, A.roleIds.achats]);
    await as(a('ventes'), 'SELECT app.team_chat_group_remove($1, $2)', [g, A.userIds.achats]);
    expect(await rings(a('ventes'), await send(a('ventes'), g, '10'))).toEqual([]);
    await expect(as(a('achats'), 'SELECT app.team_chat_push_on($1, $2, $3, $4)', ['http://evil.example/aaaaaaaaaaaaaaa', 'B'.repeat(87), 'a'.repeat(22), 'fr'])).rejects.toThrow();
  });
});

describe('somebody who leaves the company', () => {
  it('loses access at once; the messages stay; nobody can write to them any more', async () => {
    await admin('UPDATE memberships SET active = false WHERE company_id = $1 AND user_id = $2', [A.companyId, A.userIds.ventes]);
    await expect(thread(a('ventes'), direct)).rejects.toThrow();
    expect((await thread(a('achats'), direct)).length).toBeGreaterThan(0);
    await expect(send(a('achats'), direct, 'tu es là ?')).rejects.toThrow('team_chat_person_gone');
    expect((await as<{ can_write: boolean }>(a('achats'), 'SELECT * FROM app.team_chat_get($1)', [direct]))[0]!.can_write).toBe(false);
  });

  it('a group whose person in charge left is run by the oldest seat still there', async () => {
    const g = await one<string>(a('rh'), 'SELECT app.team_chat_group_create($1, $2, $3::uuid[])::text AS v', [randomUUID(), 'Paie', [A.userIds.achats, A.userIds.finance]]);
    const runs = async (who: Parameters<typeof a>[0]) => (await as<{ admin_user_id: string }>(a(who), 'SELECT admin_user_id FROM app.team_chat_get($1)', [g]))[0]!.admin_user_id;
    expect(await runs('achats')).toBe(A.userIds.rh);
    await expect(as(a('achats'), 'SELECT app.team_chat_group_rename($1, $2)', [g, 'x'])).rejects.toThrow('forbidden_role');
    await admin('UPDATE memberships SET active = false WHERE company_id = $1 AND user_id = $2', [A.companyId, A.userIds.rh]);
    const next = await runs('achats');
    expect([A.userIds.achats, A.userIds.finance]).toContain(next);
    await as(a(next === A.userIds.achats ? 'achats' : 'finance'), 'SELECT app.team_chat_group_rename($1, $2)', [g, 'Paie 2027']);
  });
});
