// 0742 on two connections (real Postgres only: TEST_DATABASE_URL; PGlite has one connection): the Checker approves the
// owner's legal check while the owner saves new details. Whatever the timing, neither side gets a deadlock error, and
// an approval of a revision that is no longer current never switches official invoicing on.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { openPg, type Db } from '../src/db.js';
import { createTestDb, type TestDb } from '../src/testing.js';
import { seedInvoicing, type InvoicingCo } from './fixtures/invoicing.js';

const url = process.env.TEST_DATABASE_URL;
const ROUNDS = 10;

describe.skipIf(!url)('approval racing a new save of the legal details (real Postgres)', () => {
  let t: TestDb;
  let checker: Db;
  let owner: Db;

  beforeAll(async () => {
    t = await createTestDb();
    checker = await openPg(t.url as string);
    owner = await openPg(t.url as string);
    await t.asAdmin((q) => q('UPDATE invoice_mention_rules SET verified = true WHERE required'));
  });
  afterAll(async () => {
    await checker?.close();
    await owner?.close();
    await t?.db.close();
  });

  async function as(db: Db, c: InvoicingCo, role: 'owner' | 'checker', sql: string, params: unknown[] = []) {
    await db.exec('BEGIN');
    try {
      await db.query('SET LOCAL ROLE app_user');
      await db.query(`SELECT set_config('app.user_id', $1, true), set_config('app.company_id', $2, true), set_config('app.device_id', '', true)`, [c.co.userIds[role], c.co.companyId]);
      await db.query(sql, params);
      await db.exec('COMMIT');
      return 'ok';
    } catch (e) {
      await db.exec('ROLLBACK');
      return (e as Error).message;
    }
  }

  it('never deadlocks; a stale revision never goes live', async () => {
    for (let i = 0; i < ROUNDS; i++) {
      const c = await seedInvoicing(t, `Course ${i}`, { live: false });
      await t.asUser(c.as('owner'), (q) => q(`SELECT app.set_company_legal_details($1::jsonb)`, [JSON.stringify({ phone: `05220000${10 + i}` })]));
      const check = (await t.asAdmin((q) => q<{ id: string }>(`SELECT id::text FROM text_checks WHERE company_id = $1 AND subject_type = 'company_legal' AND status = 'waiting'`, [c.co.companyId])))[0]!.id;
      const [approve, save] = await Promise.all([
        as(checker, c, 'checker', 'SELECT app.decide_text_check($1, true)', [check]),
        as(owner, c, 'owner', 'SELECT app.set_company_legal_details($1::jsonb)', [JSON.stringify({ phone: `05229999${10 + i}` })]),
      ]);
      expect([approve, save].some((m) => /deadlock/i.test(m))).toBe(false);
      const row = (await t.asAdmin((q) => q<{ live: boolean; rev: number }>(
        `SELECT c.invoicing_live AS live, d.legal_rev AS rev FROM companies c JOIN company_legal_details d ON d.company_id = c.id WHERE c.id = $1`, [c.co.companyId])))[0]!;
      // Live is legitimate only through THIS round's check being approved while it was still current (under the
      // legal row lock). If the owner's save had won the race, the check would be 'superseded' and could not be
      // approved. A save that lands after the approval re-opens the check and blocks posting (existing rule): fine.
      const decided = (await t.asAdmin((q) => q<{ status: string }>(`SELECT status::text AS status FROM text_checks WHERE id = $1`, [check])))[0]!;
      if (row.live) expect(decided.status).toBe('approved');
      if (decided.status !== 'approved') expect(row.live).toBe(false);
    }
  });
});
