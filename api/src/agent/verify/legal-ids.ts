import { legalIdProblem, legalIdWarning, normalizeLegalId } from '@erp/contract';
import type { VerifyIssue } from '../types.js';

type LegalIds = Partial<Record<'ice' | 'taxId' | 'tradeRegister', string | null>>;

/** Keep unusual lengths advisory, just like the contract. Do not echo document text. */
export function verifyLegalIds(ids: LegalIds) {
  const issues: VerifyIssue[] = [];
  const warnings: VerifyIssue[] = [];
  for (const key of ['ice', 'taxId', 'tradeRegister'] as const) {
    const raw = ids[key];
    if (raw == null) continue;
    const problem = normalizeLegalId(raw) === '' ? 'missing' : legalIdProblem(key, raw);
    if (problem) issues.push({ code: problem, path: [key] });
    else if (legalIdWarning(key, raw)) warnings.push({ code: 'unusual_length', path: [key] });
  }
  return { issues, warnings };
}
