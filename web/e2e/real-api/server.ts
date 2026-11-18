// The real API (W4 routes, unchanged code from api/src) on a throw-away in-memory database (PGlite, all
// db/migrations applied), for `npm run e2e:api`. Invented company only; nothing is kept after it stops.
// Run with api's tsx: node ../api/node_modules/tsx/dist/cli.mjs e2e/real-api/server.ts
import { randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { makePinHasher } from '../../../api/src/auth/pin.js';
import { adminEnrolment } from '../../../api/src/cli/create-company.js';
import { singleConnectionPool } from '../../../api/src/db.js';
import { buildServer } from '../../../api/src/server.js';
import { seedCompany } from '../../../db/src/seed.js';
import { createTestDb } from '../../../db/src/testing.js';

const PORT = 8080;
const ORIGIN = 'http://localhost:4173';
const STATE_FILE = join(tmpdir(), 'mosaid-real-api-e2e.json');

const t = await createTestDb();
const company = await seedCompany(t, 'Atelier Démo E2E');
const owner = company.userIds.owner;
const pepper = randomBytes(32).toString('hex');

// Test clock: the harness (not the API) moves the API clock forward so the step-up window expires.
// The database keeps real time, so the test resets the shift before the PIN is sent again.
let shiftMs = 0;
const now = () => new Date(Date.now() + shiftMs);
createServer((req, res) => {
  const m = /^\/advance\?ms=(\d+)$/.exec(req.url ?? '');
  if (req.method === 'POST' && m) shiftMs += Number(m[1]);
  if (req.method === 'POST' && req.url === '/reset') shiftMs = 0;
  res.end(String(shiftMs));
}).listen(8081, '127.0.0.1');

const app = buildServer({
  now,
  db: singleConnectionPool(t.db),
  config: {
    databaseUrl: 'pglite://memory',
    host: '127.0.0.1',
    port: PORT,
    dbPoolMax: 1,
    logLevel: 'warn',
    trustProxy: false,
    pinPepper: pepper,
    authIpMax: 1000,
    authDeviceMax: 1000,
    enrolIpMax: 1000,
    opIpMax: 1000,
    filesIpMax: 1000,
    healthIpMax: 1000,
    filesDir: mkdtempSync(join(tmpdir(), 'mosaid-e2e-files-')),
    webOrigins: [ORIGIN],
    cookieSecure: false, // dev mode on loopback only (plain cookie names, still httpOnly + SameSite=Strict)
  },
  pins: makePinHasher(pepper, { cost: 1024 }),
});
await app.listen({ host: '127.0.0.1', port: PORT });

// A second device of the owner (a phone, Bearer): the browser will revoke it, a step-up operation.
const phoneCode = await adminEnrolment(t.db, { companyId: company.companyId, userId: owner, isShop: false, label: 'e2e phone' });
const enrolled = await app.inject({
  method: 'POST',
  url: '/v1/auth/enrol',
  payload: { code: phoneCode, deviceSecret: randomBytes(32).toString('base64url') },
});
const phoneDeviceId = String((enrolled.json() as { deviceId: string }).deviceId);

// The link the admin would send for this computer.
const webCode = await adminEnrolment(t.db, { companyId: company.companyId, userId: owner, isShop: false, label: 'e2e browser' });

writeFileSync(STATE_FILE, JSON.stringify({ webCode, phoneDeviceId }));
console.log(`real API ready on ${PORT}`);
