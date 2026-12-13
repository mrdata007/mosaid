// Function test (production group): the REAL API (api/src) on a throw-away PGlite database holding a realistic company
// (40+ customers and suppliers, 60+ items, 2 warehouses, runs, projects, tenders, calculations in every state).
// Own ports (MOSAID_FT_API_PORT 8420, MOSAID_FT_CONTROL_PORT 8421). Invented data only; nothing is kept after it stops.
// Run: node ../api/node_modules/tsx/dist/cli.mjs e2e/functions-production/server.ts
import { randomBytes, randomUUID } from 'node:crypto';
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
import { seedCatalog, seedCompany, seedPartners, ROLES, type Role } from '../../../db/src/seed.js';
import { createTestDb } from '../../../db/src/testing.js';
import { seedVolume, type Ctx } from './seed.js';
import { seedWork } from './seed2.js';

const PORT = Number(process.env.MOSAID_FT_API_PORT ?? 8420);
const CONTROL_PORT = Number(process.env.MOSAID_FT_CONTROL_PORT ?? 8421);
const ORIGIN = process.env.MOSAID_FT_WEB_ORIGIN ?? 'http://localhost:4420';
const STATE_FILE = process.env.MOSAID_FT_STATE ?? join(tmpdir(), 'mosaid-ft-production.json');
const PIN = '482913';

const t = await createTestDb();
const company = await seedCompany(t, 'Atelier Maghreb Menuiserie et Travaux');
const partners = await seedPartners(t, company);
const catalog = await seedCatalog(t, company.companyId);
await t.asAdmin(async (q) => {
  await q(
    `UPDATE company_legal_details SET legal_form = 'SARL', capital_text = '100 000 DH', tax_id = '12345678', trade_register = '100001',
            trade_register_city = 'Casablanca', professional_tax = '200001', cnss_number = '1234567', address = '10 Rue Atlas, Casablanca'
      WHERE company_id = $1`,
    [company.companyId],
  );
  await q('UPDATE companies SET invoicing_live = true WHERE id = $1', [company.companyId]);
  await q(`UPDATE customers SET address = '20 Rue Client', payment_terms_days = 30 WHERE company_id = $1 AND id = $2`, [company.companyId, partners.customer]);
});
const pepper = randomBytes(32).toString('hex');
const pins = makePinHasher(pepper, { cost: 1024 });
let shiftMs = 0;
const now = () => new Date(Date.now() + shiftMs);

const filesDir = mkdtempSync(join(tmpdir(), 'mosaid-ft-files-'));
const files = diskStore(filesDir);
const app = buildServer({
  now,
  files,
  db: singleConnectionPool(t.db),
  config: {
    databaseUrl: 'pglite://memory', host: '127.0.0.1', port: PORT, dbPoolMax: 1, logLevel: 'warn', trustProxy: false, pinPepper: pepper,
    authIpMax: 100000, authDeviceMax: 100000, enrolIpMax: 100000, opIpMax: 1000000, filesIpMax: 100000, healthIpMax: 100000,
    filesDir, webOrigins: [ORIGIN], cookieSecure: false, filesMasterKey: parseMasterKey(randomBytes(32).toString('base64'), 'ft'),
  },
  pins,
});
await app.ready();

// -- in-process client (Bearer): used by the seed and by the control server
const post = async (url: string, payload: object, token?: string) => {
  const res = await app.inject({ method: 'POST', url, payload, headers: token ? { authorization: `Bearer ${token}` } : {} });
  return { status: res.statusCode, body: res.json() as Record<string, unknown> };
};
async function login(userId: string): Promise<string> {
  const code = await adminEnrolment(t.db, { companyId: company.companyId, userId, isShop: false, label: 'ft ' + userId });
  const secret = randomBytes(32).toString('base64url');
  const e = await post('/v1/auth/enrol', { code, deviceSecret: secret });
  if (e.status !== 200) throw new Error('enrol ' + JSON.stringify(e.body));
  const p = await post('/v1/auth/pin', { deviceSecret: secret, pin: PIN });
  if (p.status !== 200) throw new Error('pin ' + JSON.stringify(p.body));
  const l = await post('/v1/auth/login', { deviceSecret: secret, pin: PIN });
  if (l.status !== 200) throw new Error('login ' + JSON.stringify(l.body));
  return String(l.body.token);
}
const tokens = new Map<string, string>();
async function tokenFor(role: Role): Promise<string> {
  let tk = tokens.get(role);
  if (!tk) {
    tk = await login(company.userIds[role]);
    tokens.set(role, tk);
  }
  return tk;
}
const ctx: Ctx = {
  t,
  company,
  partners,
  catalog,
  sql: (sql, params = []) => t.asAdmin((q) => q(sql, params)) as never,
  raw: async (role, name, input = {}) => {
    let r = await post(`/v1/op/${name}`, input, await tokenFor(role));
    if (r.status === 401) {
      tokens.delete(role); // the session expired: sign in again once
      r = await post(`/v1/op/${name}`, input, await tokenFor(role));
    }
    return { status: r.status, body: r.body as { data?: unknown; code?: string } };
  },
  op: async (role, name, input = {}) => {
    const r = await ctx.raw(role, name, input);
    if (r.status !== 200) throw new Error(`${name} (${role}) ${r.status} ${JSON.stringify(r.body)}`);
    return r.body.data as never;
  },
};

const volume = await seedVolume(ctx);
const work = await seedWork(ctx, volume);
const seeded = { ...volume, ...work };

createServer((req, res) => {
  const url = new URL(req.url ?? '/', 'http://x');
  const done = (p: Promise<unknown>) =>
    p.then(
      (v) => {
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify(v ?? null));
      },
      (e: unknown) => {
        res.statusCode = 500;
        res.end(String(e));
      },
    );
  if (req.method === 'POST' && url.pathname === '/code') {
    const role = (url.searchParams.get('role') ?? 'owner') as Role;
    if (!ROLES.includes(role)) {
      res.statusCode = 400;
      res.end('bad role');
      return;
    }
    return done(adminEnrolment(t.db, { companyId: company.companyId, userId: company.userIds[role], isShop: false, label: 'ft browser ' + role }).then((code) => ({ code })));
  }
  if (req.method === 'POST' && url.pathname === '/shop-code') {
    // a shared shop phone: a shop account with the worker role (draft-only)
    return done(
      (async () => {
        const id = randomUUID();
        await t.asAdmin(async (q) => {
          await q("INSERT INTO users (id, display_name, is_shop_account) VALUES ($1, 'Tablette atelier', true)", [id]);
          await q('INSERT INTO memberships (company_id, user_id, role_id) VALUES ($1, $2, $3)', [company.companyId, id, company.roleIds.worker]);
        });
        return { code: await adminEnrolment(t.db, { companyId: company.companyId, userId: id, isShop: true, label: 'ft shop' }) };
      })(),
    );
  }
  if (req.method === 'POST' && url.pathname === '/sql') {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      const { sql, params } = JSON.parse(body) as { sql: string; params?: unknown[] };
      done(t.asAdmin((q) => q(sql, params ?? [])));
    });
    return;
  }
  if (req.method === 'POST' && url.pathname === '/op') {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      const { role, name, input } = JSON.parse(body) as { role: Role; name: string; input?: object };
      done(ctx.raw(role, name, input ?? {}));
    });
    return;
  }
  if (req.method === 'POST' && url.pathname === '/advance') {
    shiftMs += Number(url.searchParams.get('ms') ?? 0);
    return done(Promise.resolve({ shiftMs }));
  }
  if (url.pathname === '/state') return done(Promise.resolve(seeded));
  res.end('ok');
}).listen(CONTROL_PORT, '127.0.0.1');

writeFileSync(STATE_FILE, JSON.stringify({ companyId: company.companyId, userIds: company.userIds, roleIds: company.roleIds, pin: PIN, seeded }));
await app.listen({ host: '127.0.0.1', port: PORT });
console.log(`functions-production API ready on ${PORT}`);
