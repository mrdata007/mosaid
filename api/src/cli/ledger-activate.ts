// `npm run ledger-activate -- --company <uuid> --user <owner uuid> --books-start YYYY-MM-01 --recovers-vat yes|no --operator "<name>" [--dry-run] [--event <uuid>]`
// Switches a company's ledger on (app.ledger_activate_once, 0237) or, with --dry-run, does everything and rolls it back
// (app.ledger_activate, dry run: prints the carry-in totals and the checks). For a company with history: the API cuts a
// request at 15 s (executor.ts) and answers ledger_cli_required; this command has NO time limit. Run by us on the server,
// as the migration login (DATABASE_ADMIN_URL), like create-company. It acts AS the named owner: one transaction, SET LOCAL
// ROLE app_user, the same session settings the API sets, so the database checks owner + periods.close exactly as for a
// request. No PIN: the server login is the gate. Nothing recorded unless it prints "activated". Replay: the same --event
// with the same answers returns the same result (client_events); the default event is new each run.
// Plan gate as the API: a read-only company is refused account_read_only, a blocked one account_blocked (dry run too).
// Operator trace: --operator is required (free text, not a secret); a real run writes one row in the staff journal
// (staff.audit_cli, actor 'cli', action 'ledger.activate', target = the activation id, reason = 'commande serveur
// ledger-activate : <operator>', after = books start, VAT answer, event) in the same transaction, and prints the operator.
import { randomUUID } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import type { Db } from '../../../db/src/db.js';
import { openAdminDb, requireEnv } from './pg-db.js';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DATE_RE = /^\d{4}-\d{2}-01$/;

export interface LedgerActivateArgs {
  companyId: string;
  userId: string;
  booksStart: string;
  recoversVat: boolean;
  dryRun: boolean;
  eventId: string;
  operator: string;
}

/** Parses the command line; throws 'invalid_input' on anything wrong. */
export function parseLedgerActivateArgs(argv: readonly string[]): LedgerActivateArgs {
  const get = (name: string): string | undefined => {
    const i = argv.indexOf(`--${name}`);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  const companyId = get('company');
  const userId = get('user');
  const booksStart = get('books-start');
  const vat = get('recovers-vat');
  const eventId = get('event') ?? randomUUID();
  const operator = get('operator')?.trim();
  if (!operator || operator.length > 100 || operator.startsWith('--')) throw new Error('invalid_input');
  if (!companyId || !UUID_RE.test(companyId) || !userId || !UUID_RE.test(userId) || !UUID_RE.test(eventId)) throw new Error('invalid_input');
  if (!booksStart || !DATE_RE.test(booksStart) || Number.isNaN(Date.parse(booksStart))) throw new Error('invalid_input');
  if (vat !== 'yes' && vat !== 'no') throw new Error('invalid_input');
  return { companyId, userId, booksStart, recoversVat: vat === 'yes', dryRun: argv.includes('--dry-run'), eventId, operator };
}

export interface LedgerActivateResult {
  /** The dry run's answer (checks, carry-in totals, timing), or null for a real run. */
  dryRun: Record<string, unknown> | null;
  /** The activation id of a real run. */
  activationId: string | null;
}

/** One transaction, no statement timeout, as the owner. Any error rolls everything back and is re-thrown (its code is the message). */
export async function runLedgerActivation(db: Db, a: LedgerActivateArgs): Promise<LedgerActivateResult> {
  await db.exec('BEGIN');
  let committed = false;
  try {
    await db.exec(`SET LOCAL statement_timeout = 0`);
    await db.exec('SET LOCAL ROLE app_user');
    await db.query(`SELECT set_config('app.user_id', $1, true), set_config('app.company_id', $2, true), set_config('app.device_id', '', true), set_config('app.ledger_cli', 'on', true)`, [a.userId, a.companyId]);
    const plan = await db.query<{ access: string }>('SELECT access FROM app.plan_status()');
    if (plan[0]?.access === 'read_only') throw new Error('account_read_only');
    if (plan[0]?.access !== 'full') throw new Error('account_blocked');
    let out: LedgerActivateResult;
    if (a.dryRun) {
      const r = await db.query<{ res: Record<string, unknown> }>('SELECT app.ledger_activate($1::date, $2::boolean, true) AS res', [a.booksStart, a.recoversVat]);
      out = { dryRun: r[0]?.res ?? null, activationId: null };
    } else {
      const r = await db.query<{ id: string }>('SELECT app.ledger_activate_once($1::uuid, $2::date, $3::boolean)::text AS id', [a.eventId, a.booksStart, a.recoversVat]);
      out = { dryRun: null, activationId: r[0]?.id ?? null };
    }
    if (out.activationId) {
      await db.exec('RESET ROLE');
      await db.query('SELECT staff.audit_cli($1, $2, $3, $4, NULL, $5::jsonb)', [
        'ledger.activate',
        a.companyId,
        out.activationId,
        `commande serveur ledger-activate : ${a.operator}`.slice(0, 500),
        JSON.stringify({ booksStart: a.booksStart, recoversVat: a.recoversVat, eventId: a.eventId, operator: a.operator }),
      ]);
    }
    await db.exec('COMMIT');
    committed = true;
    return out;
  } finally {
    if (!committed) await db.exec('ROLLBACK');
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  let args: LedgerActivateArgs;
  try {
    args = parseLedgerActivateArgs(process.argv.slice(2));
  } catch {
    console.error('usage: ledger-activate --company <uuid> --user <owner uuid> --books-start YYYY-MM-01 --recovers-vat yes|no --operator "<name>" [--dry-run] [--event <uuid>]');
    process.exit(1);
  }
  const db = await openAdminDb(requireEnv('DATABASE_ADMIN_URL'));
  try {
    const r = await runLedgerActivation(db, args);
    if (r.dryRun) {
      console.log('dry run (nothing recorded):');
      console.log(JSON.stringify(r.dryRun, null, 2));
    } else {
      console.log(`activated: ${r.activationId} (event ${args.eventId}), operator "${args.operator}" recorded in the staff journal (staff.audit_log, action ledger.activate)`);
    }
  } catch (e) {
    const x = e as { message?: string; detail?: string };
    console.error(`refused: ${x.message ?? 'error'}${x.detail ? ` (${x.detail})` : ''} - nothing recorded`);
    process.exitCode = 1;
  } finally {
    await db.close();
  }
}
