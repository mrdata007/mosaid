// 0151 (Gemini rights review, feature/plan-4b-web 2026-11-18): the Medium findings fixed in the
// database. Ids follow docs/reviews/feature-plan-4b-web-2026-11-18-gemini-rights-triage.md.
//   M1  tasks, their assignees and timesheet lines of a chantier project are read only by who may
//       see that site (app.can_see_site); workshop projects are unchanged.
// Test values only.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedCompany, type Role, type SeededCompany } from '../src/seed.js';
import { createTestDb, type TestDb, type UserCtx } from '../src/testing.js';

let t: TestDb;
let A: SeededCompany;
const as = (role: Role): UserCtx => ({ userId: A.userIds[role], companyId: A.companyId, deviceId: A.deviceId });
async function val<T>(c: UserCtx, sql: string, params: unknown[] = []): Promise<T> {
  const rows = await t.asUser(c, (q) => q<{ v: T }>(sql, params));
  return rows[0]!.v;
}
const rows = (c: UserCtx, sql: string, params: unknown[] = []) => t.asUser(c, (q) => q<{ p: string }>(sql, params));
const admin = <R>(sql: string, params: unknown[] = []) => t.asAdmin((q) => q<R & Record<string, unknown>>(sql, params));

let siteA = '';
let siteB = '';
let workshop = '';

beforeAll(async () => {
  t = await createTestDb();
  A = await seedCompany(t, 'Atelier Sites');
  const site = (name: string) =>
    val<string>(as('owner'), `SELECT app.create_chantier_once($1, NULL, $2, NULL, '{}'::jsonb, 'direct', NULL)::text AS v`, [randomUUID(), name]);
  siteA = await site('Site A');
  siteB = await site('Site B');
  workshop = await val<string>(as('owner'), `SELECT app.create_project('Atelier', 'test/p.jpg')::text AS v`);
  await t.asUser(as('owner'), (q) => q('SELECT app.set_chantier_members($1, $2::jsonb)', [siteA, JSON.stringify([{ user_id: A.userIds.chef_chantier, role: 'chef' }])]));
  const emp = (await admin<{ id: string }>(`INSERT INTO employees (company_id, display_name, face_photo_path, hourly_cost_centimes) VALUES ($1, 'Ouvrier', 'test/o.jpg', 3000) RETURNING id::text AS id`, [A.companyId]))[0]!.id;
  for (const p of [siteA, siteB, workshop]) {
    const task = await val<string>(as('owner'), `SELECT app.task_create_once(gen_random_uuid(), $1, 'Tâche', NULL, '{}'::jsonb)::text AS v`, [p]);
    await admin(`INSERT INTO project_task_assignees (company_id, task_id, employee_id) SELECT $1, $2, $3`, [A.companyId, task, emp]);
    await val<string>(as('owner'), `SELECT app.timesheet_log_once(gen_random_uuid(), $1, $2, NULL, '2026-03-03'::date, 30, 'x')::text AS v`, [emp, p]);
  }
});

afterAll(async () => {
  await t.db.close();
});

describe('M1 the site wall on tasks and timesheets', () => {
  const tasks = (c: UserCtx) => rows(c, 'SELECT DISTINCT project_id::text AS p FROM project_tasks ORDER BY 1').then((r) => r.map((x) => x.p).sort());
  const lines = (c: UserCtx) => rows(c, 'SELECT DISTINCT project_id::text AS p FROM timesheet_lines ORDER BY 1').then((r) => r.map((x) => x.p).sort());

  it('the chief of site A reads the tasks of site A and of the workshop, never of site B', async () => {
    const seen = await tasks(as('chef_chantier'));
    expect(seen).toContain(siteA);
    expect(seen).toContain(workshop);
    expect(seen).not.toContain(siteB);
    const assignees = await rows(
      as('chef_chantier'),
      'SELECT DISTINCT t.project_id::text AS p FROM project_task_assignees a JOIN project_tasks t ON t.id = a.task_id',
    );
    expect(assignees.map((r) => r.p)).not.toContain(siteB);
    const direct = await t.asUser(as('chef_chantier'), (q) =>
      q('SELECT a.task_id FROM project_task_assignees a WHERE a.task_id IN (SELECT id FROM project_tasks WHERE project_id = $1)', [siteB]),
    );
    expect(direct).toEqual([]);
  });

  it('production (no sites.view) keeps the workshop, loses the sites; admin and owner see all', async () => {
    expect(await tasks(as('production'))).toEqual([workshop]);
    expect(await lines(as('production'))).toEqual([workshop]);
    expect(await tasks(as('admin'))).toEqual([siteA, siteB, workshop].sort());
    expect(await lines(as('owner'))).toEqual([siteA, siteB, workshop].sort());
  });
});
