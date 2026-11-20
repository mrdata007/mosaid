/**
 * G-doc: which model reads Moroccan supplier documents well enough, and what one document costs.
 *
 * npm run g-doc -- [--set <dir>] [--models a,b,c] [--max-pages 20] [--limit N]
 *                  [--confirm-spend] [--max-usd 10] [--compare <earlier report .json>[,<another>]]
 *
 * --models gemini: Gemini 4 Neon (Interactions API, plain fetch), needs GEMINI_API_KEY.
 * --models mistral: the Mistral ladder (Small 4 -> Large 4) on the EU endpoint, needs MISTRAL_API_KEY.
 * --cascade: option A, Sonnet reads all, Opus re-reads only what the fixed rule in cascade.ts flags (see cascade-run.ts).
 * --compare: puts an earlier run's models in a side-by-side table in the report (scores re-used, nothing re-run).
 *
 * The set comes from --set, else env MOSAID_DOC_SET, else C:\dev\erp-data\training\real_moroccan_docs.
 * Only <set>/pages/*.png and <set>/labels.csv are read; originals/ is never opened.
 *
 * Without --confirm-spend: prints the estimate per model and exits 0. No API client is created.
 * With it: needs ANTHROPIC_API_KEY. Runs the ladder Haiku -> Sonnet -> Opus, one call per document
 * (its pages as images, one strict JSON answer), stops at the first model that passes, never lets the
 * worst case of the next call go over --max-usd, and writes out/g-doc-report-<time>.md and .json
 * (scores, tokens, cost; no document content).
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import Anthropic from '@anthropic-ai/sdk';
import {
  callCostUSD,
  estimateDoc,
  estimateModel,
  EST_OUTPUT_TOKENS_PER_DOC,
  EST_PROMPT_TOKENS_PER_DOC,
  formatUSD,
  LADDER,
  MISTRAL_LADDER,
  PRICES,
  providerOf,
  targetSize,
  worstCaseCallUSD,
} from './cost.js';
import { DEFAULT_DOC_SET, loadDocSet, pagesDir, type DocWithPages } from './labels.js';
import { DEFAULT_PYTHON, pillowLoader, readDoc, type LoadImage } from './reader.js';
import { cascadeEstimate, FIRST, runCascade, SECOND } from './cascade-run.js';
import { readDocGemini } from './gemini.js';
import { readDocMistral, type FetchFn } from './mistral.js';
import { renderReport, totalSpent, verdictOf, type DocRow, type ModelResult } from './report.js';
import { scoreDoc, summarize } from './score.js';

export interface RunDeps {
  /** Called only after --confirm-spend and the key check, and only when a Claude model is in the run. */
  createClient: () => Anthropic;
  /** Mistral HTTP calls. Default: global fetch. */
  fetch?: FetchFn;
  /** Default: Pillow through MOSAID_PYTHON (or the set's venv). */
  loadImage?: LoadImage;
  env: Record<string, string | undefined>;
  log: (line: string) => void;
  error?: (line: string) => void;
  outDir: string;
  now?: () => Date;
}

const defaultDeps: RunDeps = {
  createClient: () => new Anthropic(),
  env: process.env,
  log: (s) => console.log(s),
  error: (s) => console.error(s),
  outDir: 'out',
};

export async function main(argv: string[], deps: RunDeps = defaultDeps): Promise<number> {
  const fail = deps.error ?? ((s: string) => console.error(s));
  try {
    return await run(argv, deps);
  } catch (err) {
    fail(err instanceof Error ? err.message : String(err));
    return 1;
  }
}

function positiveInt(name: string, v: string | undefined): number | undefined {
  if (v === undefined) return undefined;
  const n = Number(v);
  if (!Number.isInteger(n) || n < 1) throw new Error(`--${name} must be a whole number >= 1, got "${v}"`);
  return n;
}

async function run(argv: string[], deps: RunDeps): Promise<number> {
  const { values } = parseArgs({
    args: argv,
    options: {
      set: { type: 'string' },
      models: { type: 'string' },
      'max-pages': { type: 'string', default: '20' },
      limit: { type: 'string' },
      'max-usd': { type: 'string', default: '10' },
      'confirm-spend': { type: 'boolean', default: false },
      compare: { type: 'string' },
      cascade: { type: 'boolean', default: false },
    },
  });
  const setDir = values.set ?? deps.env.MOSAID_DOC_SET ?? DEFAULT_DOC_SET;
  const cascade = values.cascade === true;
  if (cascade && values.models !== undefined) throw new Error('--cascade picks its own models; drop --models');
  const models = cascade
    ? [FIRST, SECOND]
    : values.models === undefined
      ? [...LADDER]
      : values.models === 'mistral'
        ? [...MISTRAL_LADDER]
        : values.models === 'gemini'
          ? ['gemini-4-neon']
        : values.models.split(',').map((m) => m.trim());
  for (const m of models) {
    if (PRICES[m] === undefined) throw new Error(`Unknown model "${m}". Known: ${Object.keys(PRICES).join(', ')}`);
  }
  // 20 pages max per call: keeps every request at <= 20 images and Haiku under its 100k-token price tier.
  const maxPages = positiveInt('max-pages', values['max-pages'])!;
  const limit = positiveInt('limit', values.limit);
  const maxUsd = Number(values['max-usd']);
  if (!Number.isFinite(maxUsd) || maxUsd <= 0) throw new Error(`--max-usd must be a number > 0, got "${values['max-usd']}"`);
  const earlier: ModelResult[] = (values.compare ?? '')
    .split(',')
    .filter((p) => p.trim() !== '')
    .flatMap((p) => (JSON.parse(readFileSync(p.trim(), 'utf8')) as { results: ModelResult[] }).results);
  const usesClaude = models.some((m) => providerOf(m) === 'anthropic');
  const usesMistral = models.some((m) => providerOf(m) === 'mistral');
  const usesGemini = models.some((m) => providerOf(m) === 'gemini');

  const loaded = loadDocSet(setDir);
  let docs: DocWithPages[] = loaded.docs.map((d) => ({ label: d.label, pages: d.pages.slice(0, maxPages) }));
  if (limit !== undefined) docs = docs.slice(0, limit);
  const totalPages = loaded.docs.reduce((s, d) => s + d.pages.length, 0);
  const cut = loaded.docs.filter((d) => d.pages.length > maxPages);

  deps.log(`Set: ${setDir} (pages/ + labels.csv only)`);
  deps.log(`Documents: ${loaded.docs.length}, pages: ${totalPages}, checked by Ali: ${loaded.docs.filter((d) => d.label.checkedByAli).length}`);
  if (cut.length > 0) {
    deps.log(`Pages per call capped at ${maxPages}: ${cut.map((d) => `row ${d.label.row} (${d.pages.length} pages)`).join(', ')}`);
  }
  if (limit !== undefined) deps.log(`--limit ${limit}: only the first ${docs.length} documents (result will be INCOMPLETE)`);
  if (loaded.problems.length > 0) {
    deps.log(`Data problems: ${loaded.problems.length}`);
    for (const p of loaded.problems) deps.log(`  - ${p}`);
  }

  deps.log('');
  deps.log('Estimate per model (all documents, one call each):');
  const n = (x: number): string => x.toLocaleString('en-US');
  let ladderTotal = 0;
  for (const m of models) {
    const e = estimateModel(m, docs);
    ladderTotal += e.usd;
    deps.log(
      `  ${m}: ${e.pages} pages, ~${n(e.inputTokens)} input + ~${n(e.outputTokens)} output tokens, about ${formatUSD(e.usd)}` +
        ` (${formatUSD(e.pages === 0 ? 0 : e.usd / e.pages)} per page)`,
    );
  }
  deps.log(`  Worst case, every model run: about ${formatUSD(ladderTotal)}. Budget cap --max-usd: ${formatUSD(maxUsd)}.`);
  deps.log(
    `  Image tokens are exact for the size sent (long edge <= 2576 px, <= 4784 tokens per page); text assumed ~${n(EST_PROMPT_TOKENS_PER_DOC)} in + ~${n(EST_OUTPUT_TOKENS_PER_DOC)} out per document.`,
  );
  if (cascade) {
    const c = cascadeEstimate(docs);
    deps.log(`  --cascade: step 1 ${FIRST} on all documents about ${formatUSD(c.first)}; step 2 ${SECOND} only on flagged documents,`);
    deps.log(`  between $0 and ${formatUSD(c.secondAll)} (all flagged). Step 2 starts only if its own estimate fits under --max-usd.`);
  }
  if (usesGemini) {
    deps.log('  Gemini: 258 tokens per 768 px tile; output includes thinking (level high, ~4,000 tokens assumed); no EU-only endpoint.');
  }
  if (usesMistral) {
    deps.log('  Mistral: EU endpoint, prices x1.1; image tokens are an upper bound (16 px patches), the API returns the real count.');
  }

  if (!values['confirm-spend']) {
    deps.log('');
    const keys = [usesClaude ? 'ANTHROPIC_API_KEY' : null, usesMistral ? 'MISTRAL_API_KEY' : null, usesGemini ? 'GEMINI_API_KEY' : null]
      .filter(Boolean)
      .join(' and ');
    deps.log(`No API call made. To run: set ${keys}, then npm run g-doc -- --confirm-spend [--max-usd 10]`);
    return 0;
  }
  if (usesClaude && !deps.env.ANTHROPIC_API_KEY) throw new Error('ANTHROPIC_API_KEY is not set. Nothing was sent.');
  const mistralKey = deps.env.MISTRAL_API_KEY;
  if (usesMistral && !mistralKey) throw new Error('MISTRAL_API_KEY is not set. Nothing was sent.');
  const geminiKey = deps.env.GEMINI_API_KEY;
  if (usesGemini && !geminiKey) throw new Error('GEMINI_API_KEY is not set. Nothing was sent.');

  const client = usesClaude ? deps.createClient() : null;
  const fetchFn: FetchFn = deps.fetch ?? (fetch as unknown as FetchFn);
  const loadImage = deps.loadImage ?? pillowLoader(deps.env.MOSAID_PYTHON ?? DEFAULT_PYTHON);
  const dir = pagesDir(setDir);
  /** Real cost when the API reports tokens, worst case otherwise: what the budget guard counts. */
  let spentBound = 0;
  const results: ModelResult[] = [];
  let winner: string | null = null;
  let stopReason = 'every model tried';

  if (cascade) {
    const out = await runCascade({ client: client!, docs, pagesDir: dir, loadImage, maxUsd, log: deps.log, error: deps.error ?? ((s: string) => console.error(s)) });
    results.push(...out.results);
    winner = out.winner;
    stopReason = out.stopReason;
  }

  ladder: for (const model of cascade ? [] : models) {
    deps.log('');
    deps.log(`== ${model} ==`);
    const rows: DocRow[] = [];
    const cutShort: string[] = [];
    let apiErrorsInARow = 0;
    if (limit !== undefined) cutShort.push(`--limit ${limit}`);
    for (const [i, d] of docs.entries()) {
      const est = estimateDoc(d.pages, model);
      const worst = worstCaseCallUSD(model, est);
      if (spentBound + worst > maxUsd) {
        cutShort.push(`budget: next call could pass --max-usd ${formatUSD(maxUsd)} (spent up to ${formatUSD(spentBound)})`);
        break;
      }
      const pages = d.pages.map((p) => ({ path: join(dir, p.name), ...targetSize(p.width, p.height) }));
      const r =
        providerOf(model) === 'mistral'
          ? await readDocMistral(fetchFn, mistralKey!, model, pages, loadImage)
          : providerOf(model) === 'gemini'
            ? await readDocGemini(fetchFn, geminiKey!, model, pages, loadImage)
          : await readDoc(client!, model, pages, loadImage);
      const billed = r.inputTokens + r.outputTokens > 0;
      const cost = callCostUSD(model, r.inputTokens, r.outputTokens);
      // A failure without token counts may still have been billed: count its worst case.
      spentBound += billed || r.ok ? cost : r.reason === 'image_error' ? 0 : worst;
      const infra = !r.ok && (r.reason === 'api_error' || r.reason === 'image_error');
      rows.push({
        row: d.label.row,
        pagesSent: d.pages.length,
        pagesTotal: d.label.pages,
        checked: d.label.checkedByAli,
        // A refusal or broken answer is the model's failure: scored as wrong. An API/image error is not scored.
        score: infra
          ? { type: null, ttc: null, ice: null, date: null, number: null }
          : scoreDoc(d.label, r.ok ? r.answer : null),
        inputTokens: r.inputTokens,
        outputTokens: r.outputTokens,
        costUSD: cost,
        ...(r.ok ? {} : { error: r.reason }),
      });
      deps.log(`[${i + 1}/${docs.length}] row ${d.label.row}: ${r.ok ? 'ok' : r.reason} (${formatUSD(cost)})`);
      if (infra) deps.error?.(`row ${d.label.row}: ${r.ok ? '' : r.detail}`);
      apiErrorsInARow = !r.ok && r.reason === 'api_error' ? apiErrorsInARow + 1 : 0;
      if (apiErrorsInARow >= 3) {
        cutShort.push('stopped after 3 API errors in a row');
        break;
      }
    }

    const all = summarize(rows.map((r) => r.score));
    const checked = summarize(rows.filter((r) => r.checked).map((r) => r.score));
    const { verdict, why } = verdictOf(all, rows, cutShort);
    const res: ModelResult = {
      model,
      verdict,
      incompleteWhy: why,
      all,
      checked,
      docs: rows,
      inputTokens: rows.reduce((s, r) => s + r.inputTokens, 0),
      outputTokens: rows.reduce((s, r) => s + r.outputTokens, 0),
      costUSD: rows.reduce((s, r) => s + r.costUSD, 0),
      pagesSent: rows.reduce((s, r) => s + r.pagesSent, 0),
    };
    results.push(res);
    deps.log(`${model}: ${verdict}, cost ${formatUSD(res.costUSD)}${why.length > 0 ? ` (${why.join('; ')})` : ''}`);
    switch (verdict) {
      case 'PASS':
        winner = model;
        stopReason = 'passed';
        break ladder;
      case 'INCOMPLETE':
        // Cannot decide on a cut run, so do not spend on the next model.
        stopReason = `${model} incomplete: ${why.join('; ')}`;
        break ladder;
      case 'FAIL':
        break;
    }
  }

  const stamp = (deps.now ?? (() => new Date()))().toISOString().replace(/[:.]/g, '-');
  mkdirSync(deps.outDir, { recursive: true });
  const mdPath = join(deps.outDir, `g-doc-report-${stamp}.md`);
  const jsonPath = join(deps.outDir, `g-doc-report-${stamp}.json`);
  writeFileSync(mdPath, renderReport(results, winner, stopReason, earlier));
  writeFileSync(jsonPath, JSON.stringify({ winner, stopReason, maxPages, results, compare: values.compare ?? null }, null, 2));
  deps.log('');
  deps.log(winner === null ? `No model passed (${stopReason}).` : `Cheapest model that passes: ${winner}`);
  deps.log(`Total cost: ${formatUSD(totalSpent(results))}`);
  deps.log(`Wrote ${mdPath}`);
  deps.log(`Wrote ${jsonPath}`);
  return 0;
}

const entry = process.argv[1];
if (entry !== undefined && import.meta.url === pathToFileURL(resolve(entry)).href) {
  main(process.argv.slice(2)).then((code) => {
    process.exitCode = code;
  });
}
