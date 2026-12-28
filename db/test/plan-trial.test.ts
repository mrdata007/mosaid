// 0060 (plan 4b verdict, Brief T, REVIEW STOP): the 7-day trial at the database level.
//   - a company that exists before 0060 becomes 'active'; a new one starts a trial ending
//     Casablanca-today + 7; a trial without an end date is refused (CHECK)
//   - app._casablanca_day uses the Casablanca zone, not UTC (a date when Morocco was UTC+1; tz-data note below)
//   - app._plan_access: read-only on the trial deadline, blocked on the grace deadline;
//     active always full; locked always blocked
//   - 1632: a trial that ends on or after app._trial_lock_from() is locked at its end, no read-only days
//   - app.plan_status: days_left 7 / 1 / 0 (end moved by the admin), access per state, dates for the
//     owner only, company wall (A expired, B untouched)
//   - no app role can update plan_state / trial_ends_on, read or write company_plan_events, or run
//     app.admin_set_plan
//   - app.admin_set_plan: trial -> active -> locked -> trial (--trial-days), one event each; bad input refused;
//     1577: a trial without days ends today + 7 (explicit days 1..365 unchanged)
import { copyFileSync, mkdtempSync, readdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { openPglite } from '../src/db.js';
import { migrate } from '../src/migrate.js';
import { seedCompany, type SeededCompany } from '../src/seed.js';
import { createTestDb, MIGRATIONS_DIR, type TestDb, type UserCtx } from '../src/testing.js';

let t: TestDb;
let A: SeededCompany;
let B: SeededCompany;

beforeAll(async () => {
  t = await createTestDb();
  A = await seedCompany(t, 'Essai A');
  B = await seedCompany(t, 'Essai B');
});
afterAll(async () => {
  await t.db.close();
});

const as = (c: SeededCompany, role: 'owner' | 'admin' | 'worker' = 'owner'): UserCtx => ({ userId: c.userIds[role], companyId: c.companyId });
const today = async () => (await t.asAdmin((q) => q<{ d: string }>(`SELECT app._casablanca_day(now())::text AS d`)))[0]!.d;
const setPlan = (c: SeededCompany, state: string, endOffsetDays: number | null) =>
  t.asAdmin((q) =>
    q(`UPDATE companies SET plan_state = $2::app.plan_state, trial_ends_on = CASE WHEN $3::int IS NULL THEN NULL ELSE app._casablanca_day(now()) + $3::int END WHERE id = $1`, [
      c.companyId,
      state,
      endOffsetDays,
    ]),
  );
type Status = { state: string; access: string; is_owner: boolean; trial_ends_on: string | null; days_left: number | null };
const status = async (c: SeededCompany, role: 'owner' | 'admin' | 'worker' = 'owner') =>
  (
    await t.asUser(as(c, role), (q) =>
      q<Status>('SELECT state, access, is_owner, trial_ends_on::text AS trial_ends_on, days_left FROM app.plan_status()'),
    )
  )[0]!;
const plan = async (c: SeededCompany) =>
  (await t.asAdmin((q) => q<{ s: string; e: string | null }>('SELECT plan_state::text AS s, trial_ends_on::text AS e FROM companies WHERE id = $1', [c.companyId])))[0]!;

describe('0060 data', () => {
  it('a new company starts a trial that ends Casablanca-today + 7', async () => {
    const d = await today();
    const end = (await t.asAdmin((q) => q<{ e: string }>(`SELECT ($1::date + 7)::text AS e`, [d])))[0]!.e;
    expect(await plan(A)).toEqual({ s: 'trial', e: end });
    const s = await status(A);
    expect(s).toEqual({ state: 'trial', access: 'full', is_owner: true, trial_ends_on: end, days_left: 7 });
  });

  it('a trial without an end date is refused (CHECK); active / locked may have none', async () => {
    await expect(t.asAdmin((q) => q(`UPDATE companies SET trial_ends_on = NULL WHERE id = $1`, [A.companyId]))).rejects.toThrow(/companies_trial_has_end/);
    const C = await seedCompany(t, 'Essai C');
    await t.asAdmin((q) => q(`UPDATE companies SET plan_state = 'active', trial_ends_on = NULL WHERE id = $1`, [C.companyId]));
    expect(await plan(C)).toEqual({ s: 'active', e: null });
  });

  // Depends on the server's tz data: Africa/Casablanca was UTC+1 in July 2026 in every release; the
  // move to UTC+0 on 2026-09-20 is only in recent tz data, so no date after it is asserted here.
  it('the Casablanca day, not the UTC day: 2026-07-01 23:30 UTC (Morocco then UTC+1) -> 2026-07-02', async () => {
    const r = await t.asAdmin((q) => q<{ a: string }>(`SELECT app._casablanca_day('2026-07-01 23:30:00+00')::text AS a`));
    expect(r[0]).toEqual({ a: '2026-07-02' });
  });

  it('a company that exists before 0060 becomes active; one made after starts a trial (PGlite, part-way migration)', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'db-0060-'));
    for (const f of readdirSync(MIGRATIONS_DIR)) if (/^\d{4}_.*\.sql$/.test(f) && f < '0060') copyFileSync(join(MIGRATIONS_DIR, f), join(dir, f));
    const db = await openPglite();
    try {
      await migrate(db, dir);
      const old = (await db.query<{ id: string }>(`INSERT INTO companies (name) VALUES ('Ancienne') RETURNING id::text AS id`))[0]!.id;
      copyFileSync(join(MIGRATIONS_DIR, '0060_plan_and_trial.sql'), join(dir, '0060_plan_and_trial.sql'));
      expect(await migrate(db, dir)).toEqual(['0060']);
      const fresh = (await db.query<{ id: string }>(`INSERT INTO companies (name) VALUES ('Nouvelle') RETURNING id::text AS id`))[0]!.id;
      const rows = await db.query<{ id: string; s: string; e: boolean }>(
        `SELECT id::text AS id, plan_state::text AS s, trial_ends_on = app._casablanca_day(now()) + 30 AS e FROM companies WHERE id IN ($1, $2)`,
        [old, fresh],
      );
      expect(rows.find((r) => r.id === old)).toMatchObject({ s: 'active' });
      expect(rows.find((r) => r.id === fresh)).toEqual({ id: fresh, s: 'trial', e: true });
    } finally {
      await db.close();
    }
  });
});

describe('0060 access rule', () => {
  it('_plan_access: the trial deadline starts read-only and the grace deadline blocks access', async () => {
    const r = await t.asAdmin((q) =>
      q<Record<string, string>>(
        `SELECT app._plan_access('trial', '2026-12-18', '2026-12-18', NULL) AS last,
                app._plan_access('trial', '2026-12-18', '2026-11-18', NULL) AS first,
                app._plan_access('trial', '2026-12-18', '2026-12-19', NULL) AS next,
                app._plan_access('trial', '2026-12-18', '2027-01-17', NULL) AS plus30,
                app._plan_access('trial', '2026-12-18', '2027-01-18', NULL) AS plus31,
                app._plan_access('active', NULL, '2099-01-01', NULL) AS active,
                app._plan_access('active', '2000-01-01', '2099-01-01', NULL) AS active_old,
                app._plan_access('locked', '2099-01-01', '2026-01-01', NULL) AS locked,
                app._plan_access('trial', NULL, '2026-01-01', NULL) AS trial_no_end`,
      ),
    );
    expect(r[0]).toEqual({
      last: 'read_only',
      first: 'full',
      next: 'read_only',
      plus30: 'blocked',
      plus31: 'blocked',
      active: 'full',
      active_old: 'full',
      locked: 'blocked',
      trial_no_end: 'blocked',
    });
  });

  it('plan_status: days_left 30 / 1 / 0 and access as the end moves; read_only and blocked after; dates hidden from non-owners', async () => {
    const C = await seedCompany(t, 'Essai D');
    for (const [off, days, access] of [
      [30, 30, 'full'],
      [1, 1, 'full'],
      [0, 0, 'read_only'],
      [-1, -1, 'read_only'],
      [-30, -30, 'blocked'],
      [-31, -31, 'blocked'],
    ] as const) {
      await setPlan(C, 'trial', off);
      const s = await status(C);
      expect([off, s.days_left, s.access]).toEqual([off, days, access]);
      for (const role of ['admin', 'worker'] as const) {
        expect([off, role, await status(C, role)]).toEqual([off, role, { state: 'trial', access, is_owner: false, trial_ends_on: null, days_left: null }]);
      }
    }
    await setPlan(C, 'active', -400);
    expect(await status(C)).toMatchObject({ state: 'active', access: 'full', days_left: null });
    await setPlan(C, 'locked', 400);
    expect(await status(C)).toMatchObject({ state: 'locked', access: 'blocked', days_left: null });
    expect((await status(C, 'worker')).access).toBe('blocked');
  });

  it('1632: the migration fixes the date at Casablanca-today + 8: a sign-up of today keeps the old rule, one of tomorrow is locked at its end', async () => {
    const r = await t.asAdmin((q) =>
      q<{ gap: number; today_ends: boolean; tomorrow_ends: boolean }>(
        `SELECT app._trial_lock_from() - app._casablanca_day(now()) AS gap,
                app._trial_locks_at_end(app._casablanca_day(now()) + 7) AS today_ends, app._trial_locks_at_end(app._casablanca_day(now()) + 8) AS tomorrow_ends`,
      ),
    );
    expect(r[0]).toEqual({ gap: 8, today_ends: false, tomorrow_ends: true });
  });

  it('1632: a new trial is full to its last day, then blocked at once; a paying company keeps its grace and read-only days', async () => {
    const r = await t.asAdmin((q) =>
      q<{ n: number; trial: string; paid: string; status: string }>(
        `SELECT n, app._plan_access('trial', d, d + n, NULL) AS trial, app._plan_access('active', d, d + n, d) AS paid,
                app._subscription_phase('trial', d, d + n, NULL, NULL, false) AS status
           FROM (SELECT app._trial_lock_from() AS d) x, unnest(ARRAY[-7, -1, 0, 1, 29, 30, 31]) AS n ORDER BY n`,
      ),
    );
    expect(r.map((x) => [x.n, x.trial, x.paid])).toEqual([
      [-7, 'full', 'full'],
      [-1, 'full', 'full'],
      [0, 'blocked', 'full'],
      [1, 'blocked', 'read_only'],
      [29, 'blocked', 'read_only'],
      [30, 'blocked', 'read_only'],
      [31, 'blocked', 'blocked'],
    ]);
  });

  it('1632: plan_status of a real company under the new rule: day 7 locked, data kept, a payment opens it again', async () => {
    const C = await seedCompany(t, 'Essai 1632');
    const lockFrom = (day: string) =>
      t.asAdmin((q) => q(`CREATE OR REPLACE FUNCTION app._trial_lock_from() RETURNS date LANGUAGE sql IMMUTABLE SET search_path = pg_catalog AS $$ SELECT '${day}'::date $$`));
    const before = (await t.asAdmin((q) => q<{ d: string }>(`SELECT app._trial_lock_from()::text AS d`)))[0]!.d;
    await lockFrom('2000-01-01');
    try {
      await setPlan(C, 'trial', 1);
      expect(await status(C)).toMatchObject({ access: 'full', days_left: 1 });
      await setPlan(C, 'trial', 0);
      expect(await status(C)).toMatchObject({ access: 'blocked', days_left: 0 });
      expect((await status(C, 'worker')).access).toBe('blocked');
      expect((await t.asAdmin((q) => q<{ n: number }>(`SELECT count(*)::int AS n FROM memberships WHERE company_id = $1`, [C.companyId])))[0]!.n).toBeGreaterThan(0);
      await setPlan(C, 'active', null);
      expect((await status(C)).access).toBe('full');
    } finally {
      await lockFrom(before);
    }
  });

  it('company wall: A expired, B untouched', async () => {
    await setPlan(A, 'trial', -40);
    try {
      expect((await status(A)).access).toBe('blocked');
      expect((await status(B)).access).toBe('full');
      expect((await status(B, 'worker')).access).toBe('full');
    } finally {
      await setPlan(A, 'trial', 30);
    }
  });

  it('no context -> not_member', async () => {
    await expect(t.asUser({ userId: A.userIds.owner, companyId: B.companyId }, (q) => q('SELECT * FROM app.plan_status()'))).rejects.toThrow('not_member');
  });
});

describe('0060 no app role moves the plan', () => {
  it('app_user (owner): no UPDATE of plan_state / trial_ends_on, no read of them, no access to company_plan_events, no admin_set_plan', async () => {
    const o = as(A);
    const tries = [
      [`UPDATE companies SET plan_state = 'active' WHERE id = app.current_company_id()`, /permission denied/],
      [`UPDATE companies SET trial_ends_on = '2099-01-01' WHERE id = app.current_company_id()`, /permission denied/],
      [`SELECT plan_state FROM companies`, /permission denied/],
      [`SELECT trial_ends_on FROM companies`, /permission denied/],
      [`INSERT INTO company_plan_events (company_id, from_state, to_state) VALUES (app.current_company_id(), 'trial', 'active')`, /permission denied/],
      [`SELECT * FROM company_plan_events`, /permission denied/],
      [`SELECT app.admin_set_plan(app.current_company_id(), 'active', NULL, NULL)`, /permission denied/],
      [`SELECT app._plan_access('active', NULL, current_date, NULL)`, /permission denied/],
      [`SELECT paid_until FROM companies`, /permission denied/],
      [`SELECT grace_until FROM companies`, /permission denied/],
    ] as const;
    for (const [sql, err] of tries) {
      await expect(t.asUser(o, (q) => q(sql)), sql).rejects.toThrow(err);
    }
    expect((await plan(A)).s).toBe('trial');
    expect((await t.asAdmin((q) => q<{ n: number }>('SELECT count(*)::int AS n FROM company_plan_events WHERE company_id = $1', [A.companyId])))[0]!.n).toBe(0);
  });
});

describe('0060 app.admin_set_plan (admin login)', () => {
  const run = (c: SeededCompany, state: string, days: number | null = null, note: string | null = null) =>
    t.asAdmin((q) => q<{ e: string | null }>('SELECT app.admin_set_plan($1, $2, $3, $4)::text AS e', [c.companyId, state, days, note]));
  it('trial -> active -> locked -> trial (--trial-days 10): one event row each, end kept for active / locked, reset for trial', async () => {
    const C = await seedCompany(t, 'Essai E');
    const start = (await plan(C)).e;
    expect((await run(C, 'active', null, 'payé'))[0]!.e).toBe(start);
    expect(await plan(C)).toEqual({ s: 'active', e: start });
    await run(C, 'locked');
    expect(await plan(C)).toEqual({ s: 'locked', e: start });
    const end = (await run(C, 'trial', 10, 'prolongé'))[0]!.e;
    const want = (await t.asAdmin((q) => q<{ e: string }>(`SELECT (app._casablanca_day(now()) + 10)::text AS e`)))[0]!.e;
    expect(end).toBe(want);
    expect(await plan(C)).toEqual({ s: 'trial', e: want });
    const ev = await t.asAdmin((q) =>
      q<{ f: string; t: string; e: string | null; n: string | null }>(
        'SELECT from_state::text AS f, to_state::text AS t, trial_ends_on::text AS e, note AS n FROM company_plan_events WHERE company_id = $1 ORDER BY at, id',
        [C.companyId],
      ),
    );
    expect(ev.map((r) => [r.f, r.t])).toEqual(
      expect.arrayContaining([
        ['trial', 'active'],
        ['active', 'locked'],
        ['locked', 'trial'],
      ]),
    );
    expect(ev).toHaveLength(3);
    expect(ev.find((r) => r.t === 'active')!.n).toBe('payé');
    expect(ev.find((r) => r.t === 'trial')).toMatchObject({ e: want, n: 'prolongé' });
  });

  it('1577: trial without days -> today + 7 (was 30); explicit 30 -> today + 30; the column default of a new company stays + 7', async () => {
    const C = await seedCompany(t, 'Essai défaut 7');
    const d = await today();
    const at = async (n: number) => (await t.asAdmin((q) => q<{ e: string }>(`SELECT ($1::date + $2::int)::text AS e`, [d, n])))[0]!.e;
    await run(C, 'active');
    expect((await run(C, 'trial', null, 'relance sans jours'))[0]!.e).toBe(await at(7));
    expect(await plan(C)).toEqual({ s: 'trial', e: await at(7) });
    expect((await run(C, 'trial', 30, 'pilote'))[0]!.e).toBe(await at(30));
    expect(await plan(C)).toEqual({ s: 'trial', e: await at(30) });
    const D = await seedCompany(t, 'Essai nouvelle 7');
    expect(await plan(D)).toEqual({ s: 'trial', e: await at(7) });
    const def = await t.asAdmin((q) =>
      q<{ d: string }>(`SELECT column_default AS d FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'companies' AND column_name = 'trial_ends_on'`),
    );
    expect(def[0]!.d).toMatch(/\+ 7\b/);
  });

  it('1577 changes no existing company: outside the function body there is no UPDATE / INSERT / DELETE (no backfill)', () => {
    const sql = readFileSync(join(MIGRATIONS_DIR, '1577_admin_trial_default_7.sql'), 'utf8');
    const outside = sql.replace(/\$\$[\s\S]*?\$\$/g, '').replace(/--.*$/gm, '');
    expect(outside).not.toMatch(/\b(UPDATE|INSERT|DELETE|ALTER\s+TABLE)\b/i);
    const body = sql.match(/\$\$([\s\S]*?)\$\$/)?.[1] ?? '';
    expect([...body.matchAll(/coalesce\(p_trial_days, (\d+)\)/g)].map((m) => m[1])).toEqual(['7']);
  });

  it('bad state, days with active, days out of 1..365, unknown company -> refused, nothing written', async () => {
    const C = await seedCompany(t, 'Essai F');
    await expect(run(C, 'gold')).rejects.toThrow('invalid_input');
    await expect(run(C, 'active', 5)).rejects.toThrow('invalid_input');
    await expect(run(C, 'trial', 0)).rejects.toThrow('invalid_input');
    await expect(run(C, 'trial', 366)).rejects.toThrow('invalid_input');
    await expect(
      t.asAdmin((q) => q('SELECT app.admin_set_plan(gen_random_uuid(), $1, NULL, NULL)', ['active'])),
    ).rejects.toThrow('not_found');
    expect((await plan(C)).s).toBe('trial');
    expect((await t.asAdmin((q) => q<{ n: number }>('SELECT count(*)::int AS n FROM company_plan_events WHERE company_id = $1', [C.companyId])))[0]!.n).toBe(0);
  });
});
