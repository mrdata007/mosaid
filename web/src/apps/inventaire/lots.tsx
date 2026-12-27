// Inventaire › Analyse › Lots (L3, docs/specs/2026-11-25/L3-stock.md part C; stock_lots.list, stock.view_movements):
// read only, one row per (lot, place) holding stock, FEFO order by default (earliest expiry first, no expiry last);
// filters Expirés / Expirent sous 30 jours. Hidden site stores are left out by the server.
// Also the stock keeper's "Réglages de stock" dialog of the product form (items.set_stock_settings: stock minimum and
// lot tracking only; stock.post or catalog.edit).
import { locationLabel } from './location-label';
import { itemsSetStockSettings, stockLotsList, type OpOutput } from '@erp/contract';
import { useQueryClient } from '@tanstack/react-query';
import { useId, useState } from 'react';
import { ApiFailure } from '../../api/errors';
import { useApiClient } from '../../api/query';
import { i18n } from '../../i18n';
import { useLabel, usePermissions } from '../../shell/context';
import { Dialog } from '../../views/dialog/Dialog';
import { parseQty, qtyInput } from '../../views/form/parse';
import type { FormAction } from '../../views/form/types';
import { defineList, type BadgeTone } from '../../views/list/types';
import type { Status } from '../../mosaid/Shape';
import { useToast } from '../../views/states/states';
import type { LabelKey } from '../registry';
import { refusalText } from './receptions';
import { isStockSiteScoped } from './site-scope';
import { unitLabel } from '../../i18n/seed-label';

const k = (s: string) => `inventaire:lots.${s}` as LabelKey;
const s = (x: string) => `inventaire:stockSettings.${x}` as LabelKey;
type LotRow = OpOutput<typeof stockLotsList>['rows'][number];
type Badge = { tone: BadgeTone; s: Status; labelKey: LabelKey; text?: string };

/** EPI-005: within this many days a lot is "bientôt périmé" (orange), within EXPIRY_RED_DAYS red. */
export const EXPIRY_WARN_DAYS = 30;
export const EXPIRY_RED_DAYS = 7;

/**
 * The lot's state from the server's day count (0665 daysLeft; an older answer falls back on `expired`):
 * expired = red "Expiré"; 0..7 days = red "Expire dans N j"; 8..30 = orange; later = green "Valide"; no date = none.
 */
export function lotBadge(r: { expired: boolean | null; daysLeft?: number | null | undefined }): Badge | null {
  if (r.expired === null) return null;
  const days = r.daysLeft ?? null;
  if (r.expired || (days !== null && days < 0)) return { tone: 'danger', s: 'danger', labelKey: k('expired') };
  if (days !== null && days <= EXPIRY_WARN_DAYS) {
    const text = days === 0 ? i18n.t('lots.expiresToday', { ns: 'inventaire' }) : i18n.t('lots.expiresIn', { ns: 'inventaire', count: days });
    return days <= EXPIRY_RED_DAYS ? { tone: 'danger', s: 'danger', labelKey: k('expiresIn'), text } : { tone: 'warning', s: 'warn', labelKey: k('expiresIn'), text };
  }
  return { tone: 'success', s: 'ok', labelKey: k('valid') };
}

export const LOTS_LIST = defineList({
  op: stockLotsList,
  key: 'inventaire.lots.list',
  phoneOrder: ['lot', 'expiry', 'state', 'location', 'item', 'qty'],
  rowId: (r: LotRow) => r.id,
  columns: [
    { id: 'item', labelKey: k('columns.item'), widget: 'text', value: (r) => `${r.itemCode} ${r.itemName}`, sort: 'item', grow: true, strong: true },
    { id: 'lot', labelKey: k('columns.lot'), widget: 'text', value: (r) => r.batchNumber, sort: 'batch', width: 130, priority: 2 },
    { id: 'expiry', labelKey: k('columns.expiry'), widget: 'date', value: (r) => r.expiryDate, sort: 'expiry', width: 120 },
    { id: 'state', labelKey: k('columns.state'), widget: 'badge', value: (r) => (r.expired ? 'expired' : 'valid'), badge: lotBadge, width: 130 },
    { id: 'location', labelKey: k('columns.location'), widget: 'text', value: (r) => locationLabel(r.locationName), sort: 'location', width: 170, priority: 4 },
    { id: 'qty', labelKey: k('columns.qty'), widget: 'number', value: (r) => r.qtyBase, sort: 'qty', width: 110 },
    { id: 'unit', labelKey: k('columns.unit'), widget: 'text', value: (r) => unitLabel(r.unitCode), width: 80, priority: 2 },
  ],
  search: {
    filters: [
      { id: 'expired', labelKey: k('filters.expired'), group: 1 },
      { id: 'expiring', labelKey: k('filters.expiring'), group: 2 },
    ],
    groupBys: [
      { id: 'item', labelKey: k('columns.item') },
      { id: 'location', labelKey: k('columns.location') },
    ],
    searchFields: [
      { id: 'item', labelKey: k('search.item') },
      { id: 'batch', labelKey: k('search.batch') },
      { id: 'location', labelKey: k('search.location') },
    ],
    defaultFilters: [],
    maxGroupBys: 1,
  },
  sortFields: ['expiry', 'item', 'batch', 'location', 'qty'],
  defaultSort: { field: 'expiry', dir: 'asc' },
  pageSize: 80,
  selectionActions: [],
  actionMenu: [],
  createStub: true,
  noCreate: true,
  rowOpens: false,
  emptyHelp: { titleKey: 'inventaire:listEmpty.lotsTitle', bodyKeys: ['inventaire:listEmpty.lotsHelp'] },
});

// ---- Réglages de stock (product form) ---------------------------------------------------------------------

/** The minimum typed: '' = none (null); 0 or more with at most 3 decimals; else 'invalid'. */
export function parseMinimum(text: string): number | null | 'invalid' {
  if (text.trim() === '') return null;
  const n = parseQty(text);
  if (n === null || n < 0 || n > 99_999_999_999 || Math.round(n * 1000) / 1000 !== n) return 'invalid';
  return n;
}

type Settable = { id: string; minQtyBase: string | null; tracksBatches: boolean; batchMismatch?: boolean };

export function StockSettingsDialog({ rec, onClose }: { rec: Settable; onClose: () => void }) {
  const label = useLabel();
  const client = useApiClient();
  const queryClient = useQueryClient();
  const toast = useToast();
  const scoped = isStockSiteScoped(usePermissions());
  const fid = useId();
  const [min, setMin] = useState(rec.minQtyBase === null ? '' : qtyInput(rec.minQtyBase));
  const [tracks, setTracks] = useState(rec.tracksBatches);
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  async function save() {
    const m = parseMinimum(min);
    if (m === 'invalid') return setMessage(label(s('invalidMin')));
    setBusy(true);
    setMessage(null);
    try {
      await client.callOp(itemsSetStockSettings, { itemId: rec.id, minQtyBase: m, tracksBatches: tracks });
      await queryClient.invalidateQueries();
      toast.success(label(s('saved')));
      onClose();
    } catch (e) {
      setMessage(e instanceof ApiFailure && e.code === 'invalid_transition' ? label(s('hasStock')) : refusalText(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <Dialog
      title={label(s('title'))}
      onClose={onClose}
      buttons={[
        { label: label(s('save')), primary: true, disabled: busy, onClick: () => void save() },
        { label: label(s('back')), onClick: onClose },
      ]}
    >
      <div className="o-field">
        <label className="o-field__label" htmlFor={`${fid}-min`}>{label(s('min'))}</label>
        <div className="o-field__value">
          <input id={`${fid}-min`} className="o-field__input" inputMode="decimal" value={min} onChange={(e) => setMin(e.target.value)} />
          <div className="o-br-hint">{label(s('minHelp'))}</div>
        </div>
      </div>
      <div className="o-field">
        <label className="o-field__label" htmlFor={`${fid}-tracks`}>{label(s('tracks'))}</label>
        <div className="o-field__value">
          <input id={`${fid}-tracks`} type="checkbox" className="o-check" checked={tracks} onChange={(e) => setTracks(e.target.checked)} />
          <div className="o-br-hint">{label(s(rec.batchMismatch ? 'mismatch' : 'tracksHelp'))}{scoped && ` ${label(s('otherSites'))}`}</div>
        </div>
      </div>
      {message && <p className="o-inv-refusal" role="alert">{message}</p>}
    </Dialog>
  );
}

/** The product form's gear entry (stock.post or catalog.edit). */
export function stockSettingsAction<R extends Settable>(): FormAction<R> {
  return { id: 'stockSettings', labelKey: s('action'), needs: [['stock.post', 'catalog.edit']], dialog: StockSettingsDialog as unknown as FormAction<R>['dialog'] };
}

export const lotsTitle = () => i18n.t('lots.title', { ns: 'inventaire' });
