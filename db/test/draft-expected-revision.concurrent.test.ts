// 1608, two connections (real PostgreSQL only: PGlite has one connection). Two people save, or save and commit, the same draft at
// the same moment from the same copy: exactly one wins, the other is told, and nothing of the two is mixed.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { openPg, type Db } from '../src/db.js';
import type { Role } from '../src/seed.js';
import { createTestDb, type TestDb } from '../src/testing.js';
import { DRAFTS, type Call } from './fixtures/drafts.js';
import { seedInvoicing, type InvoicingCo } from './fixtures/invoicing.js';

const url = process.env.TEST_DATABASE_URL;
const ROUNDS = 6;

describe.skipIf(!url)('one draft, two connections (real Postgres)', () => {
  let t: TestDb;
  let c: InvoicingCo;
  let c1: Db;
  let c2: Db;
  let pid2: number;

  beforeAll(async () => {
    t = await createTestDb();
    c = await seedInvoicing(t, 'Course brouillons');
    c1 = await openPg(t.url as string);
    c2 = await openPg(t.url as string);
    pid2 = Number((await c2.query<{ p: number }>('SELECT pg_backend_pid() AS p'))[0]?.p);
  }, 300_000);
  afterAll(async () => {
    await c1?.close();
    await c2?.close();
    await t?.db.close();
  });

  async function begin(conn: Db, role: Role): Promise<void> {
    await conn.exec('BEGIN');
    await conn.exec('SET LOCAL ROLE app_user');
    await conn.query(`SELECT set_config('app.user_id', $1, true), set_config('app.company_id', $2, true), set_config('app.device_id', '', true)`, [c.co.userIds[role], c.co.companyId]);
  }
  const settle = (conn: Db, call: Promise<unknown>): Promise<string> => call.then(
    async () => { await conn.exec('COMMIT'); return 'ok'; },
    async (e: unknown) => { await conn.exec('ROLLBACK'); return e instanceof Error ? e.message : String(e); });
  const send = (conn: Db, [sql, params]: Call) => conn.query(sql, params);
  async function waitUntilBlocked(): Promise<void> {
    for (let i = 0; i < 500; i++) {
      const rows = await t.db.query<{ w: string | null }>('SELECT wait_event_type AS w FROM pg_stat_activity WHERE pid = $1', [pid2]);
      if (rows[0]?.w === 'Lock') return;
      await new Promise((r) => setTimeout(r, 10));
    }
    throw new Error('the second connection never waited on a lock');
  }
  /** `first` holds the draft, `second` waits for it, then `first` commits: how the second one ends. */
  async function inOrder(a: Role, first: Call, b: Role, second: Call): Promise<string> {
    await begin(c1, a);
    await begin(c2, b);
    await send(c1, first);
    const waiting = settle(c2, send(c2, second));
    await waitUntilBlocked();
    await c1.exec('COMMIT');
    return waiting;
  }
  const revision = async (kind: string, id: string): Promise<string> =>
    (await t.asUser(c.as('admin'), (q) => q<{ v: string }>('SELECT app.draft_revision($1, $2) AS v', [kind, id])))[0]!.v;
  const read = async (sql: string, id: string): Promise<string> => (await t.asAdmin((q) => q<{ v: string }>(sql, [id])))[0]!.v;

  describe.each(DRAFTS.map((d) => [d.kind, d] as const))('%s', (kind, d) => {
    const [a, b] = d.editors;

    it('the second save waits for the first, then is refused: the first one\'s lines stay', async () => {
      const id = await d.make(t, c);
      const rev = await revision(kind, id);
      expect(await inOrder(a, d.save(c, id, 5, rev, randomUUID()), b, d.save(c, id, 9, rev, randomUUID()))).toBe('draft_changed');
      const kept = await read(d.content, id);
      expect(kept.split(',')).toHaveLength(1);
      // the winner's own next save goes on from what it left
      expect(await inOrder(a, d.save(c, id, 6, await revision(kind, id), null), b, d.save(c, id, 9, rev, null))).toBe('draft_changed');
      expect(await read(d.content, id)).not.toBe(kept);
    });

    it(`${ROUNDS} free races: exactly one save wins each time`, async () => {
      const id = await d.make(t, c);
      for (let i = 0; i < ROUNDS; i++) {
        const rev = await revision(kind, id);
        await begin(c1, a);
        await begin(c2, b);
        const results = await Promise.all([settle(c1, send(c1, d.save(c, id, 2 * i + 2, rev, randomUUID()))), settle(c2, send(c2, d.save(c, id, 2 * i + 3, rev, randomUUID())))]);
        expect([...results].sort()).toEqual(['draft_changed', 'ok']);
      }
    });

    it('the same request sent twice at once: done once, both answered', async () => {
      const id = await d.make(t, c);
      const call = d.save(c, id, 5, await revision(kind, id), randomUUID());
      expect(await inOrder(a, call, a, call)).toBe('ok');
      expect((await read(d.content, id)).split(',')).toHaveLength(1);
    });

    it('a commit that waited for a save is refused; a save that waited for a commit too', async () => {
      const id = await d.make(t, c);
      const rev = await revision(kind, id);
      expect(await inOrder(a, d.save(c, id, 5, rev, null), d.committer, d.commit(id, rev, randomUUID()))).toBe('draft_changed');
      const now = await revision(kind, id);
      expect(await inOrder(d.committer, d.commit(id, now, randomUUID()), b, d.save(c, id, 9, now, null))).toMatch(/already_decided|invalid_transition/);
      expect(await read(d.status, id)).toBe(d.committed);
    });
  });
});
