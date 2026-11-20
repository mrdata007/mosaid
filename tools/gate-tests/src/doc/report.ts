import { formatUSD } from './cost.js';
import { FIELD_NAMES, FIELDS, PASS_MARKS, passes, type DocScore, type Summary } from './score.js';

/** One document in the report: label row number only, never names, numbers or page content. */
export interface DocRow {
  row: number;
  pagesSent: number;
  pagesTotal: number;
  checked: boolean;
  score: DocScore;
  inputTokens: number;
  outputTokens: number;
  costUSD: number;
  /** Failure code only (refusal, parse_failed, api_error, image_error); no API text. */
  error?: string;
  /** Option A only: sent to the second model, and the rule's reason codes (no document content). */
  escalated?: boolean;
  reasons?: string[];
}

export type Verdict = 'PASS' | 'FAIL' | 'INCOMPLETE';

export interface ModelResult {
  model: string;
  verdict: Verdict;
  /** Why INCOMPLETE (budget stop, API errors, --limit). */
  incompleteWhy: string[];
  all: Summary;
  checked: Summary;
  docs: DocRow[];
  inputTokens: number;
  outputTokens: number;
  costUSD: number;
  pagesSent: number;
  /** Option A only: documents sent to the second model, and how often each rule code fired. */
  escalated?: number;
  reasonCounts?: Record<string, number>;
  /** false when this result's cost is already inside another result (option A step 1 inside the combined reader). */
  costCounted?: boolean;
}

/** What a run really spent: each call once. */
export const totalSpent = (results: ModelResult[]): number =>
  results.filter((r) => r.costCounted !== false).reduce((s, r) => s + r.costUSD, 0);

/**
 * PASS / FAIL only when every document got a real answer from the model and the run was not cut.
 * The decision uses all rows; checked rows are shown next to it.
 */
export function verdictOf(all: Summary, docs: DocRow[], cutShort: string[]): { verdict: Verdict; why: string[] } {
  const why = [...cutShort];
  const infra = docs.filter((d) => d.error === 'api_error' || d.error === 'image_error').length;
  if (infra > 0) why.push(`${infra} document(s) not read (API or image error)`);
  if (docs.length === 0) why.push('no document read');
  if (why.length > 0) return { verdict: 'INCOMPLETE', why };
  return { verdict: passes(all) ? 'PASS' : 'FAIL', why };
}

const pct = (r: number | null): string => (r === null ? 'n/a' : `${(r * 100).toFixed(1)}%`);

function scoreTable(s: Summary): string[] {
  const lines = ['| Field | Pass mark | Correct | Rate | Meets mark |', '|---|---|---|---|---|'];
  for (const f of FIELDS) {
    const r = s[f];
    const meets = r.rate === null ? 'n/a' : r.rate >= PASS_MARKS[f] ? 'yes' : 'NO';
    lines.push(`| ${FIELD_NAMES[f]} | ${pct(PASS_MARKS[f])} | ${r.correct}/${r.n} | ${pct(r.rate)} | ${meets} |`);
  }
  return lines;
}

const mark = (v: boolean | null): string => (v === null ? '-' : v ? 'ok' : 'X');

export function renderModel(m: ModelResult): string {
  const nChecked = m.docs.filter((d) => d.checked).length;
  const perPage = m.pagesSent === 0 ? 0 : m.costUSD / m.pagesSent;
  const perDoc = m.docs.length === 0 ? 0 : m.costUSD / m.docs.length;
  const out = [
    `## ${m.model}: ${m.verdict}`,
    ...(m.incompleteWhy.length > 0 ? ['', `Incomplete: ${m.incompleteWhy.join('; ')}`] : []),
    '',
    `Documents read: ${m.docs.length}, pages sent: ${m.pagesSent}`,
    `Tokens: ${m.inputTokens.toLocaleString('en-US')} in + ${m.outputTokens.toLocaleString('en-US')} out`,
    `Cost: ${formatUSD(m.costUSD)} total, ${formatUSD(perDoc)} per document, ${formatUSD(perPage)} per page`,
    ...(m.escalated === undefined
      ? []
      : [
          `Sent to the second model: ${m.escalated}/${m.docs.length} (${Object.entries(m.reasonCounts ?? {})
            .map(([k, v]) => `${k} ${v}`)
            .join(', ') || 'none'})`,
          `Escalated rows: ${m.docs.filter((d) => d.escalated).map((d) => `${d.row} (${(d.reasons ?? []).join('+')})`).join(', ') || 'none'}`,
        ]),
    '',
    '### Scores, all rows (decides PASS / FAIL)',
    '',
    ...scoreTable(m.all),
    '',
    `### Scores, rows checked by Ali only (${nChecked} rows)`,
    '',
    ...(nChecked === 0 ? ['No row is marked in checked_by_ali yet.'] : scoreTable(m.checked)),
    '',
    '### Per document (label row number; ok / X / - = not labelled)',
    '',
    '| Row | Pages sent | Checked | Type | TTC | ICE | Date | Number | Tokens in | Tokens out | Cost | Error |',
    '|---|---|---|---|---|---|---|---|---|---|---|---|',
    ...m.docs.map(
      (d) =>
        `| ${d.row} | ${d.pagesSent}${d.pagesSent < d.pagesTotal ? ` of ${d.pagesTotal}` : ''} | ${d.checked ? 'yes' : ''} | ${mark(d.score.type)} | ${mark(d.score.ttc)} | ${mark(d.score.ice)} | ${mark(d.score.date)} | ${mark(d.score.number)} | ${d.inputTokens} | ${d.outputTokens} | ${formatUSD(d.costUSD)} | ${d.error ?? ''} |`,
    ),
  ];
  return out.join('\n');
}

/** One line per model, earlier run first: verdict, cost per document and the five field rates. */
export function renderComparison(earlier: ModelResult[], current: ModelResult[]): string[] {
  const line = (m: ModelResult, when: string): string => {
    const perDoc = m.docs.length === 0 ? 0 : m.costUSD / m.docs.length;
    const rates = FIELDS.map((f) => {
      const r = m.all[f].rate;
      const below = r !== null && r < PASS_MARKS[f];
      return below ? `**${pct(r)}**` : pct(r);
    });
    const sent = m.escalated === undefined ? '-' : `${m.escalated}/${m.docs.length} (${pct(m.docs.length === 0 ? null : m.escalated / m.docs.length)})`;
    return `| ${m.model} | ${when} | ${m.verdict} | ${formatUSD(perDoc)} | ${rates.join(' | ')} | ${sent} |`;
  };
  return [
    '## Side by side',
    '',
    `| Model | Run | Result | Cost per document | ${FIELDS.map((f) => `${FIELD_NAMES[f]} (>= ${pct(PASS_MARKS[f])})`).join(' | ')} | Sent to Opus |`,
    `|---|---|---|---|${FIELDS.map(() => '---').join('|')}|---|`,
    ...earlier.map((m) => line(m, 'earlier')),
    ...current.map((m) => line(m, 'this run')),
    '',
    'Bold = below the pass mark. Earlier rows are copied from the earlier report, not re-run.',
    '',
  ];
}

export function renderReport(results: ModelResult[], winner: string | null, stopReason: string, earlier: ModelResult[] = []): string {
  const total = totalSpent(results);
  return [
    '# G-doc: document reading gate test',
    '',
    `Result: ${winner === null ? `no model passed (${stopReason})` : `${winner} is the cheapest model that passes`}`,
    `Total spent: ${formatUSD(total)}`,
    '',
    ...(earlier.length > 0 ? renderComparison(earlier, results) : []),
    'This report holds scores, tokens and cost only: no page content, names or numbers from the documents.',
    '',
    ...results.map(renderModel),
    '',
  ].join('\n');
}
