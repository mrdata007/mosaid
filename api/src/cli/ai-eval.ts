// `npm run ai-eval -- [--model provider:model[?option=value&...]]... [--real --yes] [--out report.md]
//                     [--prices prices.json] [--dir <folder under api/test/fixtures/ai-eval, e.g. analysis>] [--limit N]
//                     [--timeout seconds (1-600, default 60)]`
// Evaluates models on the FICTITIOUS prompt set (api/test/fixtures/ai-eval) and writes a markdown report
// (harness.ts). Runs on a laptop, never on a server: it refuses to start when a database URL or
// NODE_ENV=production is set, and it never opens a database.
//
// --dir analysis = the analysis set (numbers, tenders, planning, refusals: docs/launch/ai-analysis-test-set.md).
//
// Default = FAKE run (scripted answers, no network, no cost): proves the pipeline only. --real calls the
// real providers and COSTS MONEY (one call per case per model, no parallel calls); it needs --yes and
// Ali's OK for the spend. Keys come only from the environment: ANTHROPIC_API_KEY, GEMINI_API_KEY,
// AWS_REGION + AWS_ACCESS_KEY_ID / AWS_SECRET_ACCESS_KEY (or AWS_BEARER_TOKEN_BEDROCK). Nothing from a prompt or an answer is printed; the report holds
// scores, counts and case ids.
//
// Examples:
//   --model google:gemini-4-neon
//   --model "google:gemini-4-hydrogen?thinkingLevel=low"
//   --model "google:gemini-helium?thinkingLevel=low&maxOutputTokens=2048"      (Mosaid IA on Basic; Hydrogen above is its fallback)
//   --model "google:gemini-helium?thinkingLevel=medium&maxOutputTokens=4096"   (Mosaid IA on Pro and Marchés, 2026-12-18)
//   --model "google:gemini-helium?thinkingLevel=xhigh&maxOutputTokens=16384"   (no plan uses it: kept to re-measure xhigh)
//   --model "bedrock:global.amazon.ergo-1.0?reasoningEffort=low&tier=flex"
//   --model "anthropic:claude-haiku-5-5?reasoningEffort=medium"
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { isAbsolute, resolve } from 'node:path';
import { aiChannel } from '../ai/channel.js';
import { pathToFileURL } from 'node:url';
import { assertSafeEnv, FIXTURE_ROOT, loadSuite, renderReport, runEval, type EvalCase, type EvalSuite, type EvalTarget } from '../ai/eval/harness.js';
import { fakeAdapter } from '../ai/router/adapters/fake.js';
import { realAdaptersFromEnv } from '../ai/router/index.js';
import { BEDROCK_EFFORTS, loadPrices, PROVIDER_TIERS } from '../ai/router/routes.js';
import { PROVIDERS, REASONING_EFFORTS, THINKING_LEVELS, TIERS, type ChatAdapter, type ProviderName, type RouteOptions } from '../ai/router/types.js';

// The Helium targets carry the production cap of their level (routes.ts THINKING_OUTPUT_CAP since 2026-12-18 "bigger answer budgets":
// low 2048, medium 4096; xhigh 16384 is used by no plan): thinking counts inside maxOutputTokens, so without it they would run with the
// adapter's 1024 and be cut short. The Hydrogen target keeps the adapter's 1024 = the fallback's cap (routes.ts HYDROGEN_FALLBACK_CAP).
export const DEFAULT_TARGETS = [
  'google:gemini-4-neon', 'google:gemini-4-hydrogen?thinkingLevel=low', 'google:gemini-helium?thinkingLevel=low&maxOutputTokens=2048',
  'google:gemini-helium?thinkingLevel=medium&maxOutputTokens=4096', 'google:gemini-helium?thinkingLevel=xhigh&maxOutputTokens=16384',
  'bedrock:global.amazon.ergo-1.0?reasoningEffort=low',
];

export interface EvalArgs {
  targets: EvalTarget[];
  real: boolean;
  yes: boolean;
  out: string | null;
  prices: string | null;
  dir: string;
  limit: number | null;
  /** Per-call limit in seconds (default 60): long thinking levels on the analysis set may need more. */
  timeoutS: number | null;
}

/** "provider:model?k=v&k=v" -> a target. Throws 'invalid_input: ...' naming the flag, never a key. */
export function parseTarget(s: string): EvalTarget {
  const m = /^([a-z_]+):([A-Za-z0-9._:-]+)(?:\?(.*))?$/.exec(s);
  if (!m || !(PROVIDERS as readonly string[]).includes(m[1]!) || m[1] === 'off' || m[1] === 'google_live') throw new Error('invalid_input: --model');
  const provider = m[1] as ProviderName;
  const options: RouteOptions = {};
  for (const [k, v] of new URLSearchParams(m[3] ?? '')) {
    if (k === 'reasoningEffort' && (REASONING_EFFORTS as readonly string[]).includes(v)) options.reasoningEffort = v as RouteOptions['reasoningEffort'];
    else if (k === 'thinkingLevel' && (THINKING_LEVELS as readonly string[]).includes(v)) options.thinkingLevel = v as RouteOptions['thinkingLevel'];
    else if (k === 'tier' && (TIERS as readonly string[]).includes(v) && PROVIDER_TIERS[provider].includes(v as RouteOptions['tier'] & string)) options.tier = v as RouteOptions['tier'];
    else if (k === 'maxOutputTokens' && /^\d{1,6}$/.test(v)) options.maxOutputTokens = Number(v);
    else if (k === 'temperature' && /^\d(\.\d+)?$/.test(v)) options.temperature = Number(v);
    else throw new Error('invalid_input: --model option');
  }
  if (provider === 'bedrock' && (options.reasoningEffort === undefined || !BEDROCK_EFFORTS.includes(options.reasoningEffort))) throw new Error('invalid_input: bedrock needs reasoningEffort low | medium | high | xhigh | max');
  return { provider, model: m[2]!, options, label: s };
}

/** --dir: a folder name under api/test/fixtures/ai-eval ("analysis") when one exists there, else the path as given. */
export function fixtureDir(v: string): string {
  const under = resolve(FIXTURE_ROOT, v);
  return !isAbsolute(v) && existsSync(under) ? under : v;
}

export function parseArgs(argv: readonly string[]): EvalArgs {
  const models: string[] = [];
  const a: EvalArgs = { targets: [], real: false, yes: false, out: null, prices: null, dir: FIXTURE_ROOT, limit: null, timeoutS: null };
  for (let i = 0; i < argv.length; i++) {
    const x = argv[i]!;
    const next = () => {
      const v = argv[++i];
      if (v === undefined) throw new Error(`invalid_input: ${x}`);
      return v;
    };
    if (x === '--model') models.push(next());
    else if (x === '--real') a.real = true;
    else if (x === '--yes') a.yes = true;
    else if (x === '--out') a.out = next();
    else if (x === '--prices') a.prices = next();
    else if (x === '--dir') a.dir = fixtureDir(next());
    else if (x === '--limit') {
      const v = next();
      if (!/^\d{1,4}$/.test(v) || Number(v) < 1) throw new Error('invalid_input: --limit');
      a.limit = Number(v);
    } else if (x === '--timeout') {
      const v = next();
      if (!/^\d{1,3}$/.test(v) || Number(v) < 1 || Number(v) > 600) throw new Error('invalid_input: --timeout');
      a.timeoutS = Number(v);
    } else throw new Error(`invalid_input: ${x}`);
  }
  a.targets = (models.length > 0 ? models : DEFAULT_TARGETS).map(parseTarget);
  return a;
}

/** FAKE run: every provider answers exactly what the case expects (no network). */
export function oracleAdapters(suite: EvalSuite): Partial<Record<ProviderName, ChatAdapter>> {
  const byPrompt = new Map<string, EvalCase>(suite.cases.map((c) => [c.prompt, c]));
  const make = (provider: ProviderName) =>
    fakeAdapter(({ req }) => {
      const first = req.messages[0]?.parts[0];
      const c = first && first.kind === 'text' ? byPrompt.get(first.text) : undefined;
      const want = !c || c.expect.tool === null ? [] : Array.isArray(c.expect.tool) ? c.expect.tool : [c.expect.tool];
      return {
        text: c?.calibration?.good ?? c?.expect.answerIncludesAny?.[0] ?? 'OK',
        toolCalls: want.map((name, i) => ({ id: `call-${i + 1}`, name, args: i === 0 ? { ...(c?.expect.args ?? {}) } : {} })),
        stopReason: want.length > 0 ? 'tool_use' : 'end_turn',
        usage: { inputTokens: 900, outputTokens: 60, cachedTokens: 0, cacheWriteTokens: 0 },
      };
    }, provider);
  return Object.fromEntries(PROVIDERS.map((p) => [p, make(p)]));
}

/** Runs on the AI channel: it can call real models (--real), so it is a model entry point like any workflow. */
export const main = aiChannel(async (argv: readonly string[], env: Record<string, string | undefined>, write: (s: string) => void): Promise<number> => {
  assertSafeEnv(env);
  const args = parseArgs(argv);
  // CI never pays for a model call: --real is refused there whatever the flags.
  const ci = (v: string | undefined) => v !== undefined && v !== '' && v !== 'false';
  if (args.real && (ci(env.CI) || ci(env.GITHUB_ACTIONS))) throw new Error('refused: --real is never run in CI (fake run only)');
  if (args.real && !args.yes) throw new Error('refused: --real calls paid models; add --yes once the spend is approved');
  let suite = loadSuite(args.dir);
  if (args.limit !== null) suite = { ...suite, cases: suite.cases.slice(0, args.limit) };
  const prices = loadPrices(args.prices ? readFileSync(args.prices, 'utf8') : undefined);
  const adapters = args.real ? realAdaptersFromEnv(env) : oracleAdapters(suite);
  if (args.real) {
    const missing = [...new Set(args.targets.map((t) => t.provider))].filter((p) => !adapters[p]);
    if (missing.length > 0) throw new Error(`refused: no credentials for ${missing.join(', ')} (see the header of api/src/cli/ai-eval.ts)`);
  }
  const results = await runEval(suite, args.targets, { adapters, prices, ...(args.timeoutS !== null ? { timeoutMs: args.timeoutS * 1000 } : {}) });
  const report = renderReport(suite, results, { date: new Date().toISOString().slice(0, 10), mode: args.real ? 'REAL' : 'FAKE' });
  if (args.out) {
    writeFileSync(args.out, report, 'utf8');
    write(`report written: ${args.out} (${suite.cases.length} cases x ${args.targets.length} models, ${args.real ? 'REAL' : 'FAKE'})`);
  } else write(report);
  return 0;
});

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2), process.env, (s) => console.log(s)).then(
    (code) => process.exit(code),
    (e: unknown) => {
      // Codes and flag names only (never a key or a prompt).
      console.error(e instanceof Error ? e.message : 'ai_eval_failed');
      process.exit(1);
    },
  );
}
