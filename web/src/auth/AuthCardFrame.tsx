// Plain centred card with the Mosaid logo (restyled on the catalogue's login page J03 in W10).
// With `aside` (the password sign-in): a split screen on desktop, the form on the reading start side and the
// aside (what Mosaid is, who publishes it) on the other; one column on a phone.
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import logoUrl from '../assets/mosaid-logo.svg';
import logoDarkUrl from '../assets/mosaid-logo-dark.svg';
import './auth.css';

export function AuthCardFrame({ title, children, languageSwitch, aside }: { title: string; children?: ReactNode; languageSwitch?: ReactNode; aside?: ReactNode }) {
  const { t } = useTranslation('auth');
  if (aside) {
    return (
      <main className="mo-auth mo-auth--split">
        <section className="mo-auth__pane" aria-labelledby="mo-auth-title">
          <div className="mo-auth__bar">
            {/* the dark theme swaps in the copy with the white word (the indigo m stays): CSS shows one of the two */}
            <img className="mo-auth__logo mo-auth__logo--light" src={logoUrl} alt={t('logo')} />
            <img className="mo-auth__logo mo-auth__logo--dark" src={logoDarkUrl} alt={t('logo')} />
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
        <img className="mo-auth__logo" src={logoUrl} alt={t('logo')} />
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
      {text}
    </p>
  );
}
