// Messages: the conversations on one side, the open one on the other (a phone shows one at a time). The open conversation is
// in the address (?c=), so Back closes it. ?v=notes: what colleagues wrote on the documents (WorkList.tsx).
import { teamChatList, type TeamChatRowValue } from '@erp/contract';
import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useSearchParams } from 'react-router';
import { useOp } from '../../api/query';
import { PageTitle } from '../page-title';
import { PlusIcon } from '../../views/icons';
import { ChatIcon } from '../../views/icons-shell';
import { Empty, ErrorState, Loading } from '../../views/states/states';
import { AlertsLine } from './AlertsLine';
import { EMPTY_DRAFT, type Draft } from './Composer';
import { Conversation } from './Conversation';
import { useLive } from './live';
import { listTime } from './logic';
import { NewGroupDialog, NewMessageDialog } from './NewDialogs';
import { useOutbox } from './outbox';
import { chatName, Count, Face } from './parts';
import { WorkList } from './WorkList';

function Row({ row, me, open, now, failed }: { row: TeamChatRowValue; me: string | null; open: boolean; now: number; failed: boolean }) {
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
      <span className="mo-msg-row__name">{name}</span>
      <time className="mo-msg-row__time" dateTime={row.lastAt} dir="ltr">{listTime(row.lastAt, new Date(now))}</time>
      {failed ? <span className="mo-msg-row__last" data-failed="">{t('chat.failed')}</span> : <span className="mo-msg-row__last" dir="auto">{said}</span>}
      <Count n={row.unread} />
    </Link>
  );
}

export function MessagesPage() {
  const { t } = useTranslation('messages');
  const cache = useQueryClient();
  const [params, setParams] = useSearchParams();
  const chatId = params.get('c');
  const notes = params.get('v') === 'notes' && !chatId;
  const live = useLive(chatId);
  const list = useOp(teamChatList, {});
  const outbox = useOutbox(chatId);
  const [drafts, setDrafts] = useState<Record<string, Draft>>({});
  const [starting, setStarting] = useState<'message' | 'group' | null>(null);
  const me = live.data?.me ?? null;

  const title = <PageTitle>{t(notes ? 'work.tab' : 'list.title')}</PageTitle>;
  if (live.data?.enabled === false) return <div className="mo-msg-page">{title}<section className="mo-msg mo-msg--off"><Empty title={t('off.title')} help={t('off.help')} /></section></div>;
  const opened = (id: string) => {
    setStarting(null);
    void cache.invalidateQueries({ queryKey: [teamChatList.name] });
    setParams({ c: id });
  };
  const rows = list.data;
  return (
    <div className="mo-msg-page">
      {title}
      <section className="mo-msg" data-open={chatId ? '' : undefined}>
        <div className="mo-msg-side">
          <nav className="mo-msg-tabs" aria-label={t('work.tabs')}>
            <Link to="?" replace aria-current={notes ? undefined : 'page'}>{t('list.title')}<Count n={live.data?.unread ?? 0} /></Link>
            <Link to="?v=notes" replace aria-current={notes ? 'page' : undefined}>{t('work.tab')}<Count n={live.data?.workUnread ?? 0} /></Link>
          </nav>
          {!notes && (
            <div className="mo-msg-start-new">
              <button type="button" className="o-btn o-btn--primary" onClick={() => setStarting('message')}><PlusIcon /> {t('list.new')}</button>
              <button type="button" className="o-btn o-btn--secondary" onClick={() => setStarting('group')}>{t('list.newGroup')}</button>
            </div>
          )}
          <nav className="mo-msg-side__list" aria-label={t(notes ? 'work.tab' : 'list.title')}>
            {notes ? <WorkList /> : list.isPending ? <Loading rows={5} /> : !rows ? <ErrorState error={list.error} onRetry={() => void list.refetch()} /> : rows.length === 0
              ? <Empty icon={<ChatIcon />} title={t('list.empty')} help={t('list.emptyHelp')} />
              : <ul>{rows.map((r) => <li key={r.id}><Row row={r} me={me} open={r.id === chatId} now={list.dataUpdatedAt} failed={outbox.items.some((m) => m.chatId === r.id && m.error !== null)} /></li>)}</ul>}
          </nav>
          {me && <AlertsLine me={me} />}
          {/* the notes of a document are not private: every colleague who may open it reads them */}
          {!notes && <p className="mo-msg-notice">{t('notice')}</p>}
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
        ) : <div className="mo-msg-chat mo-msg-chat--none"><Empty icon={<ChatIcon />} title={t(notes ? 'work.pick' : 'list.pick')} help={t(notes ? 'work.pickHelp' : 'list.pickHelp')} /></div>}
        {starting === 'message' && <NewMessageDialog onClose={() => setStarting(null)} onOpened={opened} />}
        {starting === 'group' && <NewGroupDialog onClose={() => setStarting(null)} onOpened={opened} />}
      </section>
    </div>
  );
}
