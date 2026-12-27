// Naming a colleague in a note (database 1631): "@" opens the list of the colleagues who may open this record; the name goes in
// the text as text, its person beside it (notes.post `mentions`). Only with Messages on for the company and for the person.
import { teamChatState, teamChatWork, teamChatWorkPeople, teamChatWorkRead, type TeamChatPersonValue } from '@erp/contract';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type RefObject } from 'react';
import { useTranslation } from 'react-i18next';
import { useApiClient, useOp } from '../../api/query';
import { usePermissions } from '../../shell/context';
import { initial } from './time';
import type { ChatterRecord } from './Chatter';

const SHOWN = 6;
/** "@" at the start of a word, then what is typed of a name, up to the caret. */
const TYPED = /(?:^|\s)@([\p{L}\p{M}\p{N}'’ .-]{0,40})$/u;
const plain = (s: string) => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();

export const useWorkChat = () => usePermissions().has('team_chat.use');

/** The people named who are still in the text. */
export const mentionsIn = (body: string, chosen: readonly TeamChatPersonValue[]): string[] =>
  [...new Set(chosen.filter((p) => body.includes(`@${p.displayName}`)).map((p) => p.userId))].slice(0, 20);

export function useMentions({ record, body, setBody, box }: { record: ChatterRecord; body: string; setBody: (v: string) => void; box: RefObject<HTMLTextAreaElement | null> }) {
  const on = useWorkChat();
  const [chosen, setChosen] = useState<TeamChatPersonValue[]>([]);
  const [caret, setCaret] = useState(0);
  const [at, setAt] = useState(0);
  const [closed, setClosed] = useState<string | null>(null);
  const id = useId();
  const typed = on ? TYPED.exec(body.slice(0, caret))?.[1] : undefined;
  const people = useOp(teamChatWorkPeople, record, { enabled: typed !== undefined });
  const found = useMemo(() => {
    if (typed === undefined || closed === body) return [];
    const q = plain(typed.trimStart());
    return (people.data ?? []).filter((p) => plain(p.displayName).split(/\s+/).some((w) => w.startsWith(q)) || plain(p.displayName).startsWith(q)).slice(0, SHOWN);
  }, [typed, closed, body, people.data]);
  const active = Math.min(at, found.length - 1);

  // after a choice: the caret behind the name, before the next key
  const after = useRef<number | null>(null);
  useLayoutEffect(() => {
    if (after.current === null) return;
    box.current?.focus();
    box.current?.setSelectionRange(after.current, after.current);
    after.current = null;
  }, [body, box]);
  const pick = (p: TeamChatPersonValue) => {
    const start = caret - typed!.length;
    const next = `${body.slice(0, start)}${p.displayName} ${body.slice(caret)}`;
    const end = start + p.displayName.length + 1;
    setChosen((all) => [...all, p]);
    setBody(next);
    setCaret(end);
    setClosed(next);
    setAt(0);
    after.current = end;
  };
  /** True when the key was for the list. */
  const onKey = (e: KeyboardEvent): boolean => {
    if (found.length === 0) return false;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') setAt((active + (e.key === 'ArrowDown' ? 1 : found.length - 1)) % found.length);
    else if ((e.key === 'Enter' && !e.ctrlKey && !e.metaKey) || e.key === 'Tab') pick(found[active]!);
    else if (e.key === 'Escape') setClosed(body);
    else return false;
    e.preventDefault();
    e.stopPropagation();
    return true;
  };
  const nobody = typed !== undefined && closed !== body && people.data?.length === 0;
  return {
    on,
    onKey,
    onCaret: () => setCaret(box.current?.selectionStart ?? 0),
    named: (text: string) => mentionsIn(text, chosen),
    reset: () => setChosen([]),
    aria: found.length > 0 ? { 'aria-controls': id, 'aria-activedescendant': `${id}-${active}` } : {},
    list: found.length > 0 ? <MentionList id={id} people={found} active={active} onPick={pick} /> : null,
    nobody,
  };
}

function MentionList({ id, people, active, onPick }: { id: string; people: TeamChatPersonValue[]; active: number; onPick: (p: TeamChatPersonValue) => void }) {
  const { t } = useTranslation('views');
  return (
    <div className="o-chatter__mentions" role="listbox" id={id} aria-label={t('chatter.mention.list')}>
      {people.map((p, i) => (
        <button
          key={p.userId}
          type="button"
          role="option"
          tabIndex={-1}
          id={`${id}-${i}`}
          aria-selected={i === active}
          // the writing box keeps the focus
          onPointerDown={(e) => e.preventDefault()}
          onClick={() => onPick(p)}
        >
          <span className="o-chatter__avatar o-chatter__avatar--sm" aria-hidden="true">{initial(p.displayName)}</span>
          <bdi>{p.displayName}</bdi>
        </button>
      ))}
    </div>
  );
}

/** The record's notes are on the screen: they are no longer new for the caller. Asked only when the bar's counter says something is. */
export function useNotesRead(record: ChatterRecord, shownAt: number) {
  const on = useWorkChat();
  const client = useApiClient();
  const cache = useQueryClient();
  const waiting = (useOp(teamChatState, { chatId: null }, { enabled: false }).data?.workUnread ?? 0) > 0;
  const { recordType, recordId } = record;
  useEffect(() => {
    if (!on || !waiting || shownAt === 0) return;
    void client.callOp(teamChatWorkRead, { recordType, recordId }).then(
      () => {
        void cache.invalidateQueries({ queryKey: [teamChatState.name] });
        void cache.invalidateQueries({ queryKey: [teamChatWork.name] });
      },
      () => undefined,
    );
  }, [on, waiting, shownAt, client, cache, recordType, recordId]);
}
