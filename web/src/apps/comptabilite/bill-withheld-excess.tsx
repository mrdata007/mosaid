import { useTranslation } from 'react-i18next';
import { formatMoney } from '../../i18n/format';

/** FormDef.notice of a supplier bill (1615), and of a customer invoice (1619): the VAT withheld beyond what the bill still has after its credit notes, or the least of it (1616). */
export function BillWithheldExcess({ rec }: { rec: { withheldExcessCentimes?: number; withheldExcessMinCentimes?: number } }) {
  const { t } = useTranslation('compta');
  const exact = rec.withheldExcessCentimes;
  const amount = exact || rec.withheldExcessMinCentimes;
  if (!amount) return null;
  return (
    <p className="o-form-banner" role="status" data-tone="warning">
      {t(exact ? 'bills.withheldExcess' : 'bills.withheldExcessMin', { amount: formatMoney(amount) })}
    </p>
  );
}
