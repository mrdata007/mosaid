// 1608: a draft is saved, sent, confirmed or posted as the person read it. The *.get answer (withRevision) carries the draft's
// revision; the write sends it back and is refused (draft_changed) when someone changed the draft in between.
import { ApiFailure } from './errors';

interface Read {
  id: string;
  revision?: string | undefined;
}

/** What my own save left of a record I hold: the next write of the same copy (Enregistrer then Confirmer in one click) goes on from there. */
const saved = new WeakMap<object, string>();
/** One event id per record, revision and content until it is answered: the same save sent again is answered, not refused. */
const pending = new Map<string, string>();

/** The `expectedRevision` of a write on this copy; nothing when the record carries none. */
export function expectedOf(rec: { revision?: string | undefined }): { expectedRevision?: string } {
  const expectedRevision = saved.get(rec) ?? rec.revision;
  return expectedRevision ? { expectedRevision } : {};
}

export function keepRevision(rec: object, answer: { revision?: string | undefined }): void {
  if (answer.revision) saved.set(rec, answer.revision);
}

/** A draft save of `content` on the copy `rec`: its revision, its event id, and the revision it leaves. */
export async function saveDraft(rec: Read, content: unknown, write: (sent: { clientEventId: string; expectedRevision?: string }) => Promise<{ revision?: string | undefined }>): Promise<void> {
  const expected = expectedOf(rec);
  const key = JSON.stringify([rec.id, expected, content]);
  const clientEventId = pending.get(key) ?? crypto.randomUUID();
  pending.set(key, clientEventId);
  const answer = await write({ clientEventId, ...expected });
  pending.delete(key);
  keepRevision(rec, answer);
}

export const draftChanged = (e: unknown): boolean => e instanceof ApiFailure && e.code === 'draft_changed';
