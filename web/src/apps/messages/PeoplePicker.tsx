// Colleagues one may write to, with a search. One tap picks a person (one to one) or ticks several (a group).
import { teamChatPeople, type TeamChatPersonValue } from '@erp/contract';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useOp } from '../../api/query';
import { Empty, ErrorState, Loading } from '../../views/states/states';
import { Face } from './parts';

/** The text once the person stops typing. */
export function useSettled(text: string): string | null {
  const [settled, setSettled] = useState<string | null>(null);
  useEffect(() => {
    const timer = window.setTimeout(() => setSettled(text.trim() || null), 250);
    return () => window.clearTimeout(timer);
  }, [text]);
  return settled;
}

export function PeoplePicker({ hide = [], chosen, onPick, disabled }: { hide?: readonly string[]; chosen?: readonly TeamChatPersonValue[]; onPick: (p: TeamChatPersonValue) => void; disabled?: boolean }) {
  const { t } = useTranslation('messages');
  const [text, setText] = useState('');
  const q = useOp(teamChatPeople, { q: useSettled(text) }, { keepPrevious: true });
  const people = (q.data ?? []).filter((p) => !hide.includes(p.userId));
  return (
    <div className="mo-msg-people">
      <input type="search" className="o-field__input" value={text} maxLength={100} aria-label={t('new.search')} placeholder={t('new.search')} onChange={(e) => setText(e.target.value)} />
      {q.isPending ? <Loading rows={3} /> : q.error ? <ErrorState error={q.error} onRetry={() => void q.refetch()} /> : people.length === 0 ? <Empty title={t('new.none')} help={t('new.noneHelp')} /> : (
        <ul>
          {people.map((p) => (
            <li key={p.userId}>
              {chosen ? (
                <label className="mo-msg-person">
                  <input type="checkbox" className="o-check" checked={chosen.some((c) => c.userId === p.userId)} disabled={disabled} onChange={() => onPick(p)} />
                  <Face name={p.displayName} />
                  <bdi>{p.displayName}</bdi>
                </label>
              ) : (
                <button type="button" className="mo-msg-person" disabled={disabled} onClick={() => onPick(p)}>
                  <Face name={p.displayName} />
                  <bdi>{p.displayName}</bdi>
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

export const toggle = (list: readonly TeamChatPersonValue[], p: TeamChatPersonValue): TeamChatPersonValue[] =>
  list.some((x) => x.userId === p.userId) ? list.filter((x) => x.userId !== p.userId) : [...list, p];
