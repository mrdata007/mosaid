import { DEFAULT_PRICES } from '../../src/ai/router/routes.js';
import type { Row } from './types.js';

const model = 'gemini-4-hydrogen';
const price = DEFAULT_PRICES[model]!;
const usd = (n: number) => n.toFixed(9);
const count = (n: number) => String(Math.round(n * 10) / 10);
const sum = (values: number[]) => values.reduce((a, b) => a + b, 0);
const cell = (s: string) => s.replace(/[\r\n]+/g, ' ').replaceAll('|', '\\|');

// The provider includes cache reads in inputTokens. Round only for display.
function cost(r: Row, cache = true) {
  const hits = cache ? r.cachedTokens : 0;
  return ((r.inputTokens - hits) * price.input + hits * price.cachedInput + r.outputTokens * price.output) / 1_000_000;
}

function stats(values: number[], format = count) {
  if (!values.length) return '—';
  values.sort((a, b) => a - b);
  const percentile = (p: number) => values[Math.ceil(values.length * p) - 1]!;
  return [sum(values) / values.length, percentile(0.5), percentile(0.95)].map(format).join(' / ');
}

function passRate(label: string, rows: Row[]) {
  const passed = rows.filter(r => r.pass).length;
  const pct = rows.length ? (100 * passed / rows.length).toFixed(1) + '%' : '—';
  return `| ${cell(label)} | ${passed}/${rows.length} | ${pct} |`;
}

function metrics([label, rows]: [string, Row[]]) {
  const known = rows.filter(r => !r.unknownCalls);
  return '| ' + [
    cell(label), rows.length, known.length, stats(rows.map(r => r.ms)),
    stats(known.map(r => r.inputTokens)), stats(known.map(r => r.outputTokens)), stats(known.map(r => r.cachedTokens)),
    stats(known.map(r => cost(r)), usd), stats(known.map(r => cost(r, false)), usd),
  ].join(' | ') + ' |';
}

export function report(rows: Row[]): string {
  const types: [string, Row[]][] = [...new Set(rows.map(r => r.taskType))].sort().map(t => [t, rows.filter(r => r.taskType === t)]);
  const unknown = sum(rows.map(r => r.unknownCalls));
  const failures = new Map<string, string[]>();
  for (const r of rows) if (!r.pass) {
    const cause = r.reason || 'Unspecified';
    failures.set(cause, [...(failures.get(cause) ?? []), cell(r.id)]);
  }
  return [
    '# Mosaid IA golden evaluation', '',
    `${model} · ${rows.length} of 63 cases recorded · ${sum(rows.map(r => r.calls))} calls · USD 15 cap`, '',
    `**Estimated spend on reported usage is USD ${usd(sum(rows.map(r => cost(r))))}**. Without cache reads the same tokens would cost USD ${usd(sum(rows.map(r => cost(r, false))))}.`,
    unknown ? `Billing is incomplete for ${unknown} calls. Total spend is unknown. Partial case figures include only reported tokens.`
      : 'All calls have usage counts. Costs are estimates from the repository price table.',
    `Rates per million tokens in USD are ${price.input} for input, ${price.cachedInput} for cached input and ${price.output} for output. Cached tokens are part of input.`, '',
    '## Pass rates', '', '| Group | Passed | Rate |', '|---|---:|---:|', passRate('Overall', rows),
    ...(['fr', 'ar', 'ary'] as const).map(lang => passRate(lang === 'ary' ? 'Darija (ary)' : lang, rows.filter(r => r.lang === lang))),
    ...types.map(([label, group]) => passRate(label, group)), '',
    '## Per-task statistics', '',
    'Each metric shows mean / p50 / p95 using nearest-rank percentiles. Latency covers all recorded tasks. Token and cost statistics use tasks with complete usage, including failures.', '',
    '| Task | Cases | Complete usage | Latency ms | Input | Output | Cached | Observed USD | Uncached USD |',
    '|---|---:|---:|---:|---:|---:|---:|---:|---:|', metrics(['Overall', rows]), ...types.map(metrics), '',
    '## Failures by cause', '',
    ...(failures.size ? [...failures].map(([cause, ids]) => `- ${cell(cause)} (${ids.length}) — ${ids.join(', ')}`) : ['No failures recorded.']), '',
    '## Cases', '',
    '| ID | Language | Task | Result | Calls | Unknown calls | Latency ms | Input | Output | Cached | Observed USD | Uncached USD |',
    '|---|---|---|---|---:|---:|---:|---:|---:|---:|---:|---:|',
    ...rows.map(r => '| ' + [cell(r.id), r.lang, cell(r.taskType), r.pass ? 'Pass' : 'Fail', r.calls, r.unknownCalls, r.ms,
      ...(r.calls && r.calls === r.unknownCalls && !r.inputTokens && !r.outputTokens ? ['—', '—', '—', '—', '—']
        : [r.inputTokens, r.outputTokens, r.cachedTokens, usd(cost(r)), usd(cost(r, false))])].join(' | ') + ' |'), '',
  ].join('\n');
}
