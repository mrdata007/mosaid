// Who sees "Supprimer" on a note (notes.delete, S5). The database decides (app.delete_note: the author within
// 24 hours, or an owner); this only hides the button where it would be refused.
import type { ThreadItem } from './Thread';

/** notes.delete: the author may delete his note for 24 hours; an owner at any time. */
export const DELETE_WINDOW_MS = 24 * 60 * 60 * 1000;

/**
 * A note, and the caller is an owner or its author (the session's name, as the activity dialog finds "me")
 * within 24 hours of `now`.
 */
export function mayDeleteNote(item: Pick<ThreadItem, 'kind' | 'at' | 'authorName'>, me: string | undefined, isOwner: boolean, now: Date): boolean {
  if (item.kind !== 'note') return false;
  if (isOwner) return true;
  return me !== undefined && item.authorName === me && now.getTime() - Date.parse(item.at) < DELETE_WINDOW_MS;
}
