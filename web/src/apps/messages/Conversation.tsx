// One conversation: its name, the messages, what is on its way out, and the box to write in.
import { teamChatDelete, teamChatGet, teamChatList, teamChatRead, teamChatState, teamChatThread, type TeamChatMessageValue } from '@erp/contract';
import { useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useApiClient, useOp, useOpMutation } from '../../api/query';
import { Dialog } from '../../views/dialog/Dialog';
import { ChevronIcon } from '../../views/icons-shell';
import { TrashIcon } from '../../views/icons';
import { ErrorState, Loading, useFailureReason } from '../../views/states/states';
import { Composer, type Draft } from './Composer';
import { GroupDialog } from './GroupDialog';
import { DELETE_MS, peopleNames } from './logic';
import type { Outbox } from './outbox';
import type { Outgoing } from './outgoing';
import { chatName, Face, Thread } from './parts';
import { useThread } from './useThread';

function Pending({ m, outbox }: { m: Outgoing; outbox: Outbox }) {
  const { t } = useTranslation('messages');
  const { t: tc } = useTranslation();
  const reason = useFailureReason(m.error);
  return (
    <li className="mo-msg-item" data-mine="">
      <div className="mo-msg-item__bubble" data-pending={m.error ? undefined : ''}>
        {m.body && <p className="mo-msg-item__text" dir="auto">{m.body}</p>}
        {m.files.map((f) => <span key={f.fileId} className="mo-msg-file" dir="auto">{f.file.name}</span>)}
        {!m.error && <span className="mo-msg-item__foot">{t('chat.sending')}</span>}
      </div>
      {m.error !== null && (
        <div className="mo-msg-failed" role="alert">
          <span>{t('chat.failed')} {reason ?? tc('errors.generic')}</span>
          <button type="button" className="o-btn o-btn--secondary" onClick={() => outbox.retry(m)}>{t('chat.retry')}</button>
          <button type="button" className="o-btn o-btn--link" onClick={() => outbox.discard(m.id)}>{t('chat.discard')}</button>
        </div>
      )}
    </li>
  );
}

function DeleteDialog({ message, onClose }: { message: TeamChatMessageValue; onClose: () => void }) {
  const { t } = useTranslation('messages');
  const cache = useQueryClient();
  const del = useOpMutation(teamChatDelete);
  return (
    <Dialog
      title={t('chat.deleteTitle')}
      compact
      busy={del.isPending}
      onClose={onClose}
      buttons={[
        { label: t('new.cancel'), onClick: onClose },
        {
          label: t('chat.delete'), destructive: true, disabled: del.isPending,
          onClick: () => del.mutate({ messageId: message.id }, {
            onSuccess: () => {
              void cache.invalidateQueries({ queryKey: [teamChatThread.name] });
              void cache.invalidateQueries({ queryKey: [teamChatList.name] });
              onClose();
            },
          }),
        },
      ]}
    >
      <p>{t('chat.deleteHelp')}</p>
      {del.isError && <ErrorState error={del.error} />}
    </Dialog>
  );
}

export function Conversation({ chatId, me, outbox, draft, onDraft, onBack }: { chatId: string; me: string | null; outbox: Outbox; draft: Draft; onDraft: (d: Draft) => void; onBack: () => void }) {
  const { t } = useTranslation('messages');
  const client = useApiClient();
  const cache = useQueryClient();
  const head = useOp(teamChatGet, { chatId });
  const thread = useThread(teamChatThread, chatId);
  const [details, setDetails] = useState(false);
  const [deleting, setDeleting] = useState<TeamChatMessageValue | null>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const atEnd = useRef(true);
  const fromEnd = useRef<number | null>(null);
  const lastRead = useRef<string | null>(null);
  const [unseen, setUnseen] = useState(false);
  const mine = outbox.items.filter((m) => m.chatId === chatId);
  const newest = thread.items[0];

  /** Told to the server only when the last message is really in view on a visible page. */
  const markRead = useCallback(() => {
    if (!newest || !atEnd.current || document.hidden || lastRead.current === newest.seq) return;
    lastRead.current = newest.seq;
    void client.callOp(teamChatRead, { chatId, seq: newest.seq }).then(
      () => {
        void cache.invalidateQueries({ queryKey: [teamChatState.name] });
        void cache.invalidateQueries({ queryKey: [teamChatList.name] });
      },
      // a company in reading mode cannot write this down: the count stays, nothing to tell the person
      () => undefined,
    );
  }, [cache, chatId, client, newest]);

  // new content: stay at the end if the person was there; older pages: keep what they were reading in place
  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el) return;
    if (fromEnd.current !== null) {
      el.scrollTop = el.scrollHeight - fromEnd.current;
      fromEnd.current = null;
    } else if (atEnd.current) el.scrollTop = el.scrollHeight;
  }, [thread.items.length, newest?.id, mine.length]);
  useEffect(() => {
    if (!atEnd.current && newest && lastRead.current !== null && lastRead.current !== newest.seq) setUnseen(true);
    markRead();
    document.addEventListener('visibilitychange', markRead);
    return () => document.removeEventListener('visibilitychange', markRead);
  }, [markRead, newest]);

  function toEnd() {
    const el = scroller.current;
    if (el) el.scrollTop = el.scrollHeight;
  }

  if (head.error) return <section className="mo-msg-chat"><ErrorState back="/a/messages/discussions" error={head.error} onRetry={() => void head.refetch()} /></section>;
  const chat = head.data;
  const name = chat ? chatName({ ...chat, person: chat.people.find((p) => p.userId === chat.personId) ?? null, people: chat.people.filter((p) => p.userId !== me) }) : '';
  const deletable = (m: TeamChatMessageValue) => m.authorId === me && !m.deleted && thread.dataUpdatedAt - new Date(m.at).getTime() < DELETE_MS;
  return (
    <section className="mo-msg-chat" aria-label={name || t('chat.log')}>
      <header className="mo-msg-chat__head">
        <button type="button" className="mo-msg-icon mo-msg-back" aria-label={t('chat.back')} onClick={onBack}><ChevronIcon /></button>
        {chat && (
          <>
            <Face name={name} group={chat.kind === 'group'} />
            <div className="mo-msg-chat__who">
              <h2>{name}</h2>
              {chat.kind === 'group' && <p title={peopleNames(chat.people)}>{t('chat.members', { count: chat.people.length })}</p>}
            </div>
            {chat.kind === 'group' && <button type="button" className="o-btn o-btn--secondary" onClick={() => setDetails(true)}>{t('chat.details')}</button>}
          </>
        )}
      </header>
      <div
        className="mo-msg-scroll"
        ref={scroller}
        // oxlint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- a scrolling area must be reachable with the keyboard
        tabIndex={0}
        role="region"
        aria-label={t('chat.log')}
        onScroll={(e) => {
          const el = e.currentTarget;
          atEnd.current = el.scrollHeight - el.scrollTop - el.clientHeight < 60;
          if (atEnd.current) {
            setUnseen(false);
            markRead();
          }
        }}
      >
        {thread.isPending ? <Loading rows={5} /> : thread.error && thread.items.length === 0 ? <ErrorState error={thread.error} onRetry={() => void thread.refetch()} /> : (
          <ol className="mo-msg-thread">
            {thread.hasNextPage ? (
              <li className="mo-msg-older">
                <button
                  type="button"
                  className="o-btn o-btn--secondary"
                  disabled={thread.isFetchingNextPage}
                  onClick={() => {
                    const el = scroller.current;
                    if (el) fromEnd.current = el.scrollHeight - el.scrollTop;
                    void thread.fetchNextPage();
                  }}
                >
                  {t('chat.older')}
                </button>
              </li>
            ) : <li className="mo-msg-start">{thread.items.length === 0 && mine.length === 0 ? t('chat.empty') : t('chat.start')}</li>}
            <Thread
              items={thread.items}
              me={me}
              direct={chat?.kind === 'direct'}
              actionsOf={(m) => deletable(m) && (
                <button type="button" className="mo-msg-item__delete" aria-label={t('chat.delete')} title={t('chat.delete')} onClick={() => setDeleting(m)}><TrashIcon /></button>
              )}
            />
            {mine.map((m) => <Pending key={m.id} m={m} outbox={outbox} />)}
          </ol>
        )}
      </div>
      {unseen && <button type="button" className="o-btn o-btn--primary mo-msg-newer" onClick={toEnd}>{t('chat.newer')}</button>}
      {chat && (chat.canWrite ? (
        <Composer
          draft={draft}
          onDraft={onDraft}
          onSend={(body, files) => {
            atEnd.current = true;
            onDraft({ text: '', files: [] });
            outbox.send(chatId, body, files);
          }}
        />
      ) : <p className="mo-msg-gone" role="status">{t('chat.gone')}</p>)}
      {details && chat && <GroupDialog chat={chat} me={me} onClose={() => setDetails(false)} onLeft={onBack} />}
      {deleting && <DeleteDialog message={deleting} onClose={() => setDeleting(null)} />}
    </section>
  );
}
