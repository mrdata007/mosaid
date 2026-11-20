// `npm --prefix api run demo-requests -- [--since YYYY-MM-DD] [--csv <file.csv>]`
// Mosaid staff only. Run on the server as the admin (migration) login, DATABASE_ADMIN_URL, like
// set-plan: app.admin_list_demo_requests (0191) is granted to no app role.
// Lists the "Parlez à notre équipe" requests, newest first. --csv also writes them to a file
// (UTF-8 with BOM, ';' separator, opens in French Excel). The file holds personal data (law 09-08):
// keep it on the server or a work computer, delete it when the calls are done, never send it on.
// Nothing is sent anywhere.
import { writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import type { Db } from '../../../db/src/db.js';
import { openAdminDb, requireEnv } from './pg-db.js';

export interface DemoListArgs {
  since: string | null;
  csv: string | null;
}

export interface DemoRow {
  created_at: Date | string;
  first_name: string;
  last_name: string;
  email: string;
  company_size: string;
  company_name: string;
  ice: string;
  job_role: string | null;
  heard_from: string | null;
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

export const CSV_HEADER = ['Reçue le', 'Prénom', 'Nom', 'Email', 'Taille', 'Entreprise', 'ICE', 'Rôle', 'Source'];

/** One CSV cell: quoted, quotes doubled, and a leading = + - @ (or tab / CR) neutralised so a
 *  spreadsheet never runs it as a formula (CSV injection). */
export function csvCell(v: unknown): string {
  let s = v === null || v === undefined ? '' : v instanceof Date ? v.toISOString() : String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return `"${s.replace(/"/g, '""')}"`;
}

export function toCsv(rows: readonly DemoRow[]): string {
  const lines = [CSV_HEADER.map(csvCell).join(';')];
  for (const r of rows) {
    lines.push([r.created_at, r.first_name, r.last_name, r.email, r.company_size, r.company_name, r.ice, r.job_role, r.heard_from].map(csvCell).join(';'));
  }
  return `﻿${lines.join('\r\n')}\r\n`;
}

const day = (d: Date | string) => new Date(d).toLocaleString('fr-MA', { timeZone: 'Africa/Casablanca', dateStyle: 'short', timeStyle: 'short' });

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
