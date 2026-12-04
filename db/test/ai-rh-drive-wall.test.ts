// 1135 (Issue #183): no RH Drive row or metadata reaches any AI model. The voice assistant and the text chat run
// their tools on the person's own web session (no connector device) with app.ai_channel = '1'; an Owner or RH user
// talking to Mosaid must see nothing of RH, exactly like a connector (#156, 0903 / 0950):
//   - a CIN filed under RH, an RH sub-folder named after the worker, its folder rule;
//   - a CIN filed OUTSIDE RH but linked to the employee record (the record rule let it through);
//   - the RH folders through the Owner's drive.manage branch, and the Drive log (names in its detail);
//   - a tag category set on the RH sub-folder and its tags.
// The scan reads every public table named drive_* (a new Drive table is covered without editing this test) and
// the drive files, as owner / admin / rh with the marker, and fails on any RH id or worker name in any row.
// Controls: the same people without the marker still see RH (web unchanged); a non-RH document still shows to AI.
import { createHash, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedCompany, type Role, type SeededCompany } from '../src/seed.js';
import { createTestDb, type TestDb, type UserCtx } from '../src/testing.js';

let t: TestDb;
let A: SeededCompany;
let connector = '';
const WORKER = 'Benali';
const ROLES = ['owner', 'admin', 'rh'] as const satisfies readonly Role[];

const sha = (s: string) => createHash('sha256').update(s).digest('hex');
const web = (role: Role): UserCtx => ({ userId: A.userIds[role], companyId: A.companyId, deviceId: A.deviceId });
async function one<T>(ctx: UserCtx, sql: string, params: unknown[] = []): Promise<T> {
  return (await t.asUser(ctx, (q) => q<{ v: T }>(sql, params)))[0]!.v;
}
const systemFolder = async (key: string) =>
  (await t.asAdmin((q) => q<{ id: string }>('SELECT id::text AS id FROM drive_folders WHERE company_id = $1 AND system_key = $2', [A.companyId, key])))[0]!.id;
async function newDoc(ctx: UserCtx, folder: string, name: string, docType: string | null, link: [string, string] | null = null) {
  const file = randomUUID();
  const key = await one<string>(ctx, 'SELECT key_id::text AS v FROM app.drive_upload_key(gen_random_uuid(), $1)', [`k1:${'A'.repeat(80)}`]);
  await one(ctx, `SELECT app.register_file($1, 'drive', 'image/jpeg', 1000, $2, 'aesgcm-v1', $3)::text AS v`, [file, sha(file), key]);
  const id = await one<string>(ctx, 'SELECT app.drive_create_document_once($1, $2, $3, $4, $5, $6, $7, NULL, NULL)::text AS v',
    [randomUUID(), folder, name, file, link?.[0] ?? null, link?.[1] ?? null, docType]);
  return { id, file };
}

/** Every row of every public drive_* table and of the drive files the session can read, as one JSON text. */
async function everything(ctx: UserCtx, aiMarker: boolean): Promise<{ tables: string[]; text: string }> {
  return t.asUser(ctx, async (q) => {
    if (aiMarker) await q("SET LOCAL app.ai_channel = '1'");
    const tables = (await q<{ name: string }>(
      `SELECT c.relname AS name FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p', 'v') AND c.relname LIKE 'drive\\_%'
          AND has_table_privilege('app_user', c.oid, 'SELECT') ORDER BY 1`)).map((r) => r.name);
    const parts: string[] = [];
    for (const name of tables) {
      const rows = await q<{ j: string | null }>(`SELECT json_agg(x)::text AS j FROM public.${name} x`);
      parts.push(`${name}:${rows[0]?.j ?? ''}`);
    }
    const files = await q<{ j: string | null }>(`SELECT json_agg(f.id)::text AS j FROM public.files f WHERE f.kind = 'drive'`);
    parts.push(`files:${files[0]?.j ?? ''}`);
    return { tables, text: parts.join('\n') };
  });
}

let rh = '';
let sub = '';
let employee = '';
let marks: string[] = [];
let control = '';

beforeAll(async () => {
  t = await createTestDb();
  A = await seedCompany(t, 'RH AI Wall');
  await t.asAdmin(async (q) => {
    employee = (await q<{ id: string }>(
      `INSERT INTO employees (company_id, display_name, face_photo_path, hourly_cost_centimes) VALUES ($1, $2, 'test', 0) RETURNING id::text AS id`,
      [A.companyId, `Ahmed ${WORKER}`]))[0]!.id;
    connector = (await q<{ id: string }>(
      `INSERT INTO enrolled_devices (company_id, label, user_id, enrolled_by, kind) VALUES ($1, 'Claude — x', $2, $2, 'connector') RETURNING id::text AS id`,
      [A.companyId, A.userIds.owner]))[0]!.id;
  });
  rh = await systemFolder('rh');
  sub = await one<string>(web('owner'), `SELECT app.drive_save_folder_once($1, NULL, $2, $3, '', 0)::text AS v`, [randomUUID(), rh, `Dossier Ahmed ${WORKER}`]);
  await t.asUser(web('owner'), (q) => q('SELECT app.drive_set_folder_access($1, $2::jsonb)',
    [sub, JSON.stringify([{ role_id: A.roleIds.rh, level: 'write' }, { role_id: A.roleIds.admin, level: 'write' }])]));
  // A tag category set on the RH sub-folder, and one of its tags (names of the worker's papers).
  const category = await one<string>(web('owner'), 'SELECT app.drive_save_tag_category(NULL, $1, $2, 0)::text AS v', [`Pièces ${WORKER}`, sub]);
  await one(web('owner'), 'SELECT app.drive_save_tag(NULL, $1, $2, 0, 0)::text AS v', [category, `Recto ${WORKER}`]);
  const cin = await newDoc(web('rh'), sub, `CIN Ahmed ${WORKER}`, 'cin');
  // Filed outside RH, linked to the employee record: the record rule (employees.view) let it through.
  const copy = await newDoc(web('owner'), await systemFolder('ventes'), `Copie CIN ${WORKER}`, 'cin', ['employee', employee]);
  control = (await newDoc(web('owner'), await systemFolder('ventes'), 'Devis signé Client 1', null)).id;
  await one(web('owner'), 'SELECT app.drive_rename_document($1, $2)::text AS v', [cin.id, `CIN Ahmed ${WORKER} recto`]);
  marks = [WORKER, rh, sub, employee, cin.id, cin.file, copy.id, copy.file];
}, 240_000);

afterAll(async () => {
  await t?.db.close();
});

const leaks = (text: string) => marks.filter((m) => text.includes(m));

describe('#183 RH Drive never reaches the voice assistant or the text chat', () => {
  it('owner / admin / rh on their own session with the AI marker: no RH id, worker name or file in any Drive table', async () => {
    for (const role of ROLES) {
      const { tables, text } = await everything(web(role), true);
      expect(tables).toEqual(expect.arrayContaining(['drive_documents', 'drive_document_versions', 'drive_events', 'drive_folder_access', 'drive_folders']));
      expect([role, leaks(text)]).toEqual([role, []]);
      expect([role, text.includes(control)]).toEqual([role, true]);
    }
  });

  it('the record rule no longer opens an employee-linked document to AI, in any folder; the web keeps it', async () => {
    const [, , , , , , copy] = marks;
    for (const role of ROLES) {
      const seen = await t.asUser(web(role), async (q) => {
        await q("SET LOCAL app.ai_channel = '1'");
        return q<{ n: number; can: boolean }>('SELECT (SELECT count(*)::int FROM drive_documents WHERE id = $1) AS n, app.drive_can_read($1) AS can', [copy]);
      });
      expect([role, seen]).toEqual([role, [{ n: 0, can: false }]]);
    }
    expect(await one<boolean>(web('owner'), 'SELECT app.drive_can_read($1) AS v', [copy])).toBe(true);
  });

  it('the same owner through a connector device: nothing of RH either (unchanged #156 wall)', async () => {
    const { text } = await everything({ ...web('owner'), deviceId: connector }, false);
    expect(leaks(text)).toEqual([]);
  });

  it('control: without the marker the owner still sees every RH row on the web (folders, documents, rule, log)', async () => {
    const { text } = await everything(web('owner'), false);
    expect(leaks(text).sort()).toEqual([...marks].sort());
  });
});


it('requires an identity type for a new document upload in the dedicated RH folder', async () => {
  const owner = web('owner');
  const identity = await one<string>(owner, `SELECT app.drive_save_folder_once($1, NULL, $2, $3, '', 0)::text AS v`,
    [randomUUID(), rh, "Pièces d'identité"]);
  const nested = await one<string>(owner, `SELECT app.drive_save_folder_once($1, NULL, $2, $3, '', 0)::text AS v`,
    [randomUUID(), identity, 'Pièces trouvées']);
  await expect(newDoc(owner, nested, 'Pièce fictive sans type', null)).rejects.toThrow('identity_document_type_required');
  await expect(newDoc(owner, identity, 'Pièce fictive mal classée', 'contrat')).rejects.toThrow('identity_document_type_required');
  const valid = await newDoc(owner, nested, 'Pièce fictive typée', 'carte_sejour');
  const ordinary = await newDoc(owner, sub, 'Document RH ordinaire fictif', null);
  expect(await one(owner, 'SELECT doc_type AS v FROM drive_documents WHERE id = $1', [valid.id])).toBe('carte_sejour');
  expect(await one(owner, 'SELECT doc_type AS v FROM drive_documents WHERE id = $1', [ordinary.id])).toBeNull();
  await expect(one(owner, 'SELECT app.drive_set_document_details($1, NULL, NULL, NULL) AS v', [valid.id]))
    .rejects.toThrow('identity_document_type_required');
  await expect(one(owner, 'SELECT app.drive_move_document($1, $2) AS v', [ordinary.id, nested]))
    .rejects.toThrow('identity_document_type_required');
  await expect(one(owner, 'SELECT app.save_employee($1::jsonb)::text AS v',
    [JSON.stringify({ id: employee, id_document_id: ordinary.id })])).rejects.toThrow('identity_document_type_required');
  expect(await one(owner, 'SELECT app.save_employee($1::jsonb)::text AS v',
    [JSON.stringify({ id: employee, id_document_id: valid.id })])).toBe(employee);
});
