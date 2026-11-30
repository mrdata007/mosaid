// 0903 (Issue #156): the RH Drive wall through an AI connector.
//   - through a connector device, the RH tree (root and every sub-folder) is 'none' for every role,
//     with or without an explicit Owner folder rule on RH: no folder row, no document row, no version,
//     drive_can_read false;
//   - the same people on their own phone / browser session keep 0101 + Ali decision 16: an explicit
//     Owner rule on RH decides (RH-entitled roles still read and write it);
//   - other folders through a connector are unchanged (a rule still decides, as on the web).
import { createHash, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedCompany, type Role, type SeededCompany } from '../src/seed.js';
import { createTestDb, type TestDb, type UserCtx } from '../src/testing.js';

let t: TestDb;
let A: SeededCompany;
const connector: Partial<Record<Role, string>> = {};
const VIA = ['owner', 'admin', 'rh', 'finance', 'ventes'] as const;

const sha = (s: string) => createHash('sha256').update(s).digest('hex');
const web = (role: Role): UserCtx => ({ userId: A.userIds[role], companyId: A.companyId, deviceId: A.deviceId });
const ai = (role: Role): UserCtx => ({ userId: A.userIds[role], companyId: A.companyId, deviceId: connector[role]! });
async function one<T>(ctx: UserCtx, sql: string, params: unknown[] = []): Promise<T> {
  return (await t.asUser(ctx, (q) => q<{ v: T }>(sql, params)))[0]!.v;
}
const systemFolder = async (key: string) =>
  (await t.asAdmin((q) => q<{ id: string }>('SELECT id::text AS id FROM drive_folders WHERE company_id = $1 AND system_key = $2', [A.companyId, key])))[0]!.id;
const subFolder = (parent: string) =>
  one<string>(web('owner'), `SELECT app.drive_save_folder_once($1, NULL, $2, $3, '', 0)::text AS v`, [randomUUID(), parent, `F ${randomUUID().slice(0, 8)}`]);
async function newDoc(ctx: UserCtx, folder: string, name: string, docType: string | null = null): Promise<string> {
  const file = randomUUID();
  const key = await one<string>(ctx, 'SELECT key_id::text AS v FROM app.drive_upload_key(gen_random_uuid(), $1)', [`k1:${'A'.repeat(80)}`]);
  await one(ctx, `SELECT app.register_file($1, 'drive', 'image/jpeg', 1000, $2, 'aesgcm-v1', $3)::text AS v`, [file, sha(file), key]);
  return one<string>(ctx, 'SELECT app.drive_create_document_once($1, $2, $3, $4, NULL, NULL, $5, NULL, NULL)::text AS v', [randomUUID(), folder, name, file, docType]);
}
const level = (ctx: UserCtx, folder: string) => one<string>(ctx, 'SELECT app.drive_level($1) AS v', [folder]);
const canRead = (ctx: UserCtx, doc: string) => one<boolean>(ctx, 'SELECT app.drive_can_read($1) AS v', [doc]);
const seesDoc = async (ctx: UserCtx, doc: string) =>
  (await one<number>(ctx, 'SELECT count(*)::int AS v FROM drive_documents WHERE id = $1', [doc])) +
  (await one<number>(ctx, 'SELECT count(*)::int AS v FROM drive_document_versions WHERE document_id = $1', [doc]));
const seesFolder = (ctx: UserCtx, folder: string) => one<number>(ctx, 'SELECT count(*)::int AS v FROM drive_folders WHERE id = $1', [folder]);
const setRule = (folder: string, rules: { role: Role; level: string }[]) =>
  t.asUser(web('owner'), (q) =>
    q('SELECT app.drive_set_folder_access($1, $2::jsonb)', [folder, JSON.stringify(rules.map((r) => ({ role_id: A.roleIds[r.role], level: r.level })))]),
  );

let rh = '';
let sub = '';
let cin = '';
let contract = '';

beforeAll(async () => {
  t = await createTestDb();
  A = await seedCompany(t, 'RH Wall A');
  await t.asAdmin(async (q) => {
    for (const role of VIA) {
      const d = await q<{ id: string }>(
        `INSERT INTO enrolled_devices (company_id, label, user_id, enrolled_by, kind) VALUES ($1, 'Claude — x', $2, $2, 'connector') RETURNING id::text AS id`,
        [A.companyId, A.userIds[role]],
      );
      connector[role] = d[0]!.id;
    }
  });
  rh = await systemFolder('rh');
  sub = await subFolder(rh);
  cin = await newDoc(web('rh'), rh, 'CIN Ahmed Benali 2026-11-29', 'cin');
  contract = await newDoc(web('rh'), sub, 'Contrat Ahmed');
}, 240_000);

afterAll(async () => {
  await t.db.close();
});

describe('#156 RH Drive wall through an AI connector', () => {
  it('withholds RH metadata and the file key from AI using a personal owner or RH session', async () => {
    const versions = await t.asAdmin((q) =>
      q<{ file_id: string }>('SELECT file_id::text FROM drive_document_versions WHERE document_id = $1', [contract]));
    expect(versions).toHaveLength(1);
    const file = versions[0]!.file_id;
    const other = await systemFolder('ventes');
    for (const role of ['owner', 'rh'] as const) {
      await t.asUser(web(role), async (q) => {
        await q("SET LOCAL app.ai_channel = '1'");
        expect(await q('SELECT app.drive_level($1) AS level, app.drive_can_read($2) AS visible', [sub, contract]))
          .toEqual([{ level: 'none', visible: false }]);
        expect(await q('SELECT id FROM drive_documents WHERE id = $1', [contract])).toEqual([]);
        if (role === 'owner') expect(await q('SELECT app.drive_level($1) AS level', [other])).toEqual([{ level: 'write' }]);
      });
      await expect(t.asUser(web(role), async (q) => {
        await q("SET LOCAL app.ai_channel = '1'");
        return q('SELECT document_id FROM app.drive_open_file($1)', [file]);
      })).rejects.toThrow('not_found');
      expect(await one<string>(web(role), 'SELECT document_id::text AS v FROM app.drive_open_file($1)', [file])).toBe(contract);
    }
  });

  it('no rule: the connector sees nothing of RH (as before); the web keeps 0101', async () => {
    for (const r of VIA) {
      expect([r, await level(ai(r), rh), await level(ai(r), sub), await canRead(ai(r), cin), await seesDoc(ai(r), cin), await seesFolder(ai(r), rh)]).toEqual([r, 'none', 'none', false, 0, 0]);
    }
    expect(await level(web('admin'), rh)).toBe('write');
    expect(await level(web('rh'), sub)).toBe('write');
    expect(await level(web('finance'), rh)).toBe('none');
  });

  it('an explicit Owner rule on RH: still nothing through the connector, for every role (owner included)', async () => {
    await setRule(rh, [
      { role: 'admin', level: 'write' },
      { role: 'rh', level: 'write' },
      { role: 'finance', level: 'read' },
    ]);
    for (const r of VIA) {
      expect([r, await level(ai(r), rh), await level(ai(r), sub), await canRead(ai(r), cin), await canRead(ai(r), contract)]).toEqual([r, 'none', 'none', false, false]);
      expect([r, await seesDoc(ai(r), cin), await seesDoc(ai(r), contract), await seesFolder(ai(r), rh), await seesFolder(ai(r), sub)]).toEqual([r, 0, 0, 0, 0]);
    }
  });

  it('a rule on a sub-folder under RH: still nothing through the connector', async () => {
    await setRule(sub, [{ role: 'ventes', level: 'read' }]);
    try {
      for (const r of VIA) {
        expect([r, await level(ai(r), sub), await canRead(ai(r), contract)]).toEqual([r, 'none', false]);
      }
    } finally {
      await setRule(sub, []);
    }
  });

  it('the same people on their own session: the Owner rule on RH still decides (RH-entitled roles read it)', async () => {
    expect(await level(web('owner'), rh)).toBe('write');
    expect(await level(web('admin'), sub)).toBe('write');
    expect(await level(web('rh'), sub)).toBe('write');
    expect(await level(web('finance'), sub)).toBe('read');
    expect(await level(web('ventes'), sub)).toBe('none');
    for (const r of ['owner', 'admin', 'rh', 'finance'] as const) {
      expect([r, await canRead(web(r), cin), await seesDoc(web(r), cin) > 0, await seesFolder(web(r), rh)]).toEqual([r, true, true, 1]);
    }
    expect(await canRead(web('ventes'), cin)).toBe(false);
  });

  it('other folders through a connector are unchanged: a rule still decides', async () => {
    const ventes = await subFolder(await systemFolder('ventes'));
    const doc = await newDoc(web('owner'), ventes, 'Devis signé');
    expect(await level(ai('ventes'), ventes)).toBe('read');
    await setRule(ventes, [{ role: 'admin', level: 'read' }]);
    expect(await level(ai('admin'), ventes)).toBe('read');
    expect(await canRead(ai('admin'), doc)).toBe(true);
    expect(await level(ai('ventes'), ventes)).toBe('none');
    expect(await level(ai('owner'), ventes)).toBe('none');
  });
});
