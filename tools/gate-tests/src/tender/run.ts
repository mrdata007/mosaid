/**
 * G-tender: which model reads Moroccan tender files (RC, CPS, BPU) well enough, and what one tender costs.
 *
 * npm run g-tender -- [--set <dir>] [--models a,b,c] [--max-pages 20] [--limit N]
 *                     [--make-labels] [--confirm-spend] [--max-usd 10]
 *
 * The set comes from --set, else env MOSAID_TENDER_SET, else C:\dev\erp-data\a-deposer\6-marches-publics.
 * Layout: <set>/<one folder per tender>/ with files named RC / CPS / BPU (pdf, png, jpg), and <set>/labels.csv.
 * Files are only read in place, pages are shrunk in memory; nothing is copied or written into the repo.
 *
 * Without --confirm-spend: prints the estimate per model and exits 0. No API client is created.
 * --make-labels writes an empty labels.csv template into the set (never overwrites).
 * With --confirm-spend: needs ANTHROPIC_API_KEY. Runs the ladder Haiku -> Sonnet -> Opus, one call per file
 * (first --max-pages pages as images, one strict JSON answer), stops at the first model that passes, never lets
 * the worst case of the next call go over --max-usd, and writes out/g-tender-report-<time>.md and .json
 * (scores, tokens, cost; no file content).
 */
import { existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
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
  PRICES,
  targetSize,
  worstCaseCallUSD,
} from '../doc/cost.js';
import { DEFAULT_PYTHON } from '../doc/reader.js';
import {
  DEFAULT_TENDER_SET,
  discoverTenders,
  readLabels,
  writeTemplate,
  type Kind,
  type TenderFile,
  type TenderLabel,
} from './labels.js';
import { pythonPdfTool, type PageSize, type PdfTool } from './pdf.js';
import { readKind } from './reader.js';
import { renderReport, verdictOf, type ModelResult, type TenderRow } from './report.js';
import { scoreTender, summarize, type Results } from './score.js';

export interface RunDeps {
  createClient: () => Anthropic;
  /** Default: PyMuPDF through MOSAID_PYTHON (or the set's venv). */
  pdf?: PdfTool;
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

/** One file to read: one API call per model. */
interface Unit {
  kind: Kind;
  file: TenderFile;
  /** Sizes of the pages sent (first `maxPages`), already at target size. */
  sent: PageSize[];
  total: number;
}
interface TenderPlan {
  label: TenderLabel;
  units: Unit[];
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
      'make-labels': { type: 'boolean', default: false },
      'confirm-spend': { type: 'boolean', default: false },
    },
  });
  const setDir = values.set ?? deps.env.MOSAID_TENDER_SET ?? DEFAULT_TENDER_SET;
  const models = values.models === undefined ? [...LADDER] : values.models.split(',').map((m) => m.trim());
  for (const m of models) {
    if (PRICES[m] === undefined) throw new Error(`Unknown model "${m}". Known: ${Object.keys(PRICES).join(', ')}`);
  }
  const maxPages = positiveInt('max-pages', values['max-pages'])!;
  const limit = positiveInt('limit', values.limit);
  const maxUsd = Number(values['max-usd']);
  if (!Number.isFinite(maxUsd) || maxUsd <= 0) throw new Error(`--max-usd must be a number > 0, got "${values['max-usd']}"`);

  if (!existsSync(setDir)) {
    deps.log(`No files yet: folder ${setDir} does not exist. Put one folder per tender there (RC, CPS, BPU files) and set MOSAID_TENDER_SET if it lives elsewhere.`);
    return 0;
  }
  const { tenders, problems } = discoverTenders(setDir);
  if (tenders.length === 0) {
    const n = readdirSync(setDir).length;
    deps.log(`No files yet in ${setDir}${n === 0 ? ' (folder is empty)' : ' (no tender folder with an RC, CPS or BPU file)'}.`);
    for (const p of problems) deps.log(`  - ${p}`);
    deps.log('Put one folder per tender there, with files named RC / CPS / BPU (pdf or images), then run again. See src/tender/README.md.');
    return 0;
  }

  if (values['make-labels']) {
    const p = writeTemplate(
      setDir,
      tenders.map((t) => t.name),
    );
    deps.log(`Wrote empty labels template: ${p} (${tenders.length} tender rows). Fill the expected values; see src/tender/README.md.`);
    return 0;
  }

  deps.log(`Set: ${setDir}`);
  deps.log(`Tender folders with files: ${tenders.length}`);
  const dataProblems = [...problems];

  // Labels: only labelled tenders are read (paying to read a tender we cannot score is wasted).
  let labels: TenderLabel[] = [];
  if (existsSync(join(setDir, 'labels.csv'))) labels = readLabels(setDir);
  else dataProblems.push('labels.csv is missing: run with --make-labels, fill it, then --confirm-spend (estimate below assumes every tender is labelled)');
  const hasLabels = labels.length > 0;
  const byName = new Map(labels.map((l) => [l.tender, l]));
  for (const l of labels) if (!tenders.some((t) => t.name === l.tender)) dataProblems.push(`labels row ${l.row}: no folder with that tender name (ignored)`);

  const pdf = deps.pdf ?? pythonPdfTool(deps.env.MOSAID_PYTHON ?? DEFAULT_PYTHON);
  const plans: TenderPlan[] = [];
  const capped: string[] = [];
  let ri = 0;
  for (const t of tenders) {
    ri++;
    const label = byName.get(t.name);
    if (hasLabels && label === undefined) {
      dataProblems.push(`tender folder #${ri} has no row in labels.csv (excluded)`);
      continue;
    }
    const units: Unit[] = [];
    for (const f of t.files) {
      let sizes: PageSize[];
      try {
        sizes = pdf.pageSizes(f.path);
      } catch (e) {
        dataProblems.push(`tender folder #${ri}, ${f.kind}: cannot open (${e instanceof Error ? e.message : String(e)})`);
        continue;
      }
      if (sizes.length === 0) {
        dataProblems.push(`tender folder #${ri}, ${f.kind}: no pages`);
        continue;
      }
      if (sizes.length > maxPages) capped.push(`tender row ${label?.row ?? `#${ri}`} ${f.kind} (${sizes.length} pages)`);
      units.push({ kind: f.kind, file: f, sent: sizes.slice(0, maxPages).map((s) => targetSize(s.width, s.height)), total: sizes.length });
    }
    if (units.length === 0) continue;
    plans.push({
      label: label ?? { row: ri + 1, tender: t.name, deadline_date: null, deadline_time: null, caution: null, estimation: null, qualification: null, visite: null, ouverture: null, penalty: null, payment_days: null, papers: null, price_lines: null, checkedByAli: false },
      units,
    });
  }
  const chosen = limit === undefined ? plans : plans.slice(0, limit);
  const docs = chosen.flatMap((p) => p.units.map((u) => ({ pages: u.sent })));
  const totalPages = chosen.reduce((s, p) => s + p.units.reduce((a, u) => a + u.total, 0), 0);

  deps.log(`Tenders to read: ${chosen.length}, files: ${docs.length}, pages in files: ${totalPages}, labelled: ${labels.length}, checked by Ali: ${labels.filter((l) => l.checkedByAli).length}`);
  if (capped.length > 0) deps.log(`Pages per call capped at ${maxPages} (only the first ${maxPages} pages are sent): ${capped.join(', ')}`);
  if (limit !== undefined) deps.log(`--limit ${limit}: only the first ${chosen.length} tenders (result will be INCOMPLETE)`);
  if (dataProblems.length > 0) {
    deps.log(`Data problems: ${dataProblems.length}`);
    for (const p of dataProblems) deps.log(`  - ${p}`);
  }

  deps.log('');
  deps.log('Estimate per model (all files, one call each):');
  const n = (x: number): string => x.toLocaleString('en-US');
  let ladderTotal = 0;
  for (const m of models) {
    const e = estimateModel(m, docs);
    ladderTotal += e.usd;
    deps.log(
      `  ${m}: ${e.pages} pages sent, ~${n(e.inputTokens)} input + ~${n(e.outputTokens)} output tokens, about ${formatUSD(e.usd)}` +
        ` (${formatUSD(chosen.length === 0 ? 0 : e.usd / chosen.length)} per tender)`,
    );
  }
  deps.log(`  Worst case, every model run: about ${formatUSD(ladderTotal)}. Budget cap --max-usd: ${formatUSD(maxUsd)}.`);
  deps.log(
    `  Image tokens are exact for the size sent (long edge <= 2576 px, <= 4784 tokens per page); text assumed ~${n(EST_PROMPT_TOKENS_PER_DOC)} in + ~${n(EST_OUTPUT_TOKENS_PER_DOC)} out per file.`,
  );

  if (!values['confirm-spend']) {
    deps.log('');
    deps.log('No API call made. To run: fill labels.csv (npm run g-tender -- --make-labels), set ANTHROPIC_API_KEY, then npm run g-tender -- --confirm-spend [--max-usd 10]');
    return 0;
  }
  if (!hasLabels) throw new Error('labels.csv is missing or empty: nothing to score. Run with --make-labels and fill it first. Nothing was sent.');
  if (chosen.length === 0) throw new Error('No readable tender file. Nothing was sent.');
  if (!deps.env.ANTHROPIC_API_KEY) throw new Error('ANTHROPIC_API_KEY is not set. Nothing was sent.');

  const client = deps.createClient();
  let spentBound = 0;
  const results: ModelResult[] = [];
  let winner: string | null = null;
  let stopReason = 'every model tried';

  ladder: for (const model of models) {
    deps.log('');
    deps.log(`== ${model} ==`);
    const rows: TenderRow[] = [];
    const cutShort: string[] = [];
    if (limit !== undefined) cutShort.push(`--limit ${limit}`);
    for (const [i, plan] of chosen.entries()) {
      const worstOf = (u: Unit): number => worstCaseCallUSD(model, estimateDoc(u.sent));
      const tenderWorst = plan.units.reduce((s, u) => s + worstOf(u), 0);
      if (spentBound + tenderWorst > maxUsd) {
        cutShort.push(`budget: next tender could pass --max-usd ${formatUSD(maxUsd)} (spent up to ${formatUSD(spentBound)})`);
        break;
      }
      const res: Results = {};
      const errors: string[] = [];
      let inTok = 0;
      let outTok = 0;
      let cost = 0;
      for (const u of plan.units) {
        const loads = u.sent.map((s, idx) => () => pdf.render(u.file.path, idx, s.width, s.height));
        const r = await readKind(client, model, u.kind, loads);
        const billed = r.inputTokens + r.outputTokens > 0;
        const c = callCostUSD(model, r.inputTokens, r.outputTokens);
        spentBound += billed || r.ok ? c : r.reason === 'image_error' ? 0 : worstOf(u);
        inTok += r.inputTokens;
        outTok += r.outputTokens;
        cost += c;
        const infra = !r.ok && (r.reason === 'api_error' || r.reason === 'image_error');
        // A refusal or broken answer is the model's failure (scored wrong). An API / image error is not scored.
        (res as Record<Kind, unknown>)[u.kind] = r.ok ? r.answer : infra ? 'unread' : null;
        if (!r.ok) {
          errors.push(`${u.kind}:${r.reason}`);
          if (infra) deps.error?.(`row ${plan.label.row} ${u.kind}: ${r.detail}`);
        }
      }
      rows.push({
        row: plan.label.row,
        checked: plan.label.checkedByAli,
        kinds: plan.units.map((u) => u.kind).join('+'),
        pagesSent: plan.units.reduce((s, u) => s + u.sent.length, 0),
        pagesTotal: plan.units.reduce((s, u) => s + u.total, 0),
        score: scoreTender(plan.label, res),
        inputTokens: inTok,
        outputTokens: outTok,
        costUSD: cost,
        errors,
      });
      deps.log(`[${i + 1}/${chosen.length}] row ${plan.label.row}: ${errors.length === 0 ? 'ok' : errors.join(', ')} (${formatUSD(cost)})`);
    }

    const all = summarize(rows.map((r) => r.score));
    const checked = summarize(rows.filter((r) => r.checked).map((r) => r.score));
    const { verdict, why } = verdictOf(all, rows, cutShort);
    const mr: ModelResult = {
      model,
      verdict,
      incompleteWhy: why,
      all,
      checked,
      tenders: rows,
      inputTokens: rows.reduce((s, r) => s + r.inputTokens, 0),
      outputTokens: rows.reduce((s, r) => s + r.outputTokens, 0),
      costUSD: rows.reduce((s, r) => s + r.costUSD, 0),
      pagesSent: rows.reduce((s, r) => s + r.pagesSent, 0),
    };
    results.push(mr);
    deps.log(`${model}: ${verdict}, cost ${formatUSD(mr.costUSD)}${why.length > 0 ? ` (${why.join('; ')})` : ''}`);
    switch (verdict) {
      case 'PASS':
        winner = model;
        stopReason = 'passed';
        break ladder;
      case 'INCOMPLETE':
        stopReason = `${model} incomplete: ${why.join('; ')}`;
        break ladder;
      case 'FAIL':
        break;
    }
  }

  const stamp = (deps.now ?? (() => new Date()))().toISOString().replace(/[:.]/g, '-');
  mkdirSync(deps.outDir, { recursive: true });
  const mdPath = join(deps.outDir, `g-tender-report-${stamp}.md`);
  const jsonPath = join(deps.outDir, `g-tender-report-${stamp}.json`);
  writeFileSync(mdPath, renderReport(results, winner, stopReason));
  writeFileSync(jsonPath, JSON.stringify({ winner, stopReason, maxPages, results }, null, 2));
  deps.log('');
  deps.log(winner === null ? `No model passed (${stopReason}).` : `Cheapest model that passes: ${winner}`);
  deps.log(`Total cost: ${formatUSD(results.reduce((s, r) => s + r.costUSD, 0))}`);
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
