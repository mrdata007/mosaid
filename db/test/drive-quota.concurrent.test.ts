// 0064, PG 16 ONLY (real parallel transactions; PGlite has one connection): the Drive quota under
// parallel uploads. Room for exactly one more file: of N callers registering at once, ONE wins and
// the others get quota_exceeded; bytes_used = what is stored. Also: the company's first data key,
// asked by N callers at once, is ONE key.
import { createHash, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { openPg, type Db } from '../src/db.js';
import { seedCompany, type SeededCompany } from '../src/seed.js';
import { createTestDb, type TestDb } from '../src/testing.js';

const url = process.env.TEST_DATABASE_URL;
const CALLERS = 6;

describe.skipIf(!url)('drive quota under parallel uploads (real Postgres)', () => {
  let t: TestDb;
  let A: SeededCompany;
  const conns: Db[] = [];

  beforeAll(async () => {
    t = await createTestDb();
    A = await seedCompany(t, 'Atelier quota');
    for (let i = 0; i < CALLERS; i++) conns.push(await openPg(t.url as string));
  });
  afterAll(async () => {
    await Promise.all(conns.map((c) => c.close()));
    await t?.db.close();
  });

  /** Every caller opens its transaction as the owner, then all run their statement at once, then commit (or roll back). */
  async function race(sqls: [string, unknown[]][]): Promise<PromiseSettledResult<string>[]> {
    await Promise.all(
      conns.map(async (c) => {
        await c.exec('BEGIN');
        await c.exec('SET LOCAL ROLE app_user');
        await c.query(`SELECT set_config('app.user_id', $1, true), set_config('app.company_id', $2, true)`, [A.userIds.owner, A.companyId]);
      }),
    );
    return Promise.allSettled(
      conns.map(async (c, i) => {
        try {
          const v = (await c.query<{ v: string }>(sqls[i]![0], sqls[i]![1]))[0]!.v;
          await c.exec('COMMIT');
          return v;
        } catch (e) {
          await c.exec('ROLLBACK');
          throw e;
        }
      }),
    );
  }

  it('first key: N parallel callers -> one active key, the same for all', async () => {
    const res = await race(conns.map((_, i) => [`SELECT key_id::text AS v FROM app.drive_upload_key(gen_random_uuid(), $1)`, [`k1:${String(i).repeat(80)}`]]));
    const ids = res.map((r) => (r.status === 'fulfilled' ? r.value : `err:${String((r as PromiseRejectedResult).reason)}`));
    expect(new Set(ids).size).toBe(1);
    const n = await t.asAdmin((q) => q<{ n: number }>('SELECT count(*)::int AS n FROM company_file_keys WHERE company_id = $1', [A.companyId]));
    expect(n[0]!.n).toBe(1);
  });

  it('room for one file: one wins, the others quota_exceeded; bytes_used = the one file', async () => {
    const key = (await t.asAdmin((q) => q<{ id: string }>('SELECT id::text AS id FROM company_file_keys WHERE company_id = $1', [A.companyId])))[0]!.id;
    await t.asAdmin((q) => q('SELECT app.admin_set_storage_quota($1, 1500)', [A.companyId]));
    const res = await race(
      conns.map(() => {
        const id = randomUUID();
        return [
          `SELECT app.register_file($1, 'drive', 'application/pdf', 1000, $2, 'aesgcm-v1', $3)::text AS v`,
          [id, createHash('sha256').update(id).digest('hex'), key],
        ];
      }),
    );
    const ok = res.filter((r) => r.status === 'fulfilled');
    const refused = res.filter((r) => r.status === 'rejected').map((r) => String((r as PromiseRejectedResult).reason.message));
    expect(ok.length).toBe(1);
    expect(refused).toEqual(Array(CALLERS - 1).fill('quota_exceeded'));
    const s = await t.asAdmin((q) =>
      q<{ used: string; n: number }>(
        `SELECT (SELECT bytes_used::text FROM company_storage WHERE company_id = $1) AS used,
                (SELECT count(*)::int FROM files WHERE company_id = $1 AND kind = 'drive') AS n`,
        [A.companyId],
      ),
    );
    expect(s[0]).toEqual({ used: '1000', n: 1 });
  });
});
