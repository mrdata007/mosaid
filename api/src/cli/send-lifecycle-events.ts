// `npm run send-lifecycle-events -- [--dry-run]`
// Sends the lifecycle e-mail events waiting in app.lifecycle_event_outbox (migration 1457) to the n8n workflows. NOT part of the API
// process. Started every minute by deploy/systemd/mosaid-lifecycle-send.timer, or by hand: deploy/mosaid.sh lifecycle-send [--dry-run].
// Environment: DATABASE_ADMIN_URL (the migration login; every statement runs as app_mailer), N8N_LIFECYCLE_URL, N8N_DEMO_LEAD_URL,
// N8N_LIFECYCLE_KEY (see api/src/mail/lifecycle-send.ts). No key or no URL: nothing is sent (exit 0). Prints counts and flags, never a key or an address.
// WEEKLY_MONEY_EMAIL also gates the optional French Monday notification.
// Exit code 0 = ran; 1 = configuration error; 2 = a row failed for good.
import { pathToFileURL } from 'node:url';
import { lifecycleConfigFromEnv, runLifecycleSend, type LifecycleConfig } from '../mail/lifecycle-send.js';
import { openAdminDb, requireEnv } from './pg-db.js';

export function parseLifecycleArgs(argv: string[]): { dryRun: boolean } {
  let dryRun = false;
  for (const x of argv) {
    if (x === '--dry-run') dryRun = true;
    else throw new Error('invalid_input');
  }
  return { dryRun };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  let dryRun: boolean;
  let config: LifecycleConfig | null;
  try {
    ({ dryRun } = parseLifecycleArgs(process.argv.slice(2)));
    config = lifecycleConfigFromEnv(process.env);
  } catch (err) {
    console.error(`config_invalid: ${err instanceof Error ? err.message : 'unknown'}`);
    console.error('usage: send-lifecycle-events [--dry-run]');
    process.exit(1);
  }
  const db = await openAdminDb(requireEnv('DATABASE_ADMIN_URL'));
  try {
    const s = await runLifecycleSend({ db, config }, { dryRun });
    console.log(JSON.stringify(s));
    if (!s.live) console.error('send-lifecycle-events: nothing posted (dry run, or N8N_LIFECYCLE_KEY / the URLs are empty)');
    process.exitCode = s.failed > 0 ? 2 : 0;
  } finally {
    await db.close();
  }
}
