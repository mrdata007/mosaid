import { useTranslation } from 'react-i18next';
import { SelfApproveNotice } from '../../views/form/SelfApproveNotice';
import { formatDateValue } from '../../views/list/widgets';
import type { Supplier } from './fournisseurs';

export function SupplierCertificateNotice({ rec }: { rec: Supplier }) {
  const { t } = useTranslation('compta');
  const selfApprove = rec.checkStatus === 'waiting'
    ? <SelfApproveNotice subjectType="supplier" subjectId={rec.id} checkStatus={rec.checkStatus} />
    : null;
  if (rec.taxCertificateStatus === 'valid') return selfApprove;
  const message = rec.taxCertificateStatus === 'expired' && rec.taxCertificateExpiresOn
    ? t('supplierCertificate.expired', { date: formatDateValue(rec.taxCertificateExpiresOn) })
    : t('supplierCertificate.missing');
  return (
    <>
      {selfApprove}
      <p className="o-form-banner" role="status" data-tone="warning">{message}</p>
    </>
  );
}
