// X1-001 (0235): API-level verification that:
//   - chef_chantier cannot bypass chantier site-membership isolation via projects.list/get/aggregate
//     or tasks.list/get/aggregate/calendar/task_stages.list;
//   - worker and driver cannot enumerate company projects, customer names, or tasks.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedCatalog, seedCompany, seedPartners, type Role, type SeededCompany, type SeededPartners } from '../../db/src/seed.js';
import { createTestDb, type TestDb } from '../../db/src/testing.js';
import type { DbPool } from '../src/db.js';
import type { Session, SessionResolver } from '../src/executor.js';
import { buildServer } from '../src/server.js';
import { bearer, poolFor, testConfig } from './helpers.js';

let t: TestDb;
let A: SeededCompany;
let partners: SeededPartners;
let pool: DbPool;
let app: ReturnType<typeof buildServer>;
let siteA = '';
let siteB = '';
let regProject = '';
let taskSiteA = '';
let taskSiteB = '';
let taskReg = '';

const contexts = new Map<string, Omit<Session, 'pinVerifiedAt'>>();
const sessions: SessionResolver = async (_c, token) => {
  const c = contexts.get(token);
  return c ? { ...c, pinVerifiedAt: new Date() } : null;
};
const tok = (role: Role) => {
  const k = `${A.companyId}.${role}`;
  contexts.set(k, { userId: A.userIds[role], companyId: A.companyId, deviceId: A.deviceId, isShop: false });
  return k;
};
async function data<T>(name: string, token: string, payload: object = {}): Promise<T> {
  const res = await app.inject({ method: 'POST', url: `/v1/op/${name}`, headers: bearer(token), payload });
  if (res.statusCode !== 200) throw new Error(`${name}: ${res.statusCode} ${res.body}`);
  return (res.json() as { data: T }).data;
}

type Page<R> = { rows: R[]; total: number };

beforeAll(async () => {
  t = await createTestDb();
  A = await seedCompany(t, 'BTP Atlas');
  await seedCatalog(t, A.companyId);
  partners = await seedPartners(t, A);
  pool = poolFor(t, 4);
  app = buildServer({ db: pool, config: testConfig(), sessions });
  await app.ready();

  const owner = tok('owner');
  siteA = (await data<{ id: string }>('chantiers.create', owner, { clientEventId: randomUUID(), name: 'Chantier Atlas 1' })).id;
  siteB = (await data<{ id: string }>('chantiers.create', owner, { clientEventId: randomUUID(), name: 'Chantier Atlas Résidence 3' })).id;
  await data('chantiers.set_members', owner, {
    projectId: siteA,
    members: [{ userId: A.userIds.chef_chantier, role: 'chef' }],
  });
  regProject = (
    await data<{ id: string }>('projects.create', owner, {
      clientEventId: randomUUID(),
      name: 'Projet Siège',
      customerId: partners.customer,
    })
  ).id;

  taskSiteA = (await data<{ id: string }>('tasks.create', owner, { clientEventId: randomUUID(), projectId: siteA, title: 'Tâche A', deadline: '2026-11-25' })).id;
  taskSiteB = (await data<{ id: string }>('tasks.create', owner, { clientEventId: randomUUID(), projectId: siteB, title: 'Tâche B', deadline: '2026-11-25' })).id;
  taskReg = (await data<{ id: string }>('tasks.create', owner, { clientEventId: randomUUID(), projectId: regProject, title: 'Tâche Siège', deadline: '2026-11-25' })).id;
});

afterAll(async () => {
  await app.close();
  await pool.end();
  await t.db.close();
});

describe('X1-001: API projects & tasks site visibility and role access', () => {
  it('chef_chantier sees assigned siteA via projects/tasks ops, never hidden siteB or regular projects', async () => {
    const chief = tok('chef_chantier');

    const list = await data<Page<{ id: string; name: string }>>('projects.list', chief, {});
    expect(list.rows.map((r) => r.id)).toEqual([siteA]);
    expect(list.total).toBe(1);

    expect(await data<Record<string, unknown> | null>('projects.get', chief, { projectId: siteA })).toMatchObject({ id: siteA, name: 'Chantier Atlas 1' });
    expect(await data<Record<string, unknown> | null>('projects.get', chief, { projectId: siteB })).toBeNull();
    expect(await data<Record<string, unknown> | null>('projects.get', chief, { projectId: regProject })).toBeNull();

    const agg = await data<{ byStatus: { status: string; count: number }[] }>('projects.aggregate', chief, {});
    expect(agg.byStatus.reduce((s, r) => s + r.count, 0)).toBe(1);

    const tasks = await data<Page<{ id: string }>>('tasks.list', chief, {});
    expect(tasks.rows.map((r) => r.id)).toEqual([taskSiteA]);
    expect(await data('tasks.get', chief, { taskId: taskSiteB })).toBeNull();
    expect(await data('tasks.get', chief, { taskId: taskReg })).toBeNull();

    const cal = await data<{ id: string }[]>('tasks.calendar', chief, { from: '2026-11-01', to: '2026-12-01' });
    expect(cal.map((r) => r.id)).toEqual([taskSiteA]);

    const stagesB = await data<unknown[]>('task_stages.list', chief, { projectId: siteB });
    expect(stagesB).toEqual([]);
  });

  it('worker and driver cannot enumerate company projects, customer names, or tasks', async () => {
    for (const role of ['worker', 'driver'] as const) {
      const tkn = tok(role);

      const list = await data<Page<{ id: string }>>('projects.list', tkn, {});
      expect([role, list.rows, list.total]).toEqual([role, [], 0]);

      expect([role, await data('projects.get', tkn, { projectId: siteA })]).toEqual([role, null]);
      expect([role, await data('projects.get', tkn, { projectId: siteB })]).toEqual([role, null]);
      expect([role, await data('projects.get', tkn, { projectId: regProject })]).toEqual([role, null]);

      const agg = await data<{ byStatus: unknown[]; byHealth: unknown[] }>('projects.aggregate', tkn, {});
      expect([role, agg]).toEqual([role, { byStatus: [], byHealth: [] }]);

      const tasks = await data<Page<{ id: string }>>('tasks.list', tkn, {});
      expect([role, tasks.rows, tasks.total]).toEqual([role, [], 0]);

      expect([role, await data('tasks.get', tkn, { taskId: taskReg })]).toEqual([role, null]);
      expect([role, await data('task_stages.list', tkn, { projectId: regProject })]).toEqual([role, []]);
    }
  });

  it('owner and admin see all projects; ventes and production see regular project (ventes with customerName)', async () => {
    const ownerList = await data<Page<{ id: string }>>('projects.list', tok('owner'), {});
    expect(ownerList.rows.map((r) => r.id).sort()).toEqual([regProject, siteA, siteB].sort());

    const adminList = await data<Page<{ id: string }>>('projects.list', tok('admin'), {});
    expect(adminList.rows.map((r) => r.id).sort()).toEqual([regProject, siteA, siteB].sort());

    const ventesList = await data<Page<{ id: string; customerName: string | null }>>('projects.list', tok('ventes'), {});
    expect(ventesList.rows.map((r) => [r.id, r.customerName])).toEqual([[regProject, 'Client 1']]);

    const prodList = await data<Page<{ id: string; customerName: string | null }>>('projects.list', tok('production'), {});
    expect(prodList.rows.map((r) => [r.id, r.customerName])).toEqual([[regProject, null]]);
  });
});
