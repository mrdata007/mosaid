// Column header matching (copied from tools/odoo-import/src/spec.ts, plus Arabic). A header and
// an alias match after folding: French accents dropped, Arabic short vowels / tatweel dropped and
// letter variants unified, lower case, anything but a letter / digit / '/' becomes one space.

export interface HeaderSpec {
  key: string;
  aliases: readonly string[];
  required?: boolean;
}

export interface ColumnMap {
  /** field key -> column index */
  index: Record<string, number>;
  /** Required keys with no column. */
  missing: string[];
  /** Headers used by no field (reported, never an error). */
  unused: string[];
}

const ARABIC_LETTER_VARIANTS: Record<string, string> = {
  'ٱ': 'ا', // alef wasla -> alef
  'ى': 'ي', // alef maksura -> yeh
  'ی': 'ي', // Persian yeh -> yeh
  'ک': 'ك', // keheh -> kaf
  'ة': 'ه', // teh marbuta -> heh
};

/**
 * Folded header. Latin: accents off (NFD), œ / æ spelled out. Arabic: NFD turns أ إ آ ؤ ئ into
 * the bare letter + a combining hamza / madda, which is dropped with the short vowels (U+064B-065F,
 * U+0670); tatweel dropped; ى ی -> ي, ک -> ك, ة -> ه, ٱ -> ا; Arabic-Indic digits -> 0-9.
 */
export function normHeader(h: string): string {
  return h
    .normalize('NFD')
    .replace(/[̀-ًͯ-ٰٟـ]/g, '')
    .replace(/[ٱىیکة]/g, (c) => ARABIC_LETTER_VARIANTS[c] ?? c)
    .replace(/[٠-٩]/g, (c) => String(c.charCodeAt(0) - 0x0660))
    .replace(/[۰-۹]/g, (c) => String(c.charCodeAt(0) - 0x06f0))
    .toLowerCase()
    .replace(/œ/g, 'oe')
    .replace(/æ/g, 'ae')
    .replace(/[^a-z0-9/ء-ي]+/g, ' ')
    .trim();
}

/** First header matching any alias of a field wins; a header serves one field only. */
export function resolveColumns(headers: readonly string[], fields: readonly HeaderSpec[]): ColumnMap {
  const normed = headers.map(normHeader);
  const taken = new Set<number>();
  const index: Record<string, number> = {};
  for (const f of fields) {
    for (const alias of f.aliases) {
      const a = normHeader(alias);
      if (a === '') continue;
      const i = normed.findIndex((h, j) => h === a && !taken.has(j));
      if (i >= 0) {
        index[f.key] = i;
        taken.add(i);
        break;
      }
    }
  }
  const missing = fields.filter((f) => f.required && index[f.key] === undefined).map((f) => f.key);
  const unused = headers.filter((_, j) => !taken.has(j) && (headers[j] ?? '').trim() !== '');
  return { index, missing, unused };
}
