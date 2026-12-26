import type { ComponentType } from 'react';
import { useTranslation } from 'react-i18next';
import { PageTitle } from '../page-title';
import { contactHref } from '../../plan/contact';
import { usePermissions } from '../../shell/context';
import { WeeklyMoneyBrief } from './WeeklyMoneyBrief';
import '../../views/bureau/bureau.css';
import './finance.css';

type TitleKey = 'weekly.title' | 'taxSocial.title' | 'moneyReceivables.title' | 'exposure.title' | 'bankGaps.title' | 'cashWeeks.title' | 'margins.title' | 'expenses.title';

/** `titleKey` (accueil): the page's one h1, there through every state of the content (loading, refusal, empty). */
export function financePage(Content: ComponentType, titleKey: TitleKey) {
  return function FinancePage() {
    const { t } = useTranslation('accueil');
    return (
      <div className="o-content o-finance" data-bureau="journal">
        <div className="o-finance-page"><PageTitle>{t(titleKey)}</PageTitle><Content /></div>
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
        <a href={support} target="_blank" rel="noopener noreferrer">{t('finance.report')}</a>
      </p>
    </>
  );
}
