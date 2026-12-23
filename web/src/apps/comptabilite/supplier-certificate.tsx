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
  const { worksBp, servicesBp, servicesPresumed } = rec.vatWithholding ?? { worksBp: 0, servicesBp: 0, servicesPresumed: false };
  if (worksBp === 0 && servicesBp === 0) return selfApprove;
  const valid = rec.taxCertificateStatus === 'valid';
  // Only recorded as a person: a condition, and the way to correct it (the type is just below).
  const presumed = servicesPresumed ? t(servicesBp === 10000 ? 'supplierCertificate.presumedAll' : 'supplierCertificate.presumedPart') : null;
  const certain = worksBp > 0 || (servicesBp > 0 && !servicesPresumed);
  const message = [
    ...(valid || !certain ? [] : [rec.taxCertificateStatus === 'expired' && rec.taxCertificateExpiresOn
      ? t('supplierCertificate.expired', { date: formatDateValue(rec.taxCertificateExpiresOn) })
      : t('supplierCertificate.missing')]),
    ...(worksBp > 0 ? [t('supplierCertificate.works')] : []),
    ...(servicesBp > 0 && !servicesPresumed ? [t(servicesBp === 10000 ? 'supplierCertificate.servicesAll' : 'supplierCertificate.servicesPart')] : []),
  ].join(' ');
  return (
    <>
      {selfApprove}
      {certain && <p className="o-form-banner" role="status" data-tone={valid ? 'info' : 'warning'}>{message}</p>}
      {presumed && <p className="o-form-banner" role="status" data-tone="info">{presumed}</p>}
    </>
  );
}
