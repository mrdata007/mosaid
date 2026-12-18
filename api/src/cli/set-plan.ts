// `npm run set-plan -- --company <id> --state trial|active|locked [--trial-days N] [--note "..."]`
// Run by us on the server, as the migration login (DATABASE_ADMIN_URL), like create-company. Moves a
// company's plan through app.admin_set_plan (0060): one company_plan_events row per change. trial =
// a new trial ending Casablanca-today + N days (default 7 since migration 1577, 1..365: --trial-days 30 for a pilot); active / locked keep the old end
// date and take no --trial-days. No app role can do this. Nothing is paid or sent.
// The rules live in admin/core/plan.ts (shared with the admin dashboard). Each change also writes
// one row in the staff journal (staff.audit_cli, actor 'cli'), in the same transaction.
import { pathToFileURL } from 'node:url';
import type { Db } from '../../../db/src/db.js';
import { checkPlanChange, PLAN_NOTE_MAX, PLAN_STATES, type PlanStateArg } from '../admin/core/plan.js';
import { openAdminDb, requireEnv } from './pg-db.js';

export { PLAN_STATES, type PlanStateArg };
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface SetPlanArgs {
  companyId: string;
  state: PlanStateArg;
  trialDays?: number | null;
  note?: string | null;
}

/** Parses the command line; throws 'invalid_input' on anything wrong. */
export function parseSetPlanArgs(argv: readonly string[]): SetPlanArgs {
  const get = (name: string): string | undefined => {
    const i = argv.indexOf(`--${name}`);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  const companyId = get('company');
  const state = get('state');
  const days = get('trial-days');
  const note = get('note');
  if (!companyId || !UUID_RE.test(companyId)) throw new Error('invalid_input');
  let trialDays: number | null = null;
  if (days !== undefined) {
    if (!/^\d+$/.test(days)) throw new Error('invalid_input');
    trialDays = Number(days);
  }
  checkPlanChange({ state: state as PlanStateArg, trialDays });
  if (note !== undefined && note.length > PLAN_NOTE_MAX) throw new Error('invalid_input');
  return { companyId, state: state as PlanStateArg, trialDays, note: note ?? null };
}

/** The journal reason of a CLI change (10-500 characters): the command, then the note if any. */
export function cliReason(command: string, note?: string | null): string {
  const n = note?.trim();
  return `commande serveur ${command}${n ? ` : ${n}` : ''}`.slice(0, 500);
}

/** Returns the first read-only day (YYYY-MM-DD, Casablanca) after the change, or null. */
export async function setPlan(db: Db, a: SetPlanArgs): Promise<string | null> {
  await db.exec('BEGIN');
  try {
    const before = await db.query<{ planState: string; trialEndsOn: string | null }>(
      'SELECT plan_state::text AS "planState", trial_ends_on::text AS "trialEndsOn" FROM public.companies WHERE id = $1 FOR UPDATE',
      [a.companyId],
    );
    const r = await db.query<{ e: string | null }>('SELECT app.admin_set_plan($1, $2, $3, $4)::text AS e', [
      a.companyId,
      a.state,
      a.trialDays ?? null,
      a.note ?? null,
    ]);
    const end = r[0]?.e ?? null;
    await db.query('SELECT staff.audit_cli($1, $2, NULL, $3, $4, $5)', [
      'company.set_plan',
      a.companyId,
      cliReason('set-plan', a.note),
      before[0] ?? null,
      { planState: a.state, trialEndsOn: end },
    ]);
    await db.exec('COMMIT');
    return end;
  } catch (err) {
    await db.exec('ROLLBACK');
    throw err;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  let args: SetPlanArgs;
  try {
    args = parseSetPlanArgs(process.argv.slice(2));
  } catch {
    console.error('usage: set-plan --company <uuid> --state trial|active|locked [--trial-days N (trial only, 1..365, default 7)] [--note "..."]');
    process.exit(1);
  }
  const db = await openAdminDb(requireEnv('DATABASE_ADMIN_URL'));
  try {
    const end = await setPlan(db, args);
    console.log(`company ${args.companyId}: ${args.state}${end ? ` (last trial day ${end}, Casablanca)` : ''}`);
  } finally {
    await db.close();
  }
}
