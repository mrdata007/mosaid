// Turns db/data/cgnc.csv (code;name;level) into the INSERTs of migration 0301 (between the two marker lines).
// Run: npx tsx scripts/cgnc-to-sql.ts          rewrites the block in db/migrations/0301_cgnc_chart.sql
//      npx tsx scripts/cgnc-to-sql.ts --check  exits 1 when the migration and the CSV disagree
// The CSV comes from the official CGNC (see the header of the migration); it is signed off by the accountant.
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export const BEGIN = '-- BEGIN GENERATED cgnc_accounts (db/scripts/cgnc-to-sql.ts from db/data/cgnc.csv; do not edit by hand)';
export const END = '-- END GENERATED cgnc_accounts';

/** Accounts that must carry the customer / supplier on every line (plan D1 / Task 2). */
export const PARTNER_KIND: Record<string, 'customer' | 'supplier'> = {
  '3421': 'customer', '3423': 'customer', '3424': 'customer', '3425': 'customer', '3427': 'customer', '4421': 'customer',
  '4411': 'supplier', '4413': 'supplier', '4415': 'supplier', '4417': 'supplier', '3411': 'supplier',
};

export interface CgncRow {
  code: string;
  name: string;
  level: number;
}

export function parseCsv(csv: string): CgncRow[] {
  return csv
    .split(/\r?\n/)
    .filter((l) => l.trim() !== '')
    .map((l) => {
      const [code, name, level] = l.split(';');
      if (!code || !name || !level || !/^[0-9]{1,5}$/.test(code) || String(code.length) !== level) throw new Error(`bad CGNC line: ${l}`);
      return { code, name, level: Number(level) };
    });
}

const q = (s: string): string => `'${s.replace(/'/g, "''")}'`;

export function renderCgncBlock(csv: string): string {
  const rows = parseCsv(csv);
  const lines = rows.map((r) => `  (${q(r.code)}, ${q(r.name)}, ${r.level}, ${PARTNER_KIND[r.code] ? q(PARTNER_KIND[r.code]!) : 'NULL'})`);
  return `${BEGIN}\nINSERT INTO public.cgnc_accounts (code, name, level, partner_kind) VALUES\n${lines.join(',\n')};\n${END}`;
}

export function extractBlock(sql: string): string {
  const a = sql.indexOf(BEGIN);
  const b = sql.indexOf(END);
  if (a < 0 || b < 0) throw new Error('markers not found');
  return sql.slice(a, b + END.length);
}

if (process.argv[1]?.endsWith('cgnc-to-sql.ts')) {
  const csvPath = fileURLToPath(new URL('../data/cgnc.csv', import.meta.url));
  const sqlPath = fileURLToPath(new URL('../migrations/0301_cgnc_chart.sql', import.meta.url));
  const csv = readFileSync(csvPath, 'utf-8');
  const sql = readFileSync(sqlPath, 'utf-8').replace(/\r\n/g, '\n');
  const fresh = renderCgncBlock(csv);
  if (process.argv.includes('--check')) {
    process.exit(extractBlock(sql) === fresh ? 0 : 1);
  }
  writeFileSync(sqlPath, sql.replace(extractBlock(sql), fresh));
  console.log(`wrote ${parseCsv(csv).length} accounts`);
}
