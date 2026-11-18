// Stock du chantier (M-CW-10 tab, M-CW-30 phone page): the levels of the site store (stock.on_hand, kind 'site',
// this store's rows only), and per row the two site writes behind the PIN (stock.post): Utilisé (site_stock.use: out
// of the store at CMUP, cost of the project) and Compter (site_stock.count: one adjustment of counted - ledger, the
// database computes it). In 'direct' mode a receipt into the store is used at once by the database: those rows are
// listed (stock.moves, stock.view_movements) with the one-button cancel of verdict C1 ruling 2 — drawn as a stub
// until the contract links a receipt to its 'site_direct' rows (gaps M-CW-00). No figure is computed here.
import { locationsList, siteStockCount, siteStockUse, stockMoves, stockOnHand, type OpOutput } from '@erp/contract';
import { useState } from 'react';
import { useApiClient, useOp } from '../../api/query';
import { i18n } from '../../i18n';
import { useLabel, usePermissions } from '../../shell/context';
import { Dialog } from '../../views/dialog/Dialog';
import { parseQty } from '../../views/form/parse';
import { formatDateValue, formatQty } from '../../views/list/widgets';
import { showStubs } from '../../views/replica';
import { Empty, ErrorState, Loading, useToast } from '../../views/states/states';
import { grants } from '../permissions';
import type { Chantier } from './chantiers';
import { withSiteEvent } from './events';
import { canCancelDirect, ck, directRows, modeKey, storeRows } from './logic';
import { useWrite } from './panels';
import { BigButton, Refusal, Row } from './ui';

type Site = Pick<Chantier, 'projectId' | 'siteLocationId' | 'siteMode' | 'archived' | 'projectStatus'>;
export type StoreRow = OpOutput<typeof stockOnHand>['rows'][number];

/** The store's name (locations.list), to search stock.on_hand / stock.moves by location. */
function useStoreName(site: Site): { name: string | null; pending: boolean; error: unknown } {
  const q = useOp(locationsList, {}, { enabled: site.siteLocationId !== null });
  const name = q.data?.find((l) => l.id === site.siteLocationId)?.name ?? null;
  return { name, pending: site.siteLocationId !== null && q.isPending, error: q.error };
}

const writable = (s: Site) => !s.archived && s.projectStatus !== 'closed' && s.projectStatus !== 'cancelled';

/** The store's levels; `big`: the phone layout (one card per item, big buttons). */
export function StoreStock({ site, big = false }: { site: Site; big?: boolean }) {
  const label = useLabel();
  const granted = usePermissions();
  const store = useStoreName(site);
  const q = useOp(
    stockOnHand,
    { filters: ['site', 'in_stock'], groupBy: null, search: store.name ? { field: 'location', text: store.name } : null, sort: { field: 'item', dir: 'asc' }, offset: 0, limit: 80, groupKey: null },
    { enabled: store.name !== null },
  );
  const [using, setUsing] = useState<StoreRow | null>(null);
  const [counting, setCounting] = useState<StoreRow | null>(null);
  if (site.siteLocationId === null) return <Empty title={label(ck('store.noStoreTitle'))} help={label(ck('store.noStoreHelp'))} />;
  if (store.error) return <ErrorState error={store.error} />;
  if (store.pending || (store.name !== null && q.isPending)) return <Loading rows={3} />;
  if (q.isError) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  const rows = storeRows(q.data?.rows ?? [], site.siteLocationId);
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
                {formatQty(r.qtyBase)} {r.unitCode}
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
                  {formatQty(r.qtyBase)} {r.unitCode}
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
      )}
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
  const store = useStoreName(site);
  const q = useOp(
    stockMoves,
    { filters: ['production'], groupBy: null, search: store.name ? { field: 'location', text: store.name } : null, sort: { field: 'date', dir: 'desc' }, offset: 0, limit: 80, groupKey: null },
    { enabled: store.name !== null },
  );
  if (store.name === null || q.isPending) return null;
  if (q.isError) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  const rows = directRows(q.data.rows, site.siteLocationId);
  // the one-button cancel (stock.reverse of the 'site_direct' row, then receipts.cancel): no link from the row to
  // its receipt in the contract yet -> drawn in the replica build only (gaps M-CW-00)
  const cancelStub = showStubs() && canCancelDirect(granted);
  return (
    <section className="o-cw-direct" aria-label={label(ck('store.directTitle'))}>
      <h3 className="o-cw-h3">{label(ck('store.directTitle'))}</h3>
      {rows.length === 0 ? (
        <p className="o-cw-muted">{label(ck('store.directEmpty'))}</p>
      ) : (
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
                  {formatQty(r.qtyBase.replace(/^-/, ''))} {r.unitCode}
                </td>
                <td className="o-cw-actions">
                  {cancelStub && (
                    <button type="button" className="o-btn o-btn--secondary" data-stub="" aria-disabled="true">
                      {label(ck('store.cancelDirect'))}
                    </button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  );
}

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
    void w.run(() => withSiteEvent(eventKey, (clientEventId) => client.callOp(siteStockUse, { clientEventId, projectId: site.projectId, itemId: row.itemId, batchId: row.batchId, qtyBase: n })), onClose);
  };
  return (
    <Dialog
      title={`${label(ck('store.useTitle'))} ${row.itemName}`}
      onClose={onClose}
      buttons={[
        { label: label(ck('store.use')), primary: true, onClick: submit, disabled: w.busy },
        { label: label('views:dialog.cancel'), onClick: onClose },
      ]}
    >
      <p className="o-cw-muted" dir="auto">
        {i18n.t('store.inStore', { ns: 'chantiers', qty: formatQty(row.qtyBase), unit: row.unitCode })}
      </p>
      <Row labelKey={ck('store.qtyUsed')}>
        {(id) => <input id={id} className="o-field__input o-cw-qty" inputMode="decimal" value={qty} aria-invalid={bad || undefined} onChange={(e) => (setQty(e.target.value), setBad(false))} />}
      </Row>
      {bad && (
        <p className="o-field__error" role="alert">
          {label(ck('store.qtyInvalid'))}
        </p>
      )}
      <p className="o-cw-muted">{label(ck('store.pinHelp'))}</p>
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
      const out = await withSiteEvent(eventKey, (clientEventId) => client.callOp(siteStockCount, { clientEventId, projectId: site.projectId, itemId: row.itemId, batchId: row.batchId, countedQtyBase: n }));
      if (out.movementId === null) toast.success(label(ck('store.countSame')));
    }, onClose);
  };
  return (
    <Dialog
      title={`${label(ck('store.countTitle'))} ${row.itemName}`}
      onClose={onClose}
      buttons={[
        { label: label(ck('store.count')), primary: true, onClick: submit, disabled: w.busy },
        { label: label('views:dialog.cancel'), onClick: onClose },
      ]}
    >
      <p className="o-cw-muted" dir="auto">
        {i18n.t('store.inStore', { ns: 'chantiers', qty: formatQty(row.qtyBase), unit: row.unitCode })}
      </p>
      <Row labelKey={ck('store.qtyCounted')}>
        {(id) => <input id={id} className="o-field__input o-cw-qty" inputMode="decimal" value={qty} aria-invalid={bad || undefined} onChange={(e) => (setQty(e.target.value), setBad(false))} />}
      </Row>
      {bad && (
        <p className="o-field__error" role="alert">
          {label(ck('store.qtyInvalid'))}
        </p>
      )}
      <p className="o-cw-muted">{label(ck('store.pinHelp'))}</p>
      <Refusal error={w.error} />
    </Dialog>
  );
}
