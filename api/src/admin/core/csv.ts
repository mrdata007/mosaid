// The demo-requests CSV (moved from cli/demo-requests.ts, slice A6; the CLI imports it, behaviour unchanged):
// UTF-8 with BOM, ';' separator, CRLF lines (opens in French Excel). Used by the CLI (--csv) and by the admin
// route POST /admin/v1/demo-requests/export. The file holds personal data (law 09-08).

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
