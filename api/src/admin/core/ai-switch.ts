// AI switches and budgets: the rules shared by the server CLI (cli/set-ai-switch.ts) and the admin
// program (write-routes.ts). The database applies them again (app.set_ai_doc_switch /
// app.admin_add_company_sector / app.admin_set_ai_budget, 0097 / 0140; staff.set_ai_switch_once, 0207).
// A wrong value throws Error('invalid_input').
import { PRICED_MODELS } from '../../ai/client.js';

export const COMPANY_SECTORS = ['btp', 'amenagement', 'negoce', 'fabrication'] as const;
export const PACK_SECTORS = ['commun', ...COMPANY_SECTORS] as const;
export const DOC_TYPE_RE = /^[a-z][a-z0-9_]{0,63}$/;
export const MODEL_MAX = 100;
export const PACK_VERSION_MAX = 32;
/** app.admin_set_ai_budget's range, micro-USD. */
export const BUDGET_MAX_MICRO_USD = 1_000_000_000_000;

export interface DocSwitch {
  docType: string;
  enabled: boolean;
  model: string | null;
  packVersion: string | null;
  docSector: string | null;
}

export const isCompanySector = (s: unknown): boolean => typeof s === 'string' && (COMPANY_SECTORS as readonly string[]).includes(s);

/** A Marches (0141) or calculator (1440, calc_lines / calc_prices) document type runs only with a model the database can price (app._ai_price). */
export const needsPricedModel = (docType: string): boolean => docType.startsWith('marches_') || docType.startsWith('calc_');
export const isPricedModel = (m: string): boolean => (PRICED_MODELS as readonly string[]).includes(m);

/** Shape of one switch change. A model given for a marches_* type must be priced. */
export function checkDocSwitch(s: DocSwitch): void {
  if (!DOC_TYPE_RE.test(s.docType) || typeof s.enabled !== 'boolean') throw new Error('invalid_input');
  if (s.model !== null && (s.model.trim() === '' || s.model.length > MODEL_MAX)) throw new Error('invalid_input');
  if (needsPricedModel(s.docType) && s.model !== null && !isPricedModel(s.model)) throw new Error('invalid_input');
  if (s.packVersion !== null && (s.packVersion.trim() === '' || s.packVersion.length > PACK_VERSION_MAX)) throw new Error('invalid_input');
  if (s.docSector !== null && !(PACK_SECTORS as readonly string[]).includes(s.docSector)) throw new Error('invalid_input');
}

/** "12" / "12.5" / "12.50" USD -> micro-USD (cents kept); anything else invalid_input. */
export function usdToMicro(raw: string): number {
  if (!/^\d{1,6}(\.\d{1,2})?$/.test(raw)) throw new Error('invalid_input');
  return Math.round(Number(raw) * 100) * 10_000;
}

/** null = back to the default (10 USD). */
export function checkBudget(limitMicroUsd: number | null): void {
  if (limitMicroUsd === null) return;
  if (!Number.isSafeInteger(limitMicroUsd) || limitMicroUsd < 0 || limitMicroUsd > BUDGET_MAX_MICRO_USD) throw new Error('invalid_input');
}
