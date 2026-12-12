import { devicesRevoke, meCompany, mePermissions } from '@erp/contract';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createClient } from '../client';
import { ApiFailure } from '../errors';
import { bearerTransport, cookieTransport, failure, fixture, fixtureTransport, type Transport } from '../transport';
import { DEMO_PERMISSIONS, demoFixtures } from '../../apps/fixtures';

const DEVICE = '00000000-0000-4000-8000-000000000003';

async function failureOf(p: Promise<unknown>): Promise<ApiFailure> {
  try {
    await p;
  } catch (e) {
    expect(e).toBeInstanceOf(ApiFailure);
    return e as ApiFailure;
  }
  throw new Error('expected a failure');
}

/** A transport that answers one raw { status, body } to every call. */
function raw(status: number, body: unknown): Transport & { count: number } {
  const t = {
    count: 0,
    async post() {
      t.count += 1;
      return { status, body };
    },
    async get() {
      t.count += 1;
      return { status, body };
    },
  };
  return t;
}

describe('callOp', () => {
  it('success: returns the parsed output', async () => {
    const client = createClient(fixtureTransport(demoFixtures()));
    await expect(client.callOp(mePermissions, {})).resolves.toEqual(DEMO_PERMISSIONS);
    const company = await client.callOp(meCompany, {});
    expect(company.name).toBe('Atelier Démo');
  });

  it('parses the input before sending: a bad input never leaves the browser', async () => {
    const t = fixtureTransport([fixture(devicesRevoke, { ok: true })]);
    const client = createClient(t);
    // Deliberately wrong at run time (not a uuid); the type is right, the schema refuses it.
    const f = await failureOf(client.callOp(devicesRevoke, { deviceId: 'not-a-uuid' }));
    expect(f).toMatchObject({ status: 0, code: 'invalid_input' });
    expect(t.calls).toEqual([]);
  });

  it('sends the parsed input to /v1/op/<name>', async () => {
    const t = fixtureTransport([fixture(devicesRevoke, { ok: true })]);
    await createClient(t).callOp(devicesRevoke, { deviceId: DEVICE });
    expect(t.calls).toEqual([{ name: 'devices.revoke', input: { deviceId: DEVICE } }]);
  });

  it('401 no_session: session goes to signed_out, no retry', async () => {
    const onSignedOut = vi.fn();
    const requestStepUp = vi.fn(async () => true);
    const t = fixtureTransport([failure(mePermissions, 401, 'no_session')]);
    const f = await failureOf(createClient(t, { onSignedOut, requestStepUp }).callOp(mePermissions, {}));
    expect(f).toMatchObject({ status: 401, code: 'no_session' });
    expect(onSignedOut).toHaveBeenCalledTimes(1);
    expect(requestStepUp).not.toHaveBeenCalled();
    expect(t.calls).toHaveLength(1);
  });

  it('401 pin_required: opens the step-up dialog, then retries once and succeeds', async () => {
    const requestStepUp = vi.fn(async () => true);
    const t = fixtureTransport([failure(devicesRevoke, 401, 'pin_required'), fixture(devicesRevoke, { ok: true })]);
    await expect(createClient(t, { requestStepUp }).callOp(devicesRevoke, { deviceId: DEVICE })).resolves.toEqual({ ok: true });
    expect(requestStepUp).toHaveBeenCalledTimes(1);
    expect(t.calls).toHaveLength(2);
  });

  it('401 pin_required twice: retries only once', async () => {
    const requestStepUp = vi.fn(async () => true);
    const t = fixtureTransport([failure(devicesRevoke, 401, 'pin_required')]);
    const f = await failureOf(createClient(t, { requestStepUp }).callOp(devicesRevoke, { deviceId: DEVICE }));
    expect(f.code).toBe('pin_required');
    expect(requestStepUp).toHaveBeenCalledTimes(1);
    expect(t.calls).toHaveLength(2);
  });

  it('401 pin_required, PIN dialog cancelled: no retry', async () => {
    const requestStepUp = vi.fn(async () => false);
    const t = fixtureTransport([failure(devicesRevoke, 401, 'pin_required'), fixture(devicesRevoke, { ok: true })]);
    const f = await failureOf(createClient(t, { requestStepUp }).callOp(devicesRevoke, { deviceId: DEVICE }));
    expect(f.code).toBe('pin_required');
    expect(t.calls).toHaveLength(1);
  });

  it('401 pin_required, then the session expired during the dialog: signed_out', async () => {
    const onSignedOut = vi.fn();
    const t = fixtureTransport([failure(devicesRevoke, 401, 'pin_required'), failure(devicesRevoke, 401, 'no_session')]);
    const f = await failureOf(createClient(t, { onSignedOut, requestStepUp: async () => true }).callOp(devicesRevoke, { deviceId: DEVICE }));
    expect(f.code).toBe('no_session');
    expect(onSignedOut).toHaveBeenCalledTimes(1);
  });

  it('401 without hooks: pin_required is simply a failure', async () => {
    const t = fixtureTransport([failure(devicesRevoke, 401, 'pin_required')]);
    const f = await failureOf(createClient(t).callOp(devicesRevoke, { deviceId: DEVICE }));
    expect(f).toMatchObject({ status: 401, code: 'pin_required' });
  });

  it.each([
    [403, 'forbidden_role'],
    [404, 'not_found'],
    [409, 'not_live'],
    [409, 'check_required'],
    [400, 'invalid_input'],
    [429, 'rate_limited'],
  ] as const)('%i %s -> ApiFailure with that code', async (status, code) => {
    const onSignedOut = vi.fn();
    const t = raw(status, { code });
    const f = await failureOf(createClient(t, { onSignedOut }).callOp(mePermissions, {}));
    expect(f).toMatchObject({ status, code });
    expect(f.requestId).toBeUndefined();
    expect(onSignedOut).not.toHaveBeenCalled();
    expect(t.count).toBe(1);
  });

  it('500 internal keeps the requestId', async () => {
    const f = await failureOf(createClient(raw(500, { code: 'internal', requestId: 'req-42' })).callOp(mePermissions, {}));
    expect(f).toMatchObject({ status: 500, code: 'internal', requestId: 'req-42' });
  });

  it('a code the contract does not list -> unknown_code (generic red picture)', async () => {
    const f = await failureOf(createClient(raw(403, { code: 'something_new' })).callOp(mePermissions, {}));
    expect(f).toMatchObject({ status: 403, code: 'unknown_code' });
  });

  it('an error page that is not JSON -> unknown_code with its status', async () => {
    const f = await failureOf(createClient(raw(502, null)).callOp(mePermissions, {}));
    expect(f).toMatchObject({ status: 502, code: 'unknown_code' });
  });

  it('network error -> network', async () => {
    const offline: Transport = {
      post: () => Promise.reject(new TypeError('Failed to fetch')),
      get: () => Promise.reject(new TypeError('Failed to fetch')),
    };
    const f = await failureOf(createClient(offline).callOp(mePermissions, {}));
    expect(f).toMatchObject({ status: 0, code: 'network' });
  });

  it('answer that breaks the output schema -> bad_answer', async () => {
    const f = await failureOf(createClient(raw(200, { data: [1, 2, 3] })).callOp(mePermissions, {}));
    expect(f).toMatchObject({ status: 200, code: 'bad_answer' });
  });

  it('answer without the { data } envelope -> bad_answer', async () => {
    const f = await failureOf(createClient(raw(200, ['sales.view'])).callOp(mePermissions, {}));
    expect(f.code).toBe('bad_answer');
  });
});

describe('fixtureTransport', () => {
  it('refuses a fixture that does not match the op output schema', () => {
    // @ts-expect-error wrong shape on purpose: the type check and the schema both refuse it
    expect(() => fixture(meCompany, { id: 'x', name: 1 })).toThrow();
  });

  it('function fixtures are checked on each call by the op output schema', async () => {
    const client = createClient(fixtureTransport([fixture(mePermissions, () => [42] as unknown as string[])]));
    const f = await failureOf(client.callOp(mePermissions, {}));
    expect(f.code).toBe('bad_answer');
  });

  it('unknown op -> 404 unknown_op', async () => {
    const f = await failureOf(createClient(fixtureTransport([])).callOp(mePermissions, {}));
    expect(f).toMatchObject({ status: 404, code: 'unknown_op' });
  });
});

describe('cookieTransport', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('POSTs same-origin with X-Mosaid-Web: 1 and no Authorization header', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ data: ['sales.view'] }), { status: 200 }));
    const client = createClient(cookieTransport({ base: '', fetch: fetchMock as unknown as typeof fetch }));
    await expect(client.callOp(mePermissions, {})).resolves.toEqual(['sales.view']);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('/v1/op/me.permissions');
    expect(init.method).toBe('POST');
    expect(init.credentials).toBe('same-origin');
    const headers = init.headers as Record<string, string>;
    expect(headers['X-Mosaid-Web']).toBe('1');
    expect(headers.Authorization).toBeUndefined();
    expect(init.body).toBe('{}');
  });

  it('a fetch that throws becomes network', async () => {
    const fetchMock = vi.fn(async () => {
      throw new TypeError('Failed to fetch');
    });
    const client = createClient(cookieTransport({ base: '', fetch: fetchMock as unknown as typeof fetch }));
    const f = await failureOf(client.callOp(mePermissions, {}));
    expect(f.code).toBe('network');
  });

  it('stores nothing in the browser (no token anywhere script can read)', async () => {
    localStorage.clear();
    sessionStorage.clear();
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ data: ['sales.view'] }), { status: 200 }));
    const client = createClient(cookieTransport({ base: '', fetch: fetchMock as unknown as typeof fetch }));
    await client.callOp(mePermissions, {});
    expect(localStorage.length).toBe(0);
    expect(sessionStorage.length).toBe(0);
    expect(document.cookie).toBe('');
  });
});

describe('transport deadlines', () => {
  afterEach(() => vi.useRealTimers());

  it('aborts an unanswered mutation once, leaving the outcome ambiguous', async () => {
    vi.useFakeTimers();
    const fetch = vi.fn<typeof globalThis.fetch>(() => new Promise(() => {}));
    const client = createClient(cookieTransport({ fetch, timeoutMs: 30 }));
    const failure = failureOf(client.callOp(devicesRevoke, { deviceId: DEVICE }));
    await vi.advanceTimersByTimeAsync(31);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(fetch.mock.calls[0]?.[1]?.signal?.aborted).toBe(true);
    expect(await failure).toMatchObject({ code: 'network', detail: 'timeout' });
  });

  it('covers a stalled response body and allows a separate upload deadline', async () => {
    vi.useFakeTimers();
    const fetch = vi.fn<typeof globalThis.fetch>(async () => new Response(new ReadableStream()));
    const t = cookieTransport({ fetch, timeoutMs: 10, uploadTimeoutMs: 50 });
    const get = expect(t.get('/read')).rejects.toMatchObject({ detail: 'timeout' });
    const upload = expect(t.upload!('/write', new Blob())).rejects.toMatchObject({ detail: 'timeout' });
    await vi.advanceTimersByTimeAsync(12);
    await get;
    expect(fetch.mock.calls[1]?.[1]?.signal?.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(40);
    await upload;
    expect(vi.getTimerCount()).toBe(0);
  });

  it('cancels before dispatch, including while waiting for the phone keychain', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>();
    const controller = new AbortController();
    const t = bearerTransport({ base: '', fetch, getToken: async () => null });
    const answer = t.get('/read', controller.signal);
    controller.abort();
    await expect(answer).rejects.toMatchObject({ detail: 'cancelled' });
    await expect(t.post('/write', {}, undefined, controller.signal)).rejects.toMatchObject({ detail: 'cancelled' });
    expect(fetch).not.toHaveBeenCalled();
  });
});
