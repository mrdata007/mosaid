// Manual only. The default path is entirely offline. A paid pass must use
// the frozen synthetic snapshot and an exclusive journal shared across checkouts.
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { googleAdapter } from '../../src/ai/router/adapters/google.js';
import { budgeted } from './budget.js';
import { golden } from './golden.js';
import { report } from './report.js';
import { run } from './run.js';
import { scripted } from './script.js';
import type { Row } from './types.js';

async function main() {
  const tasks = golden(process.argv.includes('--stdin') ? readFileSync(0, 'utf8') : undefined);
  const rows: Row[] = [];
  if (!process.argv.includes('--paid-20261215')) {
    await run(tasks, scripted, row => rows.push(row));
    console.log('Offline checks', rows.length, 'met expectations', rows.filter(r => r.pass).length);
    console.log('Scripted successes', rows.filter(r => r.pass).map(r => r.id));
    return;
  }
  if (!process.env.GEMINI_API_KEY?.trim() || process.env.TEST_DATABASE_URL) throw new Error('configuration');
  const journal = join(homedir(), '.mosaid-agent-eval-20261215');
  mkdirSync(journal, { recursive: false, mode: 0o700 });
  const record = (line: object) => appendFileSync(join(journal, 'progress.jsonl'), JSON.stringify(line) + '\n');
  let active = '';
  let actual = 0;
  const adapter = googleAdapter(budgeted(async (url, init) => {
    const response = await fetch(url, { ...init, redirect: 'error' });
    record({ id: active, status: response.status });
    return response;
  }, () => {
    record({ id: active, reservation: ++actual });
  }), process.env.GEMINI_API_KEY.trim());
  await run(tasks, task => {
    active = task.id;
    record({ start: active });
    return adapter;
  }, row => {
    rows.push(row);
    record(row);
    writeFileSync(join(journal, 'report.md'), report(rows));
    console.log(row.id, row.pass, row.reason, row.calls);
    if (row.unknownCalls || actual !== rows.reduce((n, item) => n + item.calls, 0)) throw new Error('usage_unknown');
  });
}

main().catch(() => {
  // Never dump request objects, credentials or provider errors.
  console.error('Evaluation stopped. Check configuration and the local counts-only journal before taking any further action.');
  process.exitCode = 1;
});
