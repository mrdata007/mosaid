// How a request reaches the API. The web app uses `cookieTransport` (session in an httpOnly cookie the
// script cannot read, plan W-D3); the phone wrap later uses `bearerTransport` with the secret kept in the
// OS keychain; tests and Playwright use `fixtureTransport`. No transport ever stores a token.
import type { OpDef, OpInput, OpOutput } from '@erp/contract';

export interface Answer {
  status: number;
  body: unknown;
}

export interface Transport {
  /** Throws only when no answer came back (offline, DNS): the client turns that into `network`. */
  post(path: string, body: unknown): Promise<Answer>;
}

/** API base: empty = same origin (web). VITE_API_BASE is set only for the phone build. */
export function apiBase(): string {
  return import.meta.env.VITE_API_BASE ?? '';
}

async function readBody(res: Response): Promise<unknown> {
  const text = await res.text();
  if (text === '') return null;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return null;
  }
}

export function cookieTransport(opts: { base?: string; fetch?: typeof fetch } = {}): Transport {
  const base = opts.base ?? apiBase();
  const doFetch = opts.fetch ?? globalThis.fetch.bind(globalThis);
  return {
    async post(path, body) {
      const res = await doFetch(`${base}${path}`, {
        method: 'POST',
        credentials: 'same-origin',
        cache: 'no-store',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json', 'X-Mosaid-Web': '1' },
        body: JSON.stringify(body),
      });
      return { status: res.status, body: await readBody(res) };
    },
  };
}

/** Phones (later): the token is read from secure storage for each call and never kept here. */
export function bearerTransport(opts: { base: string; getToken: () => Promise<string | null>; fetch?: typeof fetch }): Transport {
  const doFetch = opts.fetch ?? globalThis.fetch.bind(globalThis);
  return {
    async post(path, body) {
      const token = await opts.getToken();
      const headers: Record<string, string> = { 'Content-Type': 'application/json', Accept: 'application/json' };
      if (token) headers.Authorization = `Bearer ${token}`;
      const res = await doFetch(`${opts.base}${path}`, {
        method: 'POST',
        credentials: 'omit',
        cache: 'no-store',
        headers,
        body: JSON.stringify(body),
      });
      return { status: res.status, body: await readBody(res) };
    },
  };
}

// ---- fixtures ---------------------------------------------------------------------------------

export interface FixtureEntry {
  readonly op: OpDef;
  /** Answer for one call. Success data has been parsed by the op's output schema. */
  readonly answer: (input: unknown) => Answer;
}

/**
 * A success fixture. The value is parsed by `op.output` right here, so a fixture that drifts from the
 * contract fails when the test file loads, not later on screen. A function fixture is checked on each
 * call by the same schema inside callOp: a drifting answer comes out as `bad_answer`.
 */
export function fixture<T extends OpDef>(op: T, output: OpOutput<T> | ((input: OpInput<T>) => OpOutput<T>)): FixtureEntry {
  if (typeof output === 'function') {
    const make = output as (input: OpInput<T>) => OpOutput<T>;
    return { op, answer: (input) => ({ status: 200, body: { data: make(input as OpInput<T>) } }) };
  }
  const data: unknown = op.output.parse(output);
  return { op, answer: () => ({ status: 200, body: { data } }) };
}

/** A failure fixture: the API answers `status` with `{ code, requestId? }`. */
export function failure(op: OpDef, status: number, code: string, requestId?: string): FixtureEntry {
  const body = requestId ? { code, requestId } : { code };
  return { op, answer: () => ({ status, body }) };
}

export interface FixtureTransport extends Transport {
  /** Every call received, in order (op name + input as sent). */
  readonly calls: { name: string; input: unknown }[];
}

/**
 * Answers `/v1/op/<name>` from fixtures. Several entries for the same op answer in turn (the last one
 * repeats), e.g. [failure(op, 401, 'pin_required'), fixture(op, ...)] for the step-up retry.
 */
export function fixtureTransport(entries: readonly FixtureEntry[]): FixtureTransport {
  const queues = new Map<string, FixtureEntry[]>();
  for (const e of entries) queues.set(e.op.name, [...(queues.get(e.op.name) ?? []), e]);
  const calls: { name: string; input: unknown }[] = [];
  return {
    calls,
    async post(path, body) {
      const name = decodeURIComponent(path.replace(/^\/v1\/op\//, ''));
      calls.push({ name, input: body });
      const queue = queues.get(name);
      const entry = queue && (queue.length > 1 ? queue.shift() : queue[0]);
      if (!entry) return { status: 404, body: { code: 'unknown_op' } };
      return entry.answer(body);
    },
  };
}
