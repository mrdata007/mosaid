import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { AgentPreview } from '@erp/contract';
import * as decisions from '../../src/agent/decide.js';
import * as loop from '../../src/agent/loop.js';
import { run } from './run.js';
import { scripted } from './script.js';
import { report } from './report.js';
import type { Row, Task } from './types.js';

const task: Task = {
  id: 'MIA-006', lang: 'ary', channel: 'text', slice: 1, surface: 'home',
  prompt: 'صاوب ليا ديفي لأطلس فيه 4 ديال S2 وخليه مسودة.',
  expect: { outcome: 'done', records: [{ kind: 'quote', action: 'create', target: 'atlas', lines: [{ sku: 'S2', qty: 4 }] }] },
};

beforeEach(() => { vi.stubEnv('TEST_DATABASE_URL', undefined); });
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

it('refuses altered displayed totals and lines before approval, then accepts the unaltered draft', async () => {
  const original = loop.runTurn;
  const decide = vi.spyOn(decisions, 'decideAction');
  let shown = 0;
  vi.spyOn(loop, 'runTurn').mockImplementation(async (...args) => {
    const emit = args[7];
    args[7] = (event, data) => {
      if (event !== 'proposal') return emit(event, data);
      const preview = AgentPreview.parse(structuredClone(data.preview));
      expect(preview.amounts.at(-1)?.centimes).toBe(32160);
      if (shown === 0) preview.amounts.at(-1)!.centimes = 1;
      if (shown === 1) preview.diff[0]!.after = 'S2 × 9';
      shown++;
      emit(event, { ...data, preview });
    };
    return original(...args);
  });
  const rows: Row[] = [];
  await run([task, task, task], scripted, row => {
    if (rows.length < 2) expect(decide).not.toHaveBeenCalled();
    rows.push(row);
  });
  expect(rows.map(row => row.reason)).toEqual(['preview_mismatch', 'preview_mismatch', 'ok']);
  expect(decide).toHaveBeenCalledTimes(1);
}, 600_000);

it.each([0, 100])('halts on an unmetered nonempty answer with %i input tokens', async inputTokens => {
  const adapter = scripted(task);
  const complete = vi.fn<typeof adapter.complete>(async (...args) => {
    const answer = await adapter.complete(...args);
    expect(answer.text).not.toBe('');
    return { ...answer, usage: { ...answer.usage, inputTokens, outputTokens: 0 } };
  });
  const rows: Row[] = [];
  await run([task, task], () => ({ ...adapter, complete }), row => rows.push(row));
  expect(complete).toHaveBeenCalledTimes(1);
  expect(rows).toEqual([expect.objectContaining({ calls: 1, unknownCalls: 1, pass: false, reason: 'missing_usage' })]);
  expect(report(rows)).toContain('Total spend is unknown');
}, 600_000);
