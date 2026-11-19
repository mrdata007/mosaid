// 0113 (REVIEW STOP: personal data, faces). Day workers' faces as files of kind 'face':
//   - workers.propose takes a face of kind 'face' uploaded by the proposer, and still a legacy
//     'catalog' photo; someone else's face file, a document / drive file -> invalid_event;
//   - who reads a worker's face (files_select -> app._face_file_visible):
//       the site roll call: attendance.draft / approve + a visible site where the worker shows
//       (active journalier / tâcheron, a roll-call row on that site, a pending proposal on that site);
//       the proposer, his own pending proposal (even off the site);
//       kept from 0106: employees.view, users.manage, the person, the company's shop / site phone;
//     denied: a chief who sees none of the worker's sites, a member with attendance.draft and no
//     visible site, a catalogue-only member, another company, a refused proposal without a day row,
//     a proposal naming someone else's face file (written before 0113's door check).
import { createHash, randomUUID } from 'node:crypto';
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
let chiefA2 = '';
let draftNoSite = '';
let phone = '';
let today = '';

const sha = (s: string) => createHash('sha256').update(s).digest('hex');
const val = async <T>(who: UserCtx, sql: string, params: unknown[] = []): Promise<T> => (await t.asUser(who, (q) => q<{ v: T }>(sql, params)))[0]!.v;
const admin = <T extends Record<string, unknown>>(sql: string, params: unknown[] = []) => t.asAdmin((q) => q<T>(sql, params));
const as = (u: string): UserCtx => ({ userId: u, companyId: C.co.companyId });
const fails = (p: Promise<unknown>, code: string) => expect(p).rejects.toThrow(new RegExp(`^${code}$`));
const createSite = (who: UserCtx, name: string) =>
  val<string>(who, `SELECT app.create_chantier_once($1, NULL, $2, NULL, '{}'::jsonb, 'suivi', ARRAY['Gros œuvre'])::text AS v`, [randomUUID(), name]);
const setMembers = (who: UserCtx, project: string, members: { user_id: string; role: string }[]) =>
  t.asUser(who, (q) => q('SELECT app.set_chantier_members($1, $2::jsonb)', [project, JSON.stringify(members)]));
const member = (roleId: string, name: string, phoneNo: string) =>
  val<string>(C.as('owner'), `SELECT app.create_member($1, $2, $3, $4)::text AS v`, [name, phoneNo, roleId, `file:${randomUUID()}`]);
/** A photo registered by `who` (POST /v1/files does the same call). */
const photo = async (who: UserCtx, kind = 'face') => {
  const id = randomUUID();
  await val(who, `SELECT app.register_file($1, $2, 'image/jpeg', 1234, $3)::text AS v`, [id, kind, sha(id)]);
  return id;
};
async function driveFile(who: UserCtx): Promise<string> {
  const key = await val<string>(who, `SELECT key_id::text AS v FROM app.drive_upload_key(gen_random_uuid(), $1)`, [`k1:${'A'.repeat(80)}`]);
  const id = randomUUID();
  await val(who, `SELECT app.register_file($1, 'drive', 'image/jpeg', 1234, $2, 'aesgcm-v1', $3::uuid)::text AS v`, [id, 'a'.repeat(64), key]);
  return id;
}
const propose = async (who: UserCtx, project: string, name: string, face: string) =>
  val<string>(who, `SELECT app.propose_worker_once($1, $2, $3, 'Manœuvre', $4, $5, '', NULL)::text AS v`, [
    randomUUID(),
    project,
    name,
    face,
    await driveFile(who),
  ]);
const saveEmployee = (p: object) => val<string>(C.as('owner'), `SELECT app.save_employee($1::jsonb)::text AS v`, [JSON.stringify(p)]);
const rollCall = (who: UserCtx, project: string, days: object[]) =>
  val<string>(who, `SELECT app.attendance_sheet_save_once($1, $2, $3::date, now(), NULL, $4::jsonb)::text AS v`, [
    randomUUID(),
    project,
    today,
    JSON.stringify(days),
  ]);
const sees = async (who: UserCtx, file: string) => (await t.asUser(who, (q) => q('SELECT 1 FROM files WHERE id = $1', [file]))).length === 1;

beforeAll(async () => {
  t = await createTestDb();
  C = await seedInvoicing(t, 'BTP Visages');
  Z = await seedInvoicing(t, 'BTP Visages Z');
  today = (await admin<{ d: string }>(`SELECT app.today()::text AS d`))[0]!.d;
  siteA = await createSite(C.as('admin'), 'Villa Tiznit');
  siteB = await createSite(C.as('admin'), 'École Tata');
  chiefA = C.co.userIds.chef_chantier;
  chiefB = await member(C.co.roleIds.chef_chantier, 'Chef B', '+212600001971');
  chiefA2 = await member(C.co.roleIds.chef_chantier, 'Chef A2', '+212600001972');
  draftNoSite = await member(C.co.roleIds.chef_chantier, 'Chef sans chantier', '+212600001973');
  const phoneRole = await val<string>(C.as('owner'), `SELECT app.create_role('Téléphone chantier')::text AS v`);
  await t.asUser(C.as('owner'), (q) => q(`SELECT app.set_role_permissions($1, '{attendance.draft}')`, [phoneRole]));
  await admin('UPDATE company_roles SET draft_only = true WHERE id = $1', [phoneRole]);
  phone = (await admin<{ id: string }>(`INSERT INTO users (display_name, is_shop_account) VALUES ('Tél chantier', true) RETURNING id::text AS id`))[0]!.id;
  await admin('INSERT INTO memberships (company_id, user_id, role_id) VALUES ($1, $2, $3)', [C.co.companyId, phone, phoneRole]);
  await setMembers(C.as('admin'), siteA, [
    { user_id: chiefA, role: 'chef' },
    { user_id: chiefA2, role: 'conducteur' },
    { user_id: phone, role: 'lecture' },
  ]);
  await setMembers(C.as('admin'), siteB, [{ user_id: chiefB, role: 'chef' }]);
});

afterAll(async () => {
  await t.db.close();
});

describe('workers.propose: the face reference', () => {
  it("takes a face of kind 'face' uploaded by the proposer and a legacy catalog photo", async () => {
    const face = await photo(as(chiefA));
    expect(await propose(as(chiefA), siteA, 'Brahim', `file:${face}`)).toMatch(/^[0-9a-f-]{36}$/);
    const legacy = await photo(as(chiefA), 'catalog');
    expect(await propose(as(chiefA), siteA, 'Ancien', `file:${legacy}`)).toMatch(/^[0-9a-f-]{36}$/);
    const faces = await admin<{ f: string }>(`SELECT face_photo_path AS f FROM worker_proposals WHERE display_name IN ('Brahim', 'Ancien') ORDER BY display_name`);
    expect(faces.map((r) => r.f)).toEqual([`file:${legacy}`, `file:${face}`]);
  });

  it("someone else's face file, a drive file -> invalid_event (nothing written)", async () => {
    const owners = await photo(C.as('owner'));
    await fails(propose(as(chiefA), siteA, 'Usurpé', `file:${owners}`), 'invalid_event');
    const card = await driveFile(as(chiefA));
    await fails(propose(as(chiefA), siteA, 'Carte', `file:${card}`), 'invalid_event');
    expect((await admin<{ n: number }>(`SELECT count(*)::int AS n FROM worker_proposals WHERE display_name IN ('Usurpé', 'Carte')`))[0]!.n).toBe(0);
  });
});

describe("who reads a day worker's face (kind 'face')", () => {
  it('pending proposal: the proposer and members of that site with attendance.draft; not another site, not a catalogue-only member, not another company', async () => {
    const face = await photo(as(chiefA));
    await propose(as(chiefA), siteA, 'Saïd', `file:${face}`);
    expect(await sees(as(chiefA), face)).toBe(true);
    expect(await sees(as(chiefA2), face)).toBe(true);
    expect(await sees(as(phone), face)).toBe(true);
    for (const role of ['owner', 'admin', 'rh'] as const) expect([role, await sees(C.as(role), face)]).toEqual([role, true]);
    expect(await sees(as(chiefB), face)).toBe(false);
    expect(await sees(as(draftNoSite), face)).toBe(false);
    for (const role of ['magasin', 'worker', 'production'] as const) expect([role, await sees(C.as(role), face)]).toEqual([role, false]);
    expect(await sees(Z.as('owner'), face)).toBe(false);
    expect(await sees(Z.as('chef_chantier'), face)).toBe(false);
  });

  it('the proposer keeps his own pending proposal off the site; a refused proposal without a roll-call row: gone for the site', async () => {
    const face = await photo(as(chiefB));
    const prop = await propose(as(chiefB), siteB, 'Hamid', `file:${face}`);
    await setMembers(C.as('admin'), siteB, []);
    expect(await sees(as(chiefB), face)).toBe(true);
    await setMembers(C.as('admin'), siteB, [{ user_id: chiefB, role: 'chef' }]);
    await t.asUser(C.as('admin'), (q) => q('SELECT app.reject_worker_proposal($1, $2)', [prop, 'Pas de pièce valable']));
    expect(await sees(as(chiefB), face)).toBe(false);
    expect(await sees(C.as('rh'), face)).toBe(true);
  });

  it('a refused proposal with a roll-call row on a visible site: still on that grid', async () => {
    const face = await photo(as(chiefA));
    const prop = await propose(as(chiefA), siteA, 'Lahcen', `file:${face}`);
    await rollCall(as(chiefA), siteA, [{ proposal_id: prop, state: 'present' }]);
    await t.asUser(C.as('admin'), (q) => q('SELECT app.reject_worker_proposal($1, $2)', [prop, 'Doublon']));
    expect(await sees(as(chiefA2), face)).toBe(true);
    expect(await sees(as(chiefB), face)).toBe(false);
  });

  it('employees: an active journalier / tâcheron for any chief with a visible site; others only with a roll-call row on a visible site', async () => {
    const jFace = await photo(C.as('owner'));
    await saveEmployee({ display_name: 'Journalier', face_photo_path: `file:${jFace}`, worker_kind: 'journalier', trade: 'Maçon' });
    const tFace = await photo(C.as('owner'));
    await saveEmployee({ display_name: 'Tâcheron', face_photo_path: `file:${tFace}`, worker_kind: 'tacheron', trade: 'Ferrailleur' });
    for (const f of [jFace, tFace]) {
      expect(await sees(as(chiefA), f)).toBe(true);
      expect(await sees(as(chiefB), f)).toBe(true);
      expect(await sees(as(draftNoSite), f)).toBe(false);
      expect(await sees(C.as('magasin'), f)).toBe(false);
      expect(await sees(Z.as('chef_chantier'), f)).toBe(false);
    }
    const goneFace = await photo(C.as('owner'));
    await saveEmployee({ display_name: 'Parti', face_photo_path: `file:${goneFace}`, worker_kind: 'journalier', active: false });
    expect(await sees(as(chiefA), goneFace)).toBe(false);
    expect(await sees(C.as('rh'), goneFace)).toBe(true);

    const pFace = await photo(C.as('owner'));
    const perm = await saveEmployee({ display_name: 'Permanent', face_photo_path: `file:${pFace}` });
    expect(await sees(as(chiefA), pFace)).toBe(false);
    await rollCall(as(chiefA), siteA, [{ employee_id: perm, state: 'present' }]);
    expect(await sees(as(chiefA), pFace)).toBe(true);
    expect(await sees(as(chiefA2), pFace)).toBe(true);
    expect(await sees(as(chiefB), pFace)).toBe(false);
  });

  it('a permanent employee with no roll-call row: hidden from every chief', async () => {
    const face = await photo(C.as('owner'));
    await saveEmployee({ display_name: 'Bureau', face_photo_path: `file:${face}`, worker_kind: 'permanent' });
    for (const u of [chiefA, chiefA2, chiefB, draftNoSite]) expect(await sees(as(u), face)).toBe(false);
    expect(await sees(C.as('rh'), face)).toBe(true);
  });

  it('a deactivated employee: hidden from the chiefs, even with a roll-call row on their site (as the roster)', async () => {
    const face = await photo(C.as('owner'));
    const emp = await saveEmployee({ display_name: 'Ancien permanent', face_photo_path: `file:${face}` });
    await rollCall(as(chiefB), siteB, [{ employee_id: emp, state: 'present' }]);
    expect(await sees(as(chiefB), face)).toBe(true);
    await saveEmployee({ id: emp, active: false });
    expect(await sees(as(chiefB), face)).toBe(false);
    const jFace = await photo(C.as('owner'));
    const j = await saveEmployee({ display_name: 'Journalier parti', face_photo_path: `file:${jFace}`, worker_kind: 'journalier' });
    expect(await sees(as(chiefA), jFace)).toBe(true);
    await saveEmployee({ id: j, active: false });
    expect(await sees(as(chiefA), jFace)).toBe(false);
    expect(await sees(C.as('rh'), face)).toBe(true);
  });

  it("an accepted proposal: the employee's face for the site (journalier)", async () => {
    const face = await photo(as(chiefA));
    const prop = await propose(as(chiefA), siteA, 'Mbark', `file:${face}`);
    await val(C.as('admin'), 'SELECT app.accept_worker_proposal($1, $2::jsonb)::text AS v', [
      prop,
      JSON.stringify({ worker_kind: 'journalier', id_number: 'JK123456' }),
    ]);
    expect(await sees(as(chiefA), face)).toBe(true);
    expect(await sees(as(chiefB), face)).toBe(true);
    expect(await sees(C.as('magasin'), face)).toBe(false);
  });

  it("a proposal naming someone else's face (written before 0113's door check) opens nothing", async () => {
    const owners = await photo(C.as('owner'));
    const legit = await propose(as(chiefA), siteA, 'Faux', `file:${await photo(as(chiefA))}`);
    await admin(`ALTER TABLE worker_proposals DISABLE TRIGGER USER`);
    try {
      await admin(`UPDATE worker_proposals SET face_photo_path = $2 WHERE id = $1`, [legit, `file:${owners}`]);
    } finally {
      await admin(`ALTER TABLE worker_proposals ENABLE TRIGGER USER`);
    }
    expect(await sees(as(chiefA), owners)).toBe(false);
    expect(await sees(as(chiefA2), owners)).toBe(false);
    expect(await sees(C.as('owner'), owners)).toBe(true);
  });

  it('a deactivated member account (a chief): 404 for the faces he saw', async () => {
    const face = await photo(C.as('owner'));
    await saveEmployee({ display_name: 'Journalier vu', face_photo_path: `file:${face}`, worker_kind: 'journalier' });
    expect(await sees(as(chiefA2), face)).toBe(true);
    await t.asUser(C.as('owner'), (q) => q('SELECT app.set_member_active($1, false)', [chiefA2]));
    expect(await sees(as(chiefA2), face)).toBe(false);
  });
});
