// Plan 3 Task 5: a project is closed, cancelled or reopened (projects.close); a closed or cancelled
// project takes no new run, no run moved onto it and no stock movement (project_closed). Its costs
// stay and stay readable; reopening (closed -> accepted) keeps the frozen budget.
//
// Hand-computed numbers: WOOD 10 for 120000 (CMUP 12000); run R on PRJ uses 4 -> materials 48000.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  seedCatalog,
  seedCompany,
  seedProduction,
  type Role,
  type SeededCatalog,
  type SeededCompany,
  type SeededProduction,
} from '../src/seed.js';
import { createTestDb, type TestDb, type UserCtx } from '../src/testing.js';
import { useAndConfirm } from './fixtures/estimate.js';

let t: TestDb;

beforeAll(async () => {
  t = await createTestDb();
});

afterAll(async () => {
  await t.db.close();
});

interface Co {
  co: SeededCompany;
  cat: SeededCatalog;
  prod: SeededProduction;
  as: (role: Role) => UserCtx;
}

let n = 0;
async function fresh(): Promise<Co> {
  n += 1;
  const co = await seedCompany(t, `Atelier L${n}`);
  const cat = await seedCatalog(t, co.companyId);
  const prod = await seedProduction(t, co.companyId);
  return { co, cat, prod, as: (role) => ({ userId: co.userIds[role], companyId: co.companyId, deviceId: co.deviceId }) };
}

async function newProject(s: Co, accept: boolean): Promise<string> {
  const id = (await t.asUser(s.as('office'), (q) => q<{ id: string }>(`SELECT app.create_project('Salon', 'test/s.jpg')::text AS id`)))[0]!.id;
  if (accept) await t.asUser(s.as('office'), (q) => q('SELECT app.accept_project($1, 500000)', [id]));
  return id;
}

async function newRun(s: Co, project: string | null): Promise<string> {
  return (
    await t.asUser(s.as('office'), (q) =>
      q<{ id: string }>('SELECT app.create_production_run($1, 1, $2)::text AS id', [s.prod.product, project]),
    )
  )[0]!.id;
}

const call = (c: UserCtx, sql: string, params: unknown[]): Promise<unknown> => t.asUser(c, (q) => q(sql, params));
const closeProject = (c: UserCtx, p: string): Promise<unknown> => call(c, 'SELECT app.close_project($1)', [p]);
const cancelProject = (c: UserCtx, p: string, reason: string | null): Promise<unknown> =>
  call(c, 'SELECT app.cancel_project($1, $2)', [p, reason]);
const reopenProject = (c: UserCtx, p: string): Promise<unknown> => call(c, 'SELECT app.reopen_project($1)', [p]);
const closeRun = (c: UserCtx, r: string): Promise<unknown> => call(c, 'SELECT app.close_production_run($1)', [r]);

interface ProjectRow {
  status: string;
  closed: boolean;
  reason: string | null;
  frozen_at: string | null;
}
async function projectRow(p: string): Promise<ProjectRow> {
  const rows = await t.asAdmin((q) =>
    q<ProjectRow>(
      `SELECT p.status::text, p.closed_at IS NOT NULL AS closed, p.cancel_reason AS reason, b.frozen_at::text AS frozen_at
         FROM projects p LEFT JOIN project_budgets b ON b.project_id = p.id WHERE p.id = $1`,
      [p],
    ),
  );
  return rows[0]!;
}

async function auditStatuses(p: string): Promise<[string, string][]> {
  const rows = await t.asAdmin((q) =>
    q<{ old: string; new: string }>(
      `SELECT old_row->>'status' AS old, new_row->>'status' AS new FROM audit_log
        WHERE table_name = 'projects' AND row_id = $1 AND action = 'update' ORDER BY id`,
      [p],
    ),
  );
  return rows.map((r) => [r.old, r.new]);
}

async function actuals(c: UserCtx, p: string): Promise<{ materials: string; labour: string; total: string }> {
  const rows = await t.asUser(c, (q) =>
    q<{ materials: string; labour: string; total: string }>(
      `SELECT materials_centimes::text AS materials, labour_centimes::text AS labour, total_cost_centimes::text AS total
         FROM app.project_actuals($1)`,
      [p],
    ),
  );
  return rows[0]!;
}

describe('close, blocks, reopen (one scenario, in order)', () => {
  let s: Co;
  let prj: string;
  let run: string;
  let frozen: string | null;
  let costs: { materials: string; labour: string; total: string };

  beforeAll(async () => {
    s = await fresh();
    await t.asUser(s.as('owner'), (q) =>
      q(`SELECT app.post_stock_movement_once(NULL, $1, $2, NULL, 'receipt', 10, 120000, 'test', NULL)`, [s.cat.wood, s.cat.warehouse]),
    );
    prj = await newProject(s, true);
    run = await newRun(s, prj);
    await useAndConfirm(t, { office: s.as('office'), worker: s.as('worker') }, run, s.cat.wood, s.cat.piece, '4', s.prod.e1);
    frozen = (await projectRow(prj)).frozen_at;
    costs = await actuals(s.as('owner'), prj);
  });

  it('accepted PRJ with an open run -> project_not_closable; after closing the run -> closed, closed_at set', async () => {
    expect(frozen).not.toBeNull();
    expect(costs).toEqual({ materials: '48000', labour: '0', total: '48000' });
    await expect(closeProject(s.as('owner'), prj)).rejects.toThrow('project_not_closable');
    expect((await projectRow(prj)).status).toBe('accepted');
    await closeRun(s.as('office'), run);
    await closeProject(s.as('owner'), prj);
    expect(await projectRow(prj)).toMatchObject({ status: 'closed', closed: true, reason: null });
    await expect(closeProject(s.as('owner'), prj)).rejects.toThrow('already_decided');
    await expect(cancelProject(s.as('owner'), prj, 'non')).rejects.toThrow('already_decided');
  });

  it('closed PRJ: create_production_run, assign_run_to_project, post_stock_movement with the project -> project_closed', async () => {
    await expect(newRun(s, prj)).rejects.toThrow('project_closed');
    const r2 = await newRun(s, null);
    await expect(call(s.as('owner'), 'SELECT app.assign_run_to_project($1, $2)', [r2, prj])).rejects.toThrow('project_closed');
    await expect(
      call(
        s.as('owner'),
        `SELECT app.post_stock_movement_once(NULL, $1, $2, NULL, 'issue_production', 1, NULL, 'test', NULL, p_project_id => $3)`,
        [s.cat.wood, s.cat.warehouse, prj],
      ),
    ).rejects.toThrow('project_closed');
    const r2Project = await t.asAdmin((q) => q<{ p: string | null }>('SELECT project_id::text AS p FROM production_runs WHERE id = $1', [r2]));
    expect(r2Project[0]!.p).toBeNull();
    const runs = await t.asAdmin((q) => q<{ n: number }>('SELECT count(*)::int AS n FROM production_runs WHERE project_id = $1', [prj]));
    expect(runs[0]!.n).toBe(1);
  });

  it('project_actuals still readable and unchanged (48000)', async () => {
    expect(await actuals(s.as('owner'), prj)).toEqual(costs);
  });

  it('reopen -> accepted, closed_at NULL, frozen_at unchanged; then create_production_run(P, 1, PRJ) works', async () => {
    await reopenProject(s.as('owner'), prj);
    expect(await projectRow(prj)).toEqual({ status: 'accepted', closed: false, reason: null, frozen_at: frozen });
    await expect(reopenProject(s.as('owner'), prj)).rejects.toThrow('invalid_transition');
    const r3 = await newRun(s, prj);
    expect(r3).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('one audit row per status change: draft -> accepted -> closed -> accepted', async () => {
    expect(await auditStatuses(prj)).toEqual([
      ['draft', 'accepted'],
      ['accepted', 'closed'],
      ['closed', 'accepted'],
    ]);
  });
});

describe('cancel', () => {
  it("cancel_project(draft, 'client parti') -> cancelled, reason stored; reopen -> already_decided; close -> already_decided", async () => {
    const s = await fresh();
    const prj = await newProject(s, false);
    await expect(closeProject(s.as('owner'), prj)).rejects.toThrow('project_not_closable'); // a draft is not closable
    await cancelProject(s.as('owner'), prj, 'client parti');
    expect(await projectRow(prj)).toMatchObject({ status: 'cancelled', reason: 'client parti', closed: false });
    await expect(reopenProject(s.as('owner'), prj)).rejects.toThrow('already_decided');
    await expect(closeProject(s.as('owner'), prj)).rejects.toThrow('already_decided');
    await expect(cancelProject(s.as('owner'), prj, 'encore')).rejects.toThrow('already_decided');
    await expect(newRun(s, prj)).rejects.toThrow('project_closed');
    expect(await auditStatuses(prj)).toEqual([['draft', 'cancelled']]);
  });

  it('accepted project with an open run -> project_not_closable; blank reason -> invalid_event; after the run closes -> cancelled, costs kept', async () => {
    const s = await fresh();
    await t.asUser(s.as('owner'), (q) =>
      q(`SELECT app.post_stock_movement_once(NULL, $1, $2, NULL, 'receipt', 10, 120000, 'test', NULL)`, [s.cat.wood, s.cat.warehouse]),
    );
    const prj = await newProject(s, true);
    const run = await newRun(s, prj);
    await useAndConfirm(t, { office: s.as('office'), worker: s.as('worker') }, run, s.cat.wood, s.cat.piece, '4', s.prod.e1);
    await expect(cancelProject(s.as('owner'), prj, 'client parti')).rejects.toThrow('project_not_closable');
    await expect(cancelProject(s.as('owner'), prj, '  ')).rejects.toThrow('invalid_event');
    await expect(cancelProject(s.as('owner'), prj, null)).rejects.toThrow('invalid_event');
    await closeRun(s.as('office'), run);
    await cancelProject(s.as('owner'), prj, ' client parti ');
    expect(await projectRow(prj)).toMatchObject({ status: 'cancelled', reason: 'client parti' });
    expect(await actuals(s.as('owner'), prj)).toEqual({ materials: '48000', labour: '0', total: '48000' });
  });
});

describe('permissions and isolation', () => {
  it('office (projects.manage, not projects.close) -> forbidden_role on all three; nothing changes', async () => {
    const s = await fresh();
    const prj = await newProject(s, true);
    await expect(closeProject(s.as('office'), prj)).rejects.toThrow('forbidden_role');
    await expect(cancelProject(s.as('office'), prj, 'x')).rejects.toThrow('forbidden_role');
    await expect(reopenProject(s.as('office'), prj)).rejects.toThrow('forbidden_role');
    expect((await projectRow(prj)).status).toBe('accepted');
  });

  it("B's owner on A's project -> not_found on all three", async () => {
    const a = await fresh();
    const b = await fresh();
    const prj = await newProject(a, true);
    await expect(closeProject(b.as('owner'), prj)).rejects.toThrow('not_found');
    await expect(cancelProject(b.as('owner'), prj, 'x')).rejects.toThrow('not_found');
    await expect(reopenProject(b.as('owner'), prj)).rejects.toThrow('not_found');
    expect((await projectRow(prj)).status).toBe('accepted');
  });

  it('set_role_permissions(X, {projects.close}) -> projects.close, projects.manage, sale_prices.view; the role can close', async () => {
    const s = await fresh();
    const owner = s.as('owner');
    const x = (await t.asUser(owner, (q) => q<{ id: string }>(`SELECT app.create_role('Chef de projet')::text AS id`)))[0]!.id;
    const got = await t.asUser(owner, (q) => q<{ p: string[] }>(`SELECT app.set_role_permissions($1, '{projects.close}') AS p`, [x]));
    expect(got[0]!.p).toEqual(['projects.close', 'projects.manage', 'sale_prices.view']);
    await t.asUser(owner, (q) => q('SELECT app.set_member_role($1, $2)', [s.co.userIds.rep, x]));
    const prj = await newProject(s, true);
    await closeProject(s.as('rep'), prj);
    expect((await projectRow(prj)).status).toBe('closed');
  });
});
