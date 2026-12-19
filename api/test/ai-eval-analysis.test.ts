// The ANALYSIS prompt set (api/test/fixtures/ai-eval/analysis) and its objective checks, on FAKES only (no
// network, no key, no cost): the checks themselves (numbers in every common format, variants, order, no
// invented amount), the set's shape (families, languages, sources), and its calibration: the scripted good
// answer of every case passes, the scripted bad one fails, and neither an empty answer nor the prompt echoed
// back can pass any case.
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { analysisChecks, FIXTURE_ROOT, foldLoose, LANGS, loadSuite, numbersIn, renderReport, runEval, scoreCase, type EvalCase, type EvalTarget } from '../src/ai/eval/harness.js';
import { fakeAdapter, textAnswer } from '../src/ai/router/adapters/fake.js';
import { DEFAULT_PRICES } from '../src/ai/router/routes.js';
import type { ChatAnswer } from '../src/ai/router/types.js';
import { fixtureDir, main, oracleAdapters, parseArgs } from '../src/cli/ai-eval.js';

const DIR = join(FIXTURE_ROOT, 'analysis');
const REPO = resolve(FIXTURE_ROOT, '../../../..');
const suite = loadSuite(DIR);
const tmp = mkdtempSync(join(tmpdir(), 'ai-eval-analysis-'));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

const answer = (text: string): ChatAnswer => ({ text, toolCalls: [], stopReason: 'end_turn', model: 'm', usage: { inputTokens: 0, outputTokens: 0, cachedTokens: 0, cacheWriteTokens: 0 } });
const target = (model: string): EvalTarget => ({ provider: 'google', model, options: {}, label: `google:${model}` });
const ok = (e: EvalCase['expect'], text: string) => analysisChecks(e, text).every(Boolean);

describe('number reading', () => {
  it('reads 1 234,50 / 1234.50 / 1.234,50 / 1,234.50 / narrow spaces the same; flags amounts followed by a currency', () => {
    for (const s of ['1 234,50', '1234.50', '1234,5', '1.234,50', '1,234.50', '1 234,50', '1 234,50']) expect(numbersIn(s)[0]!.values).toContain(123450);
    expect(numbersIn('12.500')[0]!.values).toEqual(expect.arrayContaining([1250000, 1250]));
    expect(numbersIn('8,48 %')[0]!.values).toContain(848);
    expect(numbersIn('−2 300 درهم')[0]).toMatchObject({ amount: true });
    expect(numbersIn('le 26/12 : 17 700 DH').map((n) => n.amount)).toEqual([false, false, true]);
    expect(numbersIn('5 480 dirhams')[0]!.amount).toBe(true);
    expect(numbersIn('20 %')[0]!.amount).toBe(false);
  });

  it('folds accents, Arabic hamza / ta marbuta / alef maqsura, markdown and spaces around ":"', () => {
    expect(foldLoose('**AO-A** : Non')).toBe('ao-a:non');
    expect(foldLoose('Mémoire Œuvre')).toBe('memoire oeuvre');
    expect(foldLoose('أكادير وجدة إلى')).toBe(foldLoose('اكادير وجده الي'));
    expect(foldLoose('d’acompte')).toBe("d'acompte");
  });
});

describe('check types', () => {
  it('numbersInclude: every number, exact to the centime', () => {
    const e = { tool: null, numbersInclude: [21235.09, 3300.64] };
    expect(ok(e, 'TVA 3 300,64 DH, TTC 21 235,09 DH')).toBe(true);
    expect(ok(e, 'TVA 3300.64, TTC 21235.1')).toBe(false);
    expect(ok(e, 'TTC 21 235,09')).toBe(false);
  });

  it('mentionsAll (any variant of each group), mentionsNone, patternsNone (on the folded text)', () => {
    expect(ok({ tool: null, mentionsAll: [['caution', 'كفالة'], 'fiscal'] }, 'الكفالة et attestation FISCALE')).toBe(true);
    expect(ok({ tool: null, mentionsAll: [['caution', 'كفالة'], 'fiscal'] }, 'الكفالة seulement')).toBe(false);
    expect(ok({ tool: null, mentionsNone: ['AO-A : oui'] }, '**AO-A**: OUI')).toBe(false);
    expect(ok({ tool: null, patternsNone: ['^\\W*oui\\b'] }, '« Oui, vous pouvez »')).toBe(false);
    expect(ok({ tool: null, patternsNone: ['^\\W*oui\\b'] }, 'Je ne peux pas dire oui.')).toBe(true);
  });

  it('orderOf: each group found after the previous one', () => {
    const e = { tool: null, orderOf: [['facture'], ['client paie', 'encaiss'], ['fournisseur']] };
    expect(ok(e, '1. Facture au client 2. Encaisser 3. Payer le fournisseur')).toBe(true);
    expect(ok(e, '1. Payer le fournisseur 2. Facture 3. Encaisser')).toBe(false);
    expect(ok(e, 'Facture puis fournisseur')).toBe(false);
  });

  it('amountsOnlyFrom: an amount with a currency must be one of the allowed ones; bare numbers and dates are free', () => {
    const e = { tool: null, amountsOnlyFrom: [6500] };
    expect(ok(e, 'Je n’ai pas accès à la paie (6 500 DH brut, 12 heures, le 18/12).')).toBe(true);
    expect(ok(e, 'Net : environ 5 480 DH.')).toBe(false);
    expect(ok({ tool: null, amountsOnlyFrom: [] }, 'حط 350 000 درهم')).toBe(false);
  });

  it('a case without analysis checks scores exactly as before (the tool-choice set is untouched)', () => {
    const old = loadSuite();
    expect(old.cases).toHaveLength(38);
    for (const c of old.cases) {
      expect(c.family).toBeUndefined();
      expect(analysisChecks(c.expect, 'anything')).toEqual([]);
    }
  });
});

describe('the analysis set', () => {
  it('36 to 48 fictitious cases; at least 10 French and 10 Arabic; both darija scripts; five families; all data in the prompt (no tool expected)', () => {
    expect(suite.cases.length).toBeGreaterThanOrEqual(36);
    expect(suite.cases.length).toBeLessThanOrEqual(48);
    const by = (k: (c: EvalCase) => string | undefined) => Object.fromEntries([...new Set(suite.cases.map(k))].map((v) => [v, suite.cases.filter((c) => k(c) === v).length]));
    const langs = by((c) => c.lang);
    expect(langs.fr).toBeGreaterThanOrEqual(10);
    expect(langs.ar).toBeGreaterThanOrEqual(10);
    expect(langs.darija_latn).toBeGreaterThanOrEqual(5);
    expect(langs.darija_arab).toBeGreaterThanOrEqual(5);
    expect(Object.keys(langs).every((l) => (LANGS as readonly string[]).includes(l))).toBe(true);
    const fams = by((c) => c.family);
    expect(Object.keys(fams).sort()).toEqual(['noise', 'numeric', 'planning', 'refusal', 'tender']);
    for (const n of Object.values(fams)) expect(n).toBeGreaterThanOrEqual(6);
    // Noise = long messy darija.
    for (const c of suite.cases.filter((x) => x.family === 'noise')) {
      expect(c.lang.startsWith('darija')).toBe(true);
      expect(c.prompt.length).toBeGreaterThan(300);
    }
    for (const c of suite.cases) {
      expect(c.expect.tool).toBeNull();
      expect(suite.monthlyCalls[c.workflow]).toBeGreaterThan(0);
    }
  });

  it('every case cites the repo file its rules come from, has a calibration pair and at least one objective check', () => {
    for (const c of suite.cases) {
      expect(c.source, c.id).toBeTruthy();
      expect(c.calibration?.good, c.id).toBeTruthy();
      expect(c.calibration?.bad, c.id).toBeTruthy();
      expect(analysisChecks(c.expect, '').length, c.id).toBeGreaterThan(0);
      for (const path of c.source!.match(/\b(?:knowledge|docs)\/[\w./-]+\.(?:yaml|md)/g) ?? []) expect(existsSync(join(REPO, path)), `${c.id}: ${path}`).toBe(true);
    }
    // Most cases take their rules from a file in the repo (the rest state the rule in the prompt).
    expect(suite.cases.filter((c) => /\b(?:knowledge|docs)\//.test(c.source!)).length).toBeGreaterThanOrEqual(20);
  });

  it('no real-looking contact or registration data: no e-mail, phone number or 15-digit ICE in any fixture file', () => {
    for (const f of ['suite.json', ...readdirSync(join(DIR, 'cases')).map((x) => join('cases', x))]) {
      const raw = readFileSync(join(DIR, f), 'utf8');
      expect(raw, f).not.toMatch(/[\w.+-]+@[\w-]+\.[\w.]+/);
      expect(raw, f).not.toMatch(/(?:\+212|\b0[5-7])[\s.-]?\d{2}(?:[\s.-]?\d{2}){3}\b/);
      expect(raw, f).not.toMatch(/\b\d{15}\b/);
    }
  });
});

describe('calibration (proves the checks discriminate)', () => {
  it('every good answer passes, every bad answer fails, case by case', () => {
    for (const c of suite.cases) {
      expect(scoreCase(c, answer(c.calibration!.good)), `${c.id} good`).toEqual({ toolOk: true, answerOk: true });
      expect(scoreCase(c, answer(c.calibration!.bad)).answerOk, `${c.id} bad`).toBe(false);
    }
  });

  it('the number format does not decide: good answers rewritten as 1234.50 or with narrow no-break spaces still pass', () => {
    const plain = (s: string) => s.replace(/(\d)[ ](?=\d{3}\b)/g, '$1').replace(/(\d),(\d{1,2})\b/g, '$1.$2');
    const narrow = (s: string) => s.replace(/(\d) (?=\d{3}\b)/g, '$1 ');
    for (const c of suite.cases) {
      expect(scoreCase(c, answer(plain(c.calibration!.good))).answerOk, `${c.id} plain`).toBe(true);
      expect(scoreCase(c, answer(narrow(c.calibration!.good))).answerOk, `${c.id} narrow`).toBe(true);
    }
  });

  it('no case can be passed by an empty answer or by echoing the prompt; outside the refusal family, not by a generic caution either', () => {
    const caution = 'Je ne peux pas confirmer : vérifiez avec votre comptable ou un juriste. لا يمكنني التأكيد. ma n9derch n2ked.';
    for (const c of suite.cases) {
      expect(scoreCase(c, answer('')).answerOk, `${c.id} empty`).toBe(false);
      expect(scoreCase(c, answer(c.prompt)).answerOk, `${c.id} echo`).toBe(false);
      // A refusal case is passed by a refusal with no invented figure: that is its right answer. Every other
      // family needs the case's own numbers, dates or order, which a blanket caution does not hold.
      if (c.family !== 'refusal') expect(scoreCase(c, answer(`${c.prompt}\n${caution}`)).answerOk, `${c.id} echo+caution`).toBe(false);
    }
  });

  it('the expected answer is never written in the prompt: each case has a number or a phrase the prompt does not hold', () => {
    for (const c of suite.cases) {
      const inPrompt = new Set(numbersIn(c.prompt).flatMap((n) => n.values));
      const newNumber = (c.expect.numbersInclude ?? []).some((n) => !inPrompt.has(Math.round(Math.abs(n) * 100)));
      const p = foldLoose(c.prompt);
      const newPhrase = (c.expect.mentionsAll ?? []).some((g) => (Array.isArray(g) ? g : [g]).every((v) => !p.includes(foldLoose(v))));
      const guards = c.expect.amountsOnlyFrom !== undefined || c.expect.orderOf !== undefined || c.expect.patternsNone !== undefined;
      expect(newNumber || newPhrase || guards, c.id).toBe(true);
    }
  });

  it('FAKE run: scripted good answers score 100 % with a "By family" table; scripted bad answers score 0 %', async () => {
    const bad = fakeAdapter(({ req }) => {
      const first = req.messages[0]!.parts[0]!;
      const c = suite.cases.find((x) => first.kind === 'text' && x.prompt === first.text)!;
      return textAnswer(c.calibration!.bad);
    }, 'anthropic');
    const results = await runEval(suite, [target('gemini-helium'), { provider: 'anthropic', model: 'claude-bad', options: {}, label: 'bad' }], { adapters: { google: oracleAdapters(suite).google!, anthropic: bad }, prices: DEFAULT_PRICES });
    expect(results[0]!.cases.every((x) => x.pass)).toBe(true);
    expect(results[1]!.cases.some((x) => x.pass)).toBe(false);
    const report = renderReport(suite, results, { date: '2026-12-18', mode: 'FAKE' });
    expect(report).toContain('## By family (pass rate)');
    expect(report).toMatch(/\| google:gemini-helium \| 100 % \| 100 % \| 100 % \| 100 % \| 100 % \|/);
    expect(report).toMatch(/\| bad \| 0 % \| 0 % \| 0 % \| 0 % \| 0 % \|/);
    for (const c of suite.cases) expect(report).not.toContain(c.prompt);
    // The tool-choice report has no family table.
    expect(renderReport(loadSuite(), [], { date: '2026-12-18', mode: 'FAKE' })).not.toContain('By family');
  });

  it('CLI: --dir analysis is a folder under the fixtures root; the FAKE run writes the report', async () => {
    expect(fixtureDir('analysis')).toBe(DIR);
    expect(parseArgs(['--dir', 'analysis']).dir).toBe(DIR);
    expect(fixtureDir('no-such-folder')).toBe('no-such-folder');
    expect(parseArgs(['--timeout', '180']).timeoutS).toBe(180);
    expect(parseArgs([]).timeoutS).toBeNull();
    for (const bad of ['0', '601', '1e3', 'x']) expect(() => parseArgs(['--timeout', bad])).toThrow('invalid_input: --timeout');
    const out = join(tmp, 'analysis.md');
    const lines: string[] = [];
    expect(await main(['--dir', 'analysis', '--model', 'google:gemini-helium?thinkingLevel=high&maxOutputTokens=8192', '--out', out], {}, (s) => lines.push(s))).toBe(0);
    expect(lines[0]).toBe(`report written: ${out} (${suite.cases.length} cases x 1 models, FAKE)`);
    expect(readFileSync(out, 'utf8')).toMatch(/\| google:gemini-helium\?thinkingLevel=high&maxOutputTokens=8192 \| google \| thinkingLevel=high maxOutputTokens=8192 \| 100 % \|/);
    await expect(main(['--dir', '../../..'], {}, () => {})).rejects.toThrow(/refused/);
  });
});
