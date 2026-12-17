// 1562. Real Drive writes in isolated TEST companies and independent role contexts.
import { createHash, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { seedCompany, type Role, type SeededCompany } from '../src/seed.js';
import { createTestDb, type TestDb, type UserCtx } from '../src/testing.js';

let t: TestDb;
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

beforeAll(async () => {
  t = await createTestDb();
  A = await seedCompany(t, 'TEST workflow A');
  B = await seedCompany(t, 'TEST workflow B');
});
afterAll(async () => { await t?.db.close(); });

const tag = async (folder: string | null, ctx = as('owner')) => {
  const cat = await one<string>(ctx, 'SELECT app.drive_save_tag_category(NULL, $1, $2, 0)::text AS v', [randomUUID(), folder]);
  return one<string>(ctx, "SELECT app.drive_save_tag(NULL, $1, 'TEST', 3, 0)::text AS v", [cat]);
};
type Rule = { folder: string; destination?: string; tagId?: string; label?: string; id?: string; revision?: number; enabled?: boolean };
const save = (a: Rule, event = randomUUID(), ctx = as('owner')) => one<string>(ctx,
  'SELECT app.drive_save_workspace_action_once($1,$2,$3,$4,$5,$6,$7,$8)::text AS v',
  [event, a.folder, a.id ?? null, a.revision ?? 0, a.label ?? 'Classer', a.destination ?? null, a.tagId ?? null, a.enabled ?? true],
);
const run = (doc: string, action: string, revision = 1, event = randomUUID(), ctx = as('owner')) =>
  one<string>(ctx, 'SELECT app.drive_run_workspace_action_once($1,$2,$3,$4)::text AS v', [event, doc, action, revision]);
const list = (folder: string, config = false, ctx = as('owner')) =>
  one<{ id: string; enabled: boolean; revision: number }[]>(ctx, 'SELECT app.drive_workspace_actions($1,$2) AS v', [folder, config]);
const state = (doc: string) => one<{ folder: string; tags: string[] }>(as('owner'),
  `SELECT json_build_object('folder', d.folder_id, 'tags', ARRAY(
     SELECT tag_id FROM public.drive_document_tags WHERE document_id = d.id ORDER BY tag_id
   )) AS v FROM public.drive_documents d WHERE id = $1`, [doc]);

it('moves and tags once with the operator’s rights, retaining earlier tags and the same document', async () => {
  const folder = await newFolder('Entrée');
  const destination = await newFolder('Sortie');
  const doc = await newDoc(as('owner'), folder);
  const before = await tag(null);
  const after = await tag(destination);
  await one(as('owner'), 'SELECT app.drive_set_document_tags($1,$2::uuid[]) AS v', [doc, [before]]);
  const rule = { folder, destination, tagId: after };
  const event = randomUUID();
  const id = await save(rule, event);
  expect(await save(rule, event)).toBe(id);
  await expect(save({ ...rule, label: 'Autre' }, event)).rejects.toThrow(/invalid_event/);
  await expect(save({ ...rule, label: 'CLASSER' })).rejects.toThrow(/code_taken/);
  expect(await list(folder, false, as('ventes'))).toMatchObject([{ id, destinationId: destination, tagId: after, revision: 1 }]);
  const once = randomUUID();
  expect(await run(doc, id, 1, once, as('ventes'))).toBe(doc);
  expect(await run(doc, id, 1, once, as('ventes'))).toBe(doc);
  expect(await state(doc)).toEqual({ folder: destination, tags: [before, after].sort() });
  await expect(run(doc, id)).rejects.toThrow(/not_found/);
});

it('applies a tag in place, rejects stale saves and runs, hides disabled rules and keeps manager history', async () => {
  const folder = await newFolder('Étiquetage');
  const doc = await newDoc(as('owner'), folder);
  const tagId = await tag(folder);
  const id = await save({ folder, tagId });
  await run(doc, id);
  expect(await state(doc)).toEqual({ folder, tags: [tagId] });
  const edit = { folder, tagId, id, revision: 1, enabled: false };
  await save(edit);
  expect(await list(folder)).toEqual([]);
  expect(await list(folder, true)).toMatchObject([{ id, enabled: false, revision: 2 }]);
  await expect(save(edit)).rejects.toThrow(/value_changed/);
  await expect(run(doc, id, 1)).rejects.toThrow(/value_changed/);
  await expect(run(doc, id, 2)).rejects.toThrow(/value_changed/);
  await save({ ...edit, revision: 2, label: 'Validé', enabled: true });
  expect(await list(folder)).toMatchObject([{ id, label: 'Validé', revision: 3 }]);
  const history = await t.asAdmin(q => q(
    "SELECT user_id FROM public.audit_log WHERE table_name='drive_workspace_actions' AND company_id=$1 AND row_id=$2",
    [A.companyId, id],
  ));
  expect(history).toEqual(Array(3).fill({ user_id: A.userIds.owner }));
});

it('rejects cross-company or unrelated tags, inaccessible folders and non-managers', async () => {
  const folder = await newFolder('TEST contrôle');
  const destination = await newFolder('TEST confidentiel');
  const foreign = await newFolder('TEST autre société', null, B);
  const doc = await newDoc(as('owner'), folder);
  const rule = { folder, destination };
  await expect(save({ folder })).rejects.toThrow(/invalid_event/);
  await expect(save({ folder, destination: folder })).rejects.toThrow(/invalid_event/);
  await expect(save({ folder, destination: foreign })).rejects.toThrow(/not_found/);
  await expect(save({ folder, tagId: await tag(null, as('owner', B)) })).rejects.toThrow(/not_found/);
  await expect(save({ ...rule, tagId: await tag(folder) })).rejects.toThrow(/not_found/);
  await expect(save(rule, randomUUID(), as('ventes'))).rejects.toThrow(/forbidden_role/);
  await expect(list(folder, true, as('ventes'))).rejects.toThrow(/forbidden_role/);
  const id = await save(rule);
  await expect(list(folder, false, as('owner', B))).rejects.toThrow(/not_found/);
  await expect(run(doc, id, 1, randomUUID(), as('owner', B))).rejects.toThrow(/not_found/);
  await setAccess(destination, [{ role: 'ventes', level: 'read' }]);
  expect(await list(folder, false, as('ventes'))).toEqual([]);
  await expect(run(doc, id, 1, randomUUID(), as('ventes'))).rejects.toThrow(/forbidden_role/);
  expect(await state(doc)).toEqual({ folder, tags: [] });
  await setAccess(destination, [{ role: 'ventes', level: 'write' }]);
  await run(doc, id, 1, randomUUID(), as('ventes'));
  expect(await state(doc)).toEqual({ folder: destination, tags: [] });
});

it('hides manual buttons and denies save and run on an AI channel using the same owner seat', async () => {
  const folder = await newFolder('TEST manual source');
  const destination = await newFolder('TEST manual target');
  const doc = await newDoc(as('owner'), folder);
  const id = await save({ folder, destination });
  const viaAi = (sql: string, args: unknown[]) => t.asUser(as('owner'), async q => {
    await q("SET LOCAL app.ai_channel = '1'");
    return q(sql, args);
  });
  expect(await list(folder)).toMatchObject([{ id }]);
  for (const config of [true, false]) {
    expect(await viaAi('SELECT app.drive_workspace_actions($1,$2) AS buttons', [folder, config]))
      .toEqual([{ buttons: [] }]);
  }
  await expect(viaAi('SELECT app.drive_save_workspace_action_once($1,$2,NULL,0,$3,$4,NULL,true)',
    [randomUUID(), folder, 'TEST hidden', destination])).rejects.toThrow(/forbidden_role/);
  await expect(viaAi('SELECT app.drive_run_workspace_action_once($1,$2,$3,1)',
    [randomUUID(), doc, id])).rejects.toThrow(/forbidden_role/);
  expect(await state(doc)).toEqual({ folder, tags: [] });
  expect(await list(folder, true)).toMatchObject([{ id, revision: 1 }]);
  await run(doc, id);
  expect(await state(doc)).toEqual({ folder: destination, tags: [] });
});

it('rejects locked documents and archived destinations even when the operator has a stale button', async () => {
  const folder = await newFolder('TEST source');
  const destination = await newFolder('TEST archive');
  const doc = await newDoc(as('owner'), folder);
  const id = await save({ folder, destination });
  const lock = (locked: boolean) => one(as('owner'), 'SELECT app.drive_lock_document($1,$2) AS v', [doc, locked]);
  await lock(true);
  await expect(run(doc, id)).rejects.toThrow(/invalid_transition/);
  await lock(false);
  await one(as('owner'), 'SELECT app.drive_archive_folder($1,true) AS v', [destination]);
  expect(await list(folder)).toEqual([]);
  await expect(run(doc, id)).rejects.toThrow(/invalid_transition/);
  expect(await state(doc)).toEqual({ folder, tags: [] });
});
