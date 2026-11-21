// 0066 (PJ1): projects' new fields, tags, stages, tasks, the drag (server positions), task rights per
// role, closed project, the company wall, the project journal and the task chatter.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ROLES, seedCatalog, seedCompany, seedPartners, seedProduction, type Role, type SeededCompany, type SeededPartners, type SeededProduction } from '../src/seed.js';
import { TEMPLATE_ROLES } from '../src/permissions.js';
import { createTestDb, type TestDb, type UserCtx } from '../src/testing.js';

let t: TestDb;
let A: SeededCompany;
let B: SeededCompany;
let prod: SeededProduction;
let partners: SeededPartners;
let bPartners: SeededPartners;
let PRJ = '';

const as = (co: SeededCompany, role: Role): UserCtx => ({ userId: co.userIds[role], companyId: co.companyId });

async function val<T>(c: UserCtx, sql: string, params: unknown[] = []): Promise<T> {
  const rows = await t.asUser(c, (q) => q<{ v: T }>(sql, params));
  return rows[0]!.v;
}

const stages = (project: string) =>
  t.asUser(as(A, 'production'), (q) =>
    q<{ id: string; name: string; position: number; folded: boolean; is_closed: boolean }>(
      'SELECT id::text, name, position, folded, is_closed FROM project_task_stages WHERE project_id = $1 ORDER BY position',
      [project],
    ),
  );
const newTask = (c: UserCtx, project: string, title: string, stage: string | null = null, fields: object = {}) =>
  val<string>(c, 'SELECT app.task_create_once(gen_random_uuid(), $1, $2, $3, $4::jsonb)::text AS v', [project, title, stage, JSON.stringify(fields)]);
const board = async (project: string): Promise<Record<string, string[]>> => {
  const rows = await t.asAdmin((q) =>
    q<{ s: string; title: string; position: number }>(
      `SELECT s.name AS s, t.title, t.position FROM project_tasks t JOIN project_task_stages s ON s.id = t.stage_id
        WHERE t.project_id = $1 ORDER BY s.position, t.position, t.id`,
      [project],
    ),
  );
  const out: Record<string, string[]> = {};
  for (const r of rows) (out[r.s] ??= []).push(`${r.position}:${r.title}`);
  return out;
};

beforeAll(async () => {
  t = await createTestDb();
  A = await seedCompany(t, 'Atelier A');
  B = await seedCompany(t, 'Atelier B');
  await seedCatalog(t, A.companyId);
  prod = await seedProduction(t, A.companyId);
  partners = await seedPartners(t, A);
  bPartners = await seedPartners(t, B);
});

afterAll(async () => {
  await t.db.close();
});

describe('projects: new fields and tags', () => {
  it('project_create_once: three seeded stages, customer / manager / description / minutes / tags; same event -> same id', async () => {
    const office = as(A, 'office');
    const tag = await val<string>(office, `SELECT app.project_tag_save(NULL, 'Urgent', 3)::text AS v`);
    const ev = crypto.randomUUID();
    const fields = {
      customer_id: partners.customer,
      manager_user_id: A.userIds.office,
      description: 'Cuisine complète',
      allocated_minutes: 6000,
      task_label: 'Postes',
      tag_ids: [tag, tag],
    };
    const create = () =>
      val<string>(office, `SELECT app.project_create_once($1, 'Villa', 'placeholder:web', $2::jsonb)::text AS v`, [ev, JSON.stringify(fields)]);
    PRJ = await create();
    expect(await create()).toBe(PRJ);
    expect((await stages(PRJ)).map((s) => [s.name, s.position, s.folded, s.is_closed])).toEqual([
      ['À faire', 1, false, false],
      ['En cours', 2, false, false],
      ['Terminé', 3, true, true],
    ]);
    const p = (
      await t.asUser(as(A, 'production'), (q) =>
        q<Record<string, unknown>>(
          `SELECT customer_id::text AS c, manager_user_id::text AS m, description AS d, allocated_minutes AS a, task_label AS l, health AS h,
                  (SELECT array_agg(tag_id::text) FROM project_tag_links WHERE project_id = p.id) AS tags
             FROM projects p WHERE id = $1`,
          [PRJ],
        ),
      )
    )[0];
    expect(p).toEqual({ c: partners.customer, m: A.userIds.office, d: 'Cuisine complète', a: 6000, l: 'Postes', h: null, tags: [tag] });
  });

  it('existing projects got their three stages too (backfill)', async () => {
    const rows = await t.asAdmin((q) =>
      q<{ n: number }>(`SELECT count(*)::int AS n FROM projects p WHERE NOT EXISTS (SELECT 1 FROM project_task_stages s WHERE s.project_id = p.id)`),
    );
    expect(rows[0]!.n).toBe(0);
  });

  it('project_update / set_health: projects.manage only; bad values refused; foreign customer -> not_found', async () => {
    const office = as(A, 'office');
    await t.asUser(office, (q) => q(`SELECT app.project_update($1, '{"name": "Villa Anfa", "allocated_minutes": null}'::jsonb)`, [PRJ]));
    await t.asUser(office, (q) => q(`SELECT app.project_set_health($1, 'at_risk')`, [PRJ]));
    expect(await val<string>(office, 'SELECT name || health AS v FROM projects WHERE id = $1', [PRJ])).toBe('Villa Anfaat_risk');
    await expect(t.asUser(office, (q) => q(`SELECT app.project_set_health($1, 'late')`, [PRJ]))).rejects.toThrow('invalid_event');
    await expect(t.asUser(office, (q) => q(`SELECT app.project_update($1, '{"colour": 1}'::jsonb)`, [PRJ]))).rejects.toThrow('invalid_event');
    await expect(t.asUser(office, (q) => q(`SELECT app.project_update($1, $2::jsonb)`, [PRJ, JSON.stringify({ customer_id: bPartners.customer })]))).rejects.toThrow(
      'not_found',
    );
    for (const r of ['worker', 'ventes', 'checker', 'production'] as const) {
      await expect(t.asUser(as(A, r), (q) => q(`SELECT app.project_set_health($1, NULL)`, [PRJ])), r).rejects.toThrow('forbidden_role');
    }
    await expect(t.asUser(as(B, 'owner'), (q) => q(`SELECT app.project_set_health($1, NULL)`, [PRJ]))).rejects.toThrow('not_found');
  });

  it('tags: same name (any case) -> code_taken; projects.manage only', async () => {
    await expect(t.asUser(as(A, 'owner'), (q) => q(`SELECT app.project_tag_save(NULL, 'urgent', 1)`))).rejects.toThrow('code_taken');
    await expect(t.asUser(as(A, 'production'), (q) => q(`SELECT app.project_tag_save(NULL, 'Pose', 1)`))).rejects.toThrow('forbidden_role');
  });
});

describe('tasks and stages', () => {
  let s: { id: string; name: string }[] = [];
  const ids: Record<string, string> = {};

  it('rights per template role: create a task = tasks.manage; project/office roles read tasks and stages (X1-001)', async () => {
    const PROJECT_READ_CODES = [
      'projects.manage',
      'projects.assign_run',
      'projects.close',
      'tasks.manage',
      'timesheets.log',
      'production.manage',
      'sales.view',
      'purchases.view',
      'costs.view',
      'sites.view_all',
      'partners.view',
      'tenders.view',
      'contracts.view',
    ];
    s = await stages(PRJ);
    for (const r of ROLES) {
      const c = as(A, r);
      const allowed = TEMPLATE_ROLES[r].includes('tasks.manage');
      const canSee = r === 'owner' || TEMPLATE_ROLES[r].some((code) => PROJECT_READ_CODES.includes(code));
      const res = newTask(c, PRJ, `Probe ${r}`);
      if (allowed) await expect(res, r).resolves.toMatch(/^[0-9a-f-]{36}$/);
      else await expect(res, r).rejects.toThrow('forbidden_role');
      const seen = await t.asUser(c, (q) => q('SELECT id FROM project_tasks WHERE project_id = $1', [PRJ]));
      expect([r, seen.length > 0]).toEqual([r, canSee]);
      const st = await t.asUser(c, (q) => q('SELECT id FROM project_task_stages WHERE project_id = $1', [PRJ]));
      expect([r, st.length]).toEqual([r, canSee ? 3 : 0]);
    }
    const stageSave = (c: UserCtx) => t.asUser(c, (q) => q(`SELECT app.task_stage_save($1, NULL, 'Contrôle', false, false)`, [PRJ]));
    await expect(stageSave(as(A, 'ventes'))).rejects.toThrow('forbidden_role');
    await expect(stageSave(as(A, 'office'))).rejects.toThrow('forbidden_role');
    await stageSave(as(A, 'production'));
    expect((await stages(PRJ)).map((x) => [x.name, x.position])).toEqual([
      ['À faire', 1],
      ['En cours', 2],
      ['Terminé', 3],
      ['Contrôle', 4],
    ]);
  });

  it('new tasks go to the end of the first stage; the drag places them after the given card, positions 1..n', async () => {
    const pr = as(A, 'production');
    const p2 = await val<string>(as(A, 'owner'), `SELECT app.create_project('Board', 'test/p.jpg')::text AS v`);
    s = await stages(p2);
    for (const k of ['a', 'b', 'c', 'd']) ids[k] = await newTask(pr, p2, k.toUpperCase());
    expect(await board(p2)).toEqual({ 'À faire': ['1:A', '2:B', '3:C', '4:D'] });
    const drag = (task: string, stage: string, after: string | null) =>
      t.asUser(pr, (q) => q('SELECT app.task_set_stage($1, $2, $3)', [task, stage, after]));
    await drag(ids.d!, s[0]!.id, null); // D to the top
    expect(await board(p2)).toEqual({ 'À faire': ['1:D', '2:A', '3:B', '4:C'] });
    await drag(ids.a!, s[1]!.id, null); // A to En cours
    await drag(ids.c!, s[1]!.id, ids.a!); // C after A
    expect(await board(p2)).toEqual({ 'À faire': ['1:D', '2:B'], 'En cours': ['1:A', '2:C'] });
    await drag(ids.b!, s[1]!.id, ids.a!); // B between A and C
    expect(await board(p2)).toEqual({ 'À faire': ['1:D'], 'En cours': ['1:A', '2:B', '3:C'] });
    // Into Terminé (closed stage) -> done, closed_at set; back out -> in_progress.
    await drag(ids.c!, s[2]!.id, null);
    const st = () => t.asAdmin((q) => q<{ state: string; closed: boolean }>('SELECT state, closed_at IS NOT NULL AS closed FROM project_tasks WHERE id = $1', [ids.c]));
    expect(await st()).toEqual([{ state: 'done', closed: true }]);
    await drag(ids.c!, s[1]!.id, ids.b!);
    expect(await st()).toEqual([{ state: 'in_progress', closed: false }]);
    // Anchor not in the target stage / the task itself / a stage of another project -> refused.
    await expect(drag(ids.c!, s[0]!.id, ids.a!)).rejects.toThrow('not_found');
    await expect(drag(ids.c!, s[1]!.id, ids.c!)).rejects.toThrow('invalid_event');
    const other = await stages(PRJ);
    await expect(drag(ids.c!, other[0]!.id, null)).rejects.toThrow('not_found');
    await expect(t.asUser(as(A, 'office'), (q) => q('SELECT app.task_set_stage($1, $2, NULL)', [ids.c, s[0]!.id]))).rejects.toThrow('forbidden_role');
    // Reorder stages: exactly the project's stages.
    await t.asUser(pr, (q) => q('SELECT app.task_stages_reorder($1, $2::uuid[])', [p2, [s[1]!.id, s[0]!.id, s[2]!.id]]));
    expect((await stages(p2)).map((x) => x.name)).toEqual(['En cours', 'À faire', 'Terminé']);
    await expect(t.asUser(pr, (q) => q('SELECT app.task_stages_reorder($1, $2::uuid[])', [p2, [s[1]!.id, s[0]!.id]]))).rejects.toThrow('invalid_event');
  });

  it('fields, state, assignees, archive; one level of sub-tasks', async () => {
    const pr = as(A, 'production');
    const tag = (await t.asAdmin((q) => q<{ id: string }>(`SELECT id::text FROM project_tags WHERE company_id = $1`, [A.companyId])))[0]!.id;
    await t.asUser(pr, (q) =>
      q('SELECT app.task_update($1, $2::jsonb)', [
        ids.a,
        JSON.stringify({ priority: 1, deadline: '2026-12-01', planned_minutes: 240, description: 'Poser', assignee_ids: [prod.e1, prod.e2], tag_ids: [tag] }),
      ]),
    );
    const row = await t.asUser(pr, (q) =>
      q<Record<string, unknown>>(
        `SELECT priority, deadline::text AS deadline, planned_minutes, description,
                (SELECT array_agg(employee_id::text ORDER BY employee_id) FROM project_task_assignees WHERE task_id = t.id) AS emps,
                (SELECT count(*)::int FROM project_task_tag_links WHERE task_id = t.id) AS tags
           FROM project_tasks t WHERE id = $1`,
        [ids.a],
      ),
    );
    expect(row[0]).toEqual({ priority: 1, deadline: '2026-12-01', planned_minutes: 240, description: 'Poser', emps: [prod.e1, prod.e2].sort(), tags: 1 });
    await t.asUser(pr, (q) => q('SELECT app.task_assign($1, ARRAY[$2]::uuid[])', [ids.a, prod.e2]));
    expect((await t.asAdmin((q) => q('SELECT employee_id FROM project_task_assignees WHERE task_id = $1', [ids.a]))).length).toBe(1);
    await t.asUser(pr, (q) => q(`SELECT app.task_set_state($1, 'approved')`, [ids.a]));
    await t.asUser(pr, (q) => q(`SELECT app.task_set_state($1, 'cancelled')`, [ids.a]));
    expect(await val<boolean>(pr, 'SELECT closed_at IS NOT NULL AS v FROM project_tasks WHERE id = $1', [ids.a])).toBe(true);
    await expect(t.asUser(pr, (q) => q(`SELECT app.task_set_state($1, 'blocked')`, [ids.a]))).rejects.toThrow('invalid_event');
    await t.asUser(pr, (q) => q('SELECT app.task_archive($1, true)', [ids.d]));
    // Sub-task: B under A; then C under B (two levels) -> invalid_event; A under B (A has a child) -> invalid_event.
    await t.asUser(pr, (q) => q('SELECT app.task_update($1, $2::jsonb)', [ids.b, JSON.stringify({ parent_task_id: ids.a })]));
    await expect(t.asUser(pr, (q) => q('SELECT app.task_update($1, $2::jsonb)', [ids.c, JSON.stringify({ parent_task_id: ids.b })]))).rejects.toThrow('invalid_event');
    await expect(t.asUser(pr, (q) => q('SELECT app.task_update($1, $2::jsonb)', [ids.a, JSON.stringify({ parent_task_id: ids.c })]))).rejects.toThrow('invalid_event');
    // A parent from another project -> not_found; an employee of B -> not_found.
    const foreign = await newTask(pr, PRJ, 'Ailleurs');
    await expect(t.asUser(pr, (q) => q('SELECT app.task_update($1, $2::jsonb)', [ids.c, JSON.stringify({ parent_task_id: foreign })]))).rejects.toThrow('not_found');
    const bEmp = (
      await t.asAdmin((q) =>
        q<{ id: string }>(`INSERT INTO employees (company_id, display_name, face_photo_path) VALUES ($1, 'BE', 'test/b.jpg') RETURNING id::text AS id`, [B.companyId]),
      )
    )[0]!.id;
    await expect(t.asUser(pr, (q) => q('SELECT app.task_assign($1, ARRAY[$2]::uuid[])', [ids.c, bEmp]))).rejects.toThrow('not_found');
  });

  it('company wall: B cannot see, create on, drag or edit A tasks', async () => {
    const bo = as(B, 'owner');
    expect(await t.asUser(bo, (q) => q('SELECT id FROM project_tasks WHERE id = $1', [ids.a]))).toEqual([]);
    expect(await t.asUser(bo, (q) => q('SELECT id FROM project_task_stages WHERE project_id = $1', [PRJ]))).toEqual([]);
    await expect(newTask(bo, PRJ, 'X')).rejects.toThrow('not_found');
    await expect(t.asUser(bo, (q) => q(`SELECT app.task_update($1, '{"title": "x"}'::jsonb)`, [ids.a]))).rejects.toThrow('not_found');
    await expect(t.asUser(bo, (q) => q('SELECT app.task_set_stage($1, $2, NULL)', [ids.a, s[0]!.id]))).rejects.toThrow('not_found');
    await expect(t.asUser(bo, (q) => q(`SELECT app.task_stage_save($1, NULL, 'x', false, false)`, [PRJ]))).rejects.toThrow('not_found');
    expect(await t.asUser(bo, (q) => q('SELECT * FROM app.employee_cards() WHERE id = $1', [prod.e1]))).toEqual([]);
  });

  it('closed project: task writes -> project_closed (create, update, drag, stage); reads stay', async () => {
    const owner = as(A, 'owner');
    const p = await val<string>(owner, `SELECT app.create_project('Clos', 'test/p.jpg')::text AS v`);
    const task = await newTask(owner, p, 'Avant');
    const st = await stages(p);
    await t.asUser(owner, (q) => q(`SELECT app.cancel_project($1, 'annulé')`, [p]));
    await expect(newTask(owner, p, 'Après')).rejects.toThrow('project_closed');
    await expect(t.asUser(owner, (q) => q(`SELECT app.task_update($1, '{"title": "x"}'::jsonb)`, [task]))).rejects.toThrow('project_closed');
    await expect(t.asUser(owner, (q) => q('SELECT app.task_set_stage($1, $2, NULL)', [task, st[1]!.id]))).rejects.toThrow('project_closed');
    await expect(t.asUser(owner, (q) => q(`SELECT app.task_stage_save($1, NULL, 'x', false, false)`, [p]))).rejects.toThrow('project_closed');
    expect((await t.asUser(as(A, 'production'), (q) => q('SELECT id FROM project_tasks WHERE project_id = $1', [p]))).length).toBe(1);
  });
});

describe('task chatter and the project journal', () => {
  it('project_task chatter: tasks.manage reads and posts; ventes (no tasks.manage) -> forbidden_role; B -> not_found', async () => {
    const pr = as(A, 'production');
    const task = (await t.asAdmin((q) => q<{ id: string }>(`SELECT id::text FROM project_tasks WHERE project_id = $1 AND title = 'Ailleurs'`, [PRJ])))[0]!.id;
    await t.asUser(pr, (q) => q(`SELECT app.post_note('project_task', $1, 'Béton coulé', gen_random_uuid())`, [task]));
    await t.asUser(pr, (q) => q(`SELECT app.task_update($1, '{"title": "Dalle"}'::jsonb)`, [task]));
    const thread = await t.asUser(pr, (q) =>
      q<{ kind: string; label_key: string | null; new_value: string | null }>(
        `SELECT kind, label_key, new_value FROM app.record_thread('project_task', $1, NULL, NULL, 20, NULL)`,
        [task],
      ),
    );
    expect(thread.map((r) => r.kind)).toEqual(expect.arrayContaining(['note', 'created', 'tracking']));
    expect(thread.find((r) => r.kind === 'tracking')).toMatchObject({ label_key: 'title', new_value: 'Dalle' });
    await expect(t.asUser(as(A, 'ventes'), (q) => q(`SELECT * FROM app.chatter_summary('project_task', $1)`, [task]))).rejects.toThrow('forbidden_role');
    await expect(t.asUser(as(B, 'owner'), (q) => q(`SELECT * FROM app.chatter_summary('project_task', $1)`, [task]))).rejects.toThrow('not_found');
  });

  it('journal: project created / accepted, notes, tasks, quotes and runs; sale amounts only with sales.view; paged; projects.manage only', async () => {
    const owner = as(A, 'owner');
    await t.asUser(owner, (q) => q('SELECT app.accept_project($1, 100000)', [PRJ]));
    await t.asUser(owner, (q) => q(`SELECT app.post_note('project', $1, 'Visite du chantier', gen_random_uuid())`, [PRJ]));
    await t.asUser(owner, (q) => q(`SELECT app.create_quote($1, '[]'::jsonb, $2)`, [partners.customer, PRJ]));
    await t.asUser(owner, (q) => q('SELECT app.create_production_run($1, 1::numeric, $2)', [prod.product, PRJ]));
    const j = (c: UserCtx, before: [string, string] | null = null, limit = 100) =>
      t.asUser(c, (q) =>
        q<{ item_id: string; at: string; kind: string; amount_centimes: string | null; body: string | null; label: string | null }>(
          `SELECT item_id, at::text AS at, kind, amount_centimes::text AS amount_centimes, body, label FROM app.project_journal($1, $2::timestamptz, $3, $4)`,
          [PRJ, before?.[0] ?? null, before?.[1] ?? null, limit],
        ),
      );
    const all = await j(owner);
    const kinds = all.map((r) => r.kind);
    for (const k of ['project_created', 'project_accepted', 'note', 'task_created', 'quote', 'run_created']) expect(kinds, k).toContain(k);
    expect(all.find((r) => r.kind === 'note' && r.body === 'Visite du chantier')).toBeTruthy();
    expect(all.find((r) => r.kind === 'quote')!.amount_centimes).toBe('0');
    // office: projects.manage + sales.view -> quotes; production (no projects.manage) -> forbidden_role.
    expect((await j(as(A, 'office'))).some((r) => r.kind === 'quote')).toBe(true);
    await expect(j(as(A, 'production'))).rejects.toThrow('forbidden_role');
    // A role holding projects.manage without sales.view would not see quotes: owner-made custom role.
    const role = await val<string>(owner, `SELECT app.create_role('Chef de projet')::text AS v`);
    await t.asUser(owner, (q) => q(`SELECT app.set_role_permissions($1, ARRAY['projects.manage', 'sale_prices.view'])`, [role]));
    const chef = await t.asAdmin(async (q) => {
      const u = (await q<{ id: string }>(`INSERT INTO users (display_name) VALUES ('Chef') RETURNING id::text AS id`))[0]!.id;
      await q('INSERT INTO memberships (company_id, user_id, role_id) VALUES ($1, $2, $3)', [A.companyId, u, role]);
      return u;
    });
    const chefRows = await j({ userId: chef, companyId: A.companyId });
    expect(chefRows.some((r) => r.kind === 'quote')).toBe(false);
    expect(chefRows.some((r) => r.kind === 'note')).toBe(true);
    // Keyset paging: two pages of 2 = the first 4.
    const p1 = await j(owner, null, 2);
    const p2 = await j(owner, [p1[1]!.at, p1[1]!.item_id], 2);
    expect([...p1, ...p2].map((r) => r.item_id)).toEqual(all.slice(0, 4).map((r) => r.item_id));
    await expect(j(owner, null, 0)).rejects.toThrow('invalid_event');
    await expect(j(as(B, 'owner'))).rejects.toThrow('not_found');
  });

  it('F1: five tasks created in ONE transaction (same now()), pages of 2 sent back at millisecond precision: every item once', async () => {
    const owner = as(A, 'owner');
    const p = await val<string>(owner, `SELECT app.create_project('Lot', 'test/p.jpg')::text AS v`);
    const ids = await t.asUser(owner, async (q) => {
      const out: string[] = [];
      for (let i = 0; i < 5; i++) {
        out.push((await q<{ v: string }>(`SELECT app.task_create_once(gen_random_uuid(), $1, $2, NULL, '{}'::jsonb)::text AS v`, [p, `T${i}`]))[0]!.v);
      }
      return out;
    });
    const seen: string[] = [];
    let before: [string, string] | null = null;
    for (let page = 0; page < 10; page++) {
      const rows: { item_id: string; at: string }[] = await t.asUser(owner, (q) =>
        q<{ item_id: string; at: string }>(
          `SELECT item_id, to_char(at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS at
             FROM app.project_journal($1, $2::timestamptz, $3, 2)`,
          [p, before?.[0] ?? null, before?.[1] ?? null],
        ),
      );
      if (rows.length === 0) break;
      seen.push(...rows.map((r) => r.item_id));
      before = [rows[rows.length - 1]!.at, rows[rows.length - 1]!.item_id];
    }
    expect(new Set(seen).size).toBe(seen.length);
    expect(seen.length).toBe(6); // project_created + five task_created
    expect(seen.filter((x) => x.startsWith('task:')).map((x) => x.slice(5, 41)).sort()).toEqual([...ids].sort());
  });
});
