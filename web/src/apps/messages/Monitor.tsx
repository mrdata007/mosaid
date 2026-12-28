// Monitoring (team_chat.monitor: the owner, and who the owner gives it to): every conversation of the company, read only,
// and the log of who looked. The database writes that log each time a conversation is opened here.
import { teamChatMonitorList, teamChatMonitorLog, teamChatMonitorThread, type OpOutput } from '@erp/contract';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useSearchParams } from 'react-router';
import { useOp } from '../../api/query';
import { PageTitle } from '../page-title';
import { dayLabel } from '../../views/chatter/time';
import { ChevronIcon, EyeIcon } from '../../views/icons-shell';
import { Empty, ErrorState, Loading } from '../../views/states/states';
import { listTime, peopleNames, timeOf } from './logic';
import { chatName, Face, Thread } from './parts';
import { useSettled } from './PeoplePicker';
import { useThread } from './useThread';

type Watched = OpOutput<typeof teamChatMonitorList>['items'][number];

function WatchedChat({ chatId, chat, onBack }: { chatId: string; chat: Watched | undefined; onBack: () => void }) {
  const { t } = useTranslation('messages');
  const thread = useThread(teamChatMonitorThread, chatId);
  const name = chat ? chatName(chat) : t('chat.log');
  return (
    <section className="mo-msg-chat" aria-label={name}>
      <header className="mo-msg-chat__head">
        <button type="button" className="mo-msg-icon mo-msg-back" aria-label={t('chat.back')} onClick={onBack}><ChevronIcon /></button>
        <div className="mo-msg-chat__who">
          <h2>{name}</h2>
          {chat?.kind === 'group' && <p>{peopleNames(chat.people)}</p>}
        </div>
      </header>
      {/* oxlint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- a scrolling area must be reachable with the keyboard */}
      <div className="mo-msg-scroll" tabIndex={0} role="region" aria-label={t('chat.log')}>
        {thread.isPending ? <Loading rows={5} /> : thread.error && thread.items.length === 0 ? <ErrorState back="/a/messages/controle" error={thread.error} onRetry={() => void thread.refetch()} /> : (
          <ol className="mo-msg-thread">
            {thread.hasNextPage
              ? <li className="mo-msg-older"><button type="button" className="o-btn o-btn--secondary" disabled={thread.isFetchingNextPage} onClick={() => void thread.fetchNextPage()}>{t('chat.older')}</button></li>
              : <li className="mo-msg-start">{thread.items.length === 0 ? t('list.none') : t('chat.start')}</li>}
            <Thread items={thread.items} me={null} watched />
          </ol>
        )}
      </div>
      <p className="mo-msg-gone"><EyeIcon /> {t('monitor.readOnly')}</p>
    </section>
  );
}

export function MonitorPage() {
  const { t } = useTranslation('messages');
  const [params, setParams] = useSearchParams();
  const chatId = params.get('c');
  const [text, setText] = useState('');
  const list = useOp(teamChatMonitorList, { q: useSettled(text) }, { keepPrevious: true });
  const items = list.data?.items;
  return (
    <div className="mo-msg-page">
      <header className="mo-msg-page__head">
        <PageTitle>{t('monitor.title')}</PageTitle>
        <p>{t('monitor.help')}</p>
      </header>
      <section className="mo-msg" data-open={chatId ? '' : undefined}>
        <div className="mo-msg-side">
          <header className="mo-msg-side__head">
            <input type="search" className="o-field__input" maxLength={100} value={text} aria-label={t('monitor.search')} placeholder={t('monitor.search')} onChange={(e) => setText(e.target.value)} />
          </header>
          <nav className="mo-msg-side__list" aria-label={t('list.title')}>
            {list.isPending ? <Loading rows={5} /> : !items ? <ErrorState error={list.error} onRetry={() => void list.refetch()} /> : items.length === 0 ? <Empty title={t('monitor.empty')} /> : (
              <ul>
                {items.map((c) => (
                  <li key={c.id}>
                    <Link className="mo-msg-row" to={`?c=${c.id}`} aria-current={c.id === chatId ? 'true' : undefined}>
                      <Face name={chatName(c)} group={c.kind === 'group'} />
                      <span className="mo-msg-row__name">{chatName(c)}</span>
                      <time className="mo-msg-row__time" dateTime={c.lastAt} dir="ltr">{listTime(c.lastAt, new Date(list.dataUpdatedAt))}</time>
                      <span className="mo-msg-row__last">{t('monitor.messages', { count: c.messages })}</span>
                    </Link>
                  </li>
                ))}
              </ul>
            )}
            {list.data?.hasMore && <p className="mo-msg-notice">{t('monitor.more')}</p>}
          </nav>
        </div>
        {chatId
          ? <WatchedChat key={chatId} chatId={chatId} chat={items?.find((c) => c.id === chatId)} onBack={() => setParams({})} />
          : <div className="mo-msg-chat mo-msg-chat--none"><Empty icon={<EyeIcon />} title={t('monitor.pick')} help={t('monitor.pickHelp')} /></div>}
      </section>
    </div>
  );
}

export function MonitorLogPage() {
  const { t } = useTranslation('messages');
  const log = useOp(teamChatMonitorLog, {});
  return (
    <div className="mo-msg-page" data-log="">
      <header className="mo-msg-page__head">
        <PageTitle>{t('monitor.logTitle')}</PageTitle>
        <p>{t('monitor.logHelp')}</p>
      </header>
      <section className="mo-msg-log" aria-label={t('monitor.logTitle')}>
        {log.isPending ? <Loading rows={5} /> : log.error ? <ErrorState error={log.error} onRetry={() => void log.refetch()} /> : log.data.length === 0 ? <Empty title={t('monitor.logEmpty')} /> : (
          <ul>
            {log.data.map((l) => (
              <li key={l.id}>
                <span>{t('monitor.logLine', { name: l.viewerName, chat: chatName(l.chat) })}</span>
                <time dateTime={l.at}>{dayLabel(l.at)} <bdi dir="ltr">{timeOf(l.at)}</bdi></time>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
