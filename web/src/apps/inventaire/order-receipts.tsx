// `?po=<order id>` on the receipts list, in either app: only that order's receipts, said over the rows.
import { purchaseOrdersGet } from '@erp/contract';
import { Link, useSearchParams } from 'react-router';
import { useOp } from '../../api/query';
import { i18n } from '../../i18n';
import { useLabel } from '../../shell/context';
import { useAction } from '../../shell/ActionPage';
import type { LabelKey } from '../registry';

const k = (s: string) => `inventaire:receipts.${s}` as LabelKey;
const ITEM_NONE = '00000000-0000-4000-8000-000000000000';

/** `?po=<order id>` (the order's "Reçu N" with several receipts): only that order's receipts (receipts.list purchaseOrderId). */
export function useOrderFilter(): { purchaseOrderId: string } | Record<string, never> {
  const [params] = useSearchParams();
  const po = params.get('po');
  return po && UUID.test(po) ? { purchaseOrderId: po } : {};
}
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The line over the rows while the list shows one order's receipts: which order, and the way back to all. */
export function OrderReceiptsBanner() {
  const label = useLabel();
  const a = useAction();
  const filter = useOrderFilter();
  const id = 'purchaseOrderId' in filter ? filter.purchaseOrderId : null;
  const order = useOp(purchaseOrdersGet, { purchaseOrderId: id ?? ITEM_NONE }, { enabled: id !== null });
  if (id === null) return null;
  const number = order.data ? order.data.displayNumber ?? i18n.t('receipts.draftOrder', { ns: 'inventaire' }) : '…';
  return (
    <p className="o-form-banner o-po-receipts-of" role="status" data-tone="info">
      {i18n.t('receipts.ofOrder', { ns: 'inventaire', number })}
      <Link className="o-link" to={`/a/achats/bons/${id}`}>
        {label(k('openOrder'))}
      </Link>
      <Link className="o-link" to={`/a/${a.app.id}/receptions`}>
        {label(k('allReceipts'))}
      </Link>
    </p>
  );
}

