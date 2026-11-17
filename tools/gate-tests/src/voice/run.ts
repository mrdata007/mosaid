/**
 * npm run voice-kit [-- --owners 5 --tts <name>]
 * Writes out/voice-test-sheet.xlsx and out/audio/manifest.csv. No API calls.
 */
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { buildManifest, writeManifest } from './manifest.js';
import { PHRASES } from './phrases.js';
import { buildSheet } from './sheet.js';

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: {
      owners: { type: 'string', default: '5' },
      // TTS engine not chosen yet (licence check pending) — placeholder name.
      tts: { type: 'string', default: 'pending' },
      out: { type: 'string', default: 'out' },
    },
  });
  const owners = Number(values.owners);
  const outDir = values.out;

  const sheetPath = join(outDir, 'voice-test-sheet.xlsx');
  await buildSheet(owners, PHRASES, sheetPath);

  const manifestPath = join(outDir, 'audio', 'manifest.csv');
  writeManifest(buildManifest(PHRASES, [`tts-${values.tts}`, 'human']), manifestPath);

  console.log(`Wrote ${sheetPath} (${PHRASES.length} phrases x ${owners} owners)`);
  console.log(`Wrote ${manifestPath}`);
  console.log('Reminder: Darija text is a DRAFT — check with a native Darija speaker before recording.');
}

main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : err);
  process.exitCode = 1;
});
