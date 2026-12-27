// The bar's counter itself (MessagesBadge.tsx): its own small chunk, so the first load carries neither the op nor the words.
import '../../i18n/ns/messages';
import { teamChatState } from '@erp/contract';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { useEffect } from 'react';
import { Link, useNavigate } from 'react-router';
import { useApiClient } from '../../api/query';
import { ChatIcon } from '../../views/icons-shell';
import { resumeAlerts } from './alerts';
import { BADGE_MS } from './logic';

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
  const n = q.data?.unread ?? 0;
  const label = n > 0 ? t('badge.unread', { count: n }) : t('badge.open');
  return (
    <Link className="o-navbar__item o-navbar__icon" to="/a/messages/discussions" aria-label={label} title={label}>
      <ChatIcon />
      {n > 0 && <span className="o-systray-counter" dir="ltr">{n > 99 ? '99+' : n}</span>}
    </Link>
  );
}
