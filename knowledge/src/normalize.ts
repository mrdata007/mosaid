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

/** Turn "1 234 567,89", "1.234.567,89", "1234567.89", "0,5" into a JS number; null when it is not a number. */
function parseDecimal(input: string): number | null {
  let s = input.replace(/[\s  ]/g, '');
  if (s.includes(',')) {
    s = s.replace(/\./g, '').replace(',', '.');
  } else if ((s.match(/\./g) ?? []).length > 1) {
    s = s.replace(/\./g, '');
  }
  if (!/^-?\d+(\.\d+)?$/.test(s)) return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

function normAmount(raw: string | number): number | null {
  if (typeof raw === 'number') return Number.isFinite(raw) ? Math.round(raw * 100) : null;
  const s = raw.replace(/\b(?:dhs?|mad|ttc|ht)\b/gi, '').trim();
  const n = parseDecimal(s);
  return n === null ? null : Math.round(n * 100);
}

function normPercent(raw: string | number): number | null {
  if (typeof raw === 'number') return Number.isFinite(raw) ? Math.round(raw * 100) : null;
  const n = parseDecimal(raw.replace('%', ''));
  return n === null ? null : Math.round(n * 100);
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
      return typeof raw === 'number' ? (Number.isFinite(raw) ? raw : null) : parseDecimal(raw);
    case 'date':
      return typeof raw === 'string' ? normDate(raw) : null;
    case 'list': {
      const items = String(raw)
        .split(';')
        .map(foldText)
        .filter((x) => x !== '');
      return items.length ? [...new Set(items)].sort().join(';') : null;
    }
    case 'text': {
      const t = foldText(String(raw));
      return t === '' ? null : t;
    }
  }
}
