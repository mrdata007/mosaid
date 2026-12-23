import { lazy, Suspense } from 'react';
import type { SalesSendKind } from '@erp/contract';
import { expectedOf } from '../../api/draft-revision';
import { Loading } from '../../views/states/states';

const Send = lazy(() => import('./send-document').then(({ SendDocumentDialog }) => ({ default: SendDocumentDialog })));

function salesMailDialog(kind: SalesSendKind, credit = false) {
  return function SalesMailDialog({ rec, onClose }: { rec: { id: string; revision?: string | undefined }; onClose: () => void }) {
    return (
      <Suspense fallback={<Loading rows={3} />}>
        <Send kind={kind} id={rec.id} {...(kind === 'quote' ? expectedOf(rec) : {})} onClose={onClose} credit={credit} />
      </Suspense>
    );
  };
}

export const QuoteSendDialog = salesMailDialog('quote');
export const QuoteProFormaDialog = salesMailDialog('quote_proforma');
export const OrderSendDialog = salesMailDialog('order');
export const OrderProFormaDialog = salesMailDialog('order_proforma');
export const InvoiceSendDialog = salesMailDialog('invoice');
export const CreditSendDialog = salesMailDialog('invoice', true);
