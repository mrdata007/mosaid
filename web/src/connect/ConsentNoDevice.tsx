// The consent page's address and its "not enrolled" card. Kept apart from the (lazy) page: the session gate
// shows this card before the app (and its router) exists, when this browser has no device.
import { useTranslation } from 'react-i18next';
import { AuthCard } from '../auth/AuthCard';

/** Where the API's /oauth/authorize sends the browser (?req=<handle>). */
export const CONSENT_PATH = '/connecteurs/autoriser';

export function isConsentPath(pathname: string): boolean {
  return pathname.replace(/\/+$/, '') === CONSENT_PATH;
}

/** A browser that is not enrolled cannot link an assistant: this sentence and nothing else. */
export function ConsentNoDevicePage() {
  const { t } = useTranslation('auth');
  return (
    <AuthCard languageSwitch={false} title={t('connect.noDeviceTitle')}>
      <p className="mo-auth__help">{t('connect.noDeviceHelp')}</p>
    </AuthCard>
  );
}
