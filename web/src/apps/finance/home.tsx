import type { ComponentType } from 'react';
import { useTranslation } from 'react-i18next';
import { contactHref } from '../../plan/contact';
import { usePermissions } from '../../shell/context';
import { WeeklyMoneyBrief } from './WeeklyMoneyBrief';
import './finance.css';

export function financePage(Content: ComponentType) {
  return function FinancePage() {
    return (
      <div className="o-content o-finance">
        <div className="o-finance-page"><Content /></div>
      </div>
    );
  };
}

export function FinanceHome() {
  const { t, i18n } = useTranslation('accueil');
  const granted = usePermissions();
  const support = contactHref() ?? 'mailto:contact@mosaid.ma?subject=Mosaid%20Finance';
  return (
    <>
      {i18n.language.startsWith('ar') && <p className="o-finance-descriptor">{t('finance.description')}</p>}
      <WeeklyMoneyBrief owner={granted.has('finance:owner')} />
      <p className="o-finance-support">
        {t('finance.source')}
        <a href={support} target="_blank" rel="noopener noreferrer">{t('finance.report')}</a>
      </p>
    </>
  );
}
