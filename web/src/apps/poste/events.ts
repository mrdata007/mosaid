// Event ids of the Poste de travail writes (copy of the Pointage events.ts rule): one event per write and
// CONTENT while it is pending (the key carries the content: the same tap sent again after a network failure goes
// with the same id and the same phone clock, and the server answers the first result). Dropped after a success;
// kept after a failure whose outcome is unknown (network, invalid_event, unknown answers); renewed only after a
// refusal certain to have written nothing (logic.ts NOTHING_WRITTEN). Ids live in memory only.
import { NOTHING_WRITTEN, refusalOf } from './logic';

const pending = new Map<string, string>();
const stamps = new Map<string, string>();

const newId = () => crypto.randomUUID();

/** Runs one write with the event id of its key; `stamp` = the phone's clock of the first attempt (deviceAt). */
export async function withEvent<T>(key: string, write: (eventId: string, stamp: string) => Promise<T>): Promise<T> {
  let id = pending.get(key);
  if (!id) pending.set(key, (id = newId()));
  let stamp = stamps.get(key);
  if (!stamp) stamps.set(key, (stamp = new Date().toISOString()));
  const drop = () => {
    pending.delete(key);
    stamps.delete(key);
  };
  try {
    const out = await write(id, stamp);
    drop();
    return out;
  } catch (err) {
    if (NOTHING_WRITTEN.includes(refusalOf(err))) drop();
    throw err;
  }
}

/**
 * Forget pending ids whose outcome is now known some other way (the fresh board shows it, or a later write of
 * the same step succeeded). Without this a key kept after a lost answer outlives its write, and a later tap with
 * the same content reuses the old id: the server answers the first result and writes nothing (QA 2026-11-19).
 */
export function forget(...keys: string[]): void {
  for (const k of keys) {
    pending.delete(k);
    stamps.delete(k);
  }
}

/** Forget every pending id whose key starts with `prefix` (e.g. the material lines when the screen closes). */
export function forgetPrefix(prefix: string): void {
  // deleting the current entry while iterating a Map is safe (spec: iteration skips removed entries)
  for (const k of pending.keys()) if (k.startsWith(prefix)) forget(k);
}

/** For tests: forget every pending id. */
export function resetPending(): void {
  pending.clear();
  stamps.clear();
}
