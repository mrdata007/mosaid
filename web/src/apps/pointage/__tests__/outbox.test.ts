// FW3 (MOS-UI-017): a roll call saved with no network is kept in the browser, survives a reload, and is sent once with
// its first event id when the network is back.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiFailure } from '../../../api/errors';
import type { ApiClient } from '../../../api/client';
import { resetPending, withEvent } from '../events';
import { daysInput } from '../logic';
import { adoptQueued, enqueue, flushOutbox, outboxEntries, outboxFor, resetOutbox } from '../outbox';

const SITE = '00000000-0000-4000-8000-0000000a0001';
const E1 = '00000000-0000-4000-8000-0000000a0101';
const days = daysInput({ [`e:${E1}`]: { state: 'absent', overtimeMinutes: 0 } });
const entry = (over: Partial<Parameters<typeof enqueue>[0]> = {}) => ({ key: `${SITE}|2026-11-18`, clientEventId: '00000000-0000-4000-8000-00000000e001', deviceAt: '2026-11-18T09:00:00.000Z', projectId: SITE, workDate: '2026-11-18', days, who: 'Samir', ...over });
const client = (impl: () => Promise<unknown>) => ({ callOp: vi.fn(impl) }) as unknown as ApiClient & { callOp: ReturnType<typeof vi.fn> };

beforeEach(() => {
  localStorage.clear();
  resetOutbox(true);
  resetPending();
});

describe('Pointage outbox', () => {
  it('keeps the roll call across a reload (memory forgotten, storage kept)', () => {
    enqueue(entry());
    resetOutbox(); // a reload: the in-memory copy is gone, the browser storage stays
    expect(outboxEntries()).toHaveLength(1);
    expect(outboxFor(`${SITE}|2026-11-18`)?.days).toEqual(days);
    expect(localStorage.getItem('mosaid.v1.pointage.outbox')).toContain('00000000-0000-4000-8000-00000000e001');
  });

  it('keeps only ids, states and minutes: no name, no PIN', () => {
    enqueue(entry());
    const raw = localStorage.getItem('mosaid.v1.pointage.outbox')!;
    expect(raw).not.toMatch(/pin|cin|name|salary|rate/i);
  });

  it('a newer roll call of the same site and day replaces the older one', () => {
    enqueue(entry());
    enqueue(entry({ clientEventId: '00000000-0000-4000-8000-00000000e002' }));
    expect(outboxEntries().map((e) => e.clientEventId)).toEqual(['00000000-0000-4000-8000-00000000e002']);
  });

  it('still no network: the entry stays; network back: sent once with the first event id, then gone', async () => {
    enqueue(entry());
    resetOutbox();
    const down = client(() => Promise.reject(new ApiFailure(0, 'network')));
    expect(await flushOutbox(down, 'Samir')).toEqual({ sent: [], refused: [], kept: 1 });
    expect(outboxEntries()).toHaveLength(1);
    const up = client(() => Promise.resolve({ id: 's1' }));
    const out = await flushOutbox(up, 'Samir');
    expect(out.sent).toEqual([`${SITE}|2026-11-18`]);
    expect(up.callOp).toHaveBeenCalledTimes(1);
    expect(up.callOp.mock.calls[0]![1]).toMatchObject({ clientEventId: '00000000-0000-4000-8000-00000000e001', deviceAt: '2026-11-18T09:00:00.000Z', projectId: SITE, workDate: '2026-11-18', days });
    expect(outboxEntries()).toHaveLength(0);
    expect(localStorage.getItem('mosaid.v1.pointage.outbox')).toBe('[]');
    await flushOutbox(up, 'Samir');
    expect(up.callOp).toHaveBeenCalledTimes(1); // nothing left: never a second send
  });

  it('two flushes at once send once', async () => {
    enqueue(entry());
    const up = client(() => new Promise((r) => setTimeout(() => r({ id: 's1' }), 20)));
    await Promise.all([flushOutbox(up, 'Samir'), flushOutbox(up, 'Samir')]);
    expect(up.callOp).toHaveBeenCalledTimes(1);
  });

  it('a refusal certain to have written nothing drops the entry and says so; another person\'s entry is not sent', async () => {
    enqueue(entry());
    enqueue(entry({ key: 'other|2026-11-18', who: 'Karim' }));
    const refuse = client(() => Promise.reject(new ApiFailure(409, 'invalid_transition')));
    const out = await flushOutbox(refuse, 'Samir');
    expect(out.refused).toEqual([`${SITE}|2026-11-18`]);
    expect(out.kept).toBe(1);
    expect(outboxEntries().map((e) => e.who)).toEqual(['Karim']);
  });

  it('an entry older than 8 days is not kept', () => {
    enqueue(entry());
    const stored = JSON.parse(localStorage.getItem('mosaid.v1.pointage.outbox')!) as { queuedAt: string }[];
    stored[0]!.queuedAt = new Date(Date.now() - 9 * 24 * 3600 * 1000).toISOString();
    localStorage.setItem('mosaid.v1.pointage.outbox', JSON.stringify(stored));
    resetOutbox();
    expect(outboxEntries()).toHaveLength(0);
  });

  it('after a reload the same marks sent by hand carry the first event id and clock (adoptQueued + withEvent)', async () => {
    enqueue(entry());
    resetOutbox();
    adoptQueued(outboxFor(`${SITE}|2026-11-18`)!);
    let seen: [string, string] | null = null;
    await withEvent(`save|${SITE}|2026-11-18|${JSON.stringify(days)}`, (id, stamp) => {
      seen = [id, stamp];
      return Promise.resolve(1);
    });
    expect(seen).toEqual(['00000000-0000-4000-8000-00000000e001', '2026-11-18T09:00:00.000Z']);
  });
});

it.each([true, false])('a delayed acknowledgement cannot clear the replacement (success = %s)', async success => {
  const original = entry({ expectedRevision: 4, proofPhotoPath: 'file:' + E1 });
  enqueue(original);
  const fake = client(async () => {
    enqueue(entry({ clientEventId: 'next', expectedRevision: 5 }));
    if (!success) throw new ApiFailure(409, 'invalid_transition');
    return { id: 's' };
  });
  await flushOutbox(fake, 'Samir');
  expect(fake.callOp.mock.calls[0]![1]).toMatchObject({ expectedRevision: 4, proofPhotoPath: 'file:' + E1 });
  resetOutbox();
  expect(outboxFor(original.key)?.clientEventId).toBe('next');
});

it('keeps a conflicting local copy and stops automatic retries', async () => {
  enqueue(entry({ expectedRevision: 1 }));
  const fake = client(async () => { throw new ApiFailure(409, 'stale'); });
  await flushOutbox(fake, 'Samir');
  resetOutbox();
  await flushOutbox(fake, 'Samir');
  expect(fake.callOp).toHaveBeenCalledTimes(1);
  expect(outboxEntries()[0]).toMatchObject({ conflict: true, days });
});

it('reports quota failure and retains editable data in memory', () => {
  const writer = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new DOMException('full', 'QuotaExceededError'); });
  try {
    expect(enqueue(entry())).toBe(false);
    expect(outboxEntries()[0]?.days).toEqual(days);
  } finally { writer.mockRestore(); }
});
