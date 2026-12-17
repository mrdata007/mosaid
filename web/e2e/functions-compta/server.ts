// Function test server (compta group, 2026-12-11): the REAL API on a throw-away PGlite database with realistic volume.
// Run: node ../api/node_modules/tsx/dist/cli.mjs e2e/functions-compta/server.ts   (from web/)
// Ports: MOSAID_E2E_API_PORT (8430) and MOSAID_E2E_CONTROL_PORT (8431). Invented company only.
import { randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { makePinHasher } from '../../../api/src/auth/pin.js';
import { adminEnrolment } from '../../../api/src/cli/create-company.js';
import { singleConnectionPool } from '../../../api/src/db.js';
import { buildServer } from '../../../api/src/server.js';
import { parseMasterKey } from '../../../api/src/files/crypto.js';
import { diskStore } from '../../../api/src/files/store.js';
import { createTestDb } from '../../../db/src/testing.js';
import { seedInvoicing } from '../../../db/test/fixtures/invoicing.js';
import { mirrorSessions, testConfig } from '../../../api/test/helpers.js';
import type { Session, SessionResolver } from '../../../api/src/executor.js';
import { seedVolume } from './seed-volume.js';
import { recordingMailer } from '../../../api/src/mail/mailer.js';

const PORT = Number(process.env.MOSAID_E2E_API_PORT ?? 8430);
const CONTROL_PORT = Number(process.env.MOSAID_E2E_CONTROL_PORT ?? 8431);
const ORIGIN = process.env.MOSAID_E2E_WEB_ORIGIN ?? 'http://localhost:4430';
const STATE_FILE = process.env.E2E_STATE_FILE ?? join(tmpdir(), 'mosaid-functions-compta.json');

const t = await createTestDb();
const c = await seedInvoicing(t, 'Atelier Fonctions Compta', { live: true });
const co = c.co;
const pepper = randomBytes(32).toString('hex');
const pins = makePinHasher(pepper, { cost: 1024 });
const pool = singleConnectionPool(t.db);

// Seeding app: same database, fake sessions with a fresh PIN window, called in-process (no HTTP).
const contexts = new Map<string, Omit<Session, 'pinVerifiedAt'>>();
const tokens: Record<string, string> = {};
for (const role of ['owner', 'checker', 'ventes', 'achats', 'finance', 'magasin', 'admin'] as const) {
  tokens[role] = `seed.${role}`;
  contexts.set(tokens[role], { userId: co.userIds[role], companyId: co.companyId, deviceId: co.deviceId, isShop: false });
}
const fake: SessionResolver = async (_c, token) => {
  const s = contexts.get(token);
  return s ? { ...s, pinVerifiedAt: new Date() } : null;
};
const seedApp = buildServer({ db: pool, config: testConfig(), sessions: mirrorSessions(fake) });
await seedApp.ready();
const seeded = await seedVolume(t, c, seedApp, tokens);
console.log('SEED', JSON.stringify(seeded.stats), 'failures:', seeded.failures.length);
for (const f of seeded.failures.slice(0, 25)) console.log('SEED-FAIL', f);

// the company has an e-mail, and ten customers have one (sending goes to the recording mailer, never outside)
await t.asAdmin((q) => q(`UPDATE company_legal_details SET email = 'compta@atelier-test.invalid' WHERE company_id = $1`, [co.companyId]));
for (const [i, cu] of seeded.customers.slice(0, 12).entries()) {
  await seedApp.inject({ method: 'POST', url: '/v1/op/customers.set_mail', headers: { authorization: `Bearer ${tokens.owner}` }, payload: { customerId: cu.id, email: `client${i}@exemple-test.invalid`, language: 'fr', optedOut: false } });
}
const mailer = recordingMailer(true);

const filesDir = mkdtempSync(join(tmpdir(), 'mosaid-fc-files-'));
const app = buildServer({
  db: pool,
  mailer,
  files: diskStore(filesDir),
  config: {
    databaseUrl: 'pglite://memory', host: '127.0.0.1', port: PORT, dbPoolMax: 1, logLevel: 'warn', trustProxy: false, pinPepper: pepper,
    authIpMax: 1000, authDeviceMax: 1000, enrolIpMax: 1000, opIpMax: 100000, filesIpMax: 10000, healthIpMax: 1000, filesDir,
    webOrigins: [ORIGIN], cookieSecure: false, filesMasterKey: parseMasterKey(randomBytes(32).toString('base64'), 'fc'),
  },
  pins,
});

const codes: Record<string, string> = {};
for (const role of ['owner', 'checker', 'ventes', 'achats', 'finance', 'magasin', 'comptable_lecture'] as const) {
  // several codes per role: each browser context redeems one
  for (let k = 0; k < 4; k++) codes[`${role}${k}`] = await adminEnrolment(t.db, { companyId: co.companyId, userId: co.userIds[role], isShop: false, label: `fc ${role} ${k}` });
}

// Control server: read-only SQL for verification (loopback only) and a few state setters.
createServer((req, res) => {
  let body = '';
  req.on('data', (d) => (body += d));
  req.on('end', () => {
    void (async () => {
      try {
        if (req.method === 'POST' && req.url === '/sql') {
          const { sql, params } = JSON.parse(body) as { sql: string; params?: unknown[] };
          const rows = await t.asAdmin((q) => q(sql, params ?? []));
          res.setHeader('Content-Type', 'application/json');
          res.end(JSON.stringify(rows));
          return;
        }
        if (req.method === 'GET' && req.url === '/sent') {
          res.setHeader('Content-Type', 'application/json');
          res.end(JSON.stringify(mailer.sent.map((m) => ({
            to: m.to, subject: m.subject, attachments: m.attachments?.map((a) => a.name),
            bytes: m.attachments?.map((a) => Buffer.from(a.content, 'base64').length),
          }))));
          return;
        }
        // a fresh one-time enrolment code for a role (codes expire after about an hour)
        const m = /^\/code\?role=([a-z_]+)$/.exec(req.url ?? '');
        if (req.method === 'GET' && m && (m[1]! in co.userIds)) {
          const code = await adminEnrolment(t.db, { companyId: co.companyId, userId: co.userIds[m[1] as keyof typeof co.userIds], isShop: false, label: `fc ${m[1]}` });
          res.end(code);
          return;
        }
        res.end('ok');
      } catch (e) {
        res.statusCode = 500;
        res.end(String(e));
      }
    })();
  });
}).listen(CONTROL_PORT, '127.0.0.1');

writeFileSync(STATE_FILE, JSON.stringify({ codes, companyId: co.companyId, warehouse: c.cat.warehouse, warehouse2: seeded.warehouse2, wood: c.cat.wood, customer1: c.p.customer, supplier1: c.p.supplier, stats: seeded.stats, failures: seeded.failures }));
await app.listen({ host: '127.0.0.1', port: PORT });
console.log(`real API ready on ${PORT}`);
