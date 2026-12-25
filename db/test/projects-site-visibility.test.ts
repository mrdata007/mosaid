// X1-001 (0235): projects / project_tasks / project_task_stages RLS enforces
//   1. chantier site-membership isolation (app.can_see_site) for projects that are chantiers;
//   2. role visibility for non-chantier projects (worker / driver / magasin cannot enumerate company
//      projects or tasks unless they are manager or assigned to a task on the project).
// 0250 (lead decision): a reader of documents linked to projects (sales.own, sales.view, purchases.view,
// stock.view_movements) who is not site-scoped still reads every project's NAME row; tasks, stages,
// tags, sale prices and costs stay behind the 0235 details rule. Row rules read the rights once.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedCatalog, seedCompany, seedPartners, seedProduction, type Role, type SeededCompany, type SeededPartners, type SeededProduction } from '../src/seed.js';
import { createTestDb, type TestDb, type UserCtx } from '../src/testing.js';

let t: TestDb;
let A: SeededCompany;
let partners: SeededPartners;
let prod: SeededProduction;
let catalog: Awaited<ReturnType<typeof seedCatalog>>;
let siteA = '';
let siteB = '';
let regProject = '';
let taskSiteA = '';
let taskSiteB = '';
let taskReg = '';

const as = (role: Role): UserCtx => ({ userId: A.userIds[role], companyId: A.companyId, deviceId: A.deviceId });

beforeAll(async () => {
  t = await createTestDb();
  A = await seedCompany(t, 'BTP Atlas');
  catalog = await seedCatalog(t, A.companyId);
  partners = await seedPartners(t, A);
  prod = await seedProduction(t, A.companyId);

  const owner = as('owner');
  siteA = (
    await t.asUser(owner, (q) =>
      q<{ id: string }>(`SELECT app.create_chantier_once($1, NULL, 'Chantier A', NULL, '{}'::jsonb, 'direct', NULL)::text AS id`, [randomUUID()]),
    )
  )[0]!.id;
  siteB = (
    await t.asUser(owner, (q) =>
      q<{ id: string }>(`SELECT app.create_chantier_once($1, NULL, 'Chantier B', NULL, '{}'::jsonb, 'direct', NULL)::text AS id`, [randomUUID()]),
    )
  )[0]!.id;
  // Assign chef_chantier ONLY to siteA, NOT siteB.
  await t.asUser(owner, (q) =>
    q(`SELECT app.set_chantier_members($1, $2::jsonb)`, [
      siteA,
      JSON.stringify([{ user_id: A.userIds.chef_chantier, role: 'chef' }]),
    ]),
  );

  // Regular (non-chantier) project with a customer and accepted sale price.
  regProject = (
    await t.asUser(owner, (q) =>
      q<{ id: string }>(`SELECT app.project_create_once($1, 'Projet Interne', 'placeholder:web', $2::jsonb)::text AS id`, [
        randomUUID(),
        JSON.stringify({ customer_id: partners.customer }),
      ]),
    )
  )[0]!.id;
  await t.asUser(owner, (q) => q(`SELECT app.accept_project($1, 250000, 50000)`, [regProject]));

  // One task on each project.
  taskSiteA = (
    await t.asUser(owner, (q) =>
      q<{ id: string }>(`SELECT app.task_create_once($1, $2, 'Tâche Site A', NULL, '{}'::jsonb)::text AS id`, [randomUUID(), siteA]),
    )
  )[0]!.id;
  taskSiteB = (
    await t.asUser(owner, (q) =>
      q<{ id: string }>(`SELECT app.task_create_once($1, $2, 'Tâche Site B', NULL, '{}'::jsonb)::text AS id`, [randomUUID(), siteB]),
    )
  )[0]!.id;
  taskReg = (
    await t.asUser(owner, (q) =>
      q<{ id: string }>(`SELECT app.task_create_once($1, $2, 'Tâche Projet', NULL, '{}'::jsonb)::text AS id`, [randomUUID(), regProject]),
    )
  )[0]!.id;
});

afterAll(async () => {
  await t.db.close();
});

describe('X1-001: projects site visibility and role access (DB RLS)', () => {
  it('chef_chantier sees only assigned chantier siteA in projects, tasks, and stages — never hidden siteB or regular projects', async () => {
    const c = as('chef_chantier');
    const projects = await t.asUser(c, (q) => q<{ id: string }>('SELECT id::text AS id FROM public.projects'));
    expect(projects.map((r) => r.id)).toEqual([siteA]);

    const tasks = await t.asUser(c, (q) => q<{ id: string }>('SELECT id::text AS id FROM public.project_tasks'));
    expect(tasks.map((r) => r.id)).toEqual([taskSiteA]);

    const stagesB = await t.asUser(c, (q) => q<{ id: string }>('SELECT id::text AS id FROM public.project_task_stages WHERE project_id = $1', [siteB]));
    expect(stagesB).toEqual([]);
  });

  it('worker and driver cannot read company projects, tasks, stages, or sale prices unless assigned', async () => {
    // magasin: 0250 gives it the names (stock reader), tested below
    for (const role of ['worker', 'driver'] as const) {
      const c = as(role);
      const projects = await t.asUser(c, (q) => q<{ id: string }>('SELECT id::text AS id FROM public.projects'));
      expect([role, projects]).toEqual([role, []]);

      const tasks = await t.asUser(c, (q) => q<{ id: string }>('SELECT id::text AS id FROM public.project_tasks'));
      expect([role, tasks]).toEqual([role, []]);

      const stages = await t.asUser(c, (q) => q<{ id: string }>('SELECT id::text AS id FROM public.project_task_stages'));
      expect([role, stages]).toEqual([role, []]);

      const prices = await t.asUser(c, (q) => q<{ id: string }>('SELECT id::text AS id FROM public.project_sale_prices'));
      expect([role, prices]).toEqual([role, []]);
    }
  });

  it('worker assigned to a task on a regular project sees that project and task, still never hidden chantiers', async () => {
    // Link worker user to an employee and assign that employee to taskReg.
    await t.asAdmin(async (q) => {
      await q('UPDATE public.employees SET user_id = $1 WHERE id = $2', [A.userIds.worker, prod.e1]);
    });
    await t.asUser(as('owner'), (q) => q('SELECT app.task_assign($1, $2::uuid[])', [taskReg, [prod.e1]]));

    try {
      const projects = await t.asUser(as('worker'), (q) => q<{ id: string }>('SELECT id::text AS id FROM public.projects'));
      expect(projects.map((r) => r.id)).toEqual([regProject]);

      const tasks = await t.asUser(as('worker'), (q) => q<{ id: string }>('SELECT id::text AS id FROM public.project_tasks'));
      expect(tasks.map((r) => r.id)).toEqual([taskReg]);
    } finally {
      await t.asUser(as('owner'), (q) => q('SELECT app.task_assign($1, ARRAY[]::uuid[])', [taskReg]));
      await t.asAdmin(async (q) => {
        await q('UPDATE public.employees SET user_id = NULL WHERE id = $1', [prod.e1]);
      });
    }
  });

  it('owner, admin, and achats (sites.view_all) see all chantiers and regular projects; production/ventes see regular projects only', async () => {
    for (const role of ['owner', 'admin', 'achats'] as const) {
      const ids = (await t.asUser(as(role), (q) => q<{ id: string }>('SELECT id::text AS id FROM public.projects'))).map((r) => r.id);
      expect(ids, role).toContain(siteA);
      expect(ids, role).toContain(siteB);
      expect(ids, role).toContain(regProject);
    }
    // 0250: production and ventes read stock moves / sales documents -> chantier NAMES too, but not
    // the chantiers' tasks (details rule unchanged: no sites.view_all, not a member).
    for (const role of ['production', 'ventes'] as const) {
      const ids = (await t.asUser(as(role), (q) => q<{ id: string }>('SELECT id::text AS id FROM public.projects'))).map((r) => r.id);
      expect(ids.sort(), role).toEqual([regProject, siteA, siteB].sort());
      const tasks = (await t.asUser(as(role), (q) => q<{ id: string }>('SELECT id::text AS id FROM public.project_tasks'))).map((r) => r.id);
      expect(tasks, role).toEqual([taskReg]);
    }
  });
});

describe('0250: project names for the readers of linked documents, details still restricted', () => {
  const ids = async (role: Role, sql: string, params: unknown[] = []) =>
    (await t.asUser(as(role), (q) => q<{ id: string }>(sql, params))).map((r) => r.id).sort();
  const all = () => [regProject, siteA, siteB].sort();
  let moves: string[] = [];

  beforeAll(async () => {
    // Two stock moves of the depot, each linked to a project (a list that joins projects).
    const cat = [{ wood: catalog.wood, wh: catalog.warehouse }];
    moves = [];
    for (const project of [regProject, siteB]) {
      const r = await t.asUser(as('owner'), (q) =>
        q<{ id: string }>(`SELECT app.post_stock_movement_once(NULL, $1, $2, NULL, 'opening', 1, 100, 'manual', NULL, $3, now(), 0)::text AS id`, [
          cat[0]!.wood,
          cat[0]!.wh,
          project,
        ]),
      );
      moves.push(r[0]!.id);
    }
  });

  it('rep (sales.own): every project name; no task, stage, tag, sale price or cost', async () => {
    expect(await ids('rep', 'SELECT id::text AS id FROM public.projects')).toEqual(all());
    const names = await t.asUser(as('rep'), (q) => q<{ name: string }>('SELECT name FROM public.projects WHERE id = $1', [siteB]));
    expect(names).toEqual([{ name: 'Chantier B' }]);
    expect(await ids('rep', 'SELECT id::text AS id FROM public.project_tasks')).toEqual([]);
    expect(await ids('rep', 'SELECT id::text AS id FROM public.project_task_stages')).toEqual([]);
    expect(await ids('rep', 'SELECT project_id::text AS id FROM public.project_tag_links')).toEqual([]);
    expect(await ids('rep', 'SELECT id::text AS id FROM public.project_sale_prices')).toEqual([]);
    expect(await ids('rep', 'SELECT project_id::text AS id FROM public.project_budgets')).toEqual([]);
    const fn = await t.asUser(as('rep'), (q) =>
      q<{ d: boolean; n: boolean }>('SELECT app.can_see_project($1) AS d, EXISTS (SELECT 1 FROM public.projects WHERE id = $1) AS n', [regProject]),
    );
    expect(fn).toEqual([{ d: false, n: true }]);
  });

  it('finance (accountant: invoices / bills): every name incl. chantiers; chantier tasks and prices stay hidden', async () => {
    expect(await ids('finance', 'SELECT id::text AS id FROM public.projects')).toEqual(all());
    // details (0235 list: sales.view / purchases.view / costs.view) on the regular project only
    expect(await ids('finance', 'SELECT id::text AS id FROM public.project_tasks')).toEqual([taskReg]);
    expect(await ids('finance', 'SELECT id::text AS id FROM public.project_sale_prices')).toEqual([regProject]);
    expect(await ids('finance', 'SELECT id::text AS id FROM public.project_task_stages WHERE project_id = ANY ($1::uuid[])', [[siteA, siteB]])).toEqual([]);
    const fn = await t.asUser(as('finance'), (q) =>
      q<{ d: boolean; n: boolean }>('SELECT app.can_see_project($1) AS d, EXISTS (SELECT 1 FROM public.projects WHERE id = $1) AS n', [siteB]),
    );
    expect(fn).toEqual([{ d: false, n: true }]);
  });

  it('magasin (storekeeper): stock moves show their project name; no task, stage or price', async () => {
    const rows = await t.asUser(as('magasin'), (q) =>
      q<{ id: string; name: string | null }>(
        `SELECT m.id::text AS id, p.name FROM public.stock_movements m
           LEFT JOIN public.projects p ON p.company_id = m.company_id AND p.id = m.project_id
          WHERE m.id = ANY ($1::uuid[]) ORDER BY p.name`,
        [moves],
      ),
    );
    expect(rows.map((r) => r.name)).toEqual(['Chantier B', 'Projet Interne']);
    expect(await ids('magasin', 'SELECT id::text AS id FROM public.projects')).toEqual(all());
    expect(await ids('magasin', 'SELECT id::text AS id FROM public.project_tasks')).toEqual([]);
    expect(await ids('magasin', 'SELECT id::text AS id FROM public.project_task_stages')).toEqual([]);
    expect(await ids('magasin', 'SELECT id::text AS id FROM public.project_sale_prices')).toEqual([]);
  });

  it('ouvrier (worker, no document right): no name, no task', async () => {
    expect(await ids('worker', 'SELECT id::text AS id FROM public.projects')).toEqual([]);
    expect(await ids('worker', 'SELECT id::text AS id FROM public.project_tasks')).toEqual([]);
  });

  it('chef de chantier (site-scoped, reads stock): only his chantier, by name and in detail; a move of a hidden chantier shows no name', async () => {
    expect(await ids('chef_chantier', 'SELECT id::text AS id FROM public.projects')).toEqual([siteA]);
    expect(await ids('chef_chantier', 'SELECT id::text AS id FROM public.project_tasks')).toEqual([taskSiteA]);
    expect(await ids('chef_chantier', 'SELECT id::text AS id FROM public.project_sale_prices')).toEqual([]);
    const rows = await t.asUser(as('chef_chantier'), (q) =>
      q<{ name: string | null }>(
        `SELECT p.name FROM public.stock_movements m
           LEFT JOIN public.projects p ON p.company_id = m.company_id AND p.id = m.project_id
          WHERE m.id = ANY ($1::uuid[])`,
        [moves],
      ),
    );
    expect(rows.map((r) => r.name)).toEqual([null, null]);
  });

  it('0251: app.project_spent_minutes answers only for projects under the details rule; can_see_project_name is gone', async () => {
    await t.asAdmin((q) =>
      q(
        `INSERT INTO timesheet_lines (company_id, employee_id, project_id, work_date, minutes, hourly_cost_centimes, created_by)
         VALUES ($1, $2, $3, '2026-11-20', 90, 5000, $4), ($1, $2, $5, '2026-11-20', 30, 5000, $4)`,
        [A.companyId, prod.e1, regProject, A.userIds.owner, siteB],
      ),
    );
    const spent = async (role: Role) =>
      (
        await t.asUser(as(role), (q) =>
          q<{ p: string; m: string }>('SELECT project_id::text AS p, minutes::text AS m FROM app.project_spent_minutes($1::uuid[]) ORDER BY 2', [[regProject, siteB]]),
        )
      ).map((r) => [r.p, r.m]);
    expect(await spent('owner')).toEqual([
      [siteB, '30'],
      [regProject, '90'],
    ]);
    expect(await spent('finance')).toEqual([[regProject, '90']]); // details of the regular project only
    expect(await spent('rep')).toEqual([]); // names only
    expect(await spent('magasin')).toEqual([]);
    expect(await spent('chef_chantier')).toEqual([]);
    const fn = await t.asAdmin((q) => q<{ n: number }>(`SELECT count(*)::int AS n FROM pg_proc WHERE proname = 'can_see_project_name'`));
    expect(fn[0]!.n).toBe(0);
  });

  it('timing: 2,000 projects listed by a non-owner role read the rights once (well under 300 ms)', async () => {
    const T = await seedCompany(t, 'Timing 0250');
    await t.asAdmin(async (q) => {
      await q(
        `INSERT INTO projects (company_id, number, year, name, photo_path, created_by)
         SELECT $1, g, 2026, 'P' || g, 'placeholder:web', $2 FROM generate_series(1, 2000) g`,
        [T.companyId, T.userIds.owner],
      );
      await q(`INSERT INTO chantiers (project_id, company_id, created_by) SELECT id, company_id, $2 FROM projects WHERE company_id = $1 AND number % 2 = 0`, [
        T.companyId,
        T.userIds.owner,
      ]);
    });
    for (const role of ['rep', 'finance', 'magasin', 'worker', 'chef_chantier'] as const) {
      const c: UserCtx = { userId: T.userIds[role], companyId: T.companyId, deviceId: T.deviceId };
      await t.asUser(c, (q) => q('SELECT id, name FROM public.projects')); // warm
      const t0 = performance.now();
      const rows = await t.asUser(c, (q) => q('SELECT id, name FROM public.projects'));
      const ms = performance.now() - t0;
      expect([role, rows.length]).toEqual([role, role === 'worker' || role === 'chef_chantier' ? 0 : 2000]);
      // measured 9-45 ms (0235: 1.2-4.3 s); the bound leaves room for a slow test machine
      expect(ms, role).toBeLessThan(300);
    }
  });

  it('0402 (X1-005): worker assigned to one task on a project sees ONLY that task (never sibling tasks); 0410: site stores follow 0230', async () => {
    const owner = as('owner');
    // Link worker user to an employee record and assign that employee to taskMine, NOT to taskOther.
    const workerEmp = (
      await t.asUser(owner, (q) =>
        q<{ id: string }>(`SELECT app.save_employee($1::jsonb)::text AS id`, [
          JSON.stringify({ display_name: 'Worker Task', face_photo_path: 'file:00000000-0000-4000-8000-000000000099', user_id: A.userIds.worker }),
        ]),
      )
    )[0]!.id;
    const taskMine = (
      await t.asUser(owner, (q) =>
        q<{ id: string }>(`SELECT app.task_create_once($1, $2, 'Ma tâche assignée', NULL, $3::jsonb)::text AS id`, [
          randomUUID(),
          regProject,
          JSON.stringify({ assignee_ids: [workerEmp] }),
        ]),
      )
    )[0]!.id;
    const taskOther = (
      await t.asUser(owner, (q) =>
        q<{ id: string }>(`SELECT app.task_create_once($1, $2, 'Tâche collègue', NULL, $3::jsonb)::text AS id`, [
          randomUUID(),
          regProject,
          JSON.stringify({ assignee_ids: [prod.e1] }),
        ]),
      )
    )[0]!.id;

    // Worker sees the project name (because assigned to taskMine), but ONLY taskMine in project_tasks (never taskReg or taskOther).
    const wProjects = await t.asUser(as('worker'), (q) => q<{ id: string }>('SELECT id::text AS id FROM public.projects'));
    expect(wProjects.map((r) => r.id)).toEqual([regProject]);

    const wTasks = await t.asUser(as('worker'), (q) => q<{ id: string }>('SELECT id::text AS id FROM public.project_tasks'));
    expect(wTasks.map((r) => r.id)).toEqual([taskMine]);

    const wAssignees = await t.asUser(as('worker'), (q) => q<{ task_id: string }>('SELECT task_id::text AS task_id FROM public.project_task_assignees'));
    expect(wAssignees.map((r) => r.task_id)).toEqual([taskMine]);

    // 0410: the worker is not site-scoped, so public.locations shows it the chantier store (0230 rule).
    const wLocs = await t.asUser(as('worker'), (q) => q<{ kind: string }>('SELECT kind::text AS kind FROM public.locations'));
    expect(wLocs.some((l) => l.kind === 'site')).toBe(true);
    const ownerLocs = await t.asUser(owner, (q) => q<{ kind: string }>('SELECT kind::text AS kind FROM public.locations'));
    expect(ownerLocs.some((l) => l.kind === 'site')).toBe(true);
  });
});

describe('R2-T12-001 (0404): SECURITY DEFINER project, task, and timesheet RPCs enforce app.can_see_project', () => {
  let pm: UserCtx;
  let stageIdsB: string[] = [];
  let stageIdsA: string[] = [];
  let tsLineB = '';
  let tsLineA = '';
  let closableVisible = '';

  beforeAll(async () => {
    const owner = as('owner');
    const pmRoleId = (
      await t.asUser(owner, (q) => q<{ id: string }>(`SELECT app.create_role('PM Site Scoped')::text AS id`))
    )[0]!.id;
    await t.asUser(owner, (q) =>
      q(`SELECT app.set_role_permissions($1, $2::text[])`, [
        pmRoleId,
        ['projects.manage', 'tasks.manage', 'costs.view', 'timesheets.log', 'timesheets.approve', 'projects.close'],
      ]),
    );
    const pmUserId = randomUUID();
    await t.asAdmin(async (q) => {
      await q(`INSERT INTO public.users (id, display_name) VALUES ($1, 'PM Scoped')`, [pmUserId]);
      await q(`INSERT INTO public.memberships (company_id, user_id, role_id, active) VALUES ($1, $2, $3, true)`, [
        A.companyId,
        pmUserId,
        pmRoleId,
      ]);
    });
    // Member of siteA ONLY, NOT siteB, and NO sites.view_all.
    await t.asUser(owner, (q) =>
      q(`SELECT app.set_chantier_members($1, $2::jsonb)`, [
        siteA,
        JSON.stringify([
          { user_id: A.userIds.chef_chantier, role: 'chef' },
          { user_id: pmUserId, role: 'chef' },
        ]),
      ]),
    );
    pm = { userId: pmUserId, companyId: A.companyId, deviceId: A.deviceId };

    stageIdsB = (
      await t.asAdmin((q) =>
        q<{ id: string }>(`SELECT id::text AS id FROM public.project_task_stages WHERE project_id = $1 ORDER BY position`, [siteB]),
      )
    ).map((r) => r.id);
    stageIdsA = (
      await t.asAdmin((q) =>
        q<{ id: string }>(`SELECT id::text AS id FROM public.project_task_stages WHERE project_id = $1 ORDER BY position`, [siteA]),
      )
    ).map((r) => r.id);

    tsLineB = (
      await t.asUser(owner, (q) =>
        q<{ id: string }>(
          `SELECT app.timesheet_log_once($1, $2, $3, $4, '2026-11-20', 45, 'hidden site')::text AS id`,
          [randomUUID(), prod.e1, siteB, taskSiteB],
        ),
      )
    )[0]!.id;
    tsLineA = (
      await t.asUser(owner, (q) =>
        q<{ id: string }>(
          `SELECT app.timesheet_log_once($1, $2, $3, $4, '2026-11-20', 45, 'visible site')::text AS id`,
          [randomUUID(), prod.e1, siteA, taskSiteA],
        ),
      )
    )[0]!.id;

    // A fresh accepted non-chantier project for testing close_project on a visible project.
    closableVisible = (
      await t.asUser(owner, (q) =>
        q<{ id: string }>(`SELECT app.project_create_once($1, 'Projet Closable', 'placeholder:web', '{}'::jsonb)::text AS id`, [
          randomUUID(),
        ]),
      )
    )[0]!.id;
    await t.asUser(owner, (q) => q(`SELECT app.accept_project($1, 100000, 20000)`, [closableVisible]));
  });

  it('rejects hidden chantier B with not_found across all read and write project/task/timesheet RPCs', async () => {
    // Reads
    await expect(t.asUser(pm, (q) => q(`SELECT * FROM app.project_journal($1, NULL, NULL, 20)`, [siteB]))).rejects.toThrow('not_found');
    await expect(t.asUser(pm, (q) => q(`SELECT app.project_sheet($1)`, [siteB]))).rejects.toThrow('not_found');
    await expect(t.asUser(pm, (q) => q(`SELECT * FROM app.project_actuals($1)`, [siteB]))).rejects.toThrow('not_found');
    await expect(t.asUser(pm, (q) => q(`SELECT * FROM app.project_cost_lines($1)`, [siteB]))).rejects.toThrow('not_found');
    await expect(t.asUser(pm, (q) => q(`SELECT * FROM app.project_other_by_kind($1)`, [siteB]))).rejects.toThrow('not_found');
    const hiddenTaskMin = await t.asUser(pm, (q) => q(`SELECT * FROM app.task_spent_minutes($1::uuid[])`, [[taskSiteB]]));
    expect(hiddenTaskMin).toEqual([]);
    const hiddenLineCost = await t.asUser(pm, (q) => q<{ c: string | null }>(`SELECT app.timesheet_line_cost($1)::text AS c`, [tsLineB]));
    expect(hiddenLineCost[0]!.c).toBeNull();

    // Project writes
    await expect(
      t.asUser(pm, (q) => q(`SELECT app.project_update($1, '{"description":"tampered"}'::jsonb)`, [siteB])),
    ).rejects.toThrow('not_found');
    await expect(t.asUser(pm, (q) => q(`SELECT app.project_set_health($1, 'off_track')`, [siteB]))).rejects.toThrow('not_found');
    await expect(t.asUser(pm, (q) => q(`SELECT app.close_project($1)`, [siteB]))).rejects.toThrow('not_found');

    // Stage & task writes
    await expect(
      t.asUser(pm, (q) => q(`SELECT app.task_stage_save($1, NULL, 'Injected', false, false)`, [siteB])),
    ).rejects.toThrow('not_found');
    await expect(
      t.asUser(pm, (q) => q(`SELECT app.task_stages_reorder($1, $2::uuid[])`, [siteB, [...stageIdsB].reverse()])),
    ).rejects.toThrow('not_found');
    await expect(
      t.asUser(pm, (q) => q(`SELECT app.task_create_once($1, $2, 'Injected', NULL, '{}'::jsonb)`, [randomUUID(), siteB])),
    ).rejects.toThrow('not_found');
    await expect(
      t.asUser(pm, (q) => q(`SELECT app.task_update($1, '{"title":"tampered"}'::jsonb)`, [taskSiteB])),
    ).rejects.toThrow('not_found');
    await expect(
      t.asUser(pm, (q) => q(`SELECT app.task_set_stage($1, $2, NULL)`, [taskSiteB, stageIdsB[1]!])),
    ).rejects.toThrow('not_found');
    await expect(t.asUser(pm, (q) => q(`SELECT app.task_set_state($1, 'done')`, [taskSiteB]))).rejects.toThrow('not_found');
    await expect(t.asUser(pm, (q) => q(`SELECT app.task_assign($1, $2::uuid[])`, [taskSiteB, [prod.e1]]))).rejects.toThrow('not_found');
    await expect(t.asUser(pm, (q) => q(`SELECT app.task_archive($1, true)`, [taskSiteB]))).rejects.toThrow('not_found');

    // Timesheet writes
    await expect(
      t.asUser(pm, (q) =>
        q(`SELECT app.timesheet_log_once($1, $2, $3, NULL, '2026-11-20', 60, 'injected')`, [randomUUID(), prod.e1, siteB]),
      ),
    ).rejects.toThrow('not_found');
    await expect(
      t.asUser(pm, (q) => q(`SELECT app.timesheet_update($1, '{"minutes":90}'::jsonb)`, [tsLineB])),
    ).rejects.toThrow('not_found');
    await expect(
      t.asUser(pm, (q) => q(`SELECT app.timesheet_update($1, $2::jsonb)`, [tsLineA, JSON.stringify({ project_id: siteB })])),
    ).rejects.toThrow('not_found');
    await expect(t.asUser(pm, (q) => q(`SELECT app.timesheet_delete_draft($1)`, [tsLineB]))).rejects.toThrow('not_found');
    await expect(t.asUser(pm, (q) => q(`SELECT app.timesheet_validate($1::uuid[])`, [[tsLineB]]))).rejects.toThrow('not_found');
  });

  it('still succeeds on visible chantier siteA and regular projects', async () => {
    // Reads on siteA and regProject
    const jA = await t.asUser(pm, (q) => q(`SELECT * FROM app.project_journal($1, NULL, NULL, 20)`, [siteA]));
    expect(jA.length).toBeGreaterThan(0);
    const sheetA = await t.asUser(pm, (q) => q<{ s: Record<string, unknown> }>(`SELECT app.project_sheet($1) AS s`, [siteA]));
    expect(sheetA[0]!.s).toHaveProperty('actual');
    await t.asUser(pm, (q) => q(`SELECT * FROM app.project_actuals($1)`, [regProject]));
    await t.asUser(pm, (q) => q(`SELECT * FROM app.project_cost_lines($1)`, [siteA]));
    await t.asUser(pm, (q) => q(`SELECT * FROM app.project_other_by_kind($1)`, [siteA]));
    const visTaskMin = await t.asUser(pm, (q) => q<{ minutes: string }>(`SELECT minutes::text FROM app.task_spent_minutes($1::uuid[])`, [[taskSiteA]]));
    expect(visTaskMin[0]!.minutes).toBe('45');

    // Writes on siteA
    await t.asUser(pm, (q) => q(`SELECT app.project_update($1, '{"description":"ok"}'::jsonb)`, [siteA]));
    await t.asUser(pm, (q) => q(`SELECT app.project_set_health($1, 'on_track')`, [siteA]));
    const newStage = (
      await t.asUser(pm, (q) => q<{ id: string }>(`SELECT app.task_stage_save($1, NULL, 'Contrôle', false, false)::text AS id`, [siteA]))
    )[0]!.id;
    await t.asUser(pm, (q) => q(`SELECT app.task_stages_reorder($1, $2::uuid[])`, [siteA, [...stageIdsA, newStage]]));
    const createdTask = (
      await t.asUser(pm, (q) =>
        q<{ id: string }>(`SELECT app.task_create_once($1, $2, 'Tâche PM', NULL, '{}'::jsonb)::text AS id`, [randomUUID(), siteA]),
      )
    )[0]!.id;
    await t.asUser(pm, (q) => q(`SELECT app.task_update($1, '{"title":"Tâche PM 2"}'::jsonb)`, [createdTask]));
    await t.asUser(pm, (q) => q(`SELECT app.task_set_stage($1, $2, NULL)`, [createdTask, stageIdsA[1]!]));
    await t.asUser(pm, (q) => q(`SELECT app.task_set_state($1, 'approved')`, [createdTask]));
    await t.asUser(pm, (q) => q(`SELECT app.task_assign($1, $2::uuid[])`, [createdTask, [prod.e1]]));
    await t.asUser(pm, (q) => q(`SELECT app.task_archive($1, true)`, [createdTask]));

    // Timesheet writes on siteA
    const tsNew = (
      await t.asUser(pm, (q) =>
        q<{ id: string }>(
          `SELECT app.timesheet_log_once($1, $2, $3, $4, '2026-11-20', 30, 'ok')::text AS id`,
          [randomUUID(), prod.e1, siteA, createdTask],
        ),
      )
    )[0]!.id;
    await t.asUser(pm, (q) => q(`SELECT app.timesheet_update($1, '{"minutes":60}'::jsonb)`, [tsNew]));
    const validated = await t.asUser(pm, (q) => q<{ n: number }>(`SELECT app.timesheet_validate($1::uuid[]) AS n`, [[tsNew]]));
    expect(validated[0]!.n).toBe(1);
    const tsDel = (
      await t.asUser(pm, (q) =>
        q<{ id: string }>(
          `SELECT app.timesheet_log_once($1, $2, $3, NULL, '2026-11-20', 15, 'del')::text AS id`,
          [randomUUID(), prod.e1, siteA],
        ),
      )
    )[0]!.id;
    await t.asUser(pm, (q) => q(`SELECT app.timesheet_delete_draft($1)`, [tsDel]));

    // Close visible project
    await t.asUser(pm, (q) => q(`SELECT app.close_project($1)`, [closableVisible]));
  });
});


describe('R2-T11-001 (0405): chatter_require and linked Drive documents enforce app.can_see_project', () => {
  let docSiteA = '';
  let docSiteB = '';
  let docReg = '';
  let activityTypeId = '';

  const linkDoc = async (folder: string, name: string, recordId: string): Promise<string> => {
    const fileId = randomUUID();
    const sha = `${fileId.replace(/-/g, '')}${fileId.replace(/-/g, '')}`;
    const key = (
      await t.asUser(as('owner'), (q) => q<{ v: string }>(`SELECT key_id::text AS v FROM app.drive_upload_key(gen_random_uuid(), $1)`, [`k1:${'A'.repeat(80)}`]))
    )[0]!.v;
    await t.asUser(as('owner'), (q) =>
      q(`SELECT app.register_file($1, 'drive', 'application/pdf', 100, $2, 'aesgcm-v1', $3)`, [fileId, sha, key]),
    );
    return (
      await t.asUser(as('owner'), (q) =>
        q<{ id: string }>(`SELECT app.drive_create_document_once($1, $2, $3, $4, 'project', $5, NULL, NULL, NULL)::text AS id`, [
          randomUUID(),
          folder,
          name,
          fileId,
          recordId,
        ]),
      )
    )[0]!.id;
  };

  beforeAll(async () => {
    const owner = as('owner');
    // Grant production projects.manage + tasks.manage + chatter.post + drive.view (explicitly NO sites.view_all).
    await t.asAdmin((q) =>
      q(
        `INSERT INTO public.role_permissions (company_id, role_id, permission_code)
         SELECT $1, $2, p FROM unnest(ARRAY['projects.manage', 'sale_prices.view', 'tasks.manage', 'chatter.post', 'drive.view']) AS p
         ON CONFLICT DO NOTHING`,
        [A.companyId, A.roleIds.production],
      ),
    );
    activityTypeId = (
      await t.asAdmin((q) => q<{ id: string }>(`SELECT id::text AS id FROM public.activity_types WHERE company_id = $1 AND key = 'todo' LIMIT 1`, [A.companyId]))
    )[0]!.id;
    const folder = (
      await t.asAdmin((q) => q<{ id: string }>(`SELECT id::text AS id FROM public.drive_folders WHERE company_id = $1 AND system_key = 'projets'`, [A.companyId]))
    )[0]!.id;
    // Give production read access on the projets folder so folder access does not mask the record rule.
    await t.asUser(owner, (q) =>
      q(`SELECT app.drive_set_folder_access($1, $2::jsonb)`, [
        folder,
        JSON.stringify([{ role_id: A.roleIds.production, level: 'read' }]),
      ]),
    );

    // Seed notes, activities, and linked Drive documents on siteA, siteB, taskSiteB, regProject, and taskReg.
    for (const [type, id, label] of [
      ['project', siteA, 'Note Site A'],
      ['project', siteB, 'Note secrète Site B'],
      ['project_task', taskSiteB, 'Note secrète Tâche B'],
      ['project', regProject, 'Note Projet Interne'],
      ['project_task', taskReg, 'Note Tâche Projet'],
    ] as const) {
      await t.asUser(owner, (q) => q(`SELECT app.post_note($1, $2, $3, $4)`, [type, id, label, randomUUID()]));
      await t.asUser(owner, (q) =>
        q(`SELECT app.plan_activity($1, $2, $3, $4, '', current_date, $5, $6)`, [type, id, activityTypeId, `Act ${label}`, A.userIds.owner, randomUUID()]),
      );
    }

    docSiteA = await linkDoc(folder, 'Plan Site A.pdf', siteA);
    docSiteB = await linkDoc(folder, 'Budget secret Site B.pdf', siteB);
    docReg = await linkDoc(folder, 'Plan Projet Interne.pdf', regProject);
  });

  it('production (has projects.manage + tasks.manage + chatter.post + drive.view, NO sites.view_all) gets not_found on hidden chantier B and its tasks, and cannot see linked Drive docs', async () => {
    const prodCtx = as('production');

    for (const [type, id] of [
      ['project', siteB],
      ['project_task', taskSiteB],
    ] as const) {
      await expect(
        t.asUser(prodCtx, (q) => q(`SELECT * FROM app.record_thread($1, $2, NULL, NULL, 20, NULL)`, [type, id])),
        `record_thread ${type}`,
      ).rejects.toThrow('not_found');
      await expect(
        t.asUser(prodCtx, (q) => q(`SELECT app.post_note($1, $2, 'Intrusion', $3)`, [type, id, randomUUID()])),
        `post_note ${type}`,
      ).rejects.toThrow('not_found');
      await expect(
        t.asUser(prodCtx, (q) => q(`SELECT * FROM app.record_activities($1, $2)`, [type, id])),
        `record_activities ${type}`,
      ).rejects.toThrow('not_found');
    }

    // Linked Drive document of hidden chantier B is hidden via app._chatter_visible -> drive_doc_visible.
    const visibleDocs = (
      await t.asUser(prodCtx, (q) => q<{ id: string }>(`SELECT id::text AS id FROM public.drive_documents WHERE id = ANY($1::uuid[])`, [[docSiteB, docReg]]))
    ).map((r) => r.id);
    expect(visibleDocs).not.toContain(docSiteB);
    expect(visibleDocs).toEqual([docReg]);
  });

  it('production still reads/posts chatter and sees linked Drive docs for visible regular projects and tasks, and for a chantier once added as member', async () => {
    const prodCtx = as('production');

    for (const [type, id] of [
      ['project', regProject],
      ['project_task', taskReg],
    ] as const) {
      const th = await t.asUser(prodCtx, (q) => q(`SELECT * FROM app.record_thread($1, $2, NULL, NULL, 20, NULL)`, [type, id]));
      expect(th.length).toBeGreaterThan(0);
      await t.asUser(prodCtx, (q) => q(`SELECT app.post_note($1, $2, 'OK prod', $3)`, [type, id, randomUUID()]));
      const acts = await t.asUser(prodCtx, (q) => q(`SELECT * FROM app.record_activities($1, $2)`, [type, id]));
      expect(acts.length).toBeGreaterThan(0);
    }

    // Adding production as member of siteA grants visibility to siteA chatter & docs while siteB stays hidden.
    await t.asUser(as('owner'), (q) =>
      q(`SELECT app.set_chantier_members($1, $2::jsonb)`, [
        siteA,
        JSON.stringify([
          { user_id: A.userIds.chef_chantier, role: 'chef' },
          { user_id: A.userIds.production, role: 'chef' },
        ]),
      ]),
    );
    try {
      const thA = await t.asUser(prodCtx, (q) => q(`SELECT * FROM app.record_thread('project', $1, NULL, NULL, 20, NULL)`, [siteA]));
      expect(thA.length).toBeGreaterThan(0);
      const visibleDocs = (
        await t.asUser(prodCtx, (q) => q<{ id: string }>(`SELECT id::text AS id FROM public.drive_documents WHERE id = ANY($1::uuid[])`, [[docSiteA, docSiteB]]))
      ).map((r) => r.id);
      expect(visibleDocs).toEqual([docSiteA]);
    } finally {
      await t.asUser(as('owner'), (q) =>
        q(`SELECT app.set_chantier_members($1, $2::jsonb)`, [
          siteA,
          JSON.stringify([{ user_id: A.userIds.chef_chantier, role: 'chef' }]),
        ]),
      );
    }
  });
});

