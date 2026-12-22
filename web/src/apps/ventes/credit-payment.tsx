import { invoicesGet, type CustomerRefundRow } from '@erp/contract';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { useOp } from '../../api/query';
import { Money } from '../../i18n/Money';
import { Dialog } from '../../views/dialog/Dialog';
import { ErrorState, Loading } from '../../views/states/states';
import type { Invoice } from './factures.form';
import { INVOICE_PATH, recordPath } from './links';
import { InvoicePaymentWithNext } from './next-step';
import { CancelRefundDialog, RefundDialog, RefundList, useMayRefund } from './refund';

/**
 * The credit reduces the original receivable. A collection can never be allocated to the credit itself.
 * A credit owed to the customer sits in the matching of the payment that paid the original invoice: the steps to use it
 * on another invoice are said in words (2026-12-22; run on the database in db/test/document-open-and-money-once.test.ts).
 * 1601: or the money is given back (refund.tsx); the refunds already made for this credit note are listed under it.
 */
export function CreditPaymentDialog({ rec, onClose }: { rec: Invoice; onClose: () => void }) {
  const { t } = useTranslation('views');
  const { t: sales } = useTranslation('ventes');
  const [collect, setCollect] = useState(false);
  const [refunding, setRefunding] = useState(false);
  const [cancelling, setCancelling] = useState<CustomerRefundRow | null>(null);
  const mayRefund = useMayRefund();
  const invoiceId = rec.corrects!.invoiceId;
  const q = useOp(invoicesGet, { invoiceId });
  const source = q.data;
  const original = source?.kind === 'invoice' && source.id === invoiceId && source.customerId === rec.customerId && source.status === 'posted' ? source : null;
  const due = original?.openCentimes;
  const credit = original?.creditCentimes;
  const canCollect = due != null && due > 0 && !q.error && !q.isFetching;
  const canRefund = mayRefund && due === 0 && credit != null && credit > 0 && !q.error && !q.isFetching;
  const title = sales('factureForm.actions.payment');
  if (collect && original && !q.error && due != null && due > 0) return <InvoicePaymentWithNext rec={original} onClose={onClose} />;
  if (refunding) return <RefundDialog customerId={rec.customerId} creditNoteId={rec.id} onClose={onClose} />;
  if (cancelling) return <CancelRefundDialog refund={cancelling} onClose={() => setCancelling(null)} />;
  return (
    <Dialog title={title} onClose={onClose} buttons={[
      ...(canCollect ? [{ label: title, primary: true, onClick: () => setCollect(true) }] : []),
      ...(canRefund ? [{ label: sales('refund.action'), primary: true, onClick: () => setRefunding(true) }] : []),
      { label: t('actionsMenu.close'), onClick: onClose },
    ]}>
      <Link to={recordPath(INVOICE_PATH, invoiceId)}>{t('actionsMenu.corrected')} <bdi>{rec.corrects?.displayNumber}</bdi></Link>
      {q.isPending ? <Loading rows={2} /> : q.error ? <ErrorState error={q.error} onRetry={q.refetch} />
        : due == null ? <p role="alert">{t('actionsMenu.unavailable')}</p>
        : due > 0 ? <p>{t('actionsMenu.remaining')} <Money centimes={due} /></p>
        : credit != null && credit > 0 ? <>
          <p>{t('actionsMenu.creditDue')} <Money centimes={credit} /></p>
          <p>{t('actionsMenu.creditUse')}</p>
          <ol>
            <li>{t('actionsMenu.creditUseRelease')}</li>
            <li>{t('actionsMenu.creditUsePayment')}</li>
            <li>{t('actionsMenu.creditUseAllocate')}</li>
          </ol>
        </>
        : original?.paymentState === 'in_payment' ? <p>{t('actionsMenu.inPayment')}</p>
        : <p>{t('actionsMenu.settled')}</p>}
      <RefundList customerId={rec.customerId} creditNoteId={rec.id} onCancel={setCancelling} />
    </Dialog>
  );
}
