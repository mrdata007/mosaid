// npm run import -- --customers clients.xlsx --suppliers fournisseurs.xlsx --products articles.xlsx \
//   --customer-invoices factures_clients.xlsx --supplier-bills factures_fournisseurs.xlsx
//   [--dry-run]                                  (default: validate + report, writes NOTHING)
//   [--load --database-url <url> --company <uuid> --as-owner <uuid> [--allow-rejected]]
// Reads local export files only. Never talks to Odoo; no API key; the only connection is --load's
// --database-url. The URL is never printed.
import { pathToFileURL } from 'node:url';
import { loadPlan } from './load.js';
import { buildPlan, missingColumns, rejectedCount, type Files } from './plan.js';
import { formatLoad, formatPlan } from './report.js';
import { connectPg, sessionRunner, type Conn } from './session.js';
import type { Entity } from './spec.js';

const FILE_FLAGS: Record<string, Entity> = {
  '--customers': 'customers',
  '--suppliers': 'suppliers',
  '--products': 'products',
  '--customer-invoices': 'customer_invoices',
  '--supplier-bills': 'supplier_bills',
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface Args {
  files: Files;
  load: boolean;
  databaseUrl?: string;
  company?: string;
  asOwner?: string;
  allowRejected: boolean;
  today?: string;
}

export function parseArgs(argv: readonly string[]): Args {
  const a: Args = { files: {}, load: false, allowRejected: false };
  let dry = false;
  for (let i = 0; i < argv.length; i++) {
    const flag = argv[i] as string;
    const value = (): string => {
      const v = argv[++i];
      if (v === undefined || v.startsWith('--')) throw new Error(`usage: ${flag} needs a value`);
      return v;
    };
    if (flag in FILE_FLAGS) a.files[FILE_FLAGS[flag] as Entity] = value();
    else if (flag === '--dry-run') dry = true;
    else if (flag === '--load') a.load = true;
    else if (flag === '--database-url') a.databaseUrl = value();
    else if (flag === '--company') a.company = value();
    else if (flag === '--as-owner') a.asOwner = value();
    else if (flag === '--allow-rejected') a.allowRejected = true;
    else if (flag === '--today') a.today = value();
    else throw new Error(`usage: unknown option ${flag}`);
  }
  if (dry && a.load) throw new Error('usage: --dry-run and --load together');
  if (Object.keys(a.files).length === 0) throw new Error('usage: give at least one export file (--customers, --suppliers, --products, --customer-invoices, --supplier-bills)');
  if (a.load) {
    if (!a.databaseUrl) throw new Error('usage: --load needs --database-url');
    if (!a.company || !UUID.test(a.company)) throw new Error('usage: --load needs --company <uuid>');
    if (!a.asOwner || !UUID.test(a.asOwner)) throw new Error('usage: --load needs --as-owner <uuid>');
  }
  if (a.today !== undefined && !/^\d{4}-\d{2}-\d{2}$/.test(a.today)) throw new Error('usage: --today YYYY-MM-DD');
  return a;
}

export interface CliDeps {
  out: (s: string) => void;
  connect: (url: string) => Promise<Conn & { close(): Promise<void> }>;
}

/** Returns the exit code: 0 done, 1 refused or failed, 2 usage error. */
export async function runCli(argv: readonly string[], deps: CliDeps): Promise<number> {
  let args: Args;
  try {
    args = parseArgs(argv);
  } catch (err) {
    deps.out(err instanceof Error ? err.message : String(err));
    return 2;
  }
  const plan = await buildPlan(args.files, args.today);
  deps.out(formatPlan(plan, args.load));
  if (!args.load) {
    deps.out('\nDry run only. Nothing was written. Add --load ... to load.');
    return missingColumns(plan).length > 0 ? 1 : 0;
  }
  if (missingColumns(plan).length > 0) {
    deps.out('\nLOAD REFUSED: a file misses required columns (see above). Nothing written.');
    return 1;
  }
  const rejected = rejectedCount(plan);
  if (rejected > 0 && !args.allowRejected) {
    deps.out(`\nLOAD REFUSED: ${rejected} rejected row(s). Fix them in Odoo and export again, or add --allow-rejected to load the rest. Nothing written.`);
    return 1;
  }
  const conn = await deps.connect(args.databaseUrl as string);
  try {
    const result = await loadPlan(plan, sessionRunner(conn, { companyId: args.company as string, userId: args.asOwner as string }), {
      allowRejected: args.allowRejected,
    });
    deps.out(formatLoad(result));
    return result.failed ? 1 : 0;
  } finally {
    await conn.close();
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  runCli(process.argv.slice(2), { out: (s) => console.log(s), connect: connectPg }).then(
    (code) => process.exit(code),
    (err: unknown) => {
      console.error(err instanceof Error ? err.message : String(err));
      process.exit(1);
    },
  );
}
