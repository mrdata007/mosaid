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
    await t.asAdmin(async (q) => {
      for (const [idx, uid] of [A.userIds.owner, A.userIds.office, A.userIds.admin].entries()) {
        await q(
          `INSERT INTO auth.credentials (user_id, phone_e164, pin_hash, pin_salt, pin_set_at, email, email_verified_at)
           VALUES ($1, $2, 'scrypt$h', 's', now(), 'n-' || md5(random()::text) || '@example.test', now())
           ON CONFLICT (user_id) DO UPDATE SET email = coalesce(auth.credentials.email, EXCLUDED.email), email_verified_at = now(), pin_hash = 'scrypt$h', pin_salt = 's', pin_set_at = now()`,
          [uid, `+21269200000${idx + 1}`],
        );
      }
    });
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
      q<{ id: string }>('SELECT app.request_owner_transfer($1, $2)::text AS id', [A.userIds.office, A.roleIds.office]),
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

    // Restore original owner if confirm won the race so subsequent tests start cleanly.
    const [afterOwner] = await t.asAdmin((q) =>
      q<{ user_id: string }>('SELECT m.user_id::text FROM public.memberships m JOIN public.company_roles r ON r.id = m.role_id WHERE m.company_id = $1 AND r.is_owner', [A.companyId]),
    );
    if (afterOwner!.user_id !== A.userIds.owner) {
      const [rev] = await t.asUser({ userId: afterOwner!.user_id, companyId: A.companyId }, (q) =>
        q<{ id: string }>('SELECT app.request_owner_transfer($1, $2)::text AS id', [A.userIds.owner, A.roleIds.office]),
      );
      await t.asUser({ userId: A.userIds.owner, companyId: A.companyId }, (q) => q('SELECT app.confirm_owner_transfer($1)', [rev!.id]));
    }
  });

  it('concurrent confirm vs set_member_role, set_member_active, and create_member keep exactly 1 owner', async () => {
    const [c1, c2] = conns as [Db, Db];

    // Case 1: confirm_owner_transfer vs set_member_role(office, worker) by owner
    const [req1] = await t.asUser({ userId: A.userIds.owner, companyId: A.companyId }, (q) =>
      q<{ id: string }>('SELECT app.request_owner_transfer($1, $2)::text AS id', [A.userIds.office, A.roleIds.office]),
    );
    await c1.exec('BEGIN');
    await c1.exec('SET LOCAL ROLE app_user');
    await c1.query(`SELECT set_config('app.user_id', $1, true), set_config('app.company_id', $2, true)`, [A.userIds.office, A.companyId]);
    await c2.exec('BEGIN');
    await c2.exec('SET LOCAL ROLE app_user');
    await c2.query(`SELECT set_config('app.user_id', $1, true), set_config('app.company_id', $2, true)`, [A.userIds.owner, A.companyId]);

    const roleRace = await Promise.allSettled([
      c1.query('SELECT app.confirm_owner_transfer($1)', [req1!.id]).then(() => c1.exec('COMMIT')),
      c2.query('SELECT app.set_member_role($1, $2)', [A.userIds.office, A.roleIds.worker]).then(() => c2.exec('COMMIT')),
    ]);
    await Promise.all(conns.map((c) => c.exec('ROLLBACK').catch(() => {})));
    expect(roleRace.some((r) => r.status === 'fulfilled')).toBe(true);
    expect(roleRace.filter((r) => r.status === 'rejected')).toHaveLength(1);

    // Ensure original owner holds ownership before next race
    const isOffOwner = await t.asUser({ userId: A.userIds.office, companyId: A.companyId }, (q) => q<{ o: boolean }>('SELECT app.is_owner() AS o'));
    if (isOffOwner[0]?.o) {
      const [rev] = await t.asUser({ userId: A.userIds.office, companyId: A.companyId }, (q) =>
        q<{ id: string }>('SELECT app.request_owner_transfer($1, $2)::text AS id', [A.userIds.owner, A.roleIds.office]),
      );
      await t.asUser({ userId: A.userIds.owner, companyId: A.companyId }, (q) => q('SELECT app.confirm_owner_transfer($1)', [rev!.id]));
    } else {
      await t.asUser({ userId: A.userIds.owner, companyId: A.companyId }, (q) => q('SELECT app.cancel_owner_transfer($1)', [req1!.id]));
      await t.asUser({ userId: A.userIds.owner, companyId: A.companyId }, (q) => q('SELECT app.set_member_role($1, $2)', [A.userIds.office, A.roleIds.office]));
    }

    // Case 2: confirm_owner_transfer vs set_member_active(office, false) by owner
    const [req2] = await t.asUser({ userId: A.userIds.owner, companyId: A.companyId }, (q) =>
      q<{ id: string }>('SELECT app.request_owner_transfer($1, $2)::text AS id', [A.userIds.office, A.roleIds.office]),
    );
    await c1.exec('BEGIN');
    await c1.exec('SET LOCAL ROLE app_user');
    await c1.query(`SELECT set_config('app.user_id', $1, true), set_config('app.company_id', $2, true)`, [A.userIds.office, A.companyId]);
    await c2.exec('BEGIN');
    await c2.exec('SET LOCAL ROLE app_user');
    await c2.query(`SELECT set_config('app.user_id', $1, true), set_config('app.company_id', $2, true)`, [A.userIds.owner, A.companyId]);

    const activeRace = await Promise.allSettled([
      c1.query('SELECT app.confirm_owner_transfer($1)', [req2!.id]).then(() => c1.exec('COMMIT')),
      c2.query('SELECT app.set_member_active($1, false)', [A.userIds.office]).then(() => c2.exec('COMMIT')),
    ]);
    await Promise.all(conns.map((c) => c.exec('ROLLBACK').catch(() => {})));
    expect(activeRace.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(activeRace.filter((r) => r.status === 'rejected')).toHaveLength(1);

    // Case 3: confirm_owner_transfer vs create_member(..., owner_role) -> create_member always rejected, 1 owner
    const [nowOwner] = await t.asAdmin((q) =>
      q<{ user_id: string }>('SELECT user_id::text FROM public.memberships m JOIN public.company_roles r ON r.id = m.role_id WHERE m.company_id = $1 AND r.is_owner', [A.companyId]),
    );
    if (nowOwner!.user_id !== A.userIds.owner) {
      const [rev2] = await t.asUser({ userId: nowOwner!.user_id, companyId: A.companyId }, (q) =>
        q<{ id: string }>('SELECT app.request_owner_transfer($1, $2)::text AS id', [A.userIds.owner, A.roleIds.office]),
      );
      await t.asUser({ userId: A.userIds.owner, companyId: A.companyId }, (q) => q('SELECT app.confirm_owner_transfer($1)', [rev2!.id]));
    }
    const [req3] = await t.asUser({ userId: A.userIds.owner, companyId: A.companyId }, (q) =>
      q<{ id: string }>('SELECT app.request_owner_transfer($1, $2)::text AS id', [A.userIds.admin, A.roleIds.office]),
    );
    await c1.exec('BEGIN');
    await c1.exec('SET LOCAL ROLE app_user');
    await c1.query(`SELECT set_config('app.user_id', $1, true), set_config('app.company_id', $2, true)`, [A.userIds.admin, A.companyId]);
    await c2.exec('BEGIN');
    await c2.exec('SET LOCAL ROLE app_user');
    await c2.query(`SELECT set_config('app.user_id', $1, true), set_config('app.company_id', $2, true)`, [A.userIds.owner, A.companyId]);

    const createRace = await Promise.allSettled([
      c1.query('SELECT app.confirm_owner_transfer($1)', [req3!.id]).then(() => c1.exec('COMMIT')),
      c2.query(`SELECT app.create_member('Race New', '+212699000111', $1, NULL)`, [A.roleIds.owner]).then(() => c2.exec('COMMIT')),
    ]);
    await Promise.all(conns.map((c) => c.exec('ROLLBACK').catch(() => {})));
    expect(createRace[0]!.status).toBe('fulfilled');
    expect(createRace[1]!.status).toBe('rejected');
    expect(String((createRace[1] as PromiseRejectedResult).reason)).toMatch(/owner_role_not_assignable|forbidden_role/);

    const [cnt] = await t.asAdmin((q) =>
      q<{ c: number }>('SELECT count(*)::int AS c FROM public.memberships m JOIN public.company_roles r ON r.id = m.role_id WHERE m.company_id = $1 AND m.active AND r.is_owner', [A.companyId]),
    );
    expect(cnt?.c).toBe(1);

    // Restore original owner so the subsequent voice-language test runs against the owner membership.
    const [endOwner] = await t.asAdmin((q) =>
      q<{ user_id: string }>('SELECT m.user_id::text FROM public.memberships m JOIN public.company_roles r ON r.id = m.role_id WHERE m.company_id = $1 AND r.is_owner', [A.companyId]),
    );
    if (endOwner!.user_id !== A.userIds.owner) {
      const [rev3] = await t.asUser({ userId: endOwner!.user_id, companyId: A.companyId }, (q) =>
        q<{ id: string }>('SELECT app.request_owner_transfer($1, $2)::text AS id', [A.userIds.owner, A.roleIds.admin]),
      );
      await t.asUser({ userId: A.userIds.owner, companyId: A.companyId }, (q) => q('SELECT app.confirm_owner_transfer($1)', [rev3!.id]));
    }
  });

  it('set_my_voice_language on owner membership does not lock public.companies FOR UPDATE while role_id swap does', async () => {
    const [holder, caller] = conns as [Db, Db];
    // Holder takes FOR NO KEY UPDATE on public.companies (conflicts with FOR UPDATE, not with FK FOR KEY SHARE)
    await holder.exec('BEGIN');
    await holder.query('UPDATE public.companies SET name = name WHERE id = $1', [A.companyId]);

    await caller.exec('BEGIN');
    await caller.exec('SET LOCAL ROLE app_user');
    await caller.query(`SELECT set_config('app.user_id', $1, true), set_config('app.company_id', $2, true)`, [A.userIds.owner, A.companyId]);
    await caller.exec("SET LOCAL lock_timeout = '300ms'");
    await caller.query("SELECT app.set_my_voice_language('ary')");
    await caller.exec('COMMIT');

    // Now test that an actual role_id swap DOES attempt FOR UPDATE on public.companies and hits lock_timeout
    await caller.exec('BEGIN');
    await caller.exec("SET LOCAL lock_timeout = '150ms'");
    await expect(
      caller.query(
        `UPDATE public.memberships
            SET role_id = CASE WHEN user_id = $2 THEN $3::uuid ELSE $4::uuid END
          WHERE company_id = $1 AND user_id IN ($2, $5)`,
        [A.companyId, A.userIds.office, A.roleIds.owner, A.roleIds.office, A.userIds.owner],
      ),
    ).rejects.toThrow(/lock timeout/i);
    await caller.exec('ROLLBACK');
    await holder.exec('ROLLBACK');
  });
});
