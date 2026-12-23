// 1608: a draft is saved, sent, confirmed or posted as the person read it. The *.get answer (withRevision) carries the draft's
// revision; the write sends it back and is refused (draft_changed) when someone changed the draft in between.
import { ApiFailure } from './errors';

interface Answer {
  revision?: string | undefined;
}

/** What my own save left of a record I hold: the next write of the same copy (Enregistrer then Confirmer in one click) goes on from there. */
const saved = new WeakMap<object, string>();
/** The save of a record I hold that got no answer: it may have been written. It goes out again as it was before anything else is saved. */
const unanswered = new WeakMap<object, { content: string; send: () => Promise<Answer> }>();

/** The `expectedRevision` of a write on this copy; nothing when the record carries none. */
export function expectedOf(rec: Answer): { expectedRevision?: string } {
  const expectedRevision = saved.get(rec) ?? rec.revision;
  return expectedRevision ? { expectedRevision } : {};
}

export function keepRevision(rec: object, answer: Answer): void {
  if (answer.revision) saved.set(rec, answer.revision);
}

/** Nothing says whether the server wrote it: no answer, an unreadable one, or a server in trouble. Any other refusal wrote nothing. */
const lost = (e: unknown): boolean => e instanceof ApiFailure && (e.code === 'network' || e.code === 'bad_answer' || e.status >= 500);

export const saveUnanswered = (rec: object): boolean => unanswered.has(rec);

/**
 * Sends the unanswered save of this copy again, same event and same content: the server answers the revision it left, or writes it
 * now, or refuses it because the draft was changed by someone else. Answers the content written, or null.
 */
export async function settleDraft(rec: object): Promise<string | null> {
  const last = unanswered.get(rec);
  if (!last) return null;
  try {
    keepRevision(rec, await last.send());
  } catch (e) {
    if (!lost(e)) unanswered.delete(rec);
    if (lost(e) || draftChanged(e)) throw e;
    return null;
  }
  unanswered.delete(rec);
  return last.content;
}

/** A draft save of `content` on the copy `rec`: its revision, its event id, and the revision it leaves. */
export async function saveDraft(rec: Answer, content: unknown, write: (sent: { clientEventId: string; expectedRevision?: string }) => Promise<Answer>): Promise<void> {
  const text = JSON.stringify(content);
  if ((await settleDraft(rec)) === text) return;
  const sent = { clientEventId: crypto.randomUUID(), ...expectedOf(rec) };
  const send = () => write(sent);
  try {
    keepRevision(rec, await send());
  } catch (e) {
    if (lost(e)) unanswered.set(rec, { content: text, send });
    throw e;
  }
}

export const draftChanged = (e: unknown): boolean => e instanceof ApiFailure && e.code === 'draft_changed';
