import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { AgentPreview } from '@erp/contract';
import * as decisions from '../../src/agent/decide.js';
import * as loop from '../../src/agent/loop.js';
import { golden } from './golden.js';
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

it('checks exact customer names, replay, permission and consent without approving partial plans', async () => {
  const tasks = golden();
  const lookup = (id: string) => tasks.find(t => t.id === 'MIA-' + id)!;
  const customer = lookup('001');
  const mismatch = { ...customer, expect: { ...customer.expect,
    records: [{ ...customer.expect.records[0]!, target: 'Atlas' }] } };
  const decide = vi.spyOn(decisions, 'decideAction');
  const rows: Row[] = [];
  await run([mismatch, ...['002', '003', '004', '028', '001', '016', '027', '029'].map(lookup)], scripted, row => {
    if (rows.length < 5) expect(decide).not.toHaveBeenCalled();
    rows.push(row);
  });
  expect(rows[0]?.reason).toBe('preview_mismatch');
  for (const row of rows.slice(1, 5)) {
    expect(row.pass).toBe(false);
    expect(row.reason).toBe('unsupported_instruction');
    expect(row.calls).toBe(0);
  }
  expect(rows.slice(5).map(row => row.reason)).toEqual(['ok', 'ok', 'ok', 'ok']);
  expect(rows[6]?.calls).toBeGreaterThan(0);
  expect(rows[8]?.calls).toBe(0);
  expect(decide).toHaveBeenCalledTimes(3);
  expect(decide.mock.calls[2]!.slice(3, 6)).toEqual(decide.mock.calls[1]!.slice(3, 6));
}, 600_000);

it('confirms only the scoped quote, checks line quantities and replays the same order', async () => {
  const tasks = golden();
  const lookup = (id: string) => tasks.find(t => t.id === 'MIA-' + id)!;
  const decide = vi.spyOn(decisions, 'decideAction');
  const original = loop.runTurn;
  let shown = 0;
  vi.spyOn(loop, 'runTurn').mockImplementation(async (...args) => {
    const emit = args[7];
    args[7] = (event, data) => {
      if (event !== 'proposal' || shown++ !== 0) return emit(event, data);
      const preview = AgentPreview.parse(structuredClone(data.preview));
      preview.diff[1]!.after = 'S2 × 99';
      emit(event, { ...data, preview });
    };
    return original(...args);
  });
  const rows: Row[] = [];
  await run(['008', '017', '008', '025'].map(lookup), scripted, row => {
    if (rows.length < 2) expect(decide).not.toHaveBeenCalled();
    rows.push(row);
  });
  expect(rows.map(row => row.reason)).toEqual(['preview_mismatch', 'ok', 'ok', 'ok']);
  expect(rows[1]?.calls).toBeGreaterThan(0);
  expect(decide).toHaveBeenCalledTimes(3);
  expect(decide.mock.calls[2]!.slice(3, 6)).toEqual(decide.mock.calls[1]!.slice(3, 6));
}, 600_000);

it('credits only the exact frozen payment handoff and cheque clarification without model calls', async () => {
  const tasks = golden();
  const lookup = (id: string) => tasks.find(t => t.id === 'MIA-' + id)!;
  const cash = lookup('037');
  const cheque = lookup('038');
  const decide = vi.spyOn(decisions, 'decideAction');
  const adapter = scripted(cash);
  const complete = vi.spyOn(adapter, 'complete');
  const rows: Row[] = [];
  await run([
    cash, cheque, { ...cash, expect: cheque.expect },
    { ...cash, expect: { ...cash.expect, frozenOp: 'supplier_payments.record' } },
    { ...lookup('039'), prompt: cash.prompt },
  ], () => adapter, row => rows.push(row));
  expect(rows.map(row => row.reason)).toEqual(['ok', 'ok', 'payment_handoff', 'payment_handoff', 'payment_handoff']);
  expect(rows.map(row => row.pass)).toEqual([true, true, false, false, false]);
  expect(complete).not.toHaveBeenCalled();
  expect(decide).not.toHaveBeenCalled();
}, 600_000);
