import type { Row } from './types.js';

type Rates = { input: number; output: number; cachedInput: number };
type Sample = Row & { costEur?: number };
export type ModelRun = {
  model: string;
  rows: readonly Sample[];
  expectedTasks?: number;
} & ({ baseline?: false; rates: Rates } | { baseline: true; rates?: Rates });

// Only evaluator and agent codes can become failure labels. Never reproduce a
// provider response or an exception, even when reading an older saved run.
const causes = new Set([
  'missing_usage', 'record_mismatch', 'unsupported_plan_fixture', 'plan_refused', 'unsupported_instruction',
  'unexpected_proposal', 'preview_mismatch', 'replay_mismatch', 'not_found', 'ai_data_not_accepted',
  'ai_disabled', 'forbidden_role', 'denied', 'ambiguous_customer', 'quantity', 'record', 'order_required',
  'payment_handoff', 'instrument_required', 'blocked', 'timeout', 'unavailable', 'invalid_output',
  'stale', 'failed', 'instruction', 'limit', 'credit_hold', 'no_remaining', 'delivery_required', 'pin_required',
]);
const cause = (row: Row) => causes.has(row.reason) ? row.reason : 'other';
const sum = (values: number[]) => values.reduce((a, b) => a + b, 0);
const eur = (value: number) => value.toFixed(9);
const valid = (value: number) => Number.isFinite(value) && value >= 0;

function cost(row: Sample, rates?: Rates) {
  if (row.costEur !== undefined) return row.costEur;
  if (!rates) return undefined;
  return ((row.inputTokens - row.cachedTokens) * rates.input +
    row.cachedTokens * rates.cachedInput + row.outputTokens * rates.output) / 1_000_000;
}

function summarize(rows: readonly Sample[], rates?: Rates) {
  const latency = rows.map(r => r.ms).sort((a, b) => a - b);
  const percentile = (p: number) => latency[Math.ceil(latency.length * p) - 1] ?? '—';
  const complete = rows.filter(r => !r.unknownCalls);
  const priced = rows.map(r => cost(r, rates)).filter(v => v !== undefined);
  const mean = complete.map(r => cost(r, rates)).filter(v => v !== undefined);
  const passed = rows.filter(r => r.pass).length;
  const missing = sum(rows.map(r => r.unknownCalls));
  return {
    rate: rows.length ? `${passed}/${rows.length} (${(100 * passed / rows.length).toFixed(1)}%)` : '—',
    latency: `${percentile(.5)} / ${percentile(.95)}`,
    tokens: [sum(rows.map(r => r.inputTokens)), sum(rows.map(r => r.outputTokens)), sum(rows.map(r => r.cachedTokens))].join(' / '),
    mean: mean.length && mean.length === complete.length ? eur(sum(mean) / mean.length) : '—',
    total: priced.length === rows.length ? sum(priced) : undefined,
    missing,
  };
}

/** Rates are EUR per million tokens. Historical USD reports need an explicit
 * conversion by the caller, or omit baseline rates to leave EUR unavailable. */
export function comparison(runs: readonly ModelRun[]): string {
  if (!runs.length || new Set(runs.map(r => r.model)).size !== runs.length) throw new Error('Expected distinct models');
  for (const run of runs) {
    if (!/^[A-Za-z0-9._:/ -]{1,128}$/.test(run.model) ||
        (run.expectedTasks !== undefined && (!Number.isSafeInteger(run.expectedTasks) || run.expectedTasks < run.rows.length)) ||
        new Set(run.rows.map(r => r.id)).size !== run.rows.length ||
        (run.rates && ![run.rates.input, run.rates.output, run.rates.cachedInput].every(valid))) {
      throw new Error('Invalid evaluation run');
    }
    for (const r of run.rows) {
      if (!/^[a-zA-Z0-9_-]{1,64}$/.test(r.taskType) || !valid(r.ms) ||
          ![r.inputTokens, r.outputTokens, r.cachedTokens, r.calls, r.unknownCalls].every(n => Number.isSafeInteger(n) && n >= 0) ||
          r.cachedTokens > r.inputTokens || r.unknownCalls > r.calls || (r.costEur !== undefined && !valid(r.costEur))) {
        throw new Error('Invalid evaluation counts');
      }
    }
  }

  const all = runs.flatMap(run => run.rows);
  const overall = runs.map(run => summarize(run.rows, run.rates));
  const current = overall.filter((_, i) => !runs[i]!.baseline);
  const total = sum(current.map(s => s.total ?? 0));
  const line = (label: string, values: (string | number)[]) => `| ${label} | ${values.join(' | ')} |`;
  const header = [
    line('Metric', runs.map(run => run.model + (run.baseline ? ' (historical)' : ''))),
    '|---|' + '---:|'.repeat(runs.length),
  ];
  function group(label: string, matches: (r: Row) => boolean) {
    const stats = runs.map(run => summarize(run.rows.filter(matches), run.rates));
    return [
      line(label + ' passed', stats.map(s => s.rate)),
      line(label + ' p50 / p95 ms', stats.map(s => s.latency)),
      line(label + ' tokens', stats.map(s => s.tokens)),
      line(label + ' mean EUR/task', stats.map(s => s.mean)),
    ];
  }
  const failures = [...new Set(all.filter(r => !r.pass).map(cause))].sort();
  return [
    '# Golden evaluation comparison', '',
    current.some(s => s.missing || s.total === undefined)
      ? `New evaluation spend is incomplete. Reported usage accounts for EUR ${eur(total)}.`
      : `Estimated new evaluation spend is EUR ${eur(total)}.`,
    'Historical runs are excluded from new spend. Only recorded evaluation tasks are included.',
    'Tokens show input / output / cached input. Cached input is part of input. Totals include partial usage.',
    'Nearest-rank latency and pass rates include all recorded tasks. Mean costs include failures and exclude tasks with missing usage. A dash means unavailable.', '',
    ...header,
    line('Tasks recorded', runs.map(r => r.expectedTasks === undefined ? r.rows.length : `${r.rows.length}/${r.expectedTasks}`)),
    line('Calls', runs.map(r => sum(r.rows.map(t => t.calls)))),
    line('Calls missing usage', overall.map(s => s.missing)),
    line('Reported EUR', overall.map(s => s.total === undefined ? '—' : eur(s.total))),
    ...group('Overall', () => true),
    ...['fr', 'ar', 'ary'].flatMap(lang => group(lang === 'ary' ? 'Darija (ary)' : lang, r => r.lang === lang)),
    ...[...new Set(all.map(r => r.taskType))].sort().flatMap(type => group(type, r => r.taskType === type)), '',
    '## Failures by cause', '',
    ...(failures.length ? [...header, ...failures.map(c => line(c, runs.map(run =>
      run.rows.filter(r => !r.pass && cause(r) === c).length)))] : ['No failures recorded.']), '',
  ].join('\n');
}
