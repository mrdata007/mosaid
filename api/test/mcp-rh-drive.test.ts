// Issue #156 (0903): the AI connector (/mcp) never shows RH Drive documents, even after the Owner sets
// an explicit folder rule on RH; the same people on their own phone session keep seeing them.
//   - lister / rechercher / search (drive_documents.list) and consulter / fetch (drive_documents.get)
//     as admin and rh (RH-entitled on the web, rule level 'write') and as the owner: no CIN row, no
//     name, no doc type, no folder name;
//   - /v1/op/drive_documents.list with their phone session: the CIN shows (RH-entitled roles);
//   - control: a document outside RH still shows through the connector.
import { createHash, randomUUID } from 'node:crypto';
import { Writable } from 'node:stream';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Role } from '../../db/src/seed.js';
import { seedCompany, type SeededCompany } from '../../db/src/seed.js';
import { createTestDb, type TestDb, type UserCtx } from '../../db/src/testing.js';
import { makePinHasher } from '../src/auth/pin.js';
import type { DbPool } from '../src/db.js';
import { buildServer } from '../src/server.js';
import { codeFor, countingHasher, enrolAndLogin, ownerPhone, PEPPER, post, type Phone } from './auth-helpers.js';
import { poolFor, testConfig } from './helpers.js';
import { Browser, link, MCP, modern, toolText } from './mcp-helpers.js';

const PIN = '483920';
const ROLES = ['owner', 'admin', 'rh'] as const satisfies readonly Role[];
type R = (typeof ROLES)[number];
const CIN_NAME = 'CIN Ahmed Benali 2026-11-29';
const L20 = { filters: [], search: null, offset: 0, limit: 20 };

let t: TestDb;
let A: SeededCompany;
let pool: DbPool;
let app: FastifyInstance;
const pins = countingHasher(makePinHasher(PEPPER, { cost: 1024 }));
const phone: Partial<Record<R, Phone>> = {};
const access: Partial<Record<R, string>> = {};
let rhFolder = '';
let cin = '';
let quoteDoc = '';

const sha = (s: string) => createHash('sha256').update(s).digest('hex');
const ownerTok = () => phone.owner!.token!;
const stepUp = async () => expect((await post(app, '/v1/auth/step-up', { pin: PIN }, ownerTok())).status).toBe(200);
const as = (role: Role): UserCtx => ({ userId: A.userIds[role], companyId: A.companyId });
async function one<T>(ctx: UserCtx, sql: string, params: unknown[] = []): Promise<T> {
  return (await t.asUser(ctx, (q) => q<{ v: T }>(sql, params)))[0]!.v;
}
const systemFolder = async (key: string) =>
  (await t.asAdmin((q) => q<{ id: string }>('SELECT id::text AS id FROM drive_folders WHERE company_id = $1 AND system_key = $2', [A.companyId, key])))[0]!.id;
async function newDoc(ctx: UserCtx, folder: string, name: string, docType: string | null): Promise<string> {
  const file = randomUUID();
  const key = await one<string>(ctx, 'SELECT key_id::text AS v FROM app.drive_upload_key(gen_random_uuid(), $1)', [`k1:${'A'.repeat(80)}`]);
  await one(ctx, `SELECT app.register_file($1, 'drive', 'image/jpeg', 1000, $2, 'aesgcm-v1', $3)::text AS v`, [file, sha(file), key]);
  return one<string>(ctx, 'SELECT app.drive_create_document_once($1, $2, $3, $4, NULL, NULL, $5, NULL, NULL)::text AS v', [randomUUID(), folder, name, file, docType]);
}

async function browserFor(userId: string): Promise<Browser> {
  await stepUp();
  const code = await codeFor(app, ownerTok(), userId);
  const b = new Browser(() => app);
  expect((await b.post('/v1/web/enrol', { code })).status).toBe(200);
  expect((await b.post('/v1/web/login', { pin: PIN })).status).toBe(200);
  return b;
}
const callTool = async (role: R, name: string, args: object) => toolText(await modern(app, access[role]!, 'tools/call', { name, arguments: args }));
async function webDocNames(role: R): Promise<string[]> {
  const r = await post(app, '/v1/op/drive_documents.list', L20, phone[role]!.token!);
  expect(r.status).toBe(200);
  return ((r.body.data as { rows: { name: string }[] }).rows ?? []).map((x) => x.name);
}

/** Every connector path to a Drive document, as the role; returns the raw answers joined. */
async function mcpDriveAnswers(role: R): Promise<{ text: string; listedQuote: boolean }> {
  const list = await callTool(role, 'lister', { type: 'documents' });
  expect(list.isError).toBe(false);
  const parts = [
    list,
    await callTool(role, 'rechercher', { type: 'documents', texte: 'CIN' }),
    await callTool(role, 'search', { query: 'CIN' }),
    await callTool(role, 'consulter', { type: 'documents', id: cin }),
    await callTool(role, 'fetch', { id: `documents:${cin}` }),
  ];
  return { text: JSON.stringify(parts), listedQuote: JSON.stringify(list).includes(quoteDoc) };
}

beforeAll(async () => {
  t = await createTestDb();
  A = await seedCompany(t, 'RH MCP A');
  pool = poolFor(t, 6);
  app = buildServer({ db: pool, config: testConfig({ logLevel: 'silent', pinPepper: PEPPER, mcp: MCP }), pins, logStream: new Writable({ write: (_c, _e, cb) => cb() }) });
  await app.ready();
  phone.owner = await ownerPhone(t, app, A.companyId, A.userIds.owner, PIN);
  await stepUp();
  expect((await post(app, '/v1/op/company.set_ai_connectors', { allowed: true, vendors: ['claude'], consentVersion: 'v1' }, ownerTok())).status).toBe(200);
  await t.asAdmin(async (q) => {
    for (const role of ROLES.filter((r) => r !== 'owner')) {
      await q(`INSERT INTO role_permissions (company_id, role_id, permission_code) VALUES ($1, $2, 'connectors.link') ON CONFLICT DO NOTHING`, [A.companyId, A.roleIds[role]]);
    }
  });
  for (const role of ROLES) {
    if (role !== 'owner') {
      await stepUp();
      phone[role] = await enrolAndLogin(app, await codeFor(app, ownerTok(), A.userIds[role]), PIN);
    }
    access[role] = (await link(app, await browserFor(A.userIds[role]), { pin: PIN })).access;
  }
  rhFolder = await systemFolder('rh');
  cin = await newDoc(as('rh'), rhFolder, CIN_NAME, 'cin');
  quoteDoc = await newDoc(as('owner'), await systemFolder('ventes'), 'Devis signé Client 1', null);
}, 300_000);

afterAll(async () => {
  await app?.close();
  await t?.db.close();
});

describe('#156 MCP and the RH Drive wall', () => {
  it('no folder rule: nothing of RH through the connector; the phone session of RH-entitled roles sees the CIN', async () => {
    for (const role of ROLES) {
      const m = await mcpDriveAnswers(role);
      expect([role, m.text.includes(CIN_NAME), m.text.includes(cin), m.text.includes('"cin"'), m.listedQuote]).toEqual([role, false, false, false, true]);
      expect([role, (await webDocNames(role)).includes(CIN_NAME)]).toEqual([role, true]);
    }
  });

  it('an explicit Owner rule on RH (admin / rh write): still nothing of RH through the connector; the web keeps the rule', async () => {
    await stepUp();
    const set = await post(
      app,
      '/v1/op/drive_folders.set_access',
      { folderId: rhFolder, rules: [{ roleId: A.roleIds.admin, level: 'write' }, { roleId: A.roleIds.rh, level: 'write' }] },
      ownerTok(),
    );
    expect(set.status).toBe(200);
    for (const role of ROLES) {
      const m = await mcpDriveAnswers(role);
      expect([role, m.text.includes(CIN_NAME), m.text.includes(cin), m.text.includes('"cin"'), /dossier RH|folderName\\*":\\*"RH/.test(m.text), m.listedQuote]).toEqual([role, false, false, false, false, true]);
      expect([role, (await webDocNames(role)).includes(CIN_NAME)]).toEqual([role, true]);
    }
    const c = await callTool('admin', 'consulter', { type: 'documents', id: cin });
    expect(c.isError).toBe(true);
  });
});
