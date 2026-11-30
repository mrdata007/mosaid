// Plain centred card with the Mosaid logo (restyled on the catalogue's login page J03 in W10).
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import logoUrl from '../assets/mosaid-logo.svg';
import { SupportHelpLine } from '../support/SupportHelpLine';
import './auth.css';

export function AuthCardFrame({ title, children, languageSwitch }: { title: string; children?: ReactNode; languageSwitch?: ReactNode }) {
  const { t } = useTranslation('auth');
  return (
    <main className="mo-auth">
      <section className="mo-auth__card" aria-labelledby="mo-auth-title">
        {languageSwitch}
        <img className="mo-auth__logo" src={logoUrl} alt={t('logo')} />
        <h1 id="mo-auth-title" className="mo-auth__title">
          {title}
        </h1>
        {children}
        <SupportHelpLine className="mo-support-help--card" />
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
