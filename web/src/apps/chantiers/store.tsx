// Stock du chantier (M-CW-10 tab, M-CW-30 phone page): the levels of the site store (stock.on_hand with the
// store's exact locationId, 0104), and per row the two site writes behind the PIN (stock.post): Utilisé (site_stock.use: out
// of the store at CMUP, cost of the project) and Compter (site_stock.count: one adjustment of counted - ledger, the
// database computes it). In 'direct' mode a receipt into the store is used at once by the database: those rows are
// listed (stock.moves by locationId, stock.view_movements) with the one-button cancel of verdict C1 ruling 2:
// site_stock.cancel_direct_receipt (0104, PIN) on the row's receiptId (stock.moves, read-only field). No figure is computed here.
import { LIST_MAX, siteStockCancelDirectReceipt, siteStockCount, siteStockUse, stockMoves, stockOnHand, type OpOutput } from '@erp/contract';
import { useState } from 'react';
import { useApiClient, useOp } from '../../api/query';
import { i18n } from '../../i18n';
import { useLabel, usePermissions } from '../../shell/context';
import { Dialog } from '../../views/dialog/Dialog';
import { Pager } from '../../views/Pager';
import { parseQty } from '../../views/form/parse';
import { formatDateValue, formatQty } from '../../views/list/widgets';
import { Empty, ErrorState, Loading, useToast } from '../../views/states/states';
import { sendOrKeep, type KeepInfo } from '../../offline/slot';
import { grants } from '../permissions';
import type { Chantier } from './chantiers';
import { withSiteEvent } from './events';
import { canCancelDirect, ck, directRows, modeKey } from './logic';
import { useWrite } from './panels';
import { BigButton, Refusal, Row } from './ui';
import { unitLabel } from '../../i18n/seed-label';

type Site = Pick<Chantier, 'name' | 'projectId' | 'siteLocationId' | 'siteMode' | 'archived' | 'projectStatus'>;
export type StoreRow = OpOutput<typeof stockOnHand>['rows'][number];
type DirectRow = OpOutput<typeof stockMoves>['rows'][number];

/** One page of a list read by the store's exact id (stock.on_hand / stock.moves locationId, 0104); the pager shows only past 80 rows. */
const byStore = (locationId: string, page: number) => ({ groupBy: null, search: null, offset: (page - 1) * LIST_MAX, limit: LIST_MAX, groupKey: null, locationId });

const writable = (s: Site) => !s.archived && s.projectStatus !== 'closed' && s.projectStatus !== 'cancelled';

/** The store's levels; `big`: the phone layout (one card per item, big buttons). */
export function StoreStock({ site, big = false }: { site: Site; big?: boolean }) {
  const label = useLabel();
  const granted = usePermissions();
  const [page, setPage] = useState(1);
  const q = useOp(stockOnHand, { filters: ['in_stock'], sort: { field: 'item', dir: 'asc' }, ...byStore(site.siteLocationId ?? '', page) }, { enabled: site.siteLocationId !== null, keepPrevious: true });
  const [using, setUsing] = useState<StoreRow | null>(null);
  const [counting, setCounting] = useState<StoreRow | null>(null);
  if (site.siteLocationId === null) return <Empty title={label(ck('store.noStoreTitle'))} help={label(ck('store.noStoreHelp'))} />;
  if (q.isPending) return <Loading rows={3} />;
  if (q.isError) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  const rows = q.data.rows;
  const canPost = grants(granted, ['stock.post']) && writable(site);
  return (
    <>
      {rows.length === 0 ? (
        <Empty title={label(ck('store.emptyTitle'))} help={label(site.siteMode === 'direct' ? ck('store.emptyHelpDirect') : ck('store.emptyHelp'))} />
      ) : big ? (
        <ul className="o-cw-cards" aria-label={label(ck('tabs.store'))}>
          {rows.map((r) => (
            <li key={`${r.itemId}-${r.batchId ?? ''}`} className="o-cw-card">
              <span className="o-cw-card__name">{r.itemName}</span>
              <span className="o-cw-card__qty" dir="ltr">
                {formatQty(r.qtyBase)} {unitLabel(r.unitCode, r.qtyBase)}
              </span>
              {r.batchNumber && <span className="o-cw-muted">{r.batchNumber}</span>}
              {canPost && (
                <span className="o-cw-card__buttons">
                  <BigButton icon="use" labelKey={ck('store.use')} onClick={() => setUsing(r)} primary />
                  <BigButton icon="count" labelKey={ck('store.count')} onClick={() => setCounting(r)} />
                </span>
              )}
            </li>
          ))}
        </ul>
      ) : (
        <div className="o-cw-table-wrap" tabIndex={0} role="region" aria-label={label(ck('tabs.store'))}>
          <table className="o-cw-table" aria-label={label(ck('tabs.store'))}>
            <thead>
              <tr>
                <th>{label(ck('store.item'))}</th>
                <th>{label(ck('store.batch'))}</th>
                <th className="o-cw-num">{label(ck('store.qty'))}</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={`${r.itemId}-${r.batchId ?? ''}`}>
                  <td>{r.itemName}</td>
                  <td>{r.batchNumber ?? ''}</td>
                  <td className="o-cw-num" dir="ltr">
                    {formatQty(r.qtyBase)} {unitLabel(r.unitCode, r.qtyBase)}
                  </td>
                  <td className="o-cw-actions">
                    {canPost && (
                      <>
                        <button type="button" className="o-btn o-btn--secondary" onClick={() => setUsing(r)} aria-label={`${label(ck('store.use'))} ${r.itemName}`}>
                          {label(ck('store.use'))}
                        </button>
                        <button type="button" className="o-btn o-btn--secondary" onClick={() => setCounting(r)} aria-label={`${label(ck('store.count'))} ${r.itemName}`}>
                          {label(ck('store.count'))}
                        </button>
                      </>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {q.data.total > LIST_MAX && <Pager page={page} pageSize={LIST_MAX} total={q.data.total} onPage={setPage} />}
      {using && <UseDialog site={site} row={using} onClose={() => setUsing(null)} />}
      {counting && <CountDialog site={site} row={counting} onClose={() => setCounting(null)} />}
    </>
  );
}

export function StorePanel({ rec }: { rec: Chantier }) {
  const label = useLabel();
  const granted = usePermissions();
  return (
    <div className="o-cw-tab">
      {rec.siteMode && (
        <p className="o-cw-mode" data-mode={rec.siteMode}>
          <strong>{label(modeKey(rec.siteMode))}</strong>
          <span className="o-cw-muted">{label(ck(`siteModeHelp.${rec.siteMode}`))}</span>
        </p>
      )}
      <StoreStock site={rec} />
      {rec.siteMode === 'direct' && grants(granted, ['stock.view_movements']) && <DirectRows site={rec} />}
    </div>
  );
}

/** Direct mode: what the database received and used at once ('site_direct' rows of this store). */
function DirectRows({ site }: { site: Site }) {
  const label = useLabel();
  const granted = usePermissions();
  const [page, setPage] = useState(1);
  const q = useOp(stockMoves, { filters: ['production'], sort: { field: 'date', dir: 'desc' }, ...byStore(site.siteLocationId ?? '', page) }, { enabled: site.siteLocationId !== null, keepPrevious: true });
  const [cancelling, setCancelling] = useState<DirectRow | null>(null);
  if (site.siteLocationId === null || q.isPending) return null;
  if (q.isError) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  const rows = directRows(q.data.rows);
  // the one-button cancel needs both rights and a row that traces back to a receipt (receiptId, null otherwise)
  const mayCancel = canCancelDirect(granted) && writable(site);
  return (
    <section className="o-cw-direct" aria-label={label(ck('store.directTitle'))}>
      <h3 className="o-cw-h3">{label(ck('store.directTitle'))}</h3>
      {rows.length === 0 ? (
        <p className="o-cw-muted">{label(ck('store.directEmpty'))}</p>
      ) : (
        <div className="o-cw-table-wrap" tabIndex={0}>
          <table className="o-cw-table">
            <thead>
              <tr>
                <th>{label(ck('store.date'))}</th>
                <th>{label(ck('store.item'))}</th>
                <th className="o-cw-num">{label(ck('store.qty'))}</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id}>
                  <td dir="ltr">{formatDateValue(r.occurredAt)}</td>
                  <td>{r.itemName}</td>
                  <td className="o-cw-num" dir="ltr">
                    {formatQty(r.qtyBase.replace(/^-/, ''))} {unitLabel(r.unitCode, r.qtyBase)}
                  </td>
                  <td className="o-cw-actions">
                    {mayCancel && r.receiptId !== null && (
                      <button type="button" className="o-btn o-btn--secondary" onClick={() => setCancelling(r)} aria-label={`${label(ck('store.cancelDirect'))} ${r.itemName}`}>
                        {label(ck('store.cancelDirect'))}
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {q.data.total > LIST_MAX && <Pager page={page} pageSize={LIST_MAX} total={q.data.total} onPage={setPage} />}
      {cancelling && <CancelDirectDialog row={cancelling} onClose={() => setCancelling(null)} />}
    </section>
  );
}

/** Annuler la réception: confirm + required reason; the PIN is asked by the API client (stepUp); one clientEventId while the write is pending (events.ts). */
function CancelDirectDialog({ row, onClose }: { row: DirectRow; onClose: () => void }) {
  const label = useLabel();
  const client = useApiClient();
  const w = useWrite();
  const [reason, setReason] = useState('');
  const [missing, setMissing] = useState(false);
  const [eventKey] = useState(() => `site.cancelDirect:${crypto.randomUUID()}`);
  const submit = () => {
    const text = reason.trim();
    if (text === '' || row.receiptId === null) return setMissing(true);
    const receiptId = row.receiptId;
    void w.run(() => withSiteEvent(eventKey, (clientEventId) => client.callOp(siteStockCancelDirectReceipt, { clientEventId, receiptId, reason: text })), onClose);
  };
  return (
    <Dialog
      title={i18n.t('store.cancelDirectTitle', { ns: 'chantiers', item: row.itemName })}
      onClose={onClose}
      buttons={[
        { label: label(ck('store.cancelDirect')), destructive: true, onClick: submit, disabled: w.busy },
        { label: label(ck('store.cancelDirectKeep')), onClick: onClose },
      ]}
    >
      <p className="o-cw-muted" dir="auto">
        {label(ck('store.cancelDirectConfirm'))}
      </p>
      <Row labelKey={ck('store.cancelDirectReason')}>
        {(id) => <textarea id={id} className="o-field__input o-field__textarea" value={reason} aria-invalid={missing || undefined} onChange={(e) => (setReason(e.target.value), setMissing(false))} />}
      </Row>
      {missing && (
        <p className="o-field__error" role="alert">
          {label(ck('store.cancelDirectReasonNeeded'))}
        </p>
      )}
      <p className="o-cw-muted">{label(ck('store.pinHelp'))}</p>
      <Refusal error={w.error} />
    </Dialog>
  );
}

/** What "to send" says about a use or a count kept on the phone, and the level the person had in front of them. */
const keepInfo = (kind: 'use' | 'count', site: Site, row: StoreRow, n: number): KeepInfo => ({
  kind,
  title: row.batchNumber ? `${row.itemName} · ${row.batchNumber}` : row.itemName,
  amount: `${formatQty(String(n))} ${unitLabel(row.unitCode, n)}`,
  place: site.name,
  path: `/a/chantiers/terrain?p=${site.projectId}&v=stock`,
  locationId: row.locationId,
  seen: row.qtyBase,
  ...(kind === 'count' ? { key: `count:${row.locationId}:${row.itemId}:${row.batchId ?? ''}` } : {}),
});

/** Utilisé: a quantity out of the store, for the project (site_stock.use, PIN asked by the API client). */
export function UseDialog({ site, row, onClose }: { site: Site; row: StoreRow; onClose: () => void }) {
  const label = useLabel();
  const client = useApiClient();
  const w = useWrite();
  const [qty, setQty] = useState('');
  const [bad, setBad] = useState(false);
  const [eventKey] = useState(() => `site.use:${crypto.randomUUID()}`);
  const submit = () => {
    const n = parseQty(qty);
    if (n === null || n <= 0) return setBad(true);
    void w.run(() => withSiteEvent(eventKey, (clientEventId) => sendOrKeep(client, siteStockUse, { clientEventId, projectId: site.projectId, itemId: row.itemId, batchId: row.batchId, qtyBase: n }, keepInfo('use', site, row, n))), onClose);
  };
  return (
    <Dialog
      title={i18n.t('store.useTitle', { ns: 'chantiers', item: row.itemName })}
      onClose={onClose}
      buttons={[
        { label: label(ck('store.use')), primary: true, onClick: submit, disabled: w.busy },
        { label: label('views:dialog.cancel'), onClick: onClose },
      ]}
    >
      <p className="o-cw-muted" dir="auto">
        {i18n.t('store.inStore', { ns: 'chantiers', qty: formatQty(row.qtyBase), unit: unitLabel(row.unitCode, row.qtyBase) })}
      </p>
      <Row labelKey={ck('store.qtyUsed')}>
        {(id) => <input id={id} className="o-field__input o-cw-qty" inputMode="decimal" value={qty} aria-invalid={bad || undefined} onChange={(e) => (setQty(e.target.value), setBad(false))} />}
      </Row>
      {bad && (
        <p className="o-field__error" role="alert">
          {label(ck('store.qtyInvalid'))}
        </p>
      )}
      <Refusal error={w.error} />
    </Dialog>
  );
}

/** Compter: what is really there; the database writes counted - ledger (site_stock.count, PIN). */
export function CountDialog({ site, row, onClose }: { site: Site; row: StoreRow; onClose: () => void }) {
  const label = useLabel();
  const client = useApiClient();
  const toast = useToast();
  const w = useWrite();
  const [qty, setQty] = useState('');
  const [bad, setBad] = useState(false);
  const [eventKey] = useState(() => `site.count:${crypto.randomUUID()}`);
  const submit = () => {
    const n = parseQty(qty);
    if (n === null || n < 0) return setBad(true);
    void w.run(async () => {
      const sent = await withSiteEvent(eventKey, (clientEventId) => sendOrKeep(client, siteStockCount, { clientEventId, projectId: site.projectId, itemId: row.itemId, batchId: row.batchId, countedQtyBase: n }, keepInfo('count', site, row, n)));
      if (sent.kept) return sent;
      if (sent.out.movementId === null) toast.success(label(ck('store.countSame')));
    }, onClose);
  };
  return (
    <Dialog
      title={i18n.t('store.countTitle', { ns: 'chantiers', item: row.itemName })}
      onClose={onClose}
      buttons={[
        { label: label(ck('store.count')), primary: true, onClick: submit, disabled: w.busy },
        { label: label('views:dialog.cancel'), onClick: onClose },
      ]}
    >
      <p className="o-cw-muted" dir="auto">
        {i18n.t('store.inStore', { ns: 'chantiers', qty: formatQty(row.qtyBase), unit: unitLabel(row.unitCode, row.qtyBase) })}
      </p>
      <Row labelKey={ck('store.qtyCounted')}>
        {(id) => <input id={id} className="o-field__input o-cw-qty" inputMode="decimal" value={qty} aria-invalid={bad || undefined} onChange={(e) => (setQty(e.target.value), setBad(false))} />}
      </Row>
      {bad && (
        <p className="o-field__error" role="alert">
          {label(ck('store.qtyInvalid'))}
        </p>
      )}
      <p className="o-cw-muted">{label(ck('store.pinHelpCount'))}</p>
      <Refusal error={w.error} />
    </Dialog>
  );
}
