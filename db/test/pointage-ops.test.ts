// 0105 (REVIEW STOP: personal data). Pointage follow-ups:
//   - the CIN typed on the site: stored apart (normalised, shape 1-2 letters + digits), never in the
//     note, not readable by app_user, audit row masked; read back (workers.proposals idNumber) only by
//     whoever may see the worker's RH folder (drive_level of the ID card's folder): owner / admin /
//     rh / checker on this base, never the site chief, the site phone or achats; an explicit RH rule
//     closes it as it closes the folder; accept without id_number takes it (RH readers only)
//   - replays: same event + same CIN -> same id; another CIN -> invalid_event; no CIN = the 0080 hash
//   - company wall
//   - attendance_my_sites: attendance.draft (the shop phone without sites.view), visible + open sites
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDb, type TestDb, type UserCtx } from '../src/testing.js';
import { seedInvoicing, type InvoicingCo } from './fixtures/invoicing.js';

let t: TestDb;
let C: InvoicingCo;
let Z: InvoicingCo;
let siteA = '';
let siteB = '';
let siteZ = '';
let chiefA = '';
let chiefB = '';
let phone = '';
let noDrive = '';

const uuid = () => crypto.randomUUID();
const FACE = `file:${crypto.randomUUID()}`;
const val = async <T>(who: UserCtx, sql: string, params: unknown[] = []): Promise<T> => (await t.asUser(who, (q) => q<{ v: T }>(sql, params)))[0]!.v;
const admin = <T extends Record<string, unknown>>(sql: string, params: unknown[] = []) => t.asAdmin((q) => q<T>(sql, params));
const as = (u: string): UserCtx => ({ userId: u, companyId: C.co.companyId });
const createSite = (who: UserCtx, name: string) =>
  val<string>(who, `SELECT app.create_chantier_once($1, NULL, $2, NULL, '{}'::jsonb, 'suivi', ARRAY['Gros œuvre'])::text AS v`, [uuid(), name]);
const setMembers = (who: UserCtx, project: string, members: { user_id: string; role: string }[]) =>
  t.asUser(who, (q) => q('SELECT app.set_chantier_members($1, $2::jsonb)', [project, JSON.stringify(members)]));

async function driveFile(who: UserCtx): Promise<string> {
  const key = await val<string>(who, `SELECT key_id::text AS v FROM app.drive_upload_key(gen_random_uuid(), $1)`, [`k1:${'A'.repeat(80)}`]);
  const id = uuid();
  await val(who, `SELECT app.register_file($1, 'drive', 'image/jpeg', 1234, $2, 'aesgcm-v1', $3::uuid)::text AS v`, [id, 'a'.repeat(64), key]);
  return id;
}
const propose = async (who: UserCtx, project: string, name: string, cin: string | null, event = uuid(), file?: string) =>
  val<string>(who, `SELECT app.propose_worker_once($1, $2, $3, 'Manœuvre', $4, $5, '', $6)::text AS v`, [
    event,
    project,
    name,
    FACE,
    file ?? (await driveFile(who)),
    cin,
  ]);
type Row = { id: string; idNumber: string | null; note: string };
const list = (who: UserCtx) => val<Row[]>(who, 'SELECT app.worker_proposals_list(NULL, NULL) AS v');
const cinSeenBy = async (who: UserCtx, prop: string) => (await list(who)).find((r) => r.id === prop)?.idNumber;
const mySites = (who: UserCtx) => val<{ projectId: string; name: string }[]>(who, 'SELECT app.attendance_my_sites() AS v');

beforeAll(async () => {
  t = await createTestDb();
  C = await seedInvoicing(t, 'BTP Oasis');
  Z = await seedInvoicing(t, 'BTP Atlas Z');
  siteA = await createSite(C.as('admin'), 'Villa Ouarzazate');
  siteB = await createSite(C.as('admin'), 'École Zagora');
  siteZ = await createSite(Z.as('admin'), 'Chantier Z');
  chiefA = C.co.userIds.chef_chantier;
  chiefB = await val<string>(C.as('owner'), `SELECT app.create_member('Chef B', '+212600000971', $1, $2)::text AS v`, [
    C.co.roleIds.chef_chantier,
    `file:${uuid()}`,
  ]);
  const phoneRole = await val<string>(C.as('owner'), `SELECT app.create_role('Téléphone chantier')::text AS v`);
  await t.asUser(C.as('owner'), (q) => q(`SELECT app.set_role_permissions($1, '{attendance.draft}')`, [phoneRole]));
  await admin('UPDATE company_roles SET draft_only = true WHERE id = $1', [phoneRole]);
  phone = (await admin<{ id: string }>(`INSERT INTO users (display_name, is_shop_account) VALUES ('Tél chantier', true) RETURNING id::text AS id`))[0]!.id;
  await admin('INSERT INTO memberships (company_id, user_id, role_id) VALUES ($1, $2, $3)', [C.co.companyId, phone, phoneRole]);
  // An approver who may accept workers but has no Drive (so no RH folder).
  const nd = await val<string>(C.as('owner'), `SELECT app.create_role('Bureau sans Drive')::text AS v`);
  await t.asUser(C.as('owner'), (q) =>
    q(`SELECT app.set_role_permissions($1, '{attendance.approve,employees.view,employees.edit,sites.view,sites.view_all}')`, [nd]),
  );
  noDrive = await val<string>(C.as('owner'), `SELECT app.create_member('Bureau ND', '+212600000972', $1, $2)::text AS v`, [nd, `file:${uuid()}`]);
  await setMembers(C.as('admin'), siteA, [
    { user_id: chiefA, role: 'chef' },
    { user_id: phone, role: 'lecture' },
  ]);
  await setMembers(C.as('admin'), siteB, [{ user_id: chiefB, role: 'chef' }]);
});

afterAll(async () => {
  await t.db.close();
});

describe('the CIN typed on the site', () => {
  let prop = '';
  const ev = uuid();
  let file = '';

  it('stored apart, normalised; never in the note; app_user cannot read the table; audit masked', async () => {
    file = await driveFile(as(chiefA));
    prop = await propose(as(chiefA), siteA, 'Youssef', ' bk-123 456 ', ev, file);
    expect(await admin<{ n: string }>('SELECT id_number AS n FROM worker_proposal_ids WHERE proposal_id = $1', [prop])).toEqual([{ n: 'BK123456' }]);
    expect((await admin<{ note: string }>('SELECT note FROM worker_proposals WHERE id = $1', [prop]))[0]!.note).toBe('');
    await expect(t.asUser(C.as('owner'), (q) => q('SELECT id_number FROM worker_proposal_ids'))).rejects.toThrow(/permission denied/);
    await expect(t.asUser(as(chiefA), (q) => q('SELECT * FROM worker_proposal_ids'))).rejects.toThrow(/permission denied/);
    const audit = await admin<{ t: string; new_row: Record<string, unknown> }>(
      `SELECT table_name AS t, new_row FROM audit_log WHERE table_name = 'worker_proposal_ids' AND row_id = $1`,
      [prop],
    );
    expect(audit).toHaveLength(1);
    expect(audit[0]!.new_row).toMatchObject({ proposal_id: prop, id_number: '[masqué]' });
    const leak = await admin<{ n: number }>(`SELECT count(*)::int AS n FROM audit_log WHERE (coalesce(old_row::text, '') || coalesce(new_row::text, '')) LIKE '%BK123456%'`);
    expect(leak[0]!.n).toBe(0);
    const ev2 = await admin<{ h: string }>('SELECT request_hash AS h FROM client_events WHERE client_event_id = $1', [ev]);
    expect(ev2[0]!.h).not.toContain('BK123456');
    // The table is never updated (a new CIN = the office's accept).
    await expect(admin(`UPDATE worker_proposal_ids SET id_number = 'BK1' WHERE proposal_id = $1`, [prop])).rejects.toThrow(/immutable_row/);
  });

  it('shape: 1-2 letters + digits; anything else -> invalid_event (nothing stored)', async () => {
    for (const bad of ['123456', 'ABC12345', 'B', 'BK12A45', 'é123456', 'BK']) {
      await expect(propose(as(chiefA), siteA, 'X', bad)).rejects.toThrow(/invalid_event/);
    }
    expect((await admin<{ n: number }>(`SELECT count(*)::int AS n FROM worker_proposals WHERE display_name = 'X'`))[0]!.n).toBe(0);
    const p = await propose(as(chiefA), siteA, 'Lahcen', 'a12345');
    expect((await admin<{ n: string }>('SELECT id_number AS n FROM worker_proposal_ids WHERE proposal_id = $1', [p]))[0]!.n).toBe('A12345');
  });

  it('replay: same event + same CIN -> same id; another CIN -> invalid_event; no CIN keeps the 0080 call', async () => {
    expect(await propose(as(chiefA), siteA, 'Youssef', 'BK 123456', ev, file)).toBe(prop);
    await expect(propose(as(chiefA), siteA, 'Youssef', 'BK123457', ev, file)).rejects.toThrow(/invalid_event/);
    await expect(propose(as(chiefA), siteA, 'Youssef', null, ev, file)).rejects.toThrow(/invalid_event/);
    // The 7-argument call (older callers) still works and stores no CIN.
    const ev3 = uuid();
    const f3 = await driveFile(as(chiefA));
    const seven = (e: string) => val<string>(as(chiefA), `SELECT app.propose_worker_once($1, $2, 'Sans CIN', '', $3, $4, '')::text AS v`, [e, siteA, FACE, f3]);
    const p3 = await seven(ev3);
    expect(await seven(ev3)).toBe(p3);
    expect((await admin<{ n: number }>('SELECT count(*)::int AS n FROM worker_proposal_ids WHERE proposal_id = $1', [p3]))[0]!.n).toBe(0);
    expect(await cinSeenBy(C.as('admin'), p3)).toBeNull();
  });

  it('visible only to whoever may see the RH folder: owner / admin / rh / checker yes; chief, phone, achats, no-Drive office no', async () => {
    expect(await cinSeenBy(C.as('owner'), prop)).toBe('BK123456');
    expect(await cinSeenBy(C.as('admin'), prop)).toBe('BK123456');
    // rh / checker hold attendance read? No: they do not list proposals at all (attendance codes).
    await expect(list(C.as('rh'))).rejects.toThrow(/forbidden_role/);
    expect(await cinSeenBy(as(chiefA), prop)).toBeNull();
    expect(await cinSeenBy(as(phone), prop)).toBeNull();
    expect(await cinSeenBy(as(noDrive), prop)).toBeNull();
    await expect(list(C.as('achats'))).rejects.toThrow(/forbidden_role/);
    // Nothing of the CIN in what the site reads.
    expect(JSON.stringify(await list(as(chiefA)))).not.toContain('BK123456');
    expect(JSON.stringify(await list(as(phone)))).not.toContain('BK123456');
    // The same answer as the Drive for the ID card's folder, per role.
    const folder = (await admin<{ f: string }>('SELECT d.folder_id::text AS f FROM worker_proposals w JOIN drive_documents d ON d.id = w.id_document_id WHERE w.id = $1', [prop]))[0]!.f;
    const level = (who: UserCtx) => val<string>(who, 'SELECT app.drive_level($1) AS v', [folder]);
    expect(await level(C.as('rh'))).not.toBe('none');
    expect(await level(C.as('checker'))).not.toBe('none');
    expect(await level(C.as('achats'))).toBe('none');
  });

  it('an explicit RH rule closes the CIN as it closes the folder (admin out, rh role in)', async () => {
    const rh = (await admin<{ id: string }>(`SELECT id::text FROM drive_folders WHERE company_id = $1 AND system_key = 'rh' AND parent_id IS NULL`, [C.co.companyId]))[0]!.id;
    await admin(`INSERT INTO drive_folder_access (company_id, folder_id, role_id, level) VALUES ($1, $2, $3, 'read')`, [C.co.companyId, rh, C.co.roleIds.rh]);
    try {
      expect(await cinSeenBy(C.as('admin'), prop)).toBeNull();
      expect(await cinSeenBy(C.as('owner'), prop)).toBe('BK123456');
      // Accept by someone who cannot see it: the CIN must be typed.
      await expect(
        val(C.as('admin'), 'SELECT app.accept_worker_proposal($1, $2::jsonb)::text AS v', [prop, '{}']),
      ).rejects.toThrow(/invalid_event/);
    } finally {
      await admin('DELETE FROM drive_folder_access WHERE folder_id = $1', [rh]);
    }
    expect(await cinSeenBy(C.as('admin'), prop)).toBe('BK123456');
  });

  it('accept: omitted id_number -> the site CIN (RH reader); the no-Drive office must type it', async () => {
    await expect(val(as(noDrive), 'SELECT app.accept_worker_proposal($1, $2::jsonb)::text AS v', [prop, '{}'])).rejects.toThrow(/invalid_event/);
    const emp = await val<string>(C.as('admin'), 'SELECT app.accept_worker_proposal($1, $2::jsonb)::text AS v', [prop, '{}']);
    expect((await admin<{ n: string }>('SELECT id_number AS n FROM employees WHERE id = $1', [emp]))[0]!.n).toBe('BK123456');
    // A typed CIN wins over the site's.
    const p2 = await propose(as(chiefA), siteA, 'Hamid', 'HM111222');
    const e2 = await val<string>(as(noDrive), 'SELECT app.accept_worker_proposal($1, $2::jsonb)::text AS v', [p2, '{"id_number":"HM111223"}']);
    expect((await admin<{ n: string }>('SELECT id_number AS n FROM employees WHERE id = $1', [e2]))[0]!.n).toBe('HM111223');
  });

  it('the note (older builds wrote "CIN : ..." in it) goes to employees.view only; never to the site', async () => {
    const p = await val<string>(as(chiefA), `SELECT app.propose_worker_once($1, $2, 'Ancien', '', $3, $4, 'CIN : QQ998877')::text AS v`, [
      uuid(),
      siteA,
      FACE,
      await driveFile(as(chiefA)),
    ]);
    expect((await list(C.as('admin'))).find((r) => r.id === p)?.note).toBe('CIN : QQ998877');
    for (const who of [as(chiefA), as(phone)]) {
      const rows = await list(who);
      expect(rows.find((r) => r.id === p)?.note).toBe('');
      expect(JSON.stringify(rows)).not.toMatch(/QQ998877|BK123456/);
    }
  });

  it('times as Casablanca text: proposedAtLocal, signedAtLocal (sheet get + list)', async () => {
    const casa = (iso: string) => {
      const p = Object.fromEntries(
        new Intl.DateTimeFormat('en-GB', { timeZone: 'Africa/Casablanca', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
          .formatToParts(new Date(iso))
          .map((x) => [x.type, x.value]),
      );
      return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}`;
    };
    const rows = await val<{ id: string; proposedAt: string; proposedAtLocal: string }[]>(as(chiefA), 'SELECT app.worker_proposals_list(NULL, NULL) AS v');
    // PGlite carries tz data from before Morocco's 2018 change (UTC+0 in winter): there the server's
    // own conversion is the reference; on a real PostgreSQL it must match Node's (ICU) clock.
    const pglite = /PGlite/.test((await admin<{ v: string }>('SELECT version() AS v'))[0]!.v);
    const casaDb = async (iso: string) => (await admin<{ v: string }>('SELECT app.casablanca_local($1::timestamptz) AS v', [iso]))[0]!.v;
    const expectLocal = async (local: string | null, iso: string) => {
      expect(local).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/);
      expect(local).toBe(pglite ? await casaDb(iso) : casa(iso));
    };
    for (const r of rows) {
      await expectLocal(r.proposedAtLocal, r.proposedAt);
    }
    const day = (await admin<{ d: string }>(`SELECT app.today()::text AS d`))[0]!.d;
    const sheet = await val<string>(as(chiefA), `SELECT app.attendance_sheet_save_once($1, $2, $3::date, NULL, NULL, '[]'::jsonb)::text AS v`, [uuid(), siteA, day]);
    const get = async () =>
      (await val<{ sheet: { signedAt: string | null; signedAtLocal: string | null } }>(as(chiefA), 'SELECT app.attendance_sheet_get($1, $2::date) AS v', [siteA, day])).sheet;
    expect(await get()).toMatchObject({ signedAt: null, signedAtLocal: null });
    await val(as(chiefA), 'SELECT app.attendance_sheet_sign_once($1, $2)::text AS v', [uuid(), sheet]);
    const s = await get();
    await expectLocal(s.signedAtLocal, s.signedAt!);
    const l = await val<{ id: string; signedAtLocal: string | null }[]>(as(phone), 'SELECT app.attendance_sheets_list(NULL, NULL, NULL, NULL, 50) AS v');
    expect(l.find((x) => x.id === sheet)?.signedAtLocal).toBe(s.signedAtLocal);
  });

  it('company wall: the other company sees no proposal and cannot propose on our site', async () => {
    expect(await list(Z.as('owner'))).toEqual([]);
    await expect(propose(Z.as('owner'), siteA, 'Intrus', 'ZZ123456', uuid(), await driveFile(Z.as('owner')))).rejects.toThrow(/not_found/);
    // Z's own proposal with a CIN: our owner never sees it.
    const pz = await propose(Z.as('owner'), siteZ, 'Zakaria', 'ZK123456');
    expect((await list(C.as('owner'))).find((r) => r.id === pz)).toBeUndefined();
    expect(await cinSeenBy(Z.as('owner'), pz)).toBe('ZK123456');
  });
});

describe('attendance_my_sites', () => {
  it('chief / phone: their sites only; owner / admin: every open site; no sites.view needed', async () => {
    expect((await mySites(as(chiefA))).map((s) => s.projectId)).toEqual([siteA]);
    expect(await mySites(as(chiefB))).toEqual([{ projectId: siteB, name: 'École Zagora' }]);
    expect(await val<boolean>(as(phone), `SELECT app.has_permission('sites.view') AS v`)).toBe(false);
    expect((await mySites(as(phone))).map((s) => s.projectId)).toEqual([siteA]);
    const all = (await mySites(C.as('admin'))).map((s) => s.projectId);
    expect(all).toEqual(expect.arrayContaining([siteA, siteB]));
    expect(all).not.toContain(siteZ);
    expect((await mySites(Z.as('owner'))).map((s) => s.projectId)).toEqual([siteZ]);
  });

  it('closed project or archived site -> gone; no attendance.draft -> forbidden_role', async () => {
    await admin(`UPDATE chantiers SET archived = true WHERE project_id = $1`, [siteB]);
    expect(await mySites(as(chiefB))).toEqual([]);
    await admin(`UPDATE chantiers SET archived = false WHERE project_id = $1`, [siteB]);
    const before = (await admin<{ s: string }>('SELECT status::text AS s FROM projects WHERE id = $1', [siteB]))[0]!.s;
    await admin(`UPDATE projects SET status = 'closed' WHERE id = $1`, [siteB]);
    expect(await mySites(as(chiefB))).toEqual([]);
    expect((await mySites(C.as('owner'))).map((s) => s.projectId)).not.toContain(siteB);
    await admin(`UPDATE projects SET status = $2::app.project_status WHERE id = $1`, [siteB, before]);
    expect((await mySites(as(chiefB))).map((s) => s.projectId)).toEqual([siteB]);
    await expect(mySites(C.as('worker'))).rejects.toThrow(/forbidden_role/);
    await expect(mySites(C.as('achats'))).rejects.toThrow(/forbidden_role/);
  });
});
