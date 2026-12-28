// Demandes de matériaux (construction plan M-CH-40; replica-spec M-CW-20 list, M-CW-21 form, M-CW-22 phone request).
// The site chief asks from his phone (item from the catalogue or a few words, quantity, photo optional:
// site_requests.draft); the office answers a request still 'demande' with one of three buttons, each by its right:
// Commander (site_requests.to_purchase_order, purchases.manage: a draft purchase order priced here, opened in Achats),
// Transférer (site_requests.to_transfer, stock.post + PIN: depot -> site store), Refuser (site_requests.decide,
// sites.manage, a reason). No price is ever shown to the site: the request has none.
import { isolatedLabel } from '../../i18n/format';
import { locationLabel } from '../inventaire/location-label';
import {
  FILE_MAX_BYTES,
  FileUploadAnswer,
  chantiersList,
  itemsList,
  locationsList,
  siteRequestsDecide,
  siteRequestsDraft,
  siteRequestsGet,
  siteRequestsList,
  siteRequestsToPurchaseOrder,
  siteRequestsToTransfer,
  suppliersList,
  transfersGet,
  unitsList,
  vatRates,
  type OpOutput,
} from '@erp/contract';
import { useQueryClient } from '@tanstack/react-query';
import { useId, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router';
import { request } from '../../api/client';
import { useApiClient, useOp } from '../../api/query';
import { useSession } from '../../auth/session';
import { i18n } from '../../i18n';
import { badDateIn } from '../../lib/bad-date';
import { Breadcrumbs, useAction } from '../../shell/ActionPage';
import { useLabel, usePermissions } from '../../shell/context';
import { ControlPanel } from '../../views/ControlPanel';
import { Dialog } from '../../views/dialog/Dialog';
import { DateInput } from '../../views/form/DateInput';
import { parseMoney, parseQty, qtyInput } from '../../views/form/parse';
import type { FieldDef, FormAction, FormDef, SmartButton } from '../../views/form/types';
import { defineList, type ColumnDef, type RowOf } from '../../views/list/types';
import { formatQty } from '../../views/list/widgets';
import { Empty, ErrorState, Loading, useToast } from '../../views/states/states';
import { PhoneOnlyHint } from '../../pwa/PhoneHint';
import { keptText } from '../../offline/kept';
import { sendOrKeep } from '../../offline/slot';
import { useOpenable } from '../links';
import { grants } from '../permissions';
import { photoUrl } from '../ventes/produits.values';
import { isRetiredRate } from '../vat-rates-2026';
import { withSiteEvent } from './events';
import { ck, newRequestLine, officeLineErrors, REQUEST_SHAPE, REQUEST_TONE, requestErrors, requestLinesInput, statusKey, transferQtyFor, type OrderLineDraft, type RequestLineDraft, type TransferLineDraft } from './logic';
import { useWrite } from './panels';
import { RequestsFilters } from './SiteDirectory';
import { BigButton, Refusal, Row } from './ui';
import { unitLabel } from '../../i18n/seed-label';

/** The request as the form shows it; transferPath = where its transfers open (null: none, or no right to open them). */
export type SiteRequest = NonNullable<OpOutput<typeof siteRequestsGet>> & { transferPath?: string | null };
type RequestRow = RowOf<typeof siteRequestsList>;
const NO_ID = '00000000-0000-4000-8000-000000000000';
export const requestPath = (id: string) => `/a/chantiers/demandes/${id}`;

const REQUEST_SEARCH = {
  filters: [
    { id: 'mine', labelKey: ck('filters.mineRequests'), group: 1 },
    { id: 'demande', labelKey: ck('filters.demande'), group: 2 },
    { id: 'commande', labelKey: ck('filters.commande'), group: 2 },
    { id: 'transfere', labelKey: ck('filters.transfere'), group: 2 },
    { id: 'refuse', labelKey: ck('filters.refuse'), group: 2 },
  ],
  groupBys: [
    { id: 'status', labelKey: ck('groupBy.status') },
    { id: 'project', labelKey: ck('groupBy.project') },
  ],
  searchFields: [
    { id: 'project', labelKey: ck('search.project') },
    { id: 'text', labelKey: ck('search.text') },
  ],
  defaultFilters: [],
  maxGroupBys: 1,
};

/** M-CW-20: N° · Chantier · Demandé par · Pour le · Lignes · Date · Statut. */
export const REQUESTS_LIST = defineList({
  op: siteRequestsList,
  key: 'chantiers.demandes',
  rowId: (r: RequestRow) => r.id,
  columns: [
    { id: 'number', labelKey: ck('requests.number'), widget: 'text', value: (r: RequestRow) => r.displayNumber, sort: 'number', width: 140, strong: true },
    { id: 'project', labelKey: ck('requests.project'), widget: 'text', value: (r: RequestRow) => r.projectName, grow: true },
    { id: 'askedBy', labelKey: ck('requests.askedBy'), widget: 'avatar', value: (r: RequestRow) => r.askedByName, width: 170 },
    { id: 'neededOn', labelKey: ck('requests.neededOn'), widget: 'date', value: (r: RequestRow) => r.neededOn, sort: 'needed_on', width: 120 },
    { id: 'lines', labelKey: ck('requests.lines'), widget: 'text', value: (r: RequestRow) => r.lineCount, width: 80 },
    { id: 'date', labelKey: ck('requests.date'), widget: 'date', value: (r: RequestRow) => r.createdAt, sort: 'date', width: 150, optional: 'show' },
    {
      id: 'status',
      labelKey: ck('requests.status'),
      widget: 'badge',
      value: (r: RequestRow) => r.status,
      badge: (r: RequestRow) => ({ tone: REQUEST_TONE[r.status], s: REQUEST_SHAPE[r.status], labelKey: statusKey(r.status) }),
      width: 130,
    },
  ] as ColumnDef<RequestRow>[],
  search: REQUEST_SEARCH,
  sortFields: ['date', 'needed_on', 'number'],
  defaultSort: { field: 'date', dir: 'desc' },
  pageSize: 80,
  selectionActions: [],
  actionMenu: [],
  createStub: false,
  newPath: '/a/chantiers/demande',
  createNeeds: ['site_requests.draft'],
  banner: RequestsFilters,
  emptyHelp: { titleKey: 'chantiers:listEmpty.requestsTitle', bodyKeys: ['chantiers:listEmpty.requestsHelp'] },
});

// ---- M-CW-21 form --------------------------------------------------------------------------------------

type RF = FieldDef<Record<string, never>, SiteRequest>;
const ro = (id: string, get: (r: SiteRequest) => unknown, widget: RF['widget'] = 'char', hidden?: (r: SiteRequest | null) => boolean): RF => ({
  id,
  labelKey: ck(`request.${id}`),
  widget,
  get: (_d, r) => (r ? get(r) : null),
  readOnly: () => true,
  ...(hidden ? { hidden } : {}),
});

const fa = (id: string, o: Partial<FormAction<SiteRequest>> = {}): FormAction<SiteRequest> => ({ id, labelKey: ck(`request.actions.${id}`), ...o });

export function requestActions(r: SiteRequest | null): FormAction<SiteRequest>[] {
  if (!r || r.status !== 'demande') return [];
  return [
    fa('order', { primary: true, needs: ['purchases.manage'], dialog: OrderDialog }),
    fa('transfer', { primary: true, needs: ['stock.post'], dialog: TransferDialog }),
    fa('refuse', { needs: ['sites.manage'], dialog: RefuseDialog }),
  ];
}

export function requestSmartButtons(r: SiteRequest): SmartButton[] {
  const out: SmartButton[] = [{ id: 'site', labelKey: ck('request.smart.site'), count: null, icon: 'document', to: `/a/chantiers/chantiers/${r.projectId}`, fit: true }];
  if (r.purchaseOrderId) out.push({ id: 'po', labelKey: ck('request.smart.po'), count: null, icon: 'sales', to: `/a/achats/bons/${r.purchaseOrderId}`, fit: true, needs: ['purchases.view'] });
  // one transfer: opens it in Inventaire (stock.view_movements); several: the Transferts tab lists each with its link
  if (r.transferIds.length > 0) out.push({ id: 'transfers', labelKey: ck('request.smart.transfers'), count: r.transferIds.length, icon: 'truck', ...(r.transferPath ? { to: r.transferPath } : { inert: true }) });
  return out;
}

/** A transfer made from a request opens in Inventaire › Interne (transfers.get). */
export const transferPath = (id: string) => `/a/inventaire/interne/${encodeURIComponent(id)}`;

function useRequest(rid: string | null) {
  const q = useOp(siteRequestsGet, { requestId: rid ?? NO_ID }, { enabled: rid !== null });
  const open = useOpenable();
  const only = q.data && q.data.transferIds.length === 1 ? open(transferPath(q.data.transferIds[0]!)) : null;
  const data = useMemo(() => (q.data ? { ...q.data, transferPath: only } : q.data), [q.data, only]);
  return { data, isPending: q.isPending, error: q.error, refetch: () => void q.refetch() };
}

/** Transferts tab (stock.view_movements): each transfer the request made (transfers.get), opening in Inventaire. */
function RequestTransfers({ rec }: { rec: SiteRequest }) {
  const label = useLabel();
  return (
    <div className="o-cw-tab">
      <div className="o-cw-table-wrap" tabIndex={0} role="region" aria-label={label(ck('request.tabs.transfers'))}>
        <table className="o-cw-table" aria-label={label(ck('request.tabs.transfers'))}>
          <thead>
            <tr>
              <th>{label(ck('request.transfer.item'))}</th>
              <th className="o-cw-num">{label(ck('request.line.qty'))}</th>
              <th>{label(ck('request.transfer.route'))}</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {rec.transferIds.map((id) => (
              <TransferRowOf key={id} id={id} />
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function TransferRowOf({ id }: { id: string }) {
  const label = useLabel();
  const open = useOpenable();
  const q = useOp(transfersGet, { transferId: id });
  if (q.isPending)
    return (
      <tr>
        <td colSpan={4}>
          <Loading rows={1} />
        </td>
      </tr>
    );
  if (q.isError || !q.data)
    return (
      <tr>
        <td colSpan={4}>{q.isError ? <ErrorState error={q.error} onRetry={() => void q.refetch()} /> : label(ck('request.transfer.gone'))}</td>
      </tr>
    );
  const t = q.data;
  const to = open(transferPath(t.id));
  return (
    <tr>
      <td>{t.lineCount && t.lineCount > 1 ? i18n.t('transfers.multiItems', { ns: 'inventaire', count: t.lineCount }) : t.itemName}</td>
      <td className="o-cw-num" dir="ltr">
        {t.qtyBase !== null ? `${formatQty(t.qtyBase)} ${unitLabel(t.unitCode ?? '', t.qtyBase)}`.trim() : ''}
      </td>
      <td>{i18n.t('request.transfer.routeValue', { ns: 'chantiers', from: locationLabel(t.fromLocationName), to: locationLabel(t.toLocationName) })}</td>
      <td>
        {to && (
          <Link className="o-link" to={to}>
            {label(ck('request.transfer.open'))}
          </Link>
        )}
      </td>
    </tr>
  );
}

export const REQUEST_FORM: FormDef<SiteRequest, Record<string, never>> = {
  key: 'chantiers.demande.form',
  newPath: '/a/chantiers/demande',
  useRecord: useRequest,
  recordId: (r) => r.id,
  title: (r) => r?.displayNumber ?? null,
  titleLabelKey: ck('request.titleLabel'),
  groupLabels: [ck('request.sectionDetails'), ck('request.sectionDecision')],
  toDraft: () => ({}),
  validate: () => ({}),
  save: async (_c, _d, r) => r?.id ?? NO_ID,
  canEdit: () => false,
  status: (r) => r?.status ?? 'demande',
  steps: [
    { id: 'demande', labelKey: statusKey('demande') },
    { id: 'commande', labelKey: statusKey('commande') },
  ],
  extraSteps: [
    { id: 'transfere', labelKey: statusKey('transfere') },
    { id: 'refuse', labelKey: statusKey('refuse') },
  ],
  banner: (r) => (r.status === 'refuse' ? { tone: 'danger', labelKey: ck('request.banner.refused'), text: i18n.t('request.banner.refused', { ns: 'chantiers', note: r.decisionNote ?? '' }) } : null),
  smartButtons: requestSmartButtons,
  actions: (r) => requestActions(r),
  // D14: Commander is the one main button; Transférer takes its place only for who cannot order.
  onePrimary: true,
  left: [ro('project', (r) => r.projectName), ro('askedBy', (r) => r.askedByName ?? ''), ro('neededOn', (r) => r.neededOn, 'date'), ro('note', (r) => r.note, 'text', (r) => !r?.note)],
  right: [ro('createdAt', (r) => r.createdAt, 'date'), ro('decidedAt', (r) => r.decidedAt, 'date', (r) => !r?.decidedAt), ro('decidedBy', (r) => r.decidedByName ?? '', 'char', (r) => !r?.decidedByName)],
  tabs: [
    { id: 'lines', labelKey: ck('request.tabs.lines'), panel: RequestLines },
    { id: 'transfers', labelKey: ck('request.tabs.transfers'), panel: RequestTransfers, needs: ['stock.view_movements'], when: (r) => (r?.transferIds.length ?? 0) > 0 },
  ],
};

function RequestLines({ rec }: { rec: SiteRequest }) {
  const label = useLabel();
  return (
    <div className="o-cw-tab">
      <div className="o-cw-table-wrap" tabIndex={0} role="region" aria-label={label(ck('request.tabs.lines'))}>
        <table className="o-cw-table" aria-label={label(ck('request.tabs.lines'))}>
          <thead>
            <tr>
              <th>{label(ck('request.line.what'))}</th>
              <th className="o-cw-num">{label(ck('request.line.qty'))}</th>
              <th>{label(ck('request.line.photo'))}</th>
            </tr>
          </thead>
          <tbody>
            {rec.lines.map((l) => (
              <tr key={l.position}>
                <td>
                  {l.itemName && <strong>{l.itemName}</strong>}
                  {l.itemName && l.text ? <br /> : null}
                  {l.text}
                </td>
                <td className="o-cw-num" dir="ltr">
                  {formatQty(l.qty)} {unitLabel(l.unitCode ?? '', l.qty)}
                </td>
                <td>{photoUrl(l.photoPath) && <img className="o-cw-thumb" src={photoUrl(l.photoPath)!} alt={label(ck('request.line.photo'))} />}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

const lineLabel = (l: SiteRequest['lines'][number]) => [l.itemName, l.text].filter(Boolean).join(' — ') || '—';

/** Order lines seeded from the request (pure): item / unit / quantity kept, price and VAT for the office to type. */
export function orderLinesOf(r: SiteRequest, defaultVatBp: number): OrderLineDraft[] {
  return r.lines.map((l) => ({ key: String(l.position), label: lineLabel(l), itemId: l.itemId, unitId: l.unitId, qty: qtyInput(l.qty), price: '', vatRateBp: defaultVatBp }));
}
/**
 * Transfer lines seeded from the request (pure, B2): site_requests.to_transfer takes qtyBase only, so the quantity
 * asked is copied only when its unit is the item's base unit (baseUnitOf: item id -> base unit id); a line asked in
 * another unit (e.g. 2 palettes of an item kept in sacs) starts empty and the office types it in the base unit.
 */
export function transferLinesOf(r: SiteRequest, baseUnitOf: (itemId: string) => string | null): TransferLineDraft[] {
  return r.lines.map((l) => {
    const askedQty = qtyInput(l.qty);
    return {
      key: String(l.position),
      label: lineLabel(l),
      itemId: l.itemId,
      qty: transferQtyFor({ qty: askedQty, unitId: l.unitId }, l.itemId ? baseUnitOf(l.itemId) : null, l.itemId !== null),
      askedQty,
      askedUnitId: l.unitId,
      askedHadItem: l.itemId !== null,
    };
  });
}

/** The line after the office picks another item: its quantity starts again from what was asked, in the new base unit (pure). */
export function transferItemChange(l: TransferLineDraft, itemId: string | null, baseUnitOf: (itemId: string) => string | null): TransferLineDraft {
  return { ...l, itemId, qty: transferQtyFor({ qty: l.askedQty, unitId: l.askedUnitId }, itemId ? baseUnitOf(itemId) : null, l.askedHadItem) };
}

/** What the site asked, as it asked it ("20 sac"), shown beside each transfer line. */
const askedText = (l: SiteRequest['lines'][number]) => `${formatQty(l.qty)} ${unitLabel(l.unitCode ?? '', l.qty)}`.trim();

function useItems() {
  const q = useOp(itemsList, {});
  return (q.data ?? []).filter((i) => i.active);
}

/** Commander: a draft purchase order (site_requests.to_purchase_order), then opened in Achats. */
function OrderDialog({ rec, onClose }: { rec: SiteRequest; onClose: () => void }) {
  const label = useLabel();
  const client = useApiClient();
  const navigate = useNavigate();
  const w = useWrite();
  const items = useItems();
  const units = useOp(unitsList, {});
  const vats = useOp(vatRates, {});
  const suppliers = useOp(suppliersList, { filters: ['active'], groupBy: null, search: null, sort: { field: 'name', dir: 'asc' }, offset: 0, limit: 80, groupKey: null });
  // VAT 2026: the order is dated today, so only 0 / 10 / 20 % (the server refuses the rest: vat_rate_retired)
  const activeVats = (vats.data ?? []).filter((v) => v.active && !isRetiredRate(v.rateBp, null));
  const [supplier, setSupplier] = useState('');
  const [lines, setLines] = useState<OrderLineDraft[]>(() => orderLinesOf(rec, 2000));
  const [expected, setExpected] = useState(rec.neededOn ?? '');
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [eventKey] = useState(() => `site.po:${rec.id}:${crypto.randomUUID()}`);
  const set = (key: string, patch: Partial<OrderLineDraft>) => setLines((ls) => ls.map((l) => (l.key === key ? { ...l, ...patch } : l)));
  const submit = () => {
    const e: Record<string, string> = officeLineErrors(lines, true);
    for (const l of lines) if (!e[l.key] && parseMoney(l.price) === null) e[l.key] = 'price';
    if (!supplier) e.supplier = 'supplier';
    setErrors(e);
    if (Object.keys(e).length > 0) return;
    const input = {
      requestId: rec.id,
      supplierId: supplier,
      expectedDate: expected || null,
      lines: lines.map((l) => ({ itemId: l.itemId!, unitId: l.unitId!, qty: parseQty(l.qty)!, unitPriceCentimes: parseMoney(l.price)!, vatRateBp: l.vatRateBp })),
    };
    void w.run(async () => {
      const { id } = await withSiteEvent(eventKey, (clientEventId) => client.callOp(siteRequestsToPurchaseOrder, { clientEventId, ...input }));
      void navigate(`/a/achats/bons/${id}`);
    }, onClose);
  };
  return (
    <Dialog
      title={label(ck('order.title'))}
      onClose={onClose}
      buttons={[
        { label: label(ck('order.submit')), primary: true, onClick: submit, disabled: w.busy },
        { label: label('views:dialog.cancel'), onClick: onClose },
      ]}
    >
      <Row labelKey={ck('order.supplier')}>
        {(id) => (
          <select id={id} className="o-field__input" value={supplier} aria-invalid={errors.supplier ? true : undefined} onChange={(e) => setSupplier(e.target.value)}>
            <option value="" />
            {(suppliers.data?.rows ?? []).map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </select>
        )}
      </Row>
      <Row labelKey={ck('order.expected')}>{(id) => <DateInput id={id} value={expected || null} onChange={(v) => setExpected(v ?? '')} invalid={false} />}</Row>
      <div className="o-cw-table-wrap" tabIndex={0}>
        <table className="o-cw-table o-cw-office">
          <thead>
            <tr>
              <th>{label(ck('order.asked'))}</th>
              <th>{label(ck('order.item'))}</th>
              <th>{label(ck('order.qty'))}</th>
              <th>{label(ck('order.unit'))}</th>
              <th>{label(ck('order.price'))}</th>
              <th>{label(ck('order.vat'))}</th>
            </tr>
          </thead>
          <tbody>
            {lines.map((l) => (
              <tr key={l.key} data-error={errors[l.key] || undefined}>
                <td>{l.label}</td>
                <td>
                  <select
                    className="o-field__input"
                    aria-label={`${label(ck('order.item'))} ${l.label}`}
                    value={l.itemId ?? ''}
                    onChange={(e) => {
                      const it = items.find((i) => i.id === e.target.value);
                      set(l.key, { itemId: e.target.value || null, unitId: l.unitId ?? it?.baseUnitId ?? null });
                    }}
                  >
                    <option value="" />
                    {items.map((i) => (
                      <option key={i.id} value={i.id}>
                        {i.name}
                      </option>
                    ))}
                  </select>
                </td>
                <td>
                  <input className="o-field__input o-cw-qty" inputMode="decimal" aria-label={`${label(ck('order.qty'))} ${l.label}`} value={l.qty} onChange={(e) => set(l.key, { qty: e.target.value })} />
                </td>
                <td>
                  <select className="o-field__input" aria-label={`${label(ck('order.unit'))} ${l.label}`} value={l.unitId ?? ''} onChange={(e) => set(l.key, { unitId: e.target.value || null })}>
                    <option value="" />
                    {(units.data ?? []).map((u) => (
                      <option key={u.id} value={u.id}>
                        {unitLabel(u.code)}
                      </option>
                    ))}
                  </select>
                </td>
                <td>
                  <input className="o-field__input o-cw-qty" inputMode="decimal" aria-label={`${label(ck('order.price'))} ${l.label}`} value={l.price} onChange={(e) => set(l.key, { price: e.target.value })} />
                </td>
                <td>
                  <select className="o-field__input" aria-label={`${label(ck('order.vat'))} ${l.label}`} value={String(l.vatRateBp)} onChange={(e) => set(l.key, { vatRateBp: Number(e.target.value) })}>
                    {(activeVats.length ? activeVats : [{ rateBp: l.vatRateBp, label: null, active: true }]).map((v) => (
                      <option key={v.rateBp} value={String(v.rateBp)}>
                        {v.label ? isolatedLabel(v.label) : i18n.t('order.vatRate', { ns: 'chantiers', rate: v.rateBp / 100 })}
                      </option>
                    ))}
                  </select>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {Object.keys(errors).length > 0 && (
        <p className="o-field__error" role="alert">
          {label(ck('order.invalid'))}
        </p>
      )}
      <Refusal error={w.error} own={{ invalid_transition: 'request_decided' }} />
    </Dialog>
  );
}

/**
 * Transférer: from a depot to the site store, one transfer per line (site_requests.to_transfer, PIN). The quantity is
 * sent as qtyBase, so the lines wait for the items and units: each quantity is typed in the item's base unit, shown
 * beside it, and what the site asked stays in view (B2).
 */
function TransferDialog({ rec, onClose }: { rec: SiteRequest; onClose: () => void }) {
  const label = useLabel();
  const items = useOp(itemsList, {});
  const units = useOp(unitsList, {});
  const failed = items.isError ? items : units.isError ? units : null;
  if (!items.data || !units.data)
    return (
      <Dialog title={label(ck('transfer.title'))} onClose={onClose} buttons={[{ label: label('views:dialog.cancel'), onClick: onClose }]}>
        {failed ? <ErrorState error={failed.error} onRetry={() => void failed.refetch()} /> : <Loading rows={3} />}
      </Dialog>
    );
  return <TransferForm rec={rec} items={items.data} units={units.data} onClose={onClose} />;
}

function TransferForm({ rec, items: all, units, onClose }: { rec: SiteRequest; items: OpOutput<typeof itemsList>; units: OpOutput<typeof unitsList>; onClose: () => void }) {
  const label = useLabel();
  const client = useApiClient();
  const w = useWrite();
  const items = all.filter((i) => i.active);
  const baseUnitOf = (itemId: string) => all.find((i) => i.id === itemId)?.baseUnitId ?? null;
  const unitCode = (unitId: string | null) => (unitId ? unitLabel(units.find((u) => u.id === unitId)?.code ?? '') : '');
  const locations = useOp(locationsList, {});
  const depots = (locations.data ?? []).filter((l) => l.active && (l.kind === 'warehouse' || l.kind === 'vehicle'));
  const [from, setFrom] = useState('');
  const [lines, setLines] = useState<TransferLineDraft[]>(() => transferLinesOf(rec, baseUnitOf));
  const [attempted, setAttempted] = useState(false);
  const firstItem = useRef<HTMLSelectElement>(null);
  const firstQty = useRef<HTMLInputElement>(null);
  const depot = useRef<HTMLSelectElement>(null);
  const [eventKey] = useState(() => `site.transfer:${rec.id}:${crypto.randomUUID()}`);
  const fromValue = from || depots.find((l) => l.isDefault)?.id || '';
  const errors = officeLineErrors(lines);
  const first = lines.find((l) => errors[l.key]);
  const problem = !fromValue ? 'from' : first ? errors[first.key] : null;
  const correction = problem === 'from' ? depot : problem === 'item' ? firstItem : firstQty;
  const set = (key: string, patch: Partial<TransferLineDraft>) => setLines((ls) => ls.map((l) => (l.key === key ? { ...l, ...patch } : l)));
  const asked = new Map(rec.lines.map((l) => [String(l.position), askedText(l)]));
  const submit = () => {
    setAttempted(true);
    if (problem) {
      correction.current?.focus();
      return;
    }
    const input = { requestId: rec.id, fromLocationId: fromValue, lines: lines.map((l) => ({ itemId: l.itemId!, batchId: null, qtyBase: parseQty(l.qty)! })) };
    void w.run(() => withSiteEvent(eventKey, (clientEventId) => client.callOp(siteRequestsToTransfer, { clientEventId, ...input })), onClose);
  };
  return (
    <Dialog
      title={label(ck('transfer.title'))}
      onClose={onClose}
      buttons={[
        { label: label(ck('transfer.submit')), primary: true, onClick: submit, disabled: w.busy },
        { label: label('views:dialog.cancel'), onClick: onClose },
      ]}
    >
      <Row labelKey={ck('transfer.from')}>
        {(id) => (
          <select ref={depot} id={id} className="o-field__input" value={fromValue} aria-invalid={(attempted && !fromValue) || undefined} onChange={(e) => setFrom(e.target.value)}>
            <option value="" />
            {depots.map((l) => (
              <option key={l.id} value={l.id}>
                {locationLabel(l.name, l.isDefault)}
              </option>
            ))}
          </select>
        )}
      </Row>
      <div className="o-cw-table-wrap" tabIndex={0}>
        <table className="o-cw-table o-cw-office">
          <thead>
            <tr>
              <th>{label(ck('order.asked'))}</th>
              <th>{label(ck('order.item'))}</th>
              <th>{label(ck('transfer.qty'))}</th>
            </tr>
          </thead>
          <tbody>
            {lines.map((l) => (
              <tr key={l.key} data-error={attempted ? errors[l.key] : undefined}>
                <td>
                  {l.label}
                  <br />
                  <span className="o-cw-muted" dir="ltr" data-testid={`asked-${l.key}`}>
                    {asked.get(l.key)}
                  </span>
                </td>
                <td>
                  <select
                    className="o-field__input"
                    aria-label={`${label(ck('order.item'))} ${l.label}`}
                    value={l.itemId ?? ''}
                    ref={first === l ? firstItem : undefined}
                    aria-invalid={(attempted && errors[l.key] === 'item') || undefined}
                    onChange={(e) => setLines((ls) => ls.map((x) => (x.key === l.key ? transferItemChange(x, e.target.value || null, baseUnitOf) : x)))}
                  >
                    <option value="" />
                    {items.map((i) => (
                      <option key={i.id} value={i.id}>
                        {i.name}
                      </option>
                    ))}
                  </select>
                </td>
                <td>
                  <input ref={first === l ? firstQty : undefined} aria-invalid={(attempted && errors[l.key] === 'qty') || undefined} className="o-field__input o-cw-qty" inputMode="decimal" aria-label={`${label(ck('transfer.qty'))} ${l.label}`} value={l.qty} onChange={(e) => set(l.key, { qty: e.target.value })} />
                  <span className="o-cw-baseunit" data-testid={`base-unit-${l.key}`}>{l.itemId ? unitCode(baseUnitOf(l.itemId)) : ''}</span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="o-cw-muted">{label(ck('transfer.unitHelp'))}</p>
      {attempted && problem && (
        <p className="o-field__error" role="alert">
          {problem === 'from' ? label(ck('transfer.needDepot')) : (
            <><bdi className="o-cw-request-label">{first?.label}</bdi>{label(ck(problem === 'item' ? 'transfer.needItem' : 'transfer.needQuantity'))}</>
          )}
          <button type="button" className="o-btn o-btn--secondary o-cw-correct" onClick={() => correction.current?.focus()}>
            {label(ck('transfer.correct'))}
          </button>
        </p>
      )}
      <Refusal error={w.error} own={{ invalid_transition: 'request_decided', insufficient_stock: 'transfer_short' }} />
    </Dialog>
  );
}

/** Refuser: a reason is required (site_requests.decide). */
function RefuseDialog({ rec, onClose }: { rec: SiteRequest; onClose: () => void }) {
  const label = useLabel();
  const client = useApiClient();
  const w = useWrite();
  const [note, setNote] = useState('');
  const [missing, setMissing] = useState(false);
  const submit = () => {
    if (!note.trim()) return setMissing(true);
    void w.run(() => client.callOp(siteRequestsDecide, { requestId: rec.id, decision: 'refuse', note: note.trim() }), onClose);
  };
  return (
    <Dialog
      title={label(ck('refuse.title'))}
      onClose={onClose}
      buttons={[
        { label: label(ck('request.actions.refuse')), destructive: true, onClick: submit, disabled: w.busy },
        { label: label('views:dialog.cancel'), onClick: onClose },
      ]}
    >
      <Row labelKey={ck('refuse.reason')}>{(id) => <textarea id={id} className="o-field__input o-field__textarea" value={note} onChange={(e) => (setNote(e.target.value), setMissing(false))} />}</Row>
      {missing && (
        <p className="o-field__error" role="alert">
          {label('views:form.required')}
        </p>
      )}
      <Refusal error={w.error} own={{ invalid_transition: 'request_decided' }} />
    </Dialog>
  );
}

// ---- M-CW-22 the phone request ---------------------------------------------------------------------------

const SITES_QUERY = { groupBy: null, search: null, sort: { field: 'name', dir: 'asc' }, offset: 0, limit: 80, groupKey: null } as const;

/**
 * The sites the caller works on (chantiers.list mine + active), for the phone pages' site choice. FW3 (MOS-UX-014):
 * a person in no team who may see the sites anyway (the owner, sites.view_all: the row rule of the same op) gets
 * them all, flagged `asOffice`, so the phone request is not a dead end. Nobody gets a site the op does not show.
 */
export function useMySites() {
  const granted = usePermissions();
  const mine = useOp(chantiersList, { ...SITES_QUERY, filters: ['active', 'mine'] });
  const noneMine = mine.isSuccess && mine.data.rows.length === 0;
  const all = useOp(chantiersList, { ...SITES_QUERY, filters: ['active'] }, { enabled: noneMine && grants(granted, ['sites.view']) });
  const asOffice = noneMine && all.isSuccess && all.data.rows.length > 0;
  const q = asOffice ? all : mine;
  return {
    data: q.data,
    isPending: mine.isPending || (noneMine && all.isFetching && all.isPending),
    isError: q.isError,
    error: q.error,
    refetch: () => void q.refetch(),
    asOffice,
  };
}

/** One site chosen by ?p=, else the list of the caller's sites (one tap each). */
export function SitePicker({ basePath }: { basePath: string }) {
  const label = useLabel();
  const granted = usePermissions();
  const q = useMySites();
  if (q.isPending) return <Loading rows={3} />;
  if (q.isError || !q.data) return <ErrorState error={q.error} onRetry={q.refetch} />;
  // G3: no site = the empty state alone (why + one next step), never "Choisissez le chantier" above it
  if (q.data.rows.length === 0) {
    const canCreate = grants(granted, ['sites.manage']);
    return (
      <div className="o-list-empty">
        <Empty title={label(ck('terrain.noSiteTitle'))} help={label(ck(canCreate ? 'terrain.noSiteCreate' : 'terrain.noSiteHelp'))} />
        {canCreate && (
          <Link className="o-btn o-btn--primary" to="/a/chantiers/chantiers?new=1">
            {label(ck('terrain.createSite'))}
          </Link>
        )}
      </div>
    );
  }
  return (
    <>
      <p className="o-cw-lead">{label(ck(q.asOffice ? 'terrain.pickOffice' : 'terrain.pickHelp'))}</p>
      <ul className="o-cw-sites" aria-label={label(ck('terrain.pick'))}>
        {q.data.rows.map((s) => (
          <li key={s.projectId}>
            <Link className="o-cw-site" to={`${basePath}?p=${s.projectId}`}>
              <span className="o-cw-site__name">{s.name}</span>
              <span className="o-cw-muted">{s.city}</span>
              <span className="o-cw-choose">{label(ck('chooseSite'))} <span aria-hidden="true" className="o-cw-next" /></span>
            </Link>
          </li>
        ))}
      </ul>
    </>
  );
}

export function RequestPage() {
  const a = useAction();
  const [params] = useSearchParams();
  const projectId = params.get('p');
  return (
    <div className="o-cw-page o-cw-phone" data-bureau="list" data-std="">
      <ControlPanel start={<Breadcrumbs crumbs={a.crumbs} />} />
      <div className="o-content o-cw-phone__body">
        {projectId ? (
          <>
            <Link className="o-link o-cw-switch" to="/a/chantiers/demande">{i18n.t('switchSite', { ns: 'chantiers' })}</Link>
            <RequestForm key={projectId} projectId={projectId} />
          </>
        ) : (
          <SitePicker basePath="/a/chantiers/demande" />
        )}
      </div>
    </div>
  );
}

function RequestForm({ projectId }: { projectId: string }) {
  const label = useLabel();
  const client = useApiClient();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const toast = useToast();
  const granted = usePermissions();
  const items = useItems();
  const sites = useMySites();
  const units = useOp(unitsList, {});
  const [lines, setLines] = useState<RequestLineDraft[]>(() => [newRequestLine()]);
  const [neededOn, setNeededOn] = useState('');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [shown, setShown] = useState(false);
  const page = useRef<HTMLDivElement>(null);
  const sending = useRef(false);
  const [eventKey] = useState(() => `site.request:${crypto.randomUUID()}`);
  const noteId = useId();
  const dateId = useId();
  const errs = requestErrors(lines);
  const set = (key: string, patch: Partial<RequestLineDraft>) => setLines((ls) => ls.map((l) => (l.key === key ? { ...l, ...patch } : l)));
  if (!grants(granted, ['site_requests.draft'])) return <Empty title={label(ck('errors.forbidden'))} />;
  const send = async () => {
    setShown(true);
    if (errs.none || Object.keys(errs.byLine).length > 0) return;
    if (sending.current || badDateIn(page.current)) return;
    sending.current = true;
    setBusy(true);
    setError(null);
    try {
      const content = { projectId, neededOn: neededOn || null, note: note.trim(), lines: requestLinesInput(lines) };
      const first = lines.find((l) => l.text.trim() !== '');
      const sent = await withSiteEvent(eventKey, (clientEventId) =>
        sendOrKeep(client, siteRequestsDraft, { clientEventId, ...content }, {
          kind: 'request',
          title: first?.text.trim() || items.find((i) => i.id === lines[0]?.itemId)?.name || '',
          ...(content.lines.length > 1 ? { amount: `+ ${content.lines.length - 1}` } : {}),
          place: sites.data?.rows.find((s) => s.projectId === projectId)?.name,
          path: `/a/chantiers/demande?p=${projectId}`,
        }),
      );
      if (sent.kept) {
        toast.success(keptText());
        void navigate('/hors-ligne', { replace: true });
        return;
      }
      const { id } = sent.out;
      await queryClient.invalidateQueries();
      toast.success(label(ck('request.sent')));
      // the filled-in request page must not stay behind: Back from the sent request goes where he came from
      void navigate(requestPath(id), { replace: true });
    } catch (e) {
      setError(e);
    } finally {
      sending.current = false;
      setBusy(false);
    }
  };
  return (
    <div className="o-cw-request" ref={page}>
      <ol className="o-cw-lines">
        {lines.map((l, i) => (
          <li key={l.key} className="o-cw-line">
            <span className="o-cw-line__no">{i + 1}</span>
            <label className="o-cw-line__label">
              <span>{label(ck('request.line.what'))}</span>
              <input className="o-field__input o-cw-input" value={l.text} placeholder={label(ck('request.line.whatPlaceholder'))} onChange={(e) => set(l.key, { text: e.target.value })} />
            </label>
            <label className="o-cw-line__label">
              <span>{label(ck('request.line.item'))}</span>
              <select
                className="o-field__input o-cw-input"
                value={l.itemId ?? ''}
                onChange={(e) => {
                  const it = items.find((x) => x.id === e.target.value);
                  set(l.key, { itemId: e.target.value || null, unitId: it?.baseUnitId ?? l.unitId });
                }}
              >
                <option value="">{label(ck('request.line.noItem'))}</option>
                {items.map((it) => (
                  <option key={it.id} value={it.id}>
                    {it.name}
                  </option>
                ))}
              </select>
            </label>
            <div className="o-cw-line__qty">
              <QtyStepper value={l.qty} onChange={(qty) => set(l.key, { qty })} invalid={shown && errs.byLine[l.key] === 'qty'} />
              <select className="o-field__input o-cw-input o-cw-unit" aria-label={label(ck('request.line.unit'))} value={l.unitId ?? ''} onChange={(e) => set(l.key, { unitId: e.target.value || null })}>
                <option value="">{label(ck('request.line.unit'))}</option>
                {(units.data ?? []).map((u) => (
                  <option key={u.id} value={u.id}>
                    {unitLabel(u.code)}
                  </option>
                ))}
              </select>
            </div>
            <PhotoField path={l.photoPath} onChange={(photoPath) => set(l.key, { photoPath })} />
            {lines.length > 1 && (
              <button type="button" className="o-cw-linkbtn" onClick={() => setLines((ls) => ls.filter((x) => x.key !== l.key))}>
                {label(ck('request.line.remove'))}
              </button>
            )}
          </li>
        ))}
      </ol>
      <BigButton icon="ask" labelKey={ck('request.addLine')} onClick={() => setLines((ls) => [...ls, newRequestLine()])} />
      <div className="o-cw-line__label">
        <label htmlFor={dateId}>{label(ck('request.neededOn'))}</label>
        <DateInput id={dateId} value={neededOn || null} onChange={(v) => setNeededOn(v ?? '')} invalid={false} />
      </div>
      <div className="o-cw-line__label">
        <label htmlFor={noteId}>{label(ck('request.note'))}</label>
        <textarea id={noteId} className="o-field__input o-field__textarea o-cw-input" value={note} onChange={(e) => setNote(e.target.value)} />
      </div>
      {shown && errs.none && (
        <p className="o-field__error" role="alert">
          {label(ck('request.empty'))}
        </p>
      )}
      {shown && Object.keys(errs.byLine).length > 0 && (
        <p className="o-field__error" role="alert">
          {label(ck('store.qtyInvalid'))}
        </p>
      )}
      <Refusal error={error} />
      <BigButton icon="send" labelKey={ck('request.send')} onClick={() => void send()} primary disabled={busy} />
    </div>
  );
}

/** A quantity with big − / + buttons (steps of 1; any decimal can be typed). */
function QtyStepper({ value, onChange, invalid }: { value: string; onChange: (v: string) => void; invalid: boolean }) {
  const label = useLabel();
  const n = parseQty(value) ?? 0;
  const step = (d: number) => onChange(String(Math.max(0, Math.round((n + d) * 1000) / 1000)).replace('.', ','));
  return (
    <span className="o-cw-stepper">
      <button type="button" className="o-cw-stepper__btn" aria-label={label(ck('request.line.less'))} onClick={() => step(-1)} disabled={n <= 1}>
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path d="M5 12h14" />
        </svg>
      </button>
      <input className="o-field__input o-cw-stepper__input" inputMode="decimal" aria-label={label(ck('request.line.qty'))} aria-invalid={invalid || undefined} value={value} onChange={(e) => onChange(e.target.value)} />
      <button type="button" className="o-cw-stepper__btn" aria-label={label(ck('request.line.more'))} onClick={() => step(1)}>
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path d="M12 5v14M5 12h14" />
        </svg>
      </button>
    </span>
  );
}

/** Photo optional: the phone's camera; uploaded at once (POST /v1/files kind material), the line keeps file:<id>. */
function PhotoField({ path, onChange }: { path: string | null; onChange: (p: string | null) => void }) {
  const label = useLabel();
  const session = useSession();
  const [busy, setBusy] = useState(false);
  const [refusal, setRefusal] = useState<'too_large' | 'failed' | null>(null);
  const inputId = useId();
  const pick = async (file: File | undefined) => {
    if (!file) return;
    if (file.size > FILE_MAX_BYTES) return setRefusal('too_large');
    const upload = session.transport.upload?.bind(session.transport);
    if (!upload) return setRefusal('failed');
    // the phone makes the id before upload: a retry of the same file never makes a second one
    const fileId = crypto.randomUUID();
    setBusy(true);
    setRefusal(null);
    try {
      await request(() => upload(`/v1/files?id=${fileId}&kind=material`, file), FileUploadAnswer, false);
      onChange(`file:${fileId}`);
    } catch {
      setRefusal('failed');
    } finally {
      setBusy(false);
    }
  };
  const src = photoUrl(path);
  return (
    <div className="o-cw-photo">
      {src ? (
        <>
          <img className="o-cw-thumb" src={src} alt={label(ck('request.line.photo'))} />
          <button type="button" className="o-cw-linkbtn" onClick={() => onChange(null)}>
            {label(ck('request.line.photoRemove'))}
          </button>
        </>
      ) : (
        <label className="o-cw-photo__btn" htmlFor={inputId} aria-busy={busy || undefined}>
          <svg className="o-cw-photo__icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M4 8h3l2-3h6l2 3h3v11H4zM12 10a3.5 3.5 0 1 0 0 7a3.5 3.5 0 0 0 0-7z" />
          </svg>
          {label(busy ? ck('request.line.photoBusy') : ck('request.line.photoAdd'))}
        </label>
      )}
      {!src && <PhoneOnlyHint />}
      <input id={inputId} className="o-cw-photo__input" type="file" accept="image/jpeg,image/png,image/webp" capture="environment" onChange={(e) => void pick(e.target.files?.[0])} />
      {refusal && (
        <p className="o-field__error" role="alert">
          {label(ck(`request.line.photo_${refusal}`))}
        </p>
      )}
    </div>
  );
}
