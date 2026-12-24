// Work without internet (docs/offline.md): the one place the first load knows about it. The engine (offline/engine.ts)
// is its own chunk, loaded only where the company switched the feature on; until then every call goes straight through.
import type { OpDef, OpInput, OpOutput } from '@erp/contract';
import type { ApiClient } from '../api/client';

/** What a kept piece of work says to the person, and how the screens show it before it is sent. */
export interface KeepInfo {
  kind: 'use' | 'count' | 'request' | 'line' | 'transfer';
  /** The item, or the first words of the request. */
  title: string;
  /** "12 sac": the figure typed. */
  amount?: string;
  /** The site or the depot. */
  place?: string;
  /** The screen it was typed on. */
  path: string;
  /** The place whose stock changes (use, count). */
  locationId?: string;
  /** The quantity (or the count) the screen showed: checked by the server when the work arrives late (1618). */
  seen?: string | null;
  /** A newer entry with the same key replaces what is still "to check". */
  key?: string;
}

export type Sent<T> = { kept: false; out: T } | { kept: true };

export interface OfflineEngine {
  /** A read (or any call of a screen): the saved copy when nothing answers. */
  through<T>(name: string, input: unknown, ask: () => Promise<T>): Promise<T>;
  /** Signed out by the server: nothing is sent or shown until somebody signs in again. */
  pause(): void;
  send<T extends OpDef>(client: ApiClient, op: T, input: OpInput<T>, info: KeepInfo): Promise<Sent<OpOutput<T>>>;
}

let engine: OfflineEngine | null = null;
const watchers = new Set<() => void>();

export const offlineEngine = (): OfflineEngine | null => engine;
export function setOfflineEngine(next: OfflineEngine | null): void {
  engine = next;
  for (const w of watchers) w();
}
/** For useSyncExternalStore: the shell shows the offline bar once there is an engine. */
export function watchOfflineEngine(w: () => void): () => void {
  watchers.add(w);
  return () => void watchers.delete(w);
}

export const isKept = (v: unknown): v is { kept: true } => typeof v === 'object' && v !== null && (v as { kept?: unknown }).kept === true;

/** Sends a write; with no answer, keeps it on the phone (where the feature is on) and says so: { kept: true }. */
export async function sendOrKeep<T extends OpDef>(client: ApiClient, op: T, input: OpInput<T>, info: KeepInfo): Promise<Sent<OpOutput<T>>> {
  return engine ? engine.send(client, op, input, info) : { kept: false, out: await client.callOp(op, input) };
}
