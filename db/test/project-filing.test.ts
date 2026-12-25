import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { openPg } from '../src/db.js';
import { seedCatalog, seedCompany, seedProduction, type Role, type SeededCompany } from '../src/seed.js';
import { createTestDb, type TestDb, type UserCtx } from '../src/testing.js';

let t: TestDb;
let company: SeededCompany;
let other: SeededCompany;
let employee: string;
let catalog: Awaited<ReturnType<typeof seedCatalog>>;

const as = (co: SeededCompany, role: Role = 'owner'): UserCtx => ({ companyId: co.companyId, userId: co.userIds[role] });
const create = async () => (await t.asUser(as(company), q => q<{ id: string }>(
  `SELECT app.project_create_once($1, 'TEST projet', 'placeholder:web', '{}'::jsonb)::text AS id`, [randomUUID()],
)))[0]!.id;
const file = (id: string, action: string, version = 0, ctx = as(company), event = randomUUID()) =>
  t.asUser(ctx, q => q<{ id: string }>('SELECT app.project_file_once($1,$2,$3,$4)::text AS id', [event, id, version, action]));
const read = async (id: string) => (await t.asUser(as(company), q => q<{ status: string; filing_state: string; filing_version: number }>(
  'SELECT status, filing_state, filing_version FROM public.projects WHERE id = $1', [id],
)))[0];

beforeAll(async () => {
  t = await createTestDb();
  company = await seedCompany(t, 'TEST project filing');
  other = await seedCompany(t, 'TEST other company');
  catalog = await seedCatalog(t, company.companyId);
  employee = (await seedProduction(t, company.companyId)).e2;
});
afterAll(async () => { await t?.db.close(); });

it('archives and restores without changing business status, records the operator once on replay and rejects stale writes', async () => {
  const id = await create();
  const ev = randomUUID();
  await file(id, 'archive', 0, as(company), ev);
  expect(await file(id, 'archive', 0, as(company), ev)).toEqual([{ id }]);
  await expect(file(id, 'restore', 0, as(company), ev)).rejects.toThrow(/invalid_event/);
  await expect(file(id, 'restore')).rejects.toThrow(/value_changed/);
  expect(await read(id)).toEqual({ status: 'draft', filing_state: 'archived', filing_version: 1 });
  const audit = await t.asAdmin(q => q(
    `SELECT user_id::text, old_row->>'filing_state' AS prior, new_row->>'filing_state' AS current_state
       FROM public.audit_log WHERE company_id=$1 AND table_name='projects' AND row_id=$2 AND action='update'
       AND new_row->>'filing_state'='archived'`, [company.companyId, id],
  ));
  expect(audit).toEqual([{ user_id: company.userIds.owner, prior: 'active', current_state: 'archived' }]);
  await file(id, 'restore', 1);
  expect(await read(id)).toEqual({ status: 'draft', filing_state: 'active', filing_version: 2 });
});

it('soft removal of an empty draft retains its number and allows restoration', async () => {
  const id = await create();
  await file(id, 'remove');
  expect(await read(id)).toEqual({ status: 'draft', filing_state: 'removed', filing_version: 1 });
  await expect(file(id, 'archive', 1)).rejects.toThrow(/invalid_transition/);
  await file(id, 'restore', 1);
  expect((await read(id))?.filing_state).toBe('active');
});

it('rejects foreign projects, missing rights and invalid actions without changing a project', async () => {
  const id = await create();
  await expect(file(id, 'remove', 0, as(other))).rejects.toThrow(/not_found/);
  await expect(file(id, 'archive', 0, as(company, 'worker'))).rejects.toThrow(/forbidden_role/);
  await expect(file(id, 'purge')).rejects.toThrow(/invalid_event/);
  await expect(file(id, 'restore')).rejects.toThrow(/invalid_transition/);
  expect((await read(id))?.filing_version).toBe(0);
});

it('blocks removal even when the only work evidence is a draft timesheet', async () => {
  const id = await create();
  await t.asUser(as(company), q => q(
    `SELECT app.timesheet_log_once($1,$2,$3,NULL,'2026-03-05'::date,60,'TEST')`, [randomUUID(), employee, id],
  ));
  await expect(file(id, 'remove')).rejects.toThrow(/document_linked/);
  expect((await read(id))?.filing_state).toBe('active');
});

it('retains a draft with a posted stock movement and leaves that movement intact when archived', async () => {
  const id = await create();
  await t.asUser(as(company), q => q(
    `SELECT app.post_stock_movement_once(NULL, $1,$2,NULL,'receipt',10,120000,'test',NULL, p_project_id => $3)`,
    [catalog.wood, catalog.warehouse, id],
  ));
  await expect(file(id, 'remove')).rejects.toThrow(/document_linked/);
  await file(id, 'archive');
  const rows = await t.asAdmin(q => q(
    'SELECT id FROM public.stock_movements WHERE company_id=$1 AND project_id=$2', [company.companyId, id],
  ));
  expect(rows).toHaveLength(1);
  expect(await read(id)).toEqual({ status: 'draft', filing_state: 'archived', filing_version: 1 });
});

it('refuses removal after closing or cancellation and retains the lifecycle', async () => {
  const closed = await create();
  await t.asUser(as(company), q => q('SELECT app.accept_project($1,500000)', [closed]));
  await t.asUser(as(company), q => q('SELECT app.close_project($1)', [closed]));
  await expect(file(closed, 'remove')).rejects.toThrow(/invalid_transition/);
  const cancelled = await create();
  await t.asUser(as(company), q => q("SELECT app.cancel_project($1,'TEST annulation')", [cancelled]));
  await expect(file(cancelled, 'remove')).rejects.toThrow(/invalid_transition/);
  expect((await read(closed))?.status).toBe('closed');
  expect((await read(cancelled))?.status).toBe('cancelled');
});

it('allows exactly one filing change for two operators acting on the same version', async () => {
  const id = await create();
  // The embedded engine has one connection. Replay the competing request with
  // its original version there, and race two real transactions on PostgreSQL.
  const compete = async () => {
    if (!t.url) return [...await Promise.allSettled([file(id, 'remove')]), ...await Promise.allSettled([file(id, 'archive')])];
    const second = await openPg(t.url);
    try {
      const archive = async () => {
        await second.exec('BEGIN');
        try {
          await second.exec('SET LOCAL ROLE app_user');
          await second.query(`SELECT set_config('app.user_id', $1, true), set_config('app.company_id', $2, true),
            set_config('app.pin_operator', 'on', true)`, [company.userIds.owner, company.companyId]);
          await second.query("SELECT app.project_file_once($1,$2,0,'archive')", [randomUUID(), id]);
          await second.exec('COMMIT');
        } catch (e) {
          await second.exec('ROLLBACK');
          throw e;
        }
      };
      return await Promise.allSettled([file(id, 'remove'), archive()]);
    } finally {
      await second.close();
    }
  };
  const outcomes = await compete();
  expect(outcomes.filter(r => r.status === 'fulfilled')).toHaveLength(1);
  expect(outcomes.flatMap(r => r.status === 'rejected' ? [String(r.reason)] : [])).toEqual([expect.stringContaining('value_changed')]);
  expect((await read(id))?.filing_version).toBe(1);
});

it('blocks stale edits and new work on a removed draft, then permits work after restore', async () => {
  const id = await create();
  const log = () => t.asUser(as(company), q => q(
    `SELECT app.timesheet_log_once($1,$2,$3,NULL,'2026-03-06'::date,30,'TEST')`, [randomUUID(), employee, id],
  ));
  await file(id, 'remove');
  await expect(t.asUser(as(company), q => q('SELECT app.accept_project($1,500000)', [id]))).rejects.toThrow(/project_closed/);
  await expect(log()).rejects.toThrow(/project_closed/);
  expect(await read(id)).toEqual({ status: 'draft', filing_state: 'removed', filing_version: 1 });
  await file(id, 'restore', 1);
  await log();
  await expect(file(id, 'remove', 2)).rejects.toThrow(/document_linked/);
});

type Collaborator = { userId: string; assigned: boolean; revision: number; available: boolean };
const roster = async (id: string, search: string | null = null, ctx = as(company)) =>
  (await t.asUser(ctx, q => q<{ people: Collaborator[] }>(
    'SELECT app.project_collaborators($1,$2) AS people', [id, search],
  )))[0]!.people;
const assign = (id: string, member: string, revision = 0, add = true, event = randomUUID(), ctx = as(company)) =>
  t.asUser(ctx, q => q<{ id: string }>(
    'SELECT app.project_collaborator_once($1,$2,$3,$4,$5)::text AS id', [event, id, member, revision, add],
  ));

it('assigns only internal members, keeps rights unchanged, checks revision, audits and replays exactly once', async () => {
  const id = await create();
  const member = company.userIds.worker;
  const access = () => t.asUser(as(company, 'worker'), q => q('SELECT app.can_see_project($1) AS visible', [id]));
  const before = await access();
  const event = randomUUID();
  expect((await roster(id)).find(p => p.userId === member)).toMatchObject({ assigned: false, revision: 0 });
  await assign(id, member, 0, true, event);
  expect(await assign(id, member, 0, true, event)).toEqual([{ id }]);
  expect(await access()).toEqual(before);
  expect(await roster(id, 'zz-no-match')).toMatchObject([{ userId: member, assigned: true, revision: 1 }]);
  await expect(assign(id, member, 0, false, event)).rejects.toThrow(/invalid_event/);
  await expect(assign(id, member, 0, false)).rejects.toThrow(/value_changed/);
  await expect(file(id, 'remove')).rejects.toThrow(/document_linked/);
  await assign(id, member, 1, false);
  expect((await roster(id)).find(p => p.userId === member)).toMatchObject({ assigned: false, revision: 2 });
  const history = await t.asAdmin(q => q(
    `SELECT user_id::text, action FROM public.audit_log WHERE company_id=$1 AND table_name='project_collaborators'
       AND new_row->>'project_id'=$2 ORDER BY action`, [company.companyId, id],
  ));
  expect(history).toEqual(['insert', 'update'].map(action => ({ user_id: company.userIds.owner, action })));
  await file(id, 'remove');
  await expect(roster(id)).rejects.toThrow(/not_found/);
});

it('rejects foreign, unauthorized or archived roster changes, including direct table access', async () => {
  const id = await create();
  const member = company.userIds.worker;
  expect((await roster(id)).some(p => p.userId === other.userIds.worker)).toBe(false);
  await expect(assign(id, other.userIds.worker)).rejects.toThrow(/not_found/);
  await expect(roster(id, null, as(other))).rejects.toThrow(/not_found/);
  await expect(assign(id, other.userIds.owner, 0, true, randomUUID(), as(other))).rejects.toThrow(/not_found/);
  await expect(roster(id, null, as(company, 'worker'))).rejects.toThrow(/forbidden_role/);
  await expect(assign(id, member, 0, true, randomUUID(), as(company, 'worker'))).rejects.toThrow(/forbidden_role/);
  await expect(t.asUser(as(company), q => q('SELECT * FROM public.project_collaborators'))).rejects.toThrow(/permission denied/);
  await file(id, 'archive');
  await expect(assign(id, member)).rejects.toThrow(/project_closed/);
  expect((await roster(id)).filter(p => p.assigned)).toHaveLength(0);
});

it('permits removing a deactivated assignee but never adding that person back', async () => {
  const id = await create();
  const member = company.userIds.worker;
  const setActive = (active: boolean) => t.asAdmin(q => q(
    'UPDATE public.memberships SET active=$3 WHERE company_id=$1 AND user_id=$2', [company.companyId, member, active],
  ));
  await assign(id, member);
  await setActive(false);
  try {
    expect((await roster(id)).find(p => p.userId === member)).toMatchObject({ assigned: true, available: false });
    await assign(id, member, 1, false);
    expect((await roster(id)).some(p => p.userId === member)).toBe(false);
    await expect(assign(id, member, 2)).rejects.toThrow(/not_found/);
  } finally {
    await setActive(true);
  }
});

it('guards every existing project foreign key against late links and denies direct filing writes', async () => {
  // The roster RPC takes the parent lock itself. Every other referencing
  // relation must reject an attachment that loses the race with removal.
  const missing = await t.asAdmin(q => q(
    `SELECT DISTINCT rel.relname
       FROM pg_catalog.pg_constraint fk
       JOIN pg_catalog.pg_class rel ON rel.oid = fk.conrelid
      WHERE fk.contype = 'f' AND fk.confrelid = 'public.projects'::regclass
        AND rel.relname <> 'project_collaborators'
        AND NOT EXISTS (
          SELECT 1 FROM pg_catalog.pg_trigger g
           WHERE g.tgrelid = fk.conrelid AND g.tgfoid = 'app._project_link_guard()'::regprocedure
             AND g.tgenabled IN ('A', 'O')
        )`,
  ));
  expect(missing).toEqual([]);
  const id = await create();
  await expect(t.asUser(as(company), q => q(
    "UPDATE public.projects SET filing_state = 'removed' WHERE id = $1", [id],
  ))).rejects.toThrow(/permission denied/);
  expect((await read(id))?.filing_state).toBe('active');
});

it('refuses to remove an accepted project', async () => {
  const id = await create();
  await t.asUser(as(company), q => q('SELECT app.accept_project($1,500000)', [id]));
  await expect(file(id, 'remove')).rejects.toThrow(/invalid_transition/);
  expect((await read(id))?.status).toBe('accepted');
});
