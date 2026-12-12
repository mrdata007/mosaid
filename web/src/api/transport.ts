// How a request reaches the API. The web app uses `cookieTransport` (session in an httpOnly cookie the
// script cannot read, plan W-D3); the phone wrap later uses `bearerTransport` with the secret kept in the
// OS keychain; tests and Playwright use `fixtureTransport`. No transport ever stores a token.
import type { OpDef, OpInput, OpOutput } from '@erp/contract';
import { ApiFailure } from './errors';
import { searchFold, searchMatch } from '../lib/search-fold';
import { isStandalone } from '../pwa/platform';

export interface Answer {
  status: number;
  body: unknown;
  headers?: Headers;
}

export interface Transport {
  /** Throws only when no answer came back (offline, DNS): the client turns that into `network`. */
  post(path: string, body: unknown, headers?: Record<string, string>, signal?: AbortSignal): Promise<Answer>;
  get(path: string, signal?: AbortSignal): Promise<Answer>;
  /** Raw bytes (POST /v1/files: a scan / photo). Optional: a transport without it cannot attach files. */
  upload?(path: string, file: Blob, signal?: AbortSignal): Promise<Answer>;
}

/** API base: empty = same origin (web). VITE_API_BASE is set only for the phone build. */
export function apiBase(): string {
  return import.meta.env.VITE_API_BASE ?? '';
}

async function readBody(res: Response): Promise<unknown> {
  if (res.ok && res.headers?.get('content-type')?.split(';')[0] === 'application/pdf') return res.blob();
  const text = await res.text();
  if (text === '') return null;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    // an XML document (the UBL download) is kept as its text; any other non-JSON answer stays null
    return /xml/i.test(res.headers?.get('content-type') ?? '') ? text : null;
  }
}

interface TransportOptions {
  base?: string;
  fetch?: typeof fetch;
  timeoutMs?: number;
  uploadTimeoutMs?: number;
}

// A timeout can happen after commit. Retain the network failure category so callers keep
// their mutation id. Race the entire answer (including body reads and phone credentials).
function httpTransport(opts: TransportOptions, credentials: RequestCredentials, headersFor: () => Record<string, string> | Promise<Record<string, string>>): Transport {
  const base = opts.base ?? apiBase();
  const doFetch = opts.fetch ?? globalThis.fetch.bind(globalThis);
  async function send(path: string, init: RequestInit, caller?: AbortSignal, upload = false): Promise<Answer> {
    if (caller?.aborted) throw new ApiFailure(0, 'network', undefined, 'cancelled');
    const controller = new AbortController();
    const { signal } = controller;
    const cancel = () => controller.abort(new ApiFailure(0, 'network', undefined, 'cancelled'));
    caller?.addEventListener('abort', cancel, { once: true });
    const ms = upload ? opts.uploadTimeoutMs ?? 120_000 : opts.timeoutMs ?? 30_000;
    const timer = setTimeout(() => controller.abort(new ApiFailure(0, 'network', undefined, 'timeout')), ms);
    const interrupted = new Promise<never>((_, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason), { once: true });
    });
    async function execute() {
      const headers = { ...init.headers, ...(await headersFor()) };
      signal.throwIfAborted();
      const res = await doFetch(base + path, { ...init, credentials, cache: 'no-store', headers, signal });
      return { status: res.status, body: await readBody(res), headers: res.headers };
    }
    try {
      return await Promise.race([interrupted, execute()]);
    } finally {
      clearTimeout(timer);
      caller?.removeEventListener('abort', cancel);
    }
  }
  return {
    post: (path, body, headers, signal) => send(path, {
      method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    }, signal),
    get: (path, signal) => send(path, { method: 'GET' }, signal),
    upload: (path, file, signal) => send(path, {
      method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: file,
    }, signal, true),
  };
}

export function cookieTransport(opts: TransportOptions = {}): Transport {
  return httpTransport(opts, 'same-origin', () => ({
    Accept: 'application/json', 'X-Mosaid-Web': '1', ...(isStandalone() && { 'X-Mosaid-Display': 'standalone' }),
  }));
}

/** Phones read the token from secure storage for each call and never keep it here. */
export function bearerTransport(opts: TransportOptions & { base: string; getToken: () => Promise<string | null> }): Transport {
  return httpTransport(opts, 'omit', async () => {
    const token = await opts.getToken();
    return { Accept: 'application/json', ...(token && { Authorization: 'Bearer ' + token }) };
  });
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

/** Answers for the non-op routes (login pages): key "GET /v1/web/session", "POST /v1/web/login", … */
export type RouteFixtures = Record<string, Answer | Answer[] | ((body: unknown) => Answer)>;

export interface FixtureTransport extends Transport {
  /** Every call received, in order: op name (or "METHOD path") + body as sent. */
  readonly calls: { name: string; input: unknown; headers?: Record<string, string> }[];
}

/**
 * Answers `/v1/op/<name>` from fixtures and other paths from `routes`. Several entries for the same op
 * (or an array for a route) answer in turn, the last one repeats; e.g.
 * [failure(op, 401, 'pin_required'), fixture(op, ...)] for the step-up retry.
 */
export function fixtureTransport(entries: readonly FixtureEntry[], routes: RouteFixtures = {}): FixtureTransport {
  const queues = new Map<string, FixtureEntry[]>();
  for (const e of entries) queues.set(e.op.name, [...(queues.get(e.op.name) ?? []), e]);
  const routeQueues = new Map<string, Answer[] | ((body: unknown) => Answer)>();
  for (const [k, v] of Object.entries(routes)) routeQueues.set(k, typeof v === 'function' ? v : Array.isArray(v) ? [...v] : [v]);
  const calls: FixtureTransport['calls'] = [];

  const route = (key: string, body: unknown): Answer => {
    calls.push({ name: key, input: body });
    const r = routeQueues.get(key);
    if (!r) return { status: 404, body: { code: 'not_found' } };
    if (typeof r === 'function') return r(body);
    return (r.length > 1 ? r.shift() : r[0]) ?? { status: 404, body: { code: 'not_found' } };
  };

  return {
    calls,
    async post(path, body, headers) {
      if (!path.startsWith('/v1/op/')) return route(`POST ${path}`, body);
      const name = decodeURIComponent(path.replace(/^\/v1\/op\//, ''));
      calls.push({ name, input: body, ...(headers && { headers }) });
      const queue = queues.get(name);
      const entry = queue && (queue.length > 1 ? queue.shift() : queue[0]);
      if (!entry) return derivedItemsAnswer(queues, name, body) ?? { status: 404, body: { code: 'unknown_op' } };
      return entry.answer(body);
    },
    async get(path) {
      const key = `GET ${path}`;
      // A fixture without query parameters also models older servers that ignore capability flags.
      return route(routeQueues.has(key) ? key : key.split('?', 1)[0]!, undefined);
    },
    async upload(path, file) {
      return route(`POST ${path.split('?')[0]}`, { query: path.split('?')[1] ?? '', bytes: file.size });
    },
  };
}

// ---- items.pick / items.names from an items.list fixture (W3-C) --------------------------------------------

type ListItem = { id: string; code: string; name: string; baseUnitId: string; active: boolean; tracksBatches?: boolean };
type Queues = ReadonlyMap<string, FixtureEntry[]>;

/** The answer the op's latest fixture gives (the one that repeats), without using up a queued one. */
function peek(queues: Queues, op: string, input: unknown): Answer | null {
  const q = queues.get(op);
  const e = q?.[q.length - 1];
  return e ? e.answer(input) : null;
}

/**
 * A fixture server with items.list but no items.pick / items.names (every server written before W3-C) answers
 * them from its items.list rows, as the database does (0721): active items whose code or name holds every typed
 * word (accents and case ignored), exact code first, then code / name starting with the text, then by name; each
 * hit with the server's items.packaging answer, or the base unit alone (its code from units.list).
 */
function derivedItemsAnswer(queues: Queues, name: string, body: unknown): Answer | null {
  if (name !== 'items.pick' && name !== 'items.names') return null;
  const list = peek(queues, 'items.list', {});
  if (!list) return null;
  if (list.status !== 200) return list;
  const rows = (list.body as { data: ListItem[] }).data;
  if (name === 'items.names') {
    const ids = new Set((body as { ids: string[] }).ids);
    const hits = rows.filter((r) => ids.has(r.id)).map((r) => ({ id: r.id, code: r.code, name: r.name }));
    return { status: 200, body: { data: hits.sort((a, b) => (a.code < b.code ? -1 : a.code > b.code ? 1 : 0)) } };
  }
  const { text = '', limit = 20 } = body as { text?: string; limit?: number };
  const t = searchFold(text.trim());
  const rank = (r: ListItem) => [r.code.toLowerCase() === text.trim().toLowerCase() ? 0 : 1, searchFold(r.code).startsWith(t) ? 0 : 1, searchFold(r.name).startsWith(t) ? 0 : 1];
  const order = (a: ListItem, b: ListItem) => {
    const [x, y] = [rank(a), rank(b)];
    for (let i = 0; i < x.length; i++) if (x[i] !== y[i]) return x[i]! - y[i]!;
    return a.name.toLowerCase() < b.name.toLowerCase() ? -1 : a.name.toLowerCase() > b.name.toLowerCase() ? 1 : 0;
  };
  const units = peek(queues, 'units.list', {});
  const unitCode = (id: string) => (units?.status === 200 ? ((units.body as { data: { id: string; code: string }[] }).data.find((u) => u.id === id)?.code ?? '') : '');
  const packaging = (r: ListItem) => {
    const a = peek(queues, 'items.packaging', { itemId: r.id });
    const p = a?.status === 200 ? (a.body as { data: unknown }).data : null;
    return p ?? { itemId: r.id, baseUnitId: r.baseUnitId, baseUnitCode: unitCode(r.baseUnitId), weightGrams: null, packagings: [], barcodes: [] };
  };
  const hits = rows
    .filter((r) => r.active && searchMatch(`${r.code} ${r.name}`, text))
    .sort(order)
    .slice(0, limit)
    .map((r) => ({ id: r.id, code: r.code, name: r.name, baseUnitId: r.baseUnitId, tracksBatches: r.tracksBatches === true, packaging: packaging(r) }));
  return { status: 200, body: { data: hits } };
}
