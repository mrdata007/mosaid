// 0225, PG 16 ONLY (real parallel transactions; PGlite has one connection): N owners' begins at once
// on the last dollar of the AI budget -> exactly ONE conversation opens; the others get voice_chat_busy
// or ai_budget_exceeded (the 0140 budget lock + the one-open-conversation rule), and only one worst
// case is counted.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { openPg, type Db } from '../src/db.js';
import { seedCompany, type SeededCompany } from '../src/seed.js';
import { createTestDb, type TestDb } from '../src/testing.js';

const url = process.env.TEST_DATABASE_URL;
const CALLERS = 6;
const WORST = 211_500;

describe.skipIf(!url)('voice chat begin under parallel calls (real Postgres)', () => {
  let t: TestDb;
  let A: SeededCompany;
  const conns: Db[] = [];

  beforeAll(async () => {
    t = await createTestDb();
    A = await seedCompany(t, 'Voix parallele');
    await t.asAdmin(async (q) => {
      await q(`UPDATE companies SET voice_chat = true, voice_chat_notice = '2026-11-21' WHERE id = $1`, [A.companyId]);
      await q(`SELECT app.admin_set_ai_budget($1, $2)`, [A.companyId, WORST + WORST / 2]);
    });
    for (let i = 0; i < CALLERS; i++) conns.push(await openPg(t.url as string));
  });
  afterAll(async () => {
    await Promise.all(conns.map((c) => c.close()));
    await t?.db.close();
  });

  it('one begin wins; the others are refused; one worst case committed', async () => {
    await Promise.all(
      conns.map(async (c) => {
        await c.exec('BEGIN');
        await c.exec('SET LOCAL ROLE app_user');
        await c.query(`SELECT set_config('app.user_id', $1, true), set_config('app.company_id', $2, true), set_config('app.device_id', $3, true)`, [
          A.userIds.owner,
          A.companyId,
          A.deviceId,
        ]);
      }),
    );
    const res = await Promise.allSettled(
      conns.map(async (c) => {
        try {
          const v = (await c.query<{ v: string }>(`SELECT session_id::text AS v FROM app.voice_chat_begin('gemini-3.8-live', 300, 20, 60)`))[0]!.v;
          await c.exec('COMMIT');
          return v;
        } catch (e) {
          await c.exec('ROLLBACK');
          throw e;
        }
      }),
    );
    const ok = res.filter((r) => r.status === 'fulfilled');
    const refused = res.filter((r): r is PromiseRejectedResult => r.status === 'rejected').map((r) => String((r.reason as Error).message));
    expect(ok).toHaveLength(1);
    expect(refused.every((m) => m === 'voice_chat_busy' || m === 'ai_budget_exceeded')).toBe(true);
    const n = await t.asAdmin((q) => q<{ n: number; c: string }>(`SELECT count(*)::int AS n, app._ai_committed($1)::text AS c FROM voice_chat_sessions WHERE company_id = $1`, [A.companyId]));
    expect(n[0]).toEqual({ n: 1, c: String(WORST) });
  });
});
