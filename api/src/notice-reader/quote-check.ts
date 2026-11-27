// The quote check of the shared notice reader (spec agent-tenders-2026-11-27.md §3a "Quote check", audit B2 and
// re-check F1-F3). Pure code, run on every item of the model's answer BEFORE anything is stored:
//  1. clean the cited field (a lot item: that lot's own row only) and the quote: NFKC; every Unicode Cc and Cf
//     character removed (F3: by category, not by list: zero-width, bidi overrides U+202A-E / U+2066-9, U+061C,
//     U+00AD, U+2060-2064, U+FEFF, ...); Arabic tatweel and diacritics removed; spaces collapsed. For matching only,
//     also fold case, Latin accents, ligatures and Arabic letter variants (أ إ آ ٱ -> ا, ى -> ي, ة -> ه);
//  2. the quote must be found in that one cleaned field, and the matched span holds at least 2 words AND at least
//     10 characters (F1: "زيارة إجبارية" and "visite obligatoire" must pass);
//  3. the span holds a key word of the code (French or Arabic list of knowledge/commun/notice-tags.yaml); for a
//     REQUIREMENT code, a negation word anywhere in the span OR in the rest of its source sentence drops the item
//     (F2; Fable review S1: a short quote cannot cut "n'est pas" off), plus the code's own negations ("ou équivalent"
//     for marque_imposee); trade codes skip that rule;
//  4. what is kept is the matching span of the CLEANED SOURCE field, never the model's string.
// Failed items are dropped and counted. The database checks every stored span again (app._notice_ai_span_ok, the
// same cleaning in SQL).
import type { NoticeTags } from '../../../knowledge/src/notice-tags.js';

export const NOTICE_FIELDS = ['object', 'buyer_name', 'place', 'activity_domains', 'agrements', 'qualification_text', 'meeting'] as const;
export const LOT_FIELDS = ['object', 'qualification_text', 'agrements'] as const;
export type NoticeField = (typeof NOTICE_FIELDS)[number];

/** What the reader may see of a notice (notice_reader.claim's source). */
export interface NoticeSource {
  notice: Partial<Record<NoticeField, string>> & { variant?: boolean };
  lots?: ({ lot_no: number } & Partial<Record<(typeof LOT_FIELDS)[number], string>>)[];
}

/** One item as the model answers it. */
export interface AnswerItem {
  code: string;
  lot: number | null;
  field: string;
  quote: string;
}

/** One item as stored (and shown): codes, the lot, the field and the SOURCE span. */
export interface StoredItem {
  kind: 'trade' | 'req';
  code: string;
  lotNo: number | null;
  field: string;
  span: string;
}

export type DropReason = 'unknown_code' | 'bad_field' | 'bad_lot' | 'lot_cut' | 'not_in_field' | 'too_short' | 'no_keyword' | 'negation' | 'duplicate' | 'too_long';

export const MIN_WORDS = 2;
export const MIN_CHARS = 10;
export const MAX_SPAN = 300;

const SPACES = /[\u0009-\u000D\u0085\u00A0\u1680\u2000-\u200A\u2028\u2029\u202F\u205F\u3000]/gu;
const CC_CF = /[\p{Cc}\p{Cf}]/gu;
const ARABIC_MARKS = /[\u0640\u064B-\u065F\u0670]/gu;

/** Step 1 (also what is stored and shown). Same steps as app._ai_clean (0696). */
export function cleanText(s: string): string {
  return s
    .normalize('NFKC')
    .replace(SPACES, ' ')
    .replace(CC_CF, '')
    .replace(ARABIC_MARKS, '')
    .replace(/ {2,}/g, ' ')
    .replace(/^ +| +$/g, '');
}

const LETTER = /[\p{L}\p{N}]/u;
const ARABIC = /[\u0600-ۿ]/u;

function foldChar(c: string): string {
  let f = c.toLowerCase().normalize('NFD').replace(/\p{M}/gu, '');
  f = f
    .replace(/œ/g, 'oe')
    .replace(/æ/g, 'ae')
    .replace(/[’‘`´]/g, "'")
    .replace(/[أإآٱ]/g, 'ا')
    .replace(/ى/g, 'ي')
    .replace(/ة/g, 'ه');
  return f;
}

/** The folded text and, for each folded UTF-16 unit, where its source character starts and ends in the input. */
export function foldWithMap(cleaned: string): { text: string; start: number[]; end: number[] } {
  let text = '';
  const start: number[] = [];
  const end: number[] = [];
  let i = 0;
  for (const ch of cleaned) {
    const f = foldChar(ch);
    for (let k = 0; k < f.length; k++) {
      start.push(i);
      end.push(i + ch.length);
    }
    text += f;
    i += ch.length;
  }
  return { text, start, end };
}

export const fold = (s: string): string => foldWithMap(cleanText(s)).text;

/** Arabic proclitics tolerated before an Arabic key word (و ف ب ل ك, the article, and their mixes). */
const PROCLITIC = /^(و|ف|ب|ل|ك)?(ال|لل)?$/u;

/** Does `kw` (folded) start a word of `text` (folded)? Arabic key words may follow a proclitic. Whole word when `whole`. */
export function hasWord(text: string, kw: string, whole: boolean): boolean {
  if (kw === '') return false;
  const prefixOnly = kw.endsWith('*');
  const k = prefixOnly ? kw.slice(0, -1) : kw;
  const arabic = ARABIC.test(k);
  for (let p = text.indexOf(k); p >= 0; p = text.indexOf(k, p + 1)) {
    let ws = p;
    while (ws > 0 && LETTER.test(text[ws - 1]!)) ws--;
    const before = text.slice(ws, p);
    const leftOk = before === '' || (arabic && PROCLITIC.test(before));
    if (!leftOk) continue;
    const after = text[p + k.length];
    if (whole && !prefixOnly && after !== undefined && LETTER.test(after)) continue;
    return true;
  }
  return false;
}

export interface TagRules {
  trades: Map<string, string[]>;
  requirements: Map<string, string[]>;
  negations: string[];
  /** A requirement's own negation words (marque_imposee: "équivalent"). */
  requirementNegations: Map<string, string[]>;
}

/** The folded key words per code, from the versioned list. */
export function tagRules(tags: NoticeTags): TagRules {
  const f = (ws: string[]) => ws.map((w) => (w.endsWith('*') ? `${fold(w.slice(0, -1))}*` : fold(w)));
  return {
    trades: new Map(tags.trades.map((t) => [t.code, f([...t.words_fr, ...t.words_ar])])),
    requirements: new Map(tags.requirements.map((r) => [r.code, f([...r.words_fr, ...r.words_ar])])),
    negations: f(tags.negations),
    requirementNegations: new Map(tags.requirements.map((r) => [r.code, f(r.negations ?? [])])),
  };
}

const wordCount = (s: string) => s.split(' ').filter((w) => LETTER.test(w)).length;

/** Sentence ends in a notice field: ; ! ? ؛ ؟ and a dot not followed by a letter or digit ("A.2" is not an end). */
const isEnd = (field: string, i: number): boolean => {
  const c = field[i]!;
  if (/[;!?\u061B\u061F]/u.test(c)) return true;
  return c === '.' && !/[\p{L}\p{N}]/u.test(field[i + 1] ?? '');
};

/** The whole sentence of the cleaned field holding [from, to). */
export function sourceSentence(field: string, from: number, to: number): string {
  let s = from;
  while (s > 0 && !isEnd(field, s - 1)) s--;
  let e = to;
  while (e < field.length && !isEnd(field, e)) e++;
  return field.slice(s, e);
}

/** Checks one item; returns the stored item or why it is dropped. `lotsIncluded`: the lots the model was shown. */
export function checkItem(source: NoticeSource, item: AnswerItem, rules: TagRules, lotsIncluded: ReadonlySet<number>): StoredItem | DropReason {
  const kind = rules.trades.has(item.code) ? 'trade' : rules.requirements.has(item.code) ? 'req' : null;
  if (kind === null) return 'unknown_code';
  let raw: string | undefined;
  if (item.lot === null) {
    if (!(NOTICE_FIELDS as readonly string[]).includes(item.field)) return 'bad_field';
    raw = source.notice[item.field as NoticeField];
  } else {
    if (!(LOT_FIELDS as readonly string[]).includes(item.field)) return 'bad_field';
    const lot = (source.lots ?? []).find((l) => l.lot_no === item.lot);
    if (!lot) return 'bad_lot';
    if (!lotsIncluded.has(item.lot)) return 'lot_cut';
    raw = lot[item.field as (typeof LOT_FIELDS)[number]];
  }
  if (typeof raw !== 'string' || typeof item.quote !== 'string') return 'not_in_field';
  const field = cleanText(raw);
  const f = foldWithMap(field);
  const q = foldWithMap(cleanText(item.quote)).text;
  if (q === '') return 'not_in_field';
  const at = f.text.indexOf(q);
  if (at < 0) return 'not_in_field';
  const from = f.start[at]!;
  const to = f.end[at + q.length - 1]!;
  const span = field.slice(from, to).replace(/^ +| +$/g, '');
  if ([...span].length > MAX_SPAN) return 'too_long';
  if (wordCount(span) < MIN_WORDS || [...span].length < MIN_CHARS) return 'too_short';
  const folded = fold(span);
  const words = (kind === 'trade' ? rules.trades : rules.requirements).get(item.code)!;
  if (!words.some((w) => hasWord(folded, w, false))) return 'no_keyword';
  if (kind === 'req') {
    const sentence = fold(sourceSentence(field, from, to));
    const neg = [...rules.negations, ...(rules.requirementNegations.get(item.code) ?? [])];
    if (neg.some((w) => hasWord(folded, w, true) || hasWord(sentence, w, true))) return 'negation';
  }
  return { kind, code: item.code, lotNo: item.lot, field: item.field, span };
}

/** Every item of an answer: the kept ones (one per (kind, code, lot)) and the count dropped, with the reasons. */
export function checkItems(
  source: NoticeSource,
  items: readonly AnswerItem[],
  rules: TagRules,
  lotsIncluded: ReadonlySet<number>,
): { items: StoredItem[]; dropped: number; reasons: DropReason[] } {
  const kept: StoredItem[] = [];
  const reasons: DropReason[] = [];
  const keys = new Set<string>();
  for (const it of items) {
    const r = checkItem(source, it, rules, lotsIncluded);
    if (typeof r === 'string') {
      reasons.push(r);
      continue;
    }
    const key = `${r.kind}:${r.code}:${r.lotNo ?? '-'}`;
    if (keys.has(key)) {
      reasons.push('duplicate');
      continue;
    }
    keys.add(key);
    kept.push(r);
  }
  return { items: kept, dropped: reasons.length, reasons };
}
