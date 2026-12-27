// The bar's counter itself (MessagesBadge.tsx): its own small chunk, so the first load carries neither the op nor the words.
import '../../i18n/ns/messages';
import { teamChatState } from '@erp/contract';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { useApiClient } from '../../api/query';
import { ChatIcon } from '../../views/icons-shell';
import { BADGE_MS } from './logic';

export function Counter() {
  const { t } = useTranslation('messages');
  const client = useApiClient();
  const q = useQuery({
    queryKey: [teamChatState.name, { chatId: null }],
    queryFn: ({ signal }) => client.callOp(teamChatState, { chatId: null }, signal),
    refetchInterval: BADGE_MS,
    retry: false,
  });
  const n = q.data?.unread ?? 0;
  const label = n > 0 ? t('badge.unread', { count: n }) : t('badge.open');
  return (
    <Link className="o-navbar__item o-navbar__icon" to="/a/messages/discussions" aria-label={label} title={label}>
      <ChatIcon />
      {n > 0 && <span className="o-systray-counter" dir="ltr">{n > 99 ? '99+' : n}</span>}
    </Link>
  );
}
