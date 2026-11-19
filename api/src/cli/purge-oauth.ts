// `npm run purge-oauth -- [--days 30]`
// AI connectors housekeeping (app.purge_oauth, 0098): authorization requests expired more than a day
// ago and their unused codes; codes used / expired more than a day ago that made no connection; tokens
// expired, or revoked more than a day ago (a rotated refresh token is kept until its own expiry, at
// most 30 days, so a replay of it still kills the connection); dynamically registered (DCR) clients
// unused for N days and without a connection; CIMD cache rows not refreshed for N days and without a
// connection (fetched again on the next sign-in). N >= 7, default 30. Run as the migration login
// (DATABASE_ADMIN_URL, erp_migrator); can be called from cron. Nothing is scheduled by this repository.
import { pathToFileURL } from 'node:url';
import type { Db } from '../../../db/src/db.js';
import { openAdminDb, requireEnv } from './pg-db.js';

export const DEFAULT_CLIENT_DAYS = 30;

export async function purgeOauth(db: Db, days: number): Promise<Record<string, number>> {
  if (!Number.isInteger(days) || days < 7) throw new Error('invalid_input');
  const rows = await db.query<{ kind: string; n: string }>('SELECT kind, n::text AS n FROM app.purge_oauth($1)', [days]);
  return Object.fromEntries(rows.map((r) => [r.kind, Number(r.n)]));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const i = process.argv.indexOf('--days');
  const days = i >= 0 ? Number(process.argv[i + 1]) : DEFAULT_CLIENT_DAYS;
  if (!Number.isInteger(days) || days < 7) {
    console.error('usage: purge-oauth [--days N]   (N >= 7, default 30)');
    process.exit(1);
  }
  const db = await openAdminDb(requireEnv('DATABASE_ADMIN_URL'));
  try {
    const n = await purgeOauth(db, days);
    console.log(`oauth rows deleted (clients unused ${days} days): ${Object.entries(n).map(([k, v]) => `${k} ${v}`).join(', ')}`);
  } finally {
    await db.close();
  }
}
