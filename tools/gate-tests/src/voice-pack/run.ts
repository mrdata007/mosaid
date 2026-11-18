/**
 * npm run voice-pack -- [--voices badr,ghalia] [--langs ary,fr] [--include-unchecked] [--max-usd 5] [--confirm-spend]
 *
 * Makes the pre-made voice clips (voice design §6.3) into out/voice-pack/v1/<voice>/<lang>/.
 * Without --confirm-spend: prints clips, characters and cost, exits 0; no engine is created.
 * A clip already made with the same text is never paid for again. Key: env ELEVENLABS_API_KEY only.
 */
import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import type { SpeechLang } from '../../../../contract/src/index.js';
import { packItems, testSentences, type PackItem } from './items.js';
import { createElevenLabs, MODEL, USD_PER_1000_CHARS, VOICES, type SpeechProvider, type VoiceKey } from './provider.js';
import { renderReview, type ReviewPack } from './review.js';

export const PACK_VERSION = 'v1';

export interface PackDeps {
  outDir: string;
  /** Called only after --confirm-spend and only when there is something to make. */
  createProvider: () => SpeechProvider;
  log: (s: string) => void;
  error: (s: string) => void;
  /** Trim silence + level a raw clip into the final file; null = copy raw. */
  postProcess: ((raw: string, final: string) => void) | null;
}

interface Manifest {
  version: string;
  model: string;
  voice: string;
  voiceId: string;
  lang: string;
  clips: Record<string, { text: string; file: string; chars: number }>;
}

function readManifest(path: string): Manifest | null {
  if (!existsSync(path)) return null;
  try {
    return JSON.parse(readFileSync(path, 'utf8')) as Manifest;
  } catch (e) {
    throw new Error(`${path} is damaged (${e instanceof Error ? e.message : e}); fix or move it before running again`);
  }
}

/** Write to a temp file then rename, so a stop never leaves half a manifest. */
function writeManifest(path: string, m: Manifest): void {
  writeFileSync(`${path}.tmp`, JSON.stringify(m, null, 1));
  renameSync(`${path}.tmp`, path);
}

function ffmpegPost(raw: string, final: string): void {
  const trim = 'silenceremove=start_periods=1:start_threshold=-50dB';
  execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-i', raw,
    '-af', `${trim},areverse,${trim},areverse,loudnorm=I=-18:TP=-2`, '-ar', '44100', '-b:a', '64k', final],
  { timeout: 30_000, stdio: ['ignore', 'ignore', 'pipe'] });
}
function hasFfmpeg(): boolean {
  try { execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' }); return true; } catch { return false; }
}

const defaultDeps = (): PackDeps => ({
  outDir: join('out', 'voice-pack'),
  createProvider: () => createElevenLabs(process.env),
  log: (s) => console.log(s),
  error: (s) => console.error(s),
  postProcess: hasFfmpeg() ? ffmpegPost : null,
});

export async function main(argv: string[], deps: PackDeps = defaultDeps()): Promise<number> {
  try {
    return await run(argv, deps);
  } catch (e) {
    deps.error(e instanceof Error ? e.message : String(e));
    return 1;
  }
}

async function run(argv: string[], deps: PackDeps): Promise<number> {
  const { values } = parseArgs({
    args: argv,
    options: {
      voices: { type: 'string', default: 'badr,ghalia' },
      langs: { type: 'string', default: 'ary,fr' },
      'include-unchecked': { type: 'boolean', default: false },
      'max-usd': { type: 'string', default: '5' },
      'confirm-spend': { type: 'boolean', default: false },
    },
  });
  const voices = [...new Set(values.voices.split(','))] as VoiceKey[];
  const langs = [...new Set(values.langs.split(','))] as SpeechLang[];
  const maxUsd = Number(values['max-usd']);
  if (!Number.isFinite(maxUsd) || maxUsd < 0) throw new Error(`--max-usd must be a number of dollars, got "${values['max-usd']}"`);
  for (const v of voices) if (!(v in VOICES)) throw new Error(`unknown voice ${v} (badr, ghalia)`);
  for (const l of langs) if (l !== 'ary' && l !== 'fr') throw new Error(`unknown language ${l} (ary, fr)`);
  const opts = { includeUnchecked: values['include-unchecked'] };

  const root = join(deps.outDir, PACK_VERSION);
  const plan = voices.flatMap((voice) => langs.map((lang) => {
    const dir = join(root, voice, lang);
    const fresh: Manifest = { version: PACK_VERSION, model: MODEL, voice, voiceId: VOICES[voice], lang, clips: {} };
    const old = readManifest(join(dir, 'manifest.json'));
    // clips made with another model or voice id are not reused
    const manifest = old && old.model === MODEL && old.voiceId === VOICES[voice] ? old : fresh;
    const all: PackItem[] = packItems(lang, opts);
    const paid = (i: PackItem) => manifest.clips[i.id]?.text === i.text && existsSync(join(dir, 'raw', `${i.id}.mp3`));
    const todo = all.filter((i) => !paid(i));
    const finishOnly = all.filter((i) => paid(i) && !existsSync(join(dir, `${i.id}.mp3`)));
    return { voice, lang, dir, manifest, all, todo, finishOnly };
  }));

  const chars = plan.reduce((n, p) => n + p.todo.reduce((m, i) => m + i.text.length, 0), 0);
  const clips = plan.reduce((n, p) => n + p.todo.length, 0);
  const usd = (chars / 1000) * USD_PER_1000_CHARS;
  for (const p of plan) {
    deps.log(`${p.voice}/${p.lang}: ${p.todo.length} of ${p.all.length} clips to make` +
      (p.finishOnly.length ? `, ${p.finishOnly.length} to rebuild from raw (free)` : ''));
  }
  deps.log(`Total: ${clips} clips, ${chars} characters, about ${usd.toFixed(2)} USD on ${MODEL}`);
  if (!(usd <= maxUsd)) {
    deps.error(`Refused: ${usd.toFixed(2)} USD is above --max-usd ${maxUsd}`);
    return 1;
  }
  if (!values['confirm-spend']) {
    deps.log(`Nothing spent. Re-run with --confirm-spend to make them (about ${usd.toFixed(2)} USD).`);
    return 0;
  }

  const provider = clips > 0 ? deps.createProvider() : null;
  let spent = 0;
  const finish = (dir: string, id: string) => {
    const raw = join(dir, 'raw', `${id}.mp3`);
    const final = join(dir, `${id}.mp3`);
    try {
      if (deps.postProcess) deps.postProcess(raw, final);
      else copyFileSync(raw, final);
    } catch (e) {
      copyFileSync(raw, final);
      deps.log(`${id}: trimming failed (${e instanceof Error ? e.message : e}); kept the untrimmed clip`);
    }
  };
  for (const p of plan) {
    mkdirSync(join(p.dir, 'raw'), { recursive: true });
    for (const item of p.todo) {
      const { audio, characters } = await provider!.synthesize(item.text, p.voice, p.lang);
      writeFileSync(join(p.dir, 'raw', `${item.id}.mp3`), audio);
      p.manifest.clips[item.id] = { text: item.text, file: `${item.id}.mp3`, chars: characters };
      spent += characters;
      // recorded as soon as it is paid for: a stop or a trimming error never pays again
      writeManifest(join(p.dir, 'manifest.json'), p.manifest);
      finish(p.dir, item.id);
    }
    for (const item of p.finishOnly) finish(p.dir, item.id);
    writeManifest(join(p.dir, 'manifest.json'), p.manifest);
  }
  const packs: ReviewPack[] = plan.map((p) => ({
    voice: p.voice,
    lang: p.lang,
    clips: p.all.map((i) => ({ id: i.id, text: i.text, file: `${i.id}.mp3` })),
    sentences: testSentences(p.lang),
  }));
  writeFileSync(join(root, 'review.html'), renderReview(packs, PACK_VERSION));
  deps.log(`Made ${clips} clips (${spent} characters, about ${((spent / 1000) * USD_PER_1000_CHARS).toFixed(2)} USD). ` +
    `Review page: ${join(root, 'review.html')}`);
  if (!deps.postProcess) deps.log('ffmpeg not found: clips are not trimmed or levelled.');
  return 0;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  main(process.argv.slice(2)).then((code) => process.exit(code));
}
