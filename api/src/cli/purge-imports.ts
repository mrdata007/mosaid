// `npm run purge-imports -- [--days 90]`
// Excel / CSV imports (0195): deletes the staged cells of cancelled / expired jobs and of every job
// older than 24 h, marks open jobs older than 24 h expired, and deletes jobs (with their result lines) older than
// N days, in every company (app.import_purge; at least 30 days). Run as the migration login
// (DATABASE_ADMIN_URL, erp_migrator: BYPASSRLS). Deploy: run it HOURLY (cron or a timer) so staged
// cells never outlive 24 h by much (the reads already hide them after 24 h). A done job keeps the cells
// of its refused / warned lines (the refused-lines file) until this purge. Prints counts only, never a
// value. Nothing is scheduled by this repository.
import { pathToFileURL } from 'node:url';
import type { Db } from '../../../db/src/db.js';
import { openAdminDb, requireEnv } from './pg-db.js';

export const DEFAULT_KEEP_DAYS = 90;

export interface PurgeImportsResult {
  cellsPurged: number;
  expired: number;
  deleted: number;
}

export async function purgeImports(db: Db, keepDays: number = DEFAULT_KEEP_DAYS): Promise<PurgeImportsResult> {
  if (!Number.isInteger(keepDays) || keepDays < 30) throw new Error('invalid_input');
  const r = await db.query<{ v: { cellsPurged: number | string; expired: number | string; deleted: number | string } }>('SELECT app.import_purge($1) AS v', [keepDays]);
  const v = r[0]?.v;
  return { cellsPurged: Number(v?.cellsPurged ?? 0), expired: Number(v?.expired ?? 0), deleted: Number(v?.deleted ?? 0) };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const i = process.argv.indexOf('--days');
  const days = i >= 0 ? Number(process.argv[i + 1]) : DEFAULT_KEEP_DAYS;
  if (!Number.isInteger(days) || days < 30) {
    console.error('usage: purge-imports [--days N]   (N >= 30, default 90)');
    process.exit(1);
  }
  const db = await openAdminDb(requireEnv('DATABASE_ADMIN_URL'));
  try {
    const r = await purgeImports(db, days);
    console.log(`imports: cells purged on ${r.cellsPurged} jobs, ${r.expired} expired, ${r.deleted} deleted (older than ${days} days)`);
  } finally {
    await db.close();
  }
}
