// Messages (1628) through HTTP: the switch hides the codes and refuses the ops, a conversation with a photo from one phone
// to another, the stored bytes are encrypted, nobody else downloads them, monitoring with its log, the marks the screens
// poll, no tool of Mosaid IA or of a connector reaches it. The database rules themselves: db/test/team-chat.test.ts.
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { TEAM_CHAT_OPS } from '@erp/contract';
import { seedCompany, type Role, type SeededCompany } from '../../db/src/seed.js';
import { createTestDb, type TestDb } from '../../db/src/testing.js';
import type { DbPool } from '../src/db.js';
import { parseMasterKey } from '../src/files/crypto.js';
import { diskStore } from '../src/files/store.js';
import { buildServer } from '../src/server.js';
import { bearer, fakeSessions, poolFor, testConfig } from './helpers.js';

let t: TestDb;
let A: SeededCompany;
let B: SeededCompany;
let pool: DbPool;
let app: ReturnType<typeof buildServer>;
let dir: string;
let chat = '';

const roles: Role[] = ['owner', 'admin', 'achats', 'ventes', 'rh', 'worker'];
const jpeg = (word: string) => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from(word)]);

async function op<T = Record<string, unknown>>(name: string, token: string, payload: object = {}) {
  const res = await app.inject({ method: 'POST', url: `/v1/op/${name}`, headers: bearer(token), payload });
  const j = res.json() as { data: T; code?: string };
  return { status: res.statusCode, data: j.data, code: j.code };
}
async function upload(token: string, body: Buffer) {
  const id = randomUUID();
  const res = await app.inject({ method: 'POST', url: `/v1/files?id=${id}&kind=chat`, headers: { ...bearer(token), 'content-type': 'application/octet-stream' }, payload: body });
  return { id, status: res.statusCode, code: (res.json() as { code?: string }).code };
}
const download = (token: string, id: string) => app.inject({ method: 'GET', url: `/v1/files/${id}`, headers: bearer(token) });
type Thread = { items: { id: string; seq: string; body: string | null; deleted: boolean; files: { fileId: string; name: string }[] }[]; hasMore: boolean };

beforeAll(async () => {
  t = await createTestDb();
  A = await seedCompany(t, 'Messages A');
  B = await seedCompany(t, 'Messages B');
  dir = mkdtempSync(join(tmpdir(), 'erp-chat-'));
  pool = poolFor(t, 4);
  const map: Record<string, { userId: string; companyId: string; deviceId: string }> = {};
  for (const r of roles) map[r] = { userId: A.userIds[r], companyId: A.companyId, deviceId: A.deviceId };
  map.ownerB = { userId: B.userIds.owner, companyId: B.companyId, deviceId: B.deviceId };
  app = buildServer({ db: pool, config: testConfig({ filesDir: dir, filesMasterKey: parseMasterKey(randomBytes(32).toString('base64'), 't1')! }), sessions: fakeSessions(map) });
  await app.ready();
});
afterAll(async () => {
  await app.close();
  await pool.end();
  await t.db.close();
  rmSync(dir, { recursive: true, force: true });
});

describe('Messages over HTTP', () => {
  it('off: the codes are not listed, the ops and the upload answer team_chat_off; only the owner turns it on', async () => {
    expect((await op<string[]>('me.permissions', 'owner')).data.filter((c) => c.startsWith('team_chat.'))).toEqual([]);
    expect(await op('team_chat.list', 'achats')).toMatchObject({ status: 409, code: 'team_chat_off' });
    expect(await upload('achats', jpeg('x'))).toMatchObject({ status: 409, code: 'team_chat_off' });
    expect((await op('company.set_team_chat', 'admin', { on: true })).status).toBe(403);
    expect((await op('company.set_team_chat', 'owner', { on: true })).data).toEqual({ on: true });
    expect((await op('company.team_chat', 'owner')).data).toEqual({ on: true });
    expect((await op<string[]>('me.permissions', 'owner')).data).toEqual(expect.arrayContaining(['team_chat.use', 'team_chat.monitor']));
    expect((await op<string[]>('me.permissions', 'achats')).data).toContain('team_chat.use');
    expect((await op<string[]>('me.permissions', 'admin')).data).not.toContain('team_chat.monitor');
    expect((await op<string[]>('me.permissions', 'worker')).data).not.toContain('team_chat.use');
    expect((await op('team_chat.state', 'worker')).status).toBe(403);
  });

  it('a message with a photo: read by the other, encrypted on the disk, nobody else gets it', async () => {
    chat = (await op<{ id: string }>('team_chat.open', 'achats', { userId: A.userIds.ventes })).data.id;
    const f = await upload('achats', jpeg('PHOTO-CONFIDENTIELLE'));
    expect(f.status).toBe(200);
    expect((await op('team_chat.send', 'achats', { chatId: chat, clientEventId: randomUUID(), body: 'Voici le bon', files: [{ fileId: f.id, name: 'bon <1>.jpg' }] })).status).toBe(200);
    const th = (await op<Thread>('team_chat.thread', 'ventes', { chatId: chat })).data;
    expect(th).toMatchObject({ hasMore: false, items: [{ seq: '1', body: 'Voici le bon', files: [{ fileId: f.id, name: 'bon <1>.jpg', mime: 'image/jpeg' }] }] });
    const got = await download('ventes', f.id);
    expect([got.statusCode, got.headers['cache-control']]).toEqual([200, 'private, no-store']);
    expect(got.rawPayload.includes('PHOTO-CONFIDENTIELLE')).toBe(true);
    for (const who of ['rh', 'admin', 'worker', 'ownerB']) expect([who, (await download(who, f.id)).statusCode]).toEqual([who, 404]);
    expect((await op('team_chat.thread', 'rh', { chatId: chat })).status).toBe(404);
    const stored = await t.asAdmin((q) => q<{ enc: string }>('SELECT enc FROM files WHERE id = $1', [f.id]));
    expect(stored[0]!.enc).toBe('aesgcm-v1');
    const stream = await diskStore(dir).get(A.companyId, f.id);
    const chunks: Buffer[] = [];
    for await (const c of stream!) chunks.push(c as Buffer);
    expect(Buffer.concat(chunks).includes('PHOTO-CONFIDENTIELLE')).toBe(false);
  });

  it('text and unknown bytes are refused as files; an empty message is refused', async () => {
    expect((await upload('achats', Buffer.from('bonjour'))).status).toBe(400);
    expect((await op('team_chat.send', 'achats', { chatId: chat, clientEventId: randomUUID(), body: '  ' })).status).toBe(400);
  });

  it('the marks move when something is said, and paging says when there is more', async () => {
    const one = (await op<{ unread: number; chatMark: string; listMark: string }>('team_chat.state', 'ventes', { chatId: chat })).data;
    expect(one.unread).toBe(1);
    expect((await op('team_chat.state', 'ventes', { chatId: chat })).data).toEqual(one);
    for (let i = 0; i < 4; i++) await op('team_chat.send', 'achats', { chatId: chat, clientEventId: randomUUID(), body: `n${i}` });
    const two = (await op<{ unread: number; chatMark: string }>('team_chat.state', 'ventes', { chatId: chat })).data;
    expect([two.unread, two.chatMark !== one.chatMark]).toEqual([5, true]);
    const p1 = (await op<Thread>('team_chat.thread', 'ventes', { chatId: chat, limit: 3 })).data;
    expect([p1.items.length, p1.hasMore]).toEqual([3, true]);
    const p2 = (await op<Thread>('team_chat.thread', 'ventes', { chatId: chat, limit: 3, before: p1.items.at(-1)!.seq })).data;
    expect([p2.items.length, p2.hasMore]).toEqual([2, false]);
    await op('team_chat.read', 'ventes', { chatId: chat, seq: p1.items[0]!.seq });
    expect((await op<{ unread: number }>('team_chat.state', 'ventes')).data.unread).toBe(0);
  });

  it('monitoring: the owner reads a deleted message and its photo, and the look is in the log', async () => {
    const f = await upload('achats', jpeg('EFFACEE'));
    const m = (await op<{ id: string }>('team_chat.send', 'achats', { chatId: chat, clientEventId: randomUUID(), body: 'oups', files: [{ fileId: f.id, name: 'a.jpg' }] })).data.id;
    await op('team_chat.delete', 'achats', { messageId: m });
    expect((await op<Thread>('team_chat.thread', 'ventes', { chatId: chat })).data.items[0]).toMatchObject({ body: null, deleted: true, files: [] });
    expect((await download('ventes', f.id)).statusCode).toBe(404);
    expect((await download('owner', f.id)).statusCode).toBe(404);
    expect((await op('team_chat.monitor_thread', 'admin', { chatId: chat })).status).toBe(403);
    expect((await op<Thread>('team_chat.monitor_thread', 'owner', { chatId: chat })).data.items[0]).toMatchObject({ body: 'oups', deleted: true });
    expect((await download('owner', f.id)).statusCode).toBe(200);
    expect((await op<object[]>('team_chat.monitor_log', 'owner')).data).toMatchObject([{ viewerName: 'Youssef El Idrissi', chat: { id: chat, kind: 'direct' } }]);
  });

  it('no Mosaid IA or connector source file names a Messages op', () => {
    for (const file of ['../src/mcp/tools-read.ts', '../src/agent/loop.ts']) {
      const src = readFileSync(new URL(file, import.meta.url), 'utf8');
      for (const o of TEAM_CHAT_OPS) expect(src.includes(o.name)).toBe(false);
    }
  });
});
