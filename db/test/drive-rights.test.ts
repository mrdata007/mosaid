// 0064 Drive (plan 2026-11-18-plan-new-apps.md §3 "Tests", DB lines): rights matrix (folder rule
// inherited, role read vs write, linked-record rule denies even with folder read, other company,
// owner passes), drive file rows hidden unless a visible version points to them, versions and log
// immutable for every role, quota (sequential here; the race is drive-quota.concurrent.test.ts),
// bin rules, system folders, versions / restore, the download log line, chatter on a document.
import { createHash, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedCompany, type Role, type SeededCompany } from '../src/seed.js';
import { createTestDb, type TestDb, type UserCtx } from '../src/testing.js';
import { approveInvoiceText, createInvoice, postInvoice, seedInvoicing, serviceLine, type InvoicingCo } from './fixtures/invoicing.js';

let t: TestDb;
let c: InvoicingCo;
let A: SeededCompany;
let B: SeededCompany;

const sha = (s: string) => createHash('sha256').update(s).digest('hex');
const as = (role: Role, co: SeededCompany = A): UserCtx => ({ userId: co.userIds[role], companyId: co.companyId });
const WRAPPED = `k1:${'A'.repeat(80)}`;

async function one<T>(ctx: UserCtx, sql: string, params: unknown[] = []): Promise<T> {
  const rows = await t.asUser(ctx, (q) => q<{ v: T }>(sql, params));
  return rows[0]!.v;
}
const keyOf = (ctx: UserCtx) => one<string>(ctx, 'SELECT key_id::text AS v FROM app.drive_upload_key(gen_random_uuid(), $1)', [WRAPPED]);
/** A drive file row registered by ctx (bytes only in the row; the API owns the real bytes). */
async function newFile(ctx: UserCtx, bytes = 1000, mime = 'application/pdf'): Promise<string> {
  const id = randomUUID();
  const key = await keyOf(ctx);
  await one(ctx, `SELECT app.register_file($1, 'drive', $2, $3, $4, 'aesgcm-v1', $5)::text AS v`, [id, mime, bytes, sha(id), key]);
  return id;
}
async function newDoc(ctx: UserCtx, folder: string, name = 'Doc', link: [string, string] | null = null): Promise<string> {
  const file = await newFile(ctx);
  return one<string>(ctx, 'SELECT app.drive_create_document_once($1, $2, $3, $4, $5, $6, NULL, NULL, NULL)::text AS v', [
    randomUUID(),
    folder,
    name,
    file,
    link?.[0] ?? null,
    link?.[1] ?? null,
  ]);
}
const newFolder = (name: string, parent: string | null = null, co: SeededCompany = A) =>
  one<string>(as('owner', co), `SELECT app.drive_save_folder_once($1, NULL, $2, $3, '', 0)::text AS v`, [randomUUID(), parent, name]);
const setAccess = (folder: string, rules: { role: Role; level: 'read' | 'write' }[]) =>
  t.asUser(as('owner'), (q) =>
    q('SELECT app.drive_set_folder_access($1, $2::jsonb)', [folder, JSON.stringify(rules.map((r) => ({ role_id: A.roleIds[r.role], level: r.level })))]),
  );
const level = (ctx: UserCtx, folder: string) => one<string>(ctx, 'SELECT app.drive_level($1) AS v', [folder]);
const sees = async (ctx: UserCtx, doc: string) =>
  (await t.asUser(ctx, (q) => q('SELECT 1 FROM drive_documents WHERE id = $1', [doc]))).length === 1;
const systemFolder = async (key: string, co: SeededCompany = A) =>
  (await t.asAdmin((q) => q<{ id: string }>('SELECT id::text AS id FROM drive_folders WHERE company_id = $1 AND system_key = $2', [co.companyId, key])))[0]!.id;
const rename = (ctx: UserCtx, doc: string, name: string) => t.asUser(ctx, (q) => q('SELECT app.drive_rename_document($1, $2)', [doc, name]));

beforeAll(async () => {
  t = await createTestDb();
  c = await seedInvoicing(t, 'Atelier A');
  A = c.co;
  B = await seedCompany(t, 'Atelier B');
});

afterAll(async () => {
  await t.db.close();
});

describe('0064 system folders', () => {
  const KEYS = ['achats', 'inbox_classes', 'marches', 'projets', 'rh', 'societe', 'ventes'];

  it('every company has the 7 system folders, a new company too (trigger), and its storage row', async () => {
    for (const co of [A, B]) {
      const rows = await t.asAdmin((q) => q<{ k: string }>('SELECT system_key AS k FROM drive_folders WHERE company_id = $1 AND system_key IS NOT NULL ORDER BY 1', [co.companyId]));
      expect(rows.map((r) => r.k)).toEqual(KEYS);
    }
    const n = await t.asAdmin(async (q) => {
      const id = (await q<{ id: string }>(`INSERT INTO companies (name) VALUES ('Nouvelle') RETURNING id::text AS id`))[0]!.id;
      return (await q<{ n: number; s: number }>(
        'SELECT (SELECT count(*)::int FROM drive_folders WHERE company_id = $1) AS n, (SELECT count(*)::int FROM company_storage WHERE company_id = $1) AS s',
        [id],
      ))[0]!;
    });
    expect(n).toEqual({ n: 7, s: 1 });
  });

  it('cannot be deleted, moved or archived (functions, app_user, and the admin login itself)', async () => {
    const rh = await systemFolder('rh');
    const other = await newFolder(`Dossier ${randomUUID().slice(0, 6)}`);
    await expect(t.asUser(as('owner'), (q) => q('SELECT app.drive_move_folder($1, $2)', [rh, other]))).rejects.toThrow('invalid_transition');
    await expect(t.asUser(as('owner'), (q) => q('SELECT app.drive_archive_folder($1, true)', [rh]))).rejects.toThrow('invalid_transition');
    await expect(t.asUser(as('owner'), (q) => q('DELETE FROM drive_folders WHERE id = $1', [rh]))).rejects.toThrow(/permission denied/);
    await expect(t.asAdmin((q) => q('DELETE FROM drive_folders WHERE id = $1', [rh]))).rejects.toThrow('immutable_row');
    await expect(t.asAdmin((q) => q('UPDATE drive_folders SET parent_id = $2 WHERE id = $1', [rh, other]))).rejects.toThrow('immutable_row');
    await expect(t.asAdmin((q) => q('UPDATE drive_folders SET system_key = NULL WHERE id = $1', [rh]))).rejects.toThrow('immutable_row');
    // Renaming stays possible (a label).
    await t.asUser(as('owner'), (q) => q(`SELECT app.drive_save_folder_once($1, $2, NULL, 'Ressources humaines', '', 40)`, [randomUUID(), rh]));
  });

  it('a folder cannot move under itself or its own child; siblings with the same name -> code_taken', async () => {
    const p = await newFolder(`P ${randomUUID().slice(0, 6)}`);
    const ch = await newFolder('Enfant', p);
    await expect(t.asUser(as('owner'), (q) => q('SELECT app.drive_move_folder($1, $2)', [p, ch]))).rejects.toThrow('invalid_transition');
    await expect(t.asUser(as('owner'), (q) => q('SELECT app.drive_move_folder($1, $1)', [p]))).rejects.toThrow('invalid_transition');
    await expect(newFolder('enfant', p)).rejects.toThrow('code_taken');
  });
});

describe('0064 rights matrix', () => {
  let P = '';
  let C = '';
  let G = '';
  let open = '';
  let docC = '';
  let docG = '';
  let docOpen = '';

  beforeAll(async () => {
    open = await newFolder(`Ouvert ${randomUUID().slice(0, 6)}`);
    P = await newFolder(`Parent ${randomUUID().slice(0, 6)}`);
    C = await newFolder('Enfant', P);
    G = await newFolder('Petit-enfant', C);
    await setAccess(P, [
      { role: 'ventes', level: 'read' },
      { role: 'achats', level: 'write' },
      { role: 'checker', level: 'write' },
    ]);
    await setAccess(G, [{ role: 'finance', level: 'write' }]);
    docOpen = await newDoc(as('owner'), open, 'Ouvert');
    docC = await newDoc(as('owner'), C, 'Dans enfant');
    docG = await newDoc(as('owner'), G, 'Dans petit-enfant');
  });

  it('levels: no rule -> write with drive.upload, read with drive.view only, none without; nearest rule wins; owner always write', async () => {
    const got: Record<string, string[]> = {};
    for (const r of ['owner', 'admin', 'achats', 'ventes', 'finance', 'rh', 'production', 'checker', 'worker', 'rep', 'office'] as const) {
      got[r] = [await level(as(r), open), await level(as(r), P), await level(as(r), C), await level(as(r), G)];
    }
    expect(got).toEqual({
      owner: ['write', 'write', 'write', 'write'],
      admin: ['write', 'none', 'none', 'none'],
      achats: ['write', 'write', 'write', 'none'],
      // read rule: read
      ventes: ['write', 'read', 'read', 'none'],
      finance: ['write', 'none', 'none', 'write'],
      rh: ['write', 'none', 'none', 'none'],
      production: ['write', 'none', 'none', 'none'],
      // a write rule without drive.upload stays read
      checker: ['read', 'read', 'read', 'none'],
      worker: ['none', 'none', 'none', 'none'],
      rep: ['none', 'none', 'none', 'none'],
      // existing legacy role: no drive code
      office: ['none', 'none', 'none', 'none'],
    });
  });

  it('documents follow the levels (row security); writes: write -> ok, read -> forbidden_role, none -> not_found', async () => {
    expect([await sees(as('ventes'), docC), await sees(as('achats'), docC), await sees(as('finance'), docC), await sees(as('owner'), docC)]).toEqual([
      true,
      true,
      false,
      true,
    ]);
    expect([await sees(as('finance'), docG), await sees(as('achats'), docG), await sees(as('owner'), docG)]).toEqual([true, false, true]);
    expect(await sees(as('worker'), docOpen)).toBe(false);
    await rename(as('achats'), docC, 'Renommé');
    await expect(rename(as('ventes'), docC, 'Non')).rejects.toThrow('forbidden_role');
    await expect(rename(as('finance'), docC, 'Non')).rejects.toThrow('not_found');
    await expect(rename(as('worker'), docC, 'Non')).rejects.toThrow('forbidden_role');
    // create in a read-only folder / unknown folder
    await expect(newDoc(as('ventes'), C)).rejects.toThrow('forbidden_role');
    await expect(newDoc(as('rh'), C)).rejects.toThrow('not_found');
  });

  it('an empty rule list puts the folder back on its parent rule (here: none -> everyone)', async () => {
    const f = await newFolder(`Temp ${randomUUID().slice(0, 6)}`);
    await setAccess(f, [{ role: 'rh', level: 'read' }]);
    expect(await level(as('ventes'), f)).toBe('none');
    await setAccess(f, []);
    expect(await level(as('ventes'), f)).toBe('write');
  });

  it('rules: owner role refused, unknown role -> not_found, only drive.manage', async () => {
    const f = await newFolder(`Regles ${randomUUID().slice(0, 6)}`);
    const set = (ctx: UserCtx, rules: object[]) => t.asUser(ctx, (q) => q('SELECT app.drive_set_folder_access($1, $2::jsonb)', [f, JSON.stringify(rules)]));
    await expect(set(as('owner'), [{ role_id: A.roleIds.owner, level: 'read' }])).rejects.toThrow('invalid_event');
    await expect(set(as('owner'), [{ role_id: B.roleIds.ventes, level: 'read' }])).rejects.toThrow('not_found');
    await expect(set(as('owner'), [{ role_id: A.roleIds.ventes, level: 'admin' }])).rejects.toThrow('invalid_event');
    await expect(set(as('ventes'), [])).rejects.toThrow('forbidden_role');
    await set(as('admin'), [{ role_id: A.roleIds.ventes, level: 'read' }]);
    // drive.manage holders see the folder in the tree even without a rule (to fix rights) ...
    expect((await t.asUser(as('admin'), (q) => q('SELECT 1 FROM drive_folders WHERE id = $1', [f]))).length).toBe(1);
    // ... and the rules themselves; nobody else does.
    expect((await t.asUser(as('admin'), (q) => q('SELECT 1 FROM drive_folder_access WHERE folder_id = $1', [f]))).length).toBe(1);
    expect((await t.asUser(as('ventes'), (q) => q('SELECT 1 FROM drive_folder_access WHERE folder_id = $1', [f]))).length).toBe(0);
  });

  it('linked-record rule: folder read is not enough without the record See code (deny wins)', async () => {
    const employee = c.prod.e1;
    const inv = await createInvoice(t, c.as('office'), c.p.customer, [serviceLine(1000)]);
    const docEmp = await newDoc(as('owner'), open, 'Fiche de paie', ['employee', employee]);
    const docInv = await newDoc(as('owner'), open, 'Facture', ['invoice', inv]);
    // employees.view: rh yes, ventes no. sales.view: ventes yes, rh no.
    expect([await sees(as('rh'), docEmp), await sees(as('ventes'), docEmp)]).toEqual([true, false]);
    expect([await sees(as('rh'), docInv), await sees(as('ventes'), docInv)]).toEqual([false, true]);
    await expect(rename(as('ventes'), docEmp, 'x')).rejects.toThrow('not_found');
    // Linking to a record the caller cannot see is refused; so is a document or a type without a table.
    const d = await newDoc(as('ventes'), open, 'A lier');
    await expect(t.asUser(as('ventes'), (q) => q(`SELECT app.drive_link_document($1, 'employee', $2)`, [d, employee]))).rejects.toThrow('forbidden_role');
    await expect(t.asUser(as('ventes'), (q) => q(`SELECT app.drive_link_document($1, 'drive_document', $2)`, [d, docOpen]))).rejects.toThrow('invalid_event');
    await expect(t.asUser(as('ventes'), (q) => q(`SELECT app.drive_link_document($1, 'opportunity', $2)`, [d, randomUUID()]))).rejects.toThrow('invalid_event');
    // 0103: a tender / guarantee is linkable (record rule tenders.view); an unknown id -> not_found.
    await expect(t.asUser(as('ventes'), (q) => q(`SELECT app.drive_link_document($1, 'tender', $2)`, [d, randomUUID()]))).rejects.toThrow('not_found');
    await t.asUser(as('ventes'), (q) => q(`SELECT app.drive_link_document($1, 'invoice', $2)`, [d, inv]));
    expect(await sees(as('rh'), d)).toBe(false);
    await t.asUser(as('ventes'), (q) => q('SELECT app.drive_unlink_document($1)', [d]));
    expect(await sees(as('rh'), d)).toBe(true);
  });

  it("other company: B sees nothing of A, and every write on A's ids -> not_found", async () => {
    const bo = as('owner', B);
    expect(await sees(bo, docOpen)).toBe(false);
    expect(await level(bo, open)).toBe('none');
    await expect(rename(bo, docOpen, 'x')).rejects.toThrow('not_found');
    await expect(newDoc(bo, open)).rejects.toThrow('not_found');
    await expect(t.asUser(bo, (q) => q('SELECT app.drive_trash_document($1)', [docOpen]))).rejects.toThrow('not_found');
    await expect(t.asUser(bo, (q) => q('SELECT app.drive_move_folder($1, NULL)', [C]))).rejects.toThrow('not_found');
    await expect(t.asUser(bo, (q) => q('SELECT * FROM app.drive_open_file($1)', [randomUUID()]))).rejects.toThrow('not_found');
    expect((await t.asUser(bo, (q) => q('SELECT 1 FROM drive_folders WHERE company_id = $1', [A.companyId]))).length).toBe(0);
    // A's document cannot move into B's folder either.
    const bFolder = await systemFolder('societe', B);
    await expect(t.asUser(as('owner'), (q) => q('SELECT app.drive_move_document($1, $2)', [docOpen, bFolder]))).rejects.toThrow('not_found');
  });

  it('owner passes every folder rule (here a folder whose only rule is for rh)', async () => {
    const f = await newFolder(`RH seul ${randomUUID().slice(0, 6)}`);
    await setAccess(f, [{ role: 'rh', level: 'write' }]);
    const d = await newDoc(as('rh'), f, 'Contrat');
    expect([await sees(as('owner'), d), await sees(as('rh'), d), await sees(as('admin'), d)]).toEqual([true, true, false]);
  });
});

describe('0064 drive file rows', () => {
  it('hidden until a visible version points to it; then only for readers of the document', async () => {
    const f = await newFolder(`Fichiers ${randomUUID().slice(0, 6)}`);
    await setAccess(f, [{ role: 'achats', level: 'write' }]);
    const file = await newFile(as('achats'));
    const visible = async (ctx: UserCtx) => (await t.asUser(ctx, (q) => q('SELECT 1 FROM files WHERE id = $1', [file]))).length === 1;
    expect([await visible(as('achats')), await visible(as('owner'))]).toEqual([false, false]);
    await one(as('achats'), 'SELECT app.drive_create_document_once($1, $2, $3, $4, NULL, NULL, NULL, NULL, NULL)::text AS v', [randomUUID(), f, 'Plan', file]);
    expect([await visible(as('achats')), await visible(as('owner')), await visible(as('ventes')), await visible(as('owner', B))]).toEqual([
      true,
      true,
      false,
      false,
    ]);
  });

  it('register_file: drive needs enc + a key of the company, drive.upload, the drive types; old kinds unchanged', async () => {
    const key = await keyOf(as('achats'));
    const reg = (ctx: UserCtx, kind: string, mime: string, bytes: number, enc: string, k: string | null) =>
      t.asUser(ctx, (q) => q(`SELECT app.register_file($1, $2, $3, $4, $5, $6, $7)`, [randomUUID(), kind, mime, bytes, sha('x'), enc, k]));
    await expect(reg(as('achats'), 'drive', 'application/pdf', 10, 'none', null)).rejects.toThrow('invalid_event');
    await expect(reg(as('achats'), 'drive', 'application/zip', 10, 'aesgcm-v1', key)).rejects.toThrow('invalid_event');
    await expect(reg(as('achats'), 'drive', 'application/pdf', 26214401, 'aesgcm-v1', key)).rejects.toThrow('invalid_event');
    await expect(reg(as('achats'), 'drive', 'application/pdf', 10, 'aesgcm-v1', randomUUID())).rejects.toThrow('invalid_event');
    await expect(reg(as('owner', B), 'drive', 'application/pdf', 10, 'aesgcm-v1', key)).rejects.toThrow('invalid_event');
    await expect(reg(as('checker'), 'drive', 'application/pdf', 10, 'aesgcm-v1', key)).rejects.toThrow('forbidden_role');
    await expect(reg(as('achats'), 'document', 'text/plain', 10, 'none', null)).rejects.toThrow('invalid_event');
    await expect(reg(as('achats'), 'catalog', 'image/png', 10, 'aesgcm-v1', key)).rejects.toThrow('invalid_event');
    await reg(as('achats'), 'drive', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 26214400, 'aesgcm-v1', key);
    // The 5-argument form refuses drive (it would be unencrypted).
    await expect(t.asUser(as('achats'), (q) => q(`SELECT app.register_file($1, 'drive', 'application/pdf', 10, $2)`, [randomUUID(), sha('y')]))).rejects.toThrow(
      'invalid_event',
    );
  });

  it('company_file_keys: no privilege for app_user; one active key per company; never changed', async () => {
    await expect(t.asUser(as('owner'), (q) => q('SELECT * FROM company_file_keys'))).rejects.toThrow(/permission denied/);
    const k1 = await keyOf(as('achats'));
    const k2 = await one<string>(as('ventes'), 'SELECT key_id::text AS v FROM app.drive_upload_key(gen_random_uuid(), $1)', [`k1:${'B'.repeat(80)}`]);
    expect(k2).toBe(k1);
    await expect(t.asAdmin((q) => q(`UPDATE company_file_keys SET wrapped_key = $2 WHERE id = $1`, [k1, `k1:${'C'.repeat(80)}`]))).rejects.toThrow('immutable_row');
    await expect(t.asAdmin((q) => q('DELETE FROM company_file_keys WHERE id = $1', [k1]))).rejects.toThrow('immutable_row');
    await expect(t.asUser(as('owner'), (q) => q(`SELECT * FROM app.drive_upload_key(gen_random_uuid(), 'k1:short')`))).rejects.toThrow('invalid_event');
  });
});

describe('0064 versions, restore, log', () => {
  let folder = '';
  let doc = '';
  let v1File = '';

  beforeAll(async () => {
    folder = await newFolder(`Versions ${randomUUID().slice(0, 6)}`);
    v1File = await newFile(as('ventes'));
    doc = await one<string>(as('ventes'), 'SELECT app.drive_create_document_once($1, $2, $3, $4, NULL, NULL, NULL, NULL, NULL)::text AS v', [
      randomUUID(),
      folder,
      'Offre',
      v1File,
    ]);
  });

  it('new version = n + 1 (same event twice -> same answer, one row); a used or foreign file -> invalid_event', async () => {
    const f2 = await newFile(as('ventes'));
    const ev = randomUUID();
    const nv = () => one<number>(as('ventes'), `SELECT app.drive_new_version_once($1, $2, $3, 'v2') AS v`, [ev, doc, f2]);
    expect(await nv()).toBe(2);
    expect(await nv()).toBe(2);
    await expect(one(as('ventes'), `SELECT app.drive_new_version_once($1, $2, $3, '') AS v`, [randomUUID(), doc, f2])).rejects.toThrow('invalid_event');
    const achatsFile = await newFile(as('achats'));
    await expect(one(as('ventes'), `SELECT app.drive_new_version_once($1, $2, $3, '') AS v`, [randomUUID(), doc, achatsFile])).rejects.toThrow('invalid_event');
    const rows = await t.asAdmin((q) => q<{ n: number; cur: number }>('SELECT (SELECT count(*)::int FROM drive_document_versions WHERE document_id = $1) AS n, (SELECT current_version FROM drive_documents WHERE id = $1) AS cur', [doc]));
    expect(rows[0]).toEqual({ n: 2, cur: 2 });
  });

  it('restore v1 = version 3 pointing to v1 file; the old versions are untouched', async () => {
    const v = await one<number>(as('ventes'), 'SELECT app.drive_restore_version_once($1, $2, 1) AS v', [randomUUID(), doc]);
    expect(v).toBe(3);
    const rows = await t.asAdmin((q) => q<{ version_no: number; file_id: string; restored_from: number | null }>(
      'SELECT version_no, file_id::text AS file_id, restored_from FROM drive_document_versions WHERE document_id = $1 ORDER BY version_no',
      [doc],
    ));
    expect(rows.map((r) => [r.version_no, r.file_id === v1File, r.restored_from])).toEqual([
      [1, true, null],
      [2, false, null],
      [3, true, 1],
    ]);
    await expect(one(as('ventes'), 'SELECT app.drive_restore_version_once($1, $2, 3) AS v', [randomUUID(), doc])).rejects.toThrow('invalid_transition');
  });

  it('versions and log lines are immutable for every role: app_user has no write, the owner login meets the trigger', async () => {
    for (const sql of ['UPDATE drive_document_versions SET note = $2 WHERE document_id = $1', 'DELETE FROM drive_document_versions WHERE document_id = $1 AND $2 = $2']) {
      await expect(t.asUser(as('owner'), (q) => q(sql, [doc, 'x']))).rejects.toThrow(/permission denied/);
      await expect(t.asAdmin((q) => q(sql, [doc, 'x']))).rejects.toThrow('immutable_row');
    }
    for (const sql of [`UPDATE drive_events SET action = 'view' WHERE document_id = $1`, 'DELETE FROM drive_events WHERE document_id = $1']) {
      await expect(t.asUser(as('owner'), (q) => q(sql, [doc]))).rejects.toThrow(/permission denied/);
      await expect(t.asAdmin((q) => q(sql, [doc]))).rejects.toThrow('immutable_row');
    }
    await expect(t.asAdmin((q) => q('TRUNCATE drive_events'))).rejects.toThrow('immutable_row');
    await expect(t.asAdmin((q) => q('TRUNCATE drive_document_versions CASCADE'))).rejects.toThrow('immutable_row');
    // Even as the definer owner.
    await expect(
      t.asAdmin(async (q) => {
        await q('SET LOCAL ROLE app_owner');
        return q('DELETE FROM drive_events WHERE document_id = $1', [doc]);
      }),
    ).rejects.toThrow('immutable_row');
  });

  it('open a file: exactly one download line; the log is read by owners and audit.view only', async () => {
    const count = async () => (await t.asAdmin((q) => q<{ n: number }>(`SELECT count(*)::int AS n FROM drive_events WHERE document_id = $1 AND action = 'download'`, [doc])))[0]!.n;
    const before = await count();
    const r = await t.asUser(as('ventes'), (q) => q<{ document_id: string; version_no: number; name: string }>('SELECT document_id::text, version_no, name FROM app.drive_open_file($1)', [v1File]));
    expect(r).toEqual([{ document_id: doc, version_no: 3, name: 'Offre' }]);
    expect(await count()).toBe(before + 1);
    await expect(t.asUser(as('worker'), (q) => q('SELECT * FROM app.drive_open_file($1)', [v1File]))).rejects.toThrow('not_found');
    expect(await count()).toBe(before + 1);
    const lines = async (ctx: UserCtx) => (await t.asUser(ctx, (q) => q('SELECT 1 FROM drive_events WHERE document_id = $1', [doc]))).length;
    expect(await lines(as('owner'))).toBeGreaterThan(0);
    expect([await lines(as('ventes')), await lines(as('admin'))]).toEqual([0, 0]);
  });

  it('chatter on a document: readers pass the wall, others not; the 0063 types without a table -> not_found', async () => {
    await t.asUser(as('ventes'), (q) => q(`SELECT app.chatter_require('drive_document', $1, false)`, [doc]));
    await t.asUser(as('ventes'), (q) => q(`SELECT app.post_note('drive_document', $1, 'Vu', gen_random_uuid())`, [doc]));
    const f = await newFolder(`Prive ${randomUUID().slice(0, 6)}`);
    await setAccess(f, [{ role: 'rh', level: 'write' }]);
    const priv = await newDoc(as('rh'), f, 'Privé');
    await expect(t.asUser(as('ventes'), (q) => q(`SELECT app.chatter_require('drive_document', $1, false)`, [priv]))).rejects.toThrow('forbidden_role');
    await expect(t.asUser(as('owner', B), (q) => q(`SELECT app.chatter_require('drive_document', $1, false)`, [priv]))).rejects.toThrow('not_found');
    for (const ty of ['project_task', 'opportunity', 'tender', 'public_contract', 'guarantee', 'decompte', 'inbox_item']) {
      await expect(t.asUser(as('owner'), (q) => q('SELECT app.chatter_require($1, $2, false)', [ty, randomUUID()])), ty).rejects.toThrow('not_found');
    }
  });
});

describe('task attachments', () => {
  it('requires a current-company task, task access and folder access on top of Drive rights', async () => {
    const owner = as('owner');
    const project = await one<string>(owner, "SELECT app.create_project('TEST', 'test/task.jpg')::text AS v");
    const task = await one<string>(owner,
      "SELECT app.task_create_once(gen_random_uuid(), $1, 'TEST', NULL, '{}'::jsonb)::text AS v", [project]);
    const folder = await newFolder('TEST project task');
    const linked = await newDoc(owner, folder, 'Notice', ['project_task', task]);
    const other = await newDoc(owner, folder, 'Plan');
    await t.asUser(owner, q => q("SELECT app.drive_link_document($1, 'project_task', $2)", [other, task]));
    for (const id of [linked, other]) {
      expect(await sees(owner, id)).toBe(true);
      expect(await sees(as('production'), id)).toBe(true);
      expect(await sees(as('ventes'), id)).toBe(false);
      expect(await sees(as('owner', B), id)).toBe(false);
    }
    await expect(newDoc(as('ventes'), folder, 'Refus', ['project_task', task])).rejects.toThrow('forbidden_role');
    await expect(newDoc(owner, folder, 'Inconnu', ['project_task', project])).rejects.toThrow('invalid_event');
    await expect(newDoc(as('owner', B), await systemFolder('projets', B), 'A', ['project_task', task])).rejects.toThrow('invalid_event');
    await setAccess(folder, [{ role: 'ventes', level: 'write' }]);
    expect(await sees(as('production'), linked)).toBe(false);
    expect(await sees(as('ventes'), linked)).toBe(false);
  });
});

describe('0064 quota and bin', () => {
  it('quota by bytes: over -> quota_exceeded, nothing stored; a retry of the same file is not counted twice', async () => {
    const bytes = async () =>
      Number((await t.asAdmin((q) => q<{ u: string }>('SELECT bytes_used::text AS u FROM company_storage WHERE company_id = $1', [B.companyId])))[0]!.u);
    // B already stored a file in an earlier test: the quota is set relative to what is used.
    const base = await bytes();
    await t.asAdmin((q) => q('SELECT app.admin_set_storage_quota($1, $2)', [B.companyId, base + 1500]));
    const bo = as('owner', B);
    const key = await keyOf(bo);
    const id = randomUUID();
    const reg = (fid: string, n: number) => t.asUser(bo, (q) => q(`SELECT app.register_file($1, 'drive', 'application/pdf', $2, $3, 'aesgcm-v1', $4)`, [fid, n, sha(fid), key]));
    await reg(id, 1000);
    await reg(id, 1000);
    expect(await bytes()).toBe(base + 1000);
    const over = randomUUID();
    await expect(reg(over, 501)).rejects.toThrow('quota_exceeded');
    expect((await t.asAdmin((q) => q('SELECT 1 FROM files WHERE id = $1', [over]))).length).toBe(0);
    await reg(randomUUID(), 500);
    expect(await bytes()).toBe(base + 1500);
    expect(await t.asUser(bo, (q) => q<{ bytes_used: string; quota_bytes: string }>('SELECT bytes_used::text, quota_bytes::text FROM app.drive_usage()'))).toEqual([
      { bytes_used: String(base + 1500), quota_bytes: String(base + 1500) },
    ]);
    await expect(t.asUser(as('worker', B), (q) => q('SELECT * FROM app.drive_usage()'))).rejects.toThrow('forbidden_role');
    // Photos keep their daily caps only (not the Drive quota).
    await t.asUser(bo, (q) => q(`SELECT app.register_file($1, 'catalog', 'image/png', 1000, $2)`, [randomUUID(), sha('png')]));
    expect(await bytes()).toBe(base + 1500);
  });

  it('bin: drive.manage only; linked to a posted invoice or a payment -> document_linked; locked -> invalid_transition; restore', async () => {
    const f = await newFolder(`Corbeille ${randomUUID().slice(0, 6)}`);
    const trash = (ctx: UserCtx, d: string) => t.asUser(ctx, (q) => q('SELECT app.drive_trash_document($1)', [d]));
    const draft = await createInvoice(t, c.as('office'), c.p.customer, [serviceLine(2000)]);
    const posted = await createInvoice(t, c.as('office'), c.p.customer, [serviceLine(3000)]);
    await approveInvoiceText(t, c, posted);
    await postInvoice(t, c.as('office'), posted);
    const payment = await one<string>(as('owner'), `SELECT app.record_customer_payment($1, 'transfer', 100, '2026-01-02')::text AS v`, [c.p.customer]);
    const dDraft = await newDoc(as('ventes'), f, 'Brouillon', ['invoice', draft]);
    const dPosted = await newDoc(as('ventes'), f, 'Facture validée', ['invoice', posted]);
    const dPay = await newDoc(as('owner'), f, 'Paiement', ['payment', payment]);
    await expect(trash(as('ventes'), dDraft)).rejects.toThrow('forbidden_role');
    await trash(as('admin'), dDraft);
    await expect(trash(as('owner'), dPosted)).rejects.toThrow('document_linked');
    await expect(trash(as('owner'), dPay)).rejects.toThrow('document_linked');
    // In the bin: still readable (the bin view), not writable; restore brings it back.
    expect(await sees(as('ventes'), dDraft)).toBe(true);
    await expect(rename(as('ventes'), dDraft, 'x')).rejects.toThrow('invalid_transition');
    await t.asUser(as('admin'), (q) => q('SELECT app.drive_restore_document($1)', [dDraft]));
    await rename(as('ventes'), dDraft, 'Brouillon 2');
    // Locked: no change, no bin.
    await t.asUser(as('owner'), (q) => q('SELECT app.drive_lock_document($1, true)', [dDraft]));
    await expect(rename(as('ventes'), dDraft, 'x')).rejects.toThrow('invalid_transition');
    await expect(trash(as('owner'), dDraft)).rejects.toThrow('invalid_transition');
    const actions = await t.asAdmin((q) => q<{ action: string }>('SELECT action FROM drive_events WHERE document_id = $1 ORDER BY seq', [dDraft]));
    expect(actions.map((a) => a.action)).toEqual(['upload', 'link', 'trash', 'restore', 'rename', 'lock']);
  });

  it('tags: categories and tags by drive.manage; a document takes only tags of its company', async () => {
    const cat = await one<string>(as('admin'), `SELECT app.drive_save_tag_category(NULL, 'Statut', NULL, 0)::text AS v`);
    const tag = await one<string>(as('admin'), `SELECT app.drive_save_tag(NULL, $1, 'À signer', 3, 0)::text AS v`, [cat]);
    await expect(one(as('admin'), `SELECT app.drive_save_tag(NULL, $1, 'à signer', 3, 0)::text AS v`, [cat])).rejects.toThrow('code_taken');
    await expect(one(as('ventes'), `SELECT app.drive_save_tag_category(NULL, 'Autre', NULL, 0)::text AS v`)).rejects.toThrow('forbidden_role');
    const bCat = await one<string>(as('owner', B), `SELECT app.drive_save_tag_category(NULL, 'Statut', NULL, 0)::text AS v`);
    const bTag = await one<string>(as('owner', B), `SELECT app.drive_save_tag(NULL, $1, 'X', 0, 0)::text AS v`, [bCat]);
    const f = await newFolder(`Tags ${randomUUID().slice(0, 6)}`);
    const d = await newDoc(as('ventes'), f, 'Taguée');
    await t.asUser(as('ventes'), (q) => q('SELECT app.drive_set_document_tags($1, $2::uuid[])', [d, [tag]]));
    await expect(t.asUser(as('ventes'), (q) => q('SELECT app.drive_set_document_tags($1, $2::uuid[])', [d, [tag, bTag]]))).rejects.toThrow('not_found');
    expect(await t.asUser(as('ventes'), (q) => q<{ tag_id: string }>('SELECT tag_id::text FROM drive_document_tags WHERE document_id = $1', [d]))).toEqual([{ tag_id: tag }]);
  });
});

describe('verdict D1 fixes', () => {
  it('F2: the RH system folder without a rule needs employees.view; an explicit rule still wins', async () => {
    const rhRoot = await systemFolder('rh');
    const sub = await newFolder(`Contrats ${randomUUID().slice(0, 6)}`, rhRoot);
    const d = await newDoc(as('rh'), sub, 'Contrat de travail');
    const got: Record<string, [string, boolean]> = {};
    for (const r of ['owner', 'rh', 'ventes', 'achats', 'production', 'checker'] as const) got[r] = [await level(as(r), sub), await sees(as(r), d)];
    expect(got).toMatchObject({
      owner: ['write', true],
      rh: ['write', true],
      ventes: ['none', false],
      achats: ['none', false],
      production: ['none', false],
    });
    // An explicit rule on the RH root decides instead (here: ventes may read, nobody else but rh).
    await setAccess(rhRoot, [
      { role: 'rh', level: 'write' },
      { role: 'ventes', level: 'read' },
    ]);
    expect([await level(as('ventes'), sub), await level(as('achats'), sub), await level(as('rh'), sub)]).toEqual(['read', 'none', 'write']);
    await setAccess(rhRoot, []);
    // Other system folders stay open.
    expect(await level(as('ventes'), await systemFolder('ventes'))).toBe('write');
  });

  it('F2 + 0101: RH without a rule needs employees.edit: the Checker and finance (employees.view only) do not see it', async () => {
    const sub = await newFolder(`Checker RH ${randomUUID().slice(0, 6)}`, await systemFolder('rh'));
    expect(await one<boolean>(as('checker'), `SELECT app.has_permission('employees.view') AS v`)).toBe(true);
    expect([await level(as('checker'), sub), await level(as('finance'), sub), await level(as('admin'), sub)]).toEqual(['none', 'none', 'write']);
  });

  it('F4: Drive counted apart: 300 Drive files a day per person, 1 000 per company; photos keep their own window', async () => {
    const co = await seedCompany(t, `Caps ${randomUUID().slice(0, 6)}`);
    const owner = as('owner', co);
    const key = await keyOf(owner);
    const bulk = (user: string, n: number) =>
      t.asAdmin((q) =>
        q(
          `INSERT INTO files (id, company_id, kind, mime, bytes, sha256, created_by, enc, key_id)
           SELECT gen_random_uuid(), $1, 'drive', 'application/pdf', 10, repeat('0', 64), $2, 'aesgcm-v1', $3 FROM generate_series(1, $4::int)`,
          [co.companyId, user, key, n],
        ),
      );
    const drive = (ctx: UserCtx) =>
      t.asUser(ctx, (q) => q(`SELECT app.register_file(gen_random_uuid(), 'drive', 'application/pdf', 10, $1, 'aesgcm-v1', $2)`, [sha(randomUUID()), key]));
    const photo = (ctx: UserCtx) => t.asUser(ctx, (q) => q(`SELECT app.register_file(gen_random_uuid(), 'catalog', 'image/png', 10, $1)`, [sha(randomUUID())]));
    await bulk(co.userIds.owner, 299);
    await drive(owner);
    await expect(drive(owner)).rejects.toThrow('quota_exceeded');
    await photo(owner);
    await bulk(co.userIds.achats, 700);
    await expect(drive(as('ventes', co))).rejects.toThrow('quota_exceeded');
    await photo(as('ventes', co));
  });

  it('F3: auth.file_key_probe gives app_auth one wrapped key; app_user can call neither it nor read the table', async () => {
    await keyOf(as('owner'));
    const rows = await t.asAdmin(async (q) => {
      await q('SET LOCAL ROLE app_auth');
      return q<{ wrapped_key: string }>('SELECT wrapped_key FROM auth.file_key_probe()');
    });
    expect(rows.length).toBe(1);
    expect(rows[0]!.wrapped_key).toMatch(/^k1:/);
    await expect(t.asUser(as('owner'), (q) => q('SELECT * FROM auth.file_key_probe()'))).rejects.toThrow(/permission denied/);
    await expect(t.asUser(as('owner'), (q) => q('SELECT * FROM company_file_keys'))).rejects.toThrow(/permission denied/);
  });
});
