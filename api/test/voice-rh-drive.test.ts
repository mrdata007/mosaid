// Issue #183 (1135): the issue's scenario end to end. An Owner (and an RH user) talks to Mosaid by voice or in the
// text chat: both run the same 9 read tools (voiceToolSet / runVoiceTool, api/src/text-chat/routes.ts reuses it)
// on the person's OWN web session (no connector device), through runReadTool, which marks every op transaction
// app.ai_channel = '1'. lister / rechercher / consulter on documents must not answer any RH document or metadata:
//   - the CIN filed in an RH sub-folder named after the worker;
//   - a copy of the CIN filed in the Sales folder but linked to the employee record (open before 1135);
// while a Sales document still answers, and the same owner on the web (/v1/op path, unmarked) still sees both CINs.
import { createHash, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedCompany, type Role, type SeededCompany } from '../../db/src/seed.js';
import { createTestDb, type TestDb, type UserCtx } from '../../db/src/testing.js';
import type { DbPool } from '../src/db.js';
import { runOp, type ExecDeps } from '../src/executor.js';
import type { ToolDeps } from '../src/mcp/run.js';
import { REGISTRY } from '../src/registry/index.js';
import { runVoiceTool, voiceToolDeps, voiceToolSet } from '../src/voice-chat/tools.js';
import { fakeSessions, poolFor } from './helpers.js';

const WORKER = 'Benali';
const ROLES = ['owner', 'rh'] as const satisfies readonly Role[];

let t: TestDb;
let A: SeededCompany;
let pool: DbPool;
let exec: ExecDeps;
let tools: ReturnType<typeof voiceToolSet>;
let rhSub = '';
let cin = '';
let copy = '';
let quote = '';

const sha = (s: string) => createHash('sha256').update(s).digest('hex');
const web = (role: Role): UserCtx => ({ userId: A.userIds[role], companyId: A.companyId, deviceId: A.deviceId });
async function one<T>(ctx: UserCtx, sql: string, params: unknown[] = []): Promise<T> {
  return (await t.asUser(ctx, (q) => q<{ v: T }>(sql, params)))[0]!.v;
}
const systemFolder = async (key: string) =>
  (await t.asAdmin((q) => q<{ id: string }>('SELECT id::text AS id FROM drive_folders WHERE company_id = $1 AND system_key = $2', [A.companyId, key])))[0]!.id;
async function newDoc(ctx: UserCtx, folder: string, name: string, docType: string | null, link: [string, string] | null = null): Promise<string> {
  const file = randomUUID();
  const key = await one<string>(ctx, 'SELECT key_id::text AS v FROM app.drive_upload_key(gen_random_uuid(), $1)', [`k1:${'A'.repeat(80)}`]);
  await one(ctx, `SELECT app.register_file($1, 'drive', 'image/jpeg', 1000, $2, 'aesgcm-v1', $3)::text AS v`, [file, sha(file), key]);
  return one<string>(ctx, 'SELECT app.drive_create_document_once($1, $2, $3, $4, $5, $6, $7, NULL, NULL)::text AS v',
    [randomUUID(), folder, name, file, link?.[0] ?? null, link?.[1] ?? null, docType]);
}

/** Every voice / text chat path to a Drive document, as the role; the answers joined. */
async function voiceAnswers(role: Role): Promise<string> {
  const ctx = { tools, token: role, voiceSessionId: '00000000-0000-4000-8000-000000000183' };
  const answers = [
    await runVoiceTool('lister', { type: 'documents' }, ctx),
    await runVoiceTool('rechercher', { type: 'documents', texte: 'CIN' }, ctx),
    await runVoiceTool('consulter', { type: 'documents', id: cin }, ctx),
    await runVoiceTool('consulter', { type: 'documents', id: copy }, ctx),
    await runVoiceTool('consulter', { type: 'documents', id: quote }, ctx),
  ];
  expect(answers[0]!.isError, answers[0]!.text).toBe(false);
  return JSON.stringify(answers);
}

beforeAll(async () => {
  t = await createTestDb();
  A = await seedCompany(t, 'RH Voix A');
  pool = poolFor(t, 2);
  const sessions = fakeSessions(Object.fromEntries(ROLES.map((r) => [r, { userId: A.userIds[r], companyId: A.companyId, deviceId: A.deviceId }])));
  exec = { pool, sessions, now: () => new Date() };
  const audit: NonNullable<ToolDeps['audit']> = { begin: async () => ({ callId: '1', limited: null }), end: async () => true };
  tools = voiceToolSet(voiceToolDeps({ pool, now: exec.now, registry: REGISTRY, webBase: 'https://app.test.ma', audit, sessions: () => sessions }));
  const employee = await t.asAdmin(async (q) => (await q<{ id: string }>(
    `INSERT INTO employees (company_id, display_name, face_photo_path, hourly_cost_centimes) VALUES ($1, $2, 'test', 0) RETURNING id::text AS id`,
    [A.companyId, `Ahmed ${WORKER}`]))[0]!.id);
  rhSub = await one<string>(web('owner'), `SELECT app.drive_save_folder_once($1, NULL, $2, $3, '', 0)::text AS v`,
    [randomUUID(), await systemFolder('rh'), `Dossier ${WORKER}`]);
  cin = await newDoc(web('rh'), rhSub, `CIN Ahmed ${WORKER}`, 'cin');
  copy = await newDoc(web('owner'), await systemFolder('ventes'), `Copie CIN ${WORKER}`, 'cin', ['employee', employee]);
  quote = await newDoc(web('owner'), await systemFolder('ventes'), 'Devis signé Client 1', null);
}, 300_000);

afterAll(async () => {
  await pool?.end();
  await t?.db.close();
});

describe('#183 voice assistant and text chat tools never answer RH Drive', () => {
  it('owner and rh by voice / text chat: no CIN, worker name, id, doc type or RH folder; a Sales document still answers', async () => {
    for (const role of ROLES) {
      const text = await voiceAnswers(role);
      expect([role, text.includes(WORKER), text.includes(cin), text.includes(copy), text.includes(rhSub), /\bcin\b/.test(text)])
        .toEqual([role, false, false, false, false, false]);
      expect([role, text.includes('Devis signé Client 1')]).toEqual([role, true]);
    }
  });

  it('the same owner on the web (unmarked op): both CIN documents still listed', async () => {
    const list = REGISTRY.get('drive_documents.list')!;
    const out = (await runOp(exec, list, 'owner', list.op.input.parse({ filters: [], search: null, offset: 0, limit: 50 }))) as { rows: { name: string }[] };
    expect(out.rows.map((r) => r.name)).toEqual(expect.arrayContaining([`CIN Ahmed ${WORKER}`, `Copie CIN ${WORKER}`, 'Devis signé Client 1']));
  });
});
