// PJ1 Projets (0066) through the API. Every op x every template role is the setup-ops matrix; here:
//   - a project made, listed, grouped, read (smart-button counts, sale price only with sale_prices.view)
//   - tasks: create in the first stage, drag after a card (server positions), closed stage -> done,
//     list filters / groups, aggregate, calendar, get with sub-tasks and assignees (faces, no wage)
//   - timesheets: log, list (own lines only for a timesheets.log-only role), À valider, validate, the
//     line frozen (409 immutable_row), labourCentimes null without costs.view
//   - the sheet (owner) follows the validated lines; 403 for admin (no costs.view); journal
//   - two concurrent drags on the same board through a real pool (Postgres 16 only)
//   - company wall and shop phone
// Test values only.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { SEED_DISPLAY_NAMES, seedCatalog, seedCompany, seedPartners, seedProduction, type Role, type SeededCompany, type SeededPartners, type SeededProduction } from '../../db/src/seed.js';
import { createTestDb, type TestDb } from '../../db/src/testing.js';
import type { DbPool } from '../src/db.js';
import type { Session, SessionResolver } from '../src/executor.js';
import { buildServer } from '../src/server.js';
import { bearer, onPg, poolFor, testConfig, mirrorSessions } from './helpers.js';
import { expectNoMoney } from './helpers/no-money.js';

let t: TestDb;
let A: SeededCompany;
let B: SeededCompany;
let prod: SeededProduction;
let partners: SeededPartners;
let pool: DbPool;
let app: ReturnType<typeof buildServer>;
let pointeur = '';
let E3 = '';

const contexts = new Map<string, Omit<Session, 'pinVerifiedAt'>>();
const sessions: SessionResolver = async (_c, token) => {
  const c = contexts.get(token);
  return c ? { ...c, pinVerifiedAt: new Date() } : null;
};
const tok = (c: SeededCompany, role: Role) => {
  const k = `${c.companyId}.${role}`;
  contexts.set(k, { userId: c.userIds[role], companyId: c.companyId, deviceId: c.deviceId, isShop: false });
  return k;
};
type Body = { data?: unknown; code?: string };
async function op(name: string, token: string, payload: object = {}): Promise<{ status: number; body: Body }> {
  const res = await app.inject({ method: 'POST', url: `/v1/op/${name}`, headers: bearer(token), payload });
  return { status: res.statusCode, body: res.json() as Body };
}
async function data<T>(name: string, token: string, payload: object = {}): Promise<T> {
  const r = await op(name, token, payload);
  if (r.status !== 200) throw new Error(`${name}: ${r.status} ${JSON.stringify(r.body)}`);
  return r.body.data as T;
}

type Stage = { id: string; name: string; position: number; isClosed: boolean; taskCount: number };
type Task = { id: string; title: string; stageId: string; position: number; state: string; assignees: { employeeId: string; name: string; facePhotoPath: string }[] };
type Page<R> = { rows: R[]; total: number; groups: { key: string | null; label: string | null; count: number }[]; totals: unknown };

let PRJ = '';
let stages: Stage[] = [];
const T: Record<string, string> = {};

beforeAll(async () => {
  t = await createTestDb();
  A = await seedCompany(t, 'Atelier A');
  B = await seedCompany(t, 'Atelier B');
  await seedCatalog(t, A.companyId);
  prod = await seedProduction(t, A.companyId);
  partners = await seedPartners(t, A);
  await t.asAdmin(async (q) => {
    const role = (await q<{ id: string }>(`INSERT INTO company_roles (company_id, name) VALUES ($1, 'Pointeur') RETURNING id::text AS id`, [A.companyId]))[0]!.id;
    await q(`INSERT INTO role_permissions (company_id, role_id, permission_code) VALUES ($1, $2, 'timesheets.log')`, [A.companyId, role]);
    pointeur = (await q<{ id: string }>(`INSERT INTO users (display_name) VALUES ('Pointeur') RETURNING id::text AS id`))[0]!.id;
    await q('INSERT INTO memberships (company_id, user_id, role_id) VALUES ($1, $2, $3)', [A.companyId, pointeur, role]);
    E3 = (
      await q<{ id: string }>(
        `INSERT INTO employees (company_id, display_name, face_photo_path, hourly_cost_centimes, user_id) VALUES ($1, 'Karim', 'test/e3.jpg', 3000, $2) RETURNING id::text AS id`,
        [A.companyId, pointeur],
      )
    )[0]!.id;
  });
  contexts.set('pointeur', { userId: pointeur, companyId: A.companyId, deviceId: A.deviceId, isShop: false });
  contexts.set('shop', { userId: A.userIds.worker, companyId: A.companyId, deviceId: A.deviceId, isShop: true });
  pool = poolFor(t, 4);
  app = buildServer({ db: pool, config: testConfig(), sessions: mirrorSessions(sessions) });
  await app.ready();
});

afterAll(async () => {
  await app.close();
  await pool.end();
  await t.db.close();
});

describe('projects', () => {
  it('create (placeholder photo, customer, tags) -> list (open, grouped by customer) -> get', async () => {
    const owner = tok(A, 'owner');
    const tag = (await data<{ id: string }>('project_tags.save', owner, { name: 'Chantier', color: 4 })).id;
    const ev = randomUUID();
    const body = { clientEventId: ev, name: 'Villa Anfa', customerId: partners.customer, managerUserId: A.userIds.production, tagIds: [tag], allocatedMinutes: 600 };
    PRJ = (await data<{ id: string }>('projects.create', owner, body)).id;
    expect((await data<{ id: string }>('projects.create', owner, body)).id).toBe(PRJ);
    const workerPage = await data<Page<unknown>>('projects.list', tok(A, 'worker'), { filters: ['open'] });
    expect(workerPage.rows).toEqual([]);
    expect(await data('projects.get', tok(A, 'worker'), { projectId: PRJ })).toBeNull();
    const page = await data<Page<{ id: string; customerName: string | null; status: string; tagIds: string[]; managerName: string | null }>>('projects.list', tok(A, 'production'), {
      filters: ['open'],
      groupBy: 'customer',
    });
    expect(page.rows.find((r) => r.id === PRJ)).toMatchObject({ status: 'draft', tagIds: [tag], customerName: null, managerName: SEED_DISPLAY_NAMES.production });
    expect(page.groups.length).toBeGreaterThan(0);
    // ventes holds partners.view: the customer name shows.
    const pv = await data<Page<{ id: string; customerName: string | null }>>('projects.list', tok(A, 'ventes'), { search: { field: 'customer', text: 'client' } });
    expect(pv.rows.map((r) => [r.id, r.customerName])).toEqual([[PRJ, 'Client 1']]);
    const g = await data<Record<string, unknown>>('projects.get', tok(A, 'production'), { projectId: PRJ });
    expect(g).toMatchObject({ photoPath: 'placeholder:web', salePriceCentimes: null, quoteCount: null, canManage: false, canSeeCosts: false, taskCount: 0 });
    const go = await data<Record<string, unknown>>('projects.get', owner, { projectId: PRJ });
    expect(go).toMatchObject({ quoteCount: 0, orderCount: 0, invoiceCount: 0, documentCount: 0, canManage: true, canClose: true, canManageTasks: true, canSeeCosts: true });
    expect(await data('projects.get', tok(B, 'owner'), { projectId: PRJ })).toBeNull();
    await data('projects.accept', owner, { projectId: PRJ, salePriceCentimes: 600000, saleVatCentimes: 100000 });
    expect(await data<Record<string, unknown>>('projects.get', tok(A, 'ventes'), { projectId: PRJ })).toMatchObject({
      status: 'accepted',
      salePriceCentimes: 600000,
      saleVatCentimes: 100000,
    });
    await data('projects.set_health', owner, { projectId: PRJ, health: 'on_track' });
    const agg = await data<{ byHealth: { health: string | null; count: number }[] }>('projects.aggregate', tok(A, 'production'));
    expect(agg.byHealth).toContainEqual({ health: 'on_track', count: 1 });
  });

  it('a body outside the contract never reaches the database; the shop phone is refused', async () => {
    expect(await op('projects.set_health', tok(A, 'owner'), { projectId: PRJ, health: 'late' })).toEqual({ status: 400, body: { code: 'invalid_input' } });
    expect(await op('projects.create', tok(A, 'owner'), { clientEventId: randomUUID(), name: 'X', photoPath: 'photos/x.jpg' })).toEqual({
      status: 400,
      body: { code: 'invalid_input' },
    });
    expect(await op('projects.list', 'shop')).toEqual({ status: 403, body: { code: 'forbidden_role' } });
  });
});

describe('tasks', () => {
  it('stages seeded; tasks at the end of the first stage; the drag places after a card; closed stage -> done', async () => {
    const pr = tok(A, 'production');
    stages = await data<Stage[]>('task_stages.list', pr, { projectId: PRJ });
    expect(stages.map((s) => [s.name, s.position, s.isClosed])).toEqual([
      ['À faire', 1, false],
      ['En cours', 2, false],
      ['Terminé', 3, true],
    ]);
    for (const k of ['Coffrage', 'Ferraillage', 'Coulage']) {
      T[k] = (await data<{ id: string }>('tasks.create', pr, { clientEventId: randomUUID(), projectId: PRJ, title: k, assigneeIds: [prod.e1], deadline: '2026-01-15' })).id;
    }
    await data('tasks.set_stage', pr, { taskId: T.Coulage, stageId: stages[0]!.id, afterTaskId: null });
    const list = await data<Page<Task>>('tasks.list', pr, { projectId: PRJ });
    expect(list.rows.map((r) => [r.title, r.position])).toEqual([
      ['Coulage', 1],
      ['Coffrage', 2],
      ['Ferraillage', 3],
    ]);
    expect(list.rows[0]!.assignees).toEqual([{ employeeId: prod.e1, name: 'E1', facePhotoPath: 'test/e1.jpg' }]);
    expectNoMoney(list.rows, { keys: /hourly/i, amounts: [6000], text: /hourly/i, label: 'tasks.list' });
    await data('tasks.set_stage', pr, { taskId: T.Coffrage, stageId: stages[2]!.id });
    const done = await data<{ state: string; closedAt: string | null }>('tasks.get', pr, { taskId: T.Coffrage });
    expect(done).toMatchObject({ state: 'done' });
    expect(done.closedAt).not.toBeNull();
    // Failure: a stage of another project -> 404 (the web puts the card back).
    const other = (await data<{ id: string }>('projects.create', tok(A, 'owner'), { clientEventId: randomUUID(), name: 'Autre' })).id;
    const otherStages = await data<Stage[]>('task_stages.list', pr, { projectId: other });
    expect(await op('tasks.set_stage', pr, { taskId: T.Coulage, stageId: otherStages[0]!.id })).toEqual({ status: 404, body: { code: 'not_found' } });
    expect(await op('tasks.set_stage', tok(A, 'ventes'), { taskId: T.Coulage, stageId: stages[1]!.id })).toEqual({ status: 403, body: { code: 'forbidden_role' } });
  });

  it('filters, groups, aggregate, calendar, sub-tasks', async () => {
    const pr = tok(A, 'production');
    const sub = (await data<{ id: string }>('tasks.create', pr, { clientEventId: randomUUID(), projectId: PRJ, title: 'Étais', parentTaskId: T.Coulage })).id;
    const late = await data<Page<Task>>('tasks.list', pr, { projectId: PRJ, filters: ['late'] });
    expect(late.rows.map((r) => r.title).sort()).toEqual(['Coulage', 'Ferraillage']);
    const byStage = await data<Page<Task>>('tasks.list', pr, { projectId: PRJ, groupBy: 'stage' });
    // Group order follows the server collation (PGlite C vs Postgres 16 en_US): compared as a set.
    expect(Object.fromEntries(byStage.groups.map((g) => [g.label, g.count]))).toEqual({ Terminé: 1, 'À faire': 3 });
    const unassigned = await data<Page<Task>>('tasks.list', pr, { projectId: PRJ, filters: ['unassigned'] });
    expect(unassigned.rows.map((r) => r.id)).toEqual([sub]);
    const agg = await data<{ byStage: { stageId: string; count: number }[]; byState: { state: string; count: number }[] }>('tasks.aggregate', pr, { projectId: PRJ });
    expect(agg.byState).toEqual([
      { state: 'done', count: 1 },
      { state: 'in_progress', count: 3 },
    ]);
    const cal = await data<{ id: string }[]>('tasks.calendar', pr, { from: '2026-01-01', to: '2026-01-31', projectId: PRJ });
    expect(cal.length).toBe(3);
    const g = await data<{ subtasks: { id: string }[]; subtaskCount: number }>('tasks.get', pr, { taskId: T.Coulage });
    expect(g.subtasks.map((s) => s.id)).toEqual([sub]);
    expect(g.subtaskCount).toBe(1);
    await data('tasks.archive', pr, { taskId: sub, archived: true });
    expect((await data<Page<Task>>('tasks.list', pr, { projectId: PRJ, filters: ['archived'] })).rows.map((r) => r.id)).toEqual([sub]);
  });
});

describe('timesheets and the sheet', () => {
  let ownLine = '';
  const lines: string[] = [];

  it('a timesheets.log-only member logs and lists his own line; for E1 -> 403', async () => {
    ownLine = (await data<{ id: string }>('timesheets.log', 'pointeur', { clientEventId: randomUUID(), projectId: PRJ, taskId: T.Coulage, workDate: '2026-03-03', minutes: 60 })).id;
    expect(await op('timesheets.log', 'pointeur', { clientEventId: randomUUID(), employeeId: prod.e1, projectId: PRJ, workDate: '2026-03-03', minutes: 60 })).toEqual({
      status: 403,
      body: { code: 'forbidden_role' },
    });
    const owner = tok(A, 'owner');
    lines.push((await data<{ id: string }>('timesheets.log', owner, { clientEventId: randomUUID(), employeeId: prod.e1, projectId: PRJ, workDate: '2026-03-04', minutes: 120 })).id);
    lines.push((await data<{ id: string }>('timesheets.log', owner, { clientEventId: randomUUID(), employeeId: prod.e2, projectId: PRJ, workDate: '2026-03-04', minutes: 45 })).id);
    const mine = await data<Page<{ id: string; employeeName: string; labourCentimes: number | null; canEdit: boolean; taskTitle: string | null }>>('timesheets.list', 'pointeur', {});
    expect(mine.rows).toEqual([expect.objectContaining({ id: ownLine, employeeName: 'Karim', labourCentimes: null, canEdit: true, taskTitle: 'Coulage' })]);
    expect(mine.totals).toEqual({ count: 1, minutes: 60 });
    expect(await op('timesheets.list', tok(A, 'worker'))).toEqual({ status: 403, body: { code: 'forbidden_role' } });
  });

  it('À valider (draft) for the approver, grouped by employee with minutes; costs only for costs.view', async () => {
    type TsPage = { rows: { id: string; labourCentimes: number | null }[]; total: number; groups: { label: string; minutes: number }[] };
    const todo = await data<TsPage>('timesheets.list', tok(A, 'production'), {
      filters: ['draft'],
      groupBy: 'employee',
    });
    expect(todo.total).toBe(3);
    expect(todo.groups.map((g) => [g.label, g.minutes])).toEqual([
      ['E1', 120],
      ['E2', 45],
      ['Karim', 60],
    ]);
    expect(todo.rows.every((r) => r.labourCentimes === null)).toBe(true);
    const ownerView = await data<Page<{ id: string; labourCentimes: number | null }>>('timesheets.list', tok(A, 'owner'), { filters: ['draft'], sort: { field: 'minutes', dir: 'desc' } });
    expect(ownerView.rows.map((r) => r.labourCentimes)).toEqual([12000, 3000, 3000]);
    const agg = await data<{ employeeName: string; minutes: number; validatedMinutes: number }[]>('timesheets.aggregate', tok(A, 'production'), { projectId: PRJ });
    expect(agg.map((r) => [r.employeeName, r.minutes, r.validatedMinutes])).toEqual([
      ['E1', 120, 0],
      ['E2', 45, 0],
      ['Karim', 60, 0],
    ]);
  });

  it('validate -> the sheet follows; a validated line is frozen (409); admin has no sheet (403)', async () => {
    const owner = tok(A, 'owner');
    const before = await data<{ actual: { labourCentimes: number; timesheetMinutes: number } }>('projects.sheet', owner, { projectId: PRJ });
    expect(before.actual).toMatchObject({ labourCentimes: 0, timesheetMinutes: 0 });
    expect(await data('timesheets.validate', tok(A, 'production'), { lineIds: [...lines, ownLine] })).toEqual({ validated: 3 });
    const after = await data<{ actual: Record<string, unknown>; planned: Record<string, unknown> }>('projects.sheet', owner, { projectId: PRJ });
    // 12000 + 3000 + 60 min x 3000/h = 3000 -> 18000; sale 600000 - VAT 100000 = 500000; margin 482000 = 9640 bp.
    expect(after.actual).toMatchObject({
      labourCentimes: 18000,
      timesheetMinutes: 225,
      timesheetLabourCentimes: 18000,
      stepLabourCentimes: 0,
      attendanceLabourCentimes: 0,
      totalCostCentimes: 18000,
      grossMarginCentimes: 482000,
      grossMarginBp: 9640,
    });
    expect(after.planned).toMatchObject({ salePriceCentimes: 600000, frozen: true });
    expect(await op('timesheets.update', 'pointeur', { lineId: ownLine, fields: { minutes: 10 } })).toEqual({ status: 409, body: { code: 'immutable_row' } });
    expect(await op('timesheets.delete_draft', owner, { lineId: lines[0] })).toEqual({ status: 409, body: { code: 'immutable_row' } });
    expect(await op('projects.sheet', tok(A, 'admin'), { projectId: PRJ })).toEqual({ status: 403, body: { code: 'forbidden_role' } });
    expect(await data('projects.cost_lines', owner, { projectId: PRJ })).toEqual([]);
    expect(await op('timesheets.log', owner, { clientEventId: randomUUID(), employeeId: prod.e1, projectId: PRJ, workDate: '2099-01-01', minutes: 5 })).toEqual({
      status: 400,
      body: { code: 'invalid_date' },
    });
  });

  it('journal: newest first, paged with before; ventes (no projects.manage) -> 403', async () => {
    const owner = tok(A, 'owner');
    await data('notes.post', owner, { recordType: 'project', recordId: PRJ, body: 'Visite', clientEventId: randomUUID() });
    const all = await data<{ itemId: string; at: string; kind: string }[]>('projects.journal', owner, { projectId: PRJ });
    expect(all[0]!.kind).toBe('note');
    expect(all.map((r) => r.kind)).toEqual(expect.arrayContaining(['project_created', 'project_accepted', 'task_created', 'task_done']));
    const p1 = await data<{ itemId: string; at: string }[]>('projects.journal', owner, { projectId: PRJ, limit: 2 });
    const p2 = await data<{ itemId: string }[]>('projects.journal', owner, { projectId: PRJ, limit: 2, before: { at: p1[1]!.at, itemId: p1[1]!.itemId } });
    expect([...p1, ...p2].map((r) => r.itemId)).toEqual(all.slice(0, 4).map((r) => r.itemId));
    expect(await op('projects.journal', tok(A, 'ventes'), { projectId: PRJ })).toEqual({ status: 403, body: { code: 'forbidden_role' } });
    expect(await op('projects.journal', tok(B, 'owner'), { projectId: PRJ })).toEqual({ status: 404, body: { code: 'not_found' } });
  });

  it('F1: five tasks made in ONE transaction; journal pages of 2 through the API (ms dates) return each item once', async () => {
    const owner = tok(A, 'owner');
    const p = (await data<{ id: string }>('projects.create', owner, { clientEventId: randomUUID(), name: 'Lot' })).id;
    const ids = await t.asUser({ userId: A.userIds.owner, companyId: A.companyId }, async (q) => {
      const out: string[] = [];
      for (let i = 0; i < 5; i++) {
        out.push((await q<{ v: string }>(`SELECT app.task_create_once(gen_random_uuid(), $1, $2, NULL, '{}'::jsonb)::text AS v`, [p, `T${i}`]))[0]!.v);
      }
      return out;
    });
    const seen: { itemId: string; recordId: string; kind: string }[] = [];
    let before: { at: string; itemId: string } | null = null;
    for (let page = 0; page < 10; page++) {
      const rows: { itemId: string; at: string; recordId: string; kind: string }[] = await data('projects.journal', owner, { projectId: p, limit: 2, before });
      if (rows.length === 0) break;
      seen.push(...rows);
      before = { at: rows[rows.length - 1]!.at, itemId: rows[rows.length - 1]!.itemId };
    }
    expect(new Set(seen.map((r) => r.itemId)).size).toBe(seen.length);
    expect(seen.length).toBe(6);
    expect(seen.filter((r) => r.kind === 'task_created').map((r) => r.recordId).sort()).toEqual([...ids].sort());
  });

  it('company wall: B lists none of A, cannot log on A, cannot validate A', async () => {
    const bo = tok(B, 'owner');
    expect((await data<Page<unknown>>('projects.list', bo, {})).rows).toEqual([]);
    expect((await data<Page<unknown>>('tasks.list', bo, {})).rows).toEqual([]);
    expect((await data<Page<unknown>>('timesheets.list', bo, {})).rows).toEqual([]);
    expect(await op('timesheets.log', bo, { clientEventId: randomUUID(), projectId: PRJ, workDate: '2026-03-03', minutes: 5 })).toEqual({ status: 404, body: { code: 'not_found' } });
    expect(await op('timesheets.validate', bo, { lineIds: [ownLine] })).toEqual({ status: 404, body: { code: 'not_found' } });
    expect(await data('task_stages.list', bo, { projectId: PRJ })).toEqual([]);
  });
});

describe.skipIf(!onPg)('two concurrent drags on one board (Postgres 16, real pool)', () => {
  it('10 rounds of two simultaneous tasks.set_stage: every stage keeps positions 1..n', async () => {
    const pr = tok(A, 'production');
    const p = (await data<{ id: string }>('projects.create', tok(A, 'owner'), { clientEventId: randomUUID(), name: 'Board' })).id;
    const st = await data<Stage[]>('task_stages.list', pr, { projectId: p });
    const ids: string[] = [];
    for (let i = 0; i < 6; i++) ids.push((await data<{ id: string }>('tasks.create', pr, { clientEventId: randomUUID(), projectId: p, title: `T${i}` })).id);
    for (let round = 0; round < 10; round++) {
      const a = ids[round % 6]!;
      const b = ids[(round + 3) % 6]!;
      const res = await Promise.all([
        op('tasks.set_stage', pr, { taskId: a, stageId: st[round % 2]!.id }),
        op('tasks.set_stage', pr, { taskId: b, stageId: st[round % 2]!.id }),
      ]);
      expect(res.map((r) => r.status)).toEqual([200, 200]);
      const list = await data<Page<Task>>('tasks.list', pr, { projectId: p, limit: 80 });
      const byStage = new Map<string, number[]>();
      for (const r of list.rows) byStage.set(r.stageId, [...(byStage.get(r.stageId) ?? []), r.position]);
      for (const [s, pos] of byStage) expect([round, s, pos]).toEqual([round, s, pos.map((_, i) => i + 1)]);
    }
  });
});
