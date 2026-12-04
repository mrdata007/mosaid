import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { checkR4Target } from './r4-target.ts';

await checkR4Target(process.env);
const web = resolve(dirname(fileURLToPath(import.meta.url)), '../web');
const args = process.argv.slice(2);
if (args.includes('--help')) {
  console.log('node tools/r4-hunt.mjs [--keep] [--headed] [--grep <profile or path>]\nSee web/e2e-release/README.md for deployed targets and hunter access.');
  process.exit(0);
}
const keep = args.includes('--keep');
if (keep && (!process.stdin.isTTY || process.env.R4_APP_ORIGIN)) throw new Error('--keep needs an interactive terminal and the local stack');
const parent = resolve(process.env.R4_OUTPUT_DIR ?? tmpdir());
mkdirSync(parent, { recursive: true });
const dir = mkdtempSync(join(parent, 'mosaid-r4-'));
const env = { ...process.env, R4_RUN_DIR: dir, R4_HUNTER_RUN: '1', R4_KEEP: keep ? '1' : '0' };
function run(script, flags) {
  const result = spawnSync(process.execPath, [join(web, script), ...flags], { env, cwd: web, stdio: 'inherit' });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);
}
console.log('Private hunter checklists and accounts: ' + dir);
if (!env.R4_APP_ORIGIN) run('node_modules/vite/bin/vite.js', ['build']);
run('node_modules/@playwright/test/cli.js', ['test', '-c', 'playwright.release-check.config.ts', 'hunt.spec.ts', ...args.filter(a => a !== '--keep')]);
