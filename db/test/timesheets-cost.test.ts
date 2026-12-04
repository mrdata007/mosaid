// 0066 (PJ1, REVIEW STOP): timesheet lines, labour in app.project_actuals, cost by kind, the sheet.
//
// Hand-checked case (company C, TTC basis, project accepted at 500000 with no VAT):
//   two runs on the project: run 1 E1 on S1 300 min x 6000/h = 30000; run 2 E2 on S2 600 min x 4000/h
//   = 40000 -> step labour 900 min / 70000 (unchanged from the 0034 body).
//   three timesheet lines: L1 E1 120 min x 6000/h = 12000; L2 E2 45 min x 4000/h = 3000;
//   L3 E2 7 min x 4000/h = 466.67 -> 467 (rounded per line). Drafts count nothing; once validated:
//   labour 900 + 172 = 1072 min, 70000 + 15467 = 85467. E1 later paid 9000/h: still 85467 (copied).
//   other: expense 24000 (category Carburant, kind transport) + bill line 6000 'Sous-traitance' (kind
//   set to subcontracting) - supplier credit-note line 1200 (kind not set -> other) = 28800.
//   by kind: subcontracting 6000, equipment 0, transport 24000, bank_fees 0, penalties 0, other -1200
//   (sum 28800). total 85467 + 28800 = 114267; margin 500000 - 114267 = 385733;
//   bp = 385733 x 10000 / 500000 = 7714.66 -> 7715.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedCatalog, seedCompany, seedPartners, seedProduction, type Role, type SeededCompany, type SeededPartners, type SeededProduction } from '../src/seed.js';
import { createTestDb, type TestDb, type UserCtx } from '../src/testing.js';
import { acceptPendingSteps } from './fixtures/steps.js';
import { useSeedCostBasis } from '../src/seed.js';

// S4: new companies are 'ht' (0727). This suite models an outside-VAT company, stock valued TTC: its pinned
// numbers include the VAT, so it seeds 'ttc' explicitly (the HT behaviour is in cost-basis-default.test.ts).
useSeedCostBasis('ttc');

let t: TestDb;
let C: SeededCompany;
let B: SeededCompany;
let prod: SeededProduction;
let partners: SeededPartners;
let PRJ = '';
let OTHER = ''; // a second open project of C, no runs
let pointeur = ''; // a user of C whose role holds timesheets.log only, linked to employee E3
let E3 = '';
const L: string[] = [];

const as = (co: SeededCompany, role: Role): UserCtx => ({ userId: co.userIds[role], companyId: co.companyId, deviceId: co.deviceId });
const P = (): UserCtx => ({ userId: pointeur, companyId: C.companyId });

async function val<T>(c: UserCtx, sql: string, params: unknown[] = []): Promise<T> {
  const rows = await t.asUser(c, (q) => q<{ v: T }>(sql, params));
  return rows[0]!.v;
}

const log = (c: UserCtx, employee: string | null, project: string, minutes: number, day = '2026-03-03', task: string | null = null) =>
  val<string>(c, 'SELECT app.timesheet_log_once(gen_random_uuid(), $1, $2, $3, $4::date, $5, $6)::text AS v', [
    employee,
    project,
    task,
    day,
    minutes,
    'pose',
  ]);

async function actuals(project: string): Promise<Record<string, number | null>> {
  const r = (
    await t.asUser(as(C, 'owner'), (q) =>
      q<Record<string, string | null>>(
        `SELECT a.materials_centimes::text AS materials, a.labour_minutes::text AS minutes, a.labour_centimes::text AS labour,
                a.other_centimes::text AS other, a.total_cost_centimes::text AS total, a.gross_margin_centimes::text AS margin,
                a.gross_margin_bp::text AS bp
           FROM app.project_actuals($1) a`,
        [project],
      ),
    )
  )[0]!;
  return Object.fromEntries(Object.entries(r).map(([k, v]) => [k, v === null ? null : Number(v)]));
}

beforeAll(async () => {
  t = await createTestDb();
  C = await seedCompany(t, 'Chantier C');
  B = await seedCompany(t, 'Atelier B');
  await seedCatalog(t, C.companyId);
  prod = await seedProduction(t, C.companyId);
  partners = await seedPartners(t, C);
  const owner = as(C, 'owner');
  PRJ = await val<string>(owner, `SELECT app.create_project('Villa Anfa', 'test/p.jpg')::text AS v`);
  await t.asUser(owner, (q) => q('SELECT app.accept_project($1, 500000)', [PRJ]));
  OTHER = await val<string>(owner, `SELECT app.create_project('Magasin', 'test/p.jpg')::text AS v`);

  // Two runs on the project, one step each (fixed past dates, accepted like the office would).
  const worker = as(C, 'worker');
  const day = Date.UTC(2026, 2, 3, 7, 0, 0);
  const at = (m: number): string => new Date(day + m * 60_000).toISOString();
  for (const [step, emp, minutes] of [
    [prod.s1, prod.e1, 300],
    [prod.s2, prod.e2, 600],
  ] as const) {
    const run = await val<string>(owner, 'SELECT app.create_production_run($1, 1::numeric, $2)::text AS v', [prod.product, PRJ]);
    for (const [kind, m] of [
      ['start', 0],
      ['finish', minutes],
    ] as const) {
      await t.asUser(worker, (q) =>
        q('SELECT app.record_step_event($1, $2, $3, $4, $5::app.step_event_kind, $6::timestamptz)', [crypto.randomUUID(), run, step, emp, kind, at(m)]),
      );
    }
    await acceptPendingSteps(t, as(C, 'office'), run);
  }

  // A role holding timesheets.log only, one member, linked to employee E3 (3000/h).
  await t.asAdmin(async (q) => {
    const role = (await q<{ id: string }>(`INSERT INTO company_roles (company_id, name) VALUES ($1, 'Pointeur') RETURNING id::text AS id`, [C.companyId]))[0]!.id;
    await q(`INSERT INTO role_permissions (company_id, role_id, permission_code) VALUES ($1, $2, 'timesheets.log')`, [C.companyId, role]);
    pointeur = (await q<{ id: string }>(`INSERT INTO users (display_name) VALUES ('Pointeur') RETURNING id::text AS id`))[0]!.id;
    await q('INSERT INTO memberships (company_id, user_id, role_id) VALUES ($1, $2, $3)', [C.companyId, pointeur, role]);
    E3 = (
      await q<{ id: string }>(
        `INSERT INTO employees (company_id, display_name, face_photo_path, hourly_cost_centimes, user_id) VALUES ($1, 'E3', 'test/e3.jpg', 3000, $2) RETURNING id::text AS id`,
        [C.companyId, pointeur],
      )
    )[0]!.id;
  });
});

afterAll(async () => {
  await t.db.close();
});

describe('hand-checked labour: two runs + three timesheet lines', () => {
  it('before any line: labour 900 min / 70000 (the 0034 figures)', async () => {
    expect(await actuals(PRJ)).toEqual({ materials: 0, minutes: 900, labour: 70000, other: 0, total: 70000, margin: 430000, bp: 8600 });
  });

  it('three draft lines change nothing; validated: 1072 min / 85467', async () => {
    const owner = as(C, 'owner');
    L.push(await log(owner, prod.e1, PRJ, 120));
    L.push(await log(owner, prod.e2, PRJ, 45));
    L.push(await log(owner, prod.e2, PRJ, 7));
    expect(await actuals(PRJ)).toMatchObject({ minutes: 900, labour: 70000 });
    expect(await val<number>(owner, 'SELECT app.timesheet_validate($1::uuid[]) AS v', [L])).toBe(3);
    expect(await actuals(PRJ)).toMatchObject({ minutes: 1072, labour: 85467, total: 85467 });
    // Validating again validates nothing new.
    expect(await val<number>(owner, 'SELECT app.timesheet_validate($1::uuid[]) AS v', [L])).toBe(0);
  });

  it("E1's hourly cost raised to 9000 afterwards -> still 85467 (cost copied on the line)", async () => {
    await t.asUser(as(C, 'owner'), (q) => q('SELECT app.set_employee_hourly_cost($1, 9000)', [prod.e1]));
    expect(await actuals(PRJ)).toMatchObject({ labour: 85467 });
    await t.asUser(as(C, 'owner'), (q) => q('SELECT app.set_employee_hourly_cost($1, 6000)', [prod.e1]));
  });

  it('other costs by kind: transport 24000, subcontracting 6000, other -1200; sum = other; margin 385733 = 7715 bp', async () => {
    const admin = as(C, 'admin');
    const owner = as(C, 'owner');
    const category = await val<string>(
      admin,
      `INSERT INTO expense_categories (company_id, name, icon, cost_kind) VALUES ($1, 'Carburant', 'icons/fuel.svg', 'transport') RETURNING id::text AS v`,
      [C.companyId],
    );
    const e = await val<string>(as(C, 'driver'), `SELECT app.propose_expense(gen_random_uuid(), 'test/t.jpg', NULL, $1::jsonb)::text AS v`, [
      JSON.stringify({ total_centimes: 24000, vat_centimes: 4000, category_id: category }),
    ]);
    await t.asUser(admin, (q) =>
      q('SELECT app.confirm_expense($1, $2::jsonb)', [e, JSON.stringify({ expense_date: '2026-03-10', paid_from: 'bank', project_id: PRJ })]),
    );
    const bill = async (kind: string, ref: string, total: number, vat: number, description: string): Promise<string> => {
      const id = await val<string>(
        admin,
        `SELECT app.propose_supplier_invoice(gen_random_uuid(), 'test/f.jpg', NULL, $1::jsonb, $2::jsonb, $3::app.payable_kind)::text AS v`,
        [
          JSON.stringify({ supplier_id: partners.supplier, supplier_ref: ref, invoice_date: '2026-03-10', total_centimes: total, vat_centimes: vat }),
          JSON.stringify([{ description, line_total_centimes: total, vat_centimes: vat, vat_rate_bp: 2000, project_id: PRJ }]),
          kind,
        ],
      );
      await t.asUser(admin, (q) => q('SELECT app.confirm_supplier_invoice($1)', [id]));
      return (await t.asAdmin((q) => q<{ id: string }>('SELECT id::text FROM supplier_invoice_lines WHERE supplier_invoice_id = $1', [id])))[0]!.id;
    };
    const sub = await bill('invoice', 'F-S1', 6000, 1000, 'Sous-traitance');
    await bill('credit_note', 'AV-S1', 1200, 200, 'Remise');
    // Kind of a confirmed bill line: projects.assign_run (owner here); only that column may change.
    await t.asUser(owner, (q) => q(`SELECT app.set_project_cost_kind('supplier_invoice_line', $1, 'subcontracting')`, [sub]));
    await expect(t.asUser(as(C, 'finance'), (q) => q(`SELECT app.set_project_cost_kind('expense', $1, 'other')`, [e]))).rejects.toThrow(
      'forbidden_role',
    );
    await expect(t.asUser(owner, (q) => q(`SELECT app.set_project_cost_kind('expense', $1, 'fuel')`, [e]))).rejects.toThrow('invalid_event');

    const byKind = await t.asUser(owner, (q) => q<{ kind: string; a: string }>('SELECT kind, amount_centimes::text AS a FROM app.project_other_by_kind($1)', [PRJ]));
    expect(byKind.map((r) => [r.kind, Number(r.a)])).toEqual([
      ['subcontracting', 6000],
      ['equipment', 0],
      ['transport', 24000],
      ['bank_fees', 0],
      ['penalties', 0],
      ['other', -1200],
    ]);
    expect(await actuals(PRJ)).toEqual({ materials: 0, minutes: 1072, labour: 85467, other: 28800, total: 114267, margin: 385733, bp: 7715 });

    // An expense's own kind wins over its category's.
    await t.asUser(owner, (q) => q(`SELECT app.set_project_cost_kind('expense', $1, 'equipment')`, [e]));
    const k2 = await t.asUser(owner, (q) => q<{ kind: string; a: string }>('SELECT kind, amount_centimes::text AS a FROM app.project_other_by_kind($1)', [PRJ]));
    expect(Object.fromEntries(k2.map((r) => [r.kind, Number(r.a)]))).toMatchObject({ equipment: 24000, transport: 0 });
    await t.asUser(owner, (q) => q(`SELECT app.set_project_cost_kind('expense', $1, NULL)`, [e]));
  });

  it('project_sheet: planned (no budget lines -> 0) vs actual, labour split steps / timesheets', async () => {
    const s = await val<Record<string, Record<string, unknown>>>(as(C, 'owner'), 'SELECT app.project_sheet($1) AS v', [PRJ]);
    expect(s.planned).toEqual({
      materialCentimes: 0,
      labourCentimes: 0,
      overheadCentimes: 0,
      otherCentimes: 0,
      totalCentimes: 0,
      salePriceCentimes: 500000,
      saleVatCentimes: 0,
      frozen: true,
    });
    expect(s.actual).toEqual({
      materialsCentimes: 0,
      labourMinutes: '1072.000',
      labourCentimes: 85467,
      stepLabourCentimes: 70000,
      attendanceLabourCentimes: 0,
      timesheetMinutes: 1072 - 900,
      timesheetLabourCentimes: 15467,
      otherCentimes: 28800,
      otherByKind: { subcontracting: 6000, equipment: 0, transport: 24000, bank_fees: 0, penalties: 0, other: -1200 },
      totalCostCentimes: 114267,
      salePriceCentimes: 500000,
      saleVatCentimes: 0,
      grossMarginCentimes: 385733,
      grossMarginBp: 7715,
    });
  });

  it('a project with no line returns exactly what it returned before (no runs, no lines -> zeros)', async () => {
    expect(await actuals(OTHER)).toEqual({ materials: 0, minutes: 0, labour: 0, other: 0, total: 0, margin: null, bp: null });
  });
});

describe('hourly cost never without costs.view', () => {
  it('app_user cannot select hourly_cost_centimes; admin (no costs.view) gets NULL line cost and forbidden sheet / actuals / cost lines', async () => {
    await expect(t.asUser(as(C, 'owner'), (q) => q('SELECT hourly_cost_centimes FROM timesheet_lines'))).rejects.toThrow(/permission denied/);
    const admin = as(C, 'admin');
    expect(await val<string | null>(admin, 'SELECT app.timesheet_line_cost($1)::text AS v', [L[0]])).toBeNull();
    expect(await val<string>(as(C, 'owner'), 'SELECT app.timesheet_line_cost($1)::text AS v', [L[0]])).toBe('12000');
    for (const sql of [
      'SELECT app.project_sheet($1)',
      'SELECT * FROM app.project_actuals($1)',
      'SELECT * FROM app.project_cost_lines($1)',
      'SELECT * FROM app.project_other_by_kind($1)',
    ]) {
      await expect(t.asUser(admin, (q) => q(sql, [PRJ])), sql).rejects.toThrow('forbidden_role');
    }
    // finance holds costs.view: it reads the figure.
    expect(await val<string>(as(C, 'finance'), 'SELECT app.timesheet_line_cost($1)::text AS v', [L[2]])).toBe('467');
  });
});

describe('who logs, sees, edits and validates', () => {
  it('a timesheets.log-only member logs his own line (employee NULL = his own), sees only his own lines, cannot log for E1', async () => {
    const own = await log(P(), null, PRJ, 30);
    const rows = await t.asUser(P(), (q) => q<{ id: string; employee_id: string }>('SELECT id::text, employee_id::text FROM timesheet_lines'));
    expect(rows).toEqual([{ id: own, employee_id: E3 }]);
    await expect(log(P(), prod.e1, PRJ, 30)).rejects.toThrow('forbidden_role');
    // Cannot validate (timesheets.approve), cannot touch E1's draft line.
    const e1Draft = await log(as(C, 'owner'), prod.e1, PRJ, 10);
    await expect(t.asUser(P(), (q) => q('SELECT app.timesheet_validate(ARRAY[$1::uuid])', [own]))).rejects.toThrow('forbidden_role');
    await expect(t.asUser(P(), (q) => q(`SELECT app.timesheet_update($1, '{"minutes": 20}'::jsonb)`, [e1Draft]))).rejects.toThrow('forbidden_role');
    await expect(t.asUser(P(), (q) => q('SELECT app.timesheet_delete_draft($1)', [e1Draft]))).rejects.toThrow('forbidden_role');
    // His own draft: update (minutes, note) and delete.
    await t.asUser(P(), (q) => q(`SELECT app.timesheet_update($1, '{"minutes": 40, "note": "dalle"}'::jsonb)`, [own]));
    expect((await t.asUser(P(), (q) => q<{ m: number; n: string }>('SELECT minutes AS m, note AS n FROM timesheet_lines WHERE id = $1', [own])))[0]).toEqual({
      m: 40,
      n: 'dalle',
    });
    await t.asUser(P(), (q) => q('SELECT app.timesheet_delete_draft($1)', [own]));
    await t.asUser(as(C, 'owner'), (q) => q('SELECT app.timesheet_delete_draft($1)', [e1Draft]));
  });

  it('template worker (no timesheets.log): log / update / list -> forbidden_role or nothing', async () => {
    const w = as(C, 'worker');
    await expect(log(w, prod.e1, PRJ, 30)).rejects.toThrow('forbidden_role');
    await expect(t.asUser(w, (q) => q(`SELECT app.timesheet_update($1, '{"minutes": 20}'::jsonb)`, [L[0]]))).rejects.toThrow('forbidden_role');
    expect(await t.asUser(w, (q) => q('SELECT id FROM timesheet_lines'))).toEqual([]);
  });

  it('production template (tasks.manage + timesheets.*) logs for another employee and validates', async () => {
    const pr = as(C, 'production');
    const id = await log(pr, prod.e2, OTHER, 15);
    expect(await val<number>(pr, 'SELECT app.timesheet_validate(ARRAY[$1::uuid]) AS v', [id])).toBe(1);
    expect((await t.asUser(pr, (q) => q('SELECT id FROM timesheet_lines'))).length).toBeGreaterThanOrEqual(4);
  });

  it('a validated line is frozen for every role: update / delete -> immutable_row (owner, app_owner, superuser)', async () => {
    const owner = as(C, 'owner');
    await expect(t.asUser(owner, (q) => q(`SELECT app.timesheet_update($1, '{"minutes": 1}'::jsonb)`, [L[0]]))).rejects.toThrow('immutable_row');
    await expect(t.asUser(owner, (q) => q('SELECT app.timesheet_delete_draft($1)', [L[0]]))).rejects.toThrow('immutable_row');
    await expect(
      t.asAdmin(async (q) => {
        await q('SET LOCAL ROLE app_owner');
        return q('UPDATE timesheet_lines SET minutes = 1 WHERE id = $1', [L[0]]);
      }),
    ).rejects.toThrow('immutable_row');
    await expect(t.asAdmin((q) => q('DELETE FROM timesheet_lines WHERE id = $1', [L[0]]))).rejects.toThrow('immutable_row');
    await expect(t.asAdmin((q) => q(`UPDATE timesheet_lines SET status = 'draft', validated_by = NULL, validated_at = NULL WHERE id = $1`, [L[1]]))).rejects.toThrow(
      'immutable_row',
    );
  });

  it('bad input: future day -> invalid_date; 0 or 1441 minutes -> invalid_quantity; a task of another project -> not_found', async () => {
    const owner = as(C, 'owner');
    await expect(log(owner, prod.e1, PRJ, 30, '2099-01-01')).rejects.toThrow('invalid_date');
    await expect(log(owner, prod.e1, PRJ, 0)).rejects.toThrow('invalid_quantity');
    await expect(log(owner, prod.e1, PRJ, 1441)).rejects.toThrow('invalid_quantity');
    const task = await val<string>(owner, `SELECT app.task_create_once(gen_random_uuid(), $1, 'Dalle', NULL, '{}'::jsonb)::text AS v`, [OTHER]);
    await expect(log(owner, prod.e1, PRJ, 30, '2026-03-03', task)).rejects.toThrow('not_found');
    expect(await log(owner, prod.e1, OTHER, 30, '2026-03-04', task)).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('same client event + same content -> the same line; other content -> invalid_event', async () => {
    const owner = as(C, 'owner');
    const ev = crypto.randomUUID();
    const once = (minutes: number) =>
      val<string>(owner, `SELECT app.timesheet_log_once($1, $2, $3, NULL, '2026-03-05'::date, $4, 'x')::text AS v`, [ev, prod.e2, OTHER, minutes]);
    const a = await once(20);
    expect(await once(20)).toBe(a);
    await expect(once(21)).rejects.toThrow('invalid_event');
  });

  it('a line on the day of a step tap of the same employee is accepted and flagged (overlapsSteps)', async () => {
    const owner = as(C, 'owner');
    expect(await val<boolean>(owner, `SELECT app.timesheet_overlaps_steps($1, '2026-03-03') AS v`, [prod.e1])).toBe(true);
    expect(await val<boolean>(owner, `SELECT app.timesheet_overlaps_steps($1, '2026-03-04') AS v`, [prod.e1])).toBe(false);
    expect(await val<boolean>(owner, `SELECT app.timesheet_overlaps_steps($1, '2026-03-03') AS v`, [E3])).toBe(false);
  });
});

describe('closed / cancelled project and the company wall', () => {
  it('close with a draft line -> project_not_closable (F2); validated or deleted -> close passes; closed: no new line or task; reopened: allowed again', async () => {
    const owner = as(C, 'owner');
    const p = await val<string>(owner, `SELECT app.create_project('Fermé', 'test/p.jpg')::text AS v`);
    await t.asUser(owner, (q) => q('SELECT app.accept_project($1, 1000)', [p]));
    const draft = await log(owner, prod.e1, p, 30);
    const draft2 = await log(owner, prod.e2, p, 15);
    const close = () => t.asUser(owner, (q) => q('SELECT app.close_project($1)', [p]));
    await expect(close()).rejects.toThrow('project_not_closable');
    expect(await val<number>(owner, 'SELECT app.timesheet_validate(ARRAY[$1::uuid]) AS v', [draft])).toBe(1);
    await expect(close()).rejects.toThrow('project_not_closable');
    await t.asUser(owner, (q) => q('SELECT app.timesheet_delete_draft($1)', [draft2]));
    await close();
    await expect(log(owner, prod.e1, p, 30)).rejects.toThrow('project_closed');
    await expect(t.asUser(owner, (q) => q(`SELECT app.task_create_once(gen_random_uuid(), $1, 'X', NULL, '{}'::jsonb)`, [p]))).rejects.toThrow(
      'project_closed',
    );
    await t.asUser(owner, (q) => q('SELECT app.reopen_project($1)', [p]));
    expect(await log(owner, prod.e1, p, 30)).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('cancelled project (cancel unchanged: drafts allowed at cancel): no new line, no validation of a draft; the draft stays deletable', async () => {
    const owner = as(C, 'owner');
    const c = await val<string>(owner, `SELECT app.create_project('Annulé', 'test/p.jpg')::text AS v`);
    const draft = await log(owner, prod.e1, c, 30);
    await t.asUser(owner, (q) => q(`SELECT app.cancel_project($1, 'client parti')`, [c]));
    await expect(log(owner, prod.e1, c, 30)).rejects.toThrow('project_closed');
    await expect(t.asUser(owner, (q) => q('SELECT app.timesheet_validate(ARRAY[$1::uuid])', [draft]))).rejects.toThrow('project_closed');
    await t.asUser(owner, (q) => q('SELECT app.timesheet_delete_draft($1)', [draft]));
  });

  it("B's owner: A's project / line / employee -> not_found; B sees none of C's lines", async () => {
    const bo = as(B, 'owner');
    await expect(log(bo, null, PRJ, 30)).rejects.toThrow('not_found');
    const bEmp = (
      await t.asAdmin((q) =>
        q<{ id: string }>(`INSERT INTO employees (company_id, display_name, face_photo_path) VALUES ($1, 'BE', 'test/b.jpg') RETURNING id::text AS id`, [B.companyId]),
      )
    )[0]!.id;
    await expect(log(bo, bEmp, PRJ, 30)).rejects.toThrow('not_found');
    await expect(log(as(C, 'owner'), bEmp, PRJ, 30)).rejects.toThrow('not_found');
    await expect(t.asUser(bo, (q) => q('SELECT app.timesheet_validate(ARRAY[$1::uuid])', [L[0]]))).rejects.toThrow('not_found');
    await expect(t.asUser(bo, (q) => q(`SELECT app.timesheet_update($1, '{}'::jsonb)`, [L[0]]))).rejects.toThrow('not_found');
    await expect(t.asUser(bo, (q) => q('SELECT app.project_sheet($1)', [PRJ]))).rejects.toThrow('not_found');
    expect(await t.asUser(bo, (q) => q('SELECT id FROM timesheet_lines'))).toEqual([]);
    expect(await val<string | null>(bo, 'SELECT app.timesheet_line_cost($1)::text AS v', [L[0]])).toBeNull();
    expect(await t.asUser(bo, (q) => q('SELECT * FROM app.project_spent_minutes(ARRAY[$1::uuid])', [PRJ]))).toEqual([]);
  });
});
