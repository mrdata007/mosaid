// Function-test harness (2026-12-11): the REAL API (api/src) on a throw-away in-memory PGlite database, one invented company
// with every role. Ports come from env (E2E_API_PORT, E2E_CONTROL_PORT, E2E_WEB_ORIGIN, E2E_STATE_FILE).
// Run: node ../api/node_modules/tsx/dist/cli.mjs e2e/functions/server.ts   (from web/)
// Extra control endpoints (loopback only): POST /sql {sql, params} runs as admin and returns the rows.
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
import { seedCatalog, seedCompany, seedPartners } from '../../../db/src/seed.js';
import { createTestDb } from '../../../db/src/testing.js';

const PORT = Number(process.env.E2E_API_PORT ?? 8410);
const CONTROL_PORT = Number(process.env.E2E_CONTROL_PORT ?? 8411);
const ORIGIN = process.env.E2E_WEB_ORIGIN ?? 'http://localhost:4410';
const STATE_FILE = process.env.E2E_STATE_FILE ?? join(tmpdir(), 'mosaid-fn-ventes.json');

const t = await createTestDb();
const company = await seedCompany(t, 'Atelier Chaouia SARL');
const partners = await seedPartners(t, company);
const catalog = await seedCatalog(t, company.companyId);
const pepper = randomBytes(32).toString('hex');
const pins = makePinHasher(pepper, { cost: 1024 });

// A second clock: the harness can move the API clock (documents "dated across 6 months" are done by SQL instead).
let shiftMs = 0;
const now = () => new Date(Date.now() + shiftMs);

// Nothing leaves the machine: every e-mail the app "sends" lands here (GET /outbox on the control port).
const outbox: import('../../../api/src/mail/types.js').OutMail[] = [];
const mailer = { live: true as const, async send(m: import('../../../api/src/mail/types.js').OutMail) { outbox.push(m); } };

const readBody = (req: import('node:http').IncomingMessage) =>
  new Promise<string>((resolve) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
  });

createServer((req, res) => {
  const m = /^\/advance\?ms=(\d+)$/.exec(req.url ?? '');
  if (req.method === 'POST' && m) shiftMs += Number(m[1]);
  if (req.method === 'POST' && req.url === '/reset') shiftMs = 0;
  if (req.method === 'POST' && req.url === '/sql') {
    void readBody(req).then(async (raw) => {
      try {
        const body = JSON.parse(raw) as { sql?: string; params?: unknown[]; statements?: { sql: string; params?: unknown[] }[] };
        // one transaction; "replica" = a statement list that must skip the immutability triggers (date shifts only)
        const rows = await t.asAdmin(async (q) => {
          if (body.statements) {
            await q('SET LOCAL session_replication_role = replica');
            let last: unknown[] = [];
            for (const s of body.statements) last = await q(s.sql, s.params ?? []);
            await q('SET LOCAL session_replication_role = origin');
            return last;
          }
          return q(body.sql as string, body.params ?? []);
        });
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify(rows));
      } catch (e) {
        res.statusCode = 500;
        res.end(String(e));
      }
    });
    return;
  }
  if (req.method === 'GET' && req.url === '/outbox') {
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify(outbox.map((m) => ({ to: m.to, subject: m.subject, text: m.text, fromName: m.fromName, replyTo: m.replyTo, attachments: (m.attachments ?? []).map((a) => ({ name: a.name, bytes: a.content.length })) }))));
    return;
  }
  res.end(String(shiftMs));
}).listen(CONTROL_PORT, '127.0.0.1');

const filesDir = mkdtempSync(join(tmpdir(), 'mosaid-fn-files-'));
const files = diskStore(filesDir);
const app = buildServer({
  now,
  files,
  mailer,
  portalMailer: mailer,
  db: singleConnectionPool(t.db),
  config: {
    databaseUrl: 'pglite://memory',
    host: '127.0.0.1',
    port: PORT,
    dbPoolMax: 1,
    logLevel: 'warn',
    trustProxy: false,
    pinPepper: pepper,
    authIpMax: 100000,
    authDeviceMax: 100000,
    enrolIpMax: 100000,
    opIpMax: 100000,
    filesIpMax: 100000,
    healthIpMax: 100000,
    filesDir,
    webOrigins: [ORIGIN],
    cookieSecure: false,
    filesMasterKey: parseMasterKey(randomBytes(32).toString('base64'), 'fn'),
  },
  pins,
  recoverySender: { async send() {} },
});

// Legal details + live invoicing for the main company (as the Top 12 setup does), so invoices can be confirmed.
await t.asAdmin(async (q) => {
  await q(
    `UPDATE company_legal_details
        SET legal_form = 'SARL', address = '12 Avenue Hassan II, Settat', tax_id = '12345678', phone = '+212 523 40 12 34',
            trade_register = '100001', trade_register_city = 'Settat', professional_tax = '200001', ice = '001234567000081', city = 'Settat', email = 'contact@atelier-chaouia.example'
      WHERE company_id = $1`,
    [company.companyId],
  );
  await q('UPDATE companies SET invoicing_live = true, prices_include_vat = false WHERE id = $1', [company.companyId]);
});

// Codes: several per role (one browser enrols once per code).
const roles = ['owner', 'admin', 'ventes', 'rep', 'finance', 'checker', 'comptable_lecture', 'magasin', 'achats', 'worker', 'office'] as const;
const codes: Record<string, string[]> = {};
for (const r of roles) {
  codes[r] = [];
  for (let i = 0; i < 4; i++)
    codes[r]!.push(await adminEnrolment(t.db, { companyId: company.companyId, userId: company.userIds[r], isShop: false, label: `fn ${r} ${i}` }));
}

writeFileSync(
  STATE_FILE,
  JSON.stringify({ companyId: company.companyId, userIds: company.userIds, roleIds: company.roleIds, customerId: partners.customer, supplierId: partners.supplier, catalog, codes }),
);
await app.listen({ host: '127.0.0.1', port: PORT });
console.log(`fn API ready on ${PORT}`);
