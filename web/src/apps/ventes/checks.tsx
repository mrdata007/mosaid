// Block B5a (0773): when "Confirmer" on a draft invoice fails with check_required, read exactly which
// check(s) are missing (company_legal / customer / first invoice) via invoices.missing_checks and let
// the user request the exact missing one(s) — or both customer & first invoice in one click.
import { customersRequestCheck, invoicesMissingChecks, invoicesRequestCheck } from '@erp/contract';
import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { ApiFailure } from '../../api/errors';
import { refreshAfterWrite, useApiClient, useOp } from '../../api/query';
import { grants } from '../permissions';
import { useOpenable } from '../links';
import { usePermissions } from '../../shell/context';
import { useToast } from '../../views/states/states';

const SP = ' ';

export function MissingChecksDetail({ rec, onClose }: { rec: { id: string; customerName: string }; onClose?: () => void }) {
  const { t } = useTranslation('ventes');
  const client = useApiClient();
  const queryClient = useQueryClient();
  const granted = usePermissions();
  const open = useOpenable();
  const toast = useToast();
  const q = useOp(invoicesMissingChecks, { invoiceId: rec.id });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (q.isPending) return <p className="o-dialog__text">{t('factureForm.checkRequired.loading')}</p>;
  if (q.isError || !q.data) return <p className="o-dialog__text">{t('factureForm.checkRequired.body')}</p>;

  const d = q.data;
  const canRequestInvoice = d.firstInvoice && d.firstInvoiceStatus === 'none' && grants(granted, ['sales.manage']);
  const canRequestCustomer = d.customer && d.customerStatus === 'none' && grants(granted, ['sales.manage']);
  const companyLink = open(`/a/parametres/societes/${encodeURIComponent(d.companyId)}`);
  const customerLink = open(`/a/ventes/clients/${encodeURIComponent(d.customerId)}`);

  async function requestChecks() {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      if (canRequestCustomer) await client.callOp(customersRequestCheck, { customerId: d.customerId });
      if (canRequestInvoice) await client.callOp(invoicesRequestCheck, { invoiceId: rec.id });
      await refreshAfterWrite(queryClient, 'document');
      toast.success(t('factureForm.checkRequested'));
      onClose?.();
    } catch (e) {
      setError(e instanceof ApiFailure && e.code === 'vat_exemption_required'
        ? t('factureExemption.body')
        : t('factureForm.checkRequired.requestError'));
    } finally {
      setBusy(false);
    }
  }

  const buttonLabel = canRequestCustomer && canRequestInvoice
    ? t('factureForm.checkRequired.requestBoth')
    : canRequestCustomer
      ? t('factureForm.checkRequired.requestCustomer')
      : t('factureForm.actions.requestCheck');

  return (
    <div data-testid="missing-checks">
      <ul className="o-dialog__text">
        {d.companyLegal && (
          <li>
            {t(
              d.companyLegalStatus === 'waiting'
                ? 'factureForm.checkRequired.companyWaiting'
                : d.companyLegalStatus === 'rejected'
                  ? 'factureForm.checkRequired.companyRejected'
                  : 'factureForm.checkRequired.companyMissing',
            )}
            {companyLink && d.companyLegalStatus !== 'waiting' && (
              <>
                {SP}
                <Link className="o-link" to={companyLink} onClick={onClose}>
                  {t('factureForm.checkRequired.openCompany')}
                </Link>
              </>
            )}
          </li>
        )}
        {d.customer && (
          <li>
            {t(
              d.customerStatus === 'waiting'
                ? 'factureForm.checkRequired.customerWaiting'
                : d.customerStatus === 'rejected'
                  ? 'factureForm.checkRequired.customerRejected'
                  : 'factureForm.checkRequired.customerMissing',
              { name: rec.customerName },
            )}
            {customerLink && d.customerStatus === 'rejected' && (
              <>
                {SP}
                <Link className="o-link" to={customerLink} onClick={onClose}>
                  {t('factureForm.checkRequired.openCustomer')}
                </Link>
              </>
            )}
          </li>
        )}
        {d.firstInvoice && (
          <li>
            {t(
              d.firstInvoiceStatus === 'waiting'
                ? 'factureForm.checkRequired.invoiceWaiting'
                : d.firstInvoiceStatus === 'rejected'
                  ? 'factureForm.checkRequired.invoiceRejected'
                  : 'factureForm.checkRequired.invoiceMissing',
            )}
          </li>
        )}
      </ul>
      {error && (
        <p className="o-field__error" role="alert">
          {error}
        </p>
      )}
      {(canRequestCustomer || canRequestInvoice) && (
        <p className="o-dialog__text">
          <button type="button" className="o-btn o-btn--primary" disabled={busy} onClick={() => void requestChecks()}>
            {buttonLabel}
          </button>
        </p>
      )}
    </div>
  );
}
