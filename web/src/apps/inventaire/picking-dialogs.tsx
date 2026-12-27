import { deliveriesCreate, deliveriesSetAllocation, receiptsDraft, receiptsSetAllocation, stockOnHand } from '@erp/contract';
import { useQueryClient } from '@tanstack/react-query';
import { useRef, useState, type ReactNode } from 'react';
import { useNavigate } from 'react-router';
import { useApiClient, useOp } from '../../api/query';
import { i18n } from '../../i18n';
import { Dialog } from '../../views/dialog/Dialog';
import { dateText, parseStockQty, qtyInput } from '../../views/form/parse';
import { useToast } from '../../views/states/states';
import { stockRefusal, withStockEvent } from './events';
import type { Delivery } from './livraisons';
import type { Picking, PickingDialogProps, PickingKind } from './picking-actions';
import { refusalText, useItemName, useUnitCode } from './receptions';
import { lotsHereInput, moveDraft, saveMove } from './transferts';
import './picking-dialogs.css';
import { unitLabel } from '../../i18n/seed-label';
import { locationLabel } from './location-label';

const t = (key: string) => i18n.t(`allocation.${key}` as 'allocation.close', { ns: 'inventaire' });
const action = (key: string) => i18n.t(`picking.actions.${key}` as 'picking.actions.duplicate', { ns: 'inventaire' });
const separator = ' · ';
type Close = { onClose: () => void };

function useWrite(onClose: () => void) {
  const client = useApiClient();
  const cache = useQueryClient();
  const navigate = useNavigate();
  const toast = useToast();
  const sending = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [uncertain, setUncertain] = useState(false);
  async function submit(write: () => Promise<string | null>, success: string) {
    if (sending.current) return;
    sending.current = true;
    setBusy(true);
    setError(null);
    try {
      const next = await write();
      void cache.invalidateQueries();
      toast.success(success);
      onClose();
      if (next) navigate(next);
    } catch (e) {
      const code = stockRefusal(e);
      setUncertain(code === 'network');
      if (code === 'value_changed' || code === 'already_decided') {
        void cache.invalidateQueries();
        setError(t('changed'));
      } else setError(code === 'network' ? t('unknown') : refusalText(e));
    } finally {
      sending.current = false;
      setBusy(false);
    }
  }
  return { client, submit, busy, error, uncertain };
}

function Notice({ children }: { children: ReactNode }) {
  return children ? <p role="alert" className="o-inv-refusal">{children}</p> : null;
}

export function selectedAllocations(rows: readonly unknown[], kind: PickingKind, allocate: boolean) {
  const drafts: { id: string; version: number }[] = [];
  for (const row of rows) {
    if (!row || typeof row !== 'object') return [];
    const doc = row as Record<string, unknown>;
    const orderId = kind === 'receipt' ? doc.purchaseOrderId : doc.salesOrderId;
    if (typeof orderId !== 'string' || doc.status !== 'draft' || typeof doc.id !== 'string'
      || doc.allocationReleased !== allocate || typeof doc.allocationVersion !== 'number') return [];
    drafts.push({ id: doc.id, version: doc.allocationVersion });
  }
  return drafts;
}

function Allocation({ rows, kind, allocate, onClose }: Close & {
  rows: readonly unknown[]; kind: PickingKind; allocate: boolean;
}) {
  const { busy, error, submit, client } = useWrite(onClose);
  const drafts = selectedAllocations(rows, kind, allocate);
  function save() {
    const content = JSON.stringify([kind, allocate, drafts]);
    return submit(async () => {
      await withStockEvent(content, clientEventId => {
        const payload = { clientEventId, drafts, allocate };
        return kind === 'receipt' ? client.callOp(receiptsSetAllocation, payload) : client.callOp(deliveriesSetAllocation, payload);
      });
      return null;
    }, t(allocate ? 'reserved' : 'done'));
  }
  return (
    <Dialog title={action(allocate ? 'reserve' : 'unreserve')} onClose={onClose} busy={busy} buttons={[
      { label: t('cancel'), onClick: onClose },
      ...(drafts.length ? [{ label: t(allocate ? 'reserve' : 'release'), onClick: save, primary: true, disabled: busy }] : []),
    ]}>
      {drafts.length ? <>
        <p className="o-dialog__text">{t(allocate ? 'reserveBody' : 'releaseBody')}</p>
        <p>{t('selected')} <bdi>{drafts.length}</bdi></p>
      </> : <Notice>{t('empty')}</Notice>}
      <Notice>{error}</Notice>
    </Dialog>
  );
}

function Duplicate({ rec, onClose }: Close & { rec: Picking }) {
  const { busy, error, submit, client } = useWrite(onClose);
  const receipt = 'supplierId' in rec;
  const valid = rec.lines.length > 0 && rec.lines.every(l => l.itemId && l.qty && Number(l.qty) > 0);
  function save() {
    return submit(async () => {
      const result = await withStockEvent(`duplicate:${receipt ? 'receipt' : 'delivery'}:${rec.id}`, clientEventId =>
        'supplierId' in rec
          ? client.callOp(receiptsDraft, {
              clientEventId, supplierId: rec.supplierId, purchaseOrderId: null, photoPath: null,
              lines: rec.lines.map(l => ({ itemId: l.itemId!, unitId: l.unitId, qty: Number(l.qty), description: l.description,
                batchNumber: null, expiryDate: null, poLineId: null })),
            })
          : client.callOp(deliveriesCreate, {
              clientEventId, customerId: rec.customerId, salesOrderId: null, projectId: null, locationId: rec.locationId,
              lines: rec.lines.map(l => ({ itemId: l.itemId, unitId: l.unitId, qty: Number(l.qty), description: l.description })),
            }));
      return `/a/inventaire/${receipt ? 'receptions' : 'livraisons'}/${result.id}`;
    }, t('copied'));
  }
  return (
    <Dialog title={action('duplicate')} busy={busy} onClose={onClose} buttons={[
      { label: t('cancel'), onClick: onClose },
      { label: t('draft'), primary: true, disabled: busy || !valid, onClick: save },
    ]}>
      <p className="o-dialog__text">{t(receipt ? 'copyReceipt' : 'copyDelivery')}</p>
      <strong><bdi>{'supplierId' in rec ? rec.supplierName : rec.customerName}</bdi></strong>
      <ol className="o-pick-lines">{rec.lines.map(l => <li key={l.position}>
        <bdi>{'itemName' in l ? l.itemName ?? l.description : l.description}</bdi>{separator}<bdi>{qtyInput(l.qty ?? '0')}</bdi>
      </li>)}</ol>
      <Notice>{!valid ? t('duplicateFailed') : error}</Notice>
    </Dialog>
  );
}

function OperatorLine({ line }: { line: Delivery['lines'][number] }) {
  const item = useItemName(line.itemId);
  const unit = useUnitCode(line.unitId);
  const base = useUnitCode(line.baseUnitId ?? null);
  return (
    <li>
      <strong><bdi>{item || line.description}</bdi></strong>
      <p>{t('quantity')} <bdi>{qtyInput(line.qty)} {unit}</bdi></p>
      {line.qtyBase && line.unitId !== line.baseUnitId && <p>{t('base')} <bdi>{qtyInput(line.qtyBase)} {base}</bdi></p>}
      {line.allocatedQtyBase != null && <p>{t('allocated')} <bdi>{qtyInput(line.allocatedQtyBase)} {base}</bdi></p>}
    </li>
  );
}

function Details({ rec, onClose }: Close & { rec: Delivery }) {
  return (
    <Dialog title={i18n.t('picking.smart.detailed', { ns: 'inventaire' })} onClose={onClose}
      buttons={[{ label: t('close'), onClick: onClose }]}>
      <strong><bdi>{rec.customerName}</bdi>{separator}<bdi>{dateText(rec.deliveryDate)}</bdi></strong>
      <p className="o-dialog__text">{t(rec.status === 'cancelled' ? 'cancelled' : rec.allocationReleased ? 'released' : 'pending')}</p>
      <ol className="o-pick-lines">{rec.lines.map(line => <OperatorLine key={line.id} line={line} />)}</ol>
    </Dialog>
  );
}

type Candidate = { id: string; name: string; lot: string | null };
function Scrap({ rec, onClose }: Close & { rec: Picking }) {
  const choices: Candidate[] = [];
  for (const line of rec.lines) {
    if (!line.itemId) continue;
    const lot = 'batchNumber' in line ? line.batchNumber : null;
    if (!choices.some(c => c.id === line.itemId && c.lot === lot)) {
      const name = ('itemName' in line && line.itemName) || line.description || t('product');
      choices.push({ id: line.itemId, name, lot });
    }
  }
  const [index, setIndex] = useState(0);
  const item = choices[index];
  if (!item || !rec.locationId) return (
    <Dialog title={action('scrap')} onClose={onClose} buttons={[{ label: t('close'), onClick: onClose }]}>
      <Notice>{t('noStock')}</Notice>
    </Dialog>
  );
  return <ScrapItem key={index} locationId={rec.locationId} item={item} onClose={onClose}
    choose={<label>{t('product')}
      <select value={index} onChange={e => setIndex(Number(e.target.value))}>
        {choices.map((c, i) => <option key={i} value={i}>{c.name}{c.lot ? ' · ' + c.lot : ''}</option>)}
      </select>
    </label>} />;
}

function ScrapItem({ item, locationId, choose, onClose }: Close & { item: Candidate; locationId: string; choose: ReactNode }) {
  const [draft] = useState(() => moveDraft());
  const [qty, setQty] = useState('');
  const [reason, setReason] = useState('');
  const [batch, setBatch] = useState('');
  const [invalid, setInvalid] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [page, setPage] = useState(0);
  const { busy, error, uncertain, client, submit } = useWrite(onClose);
  const input = lotsHereInput(item.id, locationId);
  const q = useOp(stockOnHand, { ...input, offset: page * input.limit });
  const options = (q.data?.rows ?? []).filter(r => r.itemId === item.id && r.locationId === locationId &&
    r.locationKind !== 'damaged' && Number(r.qtyBase) > 0 && (!item.lot || r.batchNumber === item.lot));
  const row = options.find(r => (r.batchId ?? '') === batch) ?? (options.length === 1 && item.lot ? options[0] : undefined);
  const amount = parseStockQty(qty);
  const valid = row && amount !== null && amount > 0 && amount <= Number(row.qtyBase) && reason.trim().length > 0;
  const more = (page + 1) * input.limit < (q.data?.total ?? 0);
  function check() {
    if (!valid || !row) return setInvalid(true);
    setInvalid(false);
    setConfirming(true);
  }
  function save() {
    if (!row || !valid || !confirming) return;
    return submit(async () => {
      const id = await saveMove(client, {
        ...draft, item: { value: item.id, label: row.itemName }, from: locationId, qty, reason, batch: row.batchId,
      }, true);
      return `/a/inventaire/rebut/${id}`;
    }, t('scrapped'));
  }
  const first = options[0];
  return (
    <Dialog title={action('scrap')} onClose={onClose} busy={busy} buttons={[
      { label: t(confirming && !uncertain ? 'back' : 'cancel'), onClick: confirming && !uncertain ? () => setConfirming(false) : onClose },
      confirming ? { label: t('confirmScrap'), destructive: true, disabled: busy || !valid, onClick: save }
        : { label: t('review'), primary: true, disabled: busy || !first || q.isPending, onClick: check },
    ]}>
      <p className="o-dialog__text">{t('scrapExplanation')}</p>
      <fieldset className="o-pick-move" disabled={busy || confirming}>
        {choose}
        {q.isPending && <p role="status">{t('loading')}</p>}
        {q.isError && <button type="button" className="o-btn o-btn--secondary" onClick={() => void q.refetch()}>{t('retry')}</button>}
        {!q.isPending && !q.isError && !first && <Notice>{t('noStock')}</Notice>}
        {first && <p>{t('store')} <bdi>{locationLabel(first.locationName)}</bdi>{separator}<bdi>{first.itemName}</bdi></p>}
        {first?.batchId && !item.lot && <label>{t('batch')}
          <select value={batch} onChange={e => { setBatch(e.target.value); setInvalid(false); }}>
            <option value="">{t('choose')}</option>
            {options.map(r => <option key={r.batchId} value={r.batchId!}>
              {r.batchNumber}{separator}{qtyInput(r.qtyBase)} {unitLabel(r.unitCode, r.qtyBase)}{r.expiryDate ? ' · ' + dateText(r.expiryDate) : ''}
            </option>)}
          </select>
        </label>}
        {(page > 0 || more) && <div>
          {page > 0 && <button type="button" className="o-btn o-btn--secondary" onClick={() => { setPage(page - 1); setBatch(''); }}>{t('previous')}</button>}
          {more && <button type="button" className="o-btn o-btn--secondary" onClick={() => { setPage(page + 1); setBatch(''); }}>{t('next')}</button>}
        </div>}
        {row && <p>{t('available')} <bdi>{qtyInput(row.qtyBase)} {unitLabel(row.unitCode, row.qtyBase)}</bdi>
          {row.batchNumber && <>{separator}<bdi>{row.batchNumber}</bdi></>}
          {row.expiryDate && <>{separator}<bdi>{dateText(row.expiryDate)}</bdi></>}</p>}
        <label>{t('quantity')}{first ? ' · ' + unitLabel(first.unitCode) : ''}
          <input inputMode="decimal" dir="ltr" value={qty} onChange={e => { setQty(e.target.value); setInvalid(false); }} />
        </label>
        <label>{t('reason')}
          <textarea rows={2} maxLength={300} value={reason} onChange={e => { setReason(e.target.value); setInvalid(false); }} />
        </label>
      </fieldset>
      <Notice>{invalid ? t('invalid') : error}</Notice>
    </Dialog>
  );
}

export default function PickingDialogs(props: PickingDialogProps) {
  switch (props.action) {
    case 'details': return <Details {...props} />;
    case 'duplicate': return <Duplicate {...props} />;
    case 'scrap': return <Scrap {...props} />;
    default: return <Allocation {...props} allocate={props.action === 'reserve'} />;
  }
}
