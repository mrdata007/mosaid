import { lazy, Suspense } from 'react';
import { Loading } from '../../views/states/states';
import type { PurchaseOrder } from './commandes.form';

const Compose = lazy(() => import('./purchase-send'));

export function PurchaseSendDialog(props: { rec: PurchaseOrder; onClose: () => void }) {
  return (
    <Suspense fallback={<Loading rows={3} />}>
      <Compose {...props} />
    </Suspense>
  );
}
