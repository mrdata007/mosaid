import { useTranslation } from 'react-i18next';
import { formatMoney } from '../../i18n/format';

/** FormDef.notice of a supplier bill (1615): the VAT withheld beyond what the bill still has after its credit notes. */
export function BillWithheldExcess({ rec }: { rec: { withheldExcessCentimes?: number } }) {
  const { t } = useTranslation('compta');
  if (!rec.withheldExcessCentimes) return null;
  return (
    <p className="o-form-banner" role="status" data-tone="warning">
      {t('bills.withheldExcess', { amount: formatMoney(rec.withheldExcessCentimes) })}
    </p>
  );
}
