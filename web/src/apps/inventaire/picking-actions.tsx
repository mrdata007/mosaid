import { lazy, Suspense, useState } from 'react';
import { i18n, withArabic } from '../../i18n';
import { Dialog } from '../../views/dialog/Dialog';
import { InvoiceIcon } from '../../views/icons';
import type { FormAction } from '../../views/form/types';
import type { SelectionAction } from '../../views/list/types';
import { RECEIPT_DRAFT_NEEDS } from '../permissions';
import type { LabelKey } from '../registry';
import type { Delivery } from './livraisons';
import type { Receipt } from './receptions';

export type Picking = Receipt | Delivery;
export type PickingKind = 'receipt' | 'delivery';
export type PickingDialogProps = { onClose: () => void } & (
  | { action: 'release' | 'reserve'; kind: PickingKind; rows: readonly unknown[] }
  | { action: 'duplicate' | 'scrap'; rec: Picking }
  | { action: 'details'; rec: Delivery }
);
const Tools = lazy(() => withArabic(import('./picking-dialogs')));
const key = (name: string) => `inventaire:picking.actions.${name}` as LabelKey;

function OpenTool(props: PickingDialogProps) {
  return (
    <Suspense fallback={<Dialog title={i18n.t('allocation.loading', { ns: 'inventaire' })} buttons={[]} onClose={props.onClose}>{null}</Dialog>}>
      <Tools {...props} />
    </Suspense>
  );
}

export function releaseSelected(kind: PickingKind): SelectionAction {
  return {
    id: 'unreserve', labelKey: key('unreserve'), stub: false,
    needs: [kind === 'receipt' ? 'purchases.manage' : 'sales.manage'],
    dialog: ({ rows, onClose }) => <OpenTool kind={kind} action="release" rows={rows ?? []} onClose={onClose} />,
  };
}

export function allocationAction<R extends Picking>(r: R): FormAction<R> {
  const receipt = 'supplierId' in r;
  const id = r.allocationReleased ? 'reserve' : 'unreserve';
  return {
    id, labelKey: key(id), requiresClean: true,
    needs: [receipt ? 'purchases.manage' : 'sales.manage'],
    dialog: ({ rec, onClose }) => <OpenTool kind={receipt ? 'receipt' : 'delivery'}
      action={rec.allocationReleased ? 'reserve' : 'release'} rows={[rec]} onClose={onClose} />,
  };
}

export function pickingGear<R extends Picking>(r: R): FormAction<R>[] {
  const receipt = 'supplierId' in r;
  const gear: FormAction<R>[] = [];
  if (r.lines.length && r.lines.every(l => l.itemId && l.qty && Number(l.qty) > 0)) {
    gear.push({
      id: 'duplicate', labelKey: key('duplicate'), requiresClean: true,
      needs: receipt ? RECEIPT_DRAFT_NEEDS : ['sales.manage'],
      dialog: ({ rec, onClose }) => <OpenTool action="duplicate" rec={rec} onClose={onClose} />,
    });
  }
  const linked = receipt ? r.purchaseOrderId && r.lines.some(l => l.poLineId)
    : r.salesOrderId && r.lines.some(l => l.salesOrderLineId);
  if (r.status === 'draft' && linked && !r.allocationReleased) gear.push(allocationAction(r));
  // Only goods that have arrived or have not yet left may move to quarantine.
  if (r.locationId && r.lines.some(l => l.itemId) && (receipt ? r.status === 'posted' : r.status === 'draft')) {
    gear.push({
      id: 'scrap', labelKey: key('scrap'), needs: ['stock.post', 'stock.view_movements'], requiresClean: true,
      dialog: ({ rec, onClose }) => <OpenTool action="scrap" rec={rec} onClose={onClose} />,
    });
  }
  return gear;
}

export function AllocationNotice({ rec }: { rec: Picking }) {
  if (rec.status !== 'draft' || !rec.allocationReleased) return null;
  return <p className="o-form-banner" data-tone="warning" role="status">{i18n.t('allocation.released', { ns: 'inventaire' })}</p>;
}

export function DeliveryDetails({ rec }: { rec: Delivery }) {
  const [show, setShow] = useState(false);
  // A draft has planned quantities but no movements to open in the ledger.
  if (rec.displayNumber !== null) return null;
  return (
    <div className="o-smart-buttons">
      <button type="button" className="o-smart o-smart--fit" aria-haspopup="dialog" onClick={() => setShow(true)}>
        <InvoiceIcon className="o-smart__icon" />
        <span className="o-smart__text">
          <span className="o-smart__label">{i18n.t('picking.smart.detailed', { ns: 'inventaire' })}</span>
        </span>
      </button>
      {show && <OpenTool action="details" rec={rec} onClose={() => setShow(false)} />}
    </div>
  );
}
