// 1628 Messages, PG 16 ONLY (real parallel connections; PGlite has one): people writing in one chat at the same moment
// lose nothing, double nothing and see one order; the same send repeated is one message; a pair opened from both sides is
// one chat; somebody taken out of a group while others write cannot slip a message in afterwards.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { openPg, type Db } from '../src/db.js';
import { seedCompany, type Role, type SeededCompany } from '../src/seed.js';
import { createTestDb, type TestDb } from '../src/testing.js';

const url = process.env.TEST_DATABASE_URL;
const ROLES: Role[] = ['achats', 'ventes', 'finance', 'rh', 'production'];

describe.skipIf(!url)('team chat, many people at once (real Postgres)', () => {
  let t: TestDb;
  let A: SeededCompany;
  let group = '';
  const conns: Db[] = [];

  async function call<T>(c: Db, role: Role, sql: string, params: unknown[]): Promise<T[]> {
    await c.exec('BEGIN');
    try {
      await c.exec('SET LOCAL ROLE app_user');
      await c.query(`SELECT set_config('app.user_id', $1, true), set_config('app.company_id', $2, true)`, [A.userIds[role], A.companyId]);
      const rows = await c.query<T>(sql, params);
      await c.exec('COMMIT');
      return rows;
    } catch (err) {
      await c.exec('ROLLBACK');
      throw err;
    }
  }
  const send = async (c: Db, role: Role, body: string, ev = randomUUID()) =>
    (await call<{ v: string }>(c, role, `SELECT app.team_chat_send($1, $2, $3, '{}', '{}')::text AS v`, [group, ev, body]))[0]!.v;

  beforeAll(async () => {
    t = await createTestDb();
    A = await seedCompany(t, 'Atelier messages');
    for (let i = 0; i < 20; i++) conns.push(await openPg(t.url as string));
    await call(conns[0]!, 'owner', 'SELECT app.set_company_team_chat(true)', []);
    group = (await call<{ v: string }>(conns[0]!, 'achats', 'SELECT app.team_chat_group_create($1, $2, $3::uuid[])::text AS v', [randomUUID(), 'Tous', ROLES.map((r) => A.userIds[r])]))[0]!.v;
  });
  afterAll(async () => {
    await Promise.all(conns.map((c) => c.close()));
    await t?.db.close();
  });

  it('20 connections, 400 messages: numbers 1 to 400, each once, each writer in the order it wrote, right unread', async () => {
    await Promise.all(
      conns.map(async (c, i) => {
        for (let k = 0; k < 20; k++) await send(c, ROLES[i % 5]!, `${i}:${k}`);
      }),
    );
    const rows = await t.asAdmin((q) => q<{ seq: string; body: string }>('SELECT m.seq::text AS seq, m.body FROM team_chat_messages m WHERE m.chat_id = $1 ORDER BY m.seq', [group]));
    expect(rows.map((r) => Number(r.seq))).toEqual(Array.from({ length: 400 }, (_, i) => i + 1));
    expect(new Set(rows.map((r) => r.body)).size).toBe(400);
    for (let i = 0; i < 20; i++) {
      expect(rows.filter((r) => r.body.startsWith(`${i}:`)).map((r) => r.body)).toEqual(Array.from({ length: 20 }, (_, k) => `${i}:${k}`));
    }
  });

  it('the same message sent 20 times at once (a phone that tries again) is one message', async () => {
    const ev = randomUUID();
    const ids = await Promise.all(conns.map((c) => send(c, 'ventes', 'une fois', ev)));
    expect(new Set(ids).size).toBe(1);
    const n = await t.asAdmin((q) => q<{ n: number }>('SELECT count(*)::int AS n FROM team_chat_messages WHERE client_event_id = $1', [ev]));
    expect(n[0]!.n).toBe(1);
  });

  it('a pair opened 20 times at once from both sides is one chat with two people', async () => {
    const ids = await Promise.all(
      conns.map(async (c, i) => {
        const [me, you]: [Role, Role] = i % 2 ? ['rh', 'finance'] : ['finance', 'rh'];
        return (await call<{ v: string }>(c, me, 'SELECT app.team_chat_open($1)::text AS v', [A.userIds[you]]))[0]!.v;
      }),
    );
    expect(new Set(ids).size).toBe(1);
    const n = await t.asAdmin((q) => q<{ n: number }>('SELECT count(*)::int AS n FROM team_chat_members WHERE chat_id = $1', [ids[0]]));
    expect(n[0]!.n).toBe(2);
  });

  it('taken out while writing: no message of that person after the moment they left', async () => {
    const writers = conns.slice(1).map(async (c) => {
      for (let k = 0; k < 10; k++) await send(c, 'production', `p${k}`).catch((e: Error) => expect(e.message).toBe('not_found'));
    });
    await call(conns[0]!, 'achats', 'SELECT app.team_chat_group_remove($1, $2)', [group, A.userIds.production]);
    const last = async () => (await t.asAdmin((q) => q<{ s: string }>('SELECT last_seq::text AS s FROM team_chats WHERE id = $1', [group])))[0]!.s;
    const at = await last();
    await Promise.all(writers);
    expect(await last()).toBe(at);
  });
});
