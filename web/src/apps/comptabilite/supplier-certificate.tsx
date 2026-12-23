import { useTranslation } from 'react-i18next';
import { SelfApproveNotice } from '../../views/form/SelfApproveNotice';
import { formatDateValue } from '../../views/list/widgets';
import type { Supplier } from './fournisseurs';

export function SupplierCertificateNotice({ rec }: { rec: Supplier }) {
  const { t } = useTranslation('compta');
  const selfApprove = rec.checkStatus === 'waiting'
    ? <SelfApproveNotice subjectType="supplier" subjectId={rec.id} checkStatus={rec.checkStatus} />
    : null;
  // Only for a supplier of works or services on whom something is withheld (the server looks at his last 12 months)
  const { worksBp, servicesBp } = rec.vatWithholding ?? { worksBp: 0, servicesBp: 0 };
  if (worksBp === 0 && servicesBp === 0) return selfApprove;
  const valid = rec.taxCertificateStatus === 'valid';
  const message = [
    ...(valid ? [] : [rec.taxCertificateStatus === 'expired' && rec.taxCertificateExpiresOn
      ? t('supplierCertificate.expired', { date: formatDateValue(rec.taxCertificateExpiresOn) })
      : t('supplierCertificate.missing')]),
    ...(worksBp > 0 ? [t('supplierCertificate.works')] : []),
    ...(servicesBp > 0 ? [t(servicesBp === 10000 ? 'supplierCertificate.servicesAll' : 'supplierCertificate.servicesPart')] : []),
  ].join(' ');
  return (
    <>
      {selfApprove}
      <p className="o-form-banner" role="status" data-tone={valid ? 'info' : 'warning'}>{message}</p>
    </>
  );
}
