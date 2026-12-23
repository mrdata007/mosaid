// What is being answered, per conversation, in the page's memory only (nothing is written to the browser): the typed text
// survives a refresh, a change of conversation and a refusal. One send = one event id until the server answers, so an
// answer lost on the way is asked again without a second message, and for the same incoming message as the first time.
import { useCallback, useSyncExternalStore } from 'react';
import type { AdminApi } from '../api';
import { AdminFailure } from '../api';
import { AMBIGUOUS_CODES } from '../useSafeWrite';
import { announceChange } from './live';

export interface Draft {
  text: string;
  sending: boolean;
  /** 'unclear' = no answer came back: the same text may be sent again safely; else the refusal. */
  error: 'unclear' | AdminFailure | null;
}
const EMPTY: Draft = { text: '', sending: false, error: null };

let owner = '';
const drafts = new Map<string, Draft>();
/** conversation -> the event id of a send without an answer yet. */
const events = new Map<string, { text: string; id: string; answersId: string }>();
const listeners = new Set<() => void>();
let version = 0;

const changed = (): void => {
  version++;
  for (const l of listeners) l();
};
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => void listeners.delete(l);
};

/** Another person signs in on the same page: nothing of the one before stays. */
export function ownDrafts(staffId: string): void {
  if (owner === staffId) return;
  owner = staffId;
  drafts.clear();
  events.clear();
}

const put = (key: string, d: Draft): void => {
  if (d.text === '' && !d.sending && d.error === null) drafts.delete(key);
  else drafts.set(key, d);
  changed();
};

/** True when the server took the message. */
async function send(api: AdminApi, conversation: string, answersId: string, text: string): Promise<boolean> {
  const was = drafts.get(conversation) ?? EMPTY;
  if (was.sending) return false; // one send at a time
  const mine = owner;
  put(conversation, { ...was, sending: true, error: null });
  const known = events.get(conversation);
  const event = known?.text === text ? known : { text, id: crypto.randomUUID(), answersId };
  events.set(conversation, event);
  const settle = (d: Partial<Draft>) => {
    if (owner === mine) put(conversation, { ...(drafts.get(conversation) ?? EMPTY), sending: false, ...d });
  };
  try {
    await api.post(`/whatsapp/conversations/${encodeURIComponent(conversation)}/reply`, { clientEventId: event.id, answersId: event.answersId, text });
    events.delete(conversation);
    settle({ text: '', error: null });
    announceChange();
    return true;
  } catch (e) {
    const unclear = !(e instanceof AdminFailure) || AMBIGUOUS_CODES.has(e.code);
    if (!unclear) events.delete(conversation); // refused for sure: the next try is a new message
    settle({ error: unclear ? 'unclear' : e });
    announceChange();
    return false;
  }
}

export function useDraft(conversation: string) {
  useSyncExternalStore(subscribe, () => version);
  const draft = drafts.get(conversation) ?? EMPTY;
  const setText = useCallback((text: string) => put(conversation, { ...(drafts.get(conversation) ?? EMPTY), text, error: null }), [conversation]);
  const submit = useCallback((api: AdminApi, answersId: string, text: string) => send(api, conversation, answersId, text), [conversation]);
  return { draft, setText, submit };
}

/** « Reprendre le texte »: a text that did not leave goes back into the box, after what is typed there. Nothing is sent. */
export function takeBack(conversation: string, text: string): void {
  const was = drafts.get(conversation) ?? EMPTY;
  if (was.sending) return; // the box empties when that send ends
  put(conversation, { ...was, text: was.text.trim() === '' ? text : `${was.text}\n${text}`, error: null });
}
