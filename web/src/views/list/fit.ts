// G1 (UI review 2026-11-30; lead decision "money is never truncated, columns hide before money does"): which columns
// of a list fit the width the table really has, and how wide each one is drawn. Pure: ListTable measures the room and
// the texts, this decides. A column's priority says what goes first when the room is short (the highest number);
// money, the status and the record's own name stay longest, the first column never goes. Amounts, quantities and
// dates are never cut: their column is at least as wide as the longest value. Names and status labels wrap on two
// lines instead of an ellipsis, so they may be narrower than their reference width.
import type { ColumnDef } from './types';

/** Average glyph width of the list font in em (IBM Plex: measured 0.51 em on figures and names; G5 uses 0.56). */
export const CHAR_EM = 0.56;
/** A strong (bold) text is about this much wider. */
const STRONG = 1.08;
/** The column gives way no further than this (px at 14 px), even when the text is short. */
const MIN_TEXT = 64;
const MIN_GROW = 96;
/** A wrapping column is never drawn wider than this as its floor (a long name wraps instead). */
const MAX_TEXT_FLOOR = 220;
/** The badge's own inline padding (2 x 9.84 px), its border and the Mosaid shape (1 em) with its gap beside the label. */
const BADGE_EXTRA = 38;
/** The avatar circle and its gap before the name. */
const AVATAR_EXTRA = 36;
/** --o-badge-font / --o-list-font. */
const BADGE_FONT = 12 / 14;
/** The sort arrow beside the header of the sorted column. */
const SORT_ARROW = 20;

/** Where a line may break: a plain space, a tab, a new line (not the no-break spaces inside an amount). */
const BREAK = /[ \t\r\n]+/;

/** 0 = never hidden ... 5 = hidden first. */
export type Priority = 0 | 1 | 2 | 3 | 4 | 5;

/**
 * The column's priority: its own `priority` when the screen sets one, else from what it shows. The first column is
 * the record itself (never hidden); money is the last to go (lead decision); then the status, a quantity and the
 * main name; then dates and other words; people and phones; small icons and `narrowHide` columns go first.
 */
export function columnPriority<Row>(c: ColumnDef<Row>, index: number): Priority {
  if (index === 0) return 0;
  if (c.priority !== undefined) return c.priority;
  if (c.narrowHide) return 5;
  switch (c.widget) {
    case 'money':
      // the total (emphasis) stays longest; another amount (HT, Montant dû beside the TTC total) goes with the status
      return c.emphasis ? 1 : 2;
    case 'badge':
    case 'number':
      return 2;
    case 'text':
      return c.grow || c.strong ? 2 : 3;
    case 'date':
      return 3;
    case 'avatar':
    case 'phone':
      return 4;
    case 'activity':
    case 'star':
    case 'handle':
      return 5;
  }
}

/** Widgets whose text is never wrapped nor cut (the whole value is always drawn on one line). */
export function keepsWhole(widget: ColumnDef<unknown>['widget']): boolean {
  return widget === 'money' || widget === 'number' || widget === 'date' || widget === 'phone';
}

/** A text that is only a date, a number or an amount ("23/01/2027", "0001-2026", "6 000,00 DH"): it never breaks. */
export function isFigure(text: string): boolean {
  return /^[-+−]?\d[\d\s/.,:-]*(?:DH|%)?$/.test(text);
}

/** A document reference ("BCF-2026-0002", "TEST-FACT-2"): the browser would break it at its hyphens. */
export function isReference(text: string): boolean {
  return /^(?:[A-Z]{1,8}[-/])+\d[\d/.-]*$/.test(text);
}

/** Estimated drawn width of a text in px. */
export function textWidth(text: string, fontPx: number, strong = false): number {
  return Math.ceil(text.length * CHAR_EM * fontPx * (strong ? STRONG : 1));
}

/** Drawn width of a text in px (the browser's canvas when there is one, else the estimate). */
export type Measure = (text: string, fontPx: number, strong: boolean) => number;
export const estimate: Measure = (text, fontPx, strong) => textWidth(text, fontPx, strong);

export interface ColumnSample {
  /** The header label (wraps on two lines at most). */
  header: string;
  /** The list is sorted on this column: its header shows the arrow. */
  sorted: boolean;
  /** The texts the column shows on this page (cells, group and footer sums). */
  texts: readonly string[];
}

export interface FitColumn {
  id: string;
  priority: Priority;
  /** Narrowest width (px) at which nothing is cut. */
  min: number;
  /** Width wanted when there is room (px). */
  pref: number;
  /** The width the screen defines (its reference width); undefined = shares the rest. */
  defined: number | undefined;
  /** Kept whole (money, quantity, date): never drawn narrower than `min`. */
  whole: boolean;
  /** Place in the screen's definition: of equal priorities, the later one goes first (default: the drawn order). */
  order?: number;
  /**
   * Its widest piece that never breaks (px, padding included): when the column goes, its values are said under the
   * record in the first column, which must then be at least this wide. 0 = nothing said there (an icon).
   */
  piece?: number;
}

/**
 * The floor and the wanted width of one column from its texts (px, padding included). `measured` = the widest
 * value the browser really drew in this column (kept-whole columns), used instead of the estimate.
 */
export function columnNeeds<Row>(
  c: ColumnDef<Row>,
  sample: ColumnSample,
  opts: { fontPx: number; pad: number; headPad?: number | undefined; grow: boolean; measured?: number | undefined; measure?: Measure | undefined; identity?: boolean },
): { min: number; pref: number; piece: number } {
  const { fontPx, pad } = opts;
  const m = opts.measure ?? estimate;
  const scale = fontPx / 14;
  const strong = c.strong === true || c.emphasis === true;
  const widest = (texts: readonly string[], px: number, bold: boolean) => texts.reduce((w, t) => Math.max(w, t ? m(t, px, bold) : 0), 0);
  // a line breaks at a plain space only: a code (BCF-2026-0044) and an amount written with no-break spaces
  // (6 000,00 DH) stay on one line
  const words = (texts: readonly string[]) => texts.flatMap((t) => t.split(BREAK).filter(Boolean));
  // the narrowest width that holds a text on two lines: the best place to cut it in two (greedy wrapping then
  // never needs a third line); a single word is its own width
  const twoLines = (t: string, px: number, bold: boolean) => {
    const w = t.split(BREAK).filter(Boolean);
    if (w.length < 2) return t ? m(t, px, bold) : 0;
    let best = Infinity;
    for (let k = 1; k < w.length; k++) best = Math.min(best, Math.max(m(w.slice(0, k).join(' '), px, bold), m(w.slice(k).join(' '), px, bold)));
    return best;
  };
  // the header may wrap on two lines, never inside a word
  const head = twoLines(sample.header, fontPx, true);
  const headMin = Math.ceil(head + (opts.headPad ?? pad) + (sample.sorted ? SORT_ARROW * scale : 0));
  if (keepsWhole(c.widget)) {
    // a date with its time may put the time under the date (each part whole), the rest stays on one line
    const parts = c.widget === 'date' ? words(sample.texts) : sample.texts;
    const whole = opts.measured ?? Math.ceil(widest(parts, fontPx, strong) + pad);
    const min = Math.max(whole, headMin);
    return { min, pref: Math.max(min, c.width ?? Math.ceil(widest(sample.texts, fontPx, strong) + pad)), piece: whole };
  }
  if (c.widget === 'activity' || c.widget === 'star' || c.widget === 'handle') {
    // an icon, but its header still fits ("Activités" above the clock)
    const w = Math.max(c.width ?? 0, Math.ceil(2 * fontPx) + pad, headMin);
    return { min: w, pref: w, piece: Math.ceil(2 * fontPx) + pad };
  }
  const badge = c.widget === 'badge';
  // a badge's label is in the smaller badge font (--o-badge-font, 12 px beside the list's 14), always strong
  const fp = badge ? fontPx * BADGE_FONT : fontPx;
  const bold = strong || badge;
  const extra = badge ? BADGE_EXTRA * scale : c.widget === 'avatar' ? AVATAR_EXTRA * scale : 0;
  const longest = widest(sample.texts, fp, bold);
  // on two lines at most (the cell clamps a third one)
  const two = sample.texts.reduce((w, t) => Math.max(w, twoLines(t, fp, bold)), 0);
  // the grow column and the record's own column (number, client, supplier, product) never go under ~7 em
  // (UI audit 2026-12-01 MOS-UI-001: they collapsed to 0 px)
  const floor = (opts.grow || opts.identity ? MIN_GROW : MIN_TEXT) * scale;
  let min = Math.min(MAX_TEXT_FLOOR * scale, Math.max(floor, two + extra + pad));
  // a column with its own width wraps inside it rather than asking for more; its header still fits, and a badge's
  // longest word too (a pill never breaks inside a word: "Brouillon" in the 78 px Statut of Réceptions)
  if (c.width !== undefined && !opts.identity) min = Math.min(min, c.width);
  // never under its longest word (an amount written in a text, a code); a very long word (an e-mail) may break
  const pieces = badge && c.singleLineBadge ? sample.texts : words(sample.texts);
  const word = widest(pieces, fp, bold) + extra + pad;
  min = Math.max(min, headMin, badge ? word : Math.min(word, MAX_TEXT_FLOOR * scale));
  // a date or an amount said as text (a due date) is one piece; what the browser drew wins over the estimate
  if (!badge) min = Math.max(min, opts.measured ?? widest(sample.texts.filter((t) => isFigure(t) || isReference(t)), fp, bold) + (opts.headPad ?? pad));
  const whole = longest + extra + pad;
  const pref = Math.max(min, c.width ?? Math.min(whole, 2 * MAX_TEXT_FLOOR * scale));
  // A person moved under the record shares a line with the field label and avatar.
  // Reserve that line when possible, keeping the same cap for unusually long names.
  const detail = c.widget === 'avatar' && longest ? whole + m(sample.header, fontPx, false) : word;
  const piece = Math.ceil(badge ? word : Math.min(detail, MAX_TEXT_FLOOR * scale));
  return { min: Math.ceil(min), pref: Math.ceil(pref), piece };
}

export interface Fit {
  /** Ids of the columns drawn, in the given order. */
  shown: string[];
  /** Width of each drawn column (px); undefined = the column that takes the remaining room. */
  widths: Record<string, number | undefined>;
  /** Floor of each drawn column (px): the phone's automatic table layout takes these as its minimum widths. */
  floors: Record<string, number>;
}

/**
 * Columns that fit `available` px. While the floors do not fit, the column with the highest priority number goes
 * (of equals, the later in the screen's definition: the phone draws the status second, it still goes before the name);
 * then the columns that went and would fit again come back, the most important first; `extraHidden` more go after
 * that (the browser found the table still too wide). The first column is at least as wide as the widest `piece` of
 * the columns that went (ListTable says their values under the record).
 * Widths: when the screen's own widths leave every column its floor, they are kept (a defined width grows only to
 * its floor; `pinned` kept-whole columns get their floor even without one) and `restId` (else the last column)
 * takes the rest, as before G1. When they do not, each column gets a share between its floor and its wanted width.
 * available <= 0 = unknown (not measured yet, tests): every column, as defined.
 */
export function fitColumns(
  cols: readonly FitColumn[],
  available: number,
  opts: { restId?: string | undefined; extraHidden?: number; pinned?: ReadonlySet<string>; noCarry?: boolean } = {},
): Fit {
  let shown = [...cols];
  const sum = (list: readonly FitColumn[], k: 'min' | 'pref') => list.reduce((s, c) => s + c[k], 0);
  // the column that goes next: the highest priority number; of equals, the later in the definition
  const next = () => {
    let drop = -1;
    const later = (a: number, b: number) => (shown[a]!.order ?? cols.indexOf(shown[a]!)) > (shown[b]!.order ?? cols.indexOf(shown[b]!));
    for (let i = 0; i < shown.length; i++) {
      const p = shown[i]!.priority;
      if (p > 0 && (drop < 0 || p > shown[drop]!.priority || (p === shown[drop]!.priority && later(i, drop)))) drop = i;
    }
    return drop;
  };
  if (available > 0) {
    // the first column says the values of the columns that went: it is at least as wide as their widest piece; that
    // may send more columns away, so this settles in a few rounds (the first column only ever widens)
    const first = cols[0];
    if (first && !opts.noCarry) {
      let floor = first.min;
      for (let round = 0; round < 4; round++) {
        const f = fitColumns(cols.map((c) => (c === first ? { ...c, min: floor, pref: Math.max(c.pref, floor) } : c)), available, { ...opts, noCarry: true });
        const need = Math.max(first.min, ...cols.filter((c) => !f.shown.includes(c.id)).map((c) => c.piece ?? 0));
        if (need <= floor) return f;
        floor = need;
      }
      return fitColumns(cols.map((c) => (c === first ? { ...c, min: floor, pref: Math.max(c.pref, floor) } : c)), available, { ...opts, noCarry: true });
    }
    const dropped: FitColumn[] = [];
    while (sum(shown, 'min') > available) {
      const i = next();
      if (i < 0) break;
      dropped.push(...shown.splice(i, 1));
    }
    // a less important column that still fits comes back (the most important first): a wide name going must not
    // take the narrow amount or status with it
    for (const c of dropped.reverse()) {
      if (sum(shown, 'min') + c.min <= available) shown = cols.filter((x) => x === c || shown.includes(x));
    }
    for (let k = opts.extraHidden ?? 0; k > 0; k--) {
      const i = next();
      if (i < 0) break;
      shown.splice(i, 1);
    }
  }
  const restId = shown.some((c) => c.id === opts.restId) ? opts.restId : shown.at(-1)?.id;
  const widths: Record<string, number | undefined> = {};
  const floors = Object.fromEntries(shown.map((c) => [c.id, c.min]));
  // as before G1: each column at the width its screen defines, the others share the rest; a defined width grows
  // only when the value (kept whole) or the header would not fit in it; a pinned kept-whole column gets its floor
  const pinned = (c: FitColumn) => available > 0 && c.whole && opts.pinned?.has(c.id) === true;
  const asDefined = (c: FitColumn): number | undefined =>
    pinned(c) ? Math.max(c.defined ?? 0, c.min) : c.id === restId || c.defined === undefined ? undefined : Math.max(c.defined, available > 0 ? c.min : 0);
  const fixedSum = shown.reduce((s, c) => s + (asDefined(c) ?? 0), 0);
  const free = shown.filter((c) => asDefined(c) === undefined);
  const each = free.length ? (available - fixedSum) / free.length : 0;
  if (available <= 0 || (fixedSum <= available && free.every((c) => c.min <= each))) {
    for (const c of shown) widths[c.id] = asDefined(c);
    return { shown: shown.map((c) => c.id), widths, floors };
  }
  const prefSum = sum(shown, 'pref');
  const minSum = sum(shown, 'min');
  // 0 = every column at its floor, 1 = every column as wanted
  const share = prefSum === minSum ? 0 : Math.min(1, Math.max(0, (available - minSum) / (prefSum - minSum)));
  for (const c of shown) widths[c.id] = c.id === restId ? undefined : Math.floor(c.min + (c.pref - c.min) * share);
  return { shown: shown.map((c) => c.id), widths, floors };
}
