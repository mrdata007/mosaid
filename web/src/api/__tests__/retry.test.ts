// One quiet retry after a dropped request (live 2026-12-14: saving a supplier bill, one request failed with
// ERR_CONNECTION_CLOSED while the others worked, and the screen showed the full « Pas de connexion » card).
//   read                          -> asked once more after a short pause
//   write with a clientEventId    -> asked once more (the server answers a replay with the first result)
//   any other write               -> never sent twice by itself
//   second failure                -> the network failure reaches the screen (its card)
//   browser offline               -> the failure at once, nothing sent again
import { bankAccountsDeactivate, devicesRevoke, mePermissions } from '@erp/contract';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createClient, NETWORK_RETRY_DELAY_MS, replaySafe } from '../client';
import { ApiFailure } from '../errors';
import { cookieTransport, type Answer, type Transport } from '../transport';

const ID = '00000000-0000-4000-8000-000000000003';
const EVENT = '00000000-0000-4000-8000-0000000000e1';

/** A transport whose answers are scripted per call: 'drop' = no HTTP answer (the fetch throws). */
function scripted(steps: ('drop' | Answer)[]): Transport & { calls: { path: string; body: unknown }[] } {
  const calls: { path: string; body: unknown }[] = [];
  const next = (path: string, body: unknown): Promise<Answer> => {
    calls.push({ path, body });
    const step = steps[Math.min(calls.length - 1, steps.length - 1)]!;
    return step === 'drop' ? Promise.reject(new TypeError('Failed to fetch')) : Promise.resolve(step);
  };
  return { calls, post: (path, body) => next(path, body), get: (path) => next(path, undefined) };
}

const ok = (data: unknown): Answer => ({ status: 200, body: { data } });

async function failureOf(p: Promise<unknown>): Promise<ApiFailure> {
  try {
    await p;
  } catch (e) {
    expect(e).toBeInstanceOf(ApiFailure);
    return e as ApiFailure;
  }
  throw new Error('expected a failure');
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('replaySafe', () => {
  it('reads (contract list) and writes with a clientEventId only', () => {
    expect(replaySafe(mePermissions, {})).toBe(true);
    expect(replaySafe(bankAccountsDeactivate, { clientEventId: EVENT, accountId: ID })).toBe(true);
    expect(replaySafe(devicesRevoke, { deviceId: ID })).toBe(false);
    expect(replaySafe(bankAccountsDeactivate, { clientEventId: null, accountId: ID })).toBe(false);
    expect(replaySafe(bankAccountsDeactivate, { clientEventId: '', accountId: ID })).toBe(false);
  });
});

describe('one quiet retry after a dropped request', () => {
  it('a read is asked once more after the pause, and succeeds', async () => {
    vi.useFakeTimers();
    const t = scripted(['drop', ok(['sales.view'])]);
    const result = createClient(t).callOp(mePermissions, {});
    await vi.advanceTimersByTimeAsync(NETWORK_RETRY_DELAY_MS - 1);
    expect(t.calls).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    await expect(result).resolves.toEqual(['sales.view']);
    expect(t.calls).toHaveLength(2);
  });

  it('a write with a clientEventId is sent once more with the same body (same event id)', async () => {
    const t = scripted(['drop', ok({ id: ID })]);
    const input = { clientEventId: EVENT, accountId: ID };
    await expect(createClient(t, {}, { retryDelayMs: 0 }).callOp(bankAccountsDeactivate, input)).resolves.toEqual({ id: ID });
    expect(t.calls).toHaveLength(2);
    expect(t.calls[1]!.body).toEqual(t.calls[0]!.body);
    expect((t.calls[1]!.body as { clientEventId: string }).clientEventId).toBe(EVENT);
  });

  it('a write without an idempotency key is never sent twice', async () => {
    const t = scripted(['drop', ok({ ok: true })]);
    const f = await failureOf(createClient(t, {}, { retryDelayMs: 0 }).callOp(devicesRevoke, { deviceId: ID }));
    expect(f).toMatchObject({ status: 0, code: 'network' });
    expect(t.calls).toHaveLength(1);
  });

  it('when the retry fails too, the network failure reaches the screen (its "Pas de connexion" card)', async () => {
    const t = scripted(['drop', 'drop', ok(['sales.view'])]);
    const f = await failureOf(createClient(t, {}, { retryDelayMs: 0 }).callOp(mePermissions, {}));
    expect(f).toMatchObject({ status: 0, code: 'network' });
    expect(t.calls).toHaveLength(2);
  });

  it('offline: the failure comes at once, nothing is sent again', async () => {
    vi.stubGlobal('navigator', { ...navigator, onLine: false });
    const t = scripted(['drop', ok(['sales.view'])]);
    const f = await failureOf(createClient(t, {}, { retryDelayMs: 0 }).callOp(mePermissions, {}));
    expect(f).toMatchObject({ status: 0, code: 'network' });
    expect(t.calls).toHaveLength(1);
  });

  it('going offline during the pause stops the retry', async () => {
    let online = true;
    const t = scripted(['drop', ok(['sales.view'])]);
    const p = createClient(t, {}, { retryDelayMs: 5, online: () => online }).callOp(mePermissions, {});
    online = false;
    expect(await failureOf(p)).toMatchObject({ code: 'network' });
    expect(t.calls).toHaveLength(1);
  });

  it('an HTTP answer (5xx, 4xx) is never retried here: only a request that got no answer', async () => {
    const t = scripted([{ status: 503, body: { code: 'unavailable' } }, ok(['sales.view'])]);
    const f = await failureOf(createClient(t, {}, { retryDelayMs: 0 }).callOp(mePermissions, {}));
    expect(f.status).toBe(503);
    expect(t.calls).toHaveLength(1);
  });

  it('a request the caller cancelled is not retried', async () => {
    const controller = new AbortController();
    const fetch = vi.fn<typeof globalThis.fetch>(() => new Promise(() => {}));
    const p = createClient(cookieTransport({ fetch }), {}, { retryDelayMs: 0 }).callOp(mePermissions, {}, controller.signal);
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
    controller.abort();
    expect(await failureOf(p)).toMatchObject({ code: 'network', detail: 'cancelled' });
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('a real dropped fetch (cookie transport) on a read is retried once and succeeds', async () => {
    let n = 0;
    const fetch = vi.fn<typeof globalThis.fetch>(async () => {
      n += 1;
      if (n === 1) throw new TypeError('net::ERR_CONNECTION_CLOSED');
      return new Response(JSON.stringify({ data: ['sales.view'] }), { status: 200 });
    });
    await expect(createClient(cookieTransport({ base: '', fetch }), {}, { retryDelayMs: 0 }).callOp(mePermissions, {})).resolves.toEqual(['sales.view']);
    expect(fetch).toHaveBeenCalledTimes(2);
  });
});
