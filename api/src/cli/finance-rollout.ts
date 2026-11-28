// `npm run finance-rollout -- --company <uuid> --add|--remove [--model] [--note "..."]`
// Staff rollout list management for FINANCE_AGENT=test (spec §2.5, §6; audit SHOULD 3).
// Refuses non-seed test companies (clone / unknown) whenever --model is passed.
import { pathToFileURL } from 'node:url';
import type { Db } from '../../../db/src/db.js';
import { openAdminDb, requireEnv } from './pg-db.js';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface FinanceRolloutArgs {
  companyId: string;
  add: boolean;
  modelAllowed: boolean;
  note: string | null;
}

export function parseFinanceRolloutArgs(argv: readonly string[]): FinanceRolloutArgs {
  let companyId: string | undefined;
  let add = false;
  let remove = false;
  let modelAllowed = false;
  let note: string | null = null;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a === '--company') companyId = argv[++i];
    else if (a === '--add') add = true;
    else if (a === '--remove') remove = true;
    else if (a === '--model') modelAllowed = true;
    else if (a === '--note') note = argv[++i]?.trim() ?? null;
    else throw new Error('invalid_input');
  }
  if (!companyId || !UUID_RE.test(companyId) || add === remove) throw new Error('invalid_input');
  return { companyId, add, modelAllowed, note };
}

export async function applyFinanceRollout(db: Db, a: FinanceRolloutArgs): Promise<void> {
  await db.query('SELECT app.admin_set_finance_rollout($1::uuid, $2::boolean, $3::boolean, $4::text)', [
    a.companyId,
    a.add,
    a.modelAllowed,
    a.note,
  ]);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  let args: FinanceRolloutArgs;
  try {
    args = parseFinanceRolloutArgs(process.argv.slice(2));
  } catch {
    console.error('usage: finance-rollout --company <uuid> --add|--remove [--model] [--note "..."]');
    process.exit(1);
  }
  const db = await openAdminDb(requireEnv('DATABASE_ADMIN_URL'));
  try {
    await applyFinanceRollout(db, args);
    console.log(`finance_agent_rollout ${args.companyId}: ${args.add ? 'added' : 'removed'}`);
  } finally {
    await db.close();
  }
}
