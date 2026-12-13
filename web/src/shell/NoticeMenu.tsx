// Systray bell (0156): the owner's and the admins' notices — a person locked out after 5 wrong PINs (for
// how long, or until unlocked), an owner who recovered his account by a code; 0193: an access sheet used
// (account activated), a new browser confirmed by its first PIN, a password lock, a password changed. Drawn only when the caller
// has notices (0194: a person also sees his own: email_cleared opens Mon profil). Opening the menu marks them read; a row opens the person.
// Times: relative, from the server's instant (chatter/time.ts, Casablanca).
import type { noticesMine, OpOutput } from '@erp/contract';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import type { TFunction } from 'i18next';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { useApiClient, useLazyOp } from '../api/query';
import { relativeTime } from '../views/chatter/time';
import { Dropdown } from '../views/Dropdown';
import { BellIcon } from '../views/icons-shell';

const loadOps = () => import('./notice-op');
const loadMine = () => loadOps().then((m) => m.noticesMine);

type Notice = OpOutput<typeof noticesMine>[number];

/** The sentence of a notice (French first). 0193: an access sheet used, a new browser, a password lock, a password changed. */
export function noticeText(t: TFunction<'shell'>, n: Pick<Notice, 'kind' | 'subjectName' | 'lockMinutes'>): string {
  const name = n.subjectName;
  switch (n.kind) {
    case 'issued_paper_rejected':
      return t('notices.issuedPaperRejected');
    case 'owner_recovered':
      return t('notices.recovered', { name });
    case 'recovery_email_set':
      return t('notices.emailSet', { name });
    case 'recovery_channel_set':
      return t('notices.channelSet', { name });
    case 'account_activated':
      return t('notices.activated', { name });
    case 'new_browser':
      return t('notices.newBrowser', { name });
    case 'pin_setup_resumed':
      return t('notices.pinSetupResumed', { name });
    case 'password_changed':
      return t('notices.passwordChanged', { name });
    case 'email_cleared':
      return t('notices.emailCleared');
    case 'password_locked':
      return n.lockMinutes === null ? t('notices.passwordLockedUntilUnlocked', { name }) : t('notices.passwordLockedFor', { name, count: n.lockMinutes });
    case 'member_locked':
      return n.lockMinutes === null ? t('notices.lockedUntilUnlocked', { name }) : t('notices.lockedFor', { name, count: n.lockMinutes });
    case 'owner_transfer_initiated':
      return t('notices.ownerTransferInitiated', { name });
    case 'owner_transfer_requested':
      return t('notices.ownerTransferRequested', { name });
    case 'owner_transfer_cancelled':
      return t('notices.ownerTransferCancelled', { name });
    case 'owner_transferred':
      return t('notices.ownerTransferred', { name });
  }
}

function MarkRead({ unread }: { unread: number }) {
  const client = useApiClient();
  const queryClient = useQueryClient();
  useEffect(() => {
    if (unread === 0) return;
    void loadOps()
      .then((m) => client.callOp(m.noticesRead, {}))
      .then(() => queryClient.invalidateQueries({ queryKey: ['notices.mine'] }))
      .catch(() => undefined);
  }, [unread, client, queryClient]);
  return null;
}

export function NoticeMenu() {
  const { t } = useTranslation('shell');
  const q = useLazyOp<typeof noticesMine>('notices.mine', loadMine, {});
  // The clock of the relative times: read once, like the chatter's.
  const [now] = useState(() => new Date());
  const rows: Notice[] = q.data ?? [];
  if (rows.length === 0) return null;
  const unread = rows.filter((r) => !r.read).length;
  return (
    <Dropdown
      label={unread > 0 ? t('systray.noticesN', { n: unread }) : t('systray.notices')}
      align="end"
      buttonClassName="o-navbar__item o-navbar__icon"
      menuClassName="o-menu o-activity-menu"
      button={
        <>
          <BellIcon />
          {unread > 0 && <span className="o-systray-counter">{unread}</span>}
        </>
      }
    >
      {(close) => (
        <>
          <MarkRead unread={unread} />
          {rows.map((n) => (
            <Link
              key={n.id}
              to={
                n.kind === 'issued_paper_rejected'
                  ? '/a/comptabilite/portefeuille'
                  : n.kind === 'owner_transfer_initiated'
                    ? '/a/parametres/general?section=utilisateurs'
                    : n.kind === 'email_cleared' || n.kind === 'owner_transfer_requested' || n.kind === 'owner_transfer_cancelled'
                      ? '/profil'
                      : `/a/parametres/utilisateurs/${encodeURIComponent(n.subjectUserId)}`
              }
              className="o-activity-menu__group o-notice"
              data-unread={n.read ? undefined : 'true'}
              role="menuitem"
              tabIndex={-1}
              data-menu-focus
              onClick={() => close()}
            >
              <BellIcon className="o-activity-menu__icon" />
              <div>
                <div className="o-activity-menu__title">
                  {noticeText(t, n)}
                </div>
                <div className="o-activity-menu__counts">
                  {!n.read && <span className="o-notice__unread">{t('systray.unread')}</span>}
                  {relativeTime(n.createdAt, now)}
                </div>
              </div>
            </Link>
          ))}
        </>
      )}
    </Dropdown>
  );
}
