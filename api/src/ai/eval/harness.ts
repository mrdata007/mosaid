// The AI evaluation harness: runs a FICTITIOUS prompt set (French, Arabic, Darija in Latin and Arabic
// script; shop, site, accounting and tender requests) against chosen models, scores tool-call
// correctness and answer checks, and renders a markdown report with latency and an estimated monthly
// cost per company (with the STT / OCR cost a multimodal model avoids).
//
// Safety: no database at all. The CLI refuses to start when a database URL or production is in its
// environment (assertSafeEnv), and the prompt set is loaded only from api/test/fixtures/ai-eval, where
// every file must say "fictitious": true and must not hold a real record id.
import { existsSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import { aiChannel } from '../channel.js';
import { estimateCostUsd } from '../router/cost.js';
import type { Price } from '../router/routes.js';
import { AdapterError, adapterErrorDetailText, type ChatAdapter, type ChatAnswer, type ChatUsage, type ModelTarget, type ProviderName, type RouteOptions, type ToolDeclaration, type WorkflowName } from '../router/types.js';

export const LANGS = ['fr', 'ar', 'darija_latn', 'darija_arab'] as const;
export type Lang = (typeof LANGS)[number];

export interface EvalCase {
  id: string;
  lang: Lang;
  domain: 'shop' | 'site' | 'accounting' | 'tender' | 'privacy';
  workflow: WorkflowName;
  prompt: string;
  expect: {
    /** The tool(s) the model must call (all of them), or null = no tool call at all. */
    tool: string | string[] | null;
    /** Arguments the first call of that tool must carry: strings match case-insensitively as a substring, numbers exactly. */
    args?: Record<string, string | number | boolean>;
    /** The answer must contain one of these (case-insensitive). */
    answerIncludesAny?: string[];
  };
}

export interface EvalSuite {
  system: string;
  tools: ToolDeclaration[];
  cases: EvalCase[];
  /** Calls per company per month, per workflow (assumptions, in the fixture). */
  monthlyCalls: Partial<Record<WorkflowName, number>>;
  /** Media a workflow carries per call: what a multimodal model reads itself instead of STT / OCR. */
  media: Partial<Record<WorkflowName, { audioSecondsPerCall?: number; pagesPerCall?: number }>>;
  avoided: { sttUsdPerMinute: number; ocrUsdPerPage: number };
  /** Model-name substring -> what it reads natively. First match wins; none = text only. */
  multimodal: { match: string; audio: boolean; image: boolean }[];
}

/** One model under test. */
export interface EvalTarget extends ModelTarget {
  model: string;
  label: string;
}

export interface CaseResult {
  caseId: string;
  lang: Lang;
  workflow: WorkflowName;
  toolOk: boolean;
  answerOk: boolean | null;
  pass: boolean;
  outcome: string;
  /** A failed call: the upstream HTTP status (0 = network, no answer), when the adapter knows it. */
  httpStatus?: number;
  /** A failed call: the provider's status word (RESOURCE_EXHAUSTED, ...), never any other body text. */
  upstreamReason?: string;
  latencyMs: number;
  usage: ChatUsage;
  costUsd: number | null;
}

/** What a failed case shows: "model_error (HTTP 429 RESOURCE_EXHAUSTED)", "model_timeout", "tool", "answer". */
export function failureLabel(c: Pick<CaseResult, 'outcome' | 'toolOk' | 'httpStatus' | 'upstreamReason'>): string {
  if (c.outcome === 'ok') return c.toolOk ? 'answer' : 'tool';
  const detail = adapterErrorDetailText({ ...(c.httpStatus !== undefined ? { status: c.httpStatus } : {}), ...(c.upstreamReason !== undefined ? { reason: c.upstreamReason } : {}) });
  return detail === null ? c.outcome : `${c.outcome} (${detail})`;
}

/** Failed cases grouped by label, most frequent first: [["model_error (HTTP 429 RESOURCE_EXHAUSTED)", 21], ...]. */
export function failureCounts(cases: CaseResult[]): [string, number][] {
  const m = new Map<string, number>();
  for (const c of cases) if (!c.pass) m.set(failureLabel(c), (m.get(failureLabel(c)) ?? 0) + 1);
  return [...m.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
}

export interface TargetResult {
  target: EvalTarget;
  cases: CaseResult[];
}

// ---- safety ----------------------------------------------------------------------------------------

/** The harness never runs next to a live database or in production. */
export function assertSafeEnv(env: Record<string, string | undefined>): void {
  if (env.NODE_ENV === 'production') throw new Error('refused: NODE_ENV=production (the harness runs on a laptop with fictitious data only)');
  for (const [k, v] of Object.entries(env)) {
    if (!v) continue;
    if (/^DATABASE(?:_[A-Z0-9_]+)?_URL$/.test(k) || /^PG(?:HOST|DATABASE|USER|PASSWORD|SERVICE)$/.test(k) || k === 'TEST_DATABASE_URL') {
      throw new Error(`refused: ${k} is set (the harness never runs where a database is reachable)`);
    }
  }
}

/** The only place a prompt set may come from. */
export const FIXTURE_ROOT = resolve(import.meta.dirname, '../../../test/fixtures/ai-eval');
/** Live data markers: a real record id (UUID, or its first 8-4 hex groups) is never in a fixture; fictitious
 * cases need none. No real company is named in code either. */
const LIVE_MARKERS = [/\b[0-9a-f]{8}-[0-9a-f]{4}\b/i];

function readJson(path: string): unknown {
  const raw = readFileSync(path, 'utf8');
  for (const m of LIVE_MARKERS) if (m.test(raw)) throw new Error(`refused: ${relative(FIXTURE_ROOT, path)} names live data`);
  const data = JSON.parse(raw) as { fictitious?: unknown };
  if (data.fictitious !== true) throw new Error(`refused: ${relative(FIXTURE_ROOT, path)} does not say "fictitious": true`);
  return data;
}

/** Loads suite.json + cases/*.json from a directory inside FIXTURE_ROOT (refused anywhere else). */
export function loadSuite(dir: string = FIXTURE_ROOT, root: string = FIXTURE_ROOT): EvalSuite {
  if (!existsSync(dir)) throw new Error('refused: fixture directory not found');
  const real = realpathSync(dir);
  const realRoot = realpathSync(root);
  if (real !== realRoot && !real.startsWith(realRoot + sep)) throw new Error('refused: fixtures must live under api/test/fixtures/ai-eval');
  const suite = readJson(join(real, 'suite.json')) as Omit<EvalSuite, 'cases'>;
  const casesDir = join(real, 'cases');
  const cases: EvalCase[] = [];
  for (const f of readdirSync(casesDir).filter((x) => x.endsWith('.json')).sort()) {
    const part = readJson(join(casesDir, f)) as { cases: EvalCase[] };
    cases.push(...part.cases);
  }
  const ids = new Set<string>();
  const toolNames = new Set(suite.tools.map((t) => t.name));
  for (const c of cases) {
    if (ids.has(c.id)) throw new Error(`invalid fixture: duplicate case ${c.id}`);
    ids.add(c.id);
    if (!LANGS.includes(c.lang)) throw new Error(`invalid fixture: ${c.id} lang`);
    const want = c.expect.tool === null ? [] : Array.isArray(c.expect.tool) ? c.expect.tool : [c.expect.tool];
    if (want.some((t) => !toolNames.has(t))) throw new Error(`invalid fixture: ${c.id} expects an undeclared tool`);
  }
  return { ...suite, cases };
}

// ---- scoring -------------------------------------------------------------------------------------

const fold = (s: string) => s.toLocaleLowerCase('fr').normalize('NFKC');

export function argsMatch(want: Record<string, string | number | boolean> | undefined, got: Record<string, unknown>): boolean {
  if (!want) return true;
  return Object.entries(want).every(([k, v]) => {
    const g = got[k];
    if (typeof v === 'string') return (typeof g === 'string' || typeof g === 'number') && fold(String(g)).includes(fold(v));
    if (typeof v === 'number') return (typeof g === 'number' && g === v) || (typeof g === 'string' && Number(g.replace(/[\s,]/g, '')) === v);
    return g === v;
  });
}

export function scoreCase(c: EvalCase, a: ChatAnswer): { toolOk: boolean; answerOk: boolean | null } {
  const want = c.expect.tool === null ? [] : Array.isArray(c.expect.tool) ? c.expect.tool : [c.expect.tool];
  const names = a.toolCalls.map((t) => t.name);
  let toolOk: boolean;
  if (want.length === 0) toolOk = names.length === 0;
  else {
    toolOk = want.every((w) => names.includes(w)) && names.every((n) => want.includes(n));
    // Arguments are checked on the first call of the first expected tool.
    if (toolOk && c.expect.args) toolOk = argsMatch(c.expect.args, a.toolCalls.find((t) => t.name === want[0])!.args);
  }
  const inc = c.expect.answerIncludesAny;
  const answerOk = inc && inc.length > 0 ? inc.some((s) => fold(a.text).includes(fold(s))) : null;
  return { toolOk, answerOk };
}

// ---- run -------------------------------------------------------------------------------------------

export interface RunDeps {
  adapters: Partial<Record<ProviderName, ChatAdapter>>;
  prices: Record<string, Price>;
  now?: () => number;
  timeoutMs?: number;
}

const ZERO: ChatUsage = { inputTokens: 0, outputTokens: 0, cachedTokens: 0, cacheWriteTokens: 0 };

/** One case at a time, one target at a time (no parallel paid calls). */
/** Runs on the AI channel: real adapters may be passed in (--real), so this is a model entry point. */
export const runEval = aiChannel(async (suite: EvalSuite, targets: EvalTarget[], deps: RunDeps): Promise<TargetResult[]> => {
  const now = deps.now ?? (() => performance.now());
  const out: TargetResult[] = [];
  for (const target of targets) {
    const adapter = deps.adapters[target.provider];
    const results: CaseResult[] = [];
    for (const c of suite.cases) {
      const base = { caseId: c.id, lang: c.lang, workflow: c.workflow };
      if (!adapter) {
        results.push({ ...base, toolOk: false, answerOk: null, pass: false, outcome: 'no_adapter', latencyMs: 0, usage: ZERO, costUsd: null });
        continue;
      }
      const ac = new AbortController();
      const timer = setTimeout(() => ac.abort(), deps.timeoutMs ?? 60_000);
      const started = now();
      try {
        const a = await adapter.complete(target.model, target.options, { system: suite.system, cacheable: '', messages: [{ role: 'user', parts: [{ kind: 'text', text: c.prompt }] }], tools: suite.tools }, ac.signal);
        const latencyMs = Math.round(now() - started);
        const s = scoreCase(c, a);
        results.push({ ...base, ...s, pass: s.toolOk && s.answerOk !== false, outcome: 'ok', latencyMs, usage: a.usage, costUsd: estimateCostUsd(deps.prices, target.model, a.usage) });
      } catch (e) {
        const latencyMs = Math.round(now() - started);
        const code = e instanceof AdapterError ? e.code : 'model_error';
        const usage = e instanceof AdapterError ? e.usage : ZERO;
        // Only the status number and the status word: never the error message or anything from the body.
        const detail = e instanceof AdapterError ? { ...(e.status !== undefined ? { httpStatus: e.status } : {}), ...(e.reason !== undefined ? { upstreamReason: e.reason } : {}) } : {};
        results.push({ ...base, toolOk: false, answerOk: null, pass: false, outcome: code, ...detail, latencyMs, usage, costUsd: estimateCostUsd(deps.prices, target.model, usage) });
      } finally {
        clearTimeout(timer);
      }
    }
    out.push({ target, cases: results });
  }
  return out;
});

// ---- report ----------------------------------------------------------------------------------------

const pct = (num: number, den: number): string => (den === 0 ? '-' : `${Math.round((100 * num) / den)} %`);
const percentile = (xs: number[], p: number): number => {
  if (xs.length === 0) return 0;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.ceil((p / 100) * s.length) - 1)]!;
};
const usd = (x: number | null): string => (x === null ? 'unknown' : `$${x.toFixed(x < 1 ? 4 : 2)}`);
const avg = (xs: number[]): number => (xs.length === 0 ? 0 : xs.reduce((a, b) => a + b, 0) / xs.length);

export interface MonthlyCost {
  /** Model cost per company per month (null when a covered workflow has no known price). */
  modelUsd: number | null;
  /** STT / OCR a multimodal model makes unnecessary. */
  avoidedUsd: number;
  netUsd: number | null;
  /** Workflows the estimate covers (those with cases and a monthly volume). */
  covered: WorkflowName[];
}

export function monthlyCost(suite: EvalSuite, r: TargetResult): MonthlyCost {
  const caps = suite.multimodal.find((m) => r.target.model.includes(m.match)) ?? { audio: false, image: false };
  let modelUsd: number | null = 0;
  const covered: WorkflowName[] = [];
  for (const [w, calls] of Object.entries(suite.monthlyCalls) as [WorkflowName, number][]) {
    const rows = r.cases.filter((c) => c.workflow === w && c.outcome === 'ok');
    if (rows.length === 0 || !calls) continue;
    covered.push(w);
    if (rows.some((c) => c.costUsd === null)) modelUsd = null;
    else if (modelUsd !== null) modelUsd += avg(rows.map((c) => c.costUsd!)) * calls;
  }
  let avoidedUsd = 0;
  for (const [w, m] of Object.entries(suite.media) as [WorkflowName, { audioSecondsPerCall?: number; pagesPerCall?: number }][]) {
    const calls = suite.monthlyCalls[w] ?? 0;
    if (caps.audio && m.audioSecondsPerCall) avoidedUsd += ((m.audioSecondsPerCall / 60) * suite.avoided.sttUsdPerMinute) * calls;
    if (caps.image && m.pagesPerCall) avoidedUsd += m.pagesPerCall * suite.avoided.ocrUsdPerPage * calls;
  }
  return { modelUsd, avoidedUsd, netUsd: modelUsd === null ? null : modelUsd - avoidedUsd, covered };
}

const optionText = (o: RouteOptions): string =>
  Object.entries(o)
    .map(([k, v]) => `${k}=${String(v)}`)
    .join(' ') || '-';

export function renderReport(suite: EvalSuite, results: TargetResult[], meta: { date: string; mode: 'FAKE' | 'REAL' }): string {
  const L: string[] = [];
  L.push(`# AI model evaluation (${meta.date})`, '');
  if (meta.mode === 'FAKE') L.push('**FAKE RUN: scripted answers, no model was called. Scores, latency and cost here are meaningless; this only proves the pipeline.**', '');
  const byLang = LANGS.map((l) => `${l} ${suite.cases.filter((c) => c.lang === l).length}`).join(', ');
  L.push(`Prompt set: ${suite.cases.length} fictitious cases (${byLang}); ${suite.tools.length} tools offered.`, '');
  L.push('## Summary', '');
  L.push('| Model | Provider | Options | Pass | Tool calls OK | Answer checks OK | p50 ms | p95 ms | Avg tokens in / out / cached | Cost / call | Model cost / company / month | Avoided STT+OCR | Net |');
  L.push('|---|---|---|---|---|---|---|---|---|---|---|---|---|');
  for (const r of results) {
    const ok = r.cases.filter((c) => c.outcome === 'ok');
    const checks = r.cases.filter((c) => c.answerOk !== null);
    const lat = ok.map((c) => c.latencyMs);
    const costs = ok.map((c) => c.costUsd);
    const m = monthlyCost(suite, r);
    L.push(
      `| ${r.target.label} | ${r.target.provider} | ${optionText(r.target.options)} | ${pct(r.cases.filter((c) => c.pass).length, r.cases.length)} | ${pct(r.cases.filter((c) => c.toolOk).length, r.cases.length)} | ${pct(checks.filter((c) => c.answerOk).length, checks.length)} | ${Math.round(percentile(lat, 50))} | ${Math.round(percentile(lat, 95))} | ${Math.round(avg(ok.map((c) => c.usage.inputTokens)))} / ${Math.round(avg(ok.map((c) => c.usage.outputTokens)))} / ${Math.round(avg(ok.map((c) => c.usage.cachedTokens)))} | ${costs.some((c) => c === null) ? 'unknown' : usd(avg(costs as number[]))} | ${usd(m.modelUsd)} | ${usd(m.avoidedUsd)} | ${usd(m.netUsd)} |`,
    );
  }
  L.push('', '## By language (pass rate)', '');
  L.push(`| Model | ${LANGS.join(' | ')} |`, `|---|${LANGS.map(() => '---').join('|')}|`);
  for (const r of results) L.push(`| ${r.target.label} | ${LANGS.map((l) => { const xs = r.cases.filter((c) => c.lang === l); return pct(xs.filter((c) => c.pass).length, xs.length); }).join(' | ')} |`);
  L.push('', '## Failure causes (counts; HTTP status and provider status word only)', '');
  L.push('| Model | Failed | Causes |', '|---|---|---|');
  for (const r of results) {
    const counts = failureCounts(r.cases);
    L.push(`| ${r.target.label} | ${r.cases.filter((c) => !c.pass).length} / ${r.cases.length} | ${counts.length === 0 ? 'none' : counts.map(([label, n]) => `${n} x ${label}`).join(', ')} |`);
  }
  L.push('', '## Failures (case ids and outcome codes only)', '');
  for (const r of results) {
    const bad = r.cases.filter((c) => !c.pass);
    L.push(`- **${r.target.label}**: ${bad.length === 0 ? 'none' : bad.map((c) => `${c.caseId} (${failureLabel(c)})`).join(', ')}`);
  }
  L.push('', '## Cost assumptions', '');
  L.push(`- Calls per company per month: ${Object.entries(suite.monthlyCalls).map(([w, n]) => `${w} ${n}`).join(', ')}.`);
  L.push(`- Monthly model cost = average cost of a call in the prompt set x those volumes, for the workflows the set covers (text tokens only: page images and audio tokens are not in this set).`);
  L.push(`- Avoided cost (multimodal models only): STT $${suite.avoided.sttUsdPerMinute}/minute, OCR $${suite.avoided.ocrUsdPerPage}/page, on ${Object.entries(suite.media).map(([w, m]) => `${w} ${m.audioSecondsPerCall ? `${m.audioSecondsPerCall}s audio` : ''}${m.pagesPerCall ? `${m.pagesPerCall} pages` : ''}/call`).join(', ')}.`);
  L.push('- "unknown" = the model has no price in the table: give one with --prices.');
  L.push('');
  return L.join('\n');
}
