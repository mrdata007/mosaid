// Cell value parsing, shared by the importer screens and the server (copied from
// tools/odoo-import/src/values.ts; the CLI keeps its own copy for now, plan D4).
// Money is integer centimes (MAD); never summed as floats.
import { z } from 'zod';
import type { ImportCell } from './cells.js';

/**
 * A number typed or pasted by someone with an Arabic keyboard -> plain ASCII (#350): Arabic-Indic (U+0660-0669)
 * and Eastern Arabic/Persian (U+06F0-06F9) digits become 0-9, the Arabic decimal mark U+066B becomes `decimal`,
 * the Arabic thousands mark U+066C is dropped. Other text is left alone. Names and codes are never passed here.
 */
export function normalizeNumberText(s: string, decimal: '.' | ',' = '.'): string {
  const t = s
    .replace(/[\u0660-\u0669\u06F0-\u06F9]/g, (c) => String(c.charCodeAt(0) & 0xf))
    .replace(/\u066B/g, decimal)
    .replace(/\u060C/g, ',');
  // U+066C is accepted only as a real thousands mark (1-3 digits, then groups of exactly 3); anywhere else it stays,
  // so the caller's own check refuses the entry (S1, review of #356)
  const g = /^([-(]?\d{1,3})((?:\u066C\d{3})+)(?![\d\u066C])([\s\S]*)$/.exec(t);
  return g ? g[1] + g[2]!.replace(/\u066C/g, '') + g[3] : t;
}

/** Digits only: Arabic-Indic and Persian digits become 0-9; nothing else changes (ids, phones, dates, codes). */
export function normalizeDigits(s: string): string {
  return s.replace(/[\u0660-\u0669\u06F0-\u06F9]/g, (c) => String(c.charCodeAt(0) & 0xf));
}

/** A phone number or an e-mail as typed: digits Western unless it is an e-mail (an address is never touched). */
export function normalizeContact(s: string): string {
  return s.includes('@') ? s : normalizeDigits(s);
}

/** What the value parsers accept: an import cell, or a Date (older readers, tests). */
export type ValueCell = ImportCell | Date;

export type MoneyResult = { ok: true; centimes: number } | { ok: false; reason: string };
export type DateResult = { ok: true; date: string } | { ok: false; reason: string };

const SPACES = /[\s   ]/g;
const CURRENCY = /(mad|dhs?|dirhams?|د\.م\.?)$/i;

/** Trimmed text with inner whitespace collapsed; blank -> null. Numbers / booleans as text. */
export function cellText(v: ValueCell): string | null {
  if (v === null) return null;
  if (v instanceof Date) return isoDate(v);
  const s = String(v)
    .replace(/[\s  ]+/g, ' ')
    .trim();
  return s === '' ? null : s;
}

/**
 * Amount -> centimes. Strings: spaces / NBSP thousands, "DH" / "MAD" suffix, minus or (brackets).
 * Both ',' and '.' present: the last one is the decimal mark. Only one kind: decimal mark when it
 * is used once and followed by 1-2 digits (or none); groups of exactly 3 after it are ambiguous
 * ("1,234" = 1.234 or 1234?) and refused. Number cells: at most 2 decimals.
 */
export function parseMoney(v: ValueCell): MoneyResult {
  if (v === null || typeof v === 'boolean' || v instanceof Date) return { ok: false, reason: 'not_a_number' };
  if (typeof v === 'number') {
    if (!Number.isFinite(v)) return { ok: false, reason: 'not_a_number' };
    const c = Math.round(v * 100);
    if (Math.abs(v * 100 - c) > 1e-6 || !Number.isSafeInteger(c)) return { ok: false, reason: 'more_than_2_decimals' };
    return { ok: true, centimes: c === 0 ? 0 : c };
  }
  let s = normalizeNumberText(v, ',').replace(SPACES, '');
  let neg = false;
  if (/^\(.*\)$/.test(s)) {
    neg = true;
    s = s.slice(1, -1);
  }
  s = s.replace(CURRENCY, '');
  if (s.startsWith('-')) {
    neg = !neg;
    s = s.slice(1);
  }
  if (!/^[0-9.,]+$/.test(s) || !/[0-9]/.test(s)) return { ok: false, reason: 'not_a_number' };

  let intPart: string;
  let frac = '';
  const lastComma = s.lastIndexOf(',');
  const lastDot = s.lastIndexOf('.');
  if (lastComma >= 0 && lastDot >= 0) {
    const dec = lastComma > lastDot ? ',' : '.';
    const thou = dec === ',' ? '.' : ',';
    const at = s.lastIndexOf(dec);
    intPart = s.slice(0, at);
    frac = s.slice(at + 1);
    if (intPart.includes(dec) || !/^\d{1,3}([.,]\d{3})*$/.test(intPart) || intPart.split(thou).length < 2) {
      return { ok: false, reason: 'not_a_number' };
    }
    intPart = intPart.split(thou).join('');
  } else if (lastComma >= 0 || lastDot >= 0) {
    const mark = lastComma >= 0 ? ',' : '.';
    const parts = s.split(mark);
    if (parts.length === 2 && (parts[1] ?? '').length <= 2) {
      intPart = parts[0] ?? '';
      frac = parts[1] ?? '';
    } else if (parts.length > 2 && /^\d{1,3}$/.test(parts[0] ?? '') && parts.slice(1).every((p) => /^\d{3}$/.test(p))) {
      intPart = parts.join('');
    } else {
      return { ok: false, reason: 'ambiguous_amount' };
    }
  } else {
    intPart = s;
  }
  if (!/^\d*$/.test(intPart) || !/^\d{0,2}$/.test(frac)) return { ok: false, reason: 'not_a_number' };
  const c = Number(intPart || '0') * 100 + Number((frac + '00').slice(0, 2));
  if (!Number.isSafeInteger(c)) return { ok: false, reason: 'too_large' };
  return { ok: true, centimes: neg && c !== 0 ? -c : c };
}

function isoDate(d: Date): string {
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, '0');
  const day = String(d.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function validYmd(y: number, m: number, d: number): string | null {
  if (y < 1900 || y > 2999 || m < 1 || m > 12 || d < 1) return null;
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) return null;
  return isoDate(dt);
}

/** YYYY-MM-DD[ time], DD/MM/YYYY, DD-MM-YYYY, DD.MM.YYYY, or a Date cell (read as UTC). */
export function parseDate(v: ValueCell): DateResult {
  if (v instanceof Date) {
    return Number.isNaN(v.getTime()) ? { ok: false, reason: 'not_a_date' } : { ok: true, date: isoDate(v) };
  }
  const raw = cellText(v);
  if (raw === null) return { ok: false, reason: 'not_a_date' };
  const s = normalizeDigits(raw);
  let m = /^(\d{4})-(\d{2})-(\d{2})(?:[ T].*)?$/.exec(s);
  let out: string | null = null;
  if (m) out = validYmd(Number(m[1]), Number(m[2]), Number(m[3]));
  else {
    m = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})(?: .*)?$/.exec(s);
    if (m) out = validYmd(Number(m[3]), Number(m[2]), Number(m[1]));
  }
  return out ? { ok: true, date: out } : { ok: false, reason: 'not_a_date' };
}

const TRUE_WORDS = new Set(['true', 'vrai', '1', 'oui', 'yes', 'x', 'societe', 'company', 'entreprise', 'نعم']);
const FALSE_WORDS = new Set(['false', 'faux', '0', 'non', 'no', 'particulier', 'individu', 'individuel', 'person', 'personne', 'لا']);

/** Accents off, lower case, trimmed. */
export function fold(s: string): string {
  return s
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .trim();
}

export function parseBool(v: ValueCell): boolean | null {
  if (typeof v === 'boolean') return v;
  const s = cellText(v);
  if (s === null) return null;
  const f = fold(s);
  if (TRUE_WORDS.has(f)) return true;
  if (FALSE_WORDS.has(f)) return false;
  return null;
}

export type PhoneResult = { ok: true; phone: string | null; padded?: boolean } | { ok: false };

/**
 * A phone cell -> the form the partner forms store and accept (contract core.ts: "+" then 9-15
 * digits, or digits only): a Moroccan number becomes its 10-digit national form "0612345678"
 * (+212 / 00212 / 212 prefix, a "(0)" after it, spaces, dots, dashes, slashes and brackets dropped);
 * a foreign number keeps "+" and its digits ("0033 1 23…" -> "+33123…"). A 9-digit number (an Excel
 * number cell, or text) that lost its 0 gets it back (padded: true, a warning). Anything else
 * (letters, too few or too many digits) -> { ok: false }. Blank -> { ok: true, phone: null }.
 */
export function normalizePhone(v: ValueCell): PhoneResult {
  if (v === null || v instanceof Date || typeof v === 'boolean') return v === null ? { ok: true, phone: null } : { ok: false };
  if (typeof v === 'number' && !(Number.isSafeInteger(v) && v > 0)) return { ok: false };
  const s = normalizeDigits(String(v))
    .replace(/[\s  .\-–—/()[\]]/g, '')
    .trim();
  if (s === '') return { ok: true, phone: null };
  if (!/^\+?\d+$/.test(s)) return { ok: false };
  let intl: string | null = null;
  if (s.startsWith('+')) intl = s.slice(1);
  else if (s.startsWith('00')) intl = s.slice(2);
  else if (/^212\d{9,10}$/.test(s)) intl = s;
  if (intl !== null) {
    if (intl.startsWith('212')) {
      const rest = intl.slice(3).replace(/^0(?=\d{9}$)/, '');
      return /^[5-8]\d{8}$/.test(rest) ? { ok: true, phone: `0${rest}` } : { ok: false };
    }
    return /^[1-9]\d{7,14}$/.test(intl) ? { ok: true, phone: `+${intl}` } : { ok: false };
  }
  if (/^0[5-8]\d{8}$/.test(s)) return { ok: true, phone: s };
  if (/^[5-8]\d{8}$/.test(s)) return { ok: true, phone: `0${s}`, padded: true };
  return { ok: false };
}

export type EmailResult = { ok: true; email: string | null } | { ok: false; reason: 'email_format' | 'email_several' | 'too_long' };

/** Marks nobody sees that come along when an address is copied (zero-width, right-to-left): never part of it. */
const INVISIBLE = /[\u00AD\u200B-\u200F\u202A-\u202E\u2060-\u2069\uFEFF]/g;
/** As the sign-up form and the senders of a customer's e-mails (z.email): an address kept here is one they can use. */
const EmailAddress = z.string().toLowerCase().pipe(z.email());

/**
 * An e-mail cell -> the one address the customer card keeps (customers.set_mail: lower case, 254 characters at
 * most). Several addresses in the cell -> refused, never guessed. Blank, or a lone sign ("-") -> email: null.
 */
export function normalizeEmail(v: ValueCell): EmailResult {
  const s = cellText(typeof v === 'string' ? v.replace(INVISIBLE, '') : v);
  if (s === null || !/[\p{L}\p{N}@]/u.test(s)) return { ok: true, email: null };
  if (s.split(/[\s,;/|]+/).filter((part) => part.includes('@')).length > 1) return { ok: false, reason: 'email_several' };
  if (s.length > 254) return { ok: false, reason: 'too_long' };
  const r = EmailAddress.safeParse(s);
  return r.success ? { ok: true, email: r.data } : { ok: false, reason: 'email_format' };
}

export interface IceResult {
  ice: string | null;
  warning?: 'ice_format' | 'ice_padded';
}

/**
 * ICE = 15 digits, same rule as app.is_valid_ice. Spaces, dots and dashes are dropped. A number
 * cell (XLSX) loses leading zeros: it is padded back to 15 digits with the warning ice_padded.
 */
export function normalizeIce(v: ValueCell): IceResult {
  if (typeof v === 'number' && Number.isSafeInteger(v) && v > 0) {
    const s = String(v);
    if (s.length === 15) return { ice: s };
    if (s.length < 15) return { ice: s.padStart(15, '0'), warning: 'ice_padded' };
    return { ice: null, warning: 'ice_format' };
  }
  const s = cellText(v);
  if (s === null) return { ice: null };
  const digits = normalizeDigits(s).replace(/[\s.\-]/g, '');
  if (/^\d{15}$/.test(digits)) return { ice: digits };
  return { ice: null, warning: 'ice_format' };
}
