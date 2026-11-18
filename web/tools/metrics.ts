// Gate 1 of the replica loop (plan W-D4): "numbers", the gate that decides.
// A spec (web/replica-spec/<id>.json) lists, per CSS selector, the numbers measured on the reference
// screen. measureInPage() reads the same properties from our screen; compareMetrics() applies the rules:
// box values within +-1 CSS px, font size / weight / line height exact, borders compared as "1 px CSS".

export const BOX_KEYS = ['x', 'y', 'width', 'height', 'paddingInline', 'paddingBlock', 'gap', 'radius'] as const;
export const FONT_KEYS = ['fontSize', 'fontWeight', 'lineHeight'] as const;
export const METRIC_KEYS = [...BOX_KEYS, ...FONT_KEYS, 'borderWidth'] as const;
export type MetricKey = (typeof METRIC_KEYS)[number];
export type Metrics = Partial<Record<MetricKey, number>>;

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
  setup?: { routes?: Record<string, unknown>; clicks?: string[] };
  /** Data regions (names, amounts) ignored by the edge diff, in CSS px of the frame. */
  masks?: Rect[];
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
  for (const [sel, m] of Object.entries(s.elements)) {
    for (const [k, v] of Object.entries(m)) {
      if (!(METRIC_KEYS as readonly string[]).includes(k)) throw new Error(`spec ${s.id}: ${sel}: unknown metric ${k}`);
      if (typeof v !== 'number') throw new Error(`spec ${s.id}: ${sel}.${k} is not a number`);
    }
  }
  return s as ReplicaSpec;
}

/** "1 px CSS": Chrome reports a 1 device-px border at 150 % as 0.667. Both zero, or both a hairline/1 px, or equal +-0.34. */
function sameBorder(expected: number, actual: number): boolean {
  if (Math.abs(expected - actual) <= 0.34) return true;
  const hair = (v: number) => v > 0.5 && v <= 1.01;
  return hair(expected) && hair(actual);
}

/** Every rule broken, as readable lines ("selector.key: expected 46, got 48"). Empty = pass. */
export function compareMetrics(expected: Record<string, Metrics>, actual: Record<string, Metrics | null>): string[] {
  const out: string[] = [];
  for (const [sel, want] of Object.entries(expected)) {
    const got = actual[sel];
    if (!got) {
      out.push(`${sel}: element not found`);
      continue;
    }
    for (const [k, e] of Object.entries(want) as [MetricKey, number][]) {
      const a = got[k];
      if (a === undefined || Number.isNaN(a)) {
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
    res[sel] = {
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
