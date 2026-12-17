import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { AuthLanguageToggle } from '../i18n/LanguageSwitch';
import { MosaidLogo } from '../shell/MosaidLogo';
import '../views/bureau/bureau.css';
import './terms-frame.css';

export default function TermsFrame({ children, label }: { children: ReactNode; label: string }) {
  const { t } = useTranslation('auth');
  return (
    <main className="mo-terms" data-bureau="terms" aria-label={label}>
      <header className="mo-terms__bar">
        <MosaidLogo className="mo-terms__logo" alt={t('logo')} />
        <AuthLanguageToggle />
      </header>
      {children}
    </main>
  );
}
