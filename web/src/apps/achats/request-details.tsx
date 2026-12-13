import { useTranslation } from 'react-i18next';
import type { PoDraft, PurchaseOrder } from './commandes.form';

export function RequestDetails({ record, draft }: { record: PurchaseOrder; draft: PoDraft }) {
  const { t } = useTranslation('achats');
  const separator = ' · ';
  const buyer = record.createdByName ?? record.buyerName;
  if (!buyer && !draft.supplierRef) return null;
  return <p>
    {buyer && <span>{t('form.fields.buyer')}{separator}<bdi>{buyer}</bdi></span>}
    {draft.supplierRef && <span>{t('form.fields.supplierRef')}{separator}<bdi>{draft.supplierRef}</bdi></span>}
  </p>;
}
