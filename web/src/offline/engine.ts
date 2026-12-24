// Work without internet (docs/offline.md). Loaded only where the session says pwa 'on' (server PWA_MODE and the company's
// switch) or where this browser still holds something of an earlier time.
//   reads   the server's answer, kept as a copy (policy.ts); with no answer, or none within SLOW_MS, the copy.
//   writes  sendOrKeep: sent as usual; with no answer, kept (outbox) and sent later, in the order they were made, each with
//           its first event id: the server answers a repeat with the first result, so nothing counts twice.
//   the server stays the only authority: it checks stock, rights and the figure the person saw when the work arrives. What it
//   refuses is never dropped: it waits under "to check" until the person decides.
// Kept work belongs to one person in one company (person key): nobody else can send it, and signing out does not lose it.
import { mePermissions, siteRequestsDraft, siteStockCount, siteStockUse, stockCountsSaveLines, stockTransfer, stockTransferBatch, type OpDef, type OpInput } from '@erp/contract';
import type { ApiClient } from '../api/client';
import { ApiFailure } from '../api/errors';
import { copyKey, derive, wholeKey, withKept, type Copy } from './answers';
import { copyOf, KEEP_MS, READS } from './policy';
import type { KeepInfo, OfflineEngine, Sent } from './slot';
import type { OfflineStore } from './store';

/** The writes that may wait. Nothing that needs a PIN by itself, prints a number or moves money. */
export const KEEPABLE: ReadonlyMap<string, OpDef> = new Map(
  [siteRequestsDraft, siteStockUse, siteStockCount, stockCountsSaveLines, stockTransfer, stockTransferBatch].map((op) => [op.name, op as OpDef]),
);

export interface Kept {
  id: string;
  /** Order of making. */
  seq: number;
  /** The person key; `whoName` says who to the next person on this phone. */
  who: string;
  whoName: string;
  op: string;
  input: Record<string, unknown>;
  info: KeepInfo;
  at: string;
  status: 'waiting' | 'check';
  /** Why the server refused it. */
  code?: string;
  /** Sent at least once without an answer: it may already be written, so nothing is merged into it. */
  tried?: true;
  /** Times the server answered "internal error" (MAX_TRIES: then the person decides, the rest goes on). */
  tries?: number;
}

export interface Person {
  key: string;
  name: string;
}

export interface EngineState {
  /** False: the last call got no answer. */
  reachable: boolean;
  /** True: opened without asking the server who is signed in. */
  unconfirmed: boolean;
  person: Person | null;
  kept: readonly Kept[];
  sending: boolean;
}

export interface EngineOptions {
  store: OfflineStore;
  /** Calls that must not open the PIN dialog by themselves. */
  background: ApiClient;
  online?: () => boolean;
  now?: () => number;
  slowMs?: number;
  sendMs?: number;
  /** One tab at a time sends. */
  alone?: <T>(run: () => Promise<T>) => Promise<T | undefined>;
  /** The connection is back, or kept work was answered: the screens read again. */
  onNews?: (news: { sent: number; refused: number }) => void;
}

/** With a copy at hand, how long a read may stay without an answer. */
export const SLOW_MS = 6_000;
/** How long a write may stay without an answer before it is kept (a late answer changes nothing: same event id). */
export const SEND_MS = 12_000;

const MAX_TRIES = 5;

/** No answer from the server itself: a dropped call, a timeout, a gateway in the middle of a restart. */
export function noAnswer(e: unknown): boolean {
  return e instanceof ApiFailure && e.detail !== 'cancelled' && (e.code === 'network' || (e.status >= 502 && e.status <= 504));
}

/** Not the work's fault: try again later (busy, signed out, account paused, a server error). */
function later(e: unknown): boolean {
  return !(e instanceof ApiFailure) || noAnswer(e) || e.detail === 'cancelled' || e.status >= 500 || e.status === 429 || (e.status === 401 && e.code !== 'pin_required') || e.code === 'account_read_only' || e.code === 'account_blocked' || e.code === 'bad_answer';
}

const pause = (ms: number) => new Promise<'slow'>((resolve) => setTimeout(() => resolve('slow'), ms));

export function createEngine(opts: EngineOptions) {
  const { store, background } = opts;
  const online = opts.online ?? (() => navigator.onLine !== false);
  const now = opts.now ?? Date.now;
  const alone = opts.alone ?? (<T,>(run: () => Promise<T>) => run() as Promise<T | undefined>);
  let state: EngineState = { reachable: true, unconfirmed: false, person: null, kept: [], sending: false };
  /** Copies are kept for a person on their own phone only, never on a shared one. */
  let copies = false;
  /** False once the feature is switched off: what waits still leaves, nothing new is kept. */
  let keeps = true;
  let sendingId: string | null = null;
  const listeners = new Set<() => void>();
  const set = (next: Partial<EngineState>) => {
    state = { ...state, ...next };
    for (const l of listeners) l();
  };

  const mine = (status?: Kept['status']) => state.kept.filter((k) => k.who === state.person?.key && (!status || k.status === status));
  async function reload(): Promise<void> {
    set({ kept: (await store.all<Kept>('outbox')).sort((a, b) => a.seq - b.seq) });
  }

  function heard(ok: boolean): void {
    if (state.reachable === ok) return;
    set({ reachable: ok });
    if (ok) void flush().then((n) => n.sent + n.refused === 0 && opts.onNews?.(n));
  }
  /** Runs a call and learns from it whether the server answers. */
  async function listen<T>(ask: () => Promise<T>): Promise<T> {
    try {
      const out = await ask();
      heard(true);
      return out;
    } catch (e) {
      if (noAnswer(e)) heard(false);
      else if (e instanceof ApiFailure && e.status > 0) heard(true);
      throw e;
    }
  }

  async function save(name: string, input: unknown, data: unknown): Promise<void> {
    if (!copies || !state.person) return;
    const copy = copyOf(name, data);
    if (copy === undefined) return;
    const who = state.person.key;
    await store.put('copies', copyKey(who, name, input), { who, op: name, input, at: now(), data: copy } satisfies Copy).catch(() => undefined);
  }
  /** Every row of a place's stock or of a count sheet (warm.ts), under one key. */
  async function saveWhole(name: string, id: string, rows: unknown[]): Promise<void> {
    if (!copies || !state.person) return;
    const who = state.person.key;
    await store.put('copies', wholeKey(who, name, id), { who, op: name, input: { id }, at: now(), data: copyOf(name, rows), whole: true } satisfies Copy).catch(() => undefined);
  }
  async function saved(name: string, input: unknown): Promise<unknown> {
    if (!copies || !state.person || !READS.has(name)) return undefined;
    const who = state.person.key;
    try {
      const about = input as { locationId?: string; countId?: string };
      const exact = await store.get<Copy>('copies', copyKey(who, name, input));
      const whole = await store.get<Copy>('copies', wholeKey(who, name, about.locationId ?? about.countId ?? ''));
      const fresh = exact && exact.at > now() - KEEP_MS;
      if (fresh && !(whole && whole.at > exact.at)) return exact.data;
      const all = (await store.all<Copy>('copies')).filter((c) => c.who === who && c.at > now() - KEEP_MS);
      return derive(name, input, all) ?? (fresh ? exact.data : undefined);
    } catch {
      return undefined;
    }
  }

  async function through<T>(name: string, input: unknown, ask: () => Promise<T>): Promise<T> {
    if (!READS.has(name)) return listen(ask);
    const shown = (data: unknown) => withKept(name, input, data, mine()) as T;
    if (!online()) {
      const copy = await saved(name, input);
      if (copy !== undefined) {
        heard(false);
        return shown(copy);
      }
    }
    const asked = listen(ask).then((out) => {
      void save(name, input, out);
      return out;
    });
    try {
      const first = await Promise.race([asked, pause(opts.slowMs ?? SLOW_MS)]);
      if (first !== 'slow') return shown(first);
      const copy = await saved(name, input);
      if (copy === undefined) return shown(await asked);
      asked.catch(() => undefined);
      heard(false);
      return shown(copy);
    } catch (e) {
      if (!noAnswer(e)) throw e;
      const copy = await saved(name, input);
      if (copy === undefined) throw e;
      return shown(copy);
    }
  }

  let seq = 0;
  async function keep(op: OpDef, input: Record<string, unknown>, info: KeepInfo, tried: boolean): Promise<void> {
    const person = state.person!;
    const body = { ...input };
    if (info.seen !== undefined && op.name === siteStockCount.name) body.seenQtyBase = Number(info.seen);
    let id: string = crypto.randomUUID();
    if (op.name === stockCountsSaveLines.name) {
      const [line] = (body as OpInput<typeof stockCountsSaveLines>).lines;
      const next = line!.countedQtyBase === undefined ? line! : { ...line!, seenCountedQtyBase: info.seen == null ? null : Number(info.seen) };
      // the same line typed again before it left: one entry, still compared with what the server had at the first one
      const before = info.key ? mine('waiting').find((k) => k.info.key === info.key && !k.tried && k.id !== sendingId) : undefined;
      if (before) {
        const [old] = (before.input as unknown as OpInput<typeof stockCountsSaveLines>).lines;
        body.lines = [{ ...old, ...next, ...(old!.seenCountedQtyBase !== undefined ? { seenCountedQtyBase: old!.seenCountedQtyBase } : {}) }];
        id = before.id;
      } else body.lines = [next];
    }
    seq = Math.max(now(), seq + 1);
    const at = new Date(now()).toISOString();
    const entry: Kept = { id, seq, who: person.key, whoName: person.name, op: op.name, input: body, info, at, status: 'waiting', ...(tried ? { tried } : {}) };
    const checked = op.input.safeParse(body);
    if (!checked.success) throw new ApiFailure(0, 'invalid_input');
    await store.put('outbox', id, entry);
    await forgetOld(info.key);
    await reload();
  }
  /** Typed again: what the server had refused for the same thing no longer needs a decision. */
  async function forgetOld(key: string | undefined): Promise<void> {
    if (!key) return;
    for (const k of mine('check')) if (k.info.key === key) await store.del('outbox', k.id);
  }

  async function send<T extends OpDef>(client: ApiClient, op: T, input: OpInput<T>, info: KeepInfo): Promise<Sent<never>> {
    const parsed = op.input.safeParse(input);
    if (!parsed.success) throw new ApiFailure(0, 'invalid_input');
    if (!keeps || !state.person || !KEEPABLE.has(op.name)) return { kept: false, out: (await listen(() => client.callOp(op, input))) as never };
    const body = input as Record<string, unknown>;
    const keepNow = async (why: ApiFailure, tried: boolean): Promise<Sent<never>> => {
      try {
        await keep(op, body, info, tried);
      } catch {
        throw why; // storage full or refused: the form stays, as without this feature
      }
      return { kept: true };
    };
    // what was typed first is sent first; while nothing answers, the next try is the probe's (start.ts), not this screen's
    if (online() && state.reachable && mine('waiting').length > 0) await flush();
    if (!online() || !state.reachable || state.unconfirmed || mine('waiting').length > 0) {
      const kept = await keepNow(new ApiFailure(0, 'network'), false);
      if (online()) void flush();
      return kept;
    }
    const stop = new AbortController();
    const timer = setTimeout(() => stop.abort(), opts.sendMs ?? SEND_MS);
    try {
      const out = await listen(() => background.callOp(op, input, stop.signal));
      if (info.key) void forgetOld(info.key).then(reload);
      return { kept: false, out: out as never };
    } catch (e) {
      if (e instanceof ApiFailure && e.status === 401 && e.code === 'pin_required') return { kept: false, out: (await client.callOp(op, input)) as never };
      if (noAnswer(e) || stop.signal.aborted) {
        heard(false);
        return keepNow(e instanceof ApiFailure ? e : new ApiFailure(0, 'network'), true);
      }
      throw e;
    } finally {
      clearTimeout(timer);
    }
  }

  let flushing: Promise<{ sent: number; refused: number }> | null = null;
  /** Sends what waits, oldest first; stops at the first call without an answer. */
  function flush(): Promise<{ sent: number; refused: number }> {
    if (flushing) return flushing;
    const news = { sent: 0, refused: 0 };
    if (state.unconfirmed || !state.person || mine('waiting').length === 0) return Promise.resolve(news);
    const who = state.person.key;
    flushing = alone(async () => {
      set({ sending: true });
      await reload(); // another tab may have sent some
      for (let k = mine('waiting')[0]; k && state.person?.key === who; k = mine('waiting')[0]) {
        sendingId = k.id;
        const stop = new AbortController();
        const timer = setTimeout(() => stop.abort(), opts.sendMs ?? SEND_MS);
        try {
          await background.callOp(KEEPABLE.get(k.op)!, k.input as never, stop.signal);
          set({ reachable: true });
          news.sent++;
          await store.del('outbox', k.id);
        } catch (e) {
          const broken = e instanceof ApiFailure && e.status === 500;
          const tries = (k.tries ?? 0) + (broken ? 1 : 0);
          if (later(e) && tries < MAX_TRIES) {
            await store.put('outbox', k.id, { ...k, tries, tried: true } satisfies Kept);
            if (noAnswer(e) || stop.signal.aborted) set({ reachable: false });
            break;
          }
          news.refused++;
          await store.put('outbox', k.id, { ...k, status: 'check', code: (e as ApiFailure).code } satisfies Kept);
        } finally {
          clearTimeout(timer);
        }
        sendingId = null;
        await reload();
      }
    })
      .catch(() => undefined)
      .then(() => {
        if (news.sent + news.refused > 0) opts.onNews?.(news);
        return news;
      })
      .finally(() => {
        sendingId = null;
        flushing = null;
        set({ sending: false });
      });
    return flushing;
  }

  const engine: OfflineEngine = { through, send, pause: () => set({ person: null, unconfirmed: false }) };
  return {
    ...engine,
    flush,
    save,
    saveWhole,
    reload,
    state: () => state,
    subscribe(l: () => void) {
      listeners.add(l);
      return () => void listeners.delete(l);
    },
    async start(person: Person, o: { copies: boolean; unconfirmed: boolean; keeps?: boolean }): Promise<void> {
      copies = o.copies;
      keeps = o.keeps ?? true;
      set({ person, unconfirmed: o.unconfirmed, ...(o.unconfirmed ? { reachable: false } : {}) });
      await reload().catch(() => undefined);
    },
    /** "Garder mon chiffre" (after a refusal because the figure moved) or "Réessayer": sent now, the PIN asked if needed. */
    async resend(client: ApiClient, id: string, insist: boolean): Promise<void> {
      const k = state.kept.find((x) => x.id === id && x.who === state.person?.key);
      if (!k) return;
      const input = insist ? withoutSeen(k.input) : k.input;
      try {
        await listen(() => client.callOp(KEEPABLE.get(k.op)!, input as never));
        await store.del('outbox', id);
        opts.onNews?.({ sent: 1, refused: 0 });
      } catch (e) {
        if (noAnswer(e)) await store.put('outbox', id, { ...k, input, status: 'waiting', code: undefined } satisfies Kept);
        else if (!later(e)) await store.put('outbox', id, { ...k, status: 'check', code: (e as ApiFailure).code } satisfies Kept);
        throw e;
      } finally {
        await reload();
      }
    },
    async discard(id: string): Promise<void> {
      const k = state.kept.find((x) => x.id === id);
      if (!k || k.who !== state.person?.key || id === sendingId) return;
      await store.del('outbox', id);
      await reload();
      opts.onNews?.({ sent: 0, refused: 0 });
    },
    /** Is the server back? (asked every PROBE_MS while something waits or nothing answers) */
    async probe(): Promise<void> {
      if (state.unconfirmed || !state.person) return;
      if (mine('waiting').length > 0) await flush();
      else if (!state.reachable) await listen(() => background.callOp(mePermissions, {})).catch(() => undefined);
    },
    /** Signed out, or the feature switched off: the copies go. Unsent work stays, for the same person only. */
    async forget(): Promise<void> {
      copies = false;
      set({ person: null, unconfirmed: false });
      await store.clear('copies');
      await store.del('meta', 'warm');
      await store.del('meta', 'pass');
    },
    async prune(): Promise<void> {
      for (const c of await store.all<Copy>('copies')) {
        if (c.at > now() - KEEP_MS && c.who === state.person?.key) continue;
        await store.del('copies', c.whole ? wholeKey(c.who, c.op, (c.input as { id: string }).id) : copyKey(c.who, c.op, c.input));
      }
    },
  };
}
export type Engine = ReturnType<typeof createEngine>;

function withoutSeen(input: Record<string, unknown>): Record<string, unknown> {
  const { seenQtyBase: _seen, ...rest } = input;
  if (!Array.isArray(rest.lines)) return rest;
  return { ...rest, lines: rest.lines.map(({ seenCountedQtyBase: _line, ...l }: Record<string, unknown>) => l) };
}
