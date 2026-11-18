// `npm run set-plan -- --company <id> --state trial|active|locked [--trial-days N] [--note "..."]`
// Run by us on the server, as the migration login (DATABASE_ADMIN_URL), like create-company. Moves a
// company's plan through app.admin_set_plan (0060): one company_plan_events row per change. trial =
// a new trial ending Casablanca-today + N days (default 30, 1..365); active / locked keep the old end
// date and take no --trial-days. No app role can do this. Nothing is paid or sent.
import { pathToFileURL } from 'node:url';
import type { Db } from '../../../db/src/db.js';
import { openAdminDb, requireEnv } from './pg-db.js';

export const PLAN_STATES = ['trial', 'active', 'locked'] as const;
export type PlanStateArg = (typeof PLAN_STATES)[number];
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
  if (!state || !(PLAN_STATES as readonly string[]).includes(state)) throw new Error('invalid_input');
  let trialDays: number | null = null;
  if (days !== undefined) {
    if (!/^\d+$/.test(days)) throw new Error('invalid_input');
    trialDays = Number(days);
    if (state !== 'trial' || trialDays < 1 || trialDays > 365) throw new Error('invalid_input');
  }
  if (note !== undefined && note.length > 500) throw new Error('invalid_input');
  return { companyId, state: state as PlanStateArg, trialDays, note: note ?? null };
}

/** Returns the trial's last day (YYYY-MM-DD, Casablanca) after the change, or null. */
export async function setPlan(db: Db, a: SetPlanArgs): Promise<string | null> {
  const r = await db.query<{ e: string | null }>('SELECT app.admin_set_plan($1, $2, $3, $4)::text AS e', [
    a.companyId,
    a.state,
    a.trialDays ?? null,
    a.note ?? null,
  ]);
  return r[0]?.e ?? null;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  let args: SetPlanArgs;
  try {
    args = parseSetPlanArgs(process.argv.slice(2));
  } catch {
    console.error('usage: set-plan --company <uuid> --state trial|active|locked [--trial-days N (trial only, 1..365)] [--note "..."]');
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
