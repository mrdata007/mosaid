// 0066, PG 16 ONLY (real parallel transactions; PGlite has one connection): two people drag cards of
// the same board at the same moment. Every placing write locks all stage rows of the project first,
// so the drags run one after the other: no deadlock, and each stage keeps positions 1..n, distinct.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { openPg, type Db } from '../src/db.js';
import { seedCompany, type SeededCompany } from '../src/seed.js';
import { createTestDb, type TestDb } from '../src/testing.js';

const url = process.env.TEST_DATABASE_URL;

describe.skipIf(!url)('task_set_stage under concurrent drags (real Postgres)', () => {
  let t: TestDb;
  let A: SeededCompany;
  let project = '';
  let stages: string[] = [];
  const tasks: string[] = [];
  const conns: Db[] = [];

  beforeAll(async () => {
    t = await createTestDb();
    A = await seedCompany(t, 'Atelier drag');
    const owner = { userId: A.userIds.owner, companyId: A.companyId };
    project = (await t.asUser(owner, (q) => q<{ id: string }>(`SELECT app.create_project('Board', 'test/p.jpg')::text AS id`)))[0]!.id;
    stages = (await t.asAdmin((q) => q<{ id: string }>('SELECT id::text FROM project_task_stages WHERE project_id = $1 ORDER BY position', [project]))).map((r) => r.id);
    for (let i = 0; i < 8; i++) {
      tasks.push(
        (await t.asUser(owner, (q) => q<{ id: string }>(`SELECT app.task_create_once(gen_random_uuid(), $1, $2, NULL, '{}'::jsonb)::text AS id`, [project, `T${i}`])))[0]!.id,
      );
    }
    for (let i = 0; i < 2; i++) conns.push(await openPg(t.url as string));
  });
  afterAll(async () => {
    await Promise.all(conns.map((c) => c.close()));
    await t?.db.close();
  });

  async function positions(): Promise<Record<string, number[]>> {
    const rows = await t.asAdmin((q) => q<{ s: string; p: number }>('SELECT stage_id::text AS s, position AS p FROM project_tasks WHERE project_id = $1 ORDER BY 1, 2', [project]));
    const out: Record<string, number[]> = {};
    for (const r of rows) (out[r.s] ??= []).push(r.p);
    return out;
  }

  /** Both callers open their transaction first, then both drags run at once, then both commit. */
  async function race(moves: [task: string, stage: string, after: string | null][]): Promise<void> {
    await Promise.all(
      conns.map(async (c) => {
        await c.exec('BEGIN');
        await c.exec('SET LOCAL ROLE app_user');
        await c.query(`SELECT set_config('app.user_id', $1, true), set_config('app.company_id', $2, true)`, [A.userIds.owner, A.companyId]);
      }),
    );
    await Promise.all(
      conns.map(async (c, i) => {
        try {
          const [task, stage, after] = moves[i]!;
          await c.query('SELECT app.task_set_stage($1, $2, $3)', [task, stage, after]);
        } finally {
          await c.exec('COMMIT');
        }
      }),
    );
  }

  it('20 rounds of two simultaneous drags (same stage, crossing stages): positions stay 1..n in every stage', async () => {
    for (let round = 0; round < 20; round++) {
      const a = tasks[round % tasks.length]!;
      const b = tasks[(round * 3 + 1) % tasks.length]!;
      if (a === b) continue;
      await race([
        [a, stages[round % 2]!, null],
        [b, stages[(round + 1) % 3]!, null],
      ]);
      const pos = await positions();
      for (const [stage, list] of Object.entries(pos)) {
        expect([round, stage, list]).toEqual([round, stage, list.map((_, i) => i + 1)]);
      }
      expect(Object.values(pos).flat().length).toBe(tasks.length);
    }
  });

  it('two drags anchored on the same card land one after the other, both after the anchor', async () => {
    const anchor = tasks[0]!;
    await t.asUser({ userId: A.userIds.owner, companyId: A.companyId }, (q) => q('SELECT app.task_set_stage($1, $2, NULL)', [anchor, stages[2]]));
    await race([
      [tasks[1]!, stages[2]!, anchor],
      [tasks[2]!, stages[2]!, anchor],
    ]);
    const order = await t.asAdmin((q) =>
      q<{ id: string; position: number }>('SELECT id::text, position FROM project_tasks WHERE stage_id = $1 ORDER BY position', [stages[2]]),
    );
    expect(order[0]!.id).toBe(anchor);
    expect(new Set(order.slice(1, 3).map((r) => r.id))).toEqual(new Set([tasks[1], tasks[2]]));
    expect(order.map((r) => r.position)).toEqual(order.map((_, i) => i + 1));
  });
});
