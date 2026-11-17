/**
 * npm run photo-test -- --photos data/photos --catalog data/items.csv --truth data/truth.csv
 *   [--model claude-opus-5-5] [--limit N] [--confirm-spend]
 *
 * Without --confirm-spend: prints the estimated cost and exits 0 before any API client exists.
 * With it: reads photos one at a time, scores them, writes
 *   out/photo-report-<model>-<timestamp>.md and out/photo-raw-<model>-<timestamp>.json.
 */
import { mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { extname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import Anthropic from '@anthropic-ai/sdk';
import {
  actualCostUSD,
  EST_INPUT_TOKENS_PER_PHOTO,
  EST_OUTPUT_TOKENS_PER_PHOTO,
  estimateCostUSD,
  formatUSD,
  PRICES,
} from './cost.js';
import { readPhoto, type ReadResult } from './reader.js';
import { renderReport, type PhotoRow } from './report.js';
import { scorePhoto, summarize } from './score.js';
import { loadCatalog, loadTruth } from './truth.js';
import type { PhotoScore } from './types.js';

export const DEFAULT_MODEL = 'claude-opus-5-5';

const SUPPORTED = new Set(['.jpg', '.jpeg', '.png', '.webp']);
/** Image files we can see but cannot send; reported as data problems. */
const UNSUPPORTED_IMAGES = new Set(['.gif', '.heic', '.heif', '.bmp', '.tif', '.tiff']);

export interface RunDeps {
  /** Called only after --confirm-spend. Default: new Anthropic() (SDK credential resolution). */
  createClient: () => Anthropic;
  log: (line: string) => void;
  error?: (line: string) => void;
  outDir: string;
  now?: () => Date;
}

const defaultDeps: RunDeps = {
  createClient: () => new Anthropic(),
  log: (s) => console.log(s),
  error: (s) => console.error(s),
  outDir: 'out',
};

/** Run the photo test. Returns the process exit code. */
export async function main(argv: string[], deps: RunDeps = defaultDeps): Promise<number> {
  const fail = deps.error ?? ((s: string) => console.error(s));
  try {
    return await run(argv, deps);
  } catch (err) {
    fail(err instanceof Error ? err.message : String(err));
    return 1;
  }
}

async function run(argv: string[], deps: RunDeps): Promise<number> {
  const { values } = parseArgs({
    args: argv,
    options: {
      photos: { type: 'string' },
      catalog: { type: 'string' },
      truth: { type: 'string' },
      model: { type: 'string', default: DEFAULT_MODEL },
      limit: { type: 'string' },
      'confirm-spend': { type: 'boolean', default: false },
    },
  });
  const { photos: photosDir, catalog: catalogPath, truth: truthPath, model } = values;
  if (!photosDir || !catalogPath || !truthPath) {
    throw new Error('Usage: photo-test --photos <dir> --catalog <items.csv> --truth <truth.csv> [--model M] [--limit N] [--confirm-spend]');
  }
  if (PRICES[model] === undefined) {
    throw new Error(`Unknown model "${model}". Known: ${Object.keys(PRICES).join(', ')}`);
  }
  let limit: number | undefined;
  if (values.limit !== undefined) {
    limit = Number(values.limit);
    if (!Number.isInteger(limit) || limit < 1) throw new Error(`--limit must be a whole number >= 1, got "${values.limit}"`);
  }

  // Load and cross-check the data.
  const catalog = loadCatalog(catalogPath);
  const truth = loadTruth(truthPath);
  const truthByPhoto = new Map(truth.map((t) => [t.photo, t.lines]));
  const files = readdirSync(photosDir, { withFileTypes: true })
    .filter((d) => d.isFile())
    .map((d) => d.name)
    .sort();
  const photoFiles = files.filter((f) => SUPPORTED.has(extname(f).toLowerCase()));
  const dataProblems: string[] = [];
  for (const f of files) {
    if (UNSUPPORTED_IMAGES.has(extname(f).toLowerCase())) {
      dataProblems.push(`unsupported file type (use jpg/png/webp): ${f}`);
    }
  }
  for (const f of photoFiles) {
    if (!truthByPhoto.has(f)) dataProblems.push(`photo without truth: ${f}`);
  }
  const present = new Set(photoFiles);
  for (const t of truth) {
    if (!present.has(t.photo)) dataProblems.push(`truth without photo: ${t.photo}`);
  }
  let toRead = photoFiles.filter((f) => truthByPhoto.has(f));
  if (limit !== undefined) toRead = toRead.slice(0, limit);

  // Estimate, then stop unless spending is confirmed. No client exists before this point.
  const estimate = estimateCostUSD(model, toRead.length);
  deps.log(`Model: ${model}`);
  deps.log(`Photos to read: ${toRead.length}`);
  if (dataProblems.length > 0) {
    deps.log(`Data problems (excluded from scores): ${dataProblems.length}`);
    for (const d of dataProblems) deps.log(`  - ${d}`);
  }
  deps.log(`Estimated cost: about ${formatUSD(estimate)}`);
  if (!values['confirm-spend']) {
    const n = (x: number): string => x.toLocaleString('en-US');
    deps.log(
      `Estimate assumes ~${n(EST_INPUT_TOKENS_PER_PHOTO)} input + ${n(EST_OUTPUT_TOKENS_PER_PHOTO)} output tokens per photo; real cost may differ.`,
    );
    deps.log(`Re-run with --confirm-spend to spend about ${formatUSD(estimate)}`);
    return 0;
  }

  const client = deps.createClient();
  const perPhoto: PhotoRow[] = [];
  const raw: { photo: string; result: ReadResult }[] = [];
  const scores: PhotoScore[] = [];
  let inTok = 0;
  let outTok = 0;
  for (const [i, photo] of toRead.entries()) {
    const lines = truthByPhoto.get(photo) ?? [];
    const result = await readPhoto(client, model, join(photosDir, photo), catalog);
    raw.push({ photo, result });
    if (result.ok) {
      inTok += result.inputTokens;
      outTok += result.outputTokens;
      const score = scorePhoto(lines, result.lines);
      scores.push(score);
      perPhoto.push({ photo, score });
    } else if (result.reason === 'api_error') {
      // Infrastructure problem (network, rate limit): not the model's answer, so not scored.
      perPhoto.push({ photo, error: `${result.reason}: ${result.detail}` });
    } else {
      // Refusal or unreadable answer: the model failed this photo, so every truth line counts as missed.
      const score = scorePhoto(lines, []);
      scores.push(score);
      perPhoto.push({ photo, score, error: `${result.reason}: ${result.detail}` });
    }
    deps.log(`[${i + 1}/${toRead.length}] ${photo}: ${result.ok ? 'ok' : result.reason}`);
  }

  const summary = summarize(scores);
  const costUSD = actualCostUSD(model, inTok, outTok);
  const stamp = (deps.now ?? (() => new Date()))().toISOString().replace(/[:.]/g, '-');
  mkdirSync(deps.outDir, { recursive: true });
  const reportPath = join(deps.outDir, `photo-report-${model}-${stamp}.md`);
  const rawPath = join(deps.outDir, `photo-raw-${model}-${stamp}.json`);
  writeFileSync(reportPath, renderReport({ model, summary, perPhoto, dataProblems, costUSD, limited: limit !== undefined }));
  writeFileSync(
    rawPath,
    JSON.stringify({ model, inputTokens: inTok, outputTokens: outTok, costUSD, photos: raw }, null, 2),
  );
  deps.log(`Cost: ${formatUSD(costUSD)} (${inTok} input + ${outTok} output tokens)`);
  deps.log(`Wrote ${reportPath}`);
  deps.log(`Wrote ${rawPath}`);
  return 0;
}

const entry = process.argv[1];
if (entry !== undefined && import.meta.url === pathToFileURL(resolve(entry)).href) {
  main(process.argv.slice(2)).then((code) => {
    process.exitCode = code;
  });
}
