// Accueil card "Installer Mosaid sur votre téléphone": phones only, not when Mosaid already runs installed, and not
// again once closed (remembered in this browser).
import '../i18n/ns/onboarding';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { dismissCard, INSTALL_PATH, showsInstallCard } from './install';
import './install.css';

const CLOSE_MARK = '×';

export function AccueilInstallCard() {
  const { t } = useTranslation('onboarding');
  const [shown, setShown] = useState(showsInstallCard);
  if (!shown) return null;
  return (
    <div className="mo-install-card" data-install-card>
      <svg className="mo-install-card__icon" viewBox="0 0 40 40" role="img" aria-label={t('install.icon')}>
        <rect width="40" height="40" rx="9" fill="#3B2BF5" />
        <path
          d="M0.0,52.0 L0.0,30.0 A30.0,30.0 0 0 1 50.0000,7.6393 A30.0,30.0 0 0 1 100.0,30.0 L100.0,31.0 C100.0,65.0 92.0,69.4 69.0,71.0 C78.0,63.4 80.0,59.0 80.0,50.0 L80.0,30.0 A10.0,10.0 0 0 0 60.0,30.0 L60.0,52.0 A10.0,10.0 0 0 1 40.0,52.0 L40.0,30.0 A10.0,10.0 0 0 0 20.0,30.0 L20.0,52.0 A10.0,10.0 0 0 1 0.0,52.0 Z"
          fill="#fff"
          transform="translate(8 11.08) scale(0.24)"
        />
      </svg>
      <Link className="mo-install-card__link" to={INSTALL_PATH}>
        <strong>{t('install.card.title')}</strong>
        <span>{t('install.card.help')}</span>
      </Link>
      <button
        type="button"
        className="mo-install-card__close"
        aria-label={t('install.card.dismiss')}
        onClick={() => {
          dismissCard();
          setShown(false);
        }}
      >
        {CLOSE_MARK}
      </button>
    </div>
  );
}
