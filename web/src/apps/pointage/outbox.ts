// FW3 (MOS-UX-017): the roll call saved while the phone had no network is kept in this browser (lib/prefs.ts, the
// one file that touches browser storage) and sent again, once, when the network is back, even after a reload.
// "Once" = the same clientEventId and the same deviceAt as the first attempt: attendance.sheet_save answers the first
// result for a known event id, so a second send never counts twice. Only ids, states and minutes are kept (employee
// or proposal id, never a name, a CIN or a rate); never a PIN: signing is not queued (it asks the PIN again).
// An entry is dropped after the server answered it (sent, or refused with certainty), after 8 days (the roll call
// only goes back 7), or when another person is signed in on this phone (it is theirs to send, not his).
import { attendanceSheetSave } from '@erp/contract';
import type { ApiClient } from '../../api/client';
import { isRecord, readPref, writePref } from '../../lib/prefs';
import { adoptEvent } from './events';
import { daysInput, NOTHING_WRITTEN, refusalOf } from './logic';

type Days = ReturnType<typeof daysInput>;

export interface OutboxEntry {
  /** `${projectId}|${workDate}` : one pending roll call per site and day (a newer one replaces it). */
  key: string;
  clientEventId: string;
  deviceAt: string;
  projectId: string;
  workDate: string;
  days: Days;
  who: string;
  queuedAt: string;
}

const MAX_AGE_MS = 8 * 24 * 3600 * 1000;

const isEntry = (v: unknown): v is OutboxEntry =>
  isRecord(v) &&
  typeof v.key === 'string' &&
  typeof v.clientEventId === 'string' &&
  typeof v.deviceAt === 'string' &&
  typeof v.projectId === 'string' &&
  typeof v.workDate === 'string' &&
  Array.isArray(v.days) &&
  typeof v.who === 'string' &&
  typeof v.queuedAt === 'string';
const isEntries = (v: unknown): v is OutboxEntry[] => Array.isArray(v) && v.every(isEntry);

const listeners = new Set<() => void>();
let snapshot: OutboxEntry[] | null = null;

function load(): OutboxEntry[] {
  if (snapshot === null) {
    const now = Date.now();
    snapshot = readPref<OutboxEntry[]>(`pointage.outbox`, [], isEntries).filter((e) => now - Date.parse(e.queuedAt) < MAX_AGE_MS);
  }
  return snapshot;
}

function store(next: OutboxEntry[]) {
  snapshot = next;
  writePref(`pointage.outbox`, next);
  listeners.forEach((l) => l());
}

export const outboxEntries = (): OutboxEntry[] => load();
export const outboxFor = (key: string): OutboxEntry | undefined => load().find((e) => e.key === key);
export function subscribeOutbox(l: () => void): () => void {
  listeners.add(l);
  return () => void listeners.delete(l);
}
export const outboxSnapshot = (): OutboxEntry[] => load();

/** Keeps (or replaces) the pending roll call of a site and day. */
export function enqueue(e: Omit<OutboxEntry, 'queuedAt'>): void {
  store([...load().filter((x) => x.key !== e.key), { ...e, queuedAt: new Date().toISOString() }]);
}

export function remove(key: string): void {
  if (load().some((e) => e.key === key)) store(load().filter((e) => e.key !== key));
}

/** For tests: forget the in-memory copy (a reload) or everything. */
export function resetOutbox(clearStorage = false): void {
  snapshot = null;
  if (clearStorage) writePref(`pointage.outbox`, []);
  listeners.forEach((l) => l());
}

export interface FlushResult {
  sent: string[];
  refused: string[];
  kept: number;
}

let flushing: Promise<FlushResult> | null = null;

/** Sends every pending roll call of `who` once; network failures keep the entry for the next try. */
export function flushOutbox(client: ApiClient, who: string): Promise<FlushResult> {
  if (flushing) return flushing;
  flushing = (async () => {
    const out: FlushResult = { sent: [], refused: [], kept: 0 };
    for (const e of load()) {
      if (e.who !== who) {
        out.kept++;
        continue;
      }
      try {
        await client.callOp(attendanceSheetSave, { clientEventId: e.clientEventId, projectId: e.projectId, workDate: e.workDate, deviceAt: e.deviceAt, proofPhotoPath: null, days: e.days });
        remove(e.key);
        out.sent.push(e.key);
      } catch (err) {
        if (NOTHING_WRITTEN.includes(refusalOf(err))) {
          remove(e.key);
          out.refused.push(e.key);
        } else out.kept++;
      }
    }
    return out;
  })().finally(() => {
    flushing = null;
  });
  return flushing;
}

/** Re-opens the pending event of a roll call after a reload: the same marks sent again carry the first event id. */
export function adoptQueued(e: OutboxEntry): void {
  adoptEvent(`save|${e.key}|${JSON.stringify(e.days)}`, e.clientEventId, e.deviceAt);
}
