// Function-test harness (RH + shell group, 2026-12-11): the REAL API on a throw-away PGlite database with one company,
// payroll switched on, a company legal sheet filled, and one enrolment link per role. Ports and state file come from env
// (MOSAID_FT_API_PORT, MOSAID_FT_CONTROL_PORT, MOSAID_FT_ORIGIN, MOSAID_FT_STATE). Run with api's tsx:
//   node ../api/node_modules/tsx/dist/cli.mjs e2e/functions-rh/rh-server.ts
import { randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { makePinHasher } from '../../../api/src/auth/pin.js';
import { adminEnrolment } from '../../../api/src/cli/create-company.js';
import { singleConnectionPool } from '../../../api/src/db.js';
import { buildServer } from '../../../api/src/server.js';
import { aiChannel } from '../../../api/src/ai/channel.js';
import { parseMasterKey } from '../../../api/src/files/crypto.js';
import { startInboxGateWorker } from '../../../api/src/inbox/gate-worker.js';
import { FakeDocReader } from '../../../api/src/inbox/reader.js';
import { startInboxWorker } from '../../../api/src/inbox/worker.js';
import { diskStore } from '../../../api/src/files/store.js';
import { seedCatalog, seedCompany, seedPartners } from '../../../db/src/seed.js';
import { createTestDb } from '../../../db/src/testing.js';

const PORT = Number(process.env.MOSAID_FT_API_PORT ?? 8450);
const CONTROL_PORT = Number(process.env.MOSAID_FT_CONTROL_PORT ?? 8451);
const ORIGIN = process.env.MOSAID_FT_ORIGIN ?? 'http://localhost:4450';
const STATE_FILE = process.env.MOSAID_FT_STATE ?? join(tmpdir(), 'mosaid-ft-rh.json');

const t = await createTestDb();
const company = await seedCompany(t, 'Menuiserie Atlas SARL');
await seedPartners(t, company);
await seedCatalog(t, company.companyId);
const pepper = randomBytes(32).toString('hex');
const pins = makePinHasher(pepper, { cost: 1024 });
let shiftMs = 0;
const now = () => new Date(Date.now() + shiftMs);
createServer((req, res) => {
  const m = /^\/advance\?ms=(\d+)$/.exec(req.url ?? '');
  if (req.method === 'POST' && m) shiftMs += Number(m[1]);
  if (req.method === 'POST' && req.url === '/reset') shiftMs = 0;
  // run any SQL as admin (test setup only; POST body = { sql, params })
  if (req.method === 'POST' && req.url === '/sql') {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      const { sql, params } = JSON.parse(body) as { sql: string; params?: unknown[] };
      t.asAdmin((q) => q(sql, params ?? [])).then(
        (rows) => res.end(JSON.stringify(rows)),
        (e: unknown) => { res.statusCode = 500; res.end(String(e)); },
      );
    });
    return;
  }
  // a fresh enrolment link for a role (links live 10 minutes only)
  const en = /^\/enrol\?role=([a-z_]+)$/.exec(req.url ?? '');
  if (req.method === 'GET' && en) {
    const userId = company.userIds[en[1] as keyof typeof company.userIds];
    adminEnrolment(t.db, { companyId: company.companyId, userId: userId!, isShop: false, label: 'ft fresh ' + en[1] }).then((c) => res.end(c), (e: unknown) => { res.statusCode = 500; res.end(String(e)); });
    return;
  }
  res.end(String(shiftMs));
}).listen(CONTROL_PORT, '127.0.0.1');

const filesDir = mkdtempSync(join(tmpdir(), 'mosaid-ft-files-'));
const files = diskStore(filesDir);
const masterKey = parseMasterKey(randomBytes(32).toString('base64'), 'ft');
const pool = singleConnectionPool(t.db);
const app = buildServer({
  now,
  files,
  db: pool,
  config: {
    databaseUrl: 'pglite://memory', host: '127.0.0.1', port: PORT, dbPoolMax: 1, logLevel: 'warn', trustProxy: false, pinPepper: pepper,
    authIpMax: 1000, authDeviceMax: 1000, enrolIpMax: 1000, opIpMax: 1000, filesIpMax: 1000, healthIpMax: 1000,
    inboxPublic: 'on', inboxPublicAllowUnscanned: 'on', inboxReader: 'fake', inboxLinkSecret: randomBytes(32).toString('hex'), filesDir, webOrigins: [ORIGIN], cookieSecure: false, filesMasterKey: masterKey,
  },
  pins,
});

await t.asAdmin(async (q) => {
  await q('UPDATE companies SET payroll_enabled = true, invoicing_live = true WHERE id = $1', [company.companyId]);
  await q(
    `UPDATE company_legal_details SET legal_form = 'SARL', address = '10 Rue Atlas, Casablanca', tax_id = '12345678', trade_register = '100001',
            trade_register_city = 'Casablanca', professional_tax = '200001' WHERE company_id = $1`,
    [company.companyId],
  );
});
const codes: Record<string, string> = {};
for (const role of ['owner', 'admin', 'rh', 'chef_chantier', 'checker', 'worker', 'finance', 'ventes', 'comptable_lecture', 'office', 'magasin'] as const)
  for (const n of [1, 2]) codes[`${role}${n}`] = await adminEnrolment(t.db, { companyId: company.companyId, userId: company.userIds[role], isShop: false, label: `ft ${role} ${n}` });
writeFileSync(STATE_FILE, JSON.stringify({ codes, companyId: company.companyId, userIds: company.userIds }));
// the inbox's own workers: the FAKE reader (the project's test reader: it reads the JSON label a page carries) and the RH gatekeeper
aiChannel(startInboxWorker)({ pool, files, masterKey, reader: new FakeDocReader() }, 1500);
startInboxGateWorker({ pool, files, masterKey: masterKey! }, 1500);
await app.listen({ host: '127.0.0.1', port: PORT });
console.log(`ft API ready on ${PORT}`);
