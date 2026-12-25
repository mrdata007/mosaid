// Capture switched off for the company (shell/ActionPage): the page keeps its name, says why and offers the manual way.
import '../../i18n/ns/capture';
import { Link } from 'react-router';
import { useTranslation } from 'react-i18next';
import { Empty } from '../../views/states/states';
import { PageTitle } from '../page-title';

export function CaptureDisabled({ canCreateBill, titleKey }: { canCreateBill: boolean; titleKey: string }) {
  const { t } = useTranslation('shell');
  const { t: tc } = useTranslation('capture');
  return (
    <div className="o-content" data-capture-disabled="">
      <PageTitle>{tc(titleKey === 'capture:review.title' ? 'review.title' : 'upload.title')}</PageTitle>
      <Empty title={t('captureDisabled.title')} help={t('captureDisabled.help')} />
      <div className="o-state__actions">
        {canCreateBill && (
          <Link className="o-btn o-btn--primary" to="/a/comptabilite/factures-fournisseurs/new">
            {t('captureDisabled.manualBill')}
          </Link>
        )}
        <Link className="o-btn o-btn--secondary" to="/">
          {t('backHome')}
        </Link>
      </div>
    </div>
  );
}
