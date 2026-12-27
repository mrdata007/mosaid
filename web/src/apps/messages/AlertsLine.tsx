// Under the list of chats: alerts on this phone, yes or no.
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { teamChatPushKey } from '@erp/contract';
import { useApiClient, useOp } from '../../api/query';
import { useSession } from '../../auth/session';
import { INSTALL_PATH } from '../../pwa/install';
import { BellIcon } from '../../views/icons-shell';
import { alertsState, turnOff, turnOn } from './alerts';

export function AlertsLine({ me }: { me: string }) {
  const { t, i18n } = useTranslation('messages');
  const client = useApiClient();
  const { shared } = useSession();
  const server = useOp(teamChatPushKey, {});
  const [state, setState] = useState(() => alertsState(me));
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  // a shared computer has no person of its own to alert
  if (shared || !server.data?.key || state === 'none') return null;

  const change = async (work: () => Promise<unknown>) => {
    setBusy(true);
    setFailed(false);
    await work().catch(() => setFailed(true));
    setState(alertsState(me));
    setBusy(false);
  };
  return (
    <div className="mo-msg-alerts">
      <BellIcon />
      <p role="status">{failed ? t('alerts.failed') : t(`alerts.${state}`)}</p>
      {state === 'install' && <Link className="o-btn o-btn--secondary" to={INSTALL_PATH}>{t('alerts.how')}</Link>}
      {state === 'off' && (
        <button type="button" className="o-btn o-btn--secondary" disabled={busy} onClick={() => void change(() => turnOn(client, me, i18n.language === 'ar' ? 'ar' : 'fr'))}>
          {t('alerts.turnOn')}
        </button>
      )}
      {state === 'on' && <button type="button" className="o-btn o-btn--link" disabled={busy} onClick={() => void change(turnOff)}>{t('alerts.turnOff')}</button>}
    </div>
  );
}
