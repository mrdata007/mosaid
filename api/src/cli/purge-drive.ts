// `npm run purge-drive -- [--dry-run]`
// The nightly Drive purge (0101; Ali's keeping periods, Verdict C2a / D1): in every company, removes
// for good the documents in the bin past the company's bin period, a refused worker's ID and face
// photos, the ID photo of a worker who left, and encrypted uploads never attached to a document.
//   1. app.purge_drive(dry_run) as the migration login (DATABASE_ADMIN_URL, erp_migrator: BYPASSRLS):
//      one row per file; without --dry-run it deletes the rows, writes one 'purge' line per file in
//      the Drive log and queues the files (drive_purge_queue), in one transaction.
//   2. Without --dry-run: the bytes of every queued file are removed from FILES_DIR, then its queue
//      row is deleted. A file that cannot be removed stays queued (retried the next night) and the
//      command ends with code 2. A file already missing on disk counts as removed.
// 0116: the same run also purges the inbox bin (app.purge_inbox: items binned more than 30 days ago,
// and inbox pages never put in an item after 24 h), through the same queue (reasons inbox_bin,
// inbox_unattached).
// --dry-run changes nothing (database and disk) and prints what would go.
// Prints counts per reason only: never a name, a key or file content. Run by the deploy timer
// (deploy/systemd/mosaid-purge-drive.timer).
import { pathToFileURL } from 'node:url';
import type { Db } from '../../../db/src/db.js';
import { diskStore, type FileStore } from '../files/store.js';
import { openAdminDb, requireEnv } from './pg-db.js';

export const PURGE_REASONS = ['refused_id', 'refused_face', 'left_worker', 'bin', 'unattached', 'deleted', 'inbox_bin', 'inbox_unattached'] as const;
export type PurgeReason = (typeof PURGE_REASONS)[number];

export interface PurgeSummary {
  dryRun: boolean;
  /** Files per reason (found by the dry run, or purged). */
  files: Record<PurgeReason, number>;
  bytes: number;
  /** Bytes removed from the store this run (queue rows emptied), and files still queued after it. */
  removed: number;
  stillQueued: number;
  /** 0116: app.purge_inbox failed this run (the Drive part and the byte removal still ran). */
  inboxFailed: boolean;
}

export async function purgeDrive(db: Db, store: FileStore, opts: { dryRun: boolean; now?: Date }): Promise<PurgeSummary> {
  const at = opts.now ? opts.now.toISOString() : null;
  const rows = await db.query<{ reason: string; bytes: number }>('SELECT reason, bytes FROM app.purge_drive($1, coalesce($2::timestamptz, now()))', [opts.dryRun, at]);
  // The inbox part on its own: a failure there never stops the Drive part nor the byte removal below.
  let inboxFailed = false;
  try {
    rows.push(...(await db.query<{ reason: string; bytes: number }>('SELECT reason, bytes FROM app.purge_inbox($1, coalesce($2::timestamptz, now()))', [opts.dryRun, at])));
  } catch {
    inboxFailed = true;
  }
  const files = Object.fromEntries(PURGE_REASONS.map((r) => [r, 0])) as Record<PurgeReason, number>;
  let bytes = 0;
  for (const r of rows) {
    files[r.reason as PurgeReason] = (files[r.reason as PurgeReason] ?? 0) + 1;
    bytes += Number(r.bytes);
  }
  let removed = 0;
  if (!opts.dryRun) {
    // Every queued file, this run's and any left from an earlier failed run.
    const queued = await db.query<{ company_id: string; file_id: string }>(
      'SELECT company_id::text, file_id::text FROM public.drive_purge_queue ORDER BY queued_at, file_id',
    );
    for (const q of queued) {
      try {
        await store.remove(q.company_id, q.file_id);
      } catch {
        continue;
      }
      await db.query('DELETE FROM public.drive_purge_queue WHERE company_id = $1 AND file_id = $2', [q.company_id, q.file_id]);
      removed += 1;
    }
  }
  const left = await db.query<{ n: number }>('SELECT count(*)::int AS n FROM public.drive_purge_queue');
  return { dryRun: opts.dryRun, files, bytes, removed, stillQueued: Number(left[0]?.n ?? 0), inboxFailed };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2);
  if (args.some((a) => a !== '--dry-run')) {
    console.error('usage: purge-drive [--dry-run]');
    process.exit(1);
  }
  const dryRun = args.includes('--dry-run');
  const db = await openAdminDb(requireEnv('DATABASE_ADMIN_URL'));
  try {
    const s = await purgeDrive(db, diskStore(process.env.FILES_DIR ?? './data/files'), { dryRun });
    const per = PURGE_REASONS.map((r) => `${r} ${s.files[r]}`).join(', ');
    console.log(`drive purge${dryRun ? ' (dry run, nothing changed)' : ''}: ${per}; ${s.bytes} bytes${dryRun ? '' : `; ${s.removed} removed from disk, ${s.stillQueued} still queued`}`);
    if (s.inboxFailed) console.error('inbox purge failed (Drive purge and byte removal ran)');
    if ((!dryRun && s.stillQueued > 0) || s.inboxFailed) process.exitCode = 2;
  } finally {
    await db.close();
  }
}
