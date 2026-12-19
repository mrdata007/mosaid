// Achats › Produits (catalogue A-10 / A-11): the Ventes product screens (the same items), plus the purchase
// history of an item ("Historique des achats", A-03 line icon) on items.purchase_history (purchases.view):
// the last 20 order lines of sent / closed orders, newest first; unit price HT is the database's.
import { itemsPurchaseHistory } from '@erp/contract';
import { useOp } from '../../api/query';
import { Money } from '../../i18n/Money';
import { useLabel } from '../../shell/context';
import { Dialog } from '../../views/dialog/Dialog';
import type { FormAction, FormDef } from '../../views/form/types';
import { formatDateValue, formatQty } from '../../views/list/widgets';
import { Empty, ErrorState, Loading } from '../../views/states/states';
import type { LabelKey } from '../registry';
import { PRODUIT_FORM, type Product } from '../ventes/produits.form';
/** The printed order number from the server (same as purchase_orders.get); the year/number form only if it is null. */
const historyNumber = (r: { number: number; year: number; displayNumber: string | null }) => r.displayNumber ?? `${r.year}/${String(r.number).padStart(4, '0')}`;

const k = (s: string) => `achats:history.${s}` as LabelKey;

export function PurchaseHistory({ itemId }: { itemId: string }) {
  const label = useLabel();
  const q = useOp(itemsPurchaseHistory, { itemId, supplierId: null, limit: 20 });
  if (q.isPending) return <Loading rows={3} />;
  if (q.isError) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  if (!q.data || q.data.length === 0) return <Empty help={label(k('empty'))} />;
  return (
    <table className="o-po-history">
      <thead>
        <tr>
          <th>{label(k('date'))}</th>
          <th>{label(k('order'))}</th>
          <th>{label(k('supplier'))}</th>
          <th className="o-po-history__num">{label(k('qty'))}</th>
          <th className="o-po-history__num">{label(k('unitPrice'))}</th>
        </tr>
      </thead>
      <tbody>
        {q.data.map((r) => (
          <tr key={`${r.purchaseOrderId}-${r.date}-${r.qty}-${r.lineTotalCentimes}`}>
            <td>{formatDateValue(r.date)}</td>
            <td>
              <a href={`/a/achats/bons/${r.purchaseOrderId}`}>{historyNumber(r)}</a>
            </td>
            <td>{r.supplierName}</td>
            <td className="o-po-history__num" dir="ltr">
              {formatQty(r.qty)}
            </td>
            <td className="o-po-history__num">
              <Money centimes={r.unitPriceHtCentimes} />
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

export function PurchaseHistoryDialog({ rec, onClose }: { rec: Product; onClose: () => void }) {
  const label = useLabel();
  return (
    <Dialog title={`${label(k('title'))} · ${rec.name}`} onClose={onClose} buttons={[{ label: label(k('close')), primary: true, onClick: onClose }]}>
      <PurchaseHistory itemId={rec.id} />
    </Dialog>
  );
}

const historyAction: FormAction<Product> = { id: 'purchaseHistory', labelKey: k('title'), needs: ['purchases.view'], reads: true, dialog: PurchaseHistoryDialog };

/** The product form of Achats: the Ventes one with "Historique des achats" first in the gear. */
export const ACHATS_PRODUIT_FORM: FormDef<Product, unknown> = {
  ...(PRODUIT_FORM as FormDef<Product, unknown>),
  key: 'achats.produits.form',
  gear: (r) => (r ? [historyAction, ...(PRODUIT_FORM.gear?.(r) ?? [])] : []),
};
