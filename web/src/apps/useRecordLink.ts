// The link to a record for the person on screen (record-links.ts + me.permissions). A `payment` is a customer
// payment or a supplier payment: the server's supplier_payments.get answers only the supplier ones (direction
// 'out'), so it is asked once when the person may read supplier payments; meanwhile no link is drawn.
import { supplierPaymentsGet } from '@erp/contract';
import { useOp } from '../api/query';
import { usePermissions, useShellConfig } from '../shell/context';
import { grantedRecordPath } from './record-links';

export function useRecordLink(type: string | null, id: string | null): string | null {
  const { apps } = useShellConfig();
  const granted = usePermissions();
  const isPayment = type === 'payment' && id !== null;
  const probe = useOp(supplierPaymentsGet, { paymentId: id ?? '' }, { enabled: isPayment && granted.has('supplier_payments.view') });
  if (!type || !id) return null;
  if (!isPayment) return grantedRecordPath(apps, granted, type, id);
  if (granted.has('supplier_payments.view')) {
    // still asking, or the question failed: no link rather than a wrong screen
    if (probe.isPending || probe.isError) return null;
    if (probe.data) return grantedRecordPath(apps, granted, 'supplier_payment', id);
  }
  return grantedRecordPath(apps, granted, 'payment', id);
}
