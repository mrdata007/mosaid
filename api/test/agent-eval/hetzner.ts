import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { realOpenAiCompatAdapter } from '../../src/ai/router/adapters/openai-compat.js';
import { loadEndpoints } from '../../src/ai/router/endpoints.js';
import { createSyntheticHetznerRouter } from '../../src/ai/router/router.js';
import { DEFAULT_PRICES, DEFAULT_ROUTES } from '../../src/ai/router/routes.js';
import type { UsageLogger } from '../../src/ai/router/cost.js';
import type { ChatAdapter } from '../../src/ai/router/types.js';
import { comparison, type ModelRun } from './comparison.js';
import { EURO_PRICES, euroBudgeted, euroTotals } from './euro-budget.js';
import { golden } from './golden.js';
import { run } from './run.js';
import { smoke, type SmokeResult } from './smoke.js';
import type { Row } from './types.js';

const directory = join(homedir(), '.mosaid-hetzner-eval-20261216');
const keyName = 'AI_ENDPOINT_HETZNER_KEY';
const endpoints = loadEndpoints(JSON.stringify([{
  name: 'hetzner', kind: 'provider', apiKeyEnv: keyName,
  baseUrl: 'https://inference.hetzner.com/v1', zeroRetention: true,
}]), { production: true });
const order = ['qwen', 'glm'] as const;

// Account discovery 2026-12-16. No caller-selected model or rate overrides.
export const reviewed = {
  models: { qwen: 'Qwen/Qwen4-35B-A3B', glm: 'zai-org/GLM-5.3-Flash' },
  usdPerEur: 1.15,
} as const;

export function evaluationRouter(model: string, adapter: ChatAdapter, log: UsageLogger) {
  if (adapter.provider !== 'openai_compat' || !Object.hasOwn(DEFAULT_PRICES, model)) throw new Error('configuration');
  const routes = structuredClone(DEFAULT_ROUTES);
  for (const w of ['agent_plan', 'agent_route', 'agent_summary'] as const) {
    routes[w] = {
      provider: 'openai_compat', model, endpoint: 'hetzner', modelSource: 'fixed',
      options: { maxOutputTokens: w === 'agent_plan' ? 2048 : 1024 }, fallback: null,
    };
  }
  return createSyntheticHetznerRouter({ routes, endpoints, adapters: { openai_compat: adapter }, prices: DEFAULT_PRICES, log });
}

function history(usdPerEur: number): ModelRun {
  const source = join(homedir(), '.mosaid-agent-eval-20261215', 'progress.jsonl');
  const rows = readFileSync(source, 'utf8').trim().split(/\r?\n/).map(line => JSON.parse(line) as Row)
    .filter(row => typeof row.pass === 'boolean');
  const model = 'gemini-4-hydrogen';
  const rates = DEFAULT_PRICES[model]!;
  if (rows.length !== 63 || rows.some((row, i) => row.id !== goldenTasks[i]?.id)) throw new Error('baseline');
  return { model, baseline: true, rows, expectedTasks: 63, rates: {
    input: rates.input / usdPerEur, output: rates.output / usdPerEur, cachedInput: rates.cachedInput / usdPerEur,
  } };
}

const goldenTasks = golden();
export async function evaluateHetzner() {
  if (process.env.NODE_ENV !== 'test' || process.env.TEST_DATABASE_URL || !process.env[keyName]?.trim() ||
      !Number.isFinite(reviewed.usdPerEur) || reviewed.usdPerEur <= 0) throw new Error('configuration');
  const { models, usdPerEur } = reviewed;
  for (const key of order) {
    const price = DEFAULT_PRICES[models[key]];
    for (const field of ['input', 'output', 'cachedInput'] as const) {
      if (!price || Math.abs(price[field] - EURO_PRICES[key][field] * usdPerEur) > 1e-12) throw new Error('configuration');
    }
  }
  const runs: ModelRun[] = [history(usdPerEur)];
  const adapter = realOpenAiCompatAdapter(endpoints, process.env, true, send => euroBudgeted(send, directory, models));
  for (const key of order) evaluationRouter(models[key], adapter, () => {});
  // One execution only. A crash never automatically restarts a paid pass.
  mkdirSync(directory, { recursive: false, mode: 0o700 });
  let calls = 0;
  const record = (value: object) => appendFileSync(join(directory, 'progress.jsonl'),
    JSON.stringify(value) + '\n', { flush: true, mode: 0o600 });
  function verify(n: number) {
    calls += n;
    const totals = euroTotals(directory);
    if (totals.unknownCalls || totals.calls !== calls) throw new Error('usage_unknown');
  }
  const probes: string[] = [];
  for (const key of order) {
    const model = models[key];
    const router = evaluationRouter(model, adapter, () => {});
    await smoke(router, async () => 'ok', AbortSignal.timeout(120_000), (result: SmokeResult) => {
      record({ model, ...result });
      verify(1);
      probes.push([model, result.feature, result.pass ? 'pass' : result.reason].join(' · '));
    });
  }
  const smokeEur = euroTotals(directory).spentEur;
  for (const key of order) {
    const model = models[key];
    const rows: Row[] = [];
    runs.push({ model, rows, expectedTasks: goldenTasks.length, rates: EURO_PRICES[key] });
    await run(goldenTasks, () => adapter, row => {
      record({ model, ...row });
      rows.push(row);
      verify(row.calls);
      if (row.unknownCalls) throw new Error('usage_unknown');
      const totals = euroTotals(directory);
      writeFileSync(join(directory, 'report.md'), [
        comparison(runs), '', 'Historical Hydrogen ran on an earlier tool set. Coverage changes affect results.',
        'EUR prices exclude VAT. Historical USD converted at ' + usdPerEur + ' USD per EUR.',
        'Smoke cost EUR ' + smokeEur + '. Total including smoke and retries EUR ' + totals.spentEur + '.',
        '', '## Feature probes', '', ...probes.map(p => '- ' + p), '',
      ].join('\n'), { mode: 0o600 });
    }, log => evaluationRouter(model, adapter, log));
    if (rows.length !== goldenTasks.length || !rows.some(row => row.calls)) throw new Error('incomplete');
  }
  return euroTotals(directory);
}
