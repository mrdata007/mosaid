// Issue #111 (0802): non-owner with drive.manage must not self-grant access to RH, Marchés,
// or Owner-restricted/read-only folders via drive_set_folder_access, drive_move_folder,
// drive_save_folder_once, or drive_archive_folder. Owner retains full control (including Ali
// decision 16 explicit ACLs on RH), and authorized drive.manage holders keep full control over
// folders they have write access to.
import { createHash, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedCompany, type Role, type SeededCompany } from '../src/seed.js';
import { createTestDb, type TestDb, type UserCtx } from '../src/testing.js';

let t: TestDb;
let A: SeededCompany;
let B: SeededCompany;
let driveMgrRoleId = '';
let driveMgrCtx: UserCtx;
let driveMgrNoUploadRoleId = '';
let driveMgrNoUploadCtx: UserCtx;

const sha = (s: string) => createHash('sha256').update(s).digest('hex');
const as = (role: Role, co: SeededCompany = A): UserCtx => ({ userId: co.userIds[role], companyId: co.companyId });
const WRAPPED = `k1:${'A'.repeat(80)}`;

async function one<T>(ctx: UserCtx, sql: string, params: unknown[] = []): Promise<T> {
  const rows = await t.asUser(ctx, (q) => q<{ v: T }>(sql, params));
  return rows[0]!.v;
}

async function createCustomRoleUser(co: SeededCompany, name: string, perms: string[]): Promise<{ roleId: string; ctx: UserCtx }> {
  return t.asAdmin(async (q) => {
    const roleId = (
      await q<{ id: string }>(`INSERT INTO company_roles (company_id, name) VALUES ($1, $2) RETURNING id::text AS id`, [co.companyId, name])
    )[0]!.id;
    await q(
      `INSERT INTO role_permissions (company_id, role_id, permission_code)
       SELECT $1, $2, p FROM unnest($3::text[]) AS p`,
      [co.companyId, roleId, perms],
    );
    const userId = (await q<{ id: string }>(`INSERT INTO users (display_name) VALUES ($1) RETURNING id::text AS id`, [`User ${name}`]))[0]!.id;
    await q(`INSERT INTO memberships (company_id, user_id, role_id) VALUES ($1, $2, $3)`, [co.companyId, userId, roleId]);
    return { roleId, ctx: { userId, companyId: co.companyId } };
  });
}

const systemFolder = async (key: string, co: SeededCompany = A) =>
  (await t.asAdmin((q) => q<{ id: string }>('SELECT id::text AS id FROM drive_folders WHERE company_id = $1 AND system_key = $2', [co.companyId, key])))[0]!.id;

const saveFolder = (ctx: UserCtx, id: string | null, parent: string | null, name: string) =>
  one<string>(ctx, `SELECT app.drive_save_folder_once($1, $2, $3, $4, '', 0)::text AS v`, [randomUUID(), id, parent, name]);

const moveFolder = (ctx: UserCtx, id: string, parent: string | null) =>
  t.asUser(ctx, (q) => q('SELECT app.drive_move_folder($1, $2)', [id, parent]));

const archiveFolder = (ctx: UserCtx, id: string, archived: boolean) =>
  t.asUser(ctx, (q) => q('SELECT app.drive_archive_folder($1, $2)', [id, archived]));

const setAccessRaw = (ctx: UserCtx, folder: string, rules: { role_id: string; level: 'read' | 'write' }[]) =>
  t.asUser(ctx, (q) => q('SELECT app.drive_set_folder_access($1, $2::jsonb)', [folder, JSON.stringify(rules)]));

const level = (ctx: UserCtx, folder: string) => one<string>(ctx, 'SELECT app.drive_level($1) AS v', [folder]);

const seesDoc = async (ctx: UserCtx, doc: string) =>
  (await t.asUser(ctx, (q) => q('SELECT 1 FROM drive_documents WHERE id = $1', [doc]))).length === 1;

async function newDoc(ctx: UserCtx, folder: string, name: string): Promise<string> {
  const fileId = randomUUID();
  const key = await one<string>(ctx, 'SELECT key_id::text AS v FROM app.drive_upload_key(gen_random_uuid(), $1)', [WRAPPED]);
  await one(ctx, `SELECT app.register_file($1, 'drive', 'application/pdf', 1000, $2, 'aesgcm-v1', $3)::text AS v`, [fileId, sha(fileId), key]);
  return one<string>(ctx, 'SELECT app.drive_create_document_once($1, $2, $3, $4, NULL, NULL, NULL, NULL, NULL)::text AS v', [
    randomUUID(),
    folder,
    name,
    fileId,
  ]);
}

beforeAll(async () => {
  t = await createTestDb();
  A = await seedCompany(t, 'Guard A');
  B = await seedCompany(t, 'Guard B');
  const mgr = await createCustomRoleUser(A, 'DriveMgr', ['drive.view', 'drive.upload', 'drive.manage']);
  driveMgrRoleId = mgr.roleId;
  driveMgrCtx = mgr.ctx;
  const mgrNoUp = await createCustomRoleUser(A, 'DriveMgrNoUpload', ['drive.view', 'drive.manage']);
  driveMgrNoUploadRoleId = mgrNoUp.roleId;
  driveMgrNoUploadCtx = mgrNoUp.ctx;
});

afterAll(async () => {
  await t.db.close();
});

describe('0802 drive_set_folder_access guard (Vector A)', () => {
  it('blocks non-owner drive.manage (with or without employees.edit) from altering ACLs on RH and its subfolders; Owner still passes', async () => {
    const rhRoot = await systemFolder('rh');
    const rhSub = await saveFolder(as('owner'), null, rhRoot, `CIN ${randomUUID().slice(0, 6)}`);
    const cinDoc = await newDoc(as('owner'), rhSub, 'CIN Ahmed');

    expect(await level(driveMgrCtx, rhSub)).toBe('none');
    expect(await seesDoc(driveMgrCtx, cinDoc)).toBe(false);

    // Non-owner without employees.edit cannot self-grant on RH root or RH subfolder.
    await expect(setAccessRaw(driveMgrCtx, rhRoot, [{ role_id: driveMgrRoleId, level: 'write' }])).rejects.toThrow('forbidden_role');
    await expect(setAccessRaw(driveMgrCtx, rhSub, [{ role_id: driveMgrRoleId, level: 'write' }])).rejects.toThrow('forbidden_role');
    await expect(setAccessRaw(driveMgrCtx, rhRoot, [])).rejects.toThrow('forbidden_role');

    // Non-owner WITH employees.edit (admin) also cannot set/override ACLs on RH (Owner-only on RH).
    await expect(setAccessRaw(as('admin'), rhRoot, [{ role_id: A.roleIds.ventes, level: 'read' }])).rejects.toThrow('forbidden_role');
    await expect(setAccessRaw(as('admin'), rhSub, [{ role_id: A.roleIds.ventes, level: 'read' }])).rejects.toThrow('forbidden_role');

    // Access remains completely closed.
    expect(await level(driveMgrCtx, rhSub)).toBe('none');
    expect(await seesDoc(driveMgrCtx, cinDoc)).toBe(false);

    // Owner still retains full control (Ali decision 16 explicit rule works).
    await setAccessRaw(as('owner'), rhRoot, [
      { role_id: A.roleIds.rh, level: 'write' },
      { role_id: A.roleIds.finance, level: 'read' },
    ]);
    expect(await level(as('finance'), rhSub)).toBe('read');
    await setAccessRaw(as('owner'), rhRoot, []);
    expect(await level(as('finance'), rhSub)).toBe('none');
  });

  it('blocks non-owner drive.manage (with or without tenders.view) from altering ACLs on Marchés and its subfolders; Owner still passes', async () => {
    const marchesRoot = await systemFolder('marches');
    const marchesSub = await saveFolder(as('owner'), null, marchesRoot, `AO ${randomUUID().slice(0, 6)}`);
    const bidDoc = await newDoc(as('owner'), marchesSub, 'Offre financière');

    expect(await level(driveMgrCtx, marchesSub)).toBe('none');
    expect(await seesDoc(driveMgrCtx, bidDoc)).toBe(false);

    await expect(setAccessRaw(driveMgrCtx, marchesRoot, [{ role_id: driveMgrRoleId, level: 'write' }])).rejects.toThrow('forbidden_role');
    await expect(setAccessRaw(driveMgrCtx, marchesSub, [{ role_id: driveMgrRoleId, level: 'write' }])).rejects.toThrow('forbidden_role');
    await expect(setAccessRaw(as('admin'), marchesRoot, [{ role_id: A.roleIds.achats, level: 'read' }])).rejects.toThrow('forbidden_role');
    await expect(setAccessRaw(as('admin'), marchesSub, [{ role_id: A.roleIds.achats, level: 'read' }])).rejects.toThrow('forbidden_role');

    expect(await level(driveMgrCtx, marchesSub)).toBe('none');
    expect(await seesDoc(driveMgrCtx, bidDoc)).toBe(false);

    // Owner still passes.
    await setAccessRaw(as('owner'), marchesSub, [{ role_id: A.roleIds.ventes, level: 'write' }]);
    await setAccessRaw(as('owner'), marchesSub, []);
  });

  it('blocks non-owner drive.manage from altering ACLs on Owner-restricted private folders (none) and read-only folders (read -> write escalation)', async () => {
    const priv = await saveFolder(as('owner'), null, null, `Direction ${randomUUID().slice(0, 6)}`);
    const privSub = await saveFolder(as('owner'), null, priv, 'Salaires');
    const privDoc = await newDoc(as('owner'), privSub, 'Grille salaires');
    await setAccessRaw(as('owner'), priv, [{ role_id: A.roleIds.rh, level: 'write' }]);

    for (const attacker of [driveMgrCtx, driveMgrNoUploadCtx, as('admin')]) {
      await expect(setAccessRaw(attacker, priv, [{ role_id: driveMgrRoleId, level: 'write' }])).rejects.toThrow('forbidden_role');
      await expect(setAccessRaw(attacker, priv, [])).rejects.toThrow('forbidden_role');
      await expect(setAccessRaw(attacker, privSub, [{ role_id: driveMgrRoleId, level: 'write' }])).rejects.toThrow('forbidden_role');
    }
    expect(await seesDoc(driveMgrCtx, privDoc)).toBe(false);
    expect(await seesDoc(as('admin'), privDoc)).toBe(false);

    // Read-only folder: non-owner with 'read' must not escalate to 'write' (nor rewrite ACLs on children).
    const ro = await saveFolder(as('owner'), null, null, `Lecture ${randomUUID().slice(0, 6)}`);
    const roSub = await saveFolder(as('owner'), null, ro, 'Sous-lecture');
    await setAccessRaw(as('owner'), ro, [
      { role_id: driveMgrRoleId, level: 'read' },
      { role_id: driveMgrNoUploadRoleId, level: 'read' },
      { role_id: A.roleIds.rh, level: 'write' },
    ]);

    await expect(setAccessRaw(driveMgrCtx, ro, [{ role_id: driveMgrRoleId, level: 'write' }])).rejects.toThrow('forbidden_role');
    await expect(setAccessRaw(driveMgrCtx, roSub, [{ role_id: driveMgrRoleId, level: 'write' }])).rejects.toThrow('forbidden_role');
    await expect(setAccessRaw(driveMgrCtx, ro, [])).rejects.toThrow('forbidden_role');
    await expect(setAccessRaw(driveMgrNoUploadCtx, ro, [{ role_id: driveMgrNoUploadRoleId, level: 'write' }])).rejects.toThrow('forbidden_role');
    expect(await level(driveMgrCtx, ro)).toBe('read');

    // Owner still has full control.
    await setAccessRaw(as('owner'), priv, []);
    await setAccessRaw(as('owner'), ro, []);
  });
});

describe('0802 drive_move_folder guard (Vector B)', () => {
  it('blocks non-owner drive.manage from moving folders out of, within, or into RH and Marchés; Owner still passes', async () => {
    const rhRoot = await systemFolder('rh');
    const rhSub = await saveFolder(as('owner'), null, rhRoot, `RHMove ${randomUUID().slice(0, 6)}`);
    const rhSub2 = await saveFolder(as('owner'), null, rhRoot, `RHMove2 ${randomUUID().slice(0, 6)}`);
    const marchesRoot = await systemFolder('marches');
    const marchesSub = await saveFolder(as('owner'), null, marchesRoot, `MPMove ${randomUUID().slice(0, 6)}`);
    const open = await saveFolder(as('owner'), null, null, `OpenMove ${randomUUID().slice(0, 6)}`);

    for (const attacker of [driveMgrCtx, as('admin')]) {
      await expect(moveFolder(attacker, rhSub, null)).rejects.toThrow('forbidden_role');
      await expect(moveFolder(attacker, rhSub, open)).rejects.toThrow('forbidden_role');
      await expect(moveFolder(attacker, rhSub, rhSub2)).rejects.toThrow('forbidden_role');
      await expect(moveFolder(attacker, open, rhRoot)).rejects.toThrow('forbidden_role');
      await expect(moveFolder(attacker, marchesSub, null)).rejects.toThrow('forbidden_role');
      await expect(moveFolder(attacker, marchesSub, open)).rejects.toThrow('forbidden_role');
      await expect(moveFolder(attacker, open, marchesRoot)).rejects.toThrow('forbidden_role');
    }

    // Owner can move subfolders within/into/out of RH and Marchés.
    await moveFolder(as('owner'), rhSub, rhSub2);
    await moveFolder(as('owner'), rhSub, rhRoot);
    await moveFolder(as('owner'), marchesSub, open);
    await moveFolder(as('owner'), marchesSub, marchesRoot);
  });

  it('blocks non-owner drive.manage from moving folders out of or into Owner-restricted or read-only folders (including parent check)', async () => {
    const priv = await saveFolder(as('owner'), null, null, `PrivMove ${randomUUID().slice(0, 6)}`);
    const privSub = await saveFolder(as('owner'), null, priv, 'Confidentiel');
    const privWritableChild = await saveFolder(as('owner'), null, priv, 'EnfantOuvert');
    const open = await saveFolder(as('owner'), null, null, `OpenDest ${randomUUID().slice(0, 6)}`);
    await setAccessRaw(as('owner'), priv, [{ role_id: A.roleIds.rh, level: 'write' }]);
    // Even if child has an explicit write rule for driveMgr, parent priv is still restricted ('none').
    await setAccessRaw(as('owner'), privWritableChild, [{ role_id: driveMgrRoleId, level: 'write' }]);

    await expect(moveFolder(driveMgrCtx, privSub, null)).rejects.toThrow('forbidden_role');
    await expect(moveFolder(driveMgrCtx, privSub, open)).rejects.toThrow('forbidden_role');
    await expect(moveFolder(driveMgrCtx, open, priv)).rejects.toThrow('forbidden_role');
    await expect(moveFolder(driveMgrCtx, privWritableChild, null)).rejects.toThrow('forbidden_role');
    await expect(moveFolder(as('admin'), privSub, null)).rejects.toThrow('forbidden_role');
    // No-op move on a restricted folder is also refused (no existence/parent probing).
    await expect(moveFolder(driveMgrCtx, privSub, priv)).rejects.toThrow('forbidden_role');

    // Read-only parent/folder cannot be moved out of or into.
    const ro = await saveFolder(as('owner'), null, null, `RoMove ${randomUUID().slice(0, 6)}`);
    const roSub = await saveFolder(as('owner'), null, ro, 'RoChild');
    await setAccessRaw(as('owner'), ro, [
      { role_id: driveMgrRoleId, level: 'read' },
      { role_id: A.roleIds.rh, level: 'write' },
    ]);
    await expect(moveFolder(driveMgrCtx, roSub, null)).rejects.toThrow('forbidden_role');
    await expect(moveFolder(driveMgrCtx, open, ro)).rejects.toThrow('forbidden_role');
  });
});

describe('0802 drive_save_folder_once & drive_archive_folder guards + legitimate drive.manage workflows', () => {
  it('blocks non-owner drive.manage from creating, renaming, or archiving inside inaccessible RH, Marchés, private, or read-only folders', async () => {
    const rhRoot = await systemFolder('rh');
    const rhSub = await saveFolder(as('owner'), null, rhRoot, `RHSave ${randomUUID().slice(0, 6)}`);
    const marchesRoot = await systemFolder('marches');
    const marchesSub = await saveFolder(as('owner'), null, marchesRoot, `MPSave ${randomUUID().slice(0, 6)}`);
    const priv = await saveFolder(as('owner'), null, null, `PrivSave ${randomUUID().slice(0, 6)}`);
    const privSub = await saveFolder(as('owner'), null, priv, 'PrivChild');
    await setAccessRaw(as('owner'), priv, [{ role_id: A.roleIds.rh, level: 'write' }]);
    const ro = await saveFolder(as('owner'), null, null, `RoSave ${randomUUID().slice(0, 6)}`);
    const roSub = await saveFolder(as('owner'), null, ro, 'RoChild');
    await setAccessRaw(as('owner'), ro, [
      { role_id: driveMgrRoleId, level: 'read' },
      { role_id: A.roleIds.rh, level: 'write' },
    ]);

    // driveMgr (no employees.edit, no tenders.view) blocked on RH, Marchés, priv, ro.
    for (const target of [rhRoot, rhSub, marchesRoot, marchesSub, priv, privSub, ro, roSub]) {
      await expect(saveFolder(driveMgrCtx, null, target, `Sub ${randomUUID().slice(0, 6)}`)).rejects.toThrow('forbidden_role');
      await expect(saveFolder(driveMgrCtx, target, null, `Ren ${randomUUID().slice(0, 6)}`)).rejects.toThrow('forbidden_role');
    }
    for (const archTarget of [rhSub, marchesSub, priv, privSub, ro, roSub]) {
      await expect(archiveFolder(driveMgrCtx, archTarget, true)).rejects.toThrow('forbidden_role');
    }

    // admin (has employees.edit + tenders.view) blocked on priv, allowed to create/rename/archive inside open RH.
    await expect(saveFolder(as('admin'), null, priv, 'No')).rejects.toThrow('forbidden_role');
    await expect(archiveFolder(as('admin'), privSub, true)).rejects.toThrow('forbidden_role');
    const adminRhSub = await saveFolder(as('admin'), null, rhRoot, `AdminRH ${randomUUID().slice(0, 6)}`);
    await saveFolder(as('admin'), adminRhSub, null, `AdminRH2 ${randomUUID().slice(0, 6)}`);
    await archiveFolder(as('admin'), adminRhSub, true);

    // If Owner restricts RH to rh role only, admin loses create/rename/archive inside RH too.
    await setAccessRaw(as('owner'), rhRoot, [{ role_id: A.roleIds.rh, level: 'write' }]);
    try {
      await expect(saveFolder(as('admin'), null, rhRoot, 'NoRH')).rejects.toThrow('forbidden_role');
      await expect(archiveFolder(as('admin'), rhSub, true)).rejects.toThrow('forbidden_role');
    } finally {
      await setAccessRaw(as('owner'), rhRoot, []);
    }
  });

  it('legitimate drive.manage (with or without drive.upload) keeps full control on open & writable folders; other-company IDs stay not_found', async () => {
    for (const [label, ctx, roleId] of [
      ['mgr', driveMgrCtx, driveMgrRoleId],
      ['mgrNoUpload', driveMgrNoUploadCtx, driveMgrNoUploadRoleId],
    ] as const) {
      const f1 = await saveFolder(ctx, null, null, `Open1-${label}-${randomUUID().slice(0, 6)}`);
      const f2 = await saveFolder(ctx, null, null, `Open2-${label}-${randomUUID().slice(0, 6)}`);
      const child = await saveFolder(ctx, null, f1, `Child-${label}`);
      await saveFolder(ctx, child, null, `ChildRenamed-${label}`);
      await moveFolder(ctx, child, f2);
      await moveFolder(ctx, child, null);
      // Can set ACLs on an open folder (keeping own write access) and update again.
      await setAccessRaw(ctx, f1, [
        { role_id: roleId, level: 'write' },
        { role_id: A.roleIds.ventes, level: 'read' },
      ]);
      await setAccessRaw(ctx, f1, []);
      await archiveFolder(ctx, child, true);
      await archiveFolder(ctx, child, false);
    }

    // Cross-company folder IDs still return not_found (never forbidden_role).
    const bOpen = await saveFolder(as('owner', B), null, null, `BOpen ${randomUUID().slice(0, 6)}`);
    await expect(setAccessRaw(driveMgrCtx, bOpen, [])).rejects.toThrow('not_found');
    await expect(moveFolder(driveMgrCtx, bOpen, null)).rejects.toThrow('not_found');
    await expect(archiveFolder(driveMgrCtx, bOpen, true)).rejects.toThrow('not_found');
    await expect(saveFolder(driveMgrCtx, bOpen, null, 'Nope')).rejects.toThrow('not_found');
  });
});
