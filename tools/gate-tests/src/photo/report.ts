import { formatUSD } from './cost.js';
import type { PhotoScore, Summary } from './types.js';

/** Pass mark [Call — not in spec, Ali to confirm]. */
export const PASS_ITEM_RATE = 0.9;
export const PASS_QTY_EXACT_RATE = 0.8;

export interface PhotoRow {
  photo: string;
  /** Absent when the photo was not scored (an API error: the model never answered). */
  score?: PhotoScore;
  error?: string;
}

export interface ReportArgs {
  model: string;
  summary: Summary;
  perPhoto: PhotoRow[];
  dataProblems: string[];
  costUSD: number;
  /** True when --limit cut the run short. */
  limited?: boolean;
}

const pct = (r: number): string => `${(r * 100).toFixed(1)}%`;

/** Whether the photo reading meets the pass mark. */
export function passes(summary: Summary): boolean {
  return summary.itemRate >= PASS_ITEM_RATE && summary.qtyExactRate >= PASS_QTY_EXACT_RATE;
}

/**
 * PASS / FAIL only for a full run. A run with unscored photos (API errors), a --limit,
 * or nothing scored at all is INCOMPLETE: deciding on it would be guessing.
 */
export function verdictOf(summary: Summary, perPhoto: PhotoRow[], limited: boolean): string {
  const apiErrors = perPhoto.filter((p) => p.error !== undefined && p.score === undefined).length;
  if (apiErrors > 0 || limited || summary.photos === 0) {
    const notes = [`${apiErrors} API error${apiErrors === 1 ? '' : 's'}`];
    if (limited) notes.push('--limit used');
    return `INCOMPLETE — re-run before deciding (${notes.join(', ')})`;
  }
  return passes(summary) ? 'PASS' : 'FAIL — use tap-and-count fallback';
}

/** Markdown report for one photo test run. */
export function renderReport(args: ReportArgs): string {
  const { model, summary, perPhoto, dataProblems, costUSD } = args;
  const errors = perPhoto.filter((p) => p.error !== undefined);
  const verdict = verdictOf(summary, perPhoto, args.limited ?? false);

  const out: string[] = [
    `# Photo reading test — ${model}`,
    '',
    `**Result: ${verdict}**`,
    '',
    `Pass mark: materials identified >= ${pct(PASS_ITEM_RATE)} AND exact quantities >= ${pct(PASS_QTY_EXACT_RATE)} (Call — not in spec, Ali to confirm).`,
    '',
    '## Summary',
    '',
    `- Photos scored: ${summary.photos}`,
    `- Errors: ${errors.length}`,
    `- Materials identified: ${pct(summary.itemRate)}`,
    `- Exact quantities: ${pct(summary.qtyExactRate)}`,
    `- Quantities within 10%: ${pct(summary.qtyWithin10Rate)}`,
    `- Unit mismatch (counted as wrong quantity): ${summary.unitMismatch}`,
    `- Extra lines (items not in truth): ${summary.extraLines}`,
    `- Cost: ${formatUSD(costUSD)}`,
    '',
    '## Per photo',
    '',
    '| Photo | Truth lines | Found | Qty exact | Qty ±10% | Unit mismatch | Extra | Error |',
    '|---|---|---|---|---|---|---|---|',
  ];
  for (const p of perPhoto) {
    const s = p.score;
    const cells = s
      ? [s.truthLines, s.itemsFound, s.qtyExact, s.qtyWithin10pct, s.unitMismatch, s.extraLines].map(String)
      : ['-', '-', '-', '-', '-', '-'];
    out.push(`| ${esc(p.photo)} | ${cells.join(' | ')} | ${esc(p.error ?? '')} |`);
  }
  out.push('', '## Data problems', '');
  if (dataProblems.length === 0) out.push('None.');
  else for (const d of dataProblems) out.push(`- ${d}`);
  out.push('');
  return out.join('\n');
}

function esc(s: string): string {
  return s.replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');
}
