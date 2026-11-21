// Mounts the floating Said chat button in the Shell for owners & admins when SAID_CHAT is enabled.
// Lazy-loads SaidChatBox only when clicked so the first-load JS bundle stays well under 250 kB.
import type { saidChatStatus } from '@erp/contract';
import { lazy, Suspense, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useLazyOp } from '../api/query';
import { usePermissions } from './context';

const loadStatusOp = () => import('./said-chat-op').then((m) => m.saidChatStatus);
const LazySaidChatBox = lazy(() => import('../said-chat/SaidChatBox'));

function ChatIcon() {
  return (
    <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
    </svg>
  );
}

function SaidChatTrigger() {
  const { t } = useTranslation('shell');
  const status = useLazyOp<typeof saidChatStatus>('said_chat.status', loadStatusOp, {});
  const [open, setOpen] = useState(false);

  if (!status.data?.available || !status.data?.allowed) return null;

  if (open) {
    return (
      <Suspense fallback={null}>
        <LazySaidChatBox onClose={() => setOpen(false)} />
      </Suspense>
    );
  }

  return (
    <button
      type="button"
      className="o-said-fab"
      aria-label={t('saidFabAria')}
      onClick={() => setOpen(true)}
    >
      <ChatIcon />
      <span>{t('saidFab')}</span>
    </button>
  );
}

export function SaidChatMount() {
  const granted = usePermissions();
  // Same gate as voice chat: owner (all perms) or admin (users.manage).
  if (!granted.has('users.manage')) return null;
  return <SaidChatTrigger />;
}
