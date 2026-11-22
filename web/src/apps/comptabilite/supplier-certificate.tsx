import { useTranslation } from 'react-i18next';
import { formatDateValue } from '../../views/list/widgets';
import type { Supplier } from './fournisseurs';

export function SupplierCertificateNotice({ rec }: { rec: Supplier }) {
  const { t } = useTranslation('compta');
  if (rec.taxCertificateStatus === 'valid') return null;
  const message = rec.taxCertificateStatus === 'expired' && rec.taxCertificateExpiresOn
    ? t('supplierCertificate.expired', { date: formatDateValue(rec.taxCertificateExpiresOn) })
    : t('supplierCertificate.missing');
  return <p className="o-form-banner" role="status" data-tone="warning">{message}</p>;
}
