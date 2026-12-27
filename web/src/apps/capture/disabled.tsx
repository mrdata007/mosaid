// Capture switched off for the company (shell/ActionPage): the page keeps its name, says why and offers the manual way.
import { Link } from 'react-router';
import { useTranslation } from 'react-i18next';
import { useLabel } from '../../shell/context';
import { Empty } from '../../views/states/states';
import type { ActionDef } from '../registry';
import { PageTitle } from '../page-title';

export function CaptureDisabled({ canCreateBill, titleKey }: { canCreateBill: boolean; titleKey: ActionDef['titleKey'] }) {
  const { t } = useTranslation('shell');
  const label = useLabel();
  return (
    <div className="o-content" data-capture-disabled="">
      <PageTitle>{label(titleKey)}</PageTitle>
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
