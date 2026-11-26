import { expect, it, vi } from 'vitest';
import type { OpInput, checksDecideMany } from '@erp/contract';
import { makeChunks, sendChunks } from '../bulk';

const cards = Array.from({ length: 503 }, (_, i) => ({ checkId: crypto.randomUUID(), expectedRev: i + 1 }));
it('sends 503 selected revisions in six serial calls with separate event ids and totals per reply', async () => {
  const chunks = makeChunks(cards, true, null);
  let inFlight = 0;
  const send = vi.fn(async (input: OpInput<typeof checksDecideMany>) => {
    expect(++inFlight).toBe(1);
    await Promise.resolve();
    --inFlight;
    return { batchId: input.clientEventId, counts: { approved: input.items.length - 1, rejected: 0, skipped: 1 },
      results: input.items.map(({ checkId }, i) => ({ checkId, outcome: i === 0 ? 'stale' as const : 'approved' as const })) };
  });
  const done = vi.fn();
  await sendChunks(chunks, 0, send, done, () => false);
  expect(send.mock.calls.map(([x]) => x.items.length)).toEqual([100, 100, 100, 100, 100, 3]);
  expect(new Set(chunks.map(x => x.clientEventId)).size).toBe(6);
  expect(chunks.flatMap(x => x.items)).toEqual(cards);
  expect(done.mock.calls.reduce((n, [r]) => n + r.counts.approved, 0)).toBe(497);
});
it('stops between committed chunks and reuses the pending event id after a lost reply', async () => {
  const chunks = makeChunks(cards, true, null);
  let stop = false;
  const ok = { batchId: crypto.randomUUID(), counts: { approved: 100, rejected: 0, skipped: 0 }, results: [] };
  const send = vi.fn().mockResolvedValue(ok);
  await sendChunks(chunks, 0, send, () => { stop = true; }, () => stop);
  expect(send).toHaveBeenCalledTimes(1);
  send.mockRejectedValueOnce(new Error('network'));
  await expect(sendChunks(chunks, 1, send, vi.fn(), () => false)).rejects.toThrow('network');
  await sendChunks(chunks, 1, send, vi.fn(), () => false);
  expect(send.mock.calls[1]![0]).toBe(chunks[1]);
  expect(send.mock.calls[2]![0]).toBe(chunks[1]);
});
