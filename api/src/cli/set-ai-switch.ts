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
import { PRICED_MODELS } from '../ai/client.js';
import { openAdminDb, requireEnv } from './pg-db.js';

export const COMPANY_SECTORS = ['btp', 'amenagement', 'negoce', 'fabrication'] as const;
export const PACK_SECTORS = ['commun', ...COMPANY_SECTORS] as const;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DOC_TYPE_RE = /^[a-z][a-z0-9_]{0,63}$/;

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
  if (sector !== null && !(COMPANY_SECTORS as readonly string[]).includes(sector)) throw new Error('invalid_input');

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
    else if (/^\d{1,6}(\.\d{1,2})?$/.test(budgetRaw)) budgetMicroUsd = Math.round(Number(budgetRaw) * 100) * 10_000;
    else throw new Error('invalid_input');
  }
  let docSwitch: SetAiSwitchArgs['docSwitch'] = null;
  if (docType === undefined) {
    if (on || off || model !== null || packVersion !== null || docSector !== null) throw new Error('invalid_input');
    if (sector === null && budgetMicroUsd === null) throw new Error('invalid_input');
  } else {
    if (!DOC_TYPE_RE.test(docType) || on === off) throw new Error('invalid_input');
    if (model !== null && (model.trim() === '' || model.length > 100)) throw new Error('invalid_input');
    // Marchés AI (0141): only a model the database can price (app._ai_price), else every run fails later.
    if (docType.startsWith('marches_') && model !== null && !(PRICED_MODELS as readonly string[]).includes(model)) {
      throw new Error('invalid_input');
    }
    if (packVersion !== null && (packVersion.trim() === '' || packVersion.length > 32)) throw new Error('invalid_input');
    if (docSector !== null && !(PACK_SECTORS as readonly string[]).includes(docSector)) throw new Error('invalid_input');
    docSwitch = { docType, enabled: on, model, packVersion, docSector };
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
    if (a.sector !== null) {
      await db.query('SELECT app.admin_add_company_sector($1, $2)', [a.companyId, a.sector]);
    }
    if (a.budgetMicroUsd !== null) {
      await db.query('SELECT app.admin_set_ai_budget($1, $2)', [a.companyId, a.budgetMicroUsd === 'default' ? null : a.budgetMicroUsd]);
    }
    let state: AiSwitchState | null = null;
    if (a.docSwitch) {
      const s = a.docSwitch;
      await db.query('SELECT app.set_ai_doc_switch($1, $2, $3, $4, $5, $6)', [a.companyId, s.docType, s.enabled, s.model, s.packVersion, s.docSector]);
      const r = await db.query<AiSwitchState>(
        'SELECT enabled, model, pack_version, sector FROM public.ai_doc_switches WHERE company_id = $1 AND doc_type = $2',
        [a.companyId, s.docType],
      );
      state = r[0] ?? null;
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
