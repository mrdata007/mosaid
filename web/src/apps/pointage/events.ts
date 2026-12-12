// Event ids of the Pointage writes, by the rule of Comptabilité money.tsx: one event per write and CONTENT
// while it is pending (the key carries the content: the same roll call sent again after a network failure goes
// with the same id, and the server answers the first result; a changed roll call is a new write with a new id).
// Dropped after a success; kept after a failure whose outcome is unknown (network, cancelled PIN, invalid_event,
// unknown answers); renewed only after a refusal certain to have written nothing (logic.ts NOTHING_WRITTEN).
//
// A photo keeps its FILE id until the proposal is made: POST /v1/files?id=<same id> with the same bytes is the
// same file (no second file, no second count against the quota). Only ids are kept, in memory, never the bytes
// and never in the browser's storage. The ID card photo is sent as kind=drive (encrypted, RH folder) and is
// never read back on this screen.
import { FileUploadAnswer } from '@erp/contract';
import { request } from '../../api/client';
import { ApiFailure } from '../../api/errors';
import type { Transport } from '../../api/transport';
import { NOTHING_WRITTEN, refusalOf } from './logic';

const pending = new Map<string, string>();
const stamps = new Map<string, string>();
const files = new Map<string, string>();

const newId = () => crypto.randomUUID();

/**
 * Runs one write with the event id of its key (made on first use). `stamp` = the phone's clock of the first
 * attempt (sheet_save's deviceAt is part of the content the server compares: a retry sends the same one).
 */
export async function withEvent<T>(key: string, write: (eventId: string, stamp: string) => Promise<T>, selfMeans = false): Promise<T> {
  let id = pending.get(key);
  if (!id) pending.set(key, (id = newId()));
  let stamp = stamps.get(key);
  if (!stamp) stamps.set(key, (stamp = new Date().toISOString()));
  const drop = () => releaseEvent(key, id);
  try {
    const out = await write(id, stamp);
    drop();
    return out;
  } catch (err) {
    if (NOTHING_WRITTEN.includes(refusalOf(err, selfMeans))) drop();
    throw err;
  }
}

/** A delayed reply only completes the submitted version of a write. */
export function releaseEvent(key: string, id: string): void {
  if (pending.get(key) !== id) return;
  pending.delete(key);
  stamps.delete(key);
}

/** FW3: after a reload, the pending event of a roll call kept in the outbox (same content = same id and clock). */
export function adoptEvent(key: string, id: string, stamp: string): void {
  if (!pending.has(key)) pending.set(key, id);
  if (!stamps.has(key)) stamps.set(key, stamp);
}

/** The same chosen file (role, name, size, date) = the same pending upload id. */
export function fileKey(role: 'face' | 'id', f: { name: string; size: number; lastModified: number }): string {
  return `${role}|${f.name}|${f.size}|${f.lastModified}`;
}

export function pendingFileId(key: string): string {
  let id = files.get(key);
  if (!id) files.set(key, (id = newId()));
  return id;
}

export function forgetFile(key: string): void {
  files.delete(key);
}

/** For tests: forget every pending id. */
export function resetPending(): void {
  pending.clear();
  stamps.clear();
  files.clear();
}

/**
 * POST /v1/files?id=<pending id>&kind=<kind>; answers the file id. A refused file (type, size) forgets its id so
 * a new photo of the same name gets a new one.
 */
export async function uploadPhoto(transport: Transport, key: string, kind: 'catalog' | 'drive' | 'face', file: Blob): Promise<string> {
  const upload = transport.upload?.bind(transport);
  if (!upload) throw new ApiFailure(0, 'network');
  const id = pendingFileId(key);
  try {
    const answer = await request(() => upload(`/v1/files?id=${id}&kind=${kind}`, file), FileUploadAnswer, false);
    if (!answer.mime.startsWith('image/')) throw new ApiFailure(400, 'invalid_file');
    return answer.id;
  } catch (err) {
    if (NOTHING_WRITTEN.includes(refusalOf(err))) forgetFile(key);
    throw err;
  }
}
