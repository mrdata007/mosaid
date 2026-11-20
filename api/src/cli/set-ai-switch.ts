// `npm run set-ai-switch -- --company <id> [--sector btp|amenagement|negoce|fabrication]
//                           [--doc-type <code> --on|--off [--model M] [--pack-version V] [--doc-sector S]]
//                           [--budget-usd N|default]`
// Run by us on the server, as the migration login (DATABASE_ADMIN_URL), like set-plan (0097).
//   --sector adds a sector to the company (app.admin_add_company_sector; idempotent; 'commun' is
//   implicit and refused).
//   --doc-type turns the AI reading of that document type on or off (app.set_ai_doc_switch). On
//   needs a model and a pack version (given now or kept from before); off keeps the last ones.
//   --doc-sector = the pack the doc type comes from ('commun' allowed), kept when not given.
//   --pack-version = the pack version string exactly as printed by the sector-test report ("Packs:" line,
//   e.g. commun@1.2.0+btp@1.1.0): every pack a reading uses, in load order. Not a single pack's version.
//   --budget-usd sets the company's monthly AI budget in USD (0141 Marchés AI: 'marches_lecture' and
//   'marches_avis' are doc-type switches like the others); 'default' goes back to 10 USD (0140).
// No app role can do this (Ali flips switches, not the company). Nothing is paid or sent.
import { pathToFileURL } from 'node:url';
import type { Db } from '../../../db/src/db.js';
import { checkDocSwitch, COMPANY_SECTORS, isCompanySector, PACK_SECTORS, usdToMicro } from '../admin/core/ai-switch.js';
import { openAdminDb, requireEnv } from './pg-db.js';
import { cliReason } from './set-plan.js';

// The rules live in admin/core/ai-switch.ts (shared with the admin dashboard). Each change also writes
// one row in the staff journal (staff.audit_cli, actor 'cli'), in the same transaction.
export { COMPANY_SECTORS, PACK_SECTORS };
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface SetAiSwitchArgs {
  companyId: string;
  sector: string | null;
  docSwitch: { docType: string; enabled: boolean; model: string | null; packVersion: string | null; docSector: string | null } | null;
  /** micro-USD; 'default' = back to the default; null = unchanged. */
  budgetMicroUsd: number | 'default' | null;
}

export const SET_AI_SWITCH_USAGE =
  'usage: set-ai-switch --company <uuid> [--sector btp|amenagement|negoce|fabrication] ' +
  '[--doc-type <code> --on|--off [--model M] [--pack-version V] [--doc-sector commun|btp|amenagement|negoce|fabrication]]\n' +
  '  --pack-version V: the pack version string exactly as the sector-test report prints it ("Packs:" line),\n' +
  '  e.g. commun@1.2.0+btp@1.1.0 (every pack the reading uses, in load order; at most 32 characters).';

/** Parses the command line; throws 'invalid_input' on anything wrong. */
export function parseSetAiSwitchArgs(argv: readonly string[]): SetAiSwitchArgs {
  const known = new Set(['--company', '--sector', '--doc-type', '--on', '--off', '--model', '--pack-version', '--doc-sector', '--budget-usd']);
  const flags = new Set(['--on', '--off']);
  const values = new Map<string, string>();
  const seen = new Set<string>();
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i] as string;
    if (!known.has(a) || seen.has(a)) throw new Error('invalid_input');
    seen.add(a);
    if (flags.has(a)) continue;
    const v = argv[i + 1];
    if (v === undefined || v.startsWith('--')) throw new Error('invalid_input');
    values.set(a, v);
    i++;
  }
  const companyId = values.get('--company');
  if (!companyId || !UUID_RE.test(companyId)) throw new Error('invalid_input');
  const sector = values.get('--sector') ?? null;
  if (sector !== null && !isCompanySector(sector)) throw new Error('invalid_input');

  const docType = values.get('--doc-type');
  const on = seen.has('--on');
  const off = seen.has('--off');
  const model = values.get('--model') ?? null;
  const packVersion = values.get('--pack-version') ?? null;
  const docSector = values.get('--doc-sector') ?? null;
  const budgetRaw = values.get('--budget-usd');
  let budgetMicroUsd: SetAiSwitchArgs['budgetMicroUsd'] = null;
  if (budgetRaw !== undefined) {
    if (budgetRaw === 'default') budgetMicroUsd = 'default';
    else budgetMicroUsd = usdToMicro(budgetRaw);
  }
  let docSwitch: SetAiSwitchArgs['docSwitch'] = null;
  if (docType === undefined) {
    if (on || off || model !== null || packVersion !== null || docSector !== null) throw new Error('invalid_input');
    if (sector === null && budgetMicroUsd === null) throw new Error('invalid_input');
  } else {
    if (on === off) throw new Error('invalid_input');
    docSwitch = { docType, enabled: on, model, packVersion, docSector };
    // doc type, model (Marchés AI, 0141: a model the database can price), pack version, pack sector
    checkDocSwitch(docSwitch);
  }
  return { companyId, sector, docSwitch, budgetMicroUsd };
}

export interface AiSwitchState {
  enabled: boolean;
  model: string | null;
  pack_version: string | null;
  sector: string | null;
}

/** Applies the change in one transaction; returns the switch after the change (or null if none was given). */
export async function setAiSwitch(db: Db, a: SetAiSwitchArgs): Promise<AiSwitchState | null> {
  await db.exec('BEGIN');
  try {
    const reason = cliReason('set-ai-switch');
    const journal = (action: string, target: string | null, before: unknown, after: unknown) =>
      db.query('SELECT staff.audit_cli($1, $2, $3, $4, $5, $6)', [action, a.companyId, target, reason, before, after]);
    const sectors = async () =>
      (await db.query<{ s: string[] | null }>('SELECT array_agg(sector ORDER BY sector) AS s FROM public.company_sectors WHERE company_id = $1', [a.companyId]))[0]?.s ?? [];
    if (a.sector !== null) {
      const before = await sectors();
      await db.query('SELECT app.admin_add_company_sector($1, $2)', [a.companyId, a.sector]);
      await journal('company.add_sector', a.sector, { sectors: before }, { sectors: await sectors() });
    }
    if (a.budgetMicroUsd !== null) {
      const limit = async () => Number((await db.query<{ l: string }>('SELECT app._ai_limit($1)::text AS l', [a.companyId]))[0]?.l ?? 0);
      const before = await limit();
      await db.query('SELECT app.admin_set_ai_budget($1, $2)', [a.companyId, a.budgetMicroUsd === 'default' ? null : a.budgetMicroUsd]);
      await journal('company.set_ai_budget', null, { limitMicroUsd: before }, { limitMicroUsd: await limit(), default: a.budgetMicroUsd === 'default' });
    }
    let state: AiSwitchState | null = null;
    if (a.docSwitch) {
      const s = a.docSwitch;
      const read = async () =>
        (
          await db.query<AiSwitchState>('SELECT enabled, model, pack_version, sector FROM public.ai_doc_switches WHERE company_id = $1 AND doc_type = $2', [
            a.companyId,
            s.docType,
          ])
        )[0] ?? null;
      const view = (x: AiSwitchState | null) => (x ? { enabled: x.enabled, model: x.model, packVersion: x.pack_version, sector: x.sector } : null);
      const before = await read();
      await db.query('SELECT app.set_ai_doc_switch($1, $2, $3, $4, $5, $6)', [a.companyId, s.docType, s.enabled, s.model, s.packVersion, s.docSector]);
      state = await read();
      await journal('company.set_ai_switch', s.docType, view(before), view(state));
    }
    await db.exec('COMMIT');
    return state;
  } catch (err) {
    await db.exec('ROLLBACK');
    throw err;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  let args: SetAiSwitchArgs;
  try {
    args = parseSetAiSwitchArgs(process.argv.slice(2));
  } catch {
    console.error(SET_AI_SWITCH_USAGE);
    process.exit(1);
  }
  const db = await openAdminDb(requireEnv('DATABASE_ADMIN_URL'));
  try {
    const state = await setAiSwitch(db, args);
    if (args.sector) console.log(`company ${args.companyId}: sector ${args.sector} added`);
    if (args.budgetMicroUsd !== null) {
      console.log(`company ${args.companyId}: AI budget ${args.budgetMicroUsd === 'default' ? 'default (10 USD)' : `${args.budgetMicroUsd / 1_000_000} USD`} / month`);
    }
    if (args.docSwitch && state) {
      console.log(
        `company ${args.companyId}: ${args.docSwitch.docType} ${state.enabled ? 'ON' : 'off'}` +
          ` (model ${state.model ?? '-'}, pack ${state.pack_version ?? '-'}, sector ${state.sector ?? '-'})`,
      );
    }
  } finally {
    await db.close();
  }
}
