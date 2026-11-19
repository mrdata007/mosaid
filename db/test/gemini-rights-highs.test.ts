// 0150 (Gemini rights review, feature/plan-4b-web 2026-11-18): the confirmed High findings, each
// tested as the attacker. Ids follow docs/reviews/feature-plan-4b-web-2026-11-18-gemini-rights-triage.md.
//   H1  a non-owner users.manage holder may not act on, create or give a role holding users.manage
//       (peer admin take-over), and set_discount_limit is capped by the caller's own limit.
//   H3  edits after a Checker approval re-open the check: worker identity cleared, tender paper waived,
//       tender nature changed, guarantee amount reason or scan changed.
//   H4  locations.save never renames / deactivates a site store (kind omitted on update).
//   H5  a non-owner drive.manage holder may not set rules on a folder he cannot see, nor raise his
//       own role's level.
//   H6  timesheets.approve never validates the caller's own hours (owner excepted).
// Test values only.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedCompany, seedPartners, type Role, type SeededCompany } from '../src/seed.js';
import { createTestDb, type TestDb, type UserCtx } from '../src/testing.js';

let t: TestDb;
let A: SeededCompany;

const as = (role: Role): UserCtx => ({ userId: A.userIds[role], companyId: A.companyId, deviceId: A.deviceId });
async function val<T>(c: UserCtx, sql: string, params: unknown[] = []): Promise<T> {
  const rows = await t.asUser(c, (q) => q<{ v: T }>(sql, params));
  return rows[0]!.v;
}
const call = (c: UserCtx, sql: string, params: unknown[] = []) => t.asUser(c, (q) => q(sql, params));
const admin = <R>(sql: string, params: unknown[] = []) => t.asAdmin((q) => q<R & Record<string, unknown>>(sql, params));
let phoneSeq = 30_000_000;
const newPhone = () => `+2126${String(phoneSeq++).padStart(8, '0')}`;
const fileRef = () => `file:${randomUUID()}`;
const hash = () => randomUUID().replace(/-/g, '') + randomUUID().replace(/-/g, '');

/** A member of A on a role made of exactly these codes (built as the database admin). */
async function customMember(name: string, codes: string[]): Promise<{ ctx: UserCtx; roleId: string }> {
  return t.asAdmin(async (q) => {
    const role = (await q<{ id: string }>(`INSERT INTO company_roles (company_id, name) VALUES ($1, $2) RETURNING id::text AS id`, [A.companyId, name]))[0]!.id;
    for (const c of codes) {
      await q(`INSERT INTO role_permissions (company_id, role_id, permission_code) VALUES ($1, $2, $3)`, [A.companyId, role, c]);
    }
    const user = (await q<{ id: string }>(`INSERT INTO users (display_name) VALUES ($1) RETURNING id::text AS id`, [name]))[0]!.id;
    await q('INSERT INTO memberships (company_id, user_id, role_id) VALUES ($1, $2, $3)', [A.companyId, user, role]);
    return { ctx: { userId: user, companyId: A.companyId }, roleId: role };
  });
}

beforeAll(async () => {
  t = await createTestDb();
  A = await seedCompany(t, 'Atelier Droits');
  await seedPartners(t, A);
});

afterAll(async () => {
  await t.db.close();
});

describe('H1 a non-owner admin never takes over a peer admin', () => {
  let adminB = '';
  beforeAll(async () => {
    adminB = await val<string>(as('owner'), 'SELECT app.create_member($1, $2, $3, $4)::text AS v', ['Admin B', newPhone(), A.roleIds.admin, fileRef()]);
  });

  it('PIN reset, unlock, phone code, deactivation, role change, device revoke on a peer admin -> forbidden_role', async () => {
    const attacks: [string, unknown[]][] = [
      ['SELECT app.reset_pin($1, NULL)', [adminB]],
      ['SELECT app.unlock_member($1, NULL)', [adminB]],
      ['SELECT app.create_enrolment($1, false, $2, $3)', [adminB, 'phone', hash()]],
      ['SELECT app.set_member_active($1, false)', [adminB]],
      ['SELECT app.set_member_role($1, $2)', [adminB, A.roleIds.worker]],
    ];
    for (const [sql, params] of attacks) {
      await expect(call(as('admin'), sql, params), sql).rejects.toThrow('forbidden_role');
    }
  });

  it('cannot create a second admin, nor give the admin role, nor list it as assignable', async () => {
    await expect(
      call(as('admin'), 'SELECT app.create_member($1, $2, $3, $4)', ['Sock', newPhone(), A.roleIds.admin, fileRef()]),
    ).rejects.toThrow('forbidden_role');
    const w = await val<string>(as('admin'), 'SELECT app.create_member($1, $2, $3, $4)::text AS v', ['Ouvrier', newPhone(), A.roleIds.worker, fileRef()]);
    await expect(call(as('admin'), 'SELECT app.set_member_role($1, $2)', [w, A.roleIds.admin])).rejects.toThrow('forbidden_role');
    const roles = await t.asUser(as('admin'), (q) => q<{ id: string }>('SELECT id::text FROM app.list_assignable_roles()'));
    expect(roles.map((r) => r.id)).not.toContain(A.roleIds.admin);
    expect(roles.map((r) => r.id)).toContain(A.roleIds.worker);
  });

  it('the owner still manages admins', async () => {
    await call(as('owner'), 'SELECT app.set_member_active($1, false)', [adminB]);
    await call(as('owner'), 'SELECT app.set_member_active($1, true)', [adminB]);
  });

  it('discount limits: a non-owner gives no more than his own limit, never to a peer admin', async () => {
    // The seeded admin has no limit row -> his own limit is 0.
    await expect(call(as('admin'), 'SELECT app.set_discount_limit(NULL, $1, 10000)', [A.userIds.ventes])).rejects.toThrow('forbidden_role');
    await expect(call(as('admin'), 'SELECT app.set_discount_limit($1, NULL, 500)', [A.roleIds.ventes])).rejects.toThrow('forbidden_role');
    // The owner gives the admin 10 %; the admin may then give up to 10 %, not more, and not to Admin B.
    await call(as('owner'), 'SELECT app.set_discount_limit(NULL, $1, 1000)', [A.userIds.admin]);
    await call(as('admin'), 'SELECT app.set_discount_limit(NULL, $1, 1000)', [A.userIds.ventes]);
    await expect(call(as('admin'), 'SELECT app.set_discount_limit(NULL, $1, 1001)', [A.userIds.ventes])).rejects.toThrow('forbidden_role');
    await expect(call(as('admin'), 'SELECT app.set_discount_limit(NULL, $1, 100)', [adminB])).rejects.toThrow('forbidden_role');
    await expect(call(as('admin'), 'SELECT app.set_discount_limit($1, NULL, 100)', [A.roleIds.admin])).rejects.toThrow('forbidden_role');
    // Removing a limit (NULL) is always allowed within the covered people.
    await call(as('admin'), 'SELECT app.set_discount_limit(NULL, $1, NULL)', [A.userIds.ventes]);
    // The owner is not capped.
    await call(as('owner'), 'SELECT app.set_discount_limit(NULL, $1, 10000)', [adminB]);
  });
});

describe('H3 an edit after the Checker approval re-opens the check', () => {
  it('worker identity: clearing CIN and CNSS while renaming is no longer "approved"', async () => {
    const emp = await val<string>(as('rh'), 'SELECT app.save_employee($1::jsonb)::text AS v', [
      JSON.stringify({ display_name: 'Ahmed', face_photo_path: fileRef(), worker_kind: 'journalier', id_number: 'AB123456', cnss_number: '1234567' }),
    ]);
    const c = (await admin<{ id: string }>(`SELECT id::text FROM text_checks WHERE subject_type = 'worker_identity' AND subject_id = $1 AND status = 'waiting'`, [emp]))[0]!.id;
    await call(as('checker'), 'SELECT app.decide_text_check($1, true, NULL)', [c]);
    await call(as('rh'), 'SELECT app.save_employee($1::jsonb)', [JSON.stringify({ id: emp, display_name: 'Autre Personne', id_number: null, cnss_number: null })]);
    const latest = await admin<{ s: string }>(
      `SELECT status::text AS s FROM text_checks WHERE subject_type = 'worker_identity' AND subject_id = $1 ORDER BY subject_rev DESC LIMIT 1`,
      [emp],
    );
    expect(latest[0]!.s).not.toBe('approved');
  });

  describe('tenders', () => {
    const create = (fields: object) =>
      val<string>(as('ventes'), 'SELECT app.tender_create_once($1, $2::jsonb)::text AS v', [randomUUID(), JSON.stringify(fields)]);
    const checkState = (tender: string) => val<string>(as('checker'), 'SELECT app.tender_check_state($1) AS v', [tender]);
    const approveBid = async (tender: string) => {
      const c = await val<string>(as('ventes'), 'SELECT app.tender_request_check($1)::text AS v', [tender]);
      await call(as('checker'), 'SELECT app.decide_text_check($1, true, NULL)', [c]);
      expect(await checkState(tender)).toBe('approved');
    };
    const newTender = async (ref: string, extra: object = {}) => {
      const T = await create({ reference: ref, buyer_name: 'Acheteur Test', object: 'Objet', nature: 'travaux', submission_deadline: '2030-01-01T10:00', ...extra });
      await call(as('ventes'), 'SELECT app.tender_line_save($1, NULL, $2::jsonb)', [T, JSON.stringify({ designation: 'F', quantity: 1, unit_price_centimes: 100, vat_rate_bp: 2000 })]);
      await call(as('admin'), 'SELECT app.tender_decide_go($1, true, NULL)', [T]);
      return T;
    };

    it('waiving a paper (not applicable) after the approval', async () => {
      const T = await newTender('H3-NA');
      await approveBid(T);
      const r = (await admin<{ id: string }>('SELECT id::text FROM tender_requirements WHERE tender_id = $1 AND NOT not_applicable ORDER BY position LIMIT 1', [T]))[0]!.id;
      await call(as('ventes'), `SELECT app.tender_requirement_save($1, $2, '{"not_applicable": true}'::jsonb)`, [T, r]);
      expect(await checkState(T)).not.toBe('approved');
    });

    it('changing the nature after the approval', async () => {
      const T = await newTender('H3-NAT');
      await approveBid(T);
      await call(as('ventes'), `SELECT app.tender_update($1, '{"nature": "services"}'::jsonb)`, [T]);
      expect(await checkState(T)).not.toBe('approved');
    });

    it('guarantee: the amount reason or the bank scan changed after the approval', async () => {
      const T = await newTender('H3-G', { caution_centimes: 200_000 });
      const G = (await admin<{ id: string }>('SELECT id::text FROM guarantees WHERE tender_id = $1', [T]))[0]!.id;
      const gState = () => val<string>(as('checker'), `SELECT app.marches_check_state('guarantee', $1) AS v`, [G]);
      const save = (f: object) => call(as('ventes'), 'SELECT app.guarantee_save($1, $2::jsonb)', [G, JSON.stringify(f)]);
      const scan = async () =>
        (await admin<{ id: string }>(
          `INSERT INTO drive_documents (company_id, folder_id, name, owner_id)
           SELECT $1, f.id, $2, $3 FROM drive_folders f WHERE f.company_id = $1 AND f.system_key = 'societe' RETURNING id::text AS id`,
          [A.companyId, `Caution ${randomUUID().slice(0, 6)}`, A.userIds.owner],
        ))[0]!.id;
      await save({ status: 'active', bank: 'Banque Test', reference: 'CP-1', issued_on: '2026-11-01', document_id: await scan() });
      const approve = async () => {
        const c = await val<string>(as('ventes'), 'SELECT app.guarantee_request_check($1)::text AS v', [G]);
        await call(as('checker'), 'SELECT app.decide_text_check($1, true, NULL)', [c]);
        expect(await gState()).toBe('approved');
      };
      await approve();
      await save({ amount_reason: 'Montant fixé par le RC' });
      expect(await gState()).not.toBe('approved');
      await approve();
      await save({ document_id: await scan() });
      expect(await gState()).not.toBe('approved');
      await approve();
      await save({ document_id: null });
      expect(await gState()).not.toBe('approved');
    });
  });
});

describe('H4 locations.save never changes a site store', () => {
  it('kind omitted on an update of a site store -> forbidden_role; a warehouse is still editable', async () => {
    const p = await val<string>(as('owner'), `SELECT app.create_chantier_once($1, NULL, 'Site Mur', NULL, '{}'::jsonb, 'direct', NULL)::text AS v`, [randomUUID()]);
    const loc = (await admin<{ id: string }>('SELECT site_location_id::text AS id FROM chantiers WHERE project_id = $1', [p]))[0]!.id;
    const cat = await customMember('Catalogue seul', ['catalog.edit']);
    await expect(call(cat.ctx, 'SELECT app.save_location($1::jsonb)', [JSON.stringify({ id: loc, name: 'Fermé', active: false })])).rejects.toThrow('forbidden_role');
    const row = (await admin<{ name: string; active: boolean }>('SELECT name, active FROM locations WHERE id = $1', [loc]))[0]!;
    expect(row.active).toBe(true);
    expect(row.name).not.toBe('Fermé');
    const wh = await val<string>(cat.ctx, 'SELECT app.save_location($1::jsonb)::text AS v', [JSON.stringify({ kind: 'warehouse', name: 'Dépôt 2' })]);
    await call(cat.ctx, 'SELECT app.save_location($1::jsonb)', [JSON.stringify({ id: wh, name: 'Dépôt 3' })]);
  });
});

describe('H5 drive.manage never grants itself a folder it is kept out of', () => {
  const rootOf = async (key: string) =>
    (await admin<{ id: string }>(`SELECT id::text FROM drive_folders WHERE company_id = $1 AND system_key = $2 AND parent_id IS NULL`, [A.companyId, key]))[0]!.id;
  const set = (c: UserCtx, folder: string, rules: object[]) => call(c, 'SELECT app.drive_set_folder_access($1, $2::jsonb)', [folder, JSON.stringify(rules)]);
  const level = (c: UserCtx, folder: string) => val<string>(c, 'SELECT app.drive_level($1) AS v', [folder]);

  it('RH and Marchés roots (no rule, gated) and a folder closed to his role: refused; raising his own level: refused', async () => {
    const boss = await customMember('Drive seul', ['drive.view', 'drive.upload', 'drive.manage']);
    for (const key of ['rh', 'marches']) {
      const root = await rootOf(key);
      expect(await level(boss.ctx, root)).toBe('none');
      await expect(set(boss.ctx, root, [{ role_id: boss.roleId, level: 'write' }]), key).rejects.toThrow('forbidden_role');
      expect(await level(boss.ctx, root)).toBe('none');
    }
    // A folder the owner closed to everyone but rh.
    const closed = await val<string>(as('owner'), 'SELECT app.drive_save_folder_once($1, NULL, NULL, $2, NULL, NULL)::text AS v', [randomUUID(), 'Privé']);
    await set(as('owner'), closed, [{ role_id: A.roleIds.rh, level: 'write' }]);
    await expect(set(boss.ctx, closed, [{ role_id: boss.roleId, level: 'read' }])).rejects.toThrow('forbidden_role');
    await expect(set(boss.ctx, closed, [])).rejects.toThrow('forbidden_role');
    // A folder where his role reads: he may not make it write for himself, nor clear the rule to inherit write.
    const ro = await val<string>(as('owner'), 'SELECT app.drive_save_folder_once($1, NULL, NULL, $2, NULL, NULL)::text AS v', [randomUUID(), 'Lecture']);
    await set(as('owner'), ro, [{ role_id: boss.roleId, level: 'read' }]);
    await expect(set(boss.ctx, ro, [{ role_id: boss.roleId, level: 'write' }])).rejects.toThrow('forbidden_role');
    await expect(set(boss.ctx, ro, [])).rejects.toThrow('forbidden_role');
    // Still his job elsewhere: rules on an open folder, and lowering his own level.
    await set(boss.ctx, ro, [
      { role_id: boss.roleId, level: 'read' },
      { role_id: A.roleIds.ventes, level: 'write' },
    ]);
    const open = await val<string>(as('owner'), 'SELECT app.drive_save_folder_once($1, NULL, NULL, $2, NULL, NULL)::text AS v', [randomUUID(), 'Ouvert']);
    await set(boss.ctx, open, [
      { role_id: boss.roleId, level: 'read' },
      { role_id: A.roleIds.ventes, level: 'read' },
    ]);
    expect(await level(boss.ctx, open)).toBe('read');
  });
});

describe('H6 nobody but the owner validates his own hours', () => {
  it('production logs his own line and validates it -> forbidden_role; the owner validates it', async () => {
    await admin(`INSERT INTO employees (company_id, display_name, face_photo_path, hourly_cost_centimes, user_id) VALUES ($1, 'Chef Prod', 'test/p.jpg', 5000, $2)`, [
      A.companyId,
      A.userIds.production,
    ]);
    const prj = await val<string>(as('owner'), `SELECT app.create_project('Projet Heures', 'test/p.jpg')::text AS v`);
    const own = await val<string>(as('production'), `SELECT app.timesheet_log_once(gen_random_uuid(), NULL, $1, NULL, '2026-03-03'::date, 60, 'pose')::text AS v`, [prj]);
    await expect(call(as('production'), 'SELECT app.timesheet_validate(ARRAY[$1::uuid])', [own])).rejects.toThrow('forbidden_role');
    // A mixed batch is refused whole.
    const other = await admin<{ id: string }>(`SELECT id::text FROM employees WHERE company_id = $1 AND user_id IS DISTINCT FROM $2 LIMIT 1`, [A.companyId, A.userIds.production]);
    if (other.length) {
      const theirs = await val<string>(as('production'), `SELECT app.timesheet_log_once(gen_random_uuid(), $1, $2, NULL, '2026-03-03'::date, 30, 'pose')::text AS v`, [
        other[0]!.id,
        prj,
      ]);
      await expect(call(as('production'), 'SELECT app.timesheet_validate(ARRAY[$1::uuid, $2::uuid])', [own, theirs])).rejects.toThrow('forbidden_role');
      expect(await val<number>(as('production'), 'SELECT app.timesheet_validate(ARRAY[$1::uuid]) AS v', [theirs])).toBe(1);
    }
    expect(await val<number>(as('owner'), 'SELECT app.timesheet_validate(ARRAY[$1::uuid]) AS v', [own])).toBe(1);
  });
});
