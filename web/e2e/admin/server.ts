// The admin dashboard e2e (plan 2026-11-20-admin-dashboard §9), for `npm run e2e:admin`: the REAL customer API and
// the REAL admin program (api/src, unchanged code) on ONE throw-away in-memory database (PGlite, all db/migrations).
// Both share one connection pool (one PGlite connection behind its lock: two pools would mix transactions).
// The admin config goes through loadAdminConfig (the production parser): ADMIN_ORIGIN is the admin preview's
// http://localhost origin (allowed on loopback outside production), so the guard, the __Host- cookie and the
// Origin / Host / X-Mosaid-Admin checks run exactly as in production. Invented data only; nothing is kept.
// Run with api's tsx: node ../api/node_modules/tsx/dist/cli.mjs e2e/admin/server.ts
import { randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadAdminConfig } from '../../../api/src/admin/config.js';
import { makeCredentialOnboarding } from '../../../api/src/admin/onboarding-credential.js';
import { makeStaffHasher } from '../../../api/src/admin/secrets.js';
import { buildAdminServer } from '../../../api/src/admin/server.js';
import { makePasswordHasher } from '../../../api/src/auth/password.js';
import { makePinHasher } from '../../../api/src/auth/pin.js';
import { adminEnrolment } from '../../../api/src/cli/create-company.js';
import { createStaff } from '../../../api/src/cli/staff.js';
import { singleConnectionPool } from '../../../api/src/db.js';
import { parseMasterKey } from '../../../api/src/files/crypto.js';
import { buildServer } from '../../../api/src/server.js';
import { seedCompany } from '../../../db/src/seed.js';
import { createTestDb } from '../../../db/src/testing.js';

// Own ports (other sessions run e2e on 8080 / 8081 / 4173 on this PC); playwright.admin.config.ts uses the same.
const API_PORT = Number(process.env.MOSAID_ADMIN_E2E_API_PORT ?? 8190);
const ADMIN_PORT = Number(process.env.MOSAID_ADMIN_E2E_ADMIN_PORT ?? 8191);
const CONTROL_PORT = Number(process.env.MOSAID_ADMIN_E2E_CONTROL_PORT ?? 8192);
const APP_ORIGIN = process.env.MOSAID_ADMIN_E2E_APP_ORIGIN ?? 'http://localhost:4193';
const ADMIN_ORIGIN = process.env.MOSAID_ADMIN_E2E_ADMIN_ORIGIN ?? 'http://localhost:4194';
const STATE_FILE = join(tmpdir(), 'mosaid-admin-e2e.json');

const t = await createTestDb();
const pool = singleConnectionPool(t.db);
// Throw-away secrets for this run only (never in git): staff pepper and the customer PIN / password pepper.
const staffPepper = randomBytes(32).toString('hex');
const pinPepper = randomBytes(32).toString('hex');

// --- invented data -------------------------------------------------------------------------------------------
// Staff, made by the real CLI function (temporary password). 'first' keeps it (scenario 1: forced change); the
// others are marked as already changed, the way a staff member is after the first login.
const staffHasher = makeStaffHasher(staffPepper);
const mk = async (key: string, name: string, role: 'admin' | 'lecture', temporary: boolean) => {
  const s = await createStaff(t.db, staffHasher, { email: `${key}@mosaid.test`, name, role });
  if (!temporary) await t.db.query('UPDATE staff.staff_users SET pw_temporary = false WHERE id = $1', [s.id]);
  return { email: s.email, password: s.temporaryPassword };
};
const staff = {
  first: await mk('premier', 'Premier Admin', 'admin', true),
  admin: await mk('admin', 'Admin Essai', 'admin', false),
  lecture: await mk('lecture', 'Lecture Essai', 'lecture', false),
  idle: await mk('veille', 'Admin Veille', 'admin', false),
};

// Companies. "Menuiserie Essai Fini": trial ended 5 days ago (read-only) -> scenario 2 extends it.
const ended = await seedCompany(t, 'Menuiserie Essai Fini');
await t.asAdmin((q) => q(`UPDATE companies SET plan_state = 'trial', trial_ends_on = app._casablanca_day(now()) - 5 WHERE id = $1`, [ended.companyId]));
// "Atelier Verrou E2E": its owner is signed in to the customer app, then the company is locked (scenario 3).
const lockCo = await seedCompany(t, 'Atelier Verrou E2E');
// "Bureau Mur E2E": a customer session for the wall (scenario 6).
const wallCo = await seedCompany(t, 'Bureau Mur E2E');
// "IA Gamma E2E": AI usage this month (scenario 4): 2 calls, 1 ok, 1 failed, 3 600 tokens, 5.00 USD.
const aiCo = await seedCompany(t, 'IA Gamma E2E');
await t.asAdmin(async (q) => {
  await q('SET LOCAL session_replication_role = replica');
  for (const [task, model, cost, outcome] of [
    ['tender_read', 'claude-sonnet-5-5', 4_000_000, 'ok'],
    ['tender_go', 'claude-haiku-5-5', 1_000_000, 'echec'],
  ] as const) {
    await q(
      `INSERT INTO public.ai_usage (company_id, task, proposal_id, model, input_tokens, output_tokens, cost_micro_usd, outcome, user_id)
       VALUES ($1, $2, gen_random_uuid(), $3, 1500, 300, $4, $5, $6)`,
      [aiCo.companyId, task, model, cost, outcome, aiCo.userIds.owner],
    );
  }
});

// Demo requests (scenario 5): one plain, one holding a spreadsheet formula (the export neutralises it).
for (const [first, last, email, company, ice, minutes] of [
  ['Nadia', 'Prospect', 'nadia.prospect@exemple.test', 'Prospect Nadia SARL', '000000000000201', 20],
  ['=SOMME(A1)', 'Formule', 'formule@exemple.test', 'Formule SARL', '000000000000202', 10],
] as const) {
  await t.db.query(
    `INSERT INTO public.demo_requests (first_name, last_name, email, company_size, company_name, ice, created_at)
     VALUES ($1, $2, $3, '11-50', $4, $5, now() - make_interval(mins => $6))`,
    [first, last, email, company, ice, minutes],
  );
}

// Browser links (enrolment codes) for the customer app: the locked company's owner, the wall company's owner.
const codes = {
  lock: await adminEnrolment(t.db, { companyId: lockCo.companyId, userId: lockCo.userIds.owner, isShop: false, label: 'e2e admin lock' }),
  wall: await adminEnrolment(t.db, { companyId: wallCo.companyId, userId: wallCo.userIds.owner, isShop: false, label: 'e2e admin wall' }),
};

// --- test control (loopback only): what the browser cannot do --------------------------------------------------
// POST /age-staff?email=…: the staff member's open sessions were last seen 13 hours ago. The idle limit (12 h) is
// fixed inside the database (staff.session / staff._require): the session is aged instead of waiting 12 hours.
createServer((req, res) => {
  const age = /^\/age-staff\?email=([^&]+)$/.exec(req.url ?? '');
  if (req.method === 'POST' && age) {
    t.asAdmin((q) =>
      q(
        `UPDATE staff.sessions s SET last_seen_at = now() - interval '13 hours', created_at = now() - interval '13 hours'
           FROM staff.staff_users u WHERE u.id = s.staff_id AND u.email = $1 AND s.revoked_at IS NULL`,
        [decodeURIComponent(age[1]!)],
      ),
    ).then(
      () => res.end('ok'),
      (e: unknown) => {
        res.statusCode = 500;
        res.end(String(e));
      },
    );
    return;
  }
  res.statusCode = 404;
  res.end();
}).listen(CONTROL_PORT, '127.0.0.1');

// --- the customer API -------------------------------------------------------------------------------------------
const api = buildServer({
  db: pool,
  config: {
    databaseUrl: 'pglite://memory',
    host: '127.0.0.1',
    port: API_PORT,
    dbPoolMax: 1,
    logLevel: 'warn',
    trustProxy: false,
    pinPepper,
    authIpMax: 1000,
    authDeviceMax: 1000,
    enrolIpMax: 1000,
    opIpMax: 1000,
    filesIpMax: 1000,
    healthIpMax: 1000,
    passwordIpMax: 1000,
    filesDir: mkdtempSync(join(tmpdir(), 'mosaid-admin-e2e-files-')),
    webOrigins: [APP_ORIGIN],
    cookieSecure: false, // as e2e/real-api: plain cookie names on loopback, still httpOnly + SameSite=Strict
    filesMasterKey: parseMasterKey(randomBytes(32).toString('base64'), 'e2e'),
  },
  pins: makePinHasher(pinPepper, { cost: 1024 }),
  passwords: makePasswordHasher(pinPepper),
});
await api.listen({ host: '127.0.0.1', port: API_PORT });

// --- the admin program ------------------------------------------------------------------------------------------
// The production parser; only the rate limits are raised (one IP, many logins in a run).
const config = loadAdminConfig({
  DATABASE_ADMIN_API_URL: 'postgres://erp_admin@pglite.invalid/e2e',
  HOST: '127.0.0.1',
  PORT: String(ADMIN_PORT),
  LOG_LEVEL: 'warn',
  STAFF_PEPPER: staffPepper,
  PIN_PEPPER: pinPepper,
  WEB_APP_URL: APP_ORIGIN,
  ADMIN_ORIGIN,
  ADMIN_LOGIN_IP_MAX_PER_MIN: '1000',
  ADMIN_LOGIN_EMAIL_MAX_PER_MIN: '1000',
  ADMIN_IP_MAX_PER_MIN: '100000',
  // Invented seller identity so the virement activation / payment success path works (the gate refuses without RC, ICE and IF).
  RISMA_RC: '000001',
  RISMA_ICE: '000000000000099',
  RISMA_IF: '00000099',
  RISMA_PATENTE: '00000001',
  RISMA_CNSS: '0000001',
});
const onboarding = await makeCredentialOnboarding(config.pinPepper);
const admin = buildAdminServer({ db: pool, config, hasher: staffHasher, onboarding });

writeFileSync(
  STATE_FILE,
  JSON.stringify({
    staff,
    companies: { ended: ended.companyId, lock: lockCo.companyId, wall: wallCo.companyId, ai: aiCo.companyId },
    codes,
    ports: { api: API_PORT, admin: ADMIN_PORT, control: CONTROL_PORT },
  }),
);
// Last: Playwright waits for the admin health check, so the state file exists before any test runs.
await admin.listen({ host: config.host, port: config.port });
console.log(`admin e2e: customer API ${API_PORT}, admin program ${ADMIN_PORT}`);
