// `npm run purge-events -- [--days 90]`
// Deletes the replay records of the app's writes (client_events) older than N days in every company
// (app.purge_client_events, 0055; at least 30 days). Run as the migration login (DATABASE_ADMIN_URL,
// erp_migrator: BYPASSRLS); can be called from cron. Prints the number of rows deleted. Nothing is
// scheduled by this repository.
import { pathToFileURL } from 'node:url';
import type { Db } from '../../../db/src/db.js';
import { openAdminDb, requireEnv } from './pg-db.js';

export const DEFAULT_KEEP_DAYS = 90;

export async function purgeEvents(db: Db, keepDays: number): Promise<number> {
  if (!Number.isInteger(keepDays) || keepDays < 30) throw new Error('invalid_input');
  const r = await db.query<{ n: string }>('SELECT app.purge_client_events($1)::text AS n', [keepDays]);
  return Number(r[0]?.n ?? 0);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const i = process.argv.indexOf('--days');
  const days = i >= 0 ? Number(process.argv[i + 1]) : DEFAULT_KEEP_DAYS;
  if (!Number.isInteger(days) || days < 30) {
    console.error('usage: purge-events [--days N]   (N >= 30, default 90)');
    process.exit(1);
  }
  const db = await openAdminDb(requireEnv('DATABASE_ADMIN_URL'));
  try {
    console.log(`client_events deleted (older than ${days} days): ${await purgeEvents(db, days)}`);
  } finally {
    await db.close();
  }
}
