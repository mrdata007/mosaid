// Plain centred card with the Mosaid logo (restyled on the catalogue's login page J03 in W10).
// With `aside` (the password sign-in): a split screen on desktop, the form on the reading start side and the
// aside (what Mosaid is, who publishes it) on the other; one column on a phone.
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { MosaidLogo } from '../shell/MosaidLogo';
import './auth.css';

export function AuthCardFrame({ title, children, languageSwitch, aside }: { title: string; children?: ReactNode; languageSwitch?: ReactNode; aside?: ReactNode }) {
  const { t } = useTranslation('auth');
  if (aside) {
    return (
      <main className="mo-auth mo-auth--split">
        <section className="mo-auth__pane" aria-labelledby="mo-auth-title">
          <div className="mo-auth__bar">
            <MosaidLogo className="mo-auth__logo" alt={t('logo')} />
            {languageSwitch}
          </div>
          <div className="mo-auth__body">
            <h1 id="mo-auth-title" className="mo-auth__title">
              {title}
            </h1>
            {children}
          </div>
        </section>
        {aside}
      </main>
    );
  }
  return (
    <main className="mo-auth">
      <section className="mo-auth__card" aria-labelledby="mo-auth-title">
        {languageSwitch}
        <MosaidLogo className="mo-auth__logo" alt={t('logo')} />
        <h1 id="mo-auth-title" className="mo-auth__title">
          {title}
        </h1>
        {children}
      </section>
    </main>
  );
}

export function AuthError({ text }: { text: string | null }) {
  return (
    <p className="mo-auth__error" role="alert">
      {text && <WarningIcon />}
      {text}
    </p>
  );
}

/** A warning sign before the sentence, so the problem reads before the words (drawn on the sign-in screens only). */
function WarningIcon() {
  return (
    <svg className="mo-auth__error-icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M10.3 3.9 2.4 17.6A2 2 0 0 0 4.1 20.6h15.8a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0Z" />
      <path d="M12 9v4.5M12 17h.01" />
    </svg>
  );
}
