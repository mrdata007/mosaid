// `npm --prefix api run demo-requests -- [--since YYYY-MM-DD] [--csv <file.csv>]`
// Mosaid staff only. Run on the server as the admin (migration) login, DATABASE_ADMIN_URL, like
// set-plan: app.admin_list_demo_requests (0191) is granted to no app role.
// Lists the "Parlez à notre équipe" requests, newest first. --csv also writes them to a file
// (UTF-8 with BOM, ';' separator, opens in French Excel). The file holds personal data (law 09-08):
// keep it on the server or a work computer, delete it when the calls are done, never send it on.
// Nothing is sent anywhere.
import { writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { moroccoFormat } from '@erp/contract';
import type { Db } from '../../../db/src/db.js';
import { toCsv, type DemoRow } from '../admin/core/csv.js';
import { openAdminDb, requireEnv } from './pg-db.js';

// The CSV lives in admin/core/csv.ts (shared with the admin route); re-exported for existing callers.
export { CSV_HEADER, csvCell, toCsv, type DemoRow } from '../admin/core/csv.js';

export interface DemoListArgs {
  since: string | null;
  csv: string | null;
}

/** Parses the command line; throws 'invalid_input' on anything wrong. */
export function parseDemoListArgs(argv: readonly string[]): DemoListArgs {
  let since: string | null = null;
  let csv: string | null = null;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const v = argv[i + 1];
    if (a === '--since' && v && /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(`${v}T00:00:00Z`))) {
      since = v;
      i++;
    } else if (a === '--csv' && v && !v.startsWith('--')) {
      csv = v;
      i++;
    } else {
      throw new Error('invalid_input');
    }
  }
  return { since, csv };
}

export async function listDemoRequests(db: Db, since: string | null): Promise<DemoRow[]> {
  // --since is a Casablanca calendar day.
  return db.query<DemoRow>(
    `SELECT * FROM app.admin_list_demo_requests(CASE WHEN $1::date IS NULL THEN NULL ELSE ($1::date)::timestamp AT TIME ZONE 'Africa/Casablanca' END)`,
    [since],
  );
}

const dayFmt = moroccoFormat('fr-MA', { dateStyle: 'short', timeStyle: 'short' });
const day = (d: Date | string) => dayFmt(new Date(d));

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  let args: DemoListArgs;
  try {
    args = parseDemoListArgs(process.argv.slice(2));
  } catch {
    console.error('usage: demo-requests [--since YYYY-MM-DD] [--csv <file.csv>]');
    process.exit(1);
  }
  const db = await openAdminDb(requireEnv('DATABASE_ADMIN_URL'));
  try {
    const rows = await listDemoRequests(db, args.since);
    for (const r of rows) {
      console.log([day(r.created_at), `${r.first_name} ${r.last_name}`, r.email, r.company_name, `ICE ${r.ice}`, r.company_size, r.job_role ?? '-', r.heard_from ?? '-'].join(' | '));
    }
    console.log(`${rows.length} demande(s)${args.since ? ` depuis le ${args.since}` : ''}`);
    if (args.csv) {
      writeFileSync(args.csv, toCsv(rows), { encoding: 'utf8', mode: 0o600 });
      console.log(`CSV: ${args.csv} (données personnelles : à supprimer après usage)`);
    }
  } finally {
    await db.close();
  }
}
