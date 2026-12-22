// `npm run send-notifications -- [--dry-run]`
// The automatic e-mails job (design docs/superpowers/specs/2026-11-20-email-notifications-design.md).
// NOT part of the API process. Started once a day by deploy/systemd/mosaid-mail.timer (08:00 Casablanca).
// Environment:
//   DATABASE_MAILER_URL      the erp_mailer login (deploy/mailer-login.sql): it can call the mail functions
//                            of 0203 / 0204 and read or write nothing else.
//   RECOVERY_EMAIL_*         Ali's Brevo settings (the same as the owner-recovery codes). Absent = preview.
//   MAIL_UNSUBSCRIBE_SECRET  signs the unsubscribe links (32+ characters). Absent = preview.
//   MAIL_PUBLIC_URL          the API's public origin for those links (https). Absent = preview.
//   WEB_APP_URL              the web app's origin, for the link in the cheque / LCN reminders (default https://app.mosaid.ma).
// --dry-run: everything is read and the outbox rows become 'preview'; nothing is sent.
// A company whose master switch is off is never touched. Prints counts only (never an address or a name).
// Exit code 0 = ran; 1 = configuration error; 2 = something failed, is unknown, or a company stopped on an
// error (systemd then raises the alert).
import { pathToFileURL } from 'node:url';
import { providerFromEnv } from '../auth/recovery-http.js';
import { diskStore } from '../files/store.js';
import { httpMailer } from '../mail/mailer.js';
import { runNotifications } from '../mail/run.js';
import { openAdminDb, requireEnv } from './pg-db.js';

export function parseSendArgs(argv: string[]): { dryRun: boolean } {
  if (argv.length === 0) return { dryRun: false };
  if (argv.length === 1 && argv[0] === '--dry-run') return { dryRun: true };
  throw new Error('invalid_input');
}

/** An origin only: https, or http on loopback (a local test). '' = none (the job previews). */
export function checkPublicUrl(raw: string): string {
  const v = raw.trim();
  if (v === '') return '';
  let u: URL;
  try {
    u = new URL(v);
  } catch {
    throw new Error('MAIL_PUBLIC_URL');
  }
  const loopback = ['127.0.0.1', 'localhost', '[::1]'].includes(u.hostname);
  if (!(u.protocol === 'https:' || (u.protocol === 'http:' && loopback)) || u.origin !== v.replace(/\/+$/, '')) throw new Error('MAIL_PUBLIC_URL');
  return u.origin;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  let args: { dryRun: boolean };
  let mailer;
  let publicUrl: string;
  try {
    args = parseSendArgs(process.argv.slice(2));
    mailer = httpMailer(providerFromEnv('RECOVERY_EMAIL', process.env, false));
    publicUrl = checkPublicUrl(process.env.MAIL_PUBLIC_URL ?? '');
  } catch (err) {
    console.error(`config_invalid: ${err instanceof Error ? err.message : 'unknown'}`);
    process.exit(1);
  }
  const db = await openAdminDb(requireEnv('DATABASE_MAILER_URL'));
  try {
    const s = await runNotifications(
      {
        db,
        mailer,
        files: process.env.FILES_DIR ? diskStore(process.env.FILES_DIR) : null, // 1605: the letterhead of an attached invoice
        publicUrl,
        secret: (process.env.MAIL_UNSUBSCRIBE_SECRET ?? '').trim(),
        appUrl: (process.env.WEB_APP_URL ?? 'https://app.mosaid.ma').trim(),
        onError: (company, code) => console.error(`send-notifications: company ${company} stopped: ${code}`),
      },
      args,
    );
    console.log(JSON.stringify(s));
    if (!s.live) console.error('send-notifications: preview only (no provider, secret or public URL, or --dry-run)');
    process.exitCode = s.failed + s.unknown + s.errors > 0 ? 2 : 0;
  } finally {
    await db.close();
  }
}
