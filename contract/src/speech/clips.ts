// Spoken words for the speaker button (voice design §6.2–6.3). Each spoken number is a list of
// pre-made clip ids; its text is always made from those ids, so text and audio cannot disagree.
// Ali confirmed the check tables (numbers-ary.csv, numbers-fr.csv) and phrases.csv on 2026-11-19.

export type SpeechLang = 'ary' | 'fr';
export interface Spoken { text: string; clips: string[] }

const ARY_UNITS = ['صفر', 'واحد', 'جوج', 'تلاتة', 'ربعة', 'خمسة', 'ستة', 'سبعة', 'تمنية', 'تسعة', 'عشرة',
  'حداش', 'تناش', 'تلطاش', 'ربعطاش', 'خمسطاش', 'سطاش', 'سبعطاش', 'تمنطاش', 'تسعطاش'];
const ARY_TENS = ['', '', 'عشرين', 'تلاتين', 'ربعين', 'خمسين', 'ستين', 'سبعين', 'تمانين', 'تسعين'];
const ARY_COMPOUND_UNITS = ['', 'واحد', 'تنين', 'تلاتة', 'ربعة', 'خمسة', 'ستة', 'سبعة', 'تمنية', 'تسعة'];
const ARY_HUNDREDS = ['', 'مية', 'متين', 'تلتمية', 'ربعمية', 'خمسمية', 'ستمية', 'سبعمية', 'تمنمية', 'تسعمية'];
const ARY_WORDS: Record<string, string> = {
  alf: 'ألف', alfayn: 'ألفين', alaf: 'آلاف', million: 'مليون',
  dirham: 'درهم', darahim: 'دراهم', santim: 'سنتيم', youm: 'يوم', yamat: 'أيام', youmayn: 'يومين',
};
const ARY_AND_ABLE = new Set(['alf', 'alfayn']);

function aryBelow100(n: number): string {
  if (n < 20) return ARY_UNITS[n]!;
  const t = Math.floor(n / 10), u = n % 10;
  return u === 0 ? ARY_TENS[t]! : `${ARY_COMPOUND_UNITS[u]} و${ARY_TENS[t]}`;
}

function buildAry(): Record<string, string> {
  const m: Record<string, string> = {};
  for (let n = 0; n < 100; n++) {
    m[`ary.n.${n}`] = aryBelow100(n);
    if (n > 0) m[`ary.and.n.${n}`] = `و${aryBelow100(n)}`;
  }
  for (let h = 1; h <= 9; h++) {
    m[`ary.h.${h}`] = ARY_HUNDREDS[h]!;
    m[`ary.and.h.${h}`] = `و${ARY_HUNDREDS[h]}`;
  }
  for (const [k, v] of Object.entries(ARY_WORDS)) {
    m[`ary.${k}`] = v;
    if (ARY_AND_ABLE.has(k)) m[`ary.and.${k}`] = `و${v}`;
  }
  return m;
}

const FR_UNITS = ['zéro', 'un', 'deux', 'trois', 'quatre', 'cinq', 'six', 'sept', 'huit', 'neuf', 'dix',
  'onze', 'douze', 'treize', 'quatorze', 'quinze', 'seize'];
const FR_TENS = ['', '', 'vingt', 'trente', 'quarante', 'cinquante', 'soixante'];

function frBelow100(n: number): string {
  if (n <= 16) return FR_UNITS[n]!;
  if (n < 20) return `dix-${FR_UNITS[n - 10]}`;
  if (n < 70) {
    const t = Math.floor(n / 10), u = n % 10;
    return u === 0 ? FR_TENS[t]! : u === 1 ? `${FR_TENS[t]} et un` : `${FR_TENS[t]}-${FR_UNITS[u]}`;
  }
  if (n < 80) return n === 71 ? 'soixante et onze' : `soixante-${frBelow100(n - 60)}`;
  if (n === 80) return 'quatre-vingts';
  return `quatre-vingt-${frBelow100(n - 80)}`;
}

function buildFr(): Record<string, string> {
  const m: Record<string, string> = {};
  for (let n = 0; n < 100; n++) m[`fr.n.${n}`] = frBelow100(n);
  m['fr.n.80x'] = 'quatre-vingt';
  for (const w of ['cent', 'cents', 'mille', 'million', 'millions', 'de', 'dirham', 'dirhams', 'et',
    'centime', 'centimes', 'jour', 'jours']) m[`fr.${w}`] = w;
  return m;
}

const TABLES: Record<SpeechLang, Record<string, string>> = { ary: buildAry(), fr: buildFr() };

/** Every clip id of both languages -> its text. */
export const CLIP_TEXT: Readonly<Record<string, string>> = { ...TABLES.ary, ...TABLES.fr };

export function clipIds(lang: SpeechLang): readonly string[] {
  return Object.keys(TABLES[lang]);
}

export function textOf(clips: readonly string[]): string {
  return clips.map((id) => {
    const t = CLIP_TEXT[id];
    if (t === undefined) throw new Error(`unknown speech clip: ${id}`);
    return t;
  }).join(' ');
}

/** True for a whole number in [0, max]. */
export function inRange(n: number, max: number): boolean {
  return Number.isInteger(n) && n >= 0 && n <= max;
}
