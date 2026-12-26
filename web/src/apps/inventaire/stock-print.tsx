import { itemsList, locationsList, unitsList } from '@erp/contract';
import { useTranslation } from 'react-i18next';
import { useOp } from '../../api/query';
import { Dialog } from '../../views/dialog/Dialog';
import { PrintSheet } from '../../views/dialog/PrintSheet';
import { dateText, qtyInput } from '../../views/form/parse';
import type { Delivery } from './livraisons';
import type { Receipt } from './receptions';
import { locationLabel } from './location-label';
import './stock-print.css';
import { unitLabel } from '../../i18n/seed-label';

type Props = { rec: Receipt | Delivery; reference: string; labels: boolean; onClose: () => void };

/** One label per saved line, keeping the document's unit. Never use the current on-hand quantity or a cost. */
export function StockPrint({ rec, reference, labels, onClose }: Props) {
  const { t } = useTranslation('inventaire');
  const items = useOp(itemsList, {});
  const units = useOp(unitsList, {});
  const locations = useOp(locationsList, {});
  const inbound = 'receiptDate' in rec;
  const title = t(labels ? 'picking.actions.printLabels' : 'stockSheet.receipt');
  const close = t('picking.cancel.back');
  const location = locations.data?.find((l) => l.id === rec.locationId);
  const date = inbound ? rec.receiptDate : rec.deliveryDate;
  const partner = inbound ? rec.supplierName : rec.customerName;
  const loading = items.isPending || units.isPending || locations.isPending;
  const byItem = new Map((items.data ?? []).map((i) => [i.id, i]));
  const byUnit = new Map((units.data ?? []).map((u) => [u.id, unitLabel(u.code)]));
  const lines = rec.lines.map((line) => {
    const item = line.itemId && byItem.get(line.itemId);
    if (!item || !line.qty) return null;
    const unit = byUnit.get(line.unitId ?? item.baseUnitId);
    if (!unit) return null;
    return (
      <section className="o-stock-sheet__line" key={line.position}>
        {labels && <strong><bdi dir="ltr">{reference}</bdi></strong>}
        <div><bdi>{item.code}</bdi> <bdi>{item.name}</bdi></div>
        {line.description && line.description !== item.name && <div><bdi>{line.description}</bdi></div>}
        <div>{t('picking.lines.qty')} <bdi dir="ltr">{qtyInput(line.qty)} {unit}</bdi></div>
        {'batchNumber' in line && line.batchNumber && <div>{t('picking.lines.batch')} <bdi>{line.batchNumber}</bdi></div>}
        {'expiryDate' in line && line.expiryDate && <div>{t('stockSheet.expiry')} <bdi dir="ltr">{dateText(line.expiryDate)}</bdi></div>}
      </section>
    );
  });
  if (loading || items.isError || units.isError || locations.isError || !reference || !lines.length || lines.some((l) => l === null)) {
    return (
      <Dialog title={title} onClose={onClose} buttons={[{ label: close, onClick: onClose }]}>
        <p role={loading ? 'status' : 'alert'}>{t(loading ? 'stockSheet.loading' : 'stockSheet.unavailable')}</p>
      </Dialog>
    );
  }
  return (
    <PrintSheet title={title} print={t('picking.actions.print')} close={close} onClose={onClose}>
      {!labels && <dl>
        <dt>{t('picking.columns.reference')}</dt><dd><bdi dir="ltr">{reference}</bdi></dd>
        {date && <><dt>{t('picking.fields.effective')}</dt><dd><bdi dir="ltr">{dateText(date)}</bdi></dd></>}
        {partner && <><dt>{t('picking.columns.contact')}</dt><dd><bdi>{partner}</bdi></dd></>}
        {inbound && rec.supplierRef && <><dt>{t('receipts.columns.supplierRef')}</dt><dd><bdi>{rec.supplierRef}</bdi></dd></>}
        {location && <><dt>{t('receipts.fields.location')}</dt><dd><bdi>{locationLabel(location.name, location.isDefault)}</bdi></dd></>}
      </dl>}
      <div className="o-stock-sheet" data-labels={labels || undefined}>{lines}</div>
    </PrintSheet>
  );
}
