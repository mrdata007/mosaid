// 0080 (REVIEW STOP: personal data, wages, site-phone writes). DB lines of plan-construction §8 on
// pointage:
//   - row rule: the chief of site A reads nothing of site B (sheets, days, proposals; get / list
//     answer nothing, writes not_found); owner and sites.view_all pass; company wall
//   - day rate and gross never returned without wages.view (column not granted; month / workers
//     lists null); no CIN / CNSS number to the site (roster flag only)
//   - the site phone (shop account, draft-only role + attendance.draft, member) drafts, never signs,
//     never validates, never proposes, never stores a drive file
//   - validated sheet immutable for every role (app_owner too); a correction = reversal (+ corrected
//     row); already_reversed
//   - duplicate ID number refused; a worker cannot be full-day on two sites the same day (two
//     half-days pass); the rule also holds through a correction
//   - replays on sheet save / sign / correct / propose
//   - save_employee restated: old keys as before, new keys, day rate needs wages.edit, identity check
//   - proposals: ID photo = encrypted drive file in RH / Pièces d'identité, locked, unreadable by the
//     chief, readable by employees.view + drive.view; accept makes the employee and counts its rows;
//     refuse sends the photo to the bin; validation waits for a proposed worker
//   - month: validated sheets only, half-days, overtime, sites, gross = rate x days; red list; CSV
//   - project labour includes full and half days from validated sheets on that site
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDb, type TestDb, type UserCtx } from '../src/testing.js';
import { seedInvoicing, type InvoicingCo } from './fixtures/invoicing.js';

let t: TestDb;
let C: InvoicingCo;
let Z: InvoicingCo;
let siteA = '';
let siteB = '';
let chiefA = '';
let chiefB = '';
let phone = '';
let approverNoWages = '';
let today = '';
let ahmed = '';
let brahim = '';
let driss = '';

const uuid = () => crypto.randomUUID();
const FACE = `file:${crypto.randomUUID()}`;
const val = async <T>(who: UserCtx, sql: string, params: unknown[] = []): Promise<T> => (await t.asUser(who, (q) => q<{ v: T }>(sql, params)))[0]!.v;
const rows = <R = Record<string, unknown>>(who: UserCtx, sql: string, params: unknown[] = []) => t.asUser(who, (q) => q<R & Record<string, unknown>>(sql, params));
const admin = <T extends Record<string, unknown>>(sql: string, params: unknown[] = []) => t.asAdmin((q) => q<T>(sql, params));
const as = (u: string): UserCtx => ({ userId: u, companyId: C.co.companyId });
const daysAgo = (n: number) => {
  const d = new Date(`${today}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - n);
  return d.toISOString().slice(0, 10);
};
const ym = () => ({ y: Number(today.slice(0, 4)), m: Number(today.slice(5, 7)) });
/** Yesterday is in this month (false on the 1st: the month figures then hold today only). */
const sameMonth = () => daysAgo(1).slice(0, 7) === today.slice(0, 7);

const createSite = (who: UserCtx, name: string) =>
  val<string>(who, `SELECT app.create_chantier_once($1, NULL, $2, NULL, '{}'::jsonb, 'suivi', ARRAY['Gros œuvre'])::text AS v`, [uuid(), name]);
const setMembers = (who: UserCtx, project: string, members: { user_id: string; role: string }[]) =>
  t.asUser(who, (q) => q('SELECT app.set_chantier_members($1, $2::jsonb)', [project, JSON.stringify(members)]));
const saveEmployee = (who: UserCtx, p: object) => val<string>(who, `SELECT app.save_employee($1::jsonb)::text AS v`, [JSON.stringify(p)]);
type Day = { employee_id?: string; proposal_id?: string; state: string; minutes?: number; overtime_minutes?: number; lot_id?: string; note?: string };
const save = (who: UserCtx, project: string, date: string, days: Day[], event = uuid()) =>
  val<string>(who, `SELECT app.attendance_sheet_save_once($1, $2, $3::date, '2026-01-01T08:00:00Z'::timestamptz, NULL, $4::jsonb)::text AS v`, [
    event,
    project,
    date,
    JSON.stringify(days),
  ]);
const sign = (who: UserCtx, sheet: string, event = uuid()) => val<string>(who, `SELECT app.attendance_sheet_sign_once($1, $2)::text AS v`, [event, sheet]);
const validate = (who: UserCtx, sheet: string) => t.asUser(who, (q) => q('SELECT app.attendance_sheet_validate($1)', [sheet]));
const reject = (who: UserCtx, sheet: string, note = 'Mauvais nombre') => t.asUser(who, (q) => q('SELECT app.attendance_sheet_reject($1, $2)', [sheet, note]));
const correct = (who: UserCtx, day: string, state: string | null, reason = 'Erreur', event = uuid()) =>
  val<string>(who, `SELECT app.correct_attendance_day_once($1, $2, $3, NULL, NULL, $4)::text AS v`, [event, day, state, reason]);
const month = (who: UserCtx, project: string | null = null) =>
  rows<{ employee_id: string; full_days: number; half_days: number; overtime_minutes: number; gross_centimes: string | null; pay_basis: string | null; sites: { projectId: string; fullDays: number; halfDays: number }[] }>(
    who,
    'SELECT employee_id::text, full_days, half_days, overtime_minutes, gross_centimes::text, pay_basis, sites FROM app.attendance_month($1, $2, $3::uuid)',
    [ym().y, ym().m, project],
  );
const sheetStatus = async (sheet: string) => (await admin<{ s: string }>('SELECT status AS s FROM attendance_sheets WHERE id = $1', [sheet]))[0]!.s;
const dayId = async (sheet: string, emp: string) =>
  (await admin<{ id: string }>(`SELECT id::text FROM attendance_days WHERE sheet_id = $1 AND employee_id = $2 AND entry = 'roll_call'`, [sheet, emp]))[0]!.id;

/** An encrypted drive file stored BY `who` (the chief: attendance.draft, no drive.upload). */
async function driveFile(who: UserCtx, mime = 'image/jpeg'): Promise<string> {
  const key = await val<string>(who, `SELECT key_id::text AS v FROM app.drive_upload_key(gen_random_uuid(), $1)`, [`k1:${'A'.repeat(80)}`]);
  const id = uuid();
  await val(who, `SELECT app.register_file($1, 'drive', $2, 1234, $3, 'aesgcm-v1', $4::uuid)::text AS v`, [id, mime, 'a'.repeat(64), key]);
  return id;
}
const propose = async (who: UserCtx, project: string, name: string, event = uuid(), file?: string) =>
  val<string>(who, `SELECT app.propose_worker_once($1, $2, $3, 'Manœuvre', $4, $5, '')::text AS v`, [
    event,
    project,
    name,
    FACE,
    file ?? (await driveFile(who)),
  ]);

beforeAll(async () => {
  t = await createTestDb();
  C = await seedInvoicing(t, 'BTP Atlas');
  Z = await seedInvoicing(t, 'BTP Rif');
  today = (await admin<{ d: string }>(`SELECT app.today()::text AS d`))[0]!.d;
  siteA = await createSite(C.as('admin'), 'Villa Benali');
  siteB = await createSite(C.as('admin'), 'Immeuble Saïss');
  chiefA = C.co.userIds.chef_chantier;
  chiefB = await val<string>(C.as('owner'), `SELECT app.create_member('Chef B', '+212600000951', $1, $2)::text AS v`, [
    C.co.roleIds.chef_chantier,
    `file:${uuid()}`,
  ]);
  // The site phone: shop account, draft-only role with attendance.draft, member of site A.
  const phoneRole = await val<string>(C.as('owner'), `SELECT app.create_role('Téléphone pointage')::text AS v`);
  await t.asUser(C.as('owner'), (q) => q(`SELECT app.set_role_permissions($1, '{attendance.draft}')`, [phoneRole]));
  await admin('UPDATE company_roles SET draft_only = true WHERE id = $1', [phoneRole]);
  phone = (await admin<{ id: string }>(`INSERT INTO users (display_name, is_shop_account) VALUES ('Pointage A', true) RETURNING id::text AS id`))[0]!.id;
  await admin('INSERT INTO memberships (company_id, user_id, role_id) VALUES ($1, $2, $3)', [C.co.companyId, phone, phoneRole]);
  // An approver without wages.view.
  const apRole = await val<string>(C.as('owner'), `SELECT app.create_role('Pointage bureau')::text AS v`);
  await t.asUser(C.as('owner'), (q) =>
    q(`SELECT app.set_role_permissions($1, '{attendance.approve,employees.view,sites.view,sites.view_all}')`, [apRole]),
  );
  approverNoWages = await val<string>(C.as('owner'), `SELECT app.create_member('Bureau P', '+212600000952', $1, $2)::text AS v`, [
    apRole,
    `file:${uuid()}`,
  ]);
  await setMembers(C.as('admin'), siteA, [
    { user_id: chiefA, role: 'chef' },
    { user_id: phone, role: 'lecture' },
  ]);
  await setMembers(C.as('admin'), siteB, [{ user_id: chiefB, role: 'chef' }]);
  ahmed = await saveEmployee(C.as('owner'), {
    display_name: 'Ahmed',
    face_photo_path: `file:${uuid()}`,
    worker_kind: 'journalier',
    trade: 'Maçon',
    pay_basis: 'jour',
    day_rate_centimes: 15000,
    id_number: 'ab 123-456',
    cnss_number: '1234567',
  });
  brahim = await saveEmployee(C.as('owner'), {
    display_name: 'Brahim',
    face_photo_path: `file:${uuid()}`,
    worker_kind: 'journalier',
    pay_basis: 'jour',
    day_rate_centimes: 12000,
    id_number: 'CD777888',
  });
  driss = await saveEmployee(C.as('owner'), { display_name: 'Driss', face_photo_path: `file:${uuid()}` });
});

afterAll(async () => {
  await t.db.close();
});

describe('employees: the worker fields', () => {
  it('CIN / CNSS normalised, cnss_state derived, identity check opened once per identity change', async () => {
    const e = (await admin<Record<string, unknown>>('SELECT id_number, cnss_number, cnss_state, worker_kind, trade, pay_basis, day_rate_centimes::int AS r, identity_rev FROM employees WHERE id = $1', [ahmed]))[0]!;
    expect(e).toMatchObject({ id_number: 'AB123456', cnss_number: '1234567', cnss_state: 'immatricule', worker_kind: 'journalier', trade: 'Maçon', pay_basis: 'jour', r: 15000, identity_rev: 1 });
    const b = (await admin<{ s: string }>('SELECT cnss_state AS s FROM employees WHERE id = $1', [brahim]))[0]!;
    expect(b.s).toBe('a_immatriculer');
    const checks = await admin<{ status: string; snapshot: Record<string, unknown> }>(
      `SELECT status::text, snapshot FROM text_checks WHERE subject_type = 'worker_identity' AND subject_id = $1 ORDER BY subject_rev`,
      [ahmed],
    );
    expect(checks).toEqual([{ status: 'waiting', snapshot: { display_name: 'Ahmed', id_number: 'AB123456', cnss_number: '1234567', id_document_id: null } }]);
    // A trade change is not an identity change; a CNSS change is.
    await saveEmployee(C.as('owner'), { id: ahmed, trade: 'Coffreur' });
    expect((await admin<{ n: number }>(`SELECT count(*)::int AS n FROM text_checks WHERE subject_id = $1`, [ahmed]))[0]!.n).toBe(1);
    await saveEmployee(C.as('owner'), { id: ahmed, cnss_number: '1234568' });
    const after = await admin<{ status: string }>(`SELECT status::text FROM text_checks WHERE subject_id = $1 ORDER BY subject_rev`, [ahmed]);
    expect(after.map((x) => x.status)).toEqual(['superseded', 'waiting']);
    await saveEmployee(C.as('owner'), { id: ahmed, cnss_number: '1234567', trade: 'Maçon' });
    // An employee with neither CIN nor CNSS opens nothing (the old behaviour).
    expect((await admin<{ n: number }>(`SELECT count(*)::int AS n FROM text_checks WHERE subject_id = $1`, [driss]))[0]!.n).toBe(0);
  });

  it('same CIN twice -> duplicate_id_number; bad shape -> invalid_event; day rate needs wages.edit', async () => {
    await expect(saveEmployee(C.as('owner'), { display_name: 'X', face_photo_path: `file:${uuid()}`, id_number: 'AB-123456' })).rejects.toThrow(/duplicate_id_number/);
    await expect(saveEmployee(C.as('owner'), { id: driss, id_number: 'é!' })).rejects.toThrow(/invalid_event/);
    // rh holds wages.edit; a role with employees.edit only does not.
    await saveEmployee(C.as('rh'), { id: driss, day_rate_centimes: 9000, pay_basis: 'jour' });
    const r = await val<string>(C.as('owner'), 'SELECT app.create_role($1)::text AS v', ['Edit sans paie']);
    await t.asUser(C.as('owner'), (q) => q(`SELECT app.set_role_permissions($1, '{employees.edit,employees.view}')`, [r]));
    const u = await val<string>(C.as('owner'), `SELECT app.create_member('Ed', '+212600000953', $1, $2)::text AS v`, [r, `file:${uuid()}`]);
    await expect(saveEmployee(as(u), { id: driss, day_rate_centimes: 1 })).rejects.toThrow(/forbidden_role/);
    await expect(saveEmployee(as(u), { id: driss, trade: 'Peintre', day_rate_centimes: 1 })).rejects.toThrow(/forbidden_role/);
    expect((await admin<{ t: string; r: number }>('SELECT trade AS t, day_rate_centimes::int AS r FROM employees WHERE id = $1', [driss]))[0]).toEqual({ t: '', r: 9000 });
    await saveEmployee(as(u), { id: driss, trade: 'Peintre' });
  });

  it('day rate: not granted to app_user; the view answers with wages.view only', async () => {
    await expect(rows(C.as('owner'), 'SELECT day_rate_centimes FROM employees')).rejects.toThrow(/permission denied/);
    expect((await rows(C.as('admin'), 'SELECT id FROM employee_day_rates WHERE id = $1', [ahmed])).length).toBe(1);
    expect((await rows(as(approverNoWages), 'SELECT id FROM employee_day_rates')).length).toBe(0);
    expect((await rows(as(chiefA), 'SELECT id FROM employee_day_rates')).length).toBe(0);
    // The chief reads no employee row at all (employees.view), so no CIN either.
    expect((await rows(as(chiefA), 'SELECT id_number FROM employees')).length).toBe(0);
  });
});

describe('sheets: roll call, sign, validate', () => {
  let sheetA = '';

  it('the chief saves a draft; replay = same id, other body with the same event -> invalid_event', async () => {
    const ev = uuid();
    sheetA = await save(as(chiefA), siteA, today, [{ employee_id: ahmed, state: 'present', overtime_minutes: 60 }, { employee_id: brahim, state: 'demi' }], ev);
    expect(await save(as(chiefA), siteA, today, [{ employee_id: ahmed, state: 'present', overtime_minutes: 60 }, { employee_id: brahim, state: 'demi' }], ev)).toBe(sheetA);
    await expect(save(as(chiefA), siteA, today, [{ employee_id: ahmed, state: 'absent' }], ev)).rejects.toThrow(/invalid_event/);
    // A second save (new event) replaces the rows of the draft.
    expect(await save(as(chiefA), siteA, today, [{ employee_id: ahmed, state: 'present', overtime_minutes: 60 }, { employee_id: brahim, state: 'demi' }, { employee_id: driss, state: 'absent' }])).toBe(sheetA);
    expect((await admin<{ n: number }>('SELECT count(*)::int AS n FROM attendance_days WHERE sheet_id = $1', [sheetA]))[0]!.n).toBe(3);
  });

  it('dates: future or more than 7 days back -> invalid_date; same worker twice -> invalid_event; inactive -> not_found', async () => {
    await expect(save(as(chiefA), siteA, daysAgo(-1), [])).rejects.toThrow(/invalid_date/);
    await expect(save(as(chiefA), siteA, daysAgo(8), [])).rejects.toThrow(/invalid_date/);
    await expect(save(as(chiefA), siteA, daysAgo(3), [{ employee_id: ahmed, state: 'present' }, { employee_id: ahmed, state: 'demi' }])).rejects.toThrow(/invalid_event/);
    const gone = await saveEmployee(C.as('owner'), { display_name: 'Parti', face_photo_path: `file:${uuid()}`, active: false });
    await expect(save(as(chiefA), siteA, daysAgo(3), [{ employee_id: gone, state: 'present' }])).rejects.toThrow(/not_found/);
    await expect(save(as(chiefA), siteA, daysAgo(3), [{ employee_id: ahmed, state: 'ok' }])).rejects.toThrow(/invalid_event/);
  });

  it('a worker cannot be full-day on two sites the same day; two half-days pass', async () => {
    // Ahmed is present on A today: present or half-day on B -> worker_busy.
    await expect(save(as(chiefB), siteB, today, [{ employee_id: ahmed, state: 'present' }])).rejects.toThrow(/worker_busy/);
    await expect(save(as(chiefB), siteB, today, [{ employee_id: ahmed, state: 'demi' }])).rejects.toThrow(/worker_busy/);
    // Brahim is a half-day on A: a half-day on B passes, a full day does not; absent always passes.
    await expect(save(as(chiefB), siteB, today, [{ employee_id: brahim, state: 'present' }])).rejects.toThrow(/worker_busy/);
    const sheetB = await save(as(chiefB), siteB, today, [{ employee_id: brahim, state: 'demi' }, { employee_id: ahmed, state: 'absent' }]);
    expect(sheetB).toBeTruthy();
    // Now Brahim is full (two halves): A cannot turn him into present.
    await expect(save(as(chiefA), siteA, today, [{ employee_id: ahmed, state: 'present' }, { employee_id: brahim, state: 'present' }])).rejects.toThrow(/worker_busy/);
    // Another day is free.
    await save(as(chiefB), siteB, daysAgo(1), [{ employee_id: ahmed, state: 'present' }]);
  });

  it('row rule: the chief of B sees nothing of A; writes on A -> not_found; owner / sites.view_all see both', async () => {
    expect(await val(as(chiefB), 'SELECT app.attendance_sheet_get($1, $2::date) AS v', [siteA, today])).toBeNull();
    const listB = await val<{ projectId: string }[]>(as(chiefB), 'SELECT app.attendance_sheets_list(NULL, NULL, NULL, NULL, 200) AS v');
    expect(listB.every((r) => r.projectId === siteB)).toBe(true);
    expect((await rows(as(chiefB), 'SELECT id FROM attendance_sheets WHERE project_id = $1', [siteA])).length).toBe(0);
    expect((await rows(as(chiefB), 'SELECT id FROM attendance_days WHERE project_id = $1', [siteA])).length).toBe(0);
    await expect(save(as(chiefB), siteA, today, [])).rejects.toThrow(/not_found/);
    await expect(sign(as(chiefB), sheetA)).rejects.toThrow(/not_found/);
    await expect(validate(as(chiefB), sheetA)).rejects.toThrow(/forbidden_role/);
    const all = await val<{ projectId: string }[]>(C.as('owner'), 'SELECT app.attendance_sheets_list(NULL, NULL, NULL, NULL, 200) AS v');
    expect(new Set(all.map((r) => r.projectId))).toEqual(new Set([siteA, siteB]));
    expect((await rows(as(approverNoWages), 'SELECT id FROM attendance_sheets')).length).toBe(3);
    // Company wall: the other company's owner sees nothing, writes not_found.
    expect(await val(Z.as('owner'), 'SELECT app.attendance_sheet_get($1, $2::date) AS v', [siteA, today])).toBeNull();
    expect((await rows(Z.as('owner'), 'SELECT id FROM attendance_sheets')).length).toBe(0);
    expect((await rows(Z.as('owner'), 'SELECT id FROM attendance_days')).length).toBe(0);
    await expect(save(Z.as('owner'), siteA, today, [])).rejects.toThrow(/not_found/);
    await expect(validate(Z.as('owner'), sheetA)).rejects.toThrow(/not_found/);
  });

  it('what the site sees: roster with a noCnss flag, never a CIN, CNSS number or rate', async () => {
    const v = await val<{ roster: Record<string, unknown>[]; days: Record<string, unknown>[] }>(as(phone), 'SELECT app.attendance_sheet_get($1, $2::date) AS v', [siteA, today]);
    const text = JSON.stringify(v);
    expect(text).not.toContain('AB123456');
    expect(text).not.toContain('1234567');
    expect(text).not.toMatch(/rate|gross|cnssNumber|idNumber/i);
    expect(v.roster.find((r) => r.employeeId === brahim)).toMatchObject({ noCnss: true, workerKind: 'journalier' });
    expect(v.roster.find((r) => r.employeeId === ahmed)).toMatchObject({ noCnss: false });
    expect(v.days).toHaveLength(3);
  });

  it('roster for the site (no employees.view): day labourers and workers already on the site only; the office sees all', async () => {
    const atelier = await saveEmployee(C.as('owner'), { display_name: 'Permanent atelier', face_photo_path: `file:${uuid()}` });
    const ids = async (who: UserCtx) =>
      (await val<{ roster: { employeeId: string }[] }>(who, 'SELECT app.attendance_sheet_get($1, $2::date) AS v', [siteA, today])).roster.map((r) => r.employeeId);
    for (const who of [as(chiefA), as(phone)]) {
      const r = await ids(who);
      expect(r).toEqual(expect.arrayContaining([ahmed, brahim, driss])); // journaliers + Driss (on site A today)
      expect(r).not.toContain(atelier);
    }
    expect(await ids(C.as('admin'))).toContain(atelier);
    await saveEmployee(C.as('owner'), { id: atelier, active: false });
  });

  it('the site phone drafts but never signs, never validates; app_user writes nothing directly', async () => {
    const d = await save(as(phone), siteA, daysAgo(2), [{ employee_id: driss, state: 'present' }]);
    await expect(sign(as(phone), d)).rejects.toThrow(/forbidden_role/);
    await expect(validate(as(phone), d)).rejects.toThrow(/forbidden_role/);
    await expect(rows(as(chiefA), `UPDATE attendance_sheets SET status = 'valide' WHERE id = $1`, [d])).rejects.toThrow(/permission denied/);
    await expect(rows(as(chiefA), `DELETE FROM attendance_days WHERE sheet_id = $1`, [d])).rejects.toThrow(/permission denied/);
    await expect(rows(C.as('owner'), `INSERT INTO attendance_sheets (company_id, project_id, work_date, client_event_id, created_by, updated_by) VALUES ($1, $2, $3::date, $4, $5, $5)`, [C.co.companyId, siteA, daysAgo(5), uuid(), C.co.userIds.owner])).rejects.toThrow(/permission denied/);
  });

  it('sign (replay = same id) fixes the head-count; signed -> no more save; the signer cannot validate his own sheet', async () => {
    const ev = uuid();
    expect(await sign(as(chiefA), sheetA, ev)).toBe(sheetA);
    expect(await sign(as(chiefA), sheetA, ev)).toBe(sheetA);
    await expect(sign(as(chiefA), sheetA)).rejects.toThrow(/invalid_transition/);
    expect((await admin<{ h: number; s: string }>('SELECT head_count AS h, status AS s FROM attendance_sheets WHERE id = $1', [sheetA]))[0]).toEqual({ h: 2, s: 'signe' });
    await expect(save(as(chiefA), siteA, today, [])).rejects.toThrow(/invalid_transition/);
    // A chief holding attendance.approve still cannot validate what he signed.
    const r = await val<string>(C.as('owner'), 'SELECT app.create_role($1)::text AS v', ['Chef bureau']);
    await t.asUser(C.as('owner'), (q) => q(`SELECT app.set_role_permissions($1, '{attendance.draft,attendance.approve,employees.view,sites.view,sites.view_all}')`, [r]));
    const both = await val<string>(C.as('owner'), `SELECT app.create_member('Chef bureau', '+212600000954', $1, $2)::text AS v`, [r, `file:${uuid()}`]);
    const own = await save(as(both), siteB, daysAgo(4), [{ employee_id: driss, state: 'present' }]);
    await sign(as(both), own);
    await expect(validate(as(both), own)).rejects.toThrow(/forbidden_role/);
    await validate(C.as('admin'), own);
  });

  it('reject -> the site saves again (draft) and signs again; then validate', async () => {
    await reject(C.as('admin'), sheetA);
    expect(await sheetStatus(sheetA)).toBe('rejete');
    await expect(reject(C.as('admin'), sheetA)).rejects.toThrow(/invalid_transition/);
    await save(as(chiefA), siteA, today, [{ employee_id: ahmed, state: 'present', overtime_minutes: 60, minutes: 540 }, { employee_id: brahim, state: 'demi' }]);
    expect(await sheetStatus(sheetA)).toBe('brouillon');
    await sign(as(chiefA), sheetA);
    await validate(as(approverNoWages), sheetA);
    expect(await sheetStatus(sheetA)).toBe('valide');
    await expect(validate(C.as('admin'), sheetA)).rejects.toThrow(/invalid_transition/);
  });

  it('a validated sheet never changes, for every role (app_owner too)', async () => {
    await expect(admin(`UPDATE attendance_sheets SET head_count = 9 WHERE id = $1`, [sheetA])).rejects.toThrow(/immutable_row/);
    await expect(admin(`DELETE FROM attendance_sheets WHERE id = $1`, [sheetA])).rejects.toThrow(/immutable_row/);
    await expect(admin(`UPDATE attendance_days SET state = 'absent' WHERE sheet_id = $1`, [sheetA])).rejects.toThrow(/immutable_row/);
    await expect(admin(`DELETE FROM attendance_days WHERE sheet_id = $1`, [sheetA])).rejects.toThrow(/immutable_row/);
    await expect(save(C.as('owner'), siteA, today, [])).rejects.toThrow(/invalid_transition/);
  });

  it('correction: reversal (+ corrected row); counted once; already_reversed; replay; the two-sites rule holds', async () => {
    const before = await month(C.as('admin'), siteA);
    expect(before.find((r) => r.employee_id === ahmed)).toMatchObject({ full_days: 1, half_days: 0, overtime_minutes: 60 });
    const d = await dayId(sheetA, ahmed);
    const ev = uuid();
    await expect(correct(as(chiefA), d, 'demi')).rejects.toThrow(/forbidden_role/);
    const rev = await correct(C.as('admin'), d, 'demi', 'Parti à midi', ev);
    expect(await correct(C.as('admin'), d, 'demi', 'Parti à midi', ev)).toBe(rev);
    await expect(correct(C.as('admin'), d, null)).rejects.toThrow(/already_reversed/);
    await expect(correct(C.as('admin'), rev, null)).rejects.toThrow(/invalid_transition/);
    const after = await month(C.as('admin'), siteA);
    expect(after.find((r) => r.employee_id === ahmed)).toMatchObject({ full_days: 0, half_days: 1, overtime_minutes: 0 });
    // Brahim: half on A + half on B; correcting A to present -> worker_busy, nothing written.
    const db = await dayId(sheetA, brahim);
    await expect(correct(C.as('admin'), db, 'present')).rejects.toThrow(/worker_busy/);
    expect((await admin<{ n: number }>('SELECT count(*)::int AS n FROM attendance_days WHERE reverses_day_id = $1', [db]))[0]!.n).toBe(0);
  });
});

describe('proposals: a new day labourer from the site', () => {
  let prop = '';
  let doc = '';

  it('chief stores an encrypted drive file without drive.upload; shop account and worker cannot', async () => {
    expect(await driveFile(as(chiefA))).toBeTruthy();
    expect(await driveFile(as(chiefA), 'image/png')).toBeTruthy();
    expect(await driveFile(as(chiefA), 'image/webp')).toBeTruthy();
    // Verdict C2a (Sonnet): the attendance path stores ID photos only; a drive.upload holder keeps every type.
    await expect(driveFile(as(chiefA), 'application/pdf')).rejects.toThrow(/forbidden_role/);
    await expect(driveFile(as(chiefA), 'application/vnd.openxmlformats-officedocument.wordprocessingml.document')).rejects.toThrow(/forbidden_role/);
    expect(await driveFile(C.as('rh'), 'application/pdf')).toBeTruthy();
    await expect(driveFile(as(phone))).rejects.toThrow(/forbidden_role/);
    await expect(driveFile(C.as('worker'))).rejects.toThrow(/forbidden_role/);
    // The chief still has no Drive app: no document can be created by him through drive ops.
    await expect(val(as(chiefA), `SELECT app.drive_usage() AS v`)).rejects.toThrow(/forbidden_role/);
  });

  it('propose: a locked "cin" document in RH / Pièces d\'identité; the proposer cannot read it; rh can; the checker cannot browse RH (0101), achats cannot', async () => {
    const ev = uuid();
    const file = await driveFile(as(chiefA));
    prop = await propose(as(chiefA), siteA, 'Youssef', ev, file);
    expect(await propose(as(chiefA), siteA, 'Youssef', ev, file)).toBe(prop);
    const p = (await admin<{ d: string; folder: string; parent_key: string; locked: boolean; doc_type: string; owner: string }>(
      `SELECT w.id_document_id::text AS d, f.name AS folder, r.system_key AS parent_key, d.locked, d.doc_type, d.owner_id::text AS owner
         FROM worker_proposals w JOIN drive_documents d ON d.id = w.id_document_id
         JOIN drive_folders f ON f.id = d.folder_id JOIN drive_folders r ON r.id = f.parent_id WHERE w.id = $1`,
      [prop],
    ))[0]!;
    doc = p.d;
    expect(p).toMatchObject({ folder: "Pièces d'identité", parent_key: 'rh', locked: true, doc_type: 'cin', owner: chiefA });
    const canRead = (who: UserCtx) => val<boolean>(who, 'SELECT app.drive_can_read($1) AS v', [doc]);
    expect(await canRead(as(chiefA))).toBe(false);
    expect(await canRead(C.as('rh'))).toBe(true);
    // 0101 (Ali decision 16): the Checker and finance no longer browse RH; the Checker opens the
    // photo of a waiting identity check only (below, after accept).
    expect(await canRead(C.as('checker'))).toBe(false);
    expect(await canRead(C.as('finance'))).toBe(false);
    expect(await canRead(C.as('achats'))).toBe(false);
    expect(await canRead(C.as('owner'))).toBe(true);
    // A file already used, a pdf, or someone else's file -> invalid_event.
    await expect(propose(as(chiefA), siteA, 'Y2', uuid(), file)).rejects.toThrow(/invalid_event/);
    await expect(propose(as(chiefB), siteB, 'Y4', uuid(), await driveFile(as(chiefA)))).rejects.toThrow(/invalid_event/);
    // Shop account -> forbidden_role; another site's chief -> not_found.
    await expect(propose(as(phone), siteA, 'Y5', uuid(), await driveFile(as(chiefA)))).rejects.toThrow(/forbidden_role/);
    await expect(propose(as(chiefB), siteA, 'Y6')).rejects.toThrow(/not_found/);
  });

  it('the proposal is on the sheet; validation waits for the office; the list hides the ID document from the site', async () => {
    const s = await save(as(chiefA), siteA, daysAgo(1), [{ proposal_id: prop, state: 'present' }, { employee_id: brahim, state: 'present' }]);
    await sign(as(chiefA), s);
    await expect(validate(C.as('admin'), s)).rejects.toThrow(/proposal_pending/);
    const siteList = await val<{ id: string; idDocumentId: string | null }[]>(as(chiefA), 'SELECT app.worker_proposals_list(NULL, NULL) AS v');
    expect(siteList.find((x) => x.id === prop)?.idDocumentId).toBeNull();
    const office = await val<{ id: string; idDocumentId: string | null }[]>(C.as('admin'), 'SELECT app.worker_proposals_list(NULL, NULL) AS v');
    expect(office.find((x) => x.id === prop)?.idDocumentId).toBe(doc);
    expect(await val<unknown[]>(as(chiefB), 'SELECT app.worker_proposals_list($1, NULL) AS v', [siteA])).toEqual([]);
    expect((await rows(as(chiefB), 'SELECT id FROM worker_proposals')).length).toBe(0);
  });

  it('accept: employee from the ID card (CIN required, duplicate refused), identity check, rows linked; then validate', async () => {
    const accept = (who: UserCtx, p: object) => val<string>(who, 'SELECT app.accept_worker_proposal($1, $2::jsonb)::text AS v', [prop, JSON.stringify(p)]);
    await expect(accept(as(chiefA), { id_number: 'EE111222' })).rejects.toThrow(/forbidden_role/);
    await expect(accept(C.as('admin'), {})).rejects.toThrow(/invalid_event/);
    await expect(accept(C.as('admin'), { id_number: 'AB123456' })).rejects.toThrow(/duplicate_id_number/);
    await expect(accept(as(approverNoWages), { id_number: 'EE111222' })).rejects.toThrow(/forbidden_role/); // no employees.edit
    const emp = await accept(C.as('admin'), { id_number: 'EE111222', day_rate_centimes: 10000 });
    const e = (await admin<Record<string, unknown>>(
      'SELECT display_name, worker_kind, pay_basis, day_rate_centimes::int AS r, id_document_id::text AS d, cnss_state FROM employees WHERE id = $1',
      [emp],
    ))[0]!;
    expect(e).toMatchObject({ display_name: 'Youssef', worker_kind: 'journalier', pay_basis: 'jour', r: 10000, d: doc, cnss_state: 'a_immatriculer' });
    expect((await admin<{ n: number }>('SELECT count(*)::int AS n FROM attendance_days WHERE proposal_id = $1 AND employee_id = $2', [prop, emp]))[0]!.n).toBe(1);
    await expect(accept(C.as('admin'), { id_number: 'EE111223' })).rejects.toThrow(/already_decided/);
    const check = (await admin<{ id: string }>(`SELECT id::text FROM text_checks WHERE subject_type = 'worker_identity' AND subject_id = $1`, [emp]))[0]!.id;
    // The Checker reads it (no rate), the chief does not.
    const got = await val<Record<string, unknown>>(C.as('checker'), 'SELECT app.worker_identity_check_get($1) AS v', [check]);
    expect(got).toMatchObject({ employeeId: emp, status: 'waiting', contentChanged: false, asked: { idNumber: 'EE111222', displayName: 'Youssef' } });
    expect(JSON.stringify(got)).not.toMatch(/rate|gross/i);
    await expect(val(as(chiefA), 'SELECT app.worker_identity_check_get($1) AS v', [check])).rejects.toThrow(/forbidden_role/);
    // 0101: the Checker opens the ID photo of this waiting check (and only while it waits).
    const photo = () => rows<{ document: string }>(C.as('checker'), `SELECT name AS document FROM app.worker_check_photo($1, 'id')`, [check]);
    expect((await photo()).length).toBe(1);
    await t.asUser(C.as('checker'), (q) => q('SELECT app.decide_text_check($1, true, NULL)', [check]));
    await expect(photo()).rejects.toThrow(/not_found/);
    const s = (await admin<{ id: string }>('SELECT id::text FROM attendance_sheets WHERE project_id = $1 AND work_date = $2::date', [siteA, daysAgo(1)]))[0]!.id;
    await validate(C.as('admin'), s);
  });

  it('refuse: reason required, ID photo to the bin, its rows never count, the site cannot put him back', async () => {
    const p2 = await propose(as(chiefA), siteA, 'Inconnu');
    const s = await save(as(chiefA), siteA, daysAgo(3), [{ proposal_id: p2, state: 'present' }]);
    await expect(t.asUser(C.as('admin'), (q) => q('SELECT app.reject_worker_proposal($1, $2)', [p2, ' ']))).rejects.toThrow(/invalid_event/);
    await t.asUser(C.as('admin'), (q) => q('SELECT app.reject_worker_proposal($1, $2)', [p2, 'Pas de pièce valable']));
    const d = (await admin<{ trashed: boolean }>(
      'SELECT d.trashed_at IS NOT NULL AS trashed FROM worker_proposals w JOIN drive_documents d ON d.id = w.id_document_id WHERE w.id = $1',
      [p2],
    ))[0]!;
    expect(d.trashed).toBe(true);
    await expect(save(as(chiefA), siteA, daysAgo(3), [{ proposal_id: p2, state: 'present' }])).rejects.toThrow(/invalid_transition/);
    await sign(as(chiefA), s);
    await validate(C.as('admin'), s);
    expect((await admin<{ n: number }>('SELECT count(*)::int AS n FROM attendance_days WHERE proposal_id = $1 AND employee_id IS NOT NULL', [p2]))[0]!.n).toBe(0);
  });
});

describe('self-approval guard (Verdict C2a fix 1)', () => {
  let both = '';
  beforeAll(async () => {
    // One person who can propose, accept and tick identities: the brake must still hold.
    const r = await val<string>(C.as('owner'), 'SELECT app.create_role($1)::text AS v', ['Bureau chantier']);
    await t.asUser(C.as('owner'), (q) =>
      q(`SELECT app.set_role_permissions($1, '{attendance.draft,attendance.approve,employees.view,employees.edit,sites.view,sites.view_all,text.check,partners.view}')`, [r]),
    );
    both = await val<string>(C.as('owner'), `SELECT app.create_member('Bureau chantier', '+212600000955', $1, $2)::text AS v`, [r, `file:${uuid()}`]);
  });
  const accept = (who: UserCtx, prop: string, cin: string) =>
    val<string>(who, 'SELECT app.accept_worker_proposal($1, $2::jsonb)::text AS v', [prop, JSON.stringify({ id_number: cin })]);
  const checkOf = async (emp: string) =>
    (await admin<{ id: string }>(`SELECT id::text FROM text_checks WHERE subject_type = 'worker_identity' AND subject_id = $1 AND status = 'waiting'`, [emp]))[0]!.id;
  const decide = (who: UserCtx, check: string) => t.asUser(who, (q) => q('SELECT app.decide_text_check($1, true, NULL)', [check]));

  it('the proposer cannot accept or refuse his own proposal; another approver can', async () => {
    const p = await propose(as(both), siteA, 'Hassan');
    await expect(accept(as(both), p, 'HH100200')).rejects.toThrow(/forbidden_role/);
    await expect(t.asUser(as(both), (q) => q('SELECT app.reject_worker_proposal($1, $2)', [p, 'non']))).rejects.toThrow(/forbidden_role/);
    const emp = await accept(C.as('admin'), p, 'HH100200');
    const list = await val<{ id: string; selfDecided: boolean }[]>(C.as('admin'), 'SELECT app.worker_proposals_list(NULL, NULL) AS v');
    expect(list.find((x) => x.id === p)?.selfDecided).toBe(false);
    // The identity check: the asker (admin) and the proposer (both) are refused; the Checker passes.
    const check = await checkOf(emp);
    await expect(decide(C.as('admin'), check)).rejects.toThrow(/forbidden_role/);
    await expect(decide(as(both), check)).rejects.toThrow(/forbidden_role/);
    await decide(C.as('checker'), check);
    const got = await val<{ status: string; selfApproved: boolean }>(C.as('checker'), 'SELECT app.worker_identity_check_get($1) AS v', [check]);
    expect(got).toMatchObject({ status: 'approved', selfApproved: false });
  });

  it('a second text.check holder decides a check he neither asked nor proposed', async () => {
    const p = await propose(as(chiefA), siteA, 'Karim');
    const emp = await accept(as(both), p, 'KK300400');
    await decide(C.as('admin'), await checkOf(emp));
    expect((await admin<{ s: string }>(`SELECT status::text AS s FROM text_checks WHERE subject_type = 'worker_identity' AND subject_id = $1`, [emp]))[0]!.s).toBe('approved');
  });

  it('the owner passes (switch on) and is flagged selfDecided / selfApproved', async () => {
    const p = await propose(C.as('owner'), siteA, 'Omar');
    const emp = await accept(C.as('owner'), p, 'OO500600');
    const list = await val<{ id: string; selfDecided: boolean }[]>(C.as('owner'), 'SELECT app.worker_proposals_list(NULL, NULL) AS v');
    expect(list.find((x) => x.id === p)?.selfDecided).toBe(true);
    const check = await checkOf(emp);
    await decide(C.as('owner'), check);
    expect(await val<{ selfApproved: boolean }>(C.as('owner'), 'SELECT app.worker_identity_check_get($1) AS v', [check])).toMatchObject({ selfApproved: true });
  });
});

describe('month list, red list, export', () => {
  it('validated sheets only; gross = rate x (days + half / 2) with wages.view, else null; sites per worker', async () => {
    const m = await month(C.as('admin'));
    const a = m.find((r) => r.employee_id === ahmed)!;
    const b = m.find((r) => r.employee_id === brahim)!;
    // Ahmed: today on A corrected to a half-day (B yesterday is a draft: not counted).
    expect(a).toMatchObject({ full_days: 0, half_days: 1, gross_centimes: '7500', pay_basis: 'jour' });
    // Brahim: half today on A (validated) + present yesterday on A (validated, same month unless today
    // is the 1st); today's half on B is a draft.
    const full = sameMonth() ? 1 : 0;
    expect(b).toMatchObject({ full_days: full, half_days: 1, gross_centimes: String(12000 * full + 6000) });
    expect(b.sites).toEqual([expect.objectContaining({ projectId: siteA, fullDays: full, halfDays: 1 })]);
    const nw = await month(as(approverNoWages));
    expect(nw.find((r) => r.employee_id === brahim)).toMatchObject({ full_days: full, gross_centimes: null, pay_basis: null });
    await expect(month(as(chiefA))).rejects.toThrow(/forbidden_role/);
    await expect(month(C.as('rh'))).rejects.toThrow(/forbidden_role/);
  });

  it('red list: worked without a CNSS number', async () => {
    const red = await rows<{ employee_id: string }>(C.as('admin'), 'SELECT employee_id::text FROM app.workers_without_cnss($1, $2)', [ym().y, ym().m]);
    const ids = red.map((r) => r.employee_id);
    expect(ids).toContain(brahim);
    expect(ids).not.toContain(ahmed);
  });

  it('CSV: header + one line per worker, French decimals, formula cells neutralised; no gross without wages.view', async () => {
    await saveEmployee(C.as('owner'), { id: brahim, display_name: '=HYPERLINK("x")' });
    const csv = await val<string>(C.as('admin'), 'SELECT app.attendance_export_csv($1, $2) AS v', [ym().y, ym().m]);
    const lines = csv.trim().split('\r\n');
    expect(lines[0]).toBe('Nom;CIN;N° CNSS;Type;Métier;Jours;Demi-journées;Heures sup. (min);Chantiers;Identité vérifiée;Brut (DH)');
    const bl = lines.find((l) => l.includes('HYPERLINK'))!;
    expect(bl.startsWith(`"'=HYPERLINK(""x"")"`)).toBe(true);
    expect(bl.endsWith(sameMonth() ? ';180,00' : ';60,00')).toBe(true);
    const nw = await val<string>(as(approverNoWages), 'SELECT app.attendance_export_csv($1, $2) AS v', [ym().y, ym().m]);
    expect(nw.trim().split('\r\n').find((l) => l.includes('HYPERLINK'))!.endsWith(';')).toBe(true);
    await saveEmployee(C.as('owner'), { id: brahim, display_name: 'Brahim' });
  });

  it('project actuals include validated full and half days from this site', async () => {
    const a = (await rows<{ labour: string }>(C.as('owner'), 'SELECT (app.project_actuals($1)).labour_centimes::text AS labour', [siteA]))[0]!;
    // Ahmed and Brahim worked half a day each today. Brahim and Youssef worked yesterday.
    expect(a.labour).toBe('35500');
  });
});

describe('site privacy wall and CIN/CNSS masking (#94)', () => {
  let salim = '';
  let nabil = '';
  let siteAApproverNoEmp = '';
  let siteAApproverWithEmp = '';
  let allSitesNoEmp = '';

  const fullMonth = (who: UserCtx, project: string | null = null) =>
    rows<{
      employee_id: string;
      display_name: string;
      id_number: string | null;
      cnss_number: string | null;
      full_days: number;
      half_days: number;
      overtime_minutes: number;
      gross_centimes: string | null;
      pay_basis: string | null;
      sites: { projectId: string; name: string; fullDays: number; halfDays: number }[];
    }>(
      who,
      'SELECT employee_id::text, display_name, id_number, cnss_number, full_days, half_days, overtime_minutes, gross_centimes::text, pay_basis, sites FROM app.attendance_month($1, $2, $3::uuid)',
      [ym().y, ym().m, project],
    );

  const withoutCnss = (who: UserCtx) =>
    rows<{
      employee_id: string;
      display_name: string;
      id_number: string | null;
      full_days: number;
      half_days: number;
      sites: { projectId: string; name: string; fullDays: number; halfDays: number }[];
    }>(
      who,
      'SELECT employee_id::text, display_name, id_number, full_days, half_days, sites FROM app.workers_without_cnss($1, $2)',
      [ym().y, ym().m],
    );

  beforeAll(async () => {
    // Two workers validated ONLY on siteB (salim without CNSS, nabil with CNSS) + brahim half-day on siteB today.
    salim = await saveEmployee(C.as('owner'), {
      display_name: 'Salim SiteB',
      face_photo_path: `file:${uuid()}`,
      worker_kind: 'journalier',
      pay_basis: 'jour',
      day_rate_centimes: 10000,
      id_number: 'ZZ998877',
    });
    nabil = await saveEmployee(C.as('owner'), {
      display_name: 'Nabil SiteB',
      face_photo_path: `file:${uuid()}`,
      worker_kind: 'journalier',
      pay_basis: 'jour',
      day_rate_centimes: 11000,
      id_number: 'NN112233',
      cnss_number: '7778889',
    });
    const sheetB = await save(as(chiefB), siteB, today, [
      { employee_id: brahim, state: 'demi' },
      { employee_id: salim, state: 'present', overtime_minutes: 90 },
      { employee_id: nabil, state: 'present' },
    ]);
    await sign(as(chiefB), sheetB);
    await validate(C.as('admin'), sheetB);

    // Grant exact permission sets directly in role_permissions (bypassing set_role_permissions's
    // requires-closure) to test the DB definer functions' own site privacy wall and PII gates.
    const grantExact = async (roleId: string, codes: string[]) => {
      await admin(
        `INSERT INTO role_permissions (company_id, role_id, permission_code)
         SELECT $1, $2, c FROM unnest($3::text[]) AS c`,
        [C.co.companyId, roleId, codes],
      );
    };

    const roleNoEmp = await val<string>(C.as('owner'), 'SELECT app.create_role($1)::text AS v', ['Approver SiteA sans RH']);
    await grantExact(roleNoEmp, ['attendance.approve', 'wages.view']);
    siteAApproverNoEmp = await val<string>(C.as('owner'), `SELECT app.create_member('Appr A', '+212600000971', $1, $2)::text AS v`, [
      roleNoEmp,
      `file:${uuid()}`,
    ]);

    const roleWithEmp = await val<string>(C.as('owner'), 'SELECT app.create_role($1)::text AS v', ['Approver SiteA avec RH']);
    await grantExact(roleWithEmp, ['attendance.approve', 'employees.view', 'wages.view']);
    siteAApproverWithEmp = await val<string>(C.as('owner'), `SELECT app.create_member('Appr A RH', '+212600000972', $1, $2)::text AS v`, [
      roleWithEmp,
      `file:${uuid()}`,
    ]);

    const roleAllNoEmp = await val<string>(C.as('owner'), 'SELECT app.create_role($1)::text AS v', ['Approver Tous sans RH']);
    await grantExact(roleAllNoEmp, ['attendance.approve', 'sites.view_all']);
    allSitesNoEmp = await val<string>(C.as('owner'), `SELECT app.create_member('Appr All', '+212600000973', $1, $2)::text AS v`, [
      roleAllNoEmp,
      `file:${uuid()}`,
    ]);

    await setMembers(C.as('admin'), siteA, [
      { user_id: chiefA, role: 'chef' },
      { user_id: phone, role: 'lecture' },
      { user_id: siteAApproverNoEmp, role: 'lecture' },
      { user_id: siteAApproverWithEmp, role: 'lecture' },
    ]);
  });

  it('site-scoped approver without employees.view sees only visible site A and no CIN/CNSS across month, without_cnss, and export', async () => {
    expect(await val<boolean>(as(siteAApproverNoEmp), `SELECT app.has_permission('sites.view_all') AS v`)).toBe(false);
    expect(await val<boolean>(as(siteAApproverNoEmp), `SELECT app.has_permission('employees.view') AS v`)).toBe(false);
    const full = sameMonth() ? 1 : 0;
    const m = await fullMonth(as(siteAApproverNoEmp));
    const ids = m.map((r) => r.employee_id);
    expect(ids).toContain(ahmed);
    expect(ids).toContain(brahim);
    expect(ids).not.toContain(salim);
    expect(ids).not.toContain(nabil);
    // Brahim worked on both siteA and siteB, but only siteA counts (half_days = 1, not 2; gross excludes siteB).
    const b = m.find((r) => r.employee_id === brahim)!;
    expect(b).toMatchObject({
      id_number: null,
      cnss_number: null,
      full_days: full,
      half_days: 1,
      gross_centimes: String(12000 * full + 6000),
    });
    expect(b.sites).toEqual([expect.objectContaining({ projectId: siteA, fullDays: full, halfDays: 1 })]);
    // Ahmed has CIN & CNSS in DB, but caller lacks employees.view -> both NULL.
    const a = m.find((r) => r.employee_id === ahmed)!;
    expect(a).toMatchObject({ id_number: null, cnss_number: null });
    expect(JSON.stringify(m)).not.toMatch(/Immeuble Saïss|Salim SiteB|Nabil SiteB|AB123456|1234567|CD777888|ZZ998877|NN112233|7778889/);

    // Explicit hidden projectId -> empty set; explicit visible projectId -> site A rows with masked CIN/CNSS.
    expect(await fullMonth(as(siteAApproverNoEmp), siteB)).toEqual([]);
    const onlyA = await fullMonth(as(siteAApproverNoEmp), siteA);
    expect(onlyA.map((r) => r.employee_id)).toContain(ahmed);
    expect(onlyA.every((r) => r.id_number === null && r.cnss_number === null)).toBe(true);

    // workers_without_cnss: only visible-site workers who truly lack CNSS (brahim, NOT ahmed who has CNSS, NOT salim on hidden siteB), with id_number NULL.
    const red = await withoutCnss(as(siteAApproverNoEmp));
    expect(red.map((r) => r.employee_id)).toContain(brahim);
    expect(red.map((r) => r.employee_id)).not.toContain(ahmed);
    expect(red.map((r) => r.employee_id)).not.toContain(salim);
    expect(red.map((r) => r.employee_id)).not.toContain(nabil);
    expect(red.find((r) => r.employee_id === brahim)).toMatchObject({ id_number: null, full_days: full, half_days: 1 });
    expect(red.find((r) => r.employee_id === brahim)!.sites).toEqual([expect.objectContaining({ projectId: siteA })]);

    // CSV export: excludes siteB, siteB-only workers, and all CIN/CNSS values.
    const csv = await val<string>(as(siteAApproverNoEmp), 'SELECT app.attendance_export_csv($1, $2) AS v', [ym().y, ym().m]);
    expect(csv).toContain('Villa Benali');
    expect(csv).toContain('"Ahmed";"";"";');
    expect(csv).not.toMatch(/Immeuble Saïss|Salim SiteB|Nabil SiteB|AB123456|1234567|CD777888|ZZ998877|NN112233|7778889/);
  });

  it('site-scoped approver WITH employees.view sees CIN/CNSS on site A but still nothing from hidden site B', async () => {
    const m = await fullMonth(as(siteAApproverWithEmp));
    expect(m.map((r) => r.employee_id)).not.toContain(salim);
    expect(m.map((r) => r.employee_id)).not.toContain(nabil);
    expect(m.find((r) => r.employee_id === ahmed)).toMatchObject({ id_number: 'AB123456', cnss_number: '1234567' });
    expect(m.find((r) => r.employee_id === brahim)).toMatchObject({ id_number: 'CD777888', cnss_number: null, half_days: 1 });
    expect(await fullMonth(as(siteAApproverWithEmp), siteB)).toEqual([]);
    const red = await withoutCnss(as(siteAApproverWithEmp));
    expect(red.find((r) => r.employee_id === brahim)).toMatchObject({ id_number: 'CD777888' });
    expect(red.map((r) => r.employee_id)).not.toContain(salim);
    expect(red.map((r) => r.employee_id)).not.toContain(ahmed);
  });

  it('sites.view_all approver without employees.view sees both sites with CIN/CNSS masked and accurate without_cnss', async () => {
    const m = await fullMonth(as(allSitesNoEmp));
    expect(m.map((r) => r.employee_id)).toEqual(expect.arrayContaining([ahmed, brahim, salim, nabil]));
    expect(m.every((r) => r.id_number === null && r.cnss_number === null)).toBe(true);
    expect(m.find((r) => r.employee_id === brahim)!.sites.map((s) => s.projectId).sort()).toEqual([siteA, siteB].sort());

    const red = await withoutCnss(as(allSitesNoEmp));
    expect(red.map((r) => r.employee_id)).toEqual(expect.arrayContaining([brahim, salim]));
    expect(red.map((r) => r.employee_id)).not.toContain(ahmed);
    expect(red.map((r) => r.employee_id)).not.toContain(nabil);
    expect(red.every((r) => r.id_number === null)).toBe(true);

    const csv = await val<string>(as(allSitesNoEmp), 'SELECT app.attendance_export_csv($1, $2) AS v', [ym().y, ym().m]);
    expect(csv).toContain('Villa Benali');
    expect(csv).toContain('Immeuble Saïss');
    expect(csv).not.toMatch(/AB123456|1234567|CD777888|ZZ998877|NN112233|7778889/);
  });

  it('authorized admin/owner with sites.view_all and employees.view still sees both sites, CIN, CNSS, and wages', async () => {
    const m = await fullMonth(C.as('admin'));
    expect(m.find((r) => r.employee_id === ahmed)).toMatchObject({ id_number: 'AB123456', cnss_number: '1234567' });
    expect(m.find((r) => r.employee_id === salim)).toMatchObject({ id_number: 'ZZ998877', cnss_number: null, full_days: 1, overtime_minutes: 90, gross_centimes: '10000' });
    expect(m.find((r) => r.employee_id === nabil)).toMatchObject({ id_number: 'NN112233', cnss_number: '7778889', full_days: 1 });
    expect(m.find((r) => r.employee_id === brahim)!.half_days).toBe(2);
    const red = await withoutCnss(C.as('admin'));
    expect(red.map((r) => r.employee_id)).toEqual(expect.arrayContaining([brahim, salim]));
    expect(red.map((r) => r.employee_id)).not.toContain(ahmed);
    expect(red.map((r) => r.employee_id)).not.toContain(nabil);
    expect(red.find((r) => r.employee_id === salim)).toMatchObject({ id_number: 'ZZ998877' });
  });

  it('internal helper _attendance_counted stays non-executable by app_user', async () => {
    await expect(
      rows(C.as('owner'), `SELECT * FROM app._attendance_counted($1::date, $1::date, NULL)`, [today]),
    ).rejects.toThrow(/permission denied/);
  });

  it('workers_without_cnss enforces attendance.approve and date validation even when no employee lacks CNSS under nested-loop plan', async () => {
    // Ensure company Z has zero employees with cnss_number IS NULL so a SQL-language inner join could short-circuit.
    await admin(
      `UPDATE employees SET cnss_number = '9900001', cnss_state = 'immatricule'
        WHERE company_id = $1 AND cnss_number IS NULL`,
      [Z.co.companyId],
    );
    const missingInZ = (
      await admin<{ n: number }>('SELECT count(*)::int AS n FROM employees WHERE company_id = $1 AND cnss_number IS NULL', [Z.co.companyId])
    )[0]!.n;
    expect(missingInZ).toBe(0);

    await expect(
      t.asUser(Z.as('achats'), async (q) => {
        await q('SET LOCAL enable_hashjoin = off');
        await q('SET LOCAL enable_mergejoin = off');
        return q('SELECT * FROM app.workers_without_cnss($1, $2)', [ym().y, ym().m]);
      }),
    ).rejects.toThrow(/forbidden_role/);

    await expect(
      t.asUser(Z.as('owner'), async (q) => {
        await q('SET LOCAL enable_hashjoin = off');
        await q('SET LOCAL enable_mergejoin = off');
        return q('SELECT * FROM app.workers_without_cnss($1, $2)', [ym().y, 13]);
      }),
    ).rejects.toThrow(/invalid_event/);
  });
});
