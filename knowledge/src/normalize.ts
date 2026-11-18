import type { FieldKind } from './schema.js';

export type Raw = string | number | null | undefined;

export function foldText(s: string): string {
  return s
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

const MONTHS: Record<string, number> = {
  janvier: 1, fevrier: 2, mars: 3, avril: 4, mai: 5, juin: 6,
  juillet: 7, aout: 8, septembre: 9, octobre: 10, novembre: 11, decembre: 12,
};

function isoDate(y: number, m: number, d: number): string | null {
  if (m < 1 || m > 12 || d < 1 || y < 1900 || y > 2200) return null;
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) return null;
  return `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

function normDate(s: string): string | null {
  const t = foldText(s);
  let m = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(t);
  if (m) return isoDate(+m[1]!, +m[2]!, +m[3]!);
  m = /^(\d{1,2})\s*[/.\-]\s*(\d{1,2})\s*[/.\-]\s*(\d{4})$/.exec(t);
  if (m) return isoDate(+m[3]!, +m[2]!, +m[1]!);
  m = /^(\d{1,2})(?:er)?\s+([a-z]+)\s+(\d{4})$/.exec(t);
  if (m) {
    const mo = MONTHS[m[2]!];
    return mo ? isoDate(+m[3]!, mo, +m[1]!) : null;
  }
  return null;
}

/**
 * Fold for comparing text as printed (same spirit as G-tender's qualification compare): case, accents, every
 * punctuation mark, quotes and apostrophes (’ ' " « »), "n°" / "nº" / "no" before a number, and all spaces.
 * "AO n° 12/2026" and "AO 12-2026" give the same string. NFKD also turns m³ into m3.
 */
export function foldCompare(s: string): string {
  return s
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/n\s*°/g, ' ')
    .replace(/\bno\b\.?(?=\s*\d)/g, ' ')
    .replace(/[^\p{L}\p{N}]/gu, '');
}

/**
 * Turn "1 234 567,89", "1.234.567,89", "1234567.89", "0,5" into a JS number; null when it is not a number or the
 * separators are ambiguous: English "1,234.56", several commas, dot groups that are not 3 digits. With
 * `amount`, a single dot followed by exactly 3 digits ("1.234": 1 234 or 1,234?) is ambiguous too.
 */
function parseDecimal(input: string, amount = false): number | null {
  let s = input.replace(/[\s  ]/g, '');
  const commas = (s.match(/,/g) ?? []).length;
  const dots = (s.match(/\./g) ?? []).length;
  if (commas > 1) return null;
  if (commas === 1) {
    if (s.lastIndexOf('.') > s.indexOf(',')) return null; // "1,234.56"
    if (dots > 0 && !/^-?\d{1,3}(\.\d{3})+,/.test(s)) return null;
    s = s.replace(/\./g, '').replace(',', '.');
  } else if (dots > 1) {
    if (!/^-?\d{1,3}(\.\d{3})+$/.test(s)) return null;
    s = s.replace(/\./g, '');
  } else if (dots === 1 && amount && /^-?\d+\.\d{3}$/.test(s)) {
    return null;
  }
  if (!/^-?\d+(\.\d+)?$/.test(s)) return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

/** One number as written: French thousands groups ("1 234 567,89", "1.234.567,89") or a plain decimal ("0,5", "1234.56"). */
const NUM = String.raw`-?\d{1,3}(?:[   .]\d{3})+(?:,\d+)?(?!\d)|-?\d+(?:[.,]\d+)?`;
const FIRST_NUM = new RegExp(NUM);
const FIRST_PCT = new RegExp(String.raw`(${NUM})\s*(%|‰)`);

/** The first number in the text: "240 jours" -> 240. */
function firstNumber(s: string): number | null {
  const m = FIRST_NUM.exec(s);
  return m ? parseDecimal(m[0]) : null;
}

const UNIT_END = /\s*(?<!\p{L})(?:dhs?|mad|ttc|ht)\.?\s*$/iu;
const UNIT_START = /^\s*(?:dhs?|mad)\s+/i;

function normAmount(raw: string | number): number | null {
  if (typeof raw === 'number') return Number.isFinite(raw) ? Math.round(raw * 100) : null;
  // Units only at the ends, as whole words: never inside a word ("madame") or a number ("500 DH.5").
  let s = raw.trim().replace(UNIT_START, '');
  for (let prev = ''; prev !== s; ) {
    prev = s;
    s = s.replace(UNIT_END, '');
  }
  const n = parseDecimal(s, true);
  return n === null ? null : Math.round(n * 100);
}

/** First percent (or per mille) in the text: "10 % (dix pour cent)" -> 1000 bp, "1 ‰" -> 10 bp; else the first number as percent. */
function normPercent(raw: string | number): number | null {
  if (typeof raw === 'number') return Number.isFinite(raw) ? Math.round(raw * 100) : null;
  const m = FIRST_PCT.exec(raw);
  const n = m ? parseDecimal(m[1]!) : firstNumber(raw);
  if (n === null) return null;
  return Math.round(m?.[2] === '‰' ? n * 10 : n * 100);
}

/**
 * Bring a value to a form where two values can be compared. For comparison only.
 * Returns null when the value is empty or cannot be understood.
 * A plain JS number for amount_centimes is dirhams; for percent_bp it is percent.
 */
export function normalizeValue(kind: FieldKind, raw: Raw): string | number | null {
  if (raw === null || raw === undefined) return null;
  if (typeof raw === 'string' && raw.trim() === '') return null;
  switch (kind) {
    case 'amount_centimes':
      return normAmount(raw);
    case 'percent_bp':
      return normPercent(raw);
    case 'number':
      return typeof raw === 'number' ? (Number.isFinite(raw) ? raw : null) : firstNumber(raw);
    case 'date':
      return typeof raw === 'string' ? normDate(raw) : null;
    case 'list': {
      const items = String(raw)
        .split(/[;\n]/)
        .map(foldCompare)
        .filter((x) => x !== '');
      return items.length ? [...new Set(items)].sort().join(';') : null;
    }
    case 'text': {
      const t = foldCompare(String(raw));
      return t === '' ? null : t;
    }
  }
}
