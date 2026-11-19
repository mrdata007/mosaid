import type { DocLabel } from './labels.js';

/** What the model answers for one document (see reader.ts schema). */
export interface DocAnswer {
  doc_type: string;
  doc_number: string | null;
  date: string | null;
  supplier_ice: string | null;
  total_ttc: number | null;
}

export const FIELDS = ['type', 'ttc', 'ice', 'date', 'number'] as const;
export type Field = (typeof FIELDS)[number];

/** Pass marks [Call, Ali to confirm] from the WhatsApp inbox plan, G-doc. */
export const PASS_MARKS: Record<Field, number> = { type: 0.95, ttc: 0.95, ice: 0.95, date: 0.9, number: 0.9 };

export const FIELD_NAMES: Record<Field, string> = {
  type: 'document type',
  ttc: 'total TTC exact',
  ice: 'supplier ICE exact (when printed)',
  date: 'date',
  number: 'document number',
};

/** Per field: true/false when the label has a value, null when it does not apply. */
export type DocScore = Record<Field, boolean | null>;

const fold = (s: string): string =>
  s
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .trim()
    .toLowerCase();

/** "N° 006202", "#006202", "006 202" -> "006202". Leading zeros are kept: exact means exact. */
export function normNumber(s: string): string {
  return fold(s)
    .replace(/^(n\s*[°o]|no\.?|num(ero)?\.?|#)\s*/i, '')
    .replace(/[^a-z0-9]/g, '')
    .toUpperCase();
}

export const normICE = (s: string): string => s.replace(/\D/g, '');

/** Score one answer against its label. A missing answer (failed call) counts as wrong on every field that applies. */
export function scoreDoc(label: DocLabel, answer: DocAnswer | null): DocScore {
  const a = answer;
  return {
    type: label.type === '' ? null : a !== null && fold(a.doc_type) === fold(label.type),
    ttc:
      label.totalTTC === null
        ? null
        : a !== null && a.total_ttc !== null && Math.abs(a.total_ttc - label.totalTTC) < 0.005,
    ice:
      label.supplierICE === null
        ? null
        : a !== null && a.supplier_ice !== null && normICE(a.supplier_ice) === normICE(label.supplierICE),
    date: label.date === null ? null : a !== null && a.date !== null && a.date.trim() === label.date,
    number:
      label.docNumber === null
        ? null
        : a !== null && a.doc_number !== null && normNumber(a.doc_number) === normNumber(label.docNumber),
  };
}

export interface FieldRate {
  correct: number;
  /** Documents where the field applies. */
  n: number;
  /** null when n = 0. */
  rate: number | null;
}

export type Summary = Record<Field, FieldRate>;

export function summarize(scores: DocScore[]): Summary {
  const out = {} as Summary;
  for (const f of FIELDS) {
    const applicable = scores.map((s) => s[f]).filter((v): v is boolean => v !== null);
    const correct = applicable.filter(Boolean).length;
    out[f] = { correct, n: applicable.length, rate: applicable.length === 0 ? null : correct / applicable.length };
  }
  return out;
}

/** Every field with data meets its mark. A summary with no data at all does not pass. */
export function passes(summary: Summary): boolean {
  const withData = FIELDS.filter((f) => summary[f].n > 0);
  return withData.length > 0 && withData.every((f) => (summary[f].rate ?? 0) >= PASS_MARKS[f]);
}
