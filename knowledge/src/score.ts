import type { DocType } from './schema.js';
import { evalCheck, type CheckResult } from './expr.js';
import { normalizeValue, type Raw } from './normalize.js';

export interface DocScore {
  moneyDateTotal: number;
  moneyDateOk: number;
  otherTotal: number;
  otherOk: number;
  invented: string[];
  /** Keys of fields present in the truth that the reading got wrong or left empty (keys only, never values). */
  missed: string[];
  checks: { id: string; result: CheckResult }[];
}

export interface Summary {
  moneyDateRate: number;
  otherRate: number;
  invented: number;
  checkFails: number;
}

const MONEY_DATE = new Set(['amount_centimes', 'date']);

function asRaw(v: unknown): Raw {
  if (v === null || v === undefined) return null;
  if (typeof v === 'string' || typeof v === 'number') return v;
  if (Array.isArray(v)) return v.map(String).join(';');
  return String(v);
}

const isEmpty = (v: Raw) => v === null || (typeof v === 'string' && v.trim() === '');

/**
 * Compare a reading with the truth, field by field. Both sides go through the same
 * normalising. Truth values are typed by a person from a CSV, written as printed on the
 * document (amounts in dirhams, e.g. "1 234 567,89"), like the G-tender labels. A model
 * that converts to centimes therefore scores as wrong. Each amount is compared to its own truth only (no HT/TTC guessing).
 */
export function scoreDocument(
  docType: DocType,
  truth: Record<string, unknown>,
  read: Record<string, unknown>,
): DocScore {
  const score: DocScore = { moneyDateTotal: 0, moneyDateOk: 0, otherTotal: 0, otherOk: 0, invented: [], missed: [], checks: [] };
  const numeric: Record<string, number | null> = {};

  for (const f of docType.fields) {
    const t = asRaw(truth[f.key]);
    const r = asRaw(read[f.key]);

    if (f.kind === 'amount_centimes' || f.kind === 'percent_bp' || f.kind === 'number') {
      const n = normalizeValue(f.kind, r);
      numeric[f.key] = typeof n === 'number' ? n : null;
    }

    if (isEmpty(t)) {
      if (!isEmpty(r)) score.invented.push(f.key);
      continue;
    }

    const money = MONEY_DATE.has(f.kind);
    if (money) score.moneyDateTotal++;
    else score.otherTotal++;

    const nt = normalizeValue(f.kind, t);
    const nr = normalizeValue(f.kind, r);
    if (nt !== null && nr !== null && nt === nr) {
      if (money) score.moneyDateOk++;
      else score.otherOk++;
    } else {
      score.missed.push(f.key);
    }
  }

  for (const c of docType.checks) score.checks.push({ id: c.id, result: evalCheck(c.expr, numeric) });
  return score;
}

export function summarizeDocs(scores: DocScore[]): Summary {
  let mdTotal = 0, mdOk = 0, oTotal = 0, oOk = 0, invented = 0, checkFails = 0;
  for (const s of scores) {
    mdTotal += s.moneyDateTotal;
    mdOk += s.moneyDateOk;
    oTotal += s.otherTotal;
    oOk += s.otherOk;
    invented += s.invented.length;
    checkFails += s.checks.filter((c) => c.result === 'fail').length;
  }
  return {
    moneyDateRate: mdTotal === 0 ? 1 : mdOk / mdTotal,
    otherRate: oTotal === 0 ? 1 : oOk / oTotal,
    invented,
    checkFails,
  };
}

export function passesPhase1(s: Summary): boolean {
  return s.moneyDateRate >= 0.95 && s.otherRate >= 0.9 && s.invented === 0;
}
