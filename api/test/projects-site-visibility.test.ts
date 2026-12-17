// X1-001 (0235): API-level verification that:
//   - chef_chantier cannot bypass chantier site-membership isolation via projects.list/get/aggregate
//     or tasks.list/get/aggregate/calendar/task_stages.list;
//   - worker and driver cannot enumerate company projects, customer names, or tasks.
// 0250: readers of linked documents (rep, magasin, finance, ventes, production) see every project's
//   name; tasks, minutes, prices and costs stay behind the details rule.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedCatalog, seedCompany, seedPartners, seedProduction, type Role, type SeededCompany, type SeededPartners, type SeededProduction } from '../../db/src/seed.js';
import { createTestDb, type TestDb } from '../../db/src/testing.js';
import type { DbPool } from '../src/db.js';
import type { Session, SessionResolver } from '../src/executor.js';
import { buildServer } from '../src/server.js';
import { bearer, poolFor, testConfig, mirrorSessions } from './helpers.js';

let t: TestDb;
let A: SeededCompany;
let partners: SeededPartners;
let prod: SeededProduction;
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
  prod = await seedProduction(t, A.companyId);
  pool = poolFor(t, 4);
  app = buildServer({ db: pool, config: testConfig(), sessions: mirrorSessions(sessions) });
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

  it('owner and admin see all projects; ventes and production see every project NAME (0250) and the regular project in detail', async () => {
    const ownerList = await data<Page<{ id: string }>>('projects.list', tok('owner'), {});
    expect(ownerList.rows.map((r) => r.id).sort()).toEqual([regProject, siteA, siteB].sort());

    const adminList = await data<Page<{ id: string }>>('projects.list', tok('admin'), {});
    expect(adminList.rows.map((r) => r.id).sort()).toEqual([regProject, siteA, siteB].sort());

    const ventesList = await data<Page<{ id: string; customerName: string | null }>>('projects.list', tok('ventes'), {});
    expect(ventesList.rows.map((r) => [r.id, r.customerName]).sort()).toEqual(
      [
        [regProject, 'Client 1'],
        [siteA, null],
        [siteB, null],
      ].sort(),
    );

    const prodList = await data<Page<{ id: string; customerName: string | null }>>('projects.list', tok('production'), {});
    expect(prodList.rows.map((r) => r.id).sort()).toEqual([regProject, siteA, siteB].sort());
    expect(prodList.rows.every((r) => r.customerName === null)).toBe(true);
  });
});

describe('0250: project names for document readers through the API, details restricted', () => {
  type Proj = { id: string; name: string; allocatedMinutes: number | null; spentMinutes: number; taskCount: number; openTaskCount: number; salePriceCentimes: number | null };

  beforeAll(async () => {
    await data('projects.update', tok('owner'), {
      projectId: regProject,
      fields: { allocatedMinutes: 600, description: 'Marge serrée', managerUserId: A.userIds.owner, taskLabel: 'Lot' },
    });
    await data('projects.set_health', tok('owner'), { projectId: regProject, health: 'at_risk' });
  });

  it('rep, finance and magasin read every name; rep and magasin get no tasks, minutes or price (finance keeps the 0235 details of the regular project)', async () => {
    for (const role of ['rep', 'magasin', 'finance'] as const) {
      const list = await data<Page<Proj>>('projects.list', tok(role), {});
      expect([role, list.rows.map((r) => r.id).sort()]).toEqual([role, [regProject, siteA, siteB].sort()]);
      expect([role, list.rows.find((r) => r.id === siteB)?.name]).toEqual([role, 'Chantier Atlas Résidence 3']);
    }
    for (const role of ['rep', 'magasin'] as const) {
      const got = await data<Proj>('projects.get', tok(role), { projectId: regProject });
      expect([role, got]).toMatchObject([role, { id: regProject, name: 'Projet Siège', allocatedMinutes: null, spentMinutes: 0, taskCount: 0, openTaskCount: 0, salePriceCentimes: null }]);
      const list = await data<Page<Proj>>('projects.list', tok(role), {});
      expect([role, list.rows.find((r) => r.id === regProject)]).toMatchObject([role, { allocatedMinutes: null, spentMinutes: 0, openTaskCount: 0 }]);
      const tasks = await data<Page<{ id: string }>>('tasks.list', tok(role), {});
      expect([role, tasks.rows, tasks.total]).toEqual([role, [], 0]);
      expect([role, await data('tasks.get', tok(role), { taskId: taskReg })]).toEqual([role, null]);
      expect([role, await data('task_stages.list', tok(role), { projectId: regProject })]).toEqual([role, []]);
      const sheet = await app.inject({ method: 'POST', url: '/v1/op/projects.sheet', headers: bearer(tok(role)), payload: { projectId: regProject } });
      expect([role, sheet.statusCode]).toEqual([role, 403]);
    }
    // finance: details of the regular project (0235 list), not of the chantiers
    const fin = await data<Proj>('projects.get', tok('finance'), { projectId: regProject });
    expect(fin).toMatchObject({ allocatedMinutes: 600, taskCount: 1 });
    const finSite = await data<Proj>('projects.get', tok('finance'), { projectId: siteB });
    expect(finSite).toMatchObject({ name: 'Chantier Atlas Résidence 3', allocatedMinutes: null, taskCount: 0 });
    const finTasks = await data<Page<{ id: string }>>('tasks.list', tok('finance'), {});
    expect(finTasks.rows.map((r) => r.id)).toEqual([taskReg]);
  });

  it('worker (ouvrier) and chef de chantier: unchanged by 0250', async () => {
    expect((await data<Page<{ id: string }>>('projects.list', tok('worker'), {})).total).toBe(0);
    expect((await data<Page<{ id: string }>>('projects.list', tok('chef_chantier'), {})).rows.map((r) => r.id)).toEqual([siteA]);
    expect(await data('projects.get', tok('chef_chantier'), { projectId: regProject })).toBeNull();
  });
});

describe('0251: a sales.own-only rep gets the name and nothing else; aggregate counts follow the details rule', () => {
  it('projects.get / projects.list for the rep: id, number, name, status, createdAt; every other field blanked', async () => {
    const rep = tok('rep');
    const got = await data<Record<string, unknown>>('projects.get', rep, { projectId: regProject });
    expect(got).toMatchObject({
      id: regProject,
      name: 'Projet Siège',
      status: 'draft',
      photoPath: 'placeholder:web',
      filingState: null,
      filingVersion: null,
      health: null,
      customerId: null,
      customerName: null,
      managerUserId: null,
      managerName: null,
      allocatedMinutes: null,
      spentMinutes: 0,
      openTaskCount: 0,
      tagIds: [],
      acceptedAt: null,
      closedAt: null,
      description: '',
      taskLabel: null,
      cancelReason: null,
      salePriceCentimes: null,
      saleVatCentimes: null,
      taskCount: 0,
      quoteCount: null,
      orderCount: null,
      invoiceCount: null,
      documentCount: 0,
    });
    expect(typeof got.number).toBe('number');
    expect(typeof got.createdAt).toBe('string');
    // the owner still reads them all
    expect(await data('projects.get', tok('owner'), { projectId: regProject })).toMatchObject({
      health: 'at_risk',
      customerName: 'Client 1',
      managerUserId: A.userIds.owner,
      allocatedMinutes: 600,
      description: 'Marge serrée',
      taskLabel: 'Lot',
    });

    const list = await data<Page<Record<string, unknown>>>('projects.list', rep, {});
    const row = list.rows.find((r) => r.id === regProject);
    expect(row).toMatchObject({
      name: 'Projet Siège',
      status: 'draft',
      photoPath: 'placeholder:web',
      health: null,
      customerId: null,
      customerName: null,
      managerUserId: null,
      managerName: null,
      allocatedMinutes: null,
      spentMinutes: 0,
      openTaskCount: 0,
      tagIds: [],
      acceptedAt: null,
      closedAt: null,
    });
    // search, groups and filters cannot reveal a blanked field
    const byCustomer = await data<Page<{ id: string }>>('projects.list', rep, { search: { field: 'customer', text: 'Client' } });
    expect(byCustomer.total).toBe(0);
    const mine = await data<Page<{ id: string }>>('projects.list', rep, { filters: ['mine'] });
    expect(mine.total).toBe(0);
    const grouped = await data<{ groups: { key: string | null; count: number }[] }>('projects.list', rep, { groupBy: 'health' });
    expect(grouped.groups).toEqual([expect.objectContaining({ key: null, count: 3 })]);
  });

  it('projects.aggregate counts only projects under the details rule', async () => {
    const total = async (role: Role) => {
      const a = await data<{ byStatus: { count: number }[]; byHealth: { count: number }[] }>('projects.aggregate', tok(role), {});
      return [a.byStatus.reduce((n, r) => n + r.count, 0), a.byHealth.reduce((n, r) => n + r.count, 0)];
    };
    expect(await total('owner')).toEqual([3, 3]);
    expect(await total('rep')).toEqual([0, 0]); // names of all 3, details of none
    expect(await total('magasin')).toEqual([0, 0]);
    expect(await total('finance')).toEqual([1, 1]); // the regular project only
    expect(await total('chef_chantier')).toEqual([1, 1]); // his chantier
  });
});

describe('R2-T12-001 (0404): API project, task, and timesheet RPCs enforce chantier site-membership isolation', () => {
  let pmToken = '';
  let closableVisible = '';

  async function postOp(name: string, token: string, payload: object) {
    return app.inject({ method: 'POST', url: `/v1/op/${name}`, headers: bearer(token), payload });
  }

  beforeAll(async () => {
    const owner = { userId: A.userIds.owner, companyId: A.companyId, deviceId: A.deviceId };
    const pmRoleId = (
      await t.asUser(owner, (q) => q<{ id: string }>(`SELECT app.create_role('PM Site Scoped API')::text AS id`))
    )[0]!.id;
    await t.asUser(owner, (q) =>
      q(`SELECT app.set_role_permissions($1, $2::text[])`, [
        pmRoleId,
        ['projects.manage', 'tasks.manage', 'costs.view', 'timesheets.log', 'timesheets.approve', 'projects.close'],
      ]),
    );
    const pmUserId = randomUUID();
    await t.asAdmin(async (q) => {
      await q(`INSERT INTO public.users (id, display_name) VALUES ($1, 'PM Scoped API')`, [pmUserId]);
      await q(`INSERT INTO public.memberships (company_id, user_id, role_id, active) VALUES ($1, $2, $3, true)`, [
        A.companyId,
        pmUserId,
        pmRoleId,
      ]);
    });
    // Member of siteA ONLY, NOT siteB, and NO sites.view_all.
    await data('chantiers.set_members', tok('owner'), {
      projectId: siteA,
      members: [
        { userId: A.userIds.chef_chantier, role: 'chef' },
        { userId: pmUserId, role: 'chef' },
      ],
    });
    pmToken = `${A.companyId}.pm_scoped`;
    contexts.set(pmToken, { userId: pmUserId, companyId: A.companyId, deviceId: A.deviceId, isShop: false });

    closableVisible = (
      await data<{ id: string }>('projects.create', tok('owner'), {
        clientEventId: randomUUID(),
        name: 'Projet Closable API',
      })
    ).id;
    await data('projects.accept', tok('owner'), {
      projectId: closableVisible,
      salePriceCentimes: 120000,
      saleVatCentimes: 20000,
    });
  });

  it('returns 404 not_found on hidden chantier B for journal, sheet, cost_lines, update, set_health, tasks.create, timesheets.log, projects.close', async () => {
    const calls: [string, object][] = [
      ['projects.journal', { projectId: siteB }],
      ['projects.sheet', { projectId: siteB }],
      ['projects.cost_lines', { projectId: siteB }],
      ['projects.update', { projectId: siteB, fields: { description: 'tampered' } }],
      ['projects.set_health', { projectId: siteB, health: 'off_track' }],
      ['tasks.create', { clientEventId: randomUUID(), projectId: siteB, title: 'Injected' }],
      ['tasks.update', { taskId: taskSiteB, fields: { title: 'Tampered' } }],
      [
        'timesheets.log',
        {
          clientEventId: randomUUID(),
          employeeId: prod.e1,
          projectId: siteB,
          workDate: '2026-11-20',
          minutes: 60,
          note: 'injected',
        },
      ],
      ['projects.close', { projectId: siteB }],
    ];
    for (const [op, payload] of calls) {
      const res = await postOp(op, pmToken, payload);
      expect([op, res.statusCode, (res.json() as { code?: string }).code]).toEqual([op, 404, 'not_found']);
    }
  });

  it('succeeds on visible chantier siteA and regular projects for the same operations', async () => {
    const journal = await data<unknown[]>('projects.journal', pmToken, { projectId: siteA });
    expect(journal.length).toBeGreaterThan(0);
    const sheet = await data<Record<string, unknown>>('projects.sheet', pmToken, { projectId: siteA });
    expect(sheet).toHaveProperty('actual');
    const costLines = await data<unknown[]>('projects.cost_lines', pmToken, { projectId: siteA });
    expect(Array.isArray(costLines)).toBe(true);
    await data('projects.update', pmToken, { projectId: siteA, fields: { description: 'Maj PM' } });
    await data('projects.set_health', pmToken, { projectId: siteA, health: 'on_track' });
    const task = await data<{ id: string }>('tasks.create', pmToken, {
      clientEventId: randomUUID(),
      projectId: siteA,
      title: 'Tâche PM API',
    });
    expect(task.id).toBeTruthy();
    await data('tasks.update', pmToken, { taskId: task.id, fields: { title: 'Tâche PM API 2' } });
    const ts = await data<{ id: string }>('timesheets.log', pmToken, {
      clientEventId: randomUUID(),
      employeeId: prod.e1,
      projectId: siteA,
      taskId: task.id,
      workDate: '2026-11-20',
      minutes: 45,
      note: 'ok',
    });
    expect(ts.id).toBeTruthy();
    await data('projects.close', pmToken, { projectId: closableVisible });
  });
});


describe('R2-T11-001 (0405): API chatter and linked Drive docs enforce app.can_see_project', () => {
  let docSiteB = '';
  let docReg = '';

  const call = async (name: string, token: string, payload: object) => {
    const res = await app.inject({ method: 'POST', url: `/v1/op/${name}`, headers: bearer(token), payload });
    return { status: res.statusCode, body: res.json() as Record<string, unknown> };
  };

  const seedLinkedDoc = async (folder: string, name: string, recordId: string): Promise<string> => {
    const ownerCtx = { userId: A.userIds.owner, companyId: A.companyId, deviceId: A.deviceId };
    const fileId = randomUUID();
    const sha = `${fileId.replace(/-/g, '')}${fileId.replace(/-/g, '')}`;
    const key = (
      await t.asUser(ownerCtx, (q) => q<{ v: string }>(`SELECT key_id::text AS v FROM app.drive_upload_key(gen_random_uuid(), $1)`, [`k1:${'A'.repeat(80)}`]))
    )[0]!.v;
    await t.asUser(ownerCtx, (q) =>
      q(`SELECT app.register_file($1, 'drive', 'application/pdf', 100, $2, 'aesgcm-v1', $3)`, [fileId, sha, key]),
    );
    return (
      await t.asUser(ownerCtx, (q) =>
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
    const owner = tok('owner');
    const ownerCtx = { userId: A.userIds.owner, companyId: A.companyId, deviceId: A.deviceId };
    // Grant production projects.manage + tasks.manage + chatter.post + drive.view (explicitly NO sites.view_all).
    await t.asAdmin((q) =>
      q(
        `INSERT INTO public.role_permissions (company_id, role_id, permission_code)
         SELECT $1, $2, p FROM unnest(ARRAY['projects.manage', 'sale_prices.view', 'tasks.manage', 'chatter.post', 'drive.view']) AS p
         ON CONFLICT DO NOTHING`,
        [A.companyId, A.roleIds.production],
      ),
    );
    const activityTypeId = (
      await t.asAdmin((q) => q<{ id: string }>(`SELECT id::text AS id FROM public.activity_types WHERE company_id = $1 AND key = 'todo' LIMIT 1`, [A.companyId]))
    )[0]!.id;
    const folder = (
      await t.asAdmin((q) => q<{ id: string }>(`SELECT id::text AS id FROM public.drive_folders WHERE company_id = $1 AND system_key = 'projets'`, [A.companyId]))
    )[0]!.id;
    await t.asUser(ownerCtx, (q) =>
      q(`SELECT app.drive_set_folder_access($1, $2::jsonb)`, [
        folder,
        JSON.stringify([{ role_id: A.roleIds.production, level: 'read' }]),
      ]),
    );

    for (const [recordType, recordId, body] of [
      ['project', siteB, 'Note confidentielle Chantier B'],
      ['project_task', taskSiteB, 'Note confidentielle Tâche B'],
      ['project', regProject, 'Note Projet Siège'],
      ['project_task', taskReg, 'Note Tâche Siège'],
    ] as const) {
      await data('notes.post', owner, { recordType, recordId, body, clientEventId: randomUUID() });
      await t.asUser(ownerCtx, (q) =>
        q(`SELECT app.plan_activity($1, $2, $3, $4, '', current_date, $5, $6)`, [recordType, recordId, activityTypeId, `Act ${body}`, A.userIds.owner, randomUUID()]),
      );
    }

    docSiteB = await seedLinkedDoc(folder, 'Secret Chantier B.pdf', siteB);
    docReg = await seedLinkedDoc(folder, 'Doc Projet Siège.pdf', regProject);
  });

  it('production (no sites.view_all, non-member of siteB) is blocked from chatter.thread, notes.post, activities.for_record, and drive.record_documents for hidden chantier B and its tasks', async () => {
    const prod = tok('production');

    for (const [recordType, recordId] of [
      ['project', siteB],
      ['project_task', taskSiteB],
    ] as const) {
      expect(await call('chatter.thread', prod, { recordType, recordId }), `chatter.thread ${recordType}`).toMatchObject({
        status: 404,
        body: { code: 'not_found' },
      });
      expect(
        await call('notes.post', prod, { recordType, recordId, body: 'Intrusion API', clientEventId: randomUUID() }),
        `notes.post ${recordType}`,
      ).toMatchObject({
        status: 404,
        body: { code: 'not_found' },
      });
      expect(await call('activities.for_record', prod, { recordType, recordId }), `activities.for_record ${recordType}`).toMatchObject({
        status: 404,
        body: { code: 'not_found' },
      });
      expect(await data<{ count: number; rows: unknown[] }>('drive.record_documents', prod, { recordType, recordId }), `drive.record_documents ${recordType}`).toEqual({
        count: 0,
        rows: [],
      });
    }
  });

  it('production still accesses chatter and linked Drive docs on visible regular project and task; owner still accesses siteB', async () => {
    const prod = tok('production');
    const owner = tok('owner');

    for (const [recordType, recordId] of [
      ['project', regProject],
      ['project_task', taskReg],
    ] as const) {
      expect((await call('chatter.thread', prod, { recordType, recordId })).status).toBe(200);
      expect((await call('notes.post', prod, { recordType, recordId, body: 'Note OK', clientEventId: randomUUID() })).status).toBe(200);
      expect((await call('activities.for_record', prod, { recordType, recordId })).status).toBe(200);
    }
    const prodDocs = await data<{ count: number; rows: { id: string }[] }>('drive.record_documents', prod, { recordType: 'project', recordId: regProject });
    expect(prodDocs.count).toBe(1);
    expect(prodDocs.rows.map((r) => r.id)).toEqual([docReg]);

    for (const [recordType, recordId] of [
      ['project', siteB],
      ['project_task', taskSiteB],
    ] as const) {
      expect((await call('chatter.thread', owner, { recordType, recordId })).status).toBe(200);
      expect((await call('activities.for_record', owner, { recordType, recordId })).status).toBe(200);
    }
    const ownerDocs = await data<{ count: number; rows: { id: string }[] }>('drive.record_documents', owner, { recordType: 'project', recordId: siteB });
    expect(ownerDocs.count).toBe(1);
    expect(ownerDocs.rows.map((r) => r.id)).toEqual([docSiteB]);
  });
});

