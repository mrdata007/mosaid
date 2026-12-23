// 1608: a draft is saved, sent, confirmed or posted as the person read it. The *.get answer (withRevision) carries the draft's
// revision; the write sends it back and is refused (draft_changed) when someone changed the draft in between.
import { ApiFailure } from './errors';

interface Answer {
  revision?: string | undefined;
}
interface Sent {
  clientEventId: string;
  expectedRevision?: string;
}
/** The last save that went out from a copy: the revision it started from, the one its answer gave, and the very same request again. */
interface LastSave {
  from: string;
  left?: string | undefined;
  again: () => Promise<Answer>;
}
const lastSaves = new WeakMap<object, LastSave>();
/** What the save of this very click left, for the write that follows it (Enregistrer then Confirmer in one click). */
const justSaved = new WeakMap<object, string>();

/** The `expectedRevision` of a write on this copy; nothing when the record carries none. */
export function expectedOf(rec: Answer): { expectedRevision?: string } {
  const expectedRevision = justSaved.get(rec) ?? rec.revision;
  return expectedRevision ? { expectedRevision } : {};
}

/** A new click: the copy on the screen speaks for itself again. */
export const forgetSave = (rec: unknown): void => void justSaved.delete(rec as object);

/** Nothing says whether the server wrote it: no answer, an unreadable one, or a server in trouble. Any other refusal wrote nothing. */
const lost = (e: unknown): boolean => e instanceof ApiFailure && (e.code === 'network' || e.code === 'bad_answer' || e.status >= 500);

export const saveUnanswered = (rec: object): boolean => lastSaves.has(rec) && !lastSaves.get(rec)!.left;

/**
 * The draft as the server holds it now, when nobody else touched it since this copy was read: it is the copy itself, or what my
 * last save from it left. Refused (draft_changed) otherwise.
 */
export async function latestOf<T extends Answer>(rec: T, read: () => Promise<T>): Promise<T> {
  const now = await read();
  const last = lastSaves.get(rec);
  // it moved and my last save got no answer: the same request again says which revision it left. It cannot write now.
  if (last && !last.left && now.revision !== last.from) last.left = (await last.again()).revision;
  const mine = last ? last.left ?? last.from : rec.revision;
  if (mine && now.revision !== mine) throw new ApiFailure(409, 'draft_changed');
  return now;
}

/**
 * A draft save from the copy `rec`. Once a save has gone out from it, answered or not, the server may hold something else than the
 * copy: the draft is read again, and `content` works out what to send against what was just read. `content` may leave a field out
 * only when `base` already holds that same value.
 */
export async function saveDraft<T extends Answer, I extends object>(
  rec: T, read: () => Promise<T>, content: (base: T) => I | Promise<I>, write: (input: I & Sent) => Promise<Answer>,
): Promise<void> {
  const base = rec.revision && lastSaves.has(rec) ? await latestOf(rec, read) : rec;
  const from = base.revision;
  const input = { ...(await content(base)), clientEventId: crypto.randomUUID(), ...(from ? { expectedRevision: from } : {}) };
  const again = () => write(input);
  try {
    const { revision: left } = await again();
    if (!from) return;
    lastSaves.set(rec, { from, left, again });
    if (left) justSaved.set(rec, left);
  } catch (e) {
    if (from && lost(e)) lastSaves.set(rec, { from, again });
    throw e;
  }
}

/** The answer of a *.get read again before a save: the draft must still be there. */
export function found<T>(rec: T): NonNullable<T> {
  if (!rec) throw new ApiFailure(404, 'not_found');
  return rec;
}

export const draftChanged = (e: unknown): boolean => e instanceof ApiFailure && e.code === 'draft_changed';
