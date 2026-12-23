// `npm --prefix api run purge-demo-requests -- [--dry-run]`
// Nightly (deploy/systemd/mosaid-purge-demo-requests.timer): deletes the public site's demo requests
// older than 12 months (Ali, 2026-11-20; law 09-08) through app.purge_demo_requests (0192), as the
// admin (migration) login, DATABASE_ADMIN_URL: no app role may run it.
// --dry-run changes nothing and prints how many would go. Prints a count only, never a row.
import { pathToFileURL } from 'node:url';
import type { Db } from '../../../db/src/db.js';
import { openAdminDb, requireEnv } from './pg-db.js';

/** Parses the command line; throws 'invalid_input' on anything but [--dry-run]. */
export function parsePurgeDemoArgs(argv: readonly string[]): { dryRun: boolean } {
  if (argv.length === 0) return { dryRun: false };
  if (argv.length === 1 && argv[0] === '--dry-run') return { dryRun: true };
  throw new Error('invalid_input');
}

/** Deletes (or, dry run, counts) demo requests older than 12 months at `now` (default: the database clock). */
export async function purgeDemoRequests(db: Db, opts: { dryRun: boolean; now?: Date }): Promise<number> {
  const rows = await db.query<{ n: number }>('SELECT app.purge_demo_requests($1, coalesce($2::timestamptz, now())) AS n', [
    opts.dryRun,
    opts.now ? opts.now.toISOString() : null,
  ]);
  return Number(rows[0]?.n ?? 0);
}

/** 1480: Deletes (or, dry run, counts) unconfirmed self-signups older than 7 days at `now` (law 09-08). */
export async function purgePendingSelfSignups(db: Db, opts: { dryRun: boolean; now?: Date }): Promise<number> {
  const rows = await db.query<{ n: number }>('SELECT app.purge_pending_self_signups($1, coalesce($2::timestamptz, now())) AS n', [
    opts.dryRun,
    opts.now ? opts.now.toISOString() : null,
  ]);
  return Number(rows[0]?.n ?? 0);
}

export interface WaInboxPurge {
  files: number;
  messages: number;
  conversations: number;
}

/** 1609: the WhatsApp inbox: files after 90 days, messages after 12 months, then the empty conversations (law 09-08). */
export async function purgeWaInbox(db: Db, opts: { dryRun: boolean; now?: Date }): Promise<WaInboxPurge> {
  const [r] = await db.query<WaInboxPurge>('SELECT files, messages, conversations FROM app.purge_wa_inbox($1, coalesce($2::timestamptz, now()))', [
    opts.dryRun,
    opts.now ? opts.now.toISOString() : null,
  ]);
  return { files: Number(r?.files ?? 0), messages: Number(r?.messages ?? 0), conversations: Number(r?.conversations ?? 0) };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  let args: { dryRun: boolean };
  try {
    args = parsePurgeDemoArgs(process.argv.slice(2));
  } catch {
    console.error('usage: purge-demo-requests [--dry-run]');
    process.exit(1);
  }
  const db = await openAdminDb(requireEnv('DATABASE_ADMIN_URL'));
  try {
    const n = await purgeDemoRequests(db, args);
    const s = await purgePendingSelfSignups(db, args);
    console.log(args.dryRun ? `dry run: ${n} demo request(s) older than 12 months would be deleted` : `purged ${n} demo request(s) older than 12 months`);
    console.log(args.dryRun ? `dry run: ${s} unconfirmed self-signup(s) older than 7 days would be deleted` : `purged ${s} unconfirmed self-signup(s) older than 7 days`);
    const w = await purgeWaInbox(db, args);
    const counts = `${w.files} WhatsApp file(s) older than 90 days, ${w.messages} message(s) older than 12 months, ${w.conversations} empty conversation(s)`;
    console.log(args.dryRun ? `dry run: ${counts} would be deleted` : `purged ${counts}`);
  } finally {
    await db.close();
  }
}
