// Issue #268 (1136 / 1137): no wage and no identity card copy reaches any AI model, enforced in the DATABASE (not
// only by the MCP tool host, which drops 'work' / 'labourCentimes' after the op returned them). Each op runs through
// the executor with the AI marker (deps.aiChannel: app.ai_channel = '1', what MCP, voice and text chat set), so the
// raw op output is checked, before any tool-host filter:
//   1. runs.get on an open run with timed work (E1 60 min at 613.70 DH/h, E2 30 min at 824.60 DH/h): an Owner with
//      costs.view gets no labour, no output value and no per-employee work line; app.run_step_minutes refuses;
//      the wage views employee_costs / employee_day_rates show no row. The same Owner on the web still gets them.
//   2. A Drive document of type 'cin' filed in Ventes with no link (outside the RH tree, no RH record): not listed,
//      not readable (drive_documents.get, app.drive_can_read, its versions) on an AI channel; the web still lists it;
//      a plain Sales document still answers on the AI channel.
import { createHash, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDb, type TestDb, type UserCtx } from '../../db/src/testing.js';
import { seedInvoicing, type InvoicingCo } from '../../db/test/fixtures/invoicing.js';
import type { DbPool } from '../src/db.js';
import { runOp, type ExecDeps } from '../src/executor.js';
import { REGISTRY } from '../src/registry/index.js';
import { fakeSessions, poolFor } from './helpers.js';

let t: TestDb;
let W: InvoicingCo;
let pool: DbPool;
let web: ExecDeps;
let ai: ExecDeps;
let runId = '';
let cin = '';
let cinFile = '';
let passport = '';
let quote = '';

const sha = (s: string) => createHash('sha256').update(s).digest('hex');
const owner = (): UserCtx => ({ userId: W.co.userIds.owner, companyId: W.co.companyId, deviceId: W.co.deviceId });
async function one<T>(ctx: UserCtx, sql: string, params: unknown[] = []): Promise<T> {
  return (await t.asUser(ctx, (q) => q<{ v: T }>(sql, params)))[0]!.v;
}
async function op<T>(deps: ExecDeps, name: string, token: string, input: unknown): Promise<T> {
  const e = REGISTRY.get(name)!;
  return (await runOp(deps, e, token, e.op.input.parse(input))) as T;
}
/** A statement as the owner on the AI channel (the marker the executor sets), in one rolled-back-on-error transaction. */
const asAi = <T>(fn: (q: <R>(sql: string, args?: unknown[]) => Promise<R[]>) => Promise<T>) =>
  t.asUser(owner(), async (q) => {
    await q("SET LOCAL app.ai_channel = '1'");
    return fn(q as <R>(sql: string, args?: unknown[]) => Promise<R[]>);
  });

type RunDetail = {
  minutes: number;
  labourCentimes: number | null;
  outputValueCentimes: number | null;
  steps: { minutes: number; labourCentimes: number | null }[];
  work: { employeeId: string; minutes: number; labourCentimes: number | null }[];
};

beforeAll(async () => {
  t = await createTestDb();
  W = await seedInvoicing(t, 'Atelier Salaires IA (test)');
  pool = poolFor(t, 2);
  const shopUser = (await t.asUser(W.as('owner'), (q) =>
    q<{ id: string }>(`SELECT app.create_shop_account('Atelier', $1)::text AS id`, [W.co.roleIds.worker])))[0]!.id;
  const sessions = fakeSessions({
    owner: { userId: W.co.userIds.owner, companyId: W.co.companyId, deviceId: W.co.deviceId, pinVerifiedAt: new Date() },
    production: { userId: W.co.userIds.production, companyId: W.co.companyId, deviceId: W.co.deviceId },
    shop: { userId: shopUser, companyId: W.co.companyId, deviceId: W.co.deviceId, isShop: true },
  });
  web = { pool, sessions, now: () => new Date() };
  ai = { ...web, aiChannel: true };

  // Distinctive hourly costs (copied onto the start events): E1 613.70 DH/h, E2 824.60 DH/h.
  await t.asAdmin((q) => q('UPDATE employees SET hourly_cost_centimes = CASE id WHEN $1::uuid THEN 61370 ELSE 82460 END WHERE id IN ($1::uuid, $2::uuid)',
    [W.prod.e1, W.prod.e2]));
  // An open run: E1 60 min on S1, E2 30 min on S2: labour 61 370 + 41 230 = 102 600 centimes.
  runId = (await op<{ id: string }>(web, 'runs.create', 'production', { clientEventId: randomUUID(), productId: W.prod.product, quantity: 1 })).id;
  const t0 = Date.now() - 3 * 3600_000;
  const at = (m: number) => new Date(t0 + m * 60_000).toISOString();
  const rec = (name: string, input: object) => op(web, name, 'shop', { clientEventId: randomUUID(), runId, ...input });
  await rec('steps.record', { stepId: W.prod.s1, employeeId: W.prod.e1, kind: 'start', deviceAt: at(0) });
  await rec('steps.done', { stepId: W.prod.s1, employeeId: W.prod.e1, deviceAt: at(60) });
  await rec('steps.record', { stepId: W.prod.s2, employeeId: W.prod.e2, kind: 'start', deviceAt: at(60) });
  await rec('steps.done', { stepId: W.prod.s2, employeeId: W.prod.e2, deviceAt: at(90) });
  const pending = await t.asAdmin((q) => q<{ id: string }>('SELECT id::text AS id FROM step_events WHERE run_id = $1 AND needs_check', [runId]));
  for (const ev of pending) await op(web, 'steps.decide', 'production', { eventId: ev.id, accept: true });

  // A CIN copy filed in Ventes, not linked to anything; and a plain Sales document.
  const ventes = (await t.asAdmin((q) => q<{ id: string }>(
    `SELECT id::text AS id FROM drive_folders WHERE company_id = $1 AND system_key = 'ventes'`, [W.co.companyId])))[0]!.id;
  const newDoc = async (name: string, docType: string | null) => {
    const file = randomUUID();
    const key = await one<string>(owner(), 'SELECT key_id::text AS v FROM app.drive_upload_key(gen_random_uuid(), $1)', [`k1:${'A'.repeat(80)}`]);
    await one(owner(), `SELECT app.register_file($1, 'drive', 'image/jpeg', 1000, $2, 'aesgcm-v1', $3)::text AS v`, [file, sha(file), key]);
    const id = await one<string>(owner(), 'SELECT app.drive_create_document_once($1, $2, $3, $4, NULL, NULL, $5, NULL, NULL)::text AS v',
      [randomUUID(), ventes, name, file, docType]);
    return { id, file };
  };
  ({ id: cin, file: cinFile } = await newDoc('Scan CIN Karim Tazi', 'cin'));
  passport = (await newDoc('Passeport Karim Tazi', 'passeport')).id;
  quote = (await newDoc('Devis signé Client 268', null)).id;
}, 300_000);

afterAll(async () => {
  await pool?.end();
  await t?.db.close();
});

describe('#268 per-employee labour (a wage) never leaves the database on an AI channel', () => {
  it('control: the owner on the web gets labour 102 600 and both per-employee work lines', async () => {
    const r = await op<RunDetail>(web, 'runs.get', 'owner', { runId });
    expect(r).toMatchObject({ minutes: 90, labourCentimes: 102600 });
    expect(r.steps.map((s) => s.labourCentimes).sort()).toEqual([41230, 61370]);
    expect(r.work.map((w) => [w.employeeId, w.minutes, w.labourCentimes]).sort())
      .toEqual([[W.prod.e1, 60, 61370], [W.prod.e2, 30, 41230]].sort());
  });

  it('runs.get on the AI channel (owner, costs.view): no labour, no output value, no per-employee work line', async () => {
    const r = await op<RunDetail>(ai, 'runs.get', 'owner', { runId });
    expect(r.minutes).toBe(90);
    expect(r.labourCentimes).toBeNull();
    expect(r.outputValueCentimes).toBeNull();
    expect(r.steps.every((s) => s.labourCentimes === null)).toBe(true);
    expect(r.work).toEqual([]);
  });

  it('app.run_step_minutes refuses on the AI channel; the wage views show no row there (web unchanged)', async () => {
    await expect(asAi((q) => q('SELECT * FROM app.run_step_minutes($1)', [runId]))).rejects.toThrow(/forbidden_role/);
    expect(await asAi((q) => q('SELECT * FROM employee_costs'))).toEqual([]);
    expect(await asAi((q) => q('SELECT * FROM employee_day_rates'))).toEqual([]);
    expect((await t.asUser(owner(), (q) => q('SELECT * FROM app.run_step_minutes($1)', [runId]))).length).toBe(2);
    expect((await t.asUser(owner(), (q) => q('SELECT * FROM employee_costs'))).length).toBeGreaterThan(0);
  });
});

describe('#268 an identity paper (CIN, passport...) never reaches an AI channel, wherever it is filed', () => {
  const list = (deps: ExecDeps) => op<{ rows: { id: string; name: string }[] }>(deps, 'drive_documents.list', 'owner',
    { filters: [], search: null, offset: 0, limit: 50 });

  it('control: the owner on the web lists the CIN filed in Ventes', async () => {
    expect((await list(web)).rows.map((r) => r.id)).toEqual(expect.arrayContaining([cin, passport, quote]));
  });

  it('AI channel: not listed, not readable, no version; the Sales document still answers', async () => {
    const ids = (await list(ai)).rows.map((r) => r.id);
    expect(ids).toContain(quote);
    expect(ids).not.toContain(cin);
    expect(ids).not.toContain(passport);
    expect(await op(ai, 'drive_documents.get', 'owner', { id: cin })).toBeNull();
    expect(await op(web, 'drive_documents.get', 'owner', { id: cin })).toMatchObject({ id: cin });
    const seen = await asAi((q) => q<{ n: number; v: number; can: boolean }>(
      `SELECT (SELECT count(*)::int FROM drive_documents WHERE id = $1) AS n,
              (SELECT count(*)::int FROM drive_document_versions WHERE document_id = $1) AS v,
              app.drive_can_read($1) AS can`, [cin]));
    expect(seen).toEqual([{ n: 0, v: 0, can: false }]);
    expect(await one<boolean>(owner(), 'SELECT app.drive_can_read($1) AS v', [cin])).toBe(true);
  });

  it('app.drive_open_file (files.open_drive) refuses the CIN file on the AI channel; the web opens it', async () => {
    await expect(asAi((q) => q('SELECT * FROM app.drive_open_file($1)', [cinFile]))).rejects.toThrow(/not_found/);
    const opened = await t.asUser(owner(), (q) => q<{ document_id: string }>('SELECT document_id::text FROM app.drive_open_file($1)', [cinFile]));
    expect(opened).toEqual([{ document_id: cin }]);
  });
});


it('employee ID references protect historical generic Drive documents on every AI channel', async () => {
  const [folder] = await t.asAdmin((q) => q<{ id: string }>(
    "SELECT id::text AS id FROM drive_folders WHERE company_id = $1 AND system_key = 'ventes'", [W.co.companyId]));
  const file = randomUUID();
  const key = await one<string>(owner(), 'SELECT key_id::text AS v FROM app.drive_upload_key(gen_random_uuid(), $1)', [`k1:${'A'.repeat(80)}`]);
  await one(owner(), "SELECT app.register_file($1, 'drive', 'image/jpeg', 1000, $2, 'aesgcm-v1', $3)::text AS v", [file, sha(file), key]);
  const document = await one<string>(owner(),
    'SELECT app.drive_create_document_once($1, $2, $3, $4, NULL, NULL, NULL, NULL, NULL)::text AS v',
    [randomUUID(), folder!.id, 'Ancienne pièce fictive', file]);
  const registerVersionFile = async () => {
    const id = randomUUID();
    await one(owner(), "SELECT app.register_file($1, 'drive', 'image/jpeg', 1000, $2, 'aesgcm-v1', $3)::text AS v",
      [id, sha(id), key]);
    return id;
  };
  const uploadVersion = (event: string, id: string) => one<number>(owner(),
    'SELECT app.drive_new_version_once($1, $2, $3, $4) AS v', [event, document, id, 'Version fictive']);
  const secondFile = await registerVersionFile();
  expect(await uploadVersion(randomUUID(), secondFile)).toBe(2);
  // Historical Drive metadata may have neither an identity type nor a generic linked record.
  await t.asAdmin((q) => q('UPDATE employees SET id_document_id = $1 WHERE company_id = $2 AND id = $3',
    [document, W.co.companyId, W.prod.e1]));
  const [device] = await t.asAdmin((q) => q<{ id: string }>(`INSERT INTO enrolled_devices (company_id, label, user_id, enrolled_by, kind)
    VALUES ($1, 'Connecteur de test', $2, $2, 'connector') RETURNING id::text AS id`, [W.co.companyId, W.co.userIds.owner]));
  const probe = `SELECT app.drive_can_read($1) AS can,
    EXISTS (SELECT 1 FROM drive_documents WHERE id = $1) AS doc,
    EXISTS (SELECT 1 FROM drive_document_versions WHERE document_id = $1) AS version,
    EXISTS (SELECT 1 FROM files WHERE id = $2) AS file`;
  const blocked = [{ can: false, doc: false, version: false, file: false }];
  expect(await asAi((q) => q(probe, [document, file]))).toEqual(blocked);
  expect(await t.asUser({ ...owner(), deviceId: device!.id }, (q) => q(probe, [document, file]))).toEqual(blocked);
  expect(await t.asUser(owner(), (q) => q(probe, [document, file]))).toEqual([{ can: true, doc: true, version: true, file: true }]);
  await expect(asAi((q) => q('SELECT document_id FROM app.drive_open_file($1)', [file]))).rejects.toThrow(/not_found/);
  expect(await op(web, 'drive_documents.get', 'owner', { id: document })).toMatchObject({ id: document });

  const nextFile = await registerVersionFile();
  const versionEvent = randomUUID();
  await expect(uploadVersion(versionEvent, nextFile)).rejects.toThrow(/identity_document_type_required/);
  await expect(asAi((q) => q('SELECT document_id FROM app.drive_open_file($1)', [secondFile]))).rejects.toThrow(/not_found/);

  // A normal identity edit records the old reference. Replacing the attachment keeps that
  // snapshot even after the live employee reference has been cleared.
  await one(owner(), 'SELECT app.save_employee($1::jsonb)::text AS v',
    [JSON.stringify({ id: W.prod.e1, id_number: 'ZZ987654' })]);
  await one(owner(), 'SELECT app.save_employee($1::jsonb)::text AS v',
    [JSON.stringify({ id: W.prod.e1, id_document_id: null })]);
  const [references] = await t.asAdmin((q) => q<{ current: boolean; retained: boolean }>(`
    SELECT EXISTS (SELECT 1 FROM employees WHERE company_id = $2 AND id_document_id = $1) AS current,
           EXISTS (SELECT 1 FROM text_checks WHERE company_id = $2 AND subject_type = 'worker_identity'
                      AND snapshot->>'id_document_id' = $1::text) AS retained`, [document, W.co.companyId]));
  expect(references).toEqual({ current: false, retained: true });
  expect(await asAi((q) => q(probe, [document, file]))).toEqual(blocked);
  expect(await asAi((q) => q(probe, [document, secondFile]))).toEqual(blocked);
  await expect(uploadVersion(versionEvent, nextFile)).rejects.toThrow(/identity_document_type_required/);
  expect(await one(owner(), 'SELECT app.drive_restore_version_once($1, $2, 1) AS v', [randomUUID(), document])).toBe(3);

  await one(owner(), "SELECT app.drive_set_document_details($1, 'cin', NULL, NULL) AS v", [document]);
  expect(await uploadVersion(versionEvent, nextFile)).toBe(4);
  expect(await asAi((q) => q(probe, [document, file]))).toEqual(blocked);
  expect(await t.asUser(owner(), (q) => q(probe, [document, nextFile]))).toEqual([{ can: true, doc: true, version: true, file: true }]);
});
