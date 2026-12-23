// The admin dashboard e2e (plan 2026-11-20-admin-dashboard §9), for `npm run e2e:admin`: the REAL customer API and
// the REAL admin program (api/src, unchanged code) on ONE throw-away in-memory database (PGlite, all db/migrations).
// Both share one connection pool (one PGlite connection behind its lock: two pools would mix transactions).
// The admin config goes through loadAdminConfig (the production parser): ADMIN_ORIGIN is the admin preview's
// http://localhost origin (allowed on loopback outside production), so the guard, the __Host- cookie and the
// Origin / Host / X-Mosaid-Admin checks run exactly as in production. Invented data only; nothing is kept.
// Run with api's tsx: node ../api/node_modules/tsx/dist/cli.mjs e2e/admin/server.ts
import { createHmac, randomBytes } from 'node:crypto';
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
import { FakeWhatsAppProvider, WhatsAppProviderError, type SendTextRequest } from '../../../api/src/whatsapp/provider.js';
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

// WhatsApp (scenario 10): the webhook is on, signed with a throw-away secret; the provider is the fake one, so nothing
// ever leaves this PC. next = how the next answer of the team ends.
const waSecret = randomBytes(32).toString('hex');
const WA_NUMBER_ID = '123456789012345';
class E2eWhatsApp extends FakeWhatsAppProvider {
  next: 'ok' | 'refused' | 'cut' = 'ok';
  override async sendText(req: SendTextRequest, signal: AbortSignal) {
    const how = this.next;
    this.next = 'ok';
    if (how === 'refused') throw new WhatsAppProviderError('upstream_error', 400, '131026');
    if (how === 'cut') throw new WhatsAppProviderError('upstream_error');
    return super.sendText(req, signal);
  }
}
const whatsapp = new E2eWhatsApp();
/** What Meta would post: { messages, contacts, statuses }, signed. files: { mediaId: base64 } the fake can hand over. */
async function metaPosts(value: { files?: Record<string, string> } & Record<string, unknown>): Promise<number> {
  const { files, ...rest } = value;
  for (const [id, b64] of Object.entries(files ?? {})) whatsapp.seedMedia(id, { bytes: Buffer.from(b64, 'base64'), reportedMime: 'application/octet-stream' });
  const body = JSON.stringify({ object: 'whatsapp_business_account', entry: [{ changes: [{ field: 'messages', value: { metadata: { phone_number_id: WA_NUMBER_ID }, ...rest } }] }] });
  const r = await fetch(`http://127.0.0.1:${API_PORT}/webhooks/whatsapp`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-hub-signature-256': `sha256=${createHmac('sha256', waSecret).update(body).digest('hex')}` },
    body,
  });
  return r.status;
}
const bodyOf = async (req: AsyncIterable<Buffer>): Promise<string> => {
  const parts: Buffer[] = [];
  for await (const c of req) parts.push(c);
  return Buffer.concat(parts).toString('utf8');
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
  // WhatsApp: POST /wa (a webhook, signed here) · GET /wa/sent (what left, with our ids) · POST /wa/next?refused|cut ·
  // POST /wa/age?phone=… (his last message is 25 hours old)
  const url = new URL(req.url ?? '/', 'http://control');
  const wa = async (): Promise<string | null> => {
    if (req.method === 'POST' && url.pathname === '/wa') return String(await metaPosts(JSON.parse(await bodyOf(req)) as Record<string, unknown>));
    if (req.method === 'GET' && url.pathname === '/wa/sent') return JSON.stringify({ texts: whatsapp.sentTexts, ids: whatsapp.callbackData.slice(-1) });
    if (req.method === 'POST' && url.pathname === '/wa/next') {
      whatsapp.next = url.searchParams.has('refused') ? 'refused' : 'cut';
      return 'ok';
    }
    if (req.method === 'POST' && url.pathname === '/wa/age') {
      await t.asAdmin((q) => q(`UPDATE staff.wa_messages SET at = now() - interval '25 hours' WHERE direction = 'in' AND from_phone = $1`, [`+${url.searchParams.get('phone')}`]));
      return 'ok';
    }
    return null;
  };
  wa().then(
    (answer) => {
      if (answer === null) res.statusCode = 404;
      res.end(answer ?? undefined);
    },
    (e: unknown) => {
      res.statusCode = 500;
      res.end(String(e));
    },
  );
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
    whatsappWebhook: 'on',
    whatsappSalesBot: 'on',
    whatsappAppSecret: waSecret,
    whatsappVerifyToken: randomBytes(16).toString('hex'),
    whatsappPhoneNumberId: WA_NUMBER_ID,
  },
  whatsappProvider: whatsapp,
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
