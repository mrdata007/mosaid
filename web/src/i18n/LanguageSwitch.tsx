// UI language switch controls (Français <-> العربية). Sets dir="rtl" and lang="ar" on <html>.
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useOptionalSession } from '../auth/session';
import { useToast } from '../views/states/states';
import type { AppLanguage } from './direction';
import { setLanguage } from './index';
import './language-switch.css';

const OPTIONS: { code: AppLanguage; label: string; lang: AppLanguage }[] = [
  { code: 'fr', label: 'Français', lang: 'fr' },
  { code: 'ar', label: 'العربية', lang: 'ar' },
];

function useAccountLanguage() {
  const session = useOptionalSession();
  const { i18n } = useTranslation('common');
  const toast = useToast();
  return async (lng: AppLanguage) => {
    try {
      await setLanguage(lng);
      if (session?.view === 'signed_in') await session.auth.accountLanguage(lng);
    } catch {
      toast.warning(i18n.t('states.mailLanguageSaveError', { ns: 'common' }));
    }
  };
}

/** Two-button toggle used in Paramètres généraux and Mon profil. */
export function LanguageButtons() {
  const { i18n } = useTranslation();
  const [busy, setBusy] = useState(false);
  const save = useAccountLanguage();
  const current: AppLanguage = i18n.language === 'ar' ? 'ar' : 'fr';

  async function pick(lng: AppLanguage) {
    if (busy) return;
    setBusy(true);
    try {
      await save(lng);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="mo-lang" role="group" aria-label={current === 'ar' ? 'لغة الواجهة' : "Langue de l'interface"}>
      {OPTIONS.map((o) => (
        <button
          key={o.code}
          type="button"
          lang={o.lang}
          className="mo-lang__btn"
          aria-pressed={current === o.code}
          disabled={busy}
          onClick={() => void pick(o.code)}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

/** One-click menu item inside the top-bar UserMenu dropdown. */
export function LanguageMenuItem({ onDone }: { onDone: () => void }) {
  const { i18n } = useTranslation();
  const next: AppLanguage = i18n.language === 'ar' ? 'fr' : 'ar';
  const save = useAccountLanguage();
  return (
    <button
      type="button"
      role="menuitem"
      lang={next}
      className="o-menu__item"
      onClick={() => {
        onDone();
        void save(next);
      }}
    >
      {next === 'ar' ? 'العربية' : 'Français'}
    </button>
  );
}

/** Compact language switch for the pre-login AuthCard. */
export function AuthLanguageToggle() {
  const { i18n } = useTranslation();
  const next: AppLanguage = i18n.language === 'ar' ? 'fr' : 'ar';
  return (
    <div className="mo-lang__auth">
      <button type="button" lang={next} className="mo-lang__link" onClick={() => void setLanguage(next)}>
        {/* a globe, so the switch reads without reading (shown on the split sign-in screens only) */}
        <svg className="mo-lang__globe" viewBox="0 0 24 24" aria-hidden="true" focusable="false" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round">
          <circle cx="12" cy="12" r="9" />
          <path d="M3 12h18M12 3c2.5 2.6 3.8 5.6 3.8 9s-1.3 6.4-3.8 9c-2.5-2.6-3.8-5.6-3.8-9S9.5 5.6 12 3Z" />
        </svg>
        {next === 'ar' ? 'العربية' : 'Français'}
      </button>
    </div>
  );
}
