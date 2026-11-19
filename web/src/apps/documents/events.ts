// Event ids of the Drive writes that carry one (drive_folders.save, drive_documents.create / new_version,
// drive_versions.restore), by the money rule (comptabilite/money.tsx): one event per record, action and content
// while it is pending; dropped after a success (the next write is a new one), kept after a failure whose outcome
// is unknown (network, bad answer, invalid_event: the same id goes again and the server answers the first
// result), renewed only after a refusal certain to have written nothing.
//
// An upload also keeps its FILE id with the event: POST /v1/files?id=<same id> with the same bytes is the same
// file, so "Réessayer" never stores the bytes twice nor counts them twice against the quota. Nothing of the
// file's content is kept here (only ids, in memory, never in the browser's storage).
import { FileUploadAnswer } from '@erp/contract';
import { request } from '../../api/client';
import type { Transport } from '../../api/transport';
import { MoneyEvent, refusalOf } from '../comptabilite/money';
import { tooLarge, UNSUPPORTED } from './logic';
import { ApiFailure } from '../../api/errors';

const pending = new Map<string, MoneyEvent>();

export async function withEvent<T>(key: string, write: (eventId: string) => Promise<T>): Promise<T> {
  let e = pending.get(key);
  if (!e) pending.set(key, (e = new MoneyEvent()));
  try {
    const out = await write(e.current);
    pending.delete(key);
    return out;
  } catch (err) {
    e.afterFailure(refusalOf(err));
    throw err;
  }
}

/**
 * 0107 drive_documents.delete_permanently with the money rule (same event id on "Réessayer"). If the first try
 * did delete but its answer was lost, the retry finds nothing (the document is gone): a not_found on a RETRY of
 * the same pending event counts as done.
 */
export async function withEventGoneIsDone(key: string, write: (eventId: string) => Promise<unknown>): Promise<void> {
  const retry = pending.has(key);
  try {
    await withEvent(key, write);
  } catch (err) {
    if (retry && err instanceof ApiFailure && err.code === 'not_found') {
      pending.delete(key);
      return;
    }
    throw err;
  }
}

/** The pending file id of one chosen file for one target (a folder or a document), made on first use. */
const pendingFiles = new Map<string, string>();

/** The same file (name, size, date) for the same target = the same pending upload. */
export function uploadKey(target: string, f: { name: string; size: number; lastModified: number }): string {
  return `${target}|${f.name}|${f.size}|${f.lastModified}`;
}

export function pendingFileId(key: string): string {
  let id = pendingFiles.get(key);
  if (!id) pendingFiles.set(key, (id = crypto.randomUUID()));
  return id;
}

/** For tests: forget every pending id. */
export function resetPending(): void {
  pending.clear();
  pendingFiles.clear();
}

/**
 * Sends one file as a Drive file and then runs `attach` (create / new_version) with the file id and an event
 * id. Over 25 MB: refused here before any byte leaves (413 too_large, as the server would answer). Both ids
 * stay the same until `attach` succeeds; then they are forgotten.
 */
export async function uploadThen<T>(transport: Transport, key: string, file: Blob & { name: string; size: number; lastModified: number }, attach: (fileId: string, eventId: string) => Promise<T>): Promise<T> {
  if (tooLarge(file.size)) throw new ApiFailure(413, 'too_large');
  const upload = transport.upload?.bind(transport);
  if (!upload) throw new Error(UNSUPPORTED);
  const fileId = pendingFileId(key);
  await request(() => upload(`/v1/files?id=${fileId}&kind=drive`, file), FileUploadAnswer, false);
  const out = await withEvent(key, (eventId) => attach(fileId, eventId));
  pendingFiles.delete(key);
  return out;
}
