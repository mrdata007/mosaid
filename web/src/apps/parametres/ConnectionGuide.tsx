import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { LanguageButtons } from '../../i18n/LanguageSwitch';

export function PersonalGuide() {
  const { t } = useTranslation('parametres');
  return <div className="o-summary-controls">
    <span>{t('languageScope')}</span><LanguageButtons />
    <details><summary>{t('connectHow')}</summary><p>{t('connectDetails')}</p></details>
  </div>;
}

export function CompanyGuide() {
  const { t } = useTranslation('parametres');
  return <Link className="o-summary-controls" to="/a/parametres/mes-connexions-ia">{t('menu.mes-connexions-ia')}</Link>;
}
