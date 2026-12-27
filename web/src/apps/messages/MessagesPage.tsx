// Messages: the conversations on one side, the open one on the other (a phone shows one at a time). The open conversation is
// in the address (?c=), so Back closes it.
import { teamChatList, type TeamChatRowValue } from '@erp/contract';
import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useSearchParams } from 'react-router';
import { useOp } from '../../api/query';
import { ChatIcon } from '../../views/icons-shell';
import { Empty, ErrorState, Loading } from '../../views/states/states';
import { AlertsLine } from './AlertsLine';
import { EMPTY_DRAFT, type Draft } from './Composer';
import { Conversation } from './Conversation';
import { useLive } from './live';
import { listTime } from './logic';
import { NewGroupDialog, NewMessageDialog } from './NewDialogs';
import { useOutbox } from './outbox';
import { chatName, Face } from './parts';

function Row({ row, me, open, now }: { row: TeamChatRowValue; me: string | null; open: boolean; now: number }) {
  const { t } = useTranslation('messages');
  const name = chatName(row);
  const last = row.last;
  let said = t('list.none');
  if (last) {
    const text = last.deleted ? t('list.deleted') : last.body?.trim() || t('list.files', { count: last.files });
    said = last.authorId === me ? t('list.you', { text }) : row.kind === 'group' ? t('list.from', { name: last.authorName, text }) : text;
  }
  return (
    <Link className="mo-msg-row" to={`?c=${row.id}`} aria-current={open ? 'true' : undefined} data-unread={row.unread > 0 || undefined}>
      <Face name={name} group={row.kind === 'group'} />
      <span className="mo-msg-row__name"><bdi>{name}</bdi></span>
      <time className="mo-msg-row__time" dateTime={row.lastAt} dir="ltr">{listTime(row.lastAt, new Date(now))}</time>
      <span className="mo-msg-row__last"><bdi>{said}</bdi></span>
      {row.unread > 0 && (
        <span className="mo-msg-row__count">
          <span aria-hidden="true" dir="ltr">{row.unread > 99 ? '99+' : row.unread}</span>
          <span className="design-sr">{t('list.unread', { count: row.unread })}</span>
        </span>
      )}
    </Link>
  );
}

export function MessagesPage() {
  const { t } = useTranslation('messages');
  const cache = useQueryClient();
  const [params, setParams] = useSearchParams();
  const chatId = params.get('c');
  const live = useLive(chatId);
  const list = useOp(teamChatList, {});
  const outbox = useOutbox();
  const [drafts, setDrafts] = useState<Record<string, Draft>>({});
  const [starting, setStarting] = useState<'message' | 'group' | null>(null);
  const me = live.data?.me ?? null;

  if (live.data?.enabled === false) return <section className="mo-msg mo-msg--off"><Empty title={t('off.title')} help={t('off.help')} /></section>;
  const opened = (id: string) => {
    setStarting(null);
    void cache.invalidateQueries({ queryKey: [teamChatList.name] });
    setParams({ c: id });
  };
  const rows = list.data;
  return (
    <section className="mo-msg" data-open={chatId ? '' : undefined}>
      <div className="mo-msg-side">
        <header className="mo-msg-side__head">
          <h1>{t('list.title')}</h1>
          <div>
            <button type="button" className="o-btn o-btn--primary" onClick={() => setStarting('message')}>{t('list.new')}</button>
            <button type="button" className="o-btn o-btn--secondary" onClick={() => setStarting('group')}>{t('list.newGroup')}</button>
          </div>
        </header>
        <nav className="mo-msg-side__list" aria-label={t('list.title')}>
          {list.isPending ? <Loading rows={5} /> : !rows ? <ErrorState error={list.error} onRetry={() => void list.refetch()} /> : rows.length === 0
            ? <Empty icon={<ChatIcon />} title={t('list.empty')} help={t('list.emptyHelp')} />
            : <ul>{rows.map((r) => <li key={r.id}><Row row={r} me={me} open={r.id === chatId} now={list.dataUpdatedAt} /></li>)}</ul>}
        </nav>
        {me && <AlertsLine me={me} />}
        <p className="mo-msg-notice">{t('notice')}</p>
      </div>
      {chatId ? (
        <Conversation
          key={chatId}
          chatId={chatId}
          me={me}
          outbox={outbox}
          draft={drafts[chatId] ?? EMPTY_DRAFT}
          onDraft={(d) => setDrafts((all) => ({ ...all, [chatId]: d }))}
          onBack={() => setParams({})}
        />
      ) : <div className="mo-msg-chat mo-msg-chat--none"><Empty icon={<ChatIcon />} title={t('list.pick')} help={t('list.pickHelp')} /></div>}
      {starting === 'message' && <NewMessageDialog onClose={() => setStarting(null)} onOpened={opened} />}
      {starting === 'group' && <NewGroupDialog onClose={() => setStarting(null)} onOpened={opened} />}
    </section>
  );
}
