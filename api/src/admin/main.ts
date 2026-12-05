// Admin program entry (`npm run start:admin`): read its config, open its pool (erp_admin), listen.
// Its own process and port (8081); only Caddy's admin site reaches it. Stops cleanly on SIGINT / SIGTERM.
import { pgPool } from '../db.js';
import { loadAdminConfig, type AdminConfig } from './config.js';
import { startActivationJob } from './activation-job.js';
import { httpActivationMailer } from './activation-mail.js';
import { makeCredentialOnboarding } from './onboarding-credential.js';
import { buildAdminServer } from './server.js';

let config: AdminConfig;
try {
  config = loadAdminConfig(process.env);
} catch (e) {
  // Names variables only (config.ts), never values.
  console.error((e as Error).message);
  process.exit(1);
}

// Slice A8: with PIN_PEPPER, the argon2 self-test runs first (fail closed, as the customer API).
const onboarding = await makeCredentialOnboarding(config.pinPepper);
const db = pgPool(config.databaseUrl, config.dbPoolMax);
// 1380: the activation e-mails (link, reminders at 48 h and 24 h before expiry, expired note) need the Brevo settings.
const activationMailer = httpActivationMailer(config.activationMail);
const app = buildAdminServer({ db, config, onboarding, activationMailer });
console.log(`admin_ip_allow_list: ${config.allowIps ? 'on' : 'off'}`);
console.log(`admin_onboarding: ${onboarding ? 'on' : 'off'}`);
console.log(`admin_activation_mail: ${activationMailer.live ? 'on' : 'off'}`);
const stopJob = config.activationJob
  ? startActivationJob({ pool: db, mailer: activationMailer, appUrl: config.appUrl, log: app.log })
  : () => {};
console.log(`admin_activation_job: ${config.activationJob ? 'on' : 'off'}`);

const stop = async () => {
  stopJob();
  await app.close();
  await db.end();
  process.exit(0);
};
process.on('SIGINT', () => void stop());
process.on('SIGTERM', () => void stop());

await app.listen({ host: config.host, port: config.port });
