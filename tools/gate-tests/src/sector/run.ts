/**
 * sector-test: which model reads a sector's documents (construction first) well enough, and what they cost.
 *
 * npm run sector-test -- --sector btp [--set <dir>] [--models a,b,c] [--max-pages 20] [--limit N]
 *                        [--confirm-spend] [--max-usd 10]
 *
 * The set comes from --set, else env MOSAID_SECTOR_SET, else C:\dev\erp-data\a-deposer\sector-<sector>.
 * Layout: <set>/<document files> and <set>/truth.csv with columns file,doc_type,group,field_key,value
 * (one row per field; group = printed | handwritten; values written as printed on the document, amounts in dirhams).
 * Columns separated by "," or ";" (French Excel), read from the header line. In a "," file, a value containing a
 * comma (1 234,56) must be in double quotes; a row with the wrong number of columns stops the run, naming the row.
 * Every non-empty value must read under its field's kind (amount, percent, number, date, list, text), else the run
 * stops in the free estimate step, naming file, row, field and kind. "1.234" and "1,234.56" are ambiguous amounts.
 * TRUTH RULE: list every field that is printed on the document, one row each. A field with NO row means "not on the
 * document": if the model answers it, that counts as an invented value and the group fails. So a field that is on the
 * document but missing from truth.csv makes a correct reading look wrong. Absent from the document = no row.
 * Files are only read in place, pages are shrunk in memory; nothing is copied into the repo.
 *
 * Without --confirm-spend: validates truth.csv, prints the estimate and exits 0. No API client is created.
 * With --confirm-spend: needs ANTHROPIC_API_KEY. Per doc type, runs the ladder Haiku -> Sonnet -> Opus and stops at the
 * first model that passes (judged on the printed documents; on all of them if the type has none). Never lets the worst
 * case of the next call go over --max-usd. Writes out/sector-test-<sector>-<time>.md and .json (no document content),
 * with the pack version string (e.g. commun@1.2.0+btp@1.1.0): give that exact string to set-ai-switch --pack-version.
 * Exit code: 0 when the printed group is PASS (or has no documents), 1 when it is FAIL or INCOMPLETE or on any error.
 * The handwritten group gets its own verdict in the report and never changes the exit code.
 */
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import Anthropic from '@anthropic-ai/sdk';
import { EST_OUTPUT_TOKENS_PER_DOC, formatUSD, LADDER, PRICES, targetSize } from '../doc/cost.js';
import { estimateCallUSD, estimateUnit, promptTokens, usageCostUSD, worstCaseUSD } from './cost.js';
import { DEFAULT_PYTHON } from '../doc/reader.js';
import { pythonPdfTool, type PageSize, type PdfTool } from '../tender/pdf.js';
import { loadPacksFor, packVersionString } from '../../../../knowledge/src/load.js';
import { buildReadPrompt } from '../../../../knowledge/src/prompt.js';
import { SECTOR_CODES, type SectorCode } from '../../../../knowledge/src/schema.js';
import { passesPhase1, scoreDocument, summarizeDocs } from '../../../../knowledge/src/score.js';
import { readDoc } from './reader.js';
import { groupResults, isInfra, renderReport, reportJson, type Attempt, type DocRow, type TypeResult } from './report.js';
import { checkTruthValues, readTruth, type TruthDoc } from './truth.js';

export interface RunDeps {
  createClient: () => Anthropic;
  /** Default: PyMuPDF through MOSAID_PYTHON (or the set's venv). */
  pdf?: PdfTool;
  env: Record<string, string | undefined>;
  log: (line: string) => void;
  error?: (line: string) => void;
  outDir: string;
  now?: () => Date;
  /** Default: the repo's knowledge/ folder, found from this file's own location. */
  knowledgeRoot?: string;
}

const defaultDeps: RunDeps = {
  createClient: () => new Anthropic(),
  env: process.env,
  log: (s) => console.log(s),
  error: (s) => console.error(s),
  outDir: 'out',
};

const KNOWLEDGE_ROOT = fileURLToPath(new URL('../../../../knowledge', import.meta.url));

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

/** A document ready to read: its truth, page sizes already at target size. */
interface Unit {
  n: number;
  doc: TruthDoc;
  sent: PageSize[];
  total: number;
}

async function run(argv: string[], deps: RunDeps): Promise<number> {
  const { values } = parseArgs({
    args: argv,
    options: {
      sector: { type: 'string' },
      set: { type: 'string' },
      models: { type: 'string' },
      'max-pages': { type: 'string', default: '20' },
      limit: { type: 'string' },
      'max-usd': { type: 'string', default: '10' },
      'confirm-spend': { type: 'boolean', default: false },
    },
  });
  const sector = values.sector as SectorCode | undefined;
  if (sector === undefined || sector === 'commun' || !SECTOR_CODES.includes(sector)) {
    throw new Error(`--sector is required: one of ${SECTOR_CODES.filter((s) => s !== 'commun').join(', ')}`);
  }
  const setDir = values.set ?? deps.env.MOSAID_SECTOR_SET ?? `C:\\dev\\erp-data\\a-deposer\\sector-${sector}`;
  const models = values.models === undefined ? [...LADDER] : values.models.split(',').map((m) => m.trim());
  for (const m of models) {
    if (PRICES[m] === undefined) throw new Error(`Unknown model "${m}". Known: ${Object.keys(PRICES).join(', ')}`);
  }
  const maxPages = positiveInt('max-pages', values['max-pages'])!;
  const limit = positiveInt('limit', values.limit);
  const maxUsd = Number(values['max-usd']);
  if (!Number.isFinite(maxUsd) || maxUsd <= 0) throw new Error(`--max-usd must be a number > 0, got "${values['max-usd']}"`);
  const confirm = values['confirm-spend'];

  const packs = loadPacksFor(deps.knowledgeRoot ?? KNOWLEDGE_ROOT, [sector]);
  const docTypes = packs.flatMap((p) => p.doc_types);
  const packVersion = packVersionString(packs);

  const truthPath = join(setDir, 'truth.csv');
  if (!existsSync(truthPath)) {
    if (confirm) throw new Error(`No truth.csv in ${setDir}. Nothing was sent.`);
    deps.log(`No files yet: ${truthPath} does not exist. Put the documents and a truth.csv (columns file,doc_type,group,field_key,value, separated by "," or ";"; values as printed, amounts in dirhams; list EVERY field printed on each document, one row each; a field not on the document gets NO row, otherwise a correct empty answer is not penalised but an answer for it counts as invented) in ${setDir} (or set MOSAID_SECTOR_SET), then run again.`);
    return 0;
  }
  // Validates every row, and that every value reads under its field's kind, before any client exists.
  const allTruth = readTruth(truthPath, docTypes);
  checkTruthValues(allTruth, docTypes);
  if (allTruth.length === 0) {
    if (confirm) throw new Error('truth.csv has no rows. Nothing was sent.');
    deps.log(`No files yet: ${truthPath} has no rows.`);
    return 0;
  }

  const globalWhy: string[] = [];
  // A doc type with no truth rows is not tested: listed as "non testé", it does not make a group INCOMPLETE.
  const untested = docTypes.filter((d) => !allTruth.some((t) => t.docType === d.code)).map((d) => d.code);
  const chosen = limit === undefined ? allTruth : allTruth.slice(0, limit);
  if (limit !== undefined) globalWhy.push(`--limit ${limit}: only the first ${chosen.length} documents`);

  const pdf = deps.pdf ?? pythonPdfTool(deps.env.MOSAID_PYTHON ?? DEFAULT_PYTHON);
  const units: Unit[] = [];
  const unopened: { n: number; doc: TruthDoc }[] = [];
  const capped: string[] = [];
  const problems: string[] = [];
  chosen.forEach((doc, i) => {
    const n = i + 1;
    let sizes: PageSize[] = [];
    try {
      sizes = pdf.pageSizes(join(setDir, doc.file));
      if (sizes.length === 0) throw new Error('no pages');
    } catch (e) {
      problems.push(`document #${n} (${doc.docType}): cannot open (${e instanceof Error ? e.message : String(e)})`);
      unopened.push({ n, doc });
      return;
    }
    if (sizes.length > maxPages) capped.push(`#${n} (${sizes.length} pages)`);
    units.push({ n, doc, sent: sizes.slice(0, maxPages).map((s) => targetSize(s.width, s.height)), total: sizes.length });
  });

  const n0 = (x: number): string => x.toLocaleString('en-US');
  deps.log(`Set: ${setDir}`);
  deps.log(`Sector: ${sector} (packs: ${packVersion}). Documents in truth.csv: ${allTruth.length}, to read: ${units.length}, pages: ${n0(units.reduce((s, u) => s + u.total, 0))}`);
  deps.log(`Printed: ${units.filter((u) => u.doc.group === 'printed').length}, handwritten: ${units.filter((u) => u.doc.group === 'handwritten').length}`);
  if (capped.length > 0) deps.log(`Pages per call capped at ${maxPages} (only the first ${maxPages} pages are sent): ${capped.join(', ')}`);
  if (untested.length > 0) deps.log(`Non testé (no truth rows): ${untested.join(', ')}`);
  for (const w of globalWhy) deps.log(`Note (result will be INCOMPLETE): ${w}`);
  if (problems.length > 0) {
    deps.log(`Data problems: ${problems.length}`);
    for (const p of problems) deps.log(`  - ${p}`);
  }

  deps.log('');
  deps.log('Estimate per model (all documents, one call each; the ladder stops per doc type at the first model that passes):');
  // Prompt size per doc type from the real prompt (chars / 3, rounded up), not a flat guess.
  const promptTok = new Map<string, number>();
  for (const code of new Set(chosen.map((d) => d.docType))) {
    const pr = buildReadPrompt(packs, code, []);
    promptTok.set(code, promptTokens((pr.system + pr.cacheable + pr.perCall).length));
  }
  const estOf = (u: Unit) => estimateUnit(u.sent, promptTok.get(u.doc.docType)!);
  let ladderTotal = 0;
  for (const m of models) {
    let inTok = 0;
    let outTok = 0;
    let usd = 0;
    let pagesSent = 0;
    for (const u of units) {
      const e = estOf(u);
      inTok += e.inputTokens;
      outTok += e.outputTokens;
      usd += estimateCallUSD(m, e);
      pagesSent += u.sent.length;
    }
    ladderTotal += usd;
    deps.log(
      `  ${m}: ${pagesSent} pages sent, ~${n0(inTok)} input + ~${n0(outTok)} output tokens, about ${formatUSD(usd)}` +
        ` (${formatUSD(units.length === 0 ? 0 : usd / units.length)} per document)`,
    );
  }
  deps.log(`  Worst case, every model run on everything: about ${formatUSD(ladderTotal)}. Budget cap --max-usd: ${formatUSD(maxUsd)}.`);
  deps.log(`  Image tokens are exact for the size sent (long edge <= 2576 px, <= 4784 tokens per page); the prompt is measured from the real pack text (characters / 3), priced as a cache write; ~${n0(EST_OUTPUT_TOKENS_PER_DOC)} output tokens per document assumed.`);

  if (!confirm) {
    deps.log('');
    deps.log(`No API call made. To run: set ANTHROPIC_API_KEY, then npm run sector-test -- --sector ${sector} --confirm-spend [--max-usd 10]`);
    return 0;
  }
  if (units.length === 0) throw new Error('No readable document. Nothing was sent.');
  if (!deps.env.ANTHROPIC_API_KEY) throw new Error('ANTHROPIC_API_KEY is not set. Nothing was sent.');

  const client = deps.createClient();
  let spentBound = 0;
  let stopped = false;
  const types: TypeResult[] = [];
  const codes = [...new Set(chosen.map((d) => d.docType))];

  typeLoop: for (const code of codes) {
    const dt = docTypes.find((d) => d.code === code)!;
    const prompt = buildReadPrompt(packs, code, []);
    const mine = units.filter((u) => u.doc.docType === code);
    const lost = unopened.filter((u) => u.doc.docType === code);
    const result: TypeResult = { docType: code, attempts: [] };
    types.push(result);
    for (const model of models) {
      deps.log('');
      deps.log(`== ${code} / ${model} ==`);
      const docs: DocRow[] = lost.map((u) => ({ n: u.n, docType: code, group: u.doc.group, score: null, inputTokens: 0, outputTokens: 0, costUSD: 0, error: 'cannot_open' }));
      let calledInfra = false;
      let cut = false;
      for (const u of mine) {
        const worst = worstCaseUSD(model, estOf(u));
        if (spentBound + worst > maxUsd) {
          globalWhy.push(`budget: next call could pass --max-usd ${formatUSD(maxUsd)} (spent up to ${formatUSD(spentBound)})`);
          cut = true;
          break;
        }
        const path = join(setDir, u.doc.file);
        const loads = u.sent.map((s, idx) => () => pdf.render(path, idx, s.width, s.height));
        const r = await readDoc(client, model, dt, prompt, loads);
        const billed = r.inputTokens + r.outputTokens > 0;
        const c = usageCostUSD(model, r.usage);
        spentBound += billed || r.ok ? c : r.reason === 'image_error' ? 0 : worst;
        const error = r.ok ? null : r.reason;
        if (!r.ok && isInfra(error)) {
          calledInfra = true;
          deps.error?.(`document #${u.n} ${model}: ${r.detail}`);
        }
        // A refusal or broken answer is the model's failure (scored wrong); an API or image error is not scored.
        const score = r.ok ? scoreDocument(dt, u.doc.truth, r.answer) : isInfra(error) ? null : scoreDocument(dt, u.doc.truth, {});
        docs.push({ n: u.n, docType: code, group: u.doc.group, score, inputTokens: r.inputTokens, outputTokens: r.outputTokens, costUSD: c, error });
        deps.log(`#${u.n} (${u.doc.group}): ${error ?? 'ok'} (${formatUSD(c)})`);
      }
      // Passing is judged on the printed documents (all documents if the type has none); the handwritten group never drives the ladder.
      const readable = docs.filter((d) => !isInfra(d.error));
      const judged = readable.some((d) => d.group === 'printed') ? readable.filter((d) => d.group === 'printed') : readable;
      const scores = judged.flatMap((d) => (d.score === null ? [] : [d.score]));
      const passed = !cut && !calledInfra && scores.length > 0 && passesPhase1(summarizeDocs(scores));
      const attempt: Attempt = { model, docs, passed };
      result.attempts.push(attempt);
      deps.log(`${code} / ${model}: ${passed ? 'passed' : 'did not pass'}, cost ${formatUSD(docs.reduce((s, d) => s + d.costUSD, 0))}`);
      if (cut) {
        stopped = true;
        break typeLoop;
      }
      if (passed || calledInfra || mine.length === 0) break;
    }
  }
  if (stopped) {
    const skipped = codes.filter((c) => !types.some((t) => t.docType === c));
    if (skipped.length > 0) globalWhy.push(`not run because of the budget: ${skipped.join(', ')}`);
  }

  const expected = { printed: chosen.filter((d) => d.group === 'printed').length, handwritten: chosen.filter((d) => d.group === 'handwritten').length };
  const groups = groupResults(types, globalWhy, expected);
  const input = { sector, packVersion, types, groups, globalWhy, untested, maxPages };
  const stamp = (deps.now ?? (() => new Date()))().toISOString().replace(/[:.]/g, '-');
  mkdirSync(deps.outDir, { recursive: true });
  const mdPath = join(deps.outDir, `sector-test-${sector}-${stamp}.md`);
  const jsonPath = join(deps.outDir, `sector-test-${sector}-${stamp}.json`);
  writeFileSync(mdPath, renderReport(input));
  writeFileSync(jsonPath, JSON.stringify(reportJson(input), null, 2));
  deps.log('');
  for (const g of groups) deps.log(`Verdict ${g.group}: ${g.verdict}${g.why.length > 0 ? ` (${g.why.join('; ')})` : ''}`);
  deps.log(`Total cost: ${formatUSD(types.flatMap((t) => t.attempts).reduce((s, a) => s + a.docs.reduce((x, d) => x + d.costUSD, 0), 0))}`);
  deps.log(`Wrote ${mdPath}`);
  deps.log(`Wrote ${jsonPath}`);
  const printed = groups.find((g) => g.group === 'printed')!;
  return printed.verdict === 'PASS' || printed.verdict === 'NONE' ? 0 : 1;
}

const entry = process.argv[1];
if (entry !== undefined && import.meta.url === pathToFileURL(resolve(entry)).href) {
  main(process.argv.slice(2)).then((code) => {
    process.exitCode = code;
  });
}
