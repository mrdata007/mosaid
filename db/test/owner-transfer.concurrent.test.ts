// 1085 + 1086, PG 16 ONLY (real parallel transactions; PGlite has one connection):
//   - Two concurrent request_owner_transfer calls by the owner: at most one succeeds (the other hits owner_transfer_pending)
//   - Two concurrent direct INSERT/UPDATE owner assignments: both blocked by memberships_single_owner trigger, owner count stays 1
//   - Concurrent confirm + cancel on the same pending transfer: exactly one wins, owner count stays 1 at every instant
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { openPg, type Db } from '../src/db.js';
import { seedCompany, type SeededCompany } from '../src/seed.js';
import { createTestDb, type TestDb } from '../src/testing.js';

const url = process.env.TEST_DATABASE_URL;

describe.skipIf(!url)('owner transfer and single-owner trigger under parallel callers (real Postgres)', () => {
  let t: TestDb;
  let A: SeededCompany;
  const conns: Db[] = [];

  beforeAll(async () => {
    t = await createTestDb();
    A = await seedCompany(t, 'Concurrent Owner Transfer Co');
    conns.push(await openPg(t.url as string), await openPg(t.url as string));
  }, 240_000);

  afterAll(async () => {
    await Promise.all(conns.map((c) => c.close()));
    await t?.db.close();
  });

  it('concurrent request_owner_transfer calls allow only one pending request', async () => {
    await Promise.all(
      conns.map(async (c) => {
        await c.exec('BEGIN');
        await c.exec('SET LOCAL ROLE app_user');
        await c.query(`SELECT set_config('app.user_id', $1, true), set_config('app.company_id', $2, true)`, [A.userIds.owner, A.companyId]);
      }),
    );

    const targets = [A.userIds.office, A.userIds.admin];
    const results = await Promise.allSettled(
      conns.map(async (c, i) => {
        await c.query('SELECT * FROM app.request_owner_transfer($1, $2)', [targets[i], A.roleIds.office]);
        await c.exec('COMMIT');
        return 'ok';
      }),
    );
    await Promise.all(conns.map((c) => c.exec('ROLLBACK').catch(() => {})));

    const okCount = results.filter((r) => r.status === 'fulfilled').length;
    const rejReasons = results.filter((r): r is PromiseRejectedResult => r.status === 'rejected').map((r) => String(r.reason));
    expect(okCount).toBe(1);
    expect(rejReasons).toHaveLength(1);
    expect(rejReasons[0]).toMatch(/owner_transfer_pending|duplicate key/);

    // Clean up pending request for next test
    await t.asUser({ userId: A.userIds.owner, companyId: A.companyId }, async (q) => {
      const [row] = await q<{ id: string }>('SELECT id::text AS id FROM app.get_owner_transfer()');
      if (row) await q('SELECT app.cancel_owner_transfer($1)', [row.id]);
    });
  });

  it('concurrent direct owner inserts cannot create a second owner', async () => {
    const users = await t.asAdmin(async (q) => {
      const [u1] = await q<{ id: string }>(`INSERT INTO public.users (display_name) VALUES ('Race1') RETURNING id::text AS id`);
      const [u2] = await q<{ id: string }>(`INSERT INTO public.users (display_name) VALUES ('Race2') RETURNING id::text AS id`);
      return [u1!.id, u2!.id];
    });

    await Promise.all(conns.map((c) => c.exec('BEGIN')));
    const results = await Promise.allSettled(
      conns.map(async (c, i) => {
        await c.query('INSERT INTO public.memberships (company_id, user_id, role_id) VALUES ($1, $2, $3)', [
          A.companyId,
          users[i],
          A.roleIds.owner,
        ]);
        await c.exec('COMMIT');
      }),
    );
    await Promise.all(conns.map((c) => c.exec('ROLLBACK').catch(() => {})));

    expect(results.filter((r) => r.status === 'rejected')).toHaveLength(2);
    const [cnt] = await t.asAdmin((q) =>
      q<{ c: number }>('SELECT count(*)::int AS c FROM public.memberships m JOIN public.company_roles r ON r.id = m.role_id WHERE m.company_id = $1 AND m.active AND r.is_owner', [A.companyId]),
    );
    expect(cnt?.c).toBe(1);
  });

  it('concurrent confirm and cancel serialize cleanly with 1 owner at all times', async () => {
    const [req] = await t.asUser({ userId: A.userIds.owner, companyId: A.companyId }, (q) =>
      q<{ id: string }>('SELECT id::text AS id FROM app.request_owner_transfer($1, $2)', [A.userIds.office, A.roleIds.office]),
    );

    const [confirmConn, cancelConn] = conns as [Db, Db];
    await confirmConn.exec('BEGIN');
    await confirmConn.exec('SET LOCAL ROLE app_user');
    await confirmConn.query(`SELECT set_config('app.user_id', $1, true), set_config('app.company_id', $2, true)`, [A.userIds.office, A.companyId]);

    await cancelConn.exec('BEGIN');
    await cancelConn.exec('SET LOCAL ROLE app_user');
    await cancelConn.query(`SELECT set_config('app.user_id', $1, true), set_config('app.company_id', $2, true)`, [A.userIds.owner, A.companyId]);

    const res = await Promise.allSettled([
      confirmConn.query('SELECT app.confirm_owner_transfer($1)', [req!.id]).then(() => confirmConn.exec('COMMIT')),
      cancelConn.query('SELECT app.cancel_owner_transfer($1)', [req!.id]).then(() => cancelConn.exec('COMMIT')),
    ]);
    await Promise.all(conns.map((c) => c.exec('ROLLBACK').catch(() => {})));

    expect(res.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(res.filter((r) => r.status === 'rejected')).toHaveLength(1);

    const [cnt] = await t.asAdmin((q) =>
      q<{ c: number }>('SELECT count(*)::int AS c FROM public.memberships m JOIN public.company_roles r ON r.id = m.role_id WHERE m.company_id = $1 AND m.active AND r.is_owner', [A.companyId]),
    );
    expect(cnt?.c).toBe(1);
  });
});
