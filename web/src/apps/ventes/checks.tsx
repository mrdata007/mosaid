// Block B5a (0773): when "Confirmer" on a draft invoice fails with check_required, read exactly which
// check(s) are missing (company_legal / customer / first invoice) via invoices.missing_checks and let
// the user request the exact missing one(s) — or both customer & first invoice in one click.
// First invoice in fewer steps (live test 2026-12-15): the company OWNER may approve his own checks (decide_text_check,
// 0231: self-approval allowed when app.is_owner() AND app._owner_may_self_approve(), true since 0076). Instead of
// asking the Checker and going to the Vérification app, the owner gets one button here, "Valider et confirmer": it
// opens (or finds) the customer / first-invoice checks, approves them with checks.decide, then confirms the invoice
// again (onRetry). Only for the owner holding text.check, only for checks that are 'none' or 'waiting' (a rejected
// one stays a decision to read), never for the company's legal details (their own PIN step, Paramètres). Everyone
// else keeps the request button exactly as before; the database still refuses a non-owner's self-approval.
import { checksDecide, customersRequestCheck, invoicesMissingChecks, invoicesRequestCheck, meCompany } from '@erp/contract';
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

type CheckState = 'none' | 'waiting' | 'approved' | 'rejected' | 'superseded';
type Missing = {
  companyLegal: boolean;
  customer: boolean;
  customerStatus: CheckState;
  firstInvoice: boolean;
  firstInvoiceStatus: CheckState;
};

/**
 * May this caller approve the missing checks himself, on the spot? The owner (me.company isOwner) holding text.check and
 * the right to open them (sales.manage), when the company's legal details are not among them and each missing check is
 * still open ('none' or 'waiting'). Pure.
 */
export function ownerMaySelfApprove(d: Missing, isOwner: boolean, granted: ReadonlySet<string>): boolean {
  if (!isOwner || !grants(granted, ['text.check', 'sales.manage'])) return false;
  if (d.companyLegal || (!d.customer && !d.firstInvoice)) return false;
  const open = (s: CheckState) => s === 'none' || s === 'waiting';
  return (!d.customer || open(d.customerStatus)) && (!d.firstInvoice || open(d.firstInvoiceStatus));
}

export function MissingChecksDetail({ rec, onClose, onRetry }: { rec: { id: string; customerName: string }; onClose?: () => void; onRetry?: () => void }) {
  const { t } = useTranslation('ventes');
  const client = useApiClient();
  const queryClient = useQueryClient();
  const granted = usePermissions();
  const open = useOpenable();
  const toast = useToast();
  const q = useOp(invoicesMissingChecks, { invoiceId: rec.id });
  const company = useOp(meCompany, {});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (q.isPending) return <p className="o-dialog__text">{t('factureForm.checkRequired.loading')}</p>;
  if (q.isError || !q.data) return <p className="o-dialog__text">{t('factureForm.checkRequired.body')}</p>;

  const d = q.data;
  const canRequestInvoice = d.firstInvoice && d.firstInvoiceStatus === 'none' && grants(granted, ['sales.manage']);
  const canRequestCustomer = d.customer && d.customerStatus === 'none' && grants(granted, ['sales.manage']);
  const selfApprove = ownerMaySelfApprove(d, company.data?.isOwner === true, granted);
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

  async function approveAndPost() {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      // the same ops as the Checker's screen: open (or find) each missing check, then approve it
      if (d.customer) {
        const { checkId } = await client.callOp(customersRequestCheck, { customerId: d.customerId });
        await client.callOp(checksDecide, { checkId, approve: true, note: null });
      }
      if (d.firstInvoice) {
        const { checkId } = await client.callOp(invoicesRequestCheck, { invoiceId: rec.id });
        await client.callOp(checksDecide, { checkId, approve: true, note: null });
      }
      await refreshAfterWrite(queryClient, 'document');
      if (onRetry) onRetry();
      else {
        toast.success(t('factureForm.checkRequired.selfApproved'));
        onClose?.();
      }
    } catch (e) {
      const code = e instanceof ApiFailure ? e.code : 'network';
      // vat_exemption_required comes from invoices.request_check (app.require_invoice_vat_evidence, 0543), called above
      setError(
        code === 'vat_exemption_required'
          ? t('factureExemption.body')
          : code === 'forbidden_role'
            ? t('factureForm.checkRequired.selfForbidden')
            : t('factureForm.checkRequired.selfError'),
      );
      // what was approved before the failure stays approved: read the checks again
      await refreshAfterWrite(queryClient, 'document');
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
      {selfApprove ? (
        <>
          <p className="o-dialog__text">{t('factureForm.checkRequired.selfIntro')}</p>
          <p className="o-dialog__text">
            <button type="button" className="o-btn o-btn--primary" disabled={busy} onClick={() => void approveAndPost()} data-testid="self-approve">
              {busy ? t('factureForm.checkRequired.selfBusy') : t('factureForm.checkRequired.selfApprove')}
            </button>
          </p>
        </>
      ) : (canRequestCustomer || canRequestInvoice) && (
        <p className="o-dialog__text">
          <button type="button" className="o-btn o-btn--primary" disabled={busy} onClick={() => void requestChecks()}>
            {buttonLabel}
          </button>
        </p>
      )}
    </div>
  );
}
