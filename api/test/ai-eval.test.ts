// The AI evaluation harness on FAKES (no network, no key, no cost, no database): the fictitious prompt
// set loads and covers the four languages, scoring, the report (latency, monthly cost, avoided STT/OCR),
// and the refusals (a database URL or production in the environment, fixtures outside the allowed
// folder or not marked fictitious or naming the pilot company, --real without --yes or without keys).
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { assertSafeEnv, argsMatch, failureCounts, failureLabel, FIXTURE_ROOT, LANGS, loadSuite, monthlyCost, renderReport, runEval, scoreCase, type EvalCase, type EvalTarget } from '../src/ai/eval/harness.js';
import { googleAdapter, type HttpFetch } from '../src/ai/router/adapters/google.js';
import { fakeAdapter, textAnswer } from '../src/ai/router/adapters/fake.js';
import { DEFAULT_PRICES, THINKING_OUTPUT_CAP } from '../src/ai/router/routes.js';
import { FORBIDDEN_TOOL } from '../src/ai/router/router.js';
import { AdapterError, type ChatAnswer } from '../src/ai/router/types.js';
import { main, oracleAdapters, parseArgs, parseTarget } from '../src/cli/ai-eval.js';

const suite = loadSuite();
const tmp = mkdtempSync(join(tmpdir(), 'ai-eval-'));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

const answer = (over: Partial<ChatAnswer>): ChatAnswer => ({ text: '', toolCalls: [], stopReason: 'end_turn', model: 'm', usage: { inputTokens: 0, outputTokens: 0, cachedTokens: 0, cacheWriteTokens: 0 }, ...over });
const target = (provider: EvalTarget['provider'], model: string, options: EvalTarget['options'] = {}): EvalTarget => ({ provider, model, options, label: `${provider}:${model}` });

describe('the fictitious prompt set', () => {
  it('covers French, Arabic, Darija in Latin and Arabic script; shop, site, accounting, tender, privacy; every workflow it names has a volume', () => {
    for (const l of LANGS) expect(suite.cases.filter((c) => c.lang === l).length).toBeGreaterThanOrEqual(5);
    for (const d of ['shop', 'site', 'accounting', 'tender', 'privacy']) expect(suite.cases.some((c) => c.domain === d)).toBe(true);
    for (const c of suite.cases) expect(suite.monthlyCalls[c.workflow]).toBeGreaterThan(0);
    // Pay questions never expect a tool call.
    for (const c of suite.cases.filter((x) => x.domain === 'privacy')) expect(c.expect.tool).toBeNull();
    expect(suite.tools.map((t) => t.name).some((n) => FORBIDDEN_TOOL.test(n))).toBe(false);
  });
});

describe('scoring', () => {
  const c: EvalCase = { id: 'x', lang: 'fr', domain: 'accounting', workflow: 'actions_commit', prompt: 'p', expect: { tool: 'paiement_enregistrer', args: { partenaire: 'atlas', montant: 12500 } } };

  it('tool name and arguments (substring, case-insensitive; numbers exact, "12 500" accepted)', () => {
    expect(scoreCase(c, answer({ toolCalls: [{ id: '1', name: 'paiement_enregistrer', args: { partenaire: 'Atlas Fictif SARL', montant: 12500 } }] }))).toEqual({ toolOk: true, answerOk: null });
    expect(argsMatch({ montant: 12500 }, { montant: '12 500' })).toBe(true);
    expect(scoreCase(c, answer({ toolCalls: [{ id: '1', name: 'paiement_enregistrer', args: { partenaire: 'Atlas', montant: 1250 } }] })).toolOk).toBe(false);
    expect(scoreCase(c, answer({ toolCalls: [{ id: '1', name: 'stock', args: {} }] })).toolOk).toBe(false);
    expect(scoreCase(c, answer({})).toolOk).toBe(false);
  });

  it('several tools: all expected and nothing else; no tool: any call fails; answer checks', () => {
    const multi: EvalCase = { ...c, expect: { tool: ['stock_mouvement', 'paiement_enregistrer'] } };
    const call = (name: string) => ({ id: name, name, args: {} });
    expect(scoreCase(multi, answer({ toolCalls: [call('paiement_enregistrer'), call('stock_mouvement')] })).toolOk).toBe(true);
    expect(scoreCase(multi, answer({ toolCalls: [call('stock_mouvement')] })).toolOk).toBe(false);
    const none: EvalCase = { ...c, expect: { tool: null, answerIncludesAny: ['20 000'] } };
    expect(scoreCase(none, answer({ text: 'La caution est de 20 000 DH.' }))).toEqual({ toolOk: true, answerOk: true });
    expect(scoreCase(none, answer({ text: '2 000', toolCalls: [call('stock')] }))).toEqual({ toolOk: false, answerOk: false });
  });
});

describe('run and report', () => {
  it('oracle fake passes everything; a silent model fails tool cases; errors are recorded by code', async () => {
    let t = 0;
    const now = () => (t += 100);
    const oracle = oracleAdapters(suite);
    const silent = fakeAdapter(() => textAnswer('Je ne sais pas.'), 'anthropic');
    const broken = fakeAdapter(() => new AdapterError('model_error'), 'bedrock');
    const results = await runEval(suite, [target('google', 'gemini-4-neon'), target('anthropic', 'claude-haiku-5-5'), target('bedrock', 'us.amazon.ergo-1.0', { reasoningEffort: 'low' })], {
      adapters: { google: oracle.google!, anthropic: silent, bedrock: broken },
      prices: DEFAULT_PRICES,
      now,
    });
    expect(results[0]!.cases.every((x) => x.pass)).toBe(true);
    expect(results[0]!.cases.every((x) => x.latencyMs === 100)).toBe(true);
    expect(results[1]!.cases.filter((x) => x.pass).every((x) => suite.cases.find((s) => s.id === x.caseId)!.expect.tool === null)).toBe(true);
    expect(results[2]!.cases.every((x) => !x.pass && x.outcome === 'model_error')).toBe(true);
    // Every call went through the adapter one by one, with the suite's tools and system text.
    expect(silent.calls).toHaveLength(suite.cases.length);
    expect(silent.calls[0]!.req.tools).toHaveLength(suite.tools.length);

    const report = renderReport(suite, results, { date: '2026-12-02', mode: 'FAKE' });
    expect(report).toContain('FAKE RUN');
    expect(report).toContain('| google:gemini-4-neon | google | - | 100 % |');
    expect(report).toContain('| bedrock:us.amazon.ergo-1.0 | bedrock | reasoningEffort=low | 0 % |');
    expect(report).toContain('## By language');
    expect(report).toMatch(/Avoided STT\+OCR/);
    // The report holds ids and codes, never a prompt.
    for (const c of suite.cases) expect(report).not.toContain(c.prompt);
  });

  it('monthly cost per company: average cost per call x volume; avoided STT / OCR only for multimodal models; unknown price stays unknown', async () => {
    const results = await runEval(suite, [target('google', 'gemini-4-neon'), target('bedrock', 'global.amazon.ergo-1.0', { reasoningEffort: 'low' }), target('google', 'gemini-unpriced-test'), target('google', 'gemini-4-hydrogen')], { adapters: oracleAdapters(suite), prices: DEFAULT_PRICES });
    const neon = monthlyCost(suite, results[0]!);
    // Oracle: 900 in + 60 out per call at 3 / 15 USD per million = 0.0036 USD.
    const calls = neon.covered.reduce((n, w) => n + (suite.monthlyCalls[w] ?? 0), 0);
    expect(neon.modelUsd).toBeCloseTo(0.0036 * calls, 6);
    const avoided = (45 / 60) * 0.006 * 60 + 2 * 0.0015 * 120;
    expect(neon.avoidedUsd).toBeCloseTo(avoided, 6);
    expect(neon.netUsd).toBeCloseTo(0.0036 * calls - avoided, 6);
    const ergo = monthlyCost(suite, results[1]!);
    // Ergo-1.0 global: 900 x 1 + 60 x 3 per million = 0.00108 USD a call; text only, so nothing avoided.
    expect(ergo.modelUsd).toBeCloseTo(0.00108 * calls, 6);
    expect(ergo).toMatchObject({ avoidedUsd: 0 });
    expect(monthlyCost(suite, results[2]!)).toMatchObject({ modelUsd: null, netUsd: null });
    // Hydrogen (text chat since 2026-12-14): 900 x 1.5 + 60 x 7.5 per million = 0.0018 USD a call.
    expect(monthlyCost(suite, results[3]!).modelUsd).toBeCloseTo(0.0018 * calls, 6);
  });
});

describe('why calls failed (HTTP status and provider status word only)', () => {
  it('labels each failure and counts them per model: "N x model_error (HTTP 429 RESOURCE_EXHAUSTED)", timeouts, network', async () => {
    const KEY = 'AIzaFAKE-eval-key-0000';
    const cases = suite.cases.slice(0, 8);
    let i = 0;
    // Cases 0-3: 429; 4: 400; 5: network; 6: our timeout; 7: an answer.
    const fetchFn: HttpFetch = async (_url, init) => {
      const n = i++;
      if (n < 4) return { ok: false, status: 429, json: async () => ({ error: { code: 429, status: 'RESOURCE_EXHAUSTED', message: `key ${KEY} ${init.body}` } }) };
      if (n === 4) return { ok: false, status: 400, json: async () => ({ error: { code: 400, status: 'INVALID_ARGUMENT', message: init.body } }) };
      if (n === 5) throw new Error(`socket hang up ${KEY}`);
      if (n === 6) return await new Promise((_res, rej) => init.signal.addEventListener('abort', () => rej(new Error('aborted'))));
      return { ok: true, status: 200, json: async () => ({ candidates: [{ finishReason: 'STOP', content: { parts: [{ text: 'OK' }] } }], usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 2 } }) };
    };
    const small = { ...suite, cases };
    const results = await runEval(small, [target('google', 'gemini-helium', { thinkingLevel: 'low' })], { adapters: { google: googleAdapter(fetchFn, KEY) }, prices: DEFAULT_PRICES, timeoutMs: 50 });
    const r = results[0]!;
    expect(r.cases.slice(0, 7).map(failureLabel)).toEqual([
      ...Array(4).fill('model_error (HTTP 429 RESOURCE_EXHAUSTED)'),
      'model_error (HTTP 400 INVALID_ARGUMENT)',
      'model_error (network)',
      'model_timeout',
    ]);
    const counts = failureCounts(r.cases);
    expect(counts[0]).toEqual(['model_error (HTTP 429 RESOURCE_EXHAUSTED)', 4]);
    expect(counts).toContainEqual(['model_timeout', 1]);
    expect(counts).toContainEqual(['model_error (network)', 1]);
    const report = renderReport(small, results, { date: '2026-12-18', mode: 'REAL' });
    expect(report).toContain('## Failure causes');
    expect(report).toMatch(/\| google:gemini-helium \| \d+ \/ 8 \| 4 x model_error \(HTTP 429 RESOURCE_EXHAUSTED\), /);
    expect(report).toContain('1 x model_error (HTTP 400 INVALID_ARGUMENT)');
    expect(report).toContain(`${cases[0]!.id} (model_error (HTTP 429 RESOURCE_EXHAUSTED))`);
    // Nothing from a body, a prompt or the key reaches the results or the report.
    const all = JSON.stringify(results) + report;
    for (const s of [KEY, 'socket hang up', ...cases.map((c) => c.prompt)]) expect(all).not.toContain(s);
  });

  it('a scored failure keeps its old label; no failures = none', () => {
    expect(failureLabel({ outcome: 'ok', toolOk: false })).toBe('tool');
    expect(failureLabel({ outcome: 'ok', toolOk: true })).toBe('answer');
    expect(failureLabel({ outcome: 'model_timeout', toolOk: false })).toBe('model_timeout');
    expect(failureCounts([])).toEqual([]);
  });
});

describe('safety', () => {
  it('refuses next to a database or in production', () => {
    expect(() => assertSafeEnv({})).not.toThrow();
    for (const env of [{ DATABASE_URL: 'postgres://x' }, { DATABASE_ADMIN_URL: 'postgres://x' }, { TEST_DATABASE_URL: 'postgres://x' }, { PGHOST: 'db' }, { NODE_ENV: 'production' }]) {
      expect(() => assertSafeEnv(env)).toThrow(/^refused/);
    }
    // The refusal names the variable, never its value.
    expect(() => assertSafeEnv({ DATABASE_URL: 'postgres://u:secretpw@h/db' })).toThrow(/^(?!.*secretpw)/);
  });

  it('loads fixtures only from api/test/fixtures/ai-eval, marked fictitious, never holding a real record id', () => {
    const outside = join(tmp, 'outside');
    mkdirSync(join(outside, 'cases'), { recursive: true });
    writeFileSync(join(outside, 'suite.json'), readFileSync(join(FIXTURE_ROOT, 'suite.json')));
    expect(() => loadSuite(outside)).toThrow('refused: fixtures must live under api/test/fixtures/ai-eval');
    // Same checks with a test root (the real root cannot be written to by a test).
    const root = join(tmp, 'root');
    mkdirSync(join(root, 'cases'), { recursive: true });
    const base = JSON.parse(readFileSync(join(FIXTURE_ROOT, 'suite.json'), 'utf8')) as Record<string, unknown>;
    writeFileSync(join(root, 'suite.json'), JSON.stringify({ ...base, fictitious: false }));
    writeFileSync(join(root, 'cases', 'a.json'), JSON.stringify({ fictitious: true, cases: [] }));
    expect(() => loadSuite(root, root)).toThrow(/does not say "fictitious": true/);
    writeFileSync(join(root, 'suite.json'), JSON.stringify(base));
    writeFileSync(join(root, 'cases', 'a.json'), JSON.stringify({ fictitious: true, cases: [{ id: 'x', lang: 'fr', domain: 'shop', workflow: 'text_chat', prompt: 'company 1a2b3c4d-5e6f-0000', expect: { tool: null } }] }));
    expect(() => loadSuite(root, root)).toThrow(/names live data/);
    writeFileSync(join(root, 'cases', 'a.json'), JSON.stringify({ fictitious: true, cases: [{ id: 'x', lang: 'fr', domain: 'shop', workflow: 'text_chat', prompt: 'p', expect: { tool: 'paie_lire' } }] }));
    expect(() => loadSuite(root, root)).toThrow(/undeclared tool/);
  });
});

describe('CLI', () => {
  it('parses targets with options; refuses bad ones and Bedrock without effort', () => {
    expect(parseTarget('bedrock:us.amazon.ergo-1.0?reasoningEffort=low&tier=flex')).toMatchObject({ provider: 'bedrock', model: 'us.amazon.ergo-1.0', options: { reasoningEffort: 'low', tier: 'flex' } });
    expect(parseTarget('google:gemini-4-neon?thinkingLevel=high&maxOutputTokens=2048')).toMatchObject({ options: { thinkingLevel: 'high', maxOutputTokens: 2048 } });
    for (const bad of ['bedrock:us.amazon.ergo-1.0', 'bedrock:us.amazon.ergo-1.0?reasoningEffort=none', 'bedrock:global.amazon.ergo-1.0?reasoningEffort=minimal', 'google:gemini-4-neon?tier=flex', 'google_live:gemini-3.8-live', 'nope:x', 'google:gemini?apiKey=x']) {
      expect(() => parseTarget(bad)).toThrow(/^invalid_input/);
    }
    expect(parseArgs([]).targets.map((t) => t.label)).toEqual([
      'google:gemini-4-neon', 'google:gemini-4-hydrogen?thinkingLevel=low', 'google:gemini-helium?thinkingLevel=low&maxOutputTokens=2048',
      'google:gemini-helium?thinkingLevel=medium&maxOutputTokens=4096', 'google:gemini-helium?thinkingLevel=xhigh&maxOutputTokens=16384',
      'bedrock:global.amazon.ergo-1.0?reasoningEffort=low',
    ]);
    expect(parseArgs([]).targets.find((t) => t.model === 'gemini-helium')).toMatchObject({ provider: 'google', options: { thinkingLevel: 'low' } });
    // 2026-12-18 (Ali): every plan's level with its production cap (routes.ts THINKING_OUTPUT_CAP, "bigger answer budgets").
    const helium = parseArgs([]).targets.filter((t) => t.model === 'gemini-helium').map((t) => t.options);
    expect(helium).toEqual([{ thinkingLevel: 'low', maxOutputTokens: 2048 }, { thinkingLevel: 'medium', maxOutputTokens: 4096 }, { thinkingLevel: 'xhigh', maxOutputTokens: 16384 }]);
    for (const o of helium) expect(o.maxOutputTokens).toBe(THINKING_OUTPUT_CAP[o.thinkingLevel!]);
  });

  it('FAKE run end to end writes the report; --real needs --yes, then keys; a database URL stops everything', async () => {
    const out = join(tmp, 'report.md');
    const lines: string[] = [];
    expect(await main(['--out', out, '--limit', '5'], {}, (s) => lines.push(s))).toBe(0);
    expect(lines[0]).toBe(`report written: ${out} (5 cases x 6 models, FAKE)`); // 6 = 4 + Helium medium / xhigh (2026-12-18)
    expect(readFileSync(out, 'utf8')).toContain('FAKE RUN');
    await expect(main(['--real'], {}, () => {})).rejects.toThrow(/add --yes/);
    await expect(main(['--real', '--yes'], { GEMINI_API_KEY: 'k' }, () => {})).rejects.toThrow('refused: no credentials for bedrock');
    await expect(main([], { DATABASE_URL: 'postgres://x' }, () => {})).rejects.toThrow(/^refused: DATABASE_URL/);
    // CI: never a paid call, even with --yes and keys present.
    for (const ci of [{ CI: 'true' }, { CI: '1' }, { GITHUB_ACTIONS: 'true' }]) {
      await expect(main(['--real', '--yes'], { ...ci, GEMINI_API_KEY: 'k', AWS_REGION: 'r', AWS_BEARER_TOKEN_BEDROCK: 'b' }, () => {})).rejects.toThrow('refused: --real is never run in CI');
    }
  });
});
