import type { MaterialLine, PhotoScore, Summary } from './types.js';

interface Merged {
  quantity: number;
  /** The unit, or null when lines for the same item used different units. */
  unit: string | null;
}

/** Merge lines by item_code, summing quantities. Mixed units for one item make the unit null. */
function mergeByCode(lines: readonly MaterialLine[]): Map<string, Merged> {
  const out = new Map<string, Merged>();
  for (const l of lines) {
    const prev = out.get(l.item_code);
    if (!prev) {
      out.set(l.item_code, { quantity: l.quantity, unit: l.unit });
    } else {
      prev.quantity += l.quantity;
      if (prev.unit !== l.unit) prev.unit = null;
    }
  }
  return out;
}

/**
 * Score one photo. Items are matched by item_code only (never by name).
 * Duplicate lines are summed before comparing. A unit difference counts as a
 * wrong quantity and is also counted in unitMismatch.
 */
export function scorePhoto(truth: readonly MaterialLine[], read: readonly MaterialLine[]): PhotoScore {
  const t = mergeByCode(truth);
  const r = mergeByCode(read);
  const score: PhotoScore = {
    truthLines: t.size,
    itemsFound: 0,
    qtyExact: 0,
    qtyWithin10pct: 0,
    unitMismatch: 0,
    extraLines: 0,
  };
  for (const [code, want] of t) {
    const got = r.get(code);
    if (!got) continue;
    score.itemsFound++;
    if (want.unit === null || got.unit !== want.unit) {
      score.unitMismatch++;
      continue;
    }
    if (got.quantity === want.quantity) score.qtyExact++;
    if (Math.abs(got.quantity - want.quantity) <= 0.1 * want.quantity) score.qtyWithin10pct++;
  }
  for (const code of r.keys()) {
    if (!t.has(code)) score.extraLines++;
  }
  return score;
}

/** Combine photo scores. Rates are over all truth lines (0 when there are none). */
export function summarize(scores: readonly PhotoScore[]): Summary {
  const sum = (k: keyof PhotoScore): number => scores.reduce((acc, s) => acc + s[k], 0);
  const lines = sum('truthLines');
  const rate = (n: number): number => (lines === 0 ? 0 : n / lines);
  return {
    photos: scores.length,
    itemRate: rate(sum('itemsFound')),
    qtyExactRate: rate(sum('qtyExact')),
    qtyWithin10Rate: rate(sum('qtyWithin10pct')),
    unitMismatch: sum('unitMismatch'),
    extraLines: sum('extraLines'),
  };
}
