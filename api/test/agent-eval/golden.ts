import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { Task } from './types.js';

// Only the reviewed synthetic prompts may enter the evaluator. A changed
// acceptance set requires a new review before it can be used for a paid pass.
export function golden(source = readFileSync(new URL('../../../specs/mosaid-ia-golden.json', import.meta.url), 'utf8')): Task[] {
  const body = source.replaceAll('\r\n', '\n');
  const hash = createHash('sha1').update('blob ' + Buffer.byteLength(body) + '\0').update(body).digest('hex');
  if (hash !== '91e4b8a37225ddb9ff16247614468274c0fe609a') throw new Error('unexpected golden snapshot');
  const { tasks } = JSON.parse(body) as { tasks: Task[] };
  if (tasks.length !== 63 || new Set(tasks.map(t => t.id)).size !== 63) throw new Error('unexpected task count');
  return tasks;
}
