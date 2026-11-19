import { formatUSD } from '../doc/cost.js';
import { SCORED } from './labels.js';
import { FIELD_NAMES, PASS_MARKS, passes, type Summary, type TenderScore } from './score.js';

/** One tender in the report: label row number only, never names, amounts or page content. */
export interface TenderRow {
  row: number;
  checked: boolean;
  kinds: string;
  pagesSent: number;
  pagesTotal: number;
  score: TenderScore;
  inputTokens: number;
  outputTokens: number;
  costUSD: number;
  /** Failure codes only (refusal, parse_failed, api_error, image_error). */
  errors: string[];
}

export type Verdict = 'PASS' | 'FAIL' | 'INCOMPLETE';

export interface ModelResult {
  model: string;
  verdict: Verdict;
  incompleteWhy: string[];
  all: Summary;
  checked: Summary;
  tenders: TenderRow[];
  inputTokens: number;
  outputTokens: number;
  costUSD: number;
  pagesSent: number;
}

export function verdictOf(all: Summary, rows: TenderRow[], cutShort: string[]): { verdict: Verdict; why: string[] } {
  const why = [...cutShort];
  const infra = rows.filter((r) => r.errors.some((e) => e === 'api_error' || e === 'image_error')).length;
  if (infra > 0) why.push(`${infra} tender(s) with a file not read (API or image error)`);
  if (rows.length === 0) why.push('no tender read');
  if (why.length > 0) return { verdict: 'INCOMPLETE', why };
  return { verdict: passes(all) ? 'PASS' : 'FAIL', why };
}

const pct = (r: number | null): string => (r === null ? 'n/a' : `${(r * 100).toFixed(1)}%`);

function scoreTable(s: Summary): string[] {
  const lines = ['| Field | Pass mark | Correct | Rate | Meets mark |', '|---|---|---|---|---|'];
  for (const f of SCORED) {
    const r = s[f];
    const meets = r.rate === null ? 'n/a' : r.rate >= PASS_MARKS[f] ? 'yes' : 'NO';
    lines.push(`| ${FIELD_NAMES[f]} | ${pct(PASS_MARKS[f])} | ${r.correct}/${r.n} | ${pct(r.rate)} | ${meets} |`);
  }
  return lines;
}

const mark = (v: boolean | null): string => (v === null ? '-' : v ? 'ok' : 'X');

export function renderModel(m: ModelResult): string {
  const nChecked = m.tenders.filter((t) => t.checked).length;
  const perTender = m.tenders.length === 0 ? 0 : m.costUSD / m.tenders.length;
  const perPage = m.pagesSent === 0 ? 0 : m.costUSD / m.pagesSent;
  return [
    `## ${m.model}: ${m.verdict}`,
    ...(m.incompleteWhy.length > 0 ? ['', `Incomplete: ${m.incompleteWhy.join('; ')}`] : []),
    '',
    `Tenders read: ${m.tenders.length}, pages sent: ${m.pagesSent}`,
    `Tokens: ${m.inputTokens.toLocaleString('en-US')} in + ${m.outputTokens.toLocaleString('en-US')} out`,
    `Cost: ${formatUSD(m.costUSD)} total, ${formatUSD(perTender)} per tender, ${formatUSD(perPage)} per page`,
    '',
    '### Scores, all labelled tenders (decides PASS / FAIL)',
    '',
    ...scoreTable(m.all),
    '',
    `### Scores, tenders checked by Ali only (${nChecked})`,
    '',
    ...(nChecked === 0 ? ['No row is marked in checked_by_ali yet.'] : scoreTable(m.checked)),
    '',
    '### Per tender (label row number; ok / X / - = not labelled or file missing)',
    '',
    `| Row | Files | Pages sent | Checked | ${SCORED.join(' | ')} | Tokens in | Tokens out | Cost | Errors |`,
    `|---|---|---|---|${SCORED.map(() => '---').join('|')}|---|---|---|---|`,
    ...m.tenders.map(
      (t) =>
        `| ${t.row} | ${t.kinds} | ${t.pagesSent}${t.pagesSent < t.pagesTotal ? ` of ${t.pagesTotal}` : ''} | ${t.checked ? 'yes' : ''} | ${SCORED.map((f) => mark(t.score[f])).join(' | ')} | ${t.inputTokens} | ${t.outputTokens} | ${formatUSD(t.costUSD)} | ${t.errors.join(', ')} |`,
    ),
  ].join('\n');
}

export function renderReport(results: ModelResult[], winner: string | null, stopReason: string): string {
  const total = results.reduce((s, r) => s + r.costUSD, 0);
  return [
    '# G-tender: tender reading test',
    '',
    `Result: ${winner === null ? `no model passed (${stopReason})` : `${winner} is the cheapest model that passes`}`,
    `Total spent: ${formatUSD(total)}`,
    '',
    'This report holds scores, tokens and cost only: no page content, names, amounts or dates from the tender files.',
    '',
    ...results.map(renderModel),
    '',
  ].join('\n');
}
