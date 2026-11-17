import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import type { Phrase } from './phrases.js';

export interface ManifestRow {
  phrase_id: string;
  engine: string;
  file: string;
}

const ENGINE = /^(human|tts-[a-z0-9][a-z0-9-]*)$/;

/** One row per phrase per engine; `file` is relative to `out/audio/`. */
export function buildManifest(phrases: Phrase[], engines: string[]): ManifestRow[] {
  for (const e of engines) {
    if (!ENGINE.test(e)) throw new Error(`engine must be "human" or "tts-<name>" (lowercase), got "${e}"`);
  }
  return engines.flatMap((engine) =>
    phrases.map((p) => ({ phrase_id: p.id, engine, file: `${engine}/${p.id}.mp3` })),
  );
}

export function writeManifest(rows: ManifestRow[], outPath: string): void {
  const lines = ['phrase_id,engine,file', ...rows.map((r) => `${r.phrase_id},${r.engine},${r.file}`)];
  mkdirSync(dirname(outPath), { recursive: true });
  writeFileSync(outPath, lines.join('\n') + '\n', 'utf8');
}
