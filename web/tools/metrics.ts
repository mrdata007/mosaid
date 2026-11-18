// Gate 1 of the replica loop (plan W-D4, W-D4b §2): "numbers", the gate that decides.
// A spec (web/replica-spec/<id>.json) lists, per CSS selector, the numbers and colours measured on the
// reference screen. measureInPage() reads the same properties from our screen; compareMetrics() applies the
// rules: box values within +-1 CSS px, font size / weight / line height exact, borders compared as
// "1 px CSS", colours EXACT after the one brand swap (SWAP below, the only allowed mapping).

export const BOX_KEYS = ['x', 'y', 'width', 'height', 'paddingInline', 'paddingBlock', 'gap', 'radius'] as const;
export const FONT_KEYS = ['fontSize', 'fontWeight', 'lineHeight'] as const;
export const NUMBER_KEYS = [...BOX_KEYS, ...FONT_KEYS, 'borderWidth'] as const;
/** Computed colours: text, background, border (the widest side). Spec values as catalogued: #rrggbb,
 *  #rrggbbaa, rgb()/rgba(), or "transparent". */
export const COLOR_KEYS = ['color', 'backgroundColor', 'borderColor'] as const;
export const METRIC_KEYS = [...NUMBER_KEYS, ...COLOR_KEYS] as const;
export type NumberKey = (typeof NUMBER_KEYS)[number];
export type ColorKey = (typeof COLOR_KEYS)[number];
export type MetricKey = (typeof METRIC_KEYS)[number];
export type Metrics = Partial<Record<NumberKey, number> & Record<ColorKey, string>>;

/**
 * The one brand swap (W-D4b §1), written once: the reference's brand purple role -> Mosaid Indigo.
 * Key = the catalogued colour, value = the Mosaid token our screen must show instead (resolved in the page).
 */
export const SWAP: Readonly<Record<string, string>> = {
  '#714b67': '--mo-indigo',
  '#52374b': '--mo-indigo-hover',
  '#f1edf0': '--mo-indigo-100',
};

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface ReplicaSpec {
  id: string;
  /** Where the numbers come from (catalogue file and line). */
  source?: string;
  viewport_css: { width: number; height: number };
  dpr: number;
  /** Our route that shows the same screen. */
  route: string;
  /** Before measuring: CSS selectors clicked in order (open a menu, tick a row). The API is answered by
   *  the e2e fixtures (invented data); `routes` adds or overrides answers for /v1 paths. */
  /**
   * routes: invented /v1 answers; clicks: selectors clicked in order; scrollTo: scroll the page so the
   * element's top sits at `y` (CSS px of the frame), for references taken scrolled (e.g. the chatter);
   * clock: fixed browser time (ISO) so relative dates ("il y a 1 jour") and "today" match the reference.
   */
  setup?: { routes?: Record<string, unknown>; clicks?: string[]; scrollTo?: { selector: string; y: number }; clock?: string };
  /** Data regions (names, amounts) ignored by the edge diff, in CSS px of the frame. */
  masks?: Rect[];
  /** Chrome regions (gate 2 second number, W-D4b §3): selectors of OUR screen (every match counts),
   *  measured in the page; the masks never hide them. */
  chrome?: string[];
  /** Our own artwork (accepted reason (d), W10c): every box matching the selector, shrunk by `inset` CSS px
   *  so its outline is still compared, is ignored by the edge diff, even inside chrome (G-01 tile icons). */
  artMasks?: { selector: string; inset: number }[];
  elements: Record<string, Metrics>;
}

export const BOX_TOLERANCE = 1;

export function parseSpec(json: unknown): ReplicaSpec {
  const s = json as Partial<ReplicaSpec>;
  if (!s || typeof s !== 'object') throw new Error('spec: not an object');
  if (typeof s.id !== 'string') throw new Error('spec: id missing');
  if (!s.viewport_css || typeof s.viewport_css.width !== 'number' || typeof s.viewport_css.height !== 'number') throw new Error(`spec ${s.id}: viewport_css missing`);
  if (typeof s.dpr !== 'number') throw new Error(`spec ${s.id}: dpr missing`);
  if (typeof s.route !== 'string') throw new Error(`spec ${s.id}: route missing`);
  if (!s.elements || typeof s.elements !== 'object') throw new Error(`spec ${s.id}: elements missing`);
  if (s.chrome !== undefined && (!Array.isArray(s.chrome) || s.chrome.some((c) => typeof c !== 'string'))) throw new Error(`spec ${s.id}: chrome must be a list of selectors`);
  if (s.artMasks !== undefined && (!Array.isArray(s.artMasks) || s.artMasks.some((a) => typeof a?.selector !== 'string' || typeof a.inset !== 'number' || a.inset < 0)))
    throw new Error(`spec ${s.id}: artMasks must be a list of { selector, inset >= 0 }`);
  for (const [sel, m] of Object.entries(s.elements)) {
    for (const [k, v] of Object.entries(m)) {
      if (!(METRIC_KEYS as readonly string[]).includes(k)) throw new Error(`spec ${s.id}: ${sel}: unknown metric ${k}`);
      if ((COLOR_KEYS as readonly string[]).includes(k)) {
        if (typeof v !== 'string' || parseColor(v) === null) throw new Error(`spec ${s.id}: ${sel}.${k} is not a colour`);
      } else if (typeof v !== 'number') throw new Error(`spec ${s.id}: ${sel}.${k} is not a number`);
    }
  }
  return s as ReplicaSpec;
}

/** [r, g, b, a] (a 0..1) from #rgb, #rrggbb, #rrggbbaa, rgb(), rgba() (comma or space syntax), transparent. */
export function parseColor(v: string): [number, number, number, number] | null {
  const t = v.trim().toLowerCase();
  if (t === 'transparent') return [0, 0, 0, 0];
  let m = /^#([0-9a-f]{3})$/.exec(t);
  if (m) {
    const [r, g, b] = [...m[1]!].map((c) => parseInt(c + c, 16)) as [number, number, number];
    return [r, g, b, 1];
  }
  m = /^#([0-9a-f]{6})([0-9a-f]{2})?$/.exec(t);
  if (m) {
    const n = m[1]!;
    return [parseInt(n.slice(0, 2), 16), parseInt(n.slice(2, 4), 16), parseInt(n.slice(4, 6), 16), m[2] ? parseInt(m[2], 16) / 255 : 1];
  }
  m = /^rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)\s*(?:[,/]\s*([\d.]+%?))?\s*\)$/.exec(t);
  if (m) {
    const a = m[4] === undefined ? 1 : m[4].endsWith('%') ? parseFloat(m[4]) / 100 : parseFloat(m[4]);
    return [Number(m[1]), Number(m[2]), Number(m[3]), a];
  }
  return null;
}

/** Same colour: channels equal (+-1 for rounding), alpha within 0.02; two fully transparent colours are the same. */
export function sameColor(expected: string, actual: string): boolean {
  const e = parseColor(expected);
  const a = parseColor(actual);
  if (!e || !a) return false;
  if (e[3] === 0 && a[3] === 0) return true;
  return Math.abs(e[0] - a[0]) <= 1 && Math.abs(e[1] - a[1]) <= 1 && Math.abs(e[2] - a[2]) <= 1 && Math.abs(e[3] - a[3]) <= 0.02;
}

/** The colour our screen must show for a catalogued one: the swap token's value, else the colour itself. */
export function expectedColor(catalogued: string, swapValues: Readonly<Record<string, string>>): string {
  const token = SWAP[catalogued.trim().toLowerCase()];
  if (!token) return catalogued;
  const v = swapValues[token];
  if (!v) throw new Error(`swap token ${token} has no value in the page`);
  return v;
}

/** "1 px CSS": Chrome reports a 1 device-px border at 150 % as 0.667. Both zero, or both a hairline/1 px, or equal +-0.34. */
function sameBorder(expected: number, actual: number): boolean {
  if (Math.abs(expected - actual) <= 0.34) return true;
  const hair = (v: number) => v > 0.5 && v <= 1.01;
  return hair(expected) && hair(actual);
}

/** Every rule broken, as readable lines ("selector.key: expected 46, got 48"). Empty = pass.
 *  swapValues = the page's values of the SWAP tokens (readSwapTokens), needed when a spec holds a swapped colour. */
export function compareMetrics(
  expected: Record<string, Metrics>,
  actual: Record<string, Metrics | null>,
  swapValues: Readonly<Record<string, string>> = {},
): string[] {
  const out: string[] = [];
  for (const [sel, want] of Object.entries(expected)) {
    const got = actual[sel];
    if (!got) {
      out.push(`${sel}: element not found`);
      continue;
    }
    for (const [k, e] of Object.entries(want) as [MetricKey, number | string][]) {
      const a = got[k];
      if (typeof e === 'string') {
        const w = expectedColor(e, swapValues);
        if (typeof a !== 'string') out.push(`${sel}.${k}: expected ${w}, not measurable`);
        else if (!sameColor(w, a)) out.push(`${sel}.${k}: expected ${e}${w !== e ? ` (swapped: ${w})` : ''}, got ${a}`);
        continue;
      }
      if (typeof a !== 'number' || Number.isNaN(a)) {
        out.push(`${sel}.${k}: expected ${e}, not measurable`);
        continue;
      }
      const ok = (BOX_KEYS as readonly string[]).includes(k)
        ? Math.abs(a - e) <= BOX_TOLERANCE
        : k === 'borderWidth'
          ? sameBorder(e, a)
          : Math.abs(a - e) < 0.01;
      if (!ok) out.push(`${sel}.${k}: expected ${e}, got ${Math.round(a * 1000) / 1000}`);
    }
  }
  return out;
}

/**
 * Runs inside the page (page.evaluate): self-contained, no imports. Reads the metrics of the first
 * element matching each selector; inline-start padding / top padding, top-start radius, widest border.
 */
export function measureInPage(selectors: string[]): Record<string, Metrics | null> {
  const px = (v: string) => (v === 'normal' ? 0 : parseFloat(v));
  const res: Record<string, Metrics | null> = {};
  for (const sel of selectors) {
    const el = document.querySelector(sel);
    if (!el) {
      res[sel] = null;
      continue;
    }
    const r = el.getBoundingClientRect();
    const cs = getComputedStyle(el);
    const rtl = cs.direction === 'rtl';
    // border colour of the widest side (top, right, bottom, left order on ties)
    const sides: [number, string][] = [
      [px(cs.borderTopWidth), cs.borderTopColor],
      [px(cs.borderRightWidth), cs.borderRightColor],
      [px(cs.borderBottomWidth), cs.borderBottomColor],
      [px(cs.borderLeftWidth), cs.borderLeftColor],
    ];
    let widest = sides[0]!;
    for (const sd of sides) if (sd[0] > widest[0]) widest = sd;
    res[sel] = {
      color: cs.color,
      backgroundColor: cs.backgroundColor,
      borderColor: widest[0] > 0 ? widest[1] : 'transparent',
      x: r.x,
      y: r.y,
      width: r.width,
      height: r.height,
      paddingInline: px(rtl ? cs.paddingRight : cs.paddingLeft),
      paddingBlock: px(cs.paddingTop),
      gap: px(cs.columnGap),
      radius: px(rtl ? cs.borderTopRightRadius : cs.borderTopLeftRadius),
      fontSize: px(cs.fontSize),
      fontWeight: Number(cs.fontWeight),
      lineHeight: cs.lineHeight === 'normal' ? Number.NaN : px(cs.lineHeight),
      borderWidth: Math.max(px(cs.borderTopWidth), px(cs.borderRightWidth), px(cs.borderBottomWidth), px(cs.borderLeftWidth)),
    };
  }
  return res;
}

/** Runs inside the page: the computed values of the SWAP tokens (custom properties on <html>). */
export function readSwapTokens(tokens: string[]): Record<string, string> {
  const probe = document.createElement('i');
  document.body.appendChild(probe);
  const out: Record<string, string> = {};
  for (const t of tokens) {
    probe.style.color = `var(${t})`;
    out[t] = getComputedStyle(probe).color;
  }
  probe.remove();
  return out;
}
