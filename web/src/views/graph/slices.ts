// The colours of a pie (F14, screen test 2026-12-22: one colour for every slice, so the legend named nothing). The six
// hues of the app tiles (none of them is a status colour), each in five tints toward the page or toward the ink: 30
// slices told apart, at least 3:1 on the page in the light and the dark theme (__tests__/slices.test.ts). Mixed here and
// not with color-mix(): Chart.js works out its hover colour from the value and only reads plain ones.

/** The hue of each slice in turn, and the tint its first round starts with. */
const HUES = [['indigo', 0], ['blue', 2], ['teal', 0], ['pink', 0], ['violet', 2], ['slate', 0]] as const;
/** How much of the page (above 0) or of the ink (below 0) is mixed in. */
const TINTS = [0, 0.25, 0.15, -0.25, -0.45] as const;
const CYCLE = HUES.length * TINTS.length;

/** "#abc" or "#aabbcc" -> [r, g, b]; null for anything else. */
function channels(colour: string): number[] | null {
  const hex = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(colour)?.[1];
  if (!hex) return null;
  const full = hex.length === 3 ? hex.replace(/./g, '$&$&') : hex;
  return [0, 2, 4].map((i) => parseInt(full.slice(i, i + 2), 16));
}

/** `colour` with a share of `other` in it; unchanged when one of them is not a hex colour. */
function mix(colour: string, other: string, share: number): string {
  const [from, to] = [channels(colour), channels(other)];
  if (!from || !to) return colour;
  return `#${from.map((c, i) => Math.round(c + (to[i]! - c) * share).toString(16).padStart(2, '0')).join('')}`;
}

/** One colour per slice, in order; `read` gives the theme's value of a custom property. */
export function sliceColours(count: number, read: (name: string) => string): string[] {
  const hues = HUES.map(([hue]) => read(`--mo-app-${hue}`));
  const page = read('--o-color-surface');
  const ink = read('--o-color-text');
  return Array.from({ length: count }, (_, slice) => {
    // the last slice touches the first: a 31st one takes the next colour instead of the first again. Past 30 slices the
    // colours come back, so two entries of the legend can share one
    const i = slice > 0 && slice === count - 1 && slice % CYCLE === 0 ? slice + 1 : slice;
    const hue = i % HUES.length;
    const tint = TINTS[(HUES[hue]![1] + Math.floor(i / HUES.length)) % TINTS.length]!;
    return mix(hues[hue]!, tint < 0 ? ink : page, Math.abs(tint));
  });
}
