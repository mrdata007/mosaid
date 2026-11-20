// X1-001 (0235): projects / project_tasks / project_task_stages RLS enforces
//   1. chantier site-membership isolation (app.can_see_site) for projects that are chantiers;
//   2. role visibility for non-chantier projects (worker / driver / magasin cannot enumerate company
//      projects or tasks unless they are manager or assigned to a task on the project).
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedCatalog, seedCompany, seedPartners, seedProduction, type Role, type SeededCompany, type SeededPartners, type SeededProduction } from '../src/seed.js';
import { createTestDb, type TestDb, type UserCtx } from '../src/testing.js';

let t: TestDb;
let A: SeededCompany;
let partners: SeededPartners;
let prod: SeededProduction;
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
  await seedCatalog(t, A.companyId);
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
    for (const role of ['worker', 'driver', 'magasin'] as const) {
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
    for (const role of ['production', 'ventes'] as const) {
      const ids = (await t.asUser(as(role), (q) => q<{ id: string }>('SELECT id::text AS id FROM public.projects'))).map((r) => r.id);
      expect(ids, role).toContain(regProject);
      expect(ids, role).not.toContain(siteA);
      expect(ids, role).not.toContain(siteB);
    }
  });
});
