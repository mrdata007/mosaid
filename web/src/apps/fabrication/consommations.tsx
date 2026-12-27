// Fabrication › Consommations à valider (Mosaid, no reference): the material lines the shop floor proposed (tap and
// count on the phone, or read from a photo by the server) waiting for the office: usages.to_confirm
// (production.confirm). Valider = usages.confirm (the quantity may be corrected; the stock moves at CMUP in the
// database), Rejeter = usages.reject. Neither takes a clientEventId: the line's state stops a replay (a second
// decision answers already_decided: the list is read again and says the line was already decided). A line whose
// run was closed meanwhile comes back "À vérifier" (run_closed): the server's answer, shown as it is.
// Names: the line itself (usages.to_confirm: run number, item code / name, base unit, place, 0102) and
// employees.faces. G8 (ui-review 2026-11-30): the lines no longer wait for items.list (the whole catalogue, 13 000
// products on a live company: the page stayed blank for seconds); items.list only says, in the Valider dialog,
// whether the item keeps lots, and loads beside the lines.
// W2-E (FAB-01): a lot-tracked item's line offers its lot (usages.lots, the run's lots first): automatic by default
// (used: FEFO; returned: the lot the run took it from), required when the server asked for it (batch_required).
import { itemsList, stockByLocation, usagesConfirm, usagesReject, usagesToConfirm, type OpOutput } from '@erp/contract';
import { useQueryClient } from '@tanstack/react-query';
import { useId, useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { useApiClient, useOp } from '../../api/query';
import { ClockIcon, EyeIcon } from '../../views/icons-shell';
import { formatDateValue } from '../../views/list/widgets';
import { i18n } from '../../i18n';
import { Breadcrumbs, useAction } from '../../shell/ActionPage';
import { useLabel } from '../../shell/context';
import { ControlPanel } from '../../views/ControlPanel';
import { Dialog } from '../../views/dialog/Dialog';
import { parseQty, qtyInput } from '../../views/form/parse';
import { showStubs } from '../../views/replica';
import { Empty, ErrorState, Loading, useToast } from '../../views/states/states';
import type { LabelKey } from '../registry';
import { useEmployeeNames } from './apercu';
import { LotSelect, runCode, runRef, usageRefusalText } from './ordres';
import { unitLabel } from '../../i18n/seed-label';
import { locationLabel } from '../inventaire/location-label';

const k = (s: string) => `fabrication:usages.${s}` as LabelKey;
const tf = (key: string, o: Record<string, unknown> = {}) => i18n.t(key as 'app', { ns: 'fabrication', ...o });
export type Usage = OpOutput<typeof usagesToConfirm>[number];
const KNOWN_REASONS = ['run_closed', 'insufficient_stock', 'expired_only', 'low_confidence', 'unknown_item', 'batch_required'];

/** The check reason in plain words; an unknown reason is shown as the server wrote it. */
export function reasonText(reason: string | null): string {
  if (!reason) return '';
  return KNOWN_REASONS.includes(reason) ? tf(`usages.reasons.${reason}`) : reason;
}

/**
 * usages.confirm input: the quantity only when the office changed it (null = the proposed one). The lot of a
 * lot-tracked item is always said: the one picked, or null = "Automatique" (the lot stored on the line is cleared);
 * nothing for an item without lots (undefined).
 */
export function confirmInput(u: Pick<Usage, 'id' | 'proposedQtyBase'>, typed: string, lot?: string) {
  const q = parseQty(typed);
  const changed = q !== null && q !== Number(u.proposedQtyBase);
  return { usageId: u.id, qtyBase: changed ? q : null, ...(lot === undefined ? {} : { batchId: lot || null }) };
}

/** The server only returns visible stores with stock. A missing row is ambiguous. */
function StoreQuantity({ usage }: { usage: Usage }) {
  const stock = useOp(stockByLocation, { itemIds: [usage.itemId] });
  const row = stock.data?.find(r => r.itemId === usage.itemId && r.locationId === usage.locationId);
  return <p>{row ? tf('storeStock', { location: locationLabel(row.locationName), qty: qtyInput(row.qtyBase), unit: unitLabel(usage.unitCode, row.qtyBase) }) : tf('verifyAvailable')}</p>;
}

function ConfirmDialog({ usage, item, unit, tracksLots, onClose }: { usage: Usage; item: string; unit: string; tracksLots: boolean; onClose: () => void }) {
  const label = useLabel();
  const client = useApiClient();
  const queryClient = useQueryClient();
  const toast = useToast();
  const fid = useId();
  const lotId = useId();
  const [qty, setQty] = useState(() => qtyInput(usage.proposedQtyBase));
  // the lot already on the line is preselected (PR #65 review)
  const [lot, setLot] = useState(() => usage.batchId ?? '');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const lotRequired = tracksLots && usage.checkReason === 'batch_required';

  async function submit() {
    const q = parseQty(qty);
    if (q === null || q <= 0) return setMessage(label(k('qtyInvalid')));
    if (lotRequired && !lot) return setMessage(label(k('lotRequired')));
    if (busy) return;
    setBusy(true);
    setMessage(null);
    try {
      const out = await client.callOp(usagesConfirm, confirmInput(usage, qty, tracksLots ? lot : undefined));
      await queryClient.invalidateQueries();
      toast.success(label(out.status === 'confirmed' ? k('confirmed') : k('sentToCheck')));
      onClose();
    } catch (e) {
      setMessage(usageRefusalText(e));
      if (runCode(e) === 'already_decided') await queryClient.invalidateQueries();
    } finally {
      setBusy(false);
    }
  }
  return (
    <Dialog
      title={label(k('confirmTitle'))}
      onClose={onClose}
      buttons={[
        { label: label(k('confirm')), primary: true, disabled: busy, onClick: () => void submit() },
        { label: label('fabrication:runs.dialog.back'), onClick: onClose },
      ]}
    >
      {usage.checkReason && <div role="note" className="o-form-banner" data-tone="warning">
        <strong>{reasonText(usage.checkReason)}</strong>
        <p>{tf('requestedQty', { qty: qtyInput(usage.proposedQtyBase), unit })}</p>
        {usage.checkReason === 'insufficient_stock' && <StoreQuantity usage={usage} />}
      </div>}
      <p className="o-fab-dialog__text">{tf('usages.confirmBody', { item })}</p>
      <div className="o-fab-dialog__fields">
        <label className="o-fab-dialog__label o-fab-required" htmlFor={fid}>
          {tf('usages.qtyIn', { unit })}
        </label>
        <input id={fid} aria-required="true" className="o-field__input" inputMode="decimal" value={qty} onChange={(e) => setQty(e.target.value)} />
        {tracksLots && <LotSelect id={lotId} runId={usage.runId} itemId={usage.itemId} direction={usage.direction} value={lot} required={lotRequired} stored={usage.batchId} onChange={setLot} />}
      </div>
      {message && (
        <p className="o-fab-dialog__error" role="alert">
          {message}
        </p>
      )}
    </Dialog>
  );
}

function RejectDialog({ usage, item, onClose }: { usage: Usage; item: string; onClose: () => void }) {
  const label = useLabel();
  const client = useApiClient();
  const queryClient = useQueryClient();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  async function submit() {
    if (busy) return;
    setBusy(true);
    setMessage(null);
    try {
      await client.callOp(usagesReject, { usageId: usage.id });
      await queryClient.invalidateQueries();
      toast.success(label(k('rejected')));
      onClose();
    } catch (e) {
      setMessage(usageRefusalText(e));
      if (runCode(e) === 'already_decided') await queryClient.invalidateQueries();
    } finally {
      setBusy(false);
    }
  }
  return (
    <Dialog
      title={label(k('rejectTitle'))}
      onClose={onClose}
      buttons={[
        { label: label(k('reject')), destructive: true, disabled: busy, onClick: () => void submit() },
        { label: label('fabrication:runs.dialog.back'), onClick: onClose },
      ]}
    >
      <p className="o-fab-dialog__text">{tf('usages.rejectBody', { item })}</p>
      {message && (
        <p className="o-fab-dialog__error" role="alert">
          {message}
        </p>
      )}
    </Dialog>
  );
}

type QueueFilter = 'all' | 'needs_check' | 'ready';

export function ConsommationsPage() {
  const a = useAction();
  const label = useLabel();
  const [params] = useSearchParams();
  const run = params.get('run');
  const usages = useOp(usagesToConfirm, {});
  // only for "does this item keep lots" in the Valider dialog: never holds the lines back (G8)
  const items = useOp(itemsList, {}, { enabled: (usages.data?.length ?? 0) > 0 });
  const nameOf = useEmployeeNames();
  const [deciding, setDeciding] = useState<{ usage: Usage; kind: 'confirm' | 'reject' } | null>(null);
  const [filter, setFilter] = useState<QueueFilter>('all');
  const lots = new Set((items.data ?? []).filter((i) => i.tracksBatches).map((i) => i.id));
  const itemText = (u: Usage) => `${u.itemCode} ${u.itemName}`;

  const body = () => {
    // G6: the skeleton alone read as a blank page while the server answered: say it in words too
    if (usages.isPending)
      return (
        <>
          <p className="o-fab-loading">{i18n.t('states.loading')}</p>
          <Loading rows={5} />
        </>
      );
    if (usages.error) return <ErrorState error={usages.error} onRetry={() => void usages.refetch()} />;
    const rows = (usages.data ?? []).filter(u => !run || u.runId === run);
    if (rows.length === 0) return <Empty help={label(k('empty'))} />;
    const checkCount = rows.filter((u) => u.status === 'needs_check').length;
    const readyCount = rows.length - checkCount;
    const visible = filter === 'all' ? rows : rows.filter((u) => (filter === 'needs_check' ? u.status === 'needs_check' : u.status !== 'needs_check'));
    const filters: { id: QueueFilter; labelKey: LabelKey }[] = [
      { id: 'all', labelKey: k('filters.all') },
      { id: 'needs_check', labelKey: k('filters.needsCheck') },
      { id: 'ready', labelKey: k('filters.ready') },
    ];
    return (
      <>
        {!showStubs() && (
          <div className="o-fab-queue-bar">
            <section className="o-fab-summary" aria-label={label(k('summary'))}>
              <dl>
                <div>
                  <dt>{label(k('queueTotal'))}</dt>
                  <dd>{rows.length}</dd>
                </div>
                <div data-tone={checkCount > 0 ? 'warning' : undefined}>
                  <dt>{label(k('queueCheck'))}</dt>
                  <dd>{checkCount}</dd>
                </div>
                <div>
                  <dt>{label(k('queueReady'))}</dt>
                  <dd>{readyCount}</dd>
                </div>
              </dl>
            </section>
            <div className="o-fab-filters" role="group" aria-label={label(k('filters.label'))}>
              {filters.map((f) => (
                <button
                  key={f.id}
                  type="button"
                  className="o-btn o-btn--secondary o-fab-filter"
                  aria-pressed={filter === f.id}
                  onClick={() => setFilter(f.id)}
                >
                  {label(f.labelKey)}
                </button>
              ))}
            </div>
          </div>
        )}
        {visible.length === 0 ? (
          <Empty help={label(k('filteredEmpty'))} />
        ) : (
          <div className="o-fab-card-table">
            <table className="o-fab-table o-fab-table--dense" aria-label={label(k('title'))}>
              <thead>
                <tr>
                  <th>{label(k('columns.date'))}</th>
                  <th>{label(k('columns.run'))}</th>
                  <th>{label(k('columns.item'))}</th>
                  <th>{label(k('columns.direction'))}</th>
                  <th data-num>{label(k('columns.qty'))}</th>
                  <th>{label(k('columns.unit'))}</th>
                  <th>{label(k('columns.location'))}</th>
                  <th>{label(k('columns.employee'))}</th>
                  <th>{label(k('columns.source'))}</th>
                  <th>{label(k('columns.status'))}</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {visible.map((u) => {
                  const emp = nameOf(u.employeeId);
                  return (
                    <tr key={u.id} data-check={u.status === 'needs_check' || undefined}>
                      <td data-col="date" data-label={label(k('columns.date'))}>
                        <bdi dir="ltr">{formatDateValue(u.createdAt.slice(0, 10))}</bdi>
                      </td>
                      <td data-col="run" data-label={label(k('columns.run'))}>
                        <Link to={`/a/fabrication/ordres/${encodeURIComponent(u.runId)}`}><bdi dir="ltr">{runRef({ number: u.runNumber, year: u.runYear })}</bdi></Link>
                      </td>
                      <td data-col="item" data-label={label(k('columns.item'))}><bdi>{itemText(u)}</bdi></td>
                      <td data-col="direction" data-label={label(k('columns.direction'))}>{tf(`usage.direction.${u.direction}`)}</td>
                      <td data-col="qty" data-num data-label={label(k('columns.qty'))}>
                        <bdi dir="ltr">{qtyInput(u.proposedQtyBase)}</bdi>
                      </td>
                      <td data-col="unit" data-label={label(k('columns.unit'))}>{unitLabel(u.unitCode)}</td>
                      <td data-col="location" data-label={label(k('columns.location'))}><bdi>{locationLabel(u.locationName)}</bdi></td>
                      <td data-col="employee" data-empty={!emp || undefined} data-label={label(k('columns.employee'))}>{emp}</td>
                      <td data-col="source" data-label={label(k('columns.source'))}>{tf(`usages.source.${u.source}`)}</td>
                      <td data-col="status" data-label={label(k('columns.status'))}>
                        <span className="o-badge" data-tone={u.status === 'needs_check' ? 'warning' : 'info'}>
                          {u.status === 'needs_check' ? <EyeIcon /> : <ClockIcon />}
                          {tf(`usage.status.${u.status}`)}
                        </span>
                        {u.checkReason && <span className="o-fab-reason">{reasonText(u.checkReason)}</span>}
                      </td>
                      <td className="o-fab-actions">
                        <button type="button" className={u.checkReason ? "o-btn o-btn--secondary o-fab-rowbtn" : "o-btn o-btn--primary o-fab-rowbtn"} onClick={() => setDeciding({ usage: u, kind: 'confirm' })}>
                          {u.checkReason === 'insufficient_stock' ? tf('checkStock') : label(k('confirm'))}
                        </button>
                        <button type="button" className="o-btn o-btn--secondary o-fab-rowbtn" onClick={() => setDeciding({ usage: u, kind: 'reject' })}>
                          {label(k('reject'))}
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </>
    );
  };

  return (
    <div className="o-fab-page" data-bureau={showStubs() ? undefined : 'page'}>
      <ControlPanel start={<Breadcrumbs crumbs={a.crumbs} />} />
      <div className="o-content o-fab-content">
        {run && <Link className="o-btn o-btn--secondary" to="/a/fabrication/consommations" onClick={() => setFilter('all')}>{tf('allRuns')}</Link>}
        {body()}
      </div>
      {deciding?.kind === 'confirm' && (
        <ConfirmDialog usage={deciding.usage} item={itemText(deciding.usage)} unit={unitLabel(deciding.usage.unitCode)} tracksLots={lots.has(deciding.usage.itemId)} onClose={() => setDeciding(null)} />
      )}
      {deciding?.kind === 'reject' && <RejectDialog usage={deciding.usage} item={itemText(deciding.usage)} onClose={() => setDeciding(null)} />}
    </div>
  );
}
