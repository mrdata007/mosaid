// 0101 (REVIEW STOP: personal data, bytes removal):
//   - RH root without a rule needs employees.edit: owner / admin / rh see it; Checker, finance (they
//     hold employees.view), ventes do not; each system root checked (marches keeps tenders.view)
//   - the Checker's photo: only through a WAITING worker_identity check (ID document + face), one
//     download line; not once decided / superseded, not another subject, not without text.check
//   - keeping periods: defaults, owner only, bounds
//   - app.purge_drive: dry run changes nothing; bin after 30 days, refused proposal's ID + face after
//     30 days, a worker who left (12 months after left_on; day labourer with no validated day),
//     unattached uploads after 24 h; rows, storage count, queue, one log line per file; tombstone
//     when another row points to the document; versions still immutable for everyone else
import { createHash, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedCompany, type Role, type SeededCompany } from '../src/seed.js';
import { createTestDb, type TestDb, type UserCtx } from '../src/testing.js';
import { approveInvoiceText, createInvoice, postInvoice, seedInvoicing, serviceLine, type InvoicingCo } from './fixtures/invoicing.js';

let t: TestDb;
let A: SeededCompany;
let B: SeededCompany;

const DAY = 86_400_000;
const sha = (s: string) => createHash('sha256').update(s).digest('hex');
const as = (role: Role, co: SeededCompany = A): UserCtx => ({ userId: co.userIds[role], companyId: co.companyId });
const admin = <T extends Record<string, unknown>>(sql: string, params: unknown[] = []) => t.asAdmin((q) => q<T>(sql, params));
async function one<T>(ctx: UserCtx, sql: string, params: unknown[] = []): Promise<T> {
  return (await t.asUser(ctx, (q) => q<{ v: T }>(sql, params)))[0]!.v;
}
const keyOf = (ctx: UserCtx) => one<string>(ctx, 'SELECT key_id::text AS v FROM app.drive_upload_key(gen_random_uuid(), $1)', [`k1:${'A'.repeat(80)}`]);
async function driveFile(ctx: UserCtx, bytes = 1000, mime = 'image/jpeg'): Promise<string> {
  const id = randomUUID();
  await one(ctx, `SELECT app.register_file($1, 'drive', $2, $3, $4, 'aesgcm-v1', $5)::text AS v`, [id, mime, bytes, sha(id), await keyOf(ctx)]);
  return id;
}
async function photo(ctx: UserCtx): Promise<string> {
  const id = randomUUID();
  await one(ctx, `SELECT app.register_file($1, 'catalog', 'image/jpeg', 500, $2)::text AS v`, [id, sha(id)]);
  return id;
}
async function newDoc(ctx: UserCtx, folder: string, name = 'Doc', bytes = 1000, type: string | null = null): Promise<{ doc: string; file: string }> {
  const file = await driveFile(ctx, bytes);
  const doc = await one<string>(ctx, 'SELECT app.drive_create_document_once($1, $2, $3, $4, NULL, NULL, $5, NULL, NULL)::text AS v', [
    randomUUID(),
    folder,
    name,
    file,
    type,
  ]);
  return { doc, file };
}
const systemFolder = async (key: string, co: SeededCompany = A) =>
  (await admin<{ id: string }>('SELECT id::text AS id FROM drive_folders WHERE company_id = $1 AND system_key = $2', [co.companyId, key]))[0]!.id;
const subFolder = (parent: string, co: SeededCompany = A) =>
  one<string>(as('owner', co), `SELECT app.drive_save_folder_once($1, NULL, $2, $3, '', 0)::text AS v`, [randomUUID(), parent, `F ${randomUUID().slice(0, 8)}`]);
const level = (ctx: UserCtx, folder: string) => one<string>(ctx, 'SELECT app.drive_level($1) AS v', [folder]);
const canRead = (ctx: UserCtx, doc: string) => one<boolean>(ctx, 'SELECT app.drive_can_read($1) AS v', [doc]);
const saveEmployee = (ctx: UserCtx, p: object) => one<string>(ctx, 'SELECT app.save_employee($1::jsonb)::text AS v', [JSON.stringify(p)]);
const waitingCheck = async (emp: string) =>
  (await admin<{ id: string }>(`SELECT id::text FROM text_checks WHERE subject_type = 'worker_identity' AND subject_id = $1 AND status = 'waiting'`, [emp]))[0]?.id;
const checkPhoto = (ctx: UserCtx, check: string, which: string) =>
  t.asUser(ctx, (q) => q<{ file_id: string; mime: string; enc: string; key_id: string | null; name: string }>(
    'SELECT file_id::text, mime, enc, key_id::text, name FROM app.worker_check_photo($1, $2)',
    [check, which],
  ));
type PurgeRow = { company_id: string; reason: string; document_id: string | null; file_id: string; bytes: number };
const purge = (dry: boolean, at: Date) =>
  admin<PurgeRow>('SELECT company_id::text, reason, document_id::text, file_id::text, bytes FROM app.purge_drive($1, $2::timestamptz)', [dry, at.toISOString()]);
const later = (ms: number) => new Date(Date.now() + ms);
const count = async (sql: string, params: unknown[] = []) => (await admin<{ n: number }>(sql, params))[0]!.n;
const usage = async (co: SeededCompany = A) => Number((await admin<{ b: string }>('SELECT bytes_used::text AS b FROM company_storage WHERE company_id = $1', [co.companyId]))[0]!.b);

beforeAll(async () => {
  t = await createTestDb();
  A = await seedCompany(t, 'Purge A');
  B = await seedCompany(t, 'Purge B');
});

afterAll(async () => {
  await t.db.close();
});

describe('0101 RH folder: employees.edit', () => {
  it('RH without a rule: owner, admin, rh in; Checker, finance (employees.view), ventes, achats out', async () => {
    const sub = await subFolder(await systemFolder('rh'));
    const { doc } = await newDoc(as('rh'), sub, 'Contrat');
    const hasView = await one<boolean>(as('checker'), `SELECT app.has_permission('employees.view') AS v`);
    expect(hasView).toBe(true); // the template still holds it: the folder rule alone keeps the Checker out
    const got: Record<string, [string, boolean]> = {};
    for (const r of ['owner', 'admin', 'rh', 'checker', 'finance', 'ventes', 'achats'] as const) got[r] = [await level(as(r), sub), await canRead(as(r), doc)];
    expect(got).toEqual({
      owner: ['write', true],
      admin: ['write', true],
      rh: ['write', true],
      checker: ['none', false],
      finance: ['none', false],
      ventes: ['none', false],
      achats: ['none', false],
    });
    // Rows too: the Checker and finance list nothing of it.
    for (const r of ['checker', 'finance'] as const) {
      expect(await t.asUser(as(r), (q) => q('SELECT 1 FROM drive_documents WHERE id = $1', [doc]))).toEqual([]);
      expect(await t.asUser(as(r), (q) => q('SELECT 1 FROM drive_folders WHERE id = $1', [sub]))).toEqual([]);
    }
  });

  it('each system root: rh needs employees.edit, marches needs tenders.view, the others stay open', async () => {
    const roots = ['societe', 'ventes', 'achats', 'rh', 'projets', 'marches', 'inbox_classes'];
    const got: Record<string, string[]> = {};
    for (const k of roots) {
      const f = await systemFolder(k);
      got[k] = [await level(as('rh'), f), await level(as('ventes'), f), await level(as('checker'), f), await level(as('finance'), f)];
    }
    expect(got).toEqual({
      societe: ['write', 'write', 'read', 'write'],
      ventes: ['write', 'write', 'read', 'write'],
      achats: ['write', 'write', 'read', 'write'],
      rh: ['write', 'none', 'none', 'none'],
      projets: ['write', 'write', 'read', 'write'],
      marches: ['none', 'write', 'read', 'none'],
      inbox_classes: ['write', 'write', 'read', 'write'],
    });
  });

  it('an explicit rule on RH still decides (here: finance may read)', async () => {
    const rh = await systemFolder('rh');
    const sub = await subFolder(rh);
    const rule = (rules: { role: Role; level: string }[]) =>
      t.asUser(as('owner'), (q) => q('SELECT app.drive_set_folder_access($1, $2::jsonb)', [rh, JSON.stringify(rules.map((r) => ({ role_id: A.roleIds[r.role], level: r.level })))]));
    await rule([
      { role: 'rh', level: 'write' },
      { role: 'finance', level: 'read' },
    ]);
    expect([await level(as('finance'), sub), await level(as('checker'), sub), await level(as('rh'), sub)]).toEqual(['read', 'none', 'write']);
    await rule([]);
    expect(await level(as('finance'), sub)).toBe('none');
  });
});

describe('0101 the Checker reads the photo only through a waiting check', () => {
  let emp = '';
  let check = '';
  let idFile = '';
  let faceFile = '';
  let idDoc = '';

  beforeAll(async () => {
    faceFile = await photo(as('rh'));
    const d = await newDoc(as('rh'), await systemFolder('rh'), 'CIN Karim', 1000, 'cin');
    idDoc = d.doc;
    idFile = d.file;
    emp = await saveEmployee(as('rh'), { display_name: 'Karim', face_photo_path: `file:${faceFile}`, id_number: 'KK123456', id_document_id: idDoc });
    check = (await waitingCheck(emp))!;
    expect(check).toBeTruthy();
  });

  it('the Checker cannot browse RH, but opens the ID photo and the face of the waiting check (one log line)', async () => {
    expect(await canRead(as('checker'), idDoc)).toBe(false);
    const before = await count(`SELECT count(*)::int AS n FROM drive_events WHERE document_id = $1 AND action = 'download'`, [idDoc]);
    const id = await checkPhoto(as('checker'), check, 'id');
    expect(id).toEqual([expect.objectContaining({ file_id: idFile, enc: 'aesgcm-v1', name: 'CIN Karim' })]);
    expect(id[0]!.key_id).toBeTruthy();
    const ev = await admin<{ user_id: string; detail: { via: string; check_id: string } }>(
      `SELECT user_id::text, detail FROM drive_events WHERE document_id = $1 AND action = 'download' ORDER BY seq DESC LIMIT 1`,
      [idDoc],
    );
    expect(ev[0]).toEqual({ user_id: A.userIds.checker, detail: { via: 'check', check_id: check } });
    expect(await count(`SELECT count(*)::int AS n FROM drive_events WHERE document_id = $1 AND action = 'download'`, [idDoc])).toBe(before + 1);
    const face = await checkPhoto(as('checker'), check, 'face');
    expect(face).toEqual([expect.objectContaining({ file_id: faceFile, enc: 'none', key_id: null })]);
  });

  it('the same Checker on an AI channel gets neither worker identity photo', async () => {
    for (const which of ['id', 'face']) {
      await expect(t.asUser(as('checker'), async (q) => {
        await q("SET LOCAL app.ai_channel = '1'");
        return q('SELECT file_id FROM app.worker_check_photo($1, $2)', [check, which]);
      })).rejects.toThrow(/not_found/);
    }
  });

  it('nothing for: no text.check (finance, rh), a bad "which", another company, another subject', async () => {
    await expect(checkPhoto(as('finance'), check, 'id')).rejects.toThrow(/forbidden_role/);
    await expect(checkPhoto(as('rh'), check, 'id')).rejects.toThrow(/forbidden_role/);
    await expect(checkPhoto(as('checker'), check, 'contract')).rejects.toThrow(/invalid_event/);
    await expect(checkPhoto(as('checker', B), check, 'id')).rejects.toThrow(/not_found/);
    const other = (await admin<{ id: string }>(`SELECT id::text FROM text_checks WHERE company_id = $1 AND subject_type <> 'worker_identity' LIMIT 1`, [A.companyId]))[0];
    if (other) await expect(checkPhoto(as('checker'), other.id, 'id')).rejects.toThrow(/not_found/);
    await expect(checkPhoto(as('checker'), randomUUID(), 'id')).rejects.toThrow(/not_found/);
  });

  it('a document moved out of RH is not served through the check', async () => {
    const ventes = await systemFolder('ventes');
    await t.asUser(as('owner'), (q) => q('SELECT app.drive_move_document($1, $2)', [idDoc, ventes]));
    await expect(checkPhoto(as('checker'), check, 'id')).rejects.toThrow(/not_found/);
    const rh = await systemFolder('rh');
    await t.asUser(as('owner'), (q) => q('SELECT app.drive_move_document($1, $2)', [idDoc, rh]));
    expect(await checkPhoto(as('checker'), check, 'id')).toHaveLength(1);
  });

  it('superseded, then decided: not found any more', async () => {
    // A change of the CIN supersedes the check and opens a new one.
    await saveEmployee(as('rh'), { id: emp, id_number: 'KK123457' });
    const next = (await waitingCheck(emp))!;
    expect(next).not.toBe(check);
    await expect(checkPhoto(as('checker'), check, 'id')).rejects.toThrow(/not_found/);
    expect(await checkPhoto(as('checker'), next, 'id')).toHaveLength(1);
    await t.asUser(as('checker'), (q) => q('SELECT app.decide_text_check($1, true, NULL)', [next]));
    await expect(checkPhoto(as('checker'), next, 'id')).rejects.toThrow(/not_found/);
    await expect(checkPhoto(as('checker'), next, 'face')).rejects.toThrow(/not_found/);
  });
});

describe('0101 keeping periods', () => {
  const get = (ctx: UserCtx) => one<Record<string, number>>(ctx, 'SELECT app.drive_retention() AS v');
  const set = (ctx: UserCtx, p: object) => t.asUser(ctx, (q) => q('SELECT app.set_drive_retention($1::jsonb)', [JSON.stringify(p)]));

  it('defaults; owner only; bounds; unknown key; audited', async () => {
    expect(await get(as('ventes', B))).toEqual({ binDays: 30, refusedPhotoDays: 30, leftWorkerMonths: 12, unattachedHours: 24 });
    await expect(get(as('worker', B))).rejects.toThrow(/forbidden_role/);
    await expect(set(as('admin', B), { bin_days: 60 })).rejects.toThrow(/forbidden_role/);
    await expect(set(as('owner', B), { bin_days: 6 })).rejects.toThrow(/invalid_event/);
    await expect(set(as('owner', B), { unattached_hours: 23 })).rejects.toThrow(/invalid_event/);
    await expect(set(as('owner', B), { left_worker_months: 0 })).rejects.toThrow(/invalid_event/);
    await expect(set(as('owner', B), { keep: 1 })).rejects.toThrow(/invalid_event/);
    await set(as('owner', B), { bin_days: 60 });
    await set(as('owner', B), { left_worker_months: 24 });
    expect(await get(as('owner', B))).toEqual({ binDays: 60, refusedPhotoDays: 30, leftWorkerMonths: 24, unattachedHours: 24 });
    expect(await get(as('owner'))).toEqual({ binDays: 30, refusedPhotoDays: 30, leftWorkerMonths: 12, unattachedHours: 24 });
    expect(await count(`SELECT count(*)::int AS n FROM audit_log WHERE table_name = 'company_drive_retention' AND company_id = $1`, [B.companyId])).toBe(2);
    // app_user reads no row directly.
    await expect(t.asUser(as('owner', B), (q) => q('SELECT * FROM company_drive_retention'))).rejects.toThrow(/permission denied/);
  });
});

describe('0101 app.purge_drive', () => {
  it('only the migration login runs it; versions stay immutable for everyone else', async () => {
    await expect(t.asUser(as('owner'), (q) => q('SELECT * FROM app.purge_drive(true)'))).rejects.toThrow(/permission denied/);
    await expect(admin('SELECT * FROM app.purge_drive(NULL)')).rejects.toThrow(/invalid_input/);
    const { doc } = await newDoc(as('ventes'), await systemFolder('ventes'));
    await expect(admin('DELETE FROM drive_document_versions WHERE document_id = $1', [doc])).rejects.toThrow(/immutable_row/);
    // The switch alone does not open it to app_user (no privilege) nor to a definer function.
    await expect(
      t.asUser(as('owner'), async (q) => {
        await q(`SELECT set_config('app.drive_purge', 'on', true)`);
        return q('DELETE FROM drive_document_versions WHERE document_id = $1', [doc]);
      }),
    ).rejects.toThrow(/permission denied/);
    // Even with the switch, a version is never updated.
    await expect(
      t.asAdmin(async (q) => {
        await q(`SELECT set_config('app.drive_purge', 'on', true)`);
        return q('UPDATE drive_document_versions SET note = $2 WHERE document_id = $1', [doc, 'x']);
      }),
    ).rejects.toThrow(/immutable_row/);
  });

  it('bin: 30 days after the bin; dry run first; rows, storage, queue, log line; restore refused after', async () => {
    const co = await seedCompany(t, `Bin ${randomUUID().slice(0, 6)}`);
    const f = await systemFolder('ventes', co);
    const { doc, file } = await newDoc(as('ventes', co), f, 'Devis ancien', 4000);
    const kept = await newDoc(as('ventes', co), f, 'Devis gardé', 3000);
    await t.asUser(as('owner', co), (q) => q('SELECT app.drive_trash_document($1)', [doc]));
    const used = await usage(co);
    expect((await purge(true, later(29 * DAY))).filter((r) => r.document_id === doc)).toEqual([]);
    const dry = (await purge(true, later(31 * DAY))).filter((r) => r.company_id === co.companyId);
    expect(dry).toEqual([{ company_id: co.companyId, reason: 'bin', document_id: doc, file_id: file, bytes: 4000 }]);
    // Dry run: nothing moved.
    expect(await count('SELECT count(*)::int AS n FROM drive_document_versions WHERE document_id = $1', [doc])).toBe(1);
    expect(await count('SELECT count(*)::int AS n FROM drive_purge_queue WHERE company_id = $1', [co.companyId])).toBe(0);
    expect(await count(`SELECT count(*)::int AS n FROM drive_events WHERE company_id = $1 AND action = 'purge'`, [co.companyId])).toBe(0);
    expect(await usage(co)).toBe(used);

    const done = (await purge(false, later(31 * DAY))).filter((r) => r.company_id === co.companyId);
    expect(done).toEqual(dry);
    expect(await count('SELECT count(*)::int AS n FROM drive_documents WHERE id = $1', [doc])).toBe(0);
    expect(await count('SELECT count(*)::int AS n FROM drive_document_versions WHERE document_id = $1', [doc])).toBe(0);
    expect(await count('SELECT count(*)::int AS n FROM files WHERE id = $1', [file])).toBe(0);
    expect(await count('SELECT count(*)::int AS n FROM files WHERE id = $1', [kept.file])).toBe(1);
    expect(await usage(co)).toBe(used - 4000);
    expect(await admin('SELECT file_id::text, reason FROM drive_purge_queue WHERE company_id = $1', [co.companyId])).toEqual([{ file_id: file, reason: 'bin' }]);
    const log = await admin<{ user_id: string; document_id: string; detail: Record<string, unknown> }>(
      `SELECT user_id::text, document_id::text, detail FROM drive_events WHERE company_id = $1 AND action = 'purge'`,
      [co.companyId],
    );
    expect(log).toEqual([
      { user_id: '00000000-0000-0000-0000-000000000000', document_id: doc, detail: { by: 'purge_drive', reason: 'bin', file_id: file, bytes: 4000 } },
    ]);
    await expect(t.asUser(as('owner', co), (q) => q('SELECT app.drive_restore_document($1)', [doc]))).rejects.toThrow(/not_found/);
    // A second run finds nothing more for this company.
    expect((await purge(false, later(31 * DAY))).filter((r) => r.company_id === co.companyId)).toEqual([]);
  });

  it('a locked document stays in the bin, whatever its age, until it is unlocked', async () => {
    const co = await seedCompany(t, `Lock ${randomUUID().slice(0, 6)}`);
    const { doc, file } = await newDoc(as('ventes', co), await systemFolder('ventes', co));
    await t.asUser(as('owner', co), (q) => q('SELECT app.drive_trash_document($1)', [doc]));
    await admin('UPDATE drive_documents SET locked = true WHERE id = $1', [doc]); // locked in the bin before 1617 refused it
    for (const dry of [true, false]) expect((await purge(dry, later(400 * DAY))).filter((r) => r.company_id === co.companyId)).toEqual([]);
    expect(await count('SELECT count(*)::int AS n FROM drive_document_versions WHERE document_id = $1', [doc])).toBe(1);
    expect(await count('SELECT count(*)::int AS n FROM files WHERE id = $1', [file])).toBe(1);
    await t.asUser(as('owner', co), (q) => q('SELECT app.drive_lock_document($1, false)', [doc]));
    expect((await purge(false, later(400 * DAY))).filter((r) => r.company_id === co.companyId).map((r) => r.document_id)).toEqual([doc]);
  });

  it('the locked photo of an identity card taken on site keeps its own periods: refused, left, still here', async () => {
    const C = await seedInvoicing(t, `CIN ${randomUUID().slice(0, 6)}`);
    const chief: UserCtx = { userId: C.co.userIds.chef_chantier, companyId: C.co.companyId };
    const site = await one<string>(C.as('admin'), `SELECT app.create_chantier_once($1, NULL, 'Villa', NULL, '{}'::jsonb, 'suivi', ARRAY['Gros œuvre'])::text AS v`, [randomUUID()]);
    await t.asUser(C.as('owner'), (q) => q('SELECT app.set_chantier_members($1, $2::jsonb)', [site, JSON.stringify([{ user_id: chief.userId, role: 'chef' }])]));
    const propose = async (name: string, cin: string) => {
      const proposal = await one<string>(chief, `SELECT app.propose_worker_once($1, $2, $3, 'Manœuvre', $4, $5, '', $6)::text AS v`, [randomUUID(), site, name, `file:${randomUUID()}`, await driveFile(chief), cin]);
      return { proposal, doc: (await admin<{ d: string }>('SELECT id_document_id::text AS d FROM worker_proposals WHERE id = $1', [proposal]))[0]!.d };
    };
    const accept = (proposal: string) => one<string>(C.as('admin'), `SELECT app.accept_worker_proposal($1, '{}'::jsonb)::text AS v`, [proposal]);
    const [refused, left, here] = [await propose('Refusé', 'AB123456'), await propose('Parti', 'AB123457'), await propose('Présent', 'AB123458')];
    await t.asUser(C.as('admin'), (q) => q('SELECT app.reject_worker_proposal_once($1, $2, $3, true)', [randomUUID(), refused.proposal, 'Inconnu']));
    const [gone, stays] = [await accept(left.proposal), await accept(here.proposal)];
    await admin('UPDATE employees SET left_on = app.today() - 500, hired_on = app.today() - 900 WHERE id = $1', [gone]);
    await admin("UPDATE employees SET worker_kind = 'permanent' WHERE id = $1", [stays]);
    const paper = await newDoc(C.as('owner'), await systemFolder('ventes', C.co)); // an ordinary document, locked in the bin
    await t.asUser(C.as('owner'), (q) => q('SELECT app.drive_trash_document($1)', [paper.doc]));
    await admin('UPDATE drive_documents SET locked = true WHERE id = $1', [paper.doc]);
    expect((await admin<{ locked: boolean }>('SELECT locked FROM drive_documents WHERE id = ANY($1::uuid[])', [[refused.doc, left.doc, here.doc, paper.doc]])).map((d) => d.locked)).toEqual([true, true, true, true]);
    const mine = async (at: Date) => (await purge(false, at)).filter((r) => r.company_id === C.co.companyId && r.document_id).map((r) => [r.reason, r.document_id]).sort();
    expect(await mine(later(29 * DAY))).toEqual([['left_worker', left.doc]]);
    expect(await mine(later(31 * DAY))).toEqual([['refused_id', refused.doc]]);
    expect(await mine(later(400 * DAY))).toEqual([]);
    const versions = (doc: string) => count('SELECT count(*)::int AS n FROM drive_document_versions WHERE document_id = $1', [doc]);
    expect([await versions(refused.doc), await versions(left.doc), await versions(here.doc), await versions(paper.doc)]).toEqual([0, 0, 1, 1]);
  });

  it('a company setting moves the window (bin 60 days)', async () => {
    const co = await seedCompany(t, `Bin60 ${randomUUID().slice(0, 6)}`);
    await t.asUser(as('owner', co), (q) => q(`SELECT app.set_drive_retention('{"bin_days": 60}'::jsonb)`));
    const { doc } = await newDoc(as('ventes', co), await systemFolder('ventes', co));
    await t.asUser(as('owner', co), (q) => q('SELECT app.drive_trash_document($1)', [doc]));
    expect((await purge(true, later(31 * DAY))).some((r) => r.document_id === doc)).toBe(false);
    expect((await purge(true, later(61 * DAY))).some((r) => r.document_id === doc)).toBe(true);
  });

  it('unattached uploads: after 24 h (Ali); a file used by a version is never one', async () => {
    const co = await seedCompany(t, `Up ${randomUUID().slice(0, 6)}`);
    const loose = await driveFile(as('ventes', co), 700);
    const used = await newDoc(as('ventes', co), await systemFolder('ventes', co));
    const bytes = await usage(co);
    expect((await purge(true, later(23 * 3_600_000))).filter((r) => r.company_id === co.companyId)).toEqual([]);
    const rows = (await purge(false, later(25 * 3_600_000))).filter((r) => r.company_id === co.companyId);
    expect(rows).toEqual([{ company_id: co.companyId, reason: 'unattached', document_id: null, file_id: loose, bytes: 700 }]);
    expect(await count('SELECT count(*)::int AS n FROM files WHERE id = $1', [loose])).toBe(0);
    expect(await count('SELECT count(*)::int AS n FROM files WHERE id = $1', [used.file])).toBe(1);
    expect(await usage(co)).toBe(bytes - 700);
    expect(await count(`SELECT count(*)::int AS n FROM drive_events WHERE company_id = $1 AND action = 'purge' AND detail ->> 'file_id' = $2`, [co.companyId, loose])).toBe(1);
  });

  it('refused proposal: ID (tombstone, the proposal still points to it) and face, 30 days after the refusal', async () => {
    const co = await seedCompany(t, `Refus ${randomUUID().slice(0, 6)}`);
    const site = await one<string>(as('admin', co), `SELECT app.create_chantier_once($1, NULL, $2, NULL, '{}'::jsonb, 'suivi', ARRAY['Gros œuvre'])::text AS v`, [
      randomUUID(),
      'Villa',
    ]);
    const face = await photo(as('chef_chantier', co));
    const { doc, file } = await newDoc(as('rh', co), await systemFolder('rh', co), 'CIN Refusé', 2000);
    const prop = (
      await admin<{ id: string }>(
        `INSERT INTO worker_proposals (company_id, project_id, display_name, face_photo_path, id_document_id, proposed_by, client_event_id)
         VALUES ($1, $2, 'Refusé', $3, $4, $5, gen_random_uuid()) RETURNING id::text`,
        [co.companyId, site, `file:${face}`, doc, co.userIds.chef_chantier],
      )
    )[0]!.id;
    await t.asUser(as('admin', co), (q) => q('SELECT app.reject_worker_proposal($1, $2)', [prop, 'Inconnu']));
    expect(await count('SELECT count(*)::int AS n FROM drive_documents WHERE id = $1 AND trashed_at IS NOT NULL', [doc])).toBe(1);
    expect((await purge(true, later(29 * DAY))).filter((r) => r.company_id === co.companyId)).toEqual([]);
    const rows = (await purge(false, later(31 * DAY))).filter((r) => r.company_id === co.companyId);
    expect(rows).toEqual([
      { company_id: co.companyId, reason: 'refused_id', document_id: doc, file_id: file, bytes: 2000 },
      { company_id: co.companyId, reason: 'refused_face', document_id: null, file_id: face, bytes: 500 },
    ]);
    // The proposal stays (trail); its document is a hidden tombstone; both files are gone.
    expect(await count('SELECT count(*)::int AS n FROM worker_proposals WHERE id = $1', [prop])).toBe(1);
    expect(await admin('SELECT purged_at IS NOT NULL AS p, trashed_at IS NOT NULL AS t FROM drive_documents WHERE id = $1', [doc])).toEqual([{ p: true, t: true }]);
    expect(await t.asUser(as('owner', co), (q) => q('SELECT 1 FROM drive_documents WHERE id = $1', [doc]))).toEqual([]);
    expect(await canRead(as('owner', co), doc)).toBe(false);
    expect(await count('SELECT count(*)::int AS n FROM files WHERE id = ANY($1::uuid[])', [[file, face]])).toBe(0);
    expect(await count('SELECT count(*)::int AS n FROM drive_purge_queue WHERE company_id = $1', [co.companyId])).toBe(2);
    expect(await count(`SELECT count(*)::int AS n FROM drive_events WHERE company_id = $1 AND action = 'purge'`, [co.companyId])).toBe(2);
    await expect(t.asUser(as('owner', co), (q) => q('SELECT app.drive_restore_document($1)', [doc]))).rejects.toThrow(/not_found/);
    expect((await purge(false, later(40 * DAY))).filter((r) => r.company_id === co.companyId)).toEqual([]);
  });

  it('worker who left: 12 months after left_on; day labourer with no validated day for 12 months; others kept', async () => {
    const co = await seedCompany(t, `Left ${randomUUID().slice(0, 6)}`);
    const rh = await systemFolder('rh', co);
    const today = (await admin<{ d: string }>('SELECT app.today()::text AS d'))[0]!.d;
    const monthsAgo = (n: number) => {
      const d = new Date(`${today}T00:00:00Z`);
      d.setUTCMonth(d.getUTCMonth() - n);
      return d.toISOString().slice(0, 10);
    };
    const worker = async (name: string, extra: object) => {
      const { doc, file } = await newDoc(as('rh', co), rh, `CIN ${name}`, 900, 'cin');
      const emp = await saveEmployee(as('rh', co), { display_name: name, face_photo_path: `file:${randomUUID()}`, id_number: `ID${randomUUID().slice(0, 6).toUpperCase().replace(/[^A-Z0-9]/g, '0')}`, id_document_id: doc, ...extra });
      return { emp, doc, file };
    };
    const gone = await worker('Parti', { left_on: monthsAgo(13) });
    const recent = await worker('Récent', { left_on: monthsAgo(11) });
    const journalier = await worker('Journalier', { worker_kind: 'journalier' });
    const permanent = await worker('Permanent', {});
    const deactivated = await worker('Désactivé', { active: false });

    const now = (await purge(false, new Date())).filter((r) => r.company_id === co.companyId);
    expect(now).toEqual([{ company_id: co.companyId, reason: 'left_worker', document_id: gone.doc, file_id: gone.file, bytes: 900 }]);
    const e = (await admin<{ d: string | null; id_number: string; display_name: string }>('SELECT id_document_id::text AS d, id_number, display_name FROM employees WHERE id = $1', [gone.emp]))[0]!;
    expect(e.d).toBeNull();
    expect(e.display_name).toBe('Parti'); // name and CIN stay
    expect(e.id_number).toMatch(/^ID/);
    expect(await count('SELECT count(*)::int AS n FROM drive_documents WHERE id = $1', [gone.doc])).toBe(0);

    // 13 months on: the day labourer (no validated day) goes, the permanent one and the recent leaver's
    // turn come by their own rule.
    const later13 = (await purge(true, later(400 * DAY))).filter((r) => r.company_id === co.companyId).map((r) => r.document_id);
    expect(later13).toContain(journalier.doc);
    expect(later13).toContain(recent.doc);
    expect(later13).not.toContain(permanent.doc);
    // A permanent employee merely deactivated (no left_on) keeps the photo (security review).
    expect(later13).not.toContain(deactivated.doc);
  });
});

describe('0101 accounting and legal papers are kept (security review)', () => {
  let c: InvoicingCo;
  let folder = '';
  const trash = (ctx: UserCtx, d: string) => t.asUser(ctx, (q) => q('SELECT app.drive_trash_document($1)', [d]));
  const linkedDoc = async (ctx: UserCtx, type: string, id: string, name: string) => {
    const file = await driveFile(ctx);
    return one<string>(ctx, 'SELECT app.drive_create_document_once($1, $2, $3, $4, $5, $6, NULL, NULL, NULL)::text AS v', [randomUUID(), folder, name, file, type, id]);
  };
  const keep = (type: string, id: string) =>
    admin<{ k: boolean }>('SELECT app._drive_doc_keep($1, $2::app.chatter_record_type, $3) AS k', [c.co.companyId, type, id]).then((r) => r[0]!.k);

  beforeAll(async () => {
    c = await seedInvoicing(t, `Compta ${randomUUID().slice(0, 6)}`);
    folder = await systemFolder('ventes', c.co);
  });

  it('the rule: payment / tender / guarantee / contract / décompte always; invoice once not draft; expense unless rejected; others by status', async () => {
    for (const ty of ['payment', 'tender', 'guarantee', 'public_contract', 'decompte']) expect(await keep(ty, randomUUID())).toBe(true);
    for (const ty of ['invoice', 'supplier_invoice', 'receipt', 'delivery_note', 'purchase_order', 'expense', 'customer', 'project']) {
      expect(await keep(ty, randomUUID())).toBe(false);
    }
    const inv = await createInvoice(t, c.as('office'), c.p.customer, [serviceLine(1500)]);
    expect(await keep('invoice', inv)).toBe(false);
    await approveInvoiceText(t, c, inv);
    await postInvoice(t, c.as('office'), inv);
    expect(await keep('invoice', inv)).toBe(true);
    const exp = await one<string>(c.as('owner'), `SELECT app.propose_expense($1, 'test/ticket.jpg', NULL, '{"total_centimes": 24000}'::jsonb)::text AS v`, [randomUUID()]);
    expect(await keep('expense', exp)).toBe(true);
    // A sales order (open or closed: confirmed) is kept like a purchase order; a quote is not.
    expect(await keep('sales_order', randomUUID())).toBe(false);
    const quote = await one<string>(c.as('owner'), 'SELECT app.create_quote($1, $2::jsonb)::text AS v', [c.p.customer, JSON.stringify([serviceLine(1000)])]);
    expect(await keep('quote', quote)).toBe(false);
    const order = await one<string>(c.as('owner'), 'SELECT app.create_sales_order($1, $2::jsonb)::text AS v', [c.p.customer, JSON.stringify([serviceLine(1000)])]);
    expect(await keep('sales_order', order)).toBe(true);
  });

  it('refusing a worker proposal whose ID document is linked to a kept record: refused, the document stays out of the bin', async () => {
    const site = await one<string>(c.as('admin'), `SELECT app.create_chantier_once($1, NULL, $2, NULL, '{}'::jsonb, 'suivi', ARRAY['Gros œuvre'])::text AS v`, [
      randomUUID(),
      'Villa Compta',
    ]);
    const { doc } = await newDoc(c.as('rh'), await systemFolder('rh', c.co), 'CIN Lié');
    const prop = (
      await admin<{ id: string }>(
        `INSERT INTO worker_proposals (company_id, project_id, display_name, face_photo_path, id_document_id, proposed_by, client_event_id)
         VALUES ($1, $2, 'Lié', $3, $4, $5, gen_random_uuid()) RETURNING id::text`,
        [c.co.companyId, site, `file:${randomUUID()}`, doc, c.co.userIds.chef_chantier],
      )
    )[0]!.id;
    // Linked since to a payment (kept whatever its state).
    await admin(`UPDATE drive_documents SET linked_type = 'payment', linked_id = gen_random_uuid() WHERE id = $1`, [doc]);
    await t.asUser(c.as('admin'), (q) => q('SELECT app.reject_worker_proposal($1, $2)', [prop, 'Inconnu']));
    expect(await admin('SELECT status FROM worker_proposals WHERE id = $1', [prop])).toEqual([{ status: 'refuse' }]);
    expect(await admin('SELECT trashed_at IS NULL AS live FROM drive_documents WHERE id = $1', [doc])).toEqual([{ live: true }]);
    expect(await count(`SELECT count(*)::int AS n FROM drive_events WHERE document_id = $1 AND action = 'trash'`, [doc])).toBe(0);
    // And the purge leaves it (refused_id never touches a kept document).
    expect((await purge(true, new Date(Date.now() + 31 * DAY))).some((r) => r.document_id === doc)).toBe(false);
  });

  it('a document of a kept record cannot go to the bin, be unlinked or re-linked (document_linked)', async () => {
    const inv = await createInvoice(t, c.as('office'), c.p.customer, [serviceLine(1600)]);
    await approveInvoiceText(t, c, inv);
    await postInvoice(t, c.as('office'), inv);
    const exp = await one<string>(c.as('owner'), `SELECT app.propose_expense($1, 'test/ticket.jpg', NULL, '{"total_centimes": 1000}'::jsonb)::text AS v`, [randomUUID()]);
    const dInv = await linkedDoc(c.as('owner'), 'invoice', inv, 'Facture');
    const dExp = await linkedDoc(c.as('owner'), 'expense', exp, 'Ticket');
    for (const d of [dInv, dExp]) await expect(trash(c.as('owner'), d)).rejects.toThrow(/document_linked/);
    await expect(t.asUser(c.as('owner'), (q) => q('SELECT app.drive_unlink_document($1)', [dInv]))).rejects.toThrow(/document_linked/);
    await expect(t.asUser(c.as('owner'), (q) => q(`SELECT app.drive_link_document($1, 'customer', $2)`, [dExp, c.p.customer]))).rejects.toThrow(/document_linked/);
    // A link to a guarantee (any state) is kept too, even set by hand.
    const dG = (await newDoc(c.as('owner'), folder, 'Caution')).doc;
    await admin(`UPDATE drive_documents SET linked_type = 'guarantee', linked_id = gen_random_uuid() WHERE id = $1`, [dG]);
    // (The record is unknown, so no user even sees the document; the guard holds for any writer.)
    await expect(
      admin(`UPDATE drive_documents SET trashed_at = now(), trashed_by = $2 WHERE id = $1`, [dG, c.co.userIds.owner]),
    ).rejects.toThrow(/document_linked/);
  });

  it('put in the bin while the invoice was a draft, posted since: never purged; a draft that stays draft is', async () => {
    const later = await createInvoice(t, c.as('office'), c.p.customer, [serviceLine(1700)]);
    const stays = await createInvoice(t, c.as('office'), c.p.customer, [serviceLine(1800)]);
    const dLater = await linkedDoc(c.as('owner'), 'invoice', later, 'Brouillon puis validée');
    const dStays = await linkedDoc(c.as('owner'), 'invoice', stays, 'Brouillon');
    await trash(c.as('owner'), dLater);
    await trash(c.as('owner'), dStays);
    await approveInvoiceText(t, c, later);
    await postInvoice(t, c.as('office'), later);
    const rows = (await purge(false, new Date(Date.now() + 31 * DAY))).filter((r) => r.company_id === c.co.companyId);
    expect(rows.map((r) => r.document_id)).toEqual([dStays]);
    expect(await count('SELECT count(*)::int AS n FROM drive_document_versions WHERE document_id = $1', [dLater])).toBe(1);
    expect(await count('SELECT count(*)::int AS n FROM drive_documents WHERE id = $1 AND purged_at IS NULL', [dLater])).toBe(1);
    // Restore still works for it (out of the bin is always allowed).
    await t.asUser(c.as('owner'), (q) => q('SELECT app.drive_restore_document($1)', [dLater]));
  });
});
