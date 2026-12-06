// `npm run send-billing-mails -- [--dry-run [--day YYYY-MM-DD]]`
// The billing e-mails (migration 1455): trial ending, renewal, payment overdue, the last warning before read-only. NOT part of
// the API process. Started once a day by deploy/systemd/mosaid-billing-mails.timer (09:00 Casablanca, after the 08:00 customer
// mails), or by hand: deploy/mosaid.sh billing-mails [--dry-run].
// Environment:
//   DATABASE_ADMIN_URL   the migration login (erp_migrator): the job runs every statement as app_mailer (SET LOCAL ROLE).
//   RECOVERY_EMAIL_*     the Brevo settings (the same as the activation mails) and MAIL_TEMPLATE_IDS, the template ids
//                        (trial-ends-7d-fr, renewal-reminder-ar, ...). No provider: preview only. No id for a template: that
//                        e-mail is not sent (counted as noTemplate).
// --dry-run: everything is read, nothing is claimed or sent; with --day the list of a coming day is shown (preview only).
// Each e-mail is sent at most once per company and event (app.billing_mail_log). Test companies are left out. These are service
// e-mails from RISMA to the owner: the company's own mail switch (master_on) does not apply. Prints counts only (never an address or a name).
// Exit code 0 = ran; 1 = configuration error; 2 = a send failed or is unknown (systemd then raises the alert).
import { pathToFileURL } from 'node:url';
import { providerFromEnv } from '../auth/recovery-http.js';
import { runBillingMails } from '../mail/billing-mails.js';
import { lifecycleConfigFromEnv } from '../mail/lifecycle-send.js';
import { httpTemplateMailer } from '../mail/template-send.js';
import { openAdminDb, requireEnv } from './pg-db.js';

export function parseBillingArgs(argv: string[]): { dryRun: boolean; day?: string } {
  const a = [...argv];
  let dryRun = false;
  let day: string | undefined;
  while (a.length > 0) {
    const x = a.shift();
    if (x === '--dry-run') dryRun = true;
    else if (x === '--day') {
      day = a.shift();
      if (day === undefined || !/^\d{4}-\d{2}-\d{2}$/.test(day) || Number.isNaN(Date.parse(`${day}T00:00:00Z`))) throw new Error('invalid_input');
    } else throw new Error('invalid_input');
  }
  if (day !== undefined && !dryRun) throw new Error('invalid_input');
  return { dryRun, ...(day !== undefined ? { day } : {}) };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  let args: { dryRun: boolean; day?: string };
  let mailer;
  let lifecycleOn = false;
  try {
    args = parseBillingArgs(process.argv.slice(2));
    mailer = httpTemplateMailer(providerFromEnv('RECOVERY_EMAIL', process.env, false));
    lifecycleOn = lifecycleConfigFromEnv(process.env)?.url != null;
  } catch (err) {
    console.error(`config_invalid: ${err instanceof Error ? err.message : 'unknown'}`);
    console.error('usage: send-billing-mails [--dry-run [--day YYYY-MM-DD]]');
    process.exit(1);
  }
  const db = await openAdminDb(requireEnv('DATABASE_ADMIN_URL'));
  try {
    const s = await runBillingMails({ db, mailer, lifecycleOn, ...(args.day !== undefined ? { day: args.day } : {}) }, { dryRun: args.dryRun });
    console.log(JSON.stringify(s));
    if (s.stuck > 0) console.error(`send-billing-mails: ${s.stuck} e-mail(s) claimed more than a day ago and never closed (see app.billing_mail_log)`);
    if (!s.live) console.error('send-billing-mails: preview only (no provider, or --dry-run)');
    process.exitCode = s.failed + s.unknown > 0 ? 2 : 0;
  } finally {
    await db.close();
  }
}
