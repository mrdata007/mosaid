// Release-bar API flow tests: SERVICES PROJECTS & TIMESHEETS
// Covers workflow catalogue row for:
//   - Services project & task creation -> timesheet draft logging, edit/delete draft, self-only log wall
//     -> approver validation (freezes line with 409 immutable_row) -> project sheet actuals & gross margin
//     -> costs.view privacy wall (production/admin see null labour costs; admin gets 403 on projects.sheet)
// Synthetic Moroccan test values only.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  seedCatalog,
  seedCompany,
  seedPartners,
  seedProduction,
  type Role,
  type SeededCompany,
  type SeededPartners,
  type SeededProduction,
} from '../../db/src/seed.js';
import { createTestDb, type TestDb } from '../../db/src/testing.js';
import type { DbPool } from '../src/db.js';
import type { Session, SessionResolver } from '../src/executor.js';
import { buildServer } from '../src/server.js';
import { bearer, poolFor, testConfig, mirrorSessions } from './helpers.js';

let t: TestDb;
let A: SeededCompany;
let B: SeededCompany;
let prod: SeededProduction;
let partners: SeededPartners;
let pool: DbPool;
let app: ReturnType<typeof buildServer>;
let pointeurUserId = '';
let pointeurEmpId = '';

const contexts = new Map<string, Omit<Session, 'pinVerifiedAt'>>();
const sessions: SessionResolver = async (_conn, token) => {
  const c = contexts.get(token);
  return c ? { ...c, pinVerifiedAt: new Date() } : null;
};
const tok = (co: SeededCompany, role: Role): string => {
  const key = `${co.companyId}.${role}`;
  contexts.set(key, { userId: co.userIds[role], companyId: co.companyId, deviceId: co.deviceId, isShop: false });
  return key;
};

async function op(name: string, token: string, payload: object = {}) {
  const res = await app.inject({ method: 'POST', url: `/v1/op/${name}`, headers: bearer(token), payload });
  return { status: res.statusCode, body: res.json() as { data?: unknown; code?: string } };
}
async function data<T>(name: string, token: string, payload: object = {}): Promise<T> {
  const r = await op(name, token, payload);
  if (r.status !== 200) throw new Error(`${name} -> ${r.status} ${JSON.stringify(r.body)}`);
  return r.body.data as T;
}

beforeAll(async () => {
  t = await createTestDb();
  A = await seedCompany(t, 'Bureau Études Services Fictif A');
  B = await seedCompany(t, 'Bureau Études Services Fictif B');
  await seedCatalog(t, A.companyId);
  prod = await seedProduction(t, A.companyId);
  partners = await seedPartners(t, A);

  await t.asAdmin(async (q) => {
    const roleId = (
      await q<{ id: string }>(`INSERT INTO company_roles (company_id, name) VALUES ($1, 'Consultant temps') RETURNING id::text AS id`, [A.companyId])
    )[0]!.id;
    await q(`INSERT INTO role_permissions (company_id, role_id, permission_code) VALUES ($1, $2, 'timesheets.log')`, [A.companyId, roleId]);
    pointeurUserId = (await q<{ id: string }>(`INSERT INTO users (display_name) VALUES ('Karim Consultant Fictif') RETURNING id::text AS id`))[0]!.id;
    await q('INSERT INTO memberships (company_id, user_id, role_id) VALUES ($1, $2, $3)', [A.companyId, pointeurUserId, roleId]);
    pointeurEmpId = (
      await q<{ id: string }>(
        `INSERT INTO employees (company_id, display_name, face_photo_path, hourly_cost_centimes, user_id)
         VALUES ($1, 'Karim Consultant Fictif', 'test/e3.jpg', 3000, $2) RETURNING id::text AS id`,
        [A.companyId, pointeurUserId],
      )
    )[0]!.id;
  });
  contexts.set('pointeur', { userId: pointeurUserId, companyId: A.companyId, deviceId: A.deviceId, isShop: false });

  pool = poolFor(t, 4);
  app = buildServer({ db: pool, config: testConfig(), sessions: mirrorSessions(sessions) });
  await app.ready();
}, 300_000);

afterAll(async () => {
  await app?.close();
  await pool?.end();
  await t?.db.close();
});

describe('release-projects-timesheets: Services project & timesheet lifecycle', () => {
  it('files projects by revision, excludes inactive drafts from lists and totals, and keeps restoration company-scoped', async () => {
    const owner = tok(A, 'owner');
    const { id: projectId } = await data<{ id: string }>('projects.create', owner, {
      clientEventId: randomUUID(), name: 'TEST dossier de chantier',
    });
    const inList = async (filters: string[]) => {
      const page = await data<{ rows: { id: string }[] }>('projects.list', owner, { filters });
      return page.rows.some(row => row.id === projectId);
    };
    const count = async () => {
      const totals = await data<{ byStatus: { status: string; count: number }[] }>('projects.aggregate', owner);
      return totals.byStatus.find(x => x.status === 'draft')?.count ?? 0;
    };
    const detail = () => data('projects.get', owner, { projectId });
    const change = (action: string, version: number) => ({ clientEventId: randomUUID(), projectId, action, version });
    const initial = await count();
    const archive = change('archive', 0);
    expect(await inList([])).toBe(true);
    expect(await inList(['archived'])).toBe(false);
    expect((await op('projects.set_filing', tok(A, 'worker'), archive)).status).toBe(403);
    expect((await op('projects.set_filing', tok(B, 'owner'), archive)).status).toBe(404);
    expect(await data('projects.set_filing', owner, archive)).toEqual({ id: projectId });
    expect(await data('projects.set_filing', owner, archive)).toEqual({ id: projectId });
    expect(await detail()).toMatchObject({ filingState: 'archived', filingVersion: 1, status: 'draft' });
    expect(await inList([])).toBe(false);
    expect(await inList(['archived'])).toBe(true);
    expect(await count()).toBe(initial - 1);
    expect(await op('projects.set_filing', owner, change('restore', 0))).toMatchObject({ status: 409, body: { code: 'value_changed' } });
    await data('projects.set_filing', owner, change('restore', 1));
    expect(await count()).toBe(initial);
    await data('projects.set_filing', owner, change('remove', 2));
    expect(await detail()).toMatchObject({ filingState: 'removed', filingVersion: 3 });
    const archived = await data<{ rows: { id: string; filingState: string }[] }>('projects.list', owner, { filters: ['archived'] });
    expect(archived.rows.find(row => row.id === projectId)).toMatchObject({ filingState: 'removed' });
    const visible = await data<{ rows: { id: string }[] }>('projects.list', tok(A, 'production'), { filters: ['archived'] });
    expect(visible.rows.some(row => row.id === projectId)).toBe(false);
    expect(await data('projects.get', tok(A, 'production'), { projectId })).toBeNull();
    expect(await inList([])).toBe(false);
    await data('projects.set_filing', owner, change('restore', 3));
    expect(await detail()).toMatchObject({ filingState: 'active', filingVersion: 4 });
    expect(await inList([])).toBe(true);
  });

  it('limits project collaborators to internal members and authorized project managers', async () => {
    const owner = tok(A, 'owner');
    const { id: projectId } = await data<{ id: string }>('projects.create', owner, {
      clientEventId: randomUUID(), name: 'TEST équipe projet',
    });
    const userId = A.userIds.worker;
    const list = () => data<{ userId: string; assigned: boolean; revision: number }[]>('projects.collaborators', owner, { projectId });
    const change = { projectId, clientEventId: randomUUID(), userId, revision: 0, assigned: true };
    expect((await list()).find(p => p.userId === userId)).toMatchObject({ assigned: false, revision: 0 });
    expect((await op('projects.collaborators', tok(A, 'worker'), { projectId })).status).toBe(403);
    expect((await op('projects.set_collaborator', tok(A, 'worker'), change)).status).toBe(403);
    expect((await op('projects.collaborators', tok(B, 'owner'), { projectId })).status).toBe(404);
    expect((await op('projects.set_collaborator', owner, { ...change, userId: B.userIds.worker })).status).toBe(404);
    expect(await data('projects.set_collaborator', owner, change)).toEqual({ id: projectId });
    expect((await list()).find(p => p.userId === userId)).toMatchObject({ assigned: true, revision: 1 });
    await data('projects.set_collaborator', owner, { ...change, clientEventId: randomUUID(), revision: 1, assigned: false });
    expect((await list()).find(p => p.userId === userId)).toMatchObject({ assigned: false, revision: 2 });
  });

  it('project timesheets: create service project & task, log/edit/delete draft timesheets, validate to freeze labour cost into project sheet & margin, and enforce costs.view wall', async () => {
    const ownerA = tok(A, 'owner');
    const prodA = tok(A, 'production');
    const adminA = tok(A, 'admin');
    const ownerB = tok(B, 'owner');

    // 1. Create and accept a Services project with 5 000 DH HT sale price (6 000 DH TTC, 1 000 DH TVA)
    const { id: projectId } = await data<{ id: string }>('projects.create', ownerA, {
      clientEventId: randomUUID(),
      name: 'Audit Énergétique Fictif',
      customerId: partners.customer,
      managerUserId: A.userIds.production,
      allocatedMinutes: 600,
    });
    await data('projects.accept', ownerA, { projectId, salePriceCentimes: 600_000, saleVatCentimes: 100_000 });

    // Create task on project
    const { id: taskId } = await data<{ id: string }>('tasks.create', prodA, {
      clientEventId: randomUUID(),
      projectId,
      title: 'Relevé terrain & rapport',
      assigneeIds: [pointeurEmpId],
      deadline: '2026-06-15',
    });
    expect(await data('tasks.get', prodA, { taskId })).toMatchObject({ projectId, projectStatus: 'accepted' });

    // 2. Consultant with timesheets.log logs own draft line, updates it, deletes a scratch draft, and cannot log for another employee
    const ownLine = (
      await data<{ id: string }>('timesheets.log', 'pointeur', {
        clientEventId: randomUUID(),
        projectId,
        taskId,
        workDate: '2026-03-03',
        minutes: 45,
      })
    ).id;
    await data('timesheets.update', 'pointeur', { lineId: ownLine, fields: { minutes: 60 } });

    const scratchLine = (
      await data<{ id: string }>('timesheets.log', 'pointeur', {
        clientEventId: randomUUID(),
        projectId,
        taskId,
        workDate: '2026-03-03',
        minutes: 15,
      })
    ).id;
    await data('timesheets.delete_draft', 'pointeur', { lineId: scratchLine });

    expect(
      await op('timesheets.log', 'pointeur', {
        clientEventId: randomUUID(),
        employeeId: prod.e1,
        projectId,
        workDate: '2026-03-03',
        minutes: 60,
      }),
    ).toEqual({ status: 403, body: { code: 'forbidden_role' } });

    // Owner logs a line for E1 (120 min @ 60 DH/h = 120 DH = 12 000 centimes)
    const e1Line = (
      await data<{ id: string }>('timesheets.log', ownerA, {
        clientEventId: randomUUID(),
        employeeId: prod.e1,
        projectId,
        workDate: '2026-03-04',
        minutes: 120,
      })
    ).id;

    // 3. Draft lines change nothing on projects.sheet; production sees null labourCentimes (no costs.view)
    const beforeSheet = await data<{ actual: { labourCentimes: number; timesheetMinutes: number } }>('projects.sheet', ownerA, { projectId });
    expect(beforeSheet.actual).toMatchObject({ labourCentimes: 0, timesheetMinutes: 0 });
    const prodList = await data<{ rows: { labourCentimes: number | null }[]; total: number }>('timesheets.list', prodA, { filters: ['draft'] });
    expect(prodList.total).toBe(2);
    expect(prodList.rows.every((r) => r.labourCentimes === null)).toBe(true);

    // 4. Approver validates both lines -> frozen (409 immutable_row on update) & rolled into projects.sheet
    expect(await data('timesheets.validate', prodA, { lineIds: [ownLine, e1Line] })).toEqual({ validated: 2 });
    expect(await op('timesheets.update', ownerA, { lineId: ownLine, fields: { minutes: 90 } })).toEqual({ status: 409, body: { code: 'immutable_row' } });

    // Aggregate shows 180 validated minutes across both employees
    const agg = await data<{ employeeName: string; validatedMinutes: number }[]>('timesheets.aggregate', prodA, { projectId });
    expect(agg.reduce((sum, r) => sum + r.validatedMinutes, 0)).toBe(180);

    // Sheet actuals: Karim 60 min @ 30 DH/h (3 000 c) + E1 120 min @ 60 DH/h (12 000 c) = 15 000 c; sale HT 500 000 c -> margin 485 000 c (9700 bp)
    const afterSheet = await data<{ actual: Record<string, unknown> }>('projects.sheet', ownerA, { projectId });
    expect(afterSheet.actual).toMatchObject({
      timesheetMinutes: 180,
      timesheetLabourCentimes: 15_000,
      labourCentimes: 15_000,
      totalCostCentimes: 15_000,
      grossMarginCentimes: 485_000,
      grossMarginBp: 9700,
    });

    // 5. costs.view & tenant walls: admin refused 403 on projects.sheet; company B sees null on projects.get
    expect(await op('projects.sheet', adminA, { projectId })).toEqual({ status: 403, body: { code: 'forbidden_role' } });
    expect(await data('projects.get', ownerB, { projectId })).toBeNull();
  });
});
