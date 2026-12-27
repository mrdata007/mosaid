// The bar's counter itself (MessagesBadge.tsx): its own small chunk, so the first load carries neither the op nor the words.
import '../../i18n/ns/messages';
import { teamChatState } from '@erp/contract';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { useEffect, useRef } from 'react';
import { Link, useNavigate } from 'react-router';
import { useApiClient } from '../../api/query';
import { ChatIcon } from '../../views/icons-shell';
import { resumeAlerts } from './alerts';
import { BADGE_MS } from './logic';
import { useOutgoing } from './outgoing';

/** Shown in place of the number while a message is waiting to be sent again. */
const MARK = '!';

export function Counter() {
  const { t, i18n } = useTranslation('messages');
  const client = useApiClient();
  const q = useQuery({
    queryKey: [teamChatState.name, { chatId: null }],
    queryFn: ({ signal }) => client.callOp(teamChatState, { chatId: null }, signal),
    refetchInterval: BADGE_MS,
    retry: false,
  });
  const me = q.data?.me;
  const lang = i18n.language === 'ar' ? 'ar' : 'fr';
  useEffect(() => {
    if (me) void resumeAlerts(client, me, lang);
  }, [client, me, lang]);
  // a tap on an alert while the app is open (public/alerts-sw.js)
  const navigate = useNavigate();
  useEffect(() => {
    const worker = navigator.serviceWorker as ServiceWorkerContainer | undefined;
    const open = (e: MessageEvent) => {
      const to = (e.data as { mosaidOpen?: unknown } | null)?.mosaidOpen;
      if (typeof to === 'string' && to.startsWith('/a/messages/')) void navigate(to);
    };
    worker?.addEventListener('message', open);
    worker?.startMessages?.();
    return () => worker?.removeEventListener('message', open);
  }, [navigate]);
  // a note for the person: the notes on the screen are asked again
  const cache = useQueryClient();
  const mark = q.data?.workMark;
  const before = useRef(mark);
  useEffect(() => {
    if (before.current !== undefined && mark !== before.current) for (const op of ['chatter.thread', 'chatter.summary', 'team_chat.work']) void cache.invalidateQueries({ queryKey: [op] });
    before.current = mark;
  }, [mark, cache]);
  const work = q.data?.workUnread ?? 0;
  const n = (q.data?.unread ?? 0) + work;
  const failed = useOutgoing().find((m) => m.error !== null);
  const label = failed ? t('badge.failed') : n > 0 ? t('badge.unread', { count: n }) : t('badge.open');
  return (
    <Link className="o-navbar__item o-navbar__icon" to={failed ? `/a/messages/discussions?c=${failed.chatId}` : work > 0 && work === n ? '/a/messages/discussions?v=notes' : '/a/messages/discussions'} aria-label={label} title={label}>
      <ChatIcon />
      {failed ? <span className="o-systray-counter" aria-hidden="true">{MARK}</span> : n > 0 && <span className="o-systray-counter" dir="ltr">{n > 99 ? '99+' : n}</span>}
    </Link>
  );
}
