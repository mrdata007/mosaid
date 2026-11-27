// Fabrication › Consommations à valider (Mosaid, no reference): the material lines the shop floor proposed (tap and
// count on the phone, or read from a photo by the server) waiting for the office: usages.to_confirm
// (production.confirm). Valider = usages.confirm (the quantity may be corrected; the stock moves at CMUP in the
// database), Rejeter = usages.reject. Neither takes a clientEventId: the line's state stops a replay (a second
// decision answers already_decided: the list is read again and says the line was already decided). A line whose
// run was closed meanwhile comes back "À vérifier" (run_closed): the server's answer, shown as it is.
// Names: items.list (code, name, base unit), units.list, locations.list, employees.faces; the run's reference from
// runs.list (the newest 80 runs; an older run shows its link only, gaps F-00: usages.to_confirm + runNumber).
// W2-E (FAB-01): a lot-tracked item's line offers its lot (usages.lots, the run's lots first): automatic by default
// (used: FEFO; returned: the lot the run took it from), required when the server asked for it (batch_required).
import { itemsList, locationsList, runsList, unitsList, usagesConfirm, usagesReject, usagesToConfirm, type OpOutput } from '@erp/contract';
import { useQueryClient } from '@tanstack/react-query';
import { useId, useState } from 'react';
import { Link } from 'react-router';
import { useApiClient, useOp } from '../../api/query';
import { formatDateValue } from '../../views/list/widgets';
import { i18n } from '../../i18n';
import { Breadcrumbs, useAction } from '../../shell/ActionPage';
import { useLabel } from '../../shell/context';
import { ControlPanel } from '../../views/ControlPanel';
import { Dialog } from '../../views/dialog/Dialog';
import { parseQty, qtyInput } from '../../views/form/parse';
import { Empty, ErrorState, Loading, useToast } from '../../views/states/states';
import type { LabelKey } from '../registry';
import { useEmployeeNames } from './apercu';
import { LotSelect, runCode, runRef, usageRefusalText } from './ordres';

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
      <p className="o-fab-dialog__text">{tf('usages.confirmBody', { item })}</p>
      <div className="o-fab-dialog__fields">
        <label className="o-fab-dialog__label" htmlFor={fid}>
          {tf('usages.qtyIn', { unit })}
        </label>
        <input id={fid} className="o-field__input" inputMode="decimal" value={qty} onChange={(e) => setQty(e.target.value)} />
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
        { label: label(k('reject')), primary: true, disabled: busy, onClick: () => void submit() },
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

export function ConsommationsPage() {
  const a = useAction();
  const label = useLabel();
  const usages = useOp(usagesToConfirm, {});
  const items = useOp(itemsList, {});
  const units = useOp(unitsList, {});
  const locations = useOp(locationsList, {});
  const runs = useOp(runsList, { filters: [], groupBy: null, search: null, sort: { field: 'date', dir: 'desc' }, offset: 0, limit: 80, groupKey: null });
  const nameOf = useEmployeeNames();
  const [deciding, setDeciding] = useState<{ usage: Usage; kind: 'confirm' | 'reject' } | null>(null);
  const item = new Map((items.data ?? []).map((i) => [i.id, i]));
  const unit = new Map((units.data ?? []).map((u) => [u.id, u.code]));
  const place = new Map((locations.data ?? []).map((l) => [l.id, l.name]));
  const run = new Map((runs.data?.rows ?? []).map((r) => [r.id, r]));
  const itemText = (id: string) => {
    const i = item.get(id);
    return i ? `${i.code} ${i.name}` : '';
  };
  const unitText = (id: string) => {
    const i = item.get(id);
    return i ? (unit.get(i.baseUnitId) ?? '') : '';
  };

  const body = () => {
    if (usages.isPending || items.isPending) return <Loading rows={5} />;
    const failed = usages.error ?? items.error;
    if (failed)
      return (
        <ErrorState
          error={failed}
          onRetry={() => {
            void usages.refetch();
            void items.refetch();
          }}
        />
      );
    const rows = usages.data ?? [];
    if (rows.length === 0) return <Empty help={label(k('empty'))} />;
    return (
      <table className="o-fab-table" aria-label={label(k('title'))}>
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
          {rows.map((u) => {
            const r = run.get(u.runId);
            return (
              <tr key={u.id} data-check={u.status === 'needs_check' || undefined}>
                <td>{formatDateValue(u.createdAt.slice(0, 10))}</td>
                <td>
                  <Link to={`/a/fabrication/ordres/${encodeURIComponent(u.runId)}`}>{r ? runRef(r) : label(k('openRun'))}</Link>
                </td>
                <td>{itemText(u.itemId)}</td>
                <td>{tf(`usage.direction.${u.direction}`)}</td>
                <td data-num>{qtyInput(u.proposedQtyBase)}</td>
                <td>{unitText(u.itemId)}</td>
                <td>{place.get(u.locationId) ?? ''}</td>
                <td>{nameOf(u.employeeId)}</td>
                <td>{tf(`usages.source.${u.source}`)}</td>
                <td>
                  <span className="o-badge" data-tone={u.status === 'needs_check' ? 'warning' : 'info'}>
                    {tf(`usage.status.${u.status}`)}
                  </span>
                  {u.checkReason && <span className="o-fab-reason">{reasonText(u.checkReason)}</span>}
                </td>
                <td className="o-fab-actions">
                  <button type="button" className="o-btn o-btn--primary o-fab-rowbtn" onClick={() => setDeciding({ usage: u, kind: 'confirm' })}>
                    {label(k('confirm'))}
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
    );
  };

  return (
    <div className="o-fab-page">
      <ControlPanel start={<Breadcrumbs crumbs={a.crumbs} />} />
      <div className="o-content o-fab-content">{body()}</div>
      {deciding?.kind === 'confirm' && (
        <ConfirmDialog usage={deciding.usage} item={itemText(deciding.usage.itemId)} unit={unitText(deciding.usage.itemId)} tracksLots={item.get(deciding.usage.itemId)?.tracksBatches === true} onClose={() => setDeciding(null)} />
      )}
      {deciding?.kind === 'reject' && <RejectDialog usage={deciding.usage} item={itemText(deciding.usage.itemId)} onClose={() => setDeciding(null)} />}
    </div>
  );
}
