import { randomBytes, randomUUID } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import Fastify from 'fastify';
import { seedCatalog, seedCompany } from '../../../db/src/seed.js';
import { createTestDb } from '../../../db/src/testing.js';
import { adminEnrolment } from '../../src/cli/create-company.js';
import { parsePublishTermsArgs, publishTerms } from '../../src/cli/publish-terms.js';
import { buildServer } from '../../src/server.js';
import { parseMasterKey } from '../../src/files/crypto.js';
import { termsIpHash } from '../../src/terms/routes.js';
import { adminApp, newStaff } from '../admin-helpers.js';
import { poolFor, testConfig } from '../helpers.js';
import { registerHunt, type ConvertedHunt } from './register.js';

const dir = process.env.R4_RUN_DIR!;
const web = 'http://127.0.0.1:4395';
const adminOrigin = 'http://127.0.0.1:4397';
const t = await createTestDb();
const pool = poolFor(t);
const config = testConfig({ webOrigins: [web], publicSiteOrigins: [web], cookieSecure: false,
  passwordIpMax: 1000, demoIpMaxPerHour: 1000, filesDir: join(dir, 'files'),
  filesMasterKey: parseMasterKey(randomBytes(32).toString('base64'), 'release'), pinPepper: randomBytes(32).toString('hex') });
const app = buildServer({ db: pool, config });
const admin = (await adminApp(pool, { pinPepper: config.pinPepper, appUrl: web,
  adminOrigin, adminDomain: new URL(adminOrigin).host })).app;
const staff = await newStaff(t, 'release-hunter', 'admin', { temporary: false });
const auth = await admin.inject({ method: 'POST', url: '/admin/v1/login',
  headers: { host: new URL(adminOrigin).host, origin: adminOrigin, 'x-mosaid-admin': '1' },
  payload: { email: staff.email, password: staff.password } });
if (auth.statusCode !== 200 || !auth.cookies[0]) throw new Error('Fixture staff login failed');
const cookie = auth.cookies[0].name + '=' + auth.cookies[0].value;
// 1494: a new access sheet, the payment account and a suspension are behind the staff PIN. The fixture admin chooses
// one through the real route (choosing it counts as typed for 60 minutes), so the specs exercise the gate, not skip it.
const pinSet = await admin.inject({ method: 'POST', url: '/admin/v1/pin/set',
  headers: { host: new URL(adminOrigin).host, origin: adminOrigin, 'x-mosaid-admin': '1', cookie },
  payload: { pin: '582941', password: staff.password } });
if (pinSet.statusCode !== 200) throw new Error('Fixture staff PIN failed: ' + pinSet.body);

// Only test populations used by the focused R2/trial specs. Hunt companies always come through the public form.
const co = await seedCompany(t, 'R2 catalogue', { acceptAiData: false });
const cat = await seedCatalog(t, co.companyId);
await t.db.query("INSERT INTO role_permissions (company_id,role_id,permission_code) VALUES ($1,$2,'stock.view_movements') ON CONFLICT DO NOTHING", [co.companyId, co.roleIds.checker]);
const trial = await seedCompany(t, 'R4 trial', { acceptAiData: false });
const terms = await seedCompany(t, 'R2 terms', { acceptAiData: false });
const enrol = (companyId: string, userId: string) => adminEnrolment(t.db, { companyId, userId, isShop: false, label: 'release browser' });
const token = randomUUID();
const ctl = Fastify();
ctl.addHook('onRequest', async (req, reply) => {
  if (req.headers['x-release-fixture'] !== token) return reply.code(403).send();
});
ctl.post('/register-hunt', async (req) => {
  await registerHunt(t.db, req.body as ConvertedHunt);
  return { ok: true };
});
ctl.post('/enrol/:who', async (req) => {
  const { who } = req.params as { who: string };
  if (who === 'trial') return { code: await enrol(trial.companyId, trial.userIds.owner) };
  if (who === 'terms') return { code: await enrol(terms.companyId, terms.userIds.owner) };
  if (who === 'owner' || who === 'checker') return { code: await enrol(co.companyId, co.userIds[who]) };
  throw new Error('Unknown fixture');
});
/** 1632: the first trial end that is locked without read-only days (a date fixed by the migration in a real database). */
const trialsLockFrom = (day: string) =>
  t.db.query(`CREATE OR REPLACE FUNCTION app._trial_lock_from() RETURNS date LANGUAGE sql IMMUTABLE SET search_path = pg_catalog AS $$ SELECT '${day}'::date $$`);
ctl.post('/trial/:age', async (req) => {
  const age = Number((req.params as { age: string }).age);
  if (![0, 6, 7, 22, 23, 29, 30, 31, 36, 37, 52, 53, 59, 60, 61].includes(age)) throw new Error('Unknown trial day');
  await trialsLockFrom('2000-01-01'); // 1632: this company follows the rule of the new sign-ups
  // Move both dates by the same duration. Preserve the trial length assigned by the product.
  await t.db.query(`UPDATE companies SET trial_ends_on = trial_ends_on + (app._casablanca_day(now()) - $2::int - app._casablanca_day(created_at)),
    created_at = (app._casablanca_day(now()) - $2::int + TIME '12:00') AT TIME ZONE 'Africa/Casablanca' WHERE id = $1`, [trial.companyId, age]);
  return { ok: true };
});
ctl.post('/terms-evidence', async () => t.db.query(
  `SELECT a.kind, a.lang, d.id IS NOT NULL AS "enrolledDevice", a.ip_hash=$3 AS "matchesKeyedIp"
   FROM terms_acceptances a LEFT JOIN enrolled_devices d ON (d.id,d.company_id,d.user_id)=(a.device_id,a.company_id,a.user_id)
   WHERE a.company_id=$1 AND a.user_id=$2 AND a.version=1 ORDER BY a.kind`,
  [terms.companyId, terms.userIds.owner, termsIpHash(config.pinPepper, '127.0.0.1')]));
ctl.post('/terms-access/:state', async (req) => {
  const { state } = req.params as { state: string };
  if (state !== 'expired' && state !== 'blocked') throw new Error('Unknown fixture state');
  await trialsLockFrom('infinity'); // the terms pages in both states: a trial from before 1632 keeps its read-only days
  await t.db.query("UPDATE companies SET plan_state = 'trial', trial_ends_on = app._casablanca_day(now()) - $2::int WHERE id = $1", [terms.companyId, state === 'expired' ? 1 : 31]);
  return { ok: true };
});
ctl.post('/terms/:version', async (req) => {
  const version = Number((req.params as { version: string }).version);
  if (![1, 2].includes(version)) throw new Error('Unknown fixture version');
  for (const kind of version === 1 ? ['cgu', 'ai_data'] : ['cgu']) {
    await publishTerms(t.db, parsePublishTermsArgs(['--kind', kind, '--version', String(version), '--required-for', 'owner',
      '--title-fr', 'Texte ' + kind, '--title-ar', 'نص ' + kind,
      '--summary-fr', 'Résumé ' + kind, '--summary-ar', 'ملخص ' + kind,
      '--checkbox-fr', 'Accord ' + kind, '--checkbox-ar', 'موافقة ' + kind,
      '--body-fr', 'fr', '--body-ar', 'ar',
      ...(kind === 'ai_data' ? ['--popup-fr', 'Accord IA', '--popup-ar', 'موافقة'] : [])]),
      (lang) => (lang === 'fr' ? 'Texte de test ' : 'نص تجريبي ') + version);
  }
  return { ok: true };
});
const controlOrigin = await ctl.listen({ host: '127.0.0.1', port: 0 });
writeFileSync(join(dir, 'local.json'), JSON.stringify({ cookie, token, cat, controlOrigin }), { mode: 0o600, flag: 'wx' });
await admin.listen({ host: '127.0.0.1', port: 4397 });
await app.listen({ host: '127.0.0.1', port: 4396 });
