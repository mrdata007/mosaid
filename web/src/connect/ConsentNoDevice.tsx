// The consent page's address and its "not enrolled" card. Kept apart from the (lazy) page: the session gate
// shows this card before the app (and its router) exists, when this browser has no device.
import { useTranslation } from 'react-i18next';
import { AuthCard } from '../auth/AuthCard';
import './consent.css';

/** Where the API's /oauth/authorize sends the browser (?req=<handle>). */
export const CONSENT_PATH = '/connecteurs/autoriser';

export function isConsentPath(pathname: string): boolean {
  return pathname.replace(/\/+$/, '') === CONSENT_PATH;
}

/** The picture of a dead end: a clock (the request is over) or a locked screen (not this browser, not this account). */
export function ConsentPicture({ kind }: { kind: 'expired' | 'locked' }) {
  return (
    <svg className="mo-consent__picture" viewBox="0 0 64 64" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
      {kind === 'expired' ? (
        <>
          <circle cx="32" cy="32" r="24" fill="var(--design-selected)" />
          <path d="M32 18v14l10 6" />
        </>
      ) : (
        <>
          <rect x="16" y="6" width="32" height="52" rx="6" fill="var(--design-selected)" />
          <rect x="23" y="29" width="18" height="15" rx="3" fill="var(--design-sheet)" />
          <path d="M27 29v-4a5 5 0 0 1 10 0v4M29 51h6" />
        </>
      )}
    </svg>
  );
}

/** The next step of a dead end: the app's own address (a full load, so the session is read again). */
export function ConsentNext({ label }: { label: string }) {
  return (
    <a className="mo-auth__submit mo-consent__next" href="/">
      {label}
    </a>
  );
}

/** A browser that is not enrolled cannot link an assistant: no request is read; the way on is to sign in. */
export function ConsentNoDevicePage() {
  const { t } = useTranslation('auth');
  return (
    <AuthCard languageSwitch={false} title={t('connect.noDeviceTitle')}>
      <ConsentPicture kind="locked" />
      <p className="mo-auth__help">{t('connect.noDeviceHelp')}</p>
      <ConsentNext label={t('connect.signIn')} />
    </AuthCard>
  );
}
