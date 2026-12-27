// Fabrication › Ordres de fabrication (catalogue fabrication.md F-01 list / kanban, F-02 form, F-04 new form) on the
// production runs: runs.list (every member), runs.get (minutes for every reader; labour and the output value null
// unless the server lets the caller see them: costs.view, + stock_value.view for the value).
// States: a run is born open ("En cours"), then closed ("Fait": the output goes into stock at the materials + labour
// cost) or cancelled ("Annulé", no op makes it from the web). Writes (production.manage, no PIN in the contract):
// Nouveau = runs.create (product, quantity, open project), Clôturer = runs.close (quantity made, the depot),
// Marquer anormal / Lever l'anomalie = runs.set_abnormal. None of them takes a clientEventId: the state stops a
// replayed close (run_not_closable) and the screen never retries a create on its own (a double click is stopped by
// the form; gaps F-00: runs.create + clientEventId). The components tab shows the run's material lines as the
// database has them; they are decided on Consommations à valider. The "Vue d'ensemble" button opens the step
// minutes per step and per employee (F-03).
// W2-E: a run has a store (runs.create locationId: the shop phone takes its materials there, the close puts the
// output there by default); Annuler l'ordre = runs.cancel (with a reason; refused while a line is confirmed);
// Saisir une consommation = usages.add (production.confirm: the office enters a line, confirmed at once); the close
// of a lot-tracked finished item asks the lot number (+ expiry): runs.close outputBatchNumber / outputExpiryDate.
// G11 (0931): a run whose product goes into stock with nothing recorded against it (no confirmed material line, no
// minutes) is refused by the server (run_no_cost) instead of entering stock at 0 DH: the sheet warns before the close
// and the close asks the total cost ("valuer au coût saisi", runs.close declaredCostCentimes); a basis the caller
// can see worth 0 is warned, and the cost may be typed there too.
import { locationLabel } from '../inventaire/location-label';
import {
  employeesFaces,
  locationsList,
  moroccoDay,
  productsGet,
  productsList,
  projectsGet,
  projectsList,
  runsCancel,
  runsClose,
  runsCreate,
  runsGet,
  runsList,
  runsSetAbnormal,
  runsSplit,
  usagesAdd,
  usagesLots,
  type OpOutput,
} from '@erp/contract';
import { useQueryClient } from '@tanstack/react-query';
import { useId, useMemo, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router';
import type { ApiClient } from '../../api/client';
import { ApiFailure } from '../../api/errors';
import { useApiClient, useOp } from '../../api/query';
import { i18n } from '../../i18n';
import { formatMoney } from '../../i18n/format';
import { useLabel } from '../../shell/context';
import { Dialog } from '../../views/dialog/Dialog';
import { PrintSheet } from '../../views/dialog/PrintSheet';
import { DateInput } from '../../views/form/DateInput';
import { Many2One } from '../../views/form/Many2One';
import { parseMoney, parseQty, qtyInput } from '../../views/form/parse';
import type { FieldDef, FormAction, FormDef, Many2OneSource, Option, SmartButton } from '../../views/form/types';
import { defineKanban } from '../../views/kanban/types';
import { defineList, type BadgeTone } from '../../views/list/types';
import { listEmpty } from '../../views/states/FilterEmpty';
import { useToast } from '../../views/states/states';
import type { Status } from '../../mosaid/Shape';
import { itemPickSource, type PickHit } from '../items-pick';
import type { LabelKey } from '../registry';
import { unitLabel } from '../../i18n/seed-label';

const k = (s: string) => `fabrication:runs.${s}` as LabelKey;
export type RunRow = OpOutput<typeof runsList>['rows'][number];
export type RunDetail = NonNullable<OpOutput<typeof runsGet>>;
/** The run as the form shows it: runs.get + the project's name (projects.get; null = no project or not readable). */
export type Run = RunDetail & { projectName: string | null };
const NO_ID = '00000000-0000-4000-8000-000000000000';
const MANAGE = ['production.manage'] as const;
const CONFIRM = ['production.confirm'] as const;

interface Badge {
  tone: BadgeTone;
  s: Status;
  labelKey: LabelKey;
}
export const RUN_STATE: Record<RunRow['status'], Badge> = {
  open: { tone: 'info', s: 'info', labelKey: k('status.open') },
  closed: { tone: 'success', s: 'ok', labelKey: k('status.closed') },
  cancelled: { tone: 'danger', s: 'danger', labelKey: k('status.cancelled') },
};

/** The run's reference: year/number (no printed run number in the database yet, gaps F-00), e.g. "2026/0007". */
export const runRef = (r: { number: number; year: number }) => `${r.year}/${String(r.number).padStart(4, '0')}`;

/** Minutes as people read them: "45 min", "3 h 05", "0 min" (rounded to the minute; the server's figure, never summed here). */
export function minutesText(minutes: number): string {
  // W2-E (FAB-08): a few seconds of work show "< 1 min", not "0 min" next to a labour cost
  if (minutes > 0 && minutes < 0.5) return i18n.t('time.underMinute', { ns: 'fabrication' });
  const m = Math.max(0, Math.round(minutes));
  if (m < 60) return i18n.t('time.minutes', { ns: 'fabrication', count: m });
  return i18n.t('time.hours', { ns: 'fabrication', h: Math.floor(m / 60), m: String(m % 60).padStart(2, '0') });
}

// ---- list / kanban (F-01) ------------------------------------------------------------------------------------

export const ORDRES_LIST = defineList({
  op: runsList,
  key: 'fabrication.ordres.list',
  phoneOrder: ['product', 'reference', 'check', 'qty', 'status'],
  rowId: (r: RunRow) => r.id,
  columns: [
    { id: 'priority', labelKey: k('columns.priority'), widget: 'star', value: () => null, width: 28, stub: true },
    { id: 'reference', labelKey: k('columns.reference'), widget: 'text', value: runRef, sort: 'number', strong: true, width: 114 },
    { id: 'start', labelKey: k('columns.start'), widget: 'date', value: (r) => r.createdAt, sort: 'date', width: 128 },
    { id: 'product', labelKey: k('columns.product'), widget: 'text', value: (r) => r.productName, sort: 'product', grow: true },
    { id: 'activity', labelKey: k('columns.activity'), widget: 'text', value: () => null, width: 121, stub: true },
    // the run's project (runs.list projectName; null = none, or a project the caller may not read)
    { id: 'source', labelKey: k('columns.source'), widget: 'text', value: (r) => r.projectName, width: 118 },
    { id: 'check', labelKey: k('columns.check'), widget: 'badge', badge: r => r.needsCheck ? { tone: 'warning', s: 'warn', labelKey: k('toCheck'), to: `/a/fabrication/consommations?run=${encodeURIComponent(r.id)}` } : null, value: (r) => (r.needsCheck ? i18n.t('runs.toCheck', { ns: 'fabrication' }) : null), width: 164 },
    { id: 'qty', labelKey: k('columns.qty'), widget: 'number', value: (r) => r.quantity, width: 97 },
    { id: 'unit', labelKey: k('columns.unit'), widget: 'text', value: () => null, width: 56, stub: true },
    { id: 'abnormal', labelKey: k('columns.abnormal'), widget: 'text', value: (r) => (r.isAbnormal ? i18n.t('runs.abnormalFlag', { ns: 'fabrication' }) : null), optional: 'hide', width: 90 },
    { id: 'end', labelKey: k('columns.end'), widget: 'date', value: (r) => r.closedAt, optional: 'hide', width: 100 },
    { id: 'status', labelKey: k('columns.status'), widget: 'badge', value: (r) => r.status, badge: (r) => RUN_STATE[r.status], sort: 'status', width: 96 },
  ],
  search: {
    filters: [
      // "À faire" of the reference = not done, not cancelled = our open runs
      { id: 'open', labelKey: k('filters.todo'), group: 1 },
      { id: 'closed', labelKey: 'fabrication:filterSets.closed', group: 1 },
      { id: 'cancelled', labelKey: 'fabrication:filterSets.cancelled', group: 1 },
      { id: 'abnormal', labelKey: k('filters.abnormal'), group: 2 },
      { id: 'needs_check', labelKey: k('filters.needsCheck'), group: 3 },
      { id: 'late', labelKey: k('filters.late'), group: 4, stub: true },
    ],
    groupBys: [
      { id: 'product', labelKey: k('columns.product') },
      { id: 'status', labelKey: k('columns.status') },
      { id: 'availability', labelKey: k('groups.availability'), stub: true },
    ],
    searchFields: [
      { id: 'product', labelKey: k('columns.product') },
      { id: 'number', labelKey: k('columns.reference') },
      // W2-E (FAB-07.4): the project form's "Fabrication" button opens the runs of that project
      { id: 'project', labelKey: k('fields.project') },
    ],
    defaultFilters: ['open'],
    maxGroupBys: 1,
  },
  sortFields: ['date', 'number', 'product', 'status'],
  defaultSort: { field: 'date', dir: 'desc' },
  pageSize: 80,
  selectionActions: [
    { id: 'plan', labelKey: k('actions.plan'), stub: true },
    { id: 'unreserve', labelKey: k('actions.unreserve'), stub: true },
    { id: 'availability', labelKey: k('actions.availability'), stub: true },
    { id: 'cancel', labelKey: k('actions.cancel'), stub: true },
  ],
  actionMenu: [],
  createStub: false,
  createNeeds: MANAGE,
  empty: listEmpty(MANAGE),
});

export const ORDRES_KANBAN = defineKanban({
  list: ORDRES_LIST,
  title: (r) => r.productName,
  subtitle: (r) => [runRef(r), r.createdAt.slice(0, 10).split('-').reverse().join('/')].join(' · '),
  badge: (r) => RUN_STATE[r.status],
  groupLabelKey: (groupBy, key) => (groupBy === 'status' && key && key in RUN_STATE ? RUN_STATE[key as RunRow['status']].labelKey : null),
});

// ---- many2one sources ---------------------------------------------------------------------------------------

/** Active production products (products.list, every member). */
export const productSource: Many2OneSource = {
  useOptions(text) {
    const q = useOp(productsList, {});
    const t = text.trim().toLowerCase();
    const all = (q.data ?? []).filter((p) => p.active);
    const hits = t ? all.filter((p) => p.name.toLowerCase().includes(t)) : all;
    // no product at all (nothing typed): say where to make one, instead of a bare « Aucun résultat »
    const hint = !q.isPending && all.length === 0 ? i18n.t('runs.fields.noProduct', { ns: 'fabrication' }) : null;
    return { options: hits.slice(0, 8).map((p) => ({ value: p.id, label: p.name })), loading: q.isPending, hint };
  },
};

/** Open projects (draft or accepted): a closed project takes no new run (project_closed). */
export const projectSource: Many2OneSource = {
  useOptions(text) {
    const t = text.trim();
    const q = useOp(projectsList, {
      filters: ['open'],
      groupBy: null,
      search: t ? { field: 'name', text: t.slice(0, 100) } : null,
      sort: { field: 'created', dir: 'desc' },
      offset: 0,
      limit: 8,
      tagId: null,
      groupKey: null,
    });
    return { options: (q.data?.rows ?? []).map((p) => ({ value: p.id, label: p.name })), loading: q.isPending };
  },
};

// ---- the form (F-02 / F-04) ---------------------------------------------------------------------------------

export interface RunDraft {
  product: Option | null;
  qty: string;
  project: Option | null;
  /** W2-E: the run's store (location id); null = the default warehouse. */
  location: string | null;
  /** The run's material lines, read only (decided on Consommations à valider). */
  lines: UsageLine[];
}
export interface UsageLine {
  key: string;
  item: string;
  direction: string;
  proposed: string;
  qty: string;
  unit: string;
  status: string;
}

const tf = (key: string, o: Record<string, unknown> = {}) => i18n.t(key as 'app', { ns: 'fabrication', ...o });
const usageLines = (r: Run | null): UsageLine[] =>
  (r?.usages ?? []).map((u) => ({
    key: u.id,
    item: u.itemName,
    direction: tf(`usage.direction.${u.direction}`),
    proposed: qtyInput(u.proposedQtyBase),
    qty: u.qtyBase === null ? '' : qtyInput(u.qtyBase),
    unit: unitLabel(u.unitCode),
    status: tf(`usage.status.${u.status}`),
  }));

export function runDraft(r: Run | null): RunDraft {
  return {
    product: r ? { value: r.productId, label: r.productName } : null,
    qty: r ? qtyInput(r.quantity) : '1',
    project: r?.projectId ? { value: r.projectId, label: r.projectName ?? '' } : null,
    location: r?.locationId ?? null,
    lines: usageLines(r),
  };
}

export function validateRun(d: RunDraft): Record<string, 'required' | 'invalidNumber'> {
  const e: Record<string, 'required' | 'invalidNumber'> = {};
  if (!d.product) e.product = 'required';
  const q = parseQty(d.qty);
  if (d.qty.trim() === '') e.qty = 'required';
  else if (q === null || q <= 0) e.qty = 'invalidNumber';
  return e;
}

/** runs.create: the product, the quantity, the project or null, the store (W2-E; null = the default warehouse). */
export function runCreateInput(d: RunDraft) {
  return { productId: d.product!.value, quantity: parseQty(d.qty)!, projectId: d.project?.value ?? null, locationId: d.location ?? null };
}

/** The stores a run may take its materials from / put its output into: active, not the damaged store, not a site store. */
export const runPlaces = <L extends { active: boolean; kind: string }>(all: readonly L[]) => all.filter((l) => l.active && l.kind !== 'damaged' && l.kind !== 'site');

function useStoreOptions(): Option[] {
  const q = useOp(locationsList, {});
  return runPlaces(q.data ?? []).map((l) => ({ value: l.id, label: locationLabel(l.name, l.isDefault) }));
}

export async function createRun(client: ApiClient, d: RunDraft): Promise<string> {
  return (await client.callOp(runsCreate, runCreateInput(d))).id;
}

/** runs.get + the project's name; a project the caller cannot read leaves the name null (the id stays). */
export function useRun(id: string | null) {
  const q = useOp(runsGet, { runId: id ?? NO_ID }, { enabled: id !== null });
  const projectId = q.data?.projectId ?? null;
  const p = useOp(projectsGet, { projectId: projectId ?? NO_ID }, { enabled: projectId !== null });
  const data: Run | null | undefined = q.data === undefined ? undefined : q.data === null ? null : { ...q.data, projectName: p.data?.name ?? null };
  return { data, isPending: q.isPending, error: q.error, refetch: () => void q.refetch() };
}

/**
 * G11: what an open run that puts its product into stock has recorded against it, as the close will value it.
 * 'none' = no confirmed material line and no minutes: the server refuses the close (run_no_cost) unless a total cost
 * is typed. 'zero' = recorded, and every figure the caller can see is 0 (labour and line values sent): it would enter
 * stock at 0 DH (warned, not refused). 'ok' = anything else, a run that is not open or puts nothing into stock.
 */
export function runCostState(r: Pick<RunDetail, 'status' | 'unitCode' | 'minutes' | 'labourCentimes' | 'usages'>): 'none' | 'zero' | 'ok' {
  if (r.status !== 'open' || r.unitCode === null) return 'ok';
  const lines = r.usages.filter((u) => u.status === 'confirmed');
  if (lines.length === 0 && r.minutes <= 0) return 'none';
  if (r.labourCentimes === 0 && lines.every((u) => u.valueCentimes === 0)) return 'zero';
  return 'ok';
}
const costKey = (s: string) => `fabrication:runCost.${s}` as LabelKey;

/** The line above the sheet: an abnormal run first, else a run with something to check, else a run with no cost (G11). */
export function runBanner(r: Run): { tone: 'warning' | 'danger'; labelKey: LabelKey; text?: string } | null {
  if (r.status === 'cancelled') {
    const why = r.cancelReason ? tf('runs.banner.cancelledWhy', { reason: r.cancelReason }) : tf('runs.banner.cancelled');
    // the time really worked stays in the project's labour (lead decision): said when the server sends the figure
    const kept = r.labourCentimes ? ` ${tf('runs.banner.labourKept', { amount: formatMoney(r.labourCentimes) })}` : '';
    return { tone: 'warning', labelKey: k('banner.cancelled'), text: why + kept };
  }
  if (r.isAbnormal) return { tone: 'danger', labelKey: k('banner.abnormal'), text: r.abnormalReason ? tf('runs.banner.abnormalWhy', { reason: r.abnormalReason }) : tf('runs.banner.abnormal') };
  if (r.needsCheck && r.status === 'open') return { tone: 'warning', labelKey: k('banner.needsCheck') };
  const cost = runCostState(r);
  if (cost !== 'ok') return { tone: 'warning', labelKey: costKey(`banner.${cost}`) };
  return null;
}

const ra = (id: string, extra: Partial<FormAction<Run>> = {}): FormAction<Run> => ({ id, labelKey: k(`actions.${id}`), ...extra });

/**
 * Header buttons by state: En cours = Clôturer · Saisir une consommation (production.confirm) · Anormal / Lever
 * l'anomalie · Annuler l'ordre (production.manage); Fait / Annulé = none.
 */
export function runActions(r: Run | null): FormAction<Run>[] {
  // The single create action confirms the new run. Labels are printed from a saved order.
  if (!r) return [ra('confirm', { primary: true, stub: true })];
  if (r.status !== 'open') return [];
  return [
    ra('close', { primary: true, needs: MANAGE, dialog: CloseRunDialog }),
    ra('addUsage', { needs: CONFIRM, dialog: AddUsageDialog }),
    r.isAbnormal ? ra('clearAbnormal', { needs: MANAGE, dialog: AbnormalDialog }) : ra('markAbnormal', { needs: MANAGE, dialog: AbnormalDialog }),
    ra('cancelRun', { needs: MANAGE, dialog: CancelRunDialog }),
  ];
}

function OrderLabel({ rec, onClose }: { rec: Run; onClose: () => void }) {
  const label = useLabel();
  const made = rec.status === 'closed' && rec.outputQty !== null;
  return (
    <PrintSheet title={label(k('printTitle'))} print={label(k('print'))} close={label(k('dialog.back'))} onClose={onClose}>
      <dl>
        <dt>{label(k('titleLabel'))}</dt><dd><bdi dir="ltr">{runRef(rec)}</bdi></dd>
        <dt>{label(k('columns.status'))}</dt><dd>{label(RUN_STATE[rec.status].labelKey)}</dd>
        <dt>{label(k('fields.product'))}</dt><dd><bdi>{rec.productName}</bdi></dd>
        <dt>{label(k(made ? 'fields.produced' : 'planned'))}</dt>
        <dd><bdi dir="ltr">{qtyInput(made ? rec.outputQty! : rec.quantity)} {unitLabel(rec.unitCode ?? '', made ? rec.outputQty : rec.quantity)}</bdi></dd>
      </dl>
    </PrintSheet>
  );
}

/** The project a run is made for opens in Projet (L10). */
export const runProjectPath = (projectId: string) => `/a/projet/projets/${encodeURIComponent(projectId)}`;

export function runSmartButtons(r: Run): SmartButton[] {
  return [
    { id: 'overview', labelKey: k('smart.overview'), count: null, icon: 'document', fit: true, to: `/a/fabrication/vue-ensemble?run=${encodeURIComponent(r.id)}` },
    // only a project the caller may read (projects.get gave its name)
    ...(r.projectId && r.projectName !== null ? [{ id: 'project', labelKey: k('smart.project'), count: null, icon: 'document' as const, fit: true, to: runProjectPath(r.projectId) }] : []),
  ];
}

type RF = FieldDef<RunDraft, Run>;
const isSaved = (r: Run | null) => r !== null;
const ro = () => true;

export const ORDRE_FORM: FormDef<Run, RunDraft, UsageLine> = {
  key: 'fabrication.run.form',
  editNeeds: MANAGE,
  useRecord: useRun,
  recordId: (r) => r.id,
  chatter: (r) => ({ recordType: 'production_run', recordId: r.id }),
  titleLabelKey: k('titleLabel'),
  titleStar: true,
  title: (r) => (r ? runRef(r) : null),
  toDraft: runDraft,
  duplicate: (r, base) => ({ ...base, product: { value: r.productId, label: r.productName }, qty: qtyInput(r.quantity), location: r.locationId }),
  validate: (d) => validateRun(d),
  createLabelKey: k('actions.saveAndConfirm'),
  save: (client, d) => createRun(client, d),
  saveErrorKeys: {
    not_found: k('errors.productGone'),
    project_closed: k('errors.projectClosed'),
    invalid_event: k('errors.invalidQty'),
  },
  savedKey: () => k('created'),
  canEdit: (r) => r === null,
  status: (r) => r?.status ?? 'draft',
  steps: [
    { id: 'draft', labelKey: k('status.draft') },
    { id: 'open', labelKey: k('status.open') },
    { id: 'closed', labelKey: k('status.closed') },
  ],
  extraSteps: [{ id: 'cancelled', labelKey: k('status.cancelled') }],
  banner: (r) => runBanner(r),
  notice: SplitLinks,
  sheetBadge: (r) => (r.status === 'closed' && r.costDeclared ? { labelKey: costKey('declaredBadge'), tone: 'warning' } : null),
  smartButtons: runSmartButtons,
  actions: (r) => runActions(r),
  gear: (r) => r ? [
    ...(r.status !== 'cancelled' ? [ra('printLabels', { dialog: OrderLabel })] : []),
    ra('duplicate', { needs: MANAGE, opens: 'duplicate' }),
    ...(r.canReplan && r.status === 'open' ? [
      ...(Number(r.quantity) > 0.001 ? [ra('split', { needs: MANAGE, dialog: SplitRunDialog })] : []),
      ra('delete', { needs: MANAGE, destructive: true, dialog: RemoveRunDialog }),
    ] : []),
  ] : [],
  left: [
    {
      id: 'product',
      labelKey: k('fields.product'),
      widget: 'many2one',
      required: true,
      placeholderKey: k('fields.productPlaceholder'),
      source: productSource,
      get: (d, r) => (r ? { value: r.productId, label: r.productName } : d.product),
      set: (d, v) => ({ ...d, product: (v as Option | null) ?? null }),
      readOnly: isSaved,
    } satisfies RF,
    {
      id: 'qty',
      labelKey: k('fields.qty'),
      widget: 'char',
      required: true,
      get: (d, r) => (r ? qtyInput(r.quantity) : d.qty),
      set: (d, v) => ({ ...d, qty: String(v ?? '') }),
      // on the saved run only: next to the input it wraps in the narrow column
      suffix: (_d, r) => (r ? tf('runs.fields.toMake') : null),
      readOnly: isSaved,
    } satisfies RF,
    { id: 'produced', labelKey: k('fields.produced'), widget: 'char', get: (_d, r) => (r?.outputQty ? qtyInput(r.outputQty) : null), readOnly: ro, hidden: (r) => r?.outputQty == null } satisfies RF,
    { id: 'bom', labelKey: k('fields.bom'), widget: 'char', get: () => null, stub: true } satisfies RF,
  ],
  right: [
    {
      id: 'project',
      labelKey: k('fields.project'),
      widget: 'many2one',
      opens: 'project',
      source: projectSource,
      get: (d, r) => (r ? (r.projectId ? { value: r.projectId, label: r.projectName ?? '' } : null) : d.project),
      set: (d, v) => ({ ...d, project: (v as Option | null) ?? null }),
      readOnly: isSaved,
      hidden: (r) => r !== null && r.projectId === null,
    } satisfies RF,
    // W2-E: the run's store (new run: chosen; saved run: its name, or the default warehouse)
    {
      id: 'store',
      labelKey: k('fields.store'),
      widget: 'selection',
      get: (d) => d.location,
      set: (d, v) => ({ ...d, location: typeof v === 'string' && v ? v : null }),
      useOptions: () => useStoreOptions(),
      hintStyle: 'note',
      hintAlways: true, useHint: () => tf('runs.fields.storeHint'),
      hidden: (r) => r !== null,
    } satisfies RF,
    { id: 'storeName', labelKey: k('fields.store'), widget: 'char', get: (_d, r) => (r ? (locationLabel(r.locationName) ?? tf('runs.fields.storeDefault')) : null), readOnly: ro, hidden: (r) => r === null } satisfies RF,
    { id: 'start', labelKey: k('fields.start'), widget: 'date', get: (_d, r) => r?.createdAt.slice(0, 10) ?? null, readOnly: ro, hidden: (r) => r === null } satisfies RF,
    { id: 'end', labelKey: k('fields.end'), widget: 'date', get: (_d, r) => r?.closedAt?.slice(0, 10) ?? null, readOnly: ro, hidden: (r) => !r?.closedAt } satisfies RF,
    { id: 'minutes', labelKey: k('fields.minutes'), widget: 'char', get: (_d, r) => (r ? minutesText(r.minutes) : null), readOnly: ro, hidden: (r) => r === null } satisfies RF,
    // labour only with costs.view (ruling: earlier verdict); null from the server = not drawn, never 0
    { id: 'labour', labelKey: k('fields.labour'), widget: 'money', needs: ['costs.view'], get: (_d, r) => r?.labourCentimes ?? null, readOnly: ro, hidden: (r) => r?.labourCentimes == null } satisfies RF,
    { id: 'value', labelKey: k('fields.value'), widget: 'money', needs: ['costs.view', 'stock_value.view'], get: (_d, r) => r?.outputValueCentimes ?? null, readOnly: ro, hidden: (r) => r?.outputValueCentimes == null } satisfies RF,
    { id: 'responsible', labelKey: k('fields.responsible'), widget: 'char', get: () => null, stub: true } satisfies RF,
    { id: 'delivery', labelKey: k('fields.delivery'), widget: 'date', get: () => null, stub: true } satisfies RF,
  ],
  tabs: [
    { id: 'components', labelKey: k('tabs.components'), when: isSaved },
    { id: 'misc', labelKey: k('tabs.misc'), stub: true, when: isSaved },
  ],
  lines: {
    get: (d) => d.lines,
    set: (d, lines) => ({ ...d, lines }),
    key: (l) => l.key,
    newLine: () => ({ key: '', item: '', direction: '', proposed: '', qty: '', unit: '', status: '' }),
    stubLinks: [],
    columns: [
      { id: 'item', labelKey: k('lines.item'), widget: 'char', get: (l) => l.item },
      { id: 'direction', labelKey: k('lines.direction'), widget: 'char', width: 110, get: (l) => l.direction },
      { id: 'proposed', labelKey: k('lines.proposed'), widget: 'number', width: 110, get: (l) => l.proposed },
      { id: 'qty', labelKey: k('lines.qty'), widget: 'number', width: 110, get: (l) => l.qty },
      { id: 'unit', labelKey: k('lines.unit'), widget: 'char', width: 80, get: (l) => l.unit },
      { id: 'status', labelKey: k('lines.status'), widget: 'char', width: 120, get: (l) => l.status },
    ],
  },
};

// ---- Clôturer / Anormal (dialogs) -----------------------------------------------------------------------------

/** Refusals of the run writes said in plain words (fabrication:errors.*); anything else: the generic sentence. */
export const RUN_CODES = [
  'network',
  'forbidden',
  'not_found',
  'run_not_closable',
  'invalid_quantity',
  'batch_required',
  'invalid_movement',
  'project_closed',
  'already_decided',
  'invalid_event',
  'expired_only',
  'insufficient_stock',
  // W2-E: a run closed meanwhile (reversal, office entry), cancel refusals, a lot number with another expiry
  'run_closed',
  'invalid_transition',
  'run_has_usage',
  'batch_expiry_conflict',
  // G11 (0931): a close with nothing recorded against the run and no typed cost
  'run_no_cost',
] as const;
export type RunCode = (typeof RUN_CODES)[number] | 'other';

export function runCode(e: unknown): RunCode {
  if (!(e instanceof ApiFailure)) return 'other';
  if (e.code === 'network' || e.status >= 500) return 'network';
  if (e.status === 403) return 'forbidden';
  return (RUN_CODES as readonly string[]).includes(e.code) ? (e.code as RunCode) : 'other';
}
export const runRefusalText = (e: unknown) => {
  const c = runCode(e);
  // G11: its sentence lives with the other run-cost keys (added at the end of the fabrication files)
  return c === 'run_no_cost' ? tf('runCost.errors.run_no_cost') : tf(`errors.${c}`);
};
/** A material line's decision refused: a stock move that cannot happen says so (not the run-close sentence). */
export const usageRefusalText = (e: unknown) => (runCode(e) === 'invalid_movement' ? tf('usages.errors.invalid_movement') : runRefusalText(e));

/**
 * runs.close input: the quantity made and the depot only when the product goes into stock (else nothing moves);
 * a lot-tracked finished item also gets its lot number (+ expiry, W2-E); a typed total cost in centimes (G11) only
 * when one was typed.
 */
export function closeInput(
  runId: string,
  goesToStock: boolean,
  qty: string,
  locationId: string | null,
  lot: { number: string; expiry: string } | null = null,
  declaredCostCentimes: number | null = null,
) {
  if (!goesToStock) return { runId };
  const out: { runId: string; outputQty: number | null; outputLocationId: string | null; outputBatchNumber?: string; outputExpiryDate?: string | null; declaredCostCentimes?: number } = {
    runId,
    outputQty: parseQty(qty),
    outputLocationId: locationId,
  };
  if (lot) {
    out.outputBatchNumber = lot.number.trim();
    out.outputExpiryDate = lot.expiry || null;
  }
  if (declaredCostCentimes !== null) out.declaredCostCentimes = declaredCostCentimes;
  return out;
}

/** A finished-goods lot whose expiry is already past (Casablanca day): warned, not refused. */
export function expiryPast(expiry: string, today: string = moroccoDay()): boolean {
  return expiry !== '' && expiry < today;
}

export function CloseRunDialog({ rec, onClose }: { rec: Run; onClose: () => void }) {
  const label = useLabel();
  const client = useApiClient();
  const queryClient = useQueryClient();
  const toast = useToast();
  const qtyId = useId();
  const locId = useId();
  const lotId = useId();
  const expiryId = useId();
  const costId = useId();
  const product = useOp(productsGet, { productId: rec.productId });
  const locations = useOp(locationsList, {});
  const places = runPlaces(locations.data ?? []);
  const [qty, setQty] = useState(() => qtyInput(rec.quantity));
  const [place, setPlace] = useState<string | null>(null);
  const [lot, setLot] = useState(() => `OF-${rec.year}-${String(rec.number).padStart(4, '0')}`);
  const [expiry, setExpiry] = useState('');
  const [costText, setCostText] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const stockItem = product.data?.stockItem ?? null;
  const tracksLots = stockItem?.tracksBatches === true;
  // G11: nothing recorded -> the total cost is required; recorded but worth 0 -> it may be typed
  const cost = stockItem ? runCostState(rec) : 'ok';
  // the run's store first (W2-E), else the default warehouse
  const chosen = place ?? places.find((l) => l.id === rec.locationId)?.id ?? places.find((l) => l.isDefault)?.id ?? places[0]?.id ?? null;
  const loading = product.isPending || locations.isPending;

  async function submit() {
    if (busy || loading) return;
    if (stockItem) {
      const q = parseQty(qty);
      if (q === null || q <= 0) return setMessage(label(k('close.qtyInvalid')));
      if (tracksLots && !lot.trim()) return setMessage(label(k('close.lotRequired')));
    }
    let declared: number | null = null;
    if (cost === 'none' || (cost === 'zero' && costText.trim() !== '')) {
      declared = parseMoney(costText);
      if (declared === null || declared <= 0) return setMessage(label(costKey('close.costInvalid')));
    }
    setBusy(true);
    setMessage(null);
    try {
      await client.callOp(runsClose, closeInput(rec.id, stockItem !== null, qty, chosen, tracksLots ? { number: lot, expiry } : null, declared));
      await queryClient.invalidateQueries();
      toast.success(label(k('close.done')));
      onClose();
    } catch (e) {
      setMessage(runRefusalText(e));
      // the run may have changed meanwhile (closed by someone else, a step still running; G11: a line reversed or
      // added, so the cost is now missing or no longer typed by hand): read it again
      const code = runCode(e);
      if (code === 'run_not_closable' || code === 'run_no_cost' || (declared !== null && code === 'invalid_event')) await queryClient.invalidateQueries();
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog
      title={label(k('close.title'))}
      onClose={onClose}
      buttons={[
        { label: label(k('close.confirm')), primary: true, disabled: busy || loading, onClick: () => void submit() },
        { label: label(k('dialog.back')), onClick: onClose },
      ]}
    >
      <p className="o-fab-dialog__text">{label(stockItem || loading ? k('close.body') : k('close.bodyNoStock'))}</p>
      {stockItem && (
        <div className="o-fab-dialog__fields">
          <label className="o-fab-dialog__label" htmlFor={qtyId}>
            {label(k('close.qty'))}
          </label>
          <input id={qtyId} className="o-field__input" inputMode="decimal" value={qty} onChange={(e) => setQty(e.target.value)} />
          <label className="o-fab-dialog__label" htmlFor={locId}>
            {label(k('close.location'))}
          </label>
          <select id={locId} className="o-field__input" value={chosen ?? ''} onChange={(e) => setPlace(e.target.value || null)}>
            {places.map((l) => (
              <option key={l.id} value={l.id}>
                {locationLabel(l.name, l.isDefault)}
              </option>
            ))}
          </select>
          {tracksLots && (
            <>
              <label className="o-fab-dialog__label" htmlFor={lotId}>
                {label(k('close.lot'))}
              </label>
              <input id={lotId} className="o-field__input" maxLength={60} dir="ltr" value={lot} onChange={(e) => setLot(e.target.value)} />
              <label className="o-fab-dialog__label" htmlFor={expiryId}>
                {label(k('close.expiry'))}
              </label>
              <DateInput id={expiryId} value={expiry || null} formatHint onChange={(iso) => setExpiry(iso ?? '')} />
              {expiryPast(expiry) && (
                <p className="o-fab-dialog__hint" data-tone="warning" role="status">
                  {label(k('close.expiryPast'))}
                </p>
              )}
              <p className="o-fab-dialog__hint">{label(k('close.lotHint'))}</p>
            </>
          )}
          <p className="o-fab-dialog__hint">{tf('runs.close.item', { item: `${stockItem.code} ${stockItem.name}` })}</p>
          {cost !== 'ok' && (
            <>
              <p className="o-fab-dialog__hint" data-tone="warning" role="status">
                {label(costKey(`close.${cost}`))}
              </p>
              <label className="o-fab-dialog__label" htmlFor={costId}>
                {label(costKey(cost === 'none' ? 'close.cost' : 'close.costOptional'))}
              </label>
              <input id={costId} className="o-field__input" inputMode="decimal" dir="ltr" value={costText} onChange={(e) => setCostText(e.target.value)} />
              <p className="o-fab-dialog__hint">{label(costKey('close.costHint'))}</p>
            </>
          )}
        </div>
      )}
      {message && (
        <p className="o-fab-dialog__error" role="alert">
          {message}
        </p>
      )}
    </Dialog>
  );
}

export function AbnormalDialog({ rec, onClose }: { rec: Run; onClose: () => void }) {
  const label = useLabel();
  const client = useApiClient();
  const queryClient = useQueryClient();
  const toast = useToast();
  const fid = useId();
  const marking = !rec.isAbnormal;
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  async function submit() {
    if (busy) return;
    setBusy(true);
    setMessage(null);
    try {
      await client.callOp(runsSetAbnormal, { runId: rec.id, abnormal: marking, reason: marking ? reason.trim() || null : null });
      await queryClient.invalidateQueries();
      toast.success(label(marking ? k('abnormal.marked') : k('abnormal.cleared')));
      onClose();
    } catch (e) {
      setMessage(runRefusalText(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog
      title={label(marking ? k('abnormal.markTitle') : k('abnormal.clearTitle'))}
      onClose={onClose}
      buttons={[
        { label: label(marking ? k('actions.markAbnormal') : k('actions.clearAbnormal')), primary: true, disabled: busy, onClick: () => void submit() },
        { label: label(k('dialog.back')), onClick: onClose },
      ]}
    >
      <p className="o-fab-dialog__text">{label(marking ? k('abnormal.markBody') : k('abnormal.clearBody'))}</p>
      {marking && (
        <div className="o-fab-dialog__fields">
          <label className="o-fab-dialog__label" htmlFor={fid}>
            {label(k('abnormal.reason'))}
          </label>
          <textarea id={fid} className="o-field__input o-field__textarea" maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} />
        </div>
      )}
      {message && (
        <p className="o-fab-dialog__error" role="alert">
          {message}
        </p>
      )}
    </Dialog>
  );
}

// ---- Annuler l'ordre (W2-E) -------------------------------------------------------------------------------------

function SplitLinks({ rec }: { rec: Run }) {
  const label = useLabel();
  if (!rec.splitFromId && !rec.splitChildren?.length) return null;
  return (
    <div className="o-fab-split-links">
      {rec.splitFromId && (
        <>
          <Link to={`/a/fabrication/ordres/${rec.splitFromId}`}>{label(k('split.source'))}</Link>
          <bdi>{rec.splitReason}</bdi>
        </>
      )}
      {rec.splitChildren?.map((row) => (
        <Link key={row.id} to={`/a/fabrication/ordres/${row.id}`}>
          {tf('runs.split.child', { ref: runRef(row), qty: qtyInput(row.quantity), status: label(RUN_STATE[row.status].labelKey) })}
        </Link>
      ))}
    </div>
  );
}

/** Only complete thousandths can be assigned to either order. */
export function splitQuantities(total: string, text: string) {
  const qty = parseQty(text);
  if (qty === null || qty <= 0 || qty >= Number(total) || /[.,]\d{4}/.test(text.trim())) return null;
  const rest = Math.round(Number(total) * 1000) - Math.round(qty * 1000);
  if (rest <= 0 || Math.round(qty * 1000) / 1000 !== qty) return null;
  return { qty, remaining: qtyInput((rest / 1000).toFixed(3)) };
}

function SplitRunDialog({ rec, onClose }: { rec: Run; onClose: () => void }) {
  const label = useLabel();
  const client = useApiClient();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const fid = useId();
  const [qty, setQty] = useState('');
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const last = useRef<{ key: string; id: string } | null>(null);
  const parts = splitQuantities(rec.quantity, qty);
  async function submit() {
    if (busy || !parts || !reason.trim()) return;
    const key = JSON.stringify([rec.id, rec.quantity, parts.qty, reason.trim()]);
    if (last.current?.key !== key) last.current = { key, id: crypto.randomUUID() };
    setBusy(true);
    setMessage(null);
    try {
      const { id } = await client.callOp(runsSplit, {
        clientEventId: last.current.id, runId: rec.id, expectedQuantity: Number(rec.quantity), quantity: parts.qty, reason: reason.trim(),
      });
      await queryClient.invalidateQueries();
      onClose();
      navigate(`/a/fabrication/ordres/${id}`);
    } catch (e) {
      if (runCode(e) === 'invalid_transition') {
        setMessage(label(k('split.changed')));
        await queryClient.invalidateQueries();
      } else setMessage(runRefusalText(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <Dialog title={label(k('actions.split'))} onClose={onClose} buttons={[
      { label: label(k('actions.split')), primary: true, disabled: busy || !parts || !reason.trim(), onClick: () => void submit() },
      { label: label(k('dialog.back')), onClick: onClose },
    ]}>
      <p className="o-fab-dialog__text">{tf('runs.split.intro', { ref: runRef(rec), qty: qtyInput(rec.quantity) })}</p>
      <div className="o-fab-dialog__fields o-fab-replan">
        <label className="o-fab-dialog__label" htmlFor={fid}>{label(k('split.qty'))}</label>
        <input id={fid} className="o-field__input" inputMode="decimal" dir="ltr" disabled={busy} value={qty} onChange={(e) => setQty(e.target.value)} />
        <p className="o-fab-dialog__hint" aria-live="polite">{parts ? tf('runs.split.remaining', { qty: parts.remaining }) : label(k('split.range'))}</p>
        <label className="o-fab-dialog__label" htmlFor={fid + '-why'}>{label(k('cancel.reason'))}</label>
        <textarea id={fid + '-why'} className="o-field__input o-field__textarea" maxLength={500} disabled={busy} value={reason} onChange={(e) => setReason(e.target.value)} />
      </div>
      {message && <p className="o-fab-dialog__error" role="alert">{message}</p>}
    </Dialog>
  );
}

function RemoveRunDialog(props: { rec: Run; onClose: () => void }) {
  return <CancelRunDialog {...props} remove />;
}

export function CancelRunDialog({ rec, onClose, remove }: { rec: Run; onClose: () => void; remove?: boolean }) {
  const label = useLabel();
  const client = useApiClient();
  const queryClient = useQueryClient();
  const toast = useToast();
  const fid = useId();
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  async function submit() {
    if (!reason.trim()) return setMessage(label(k('cancel.reasonRequired')));
    if (busy) return;
    setBusy(true);
    setMessage(null);
    try {
      await client.callOp(runsCancel, { runId: rec.id, reason: reason.trim(), ...(remove ? { untouchedQuantity: Number(rec.quantity) } : {}) });
      await queryClient.invalidateQueries();
      toast.success(label(k('cancel.done')));
      onClose();
    } catch (e) {
      setMessage(remove && runCode(e) === 'invalid_transition' ? label(k('split.changed')) : runRefusalText(e));
      if (runCode(e) === 'invalid_transition') await queryClient.invalidateQueries();
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog
      title={label(k(remove ? 'actions.delete' : 'cancel.title'))}
      onClose={onClose}
      buttons={[
        { label: label(k(remove ? 'actions.delete' : 'cancel.confirm')), destructive: true, disabled: busy, onClick: () => void submit() },
        { label: label(k('dialog.back')), onClick: onClose },
      ]}
    >
      <p className="o-fab-dialog__text">{remove ? tf('runs.split.remove', { ref: runRef(rec) }) : label(k('cancel.body'))}</p>
      <div className="o-fab-dialog__fields o-fab-replan">
        <label className="o-fab-dialog__label" htmlFor={fid}>
          {label(k('cancel.reason'))}
        </label>
        <textarea id={fid} className="o-field__input o-field__textarea" maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} />
      </div>
      {message && (
        <p className="o-fab-dialog__error" role="alert">
          {message}
        </p>
      )}
    </Dialog>
  );
}

// ---- the lot of a material line (W2-E) --------------------------------------------------------------------------

/** One lot as the picker shows it: the quantity this run still has out, else the stock on hand; then its expiry. */
export function lotLabel(l: { batchNumber: string; expiryDate: string | null; outQtyBase: string; stockQtyBase: string }): string {
  const parts = [l.batchNumber];
  if (Number(l.outQtyBase) > 0) parts.push(tf('usages.lotOutShort', { qty: qtyInput(l.outQtyBase) }));
  else if (Number(l.stockQtyBase) > 0) parts.push(tf('usages.lotStock', { qty: qtyInput(l.stockQtyBase) }));
  if (l.expiryDate) parts.push(tf('usages.lotExpiryShort', { date: l.expiryDate.split('-').reverse().join('/') }));
  return parts.join(' · ');
}

/**
 * The lot picker of a lot-tracked material line (usages.lots: the run's lots first). value '' = automatic (a used line:
 * FEFO; a returned line: the lot the run took it from); `required` leaves the automatic choice out.
 */
export function LotSelect({
  id,
  runId,
  itemId,
  direction,
  value,
  required,
  stored = null,
  onChange,
}: {
  id: string;
  runId: string;
  itemId: string;
  direction: 'used' | 'returned';
  value: string;
  required: boolean;
  /** The lot already on the line (preselected by the caller); said under the picker. */
  stored?: string | null;
  onChange: (v: string) => void;
}) {
  const label = useLabel();
  const lots = useOp(usagesLots, { runId, itemId });
  const rows = lots.data ?? [];
  const storedLot = stored ? rows.find((l) => l.batchId === stored) : undefined;
  return (
    <>
      <label className="o-fab-dialog__label" htmlFor={id}>
        {label('fabrication:usages.lot')}
      </label>
      <select id={id} className="o-field__input" value={value} disabled={lots.isPending} aria-required={required || undefined} onChange={(e) => onChange(e.target.value)}>
        <option value="">{required ? label('fabrication:usages.lotPick') : label(direction === 'used' ? 'fabrication:usages.lotAuto' : 'fabrication:usages.lotAutoReturn')}</option>
        {rows.map((l) => (
          <option key={l.batchId} value={l.batchId}>
            {lotLabel(l)}
          </option>
        ))}
      </select>
      {!lots.isPending && rows.length === 0 && <p className="o-fab-dialog__hint">{label('fabrication:usages.lotEmpty')}</p>}
      {storedLot && <p className="o-fab-dialog__hint">{tf('usages.lotStored', { lot: storedLot.batchNumber })}</p>}
    </>
  );
}

// ---- Saisir une consommation (W2-E, usages.add) -----------------------------------------------------------------

/** An item as the pickers write it: its code, then its name. */
const itemText = (i: { code: string; name: string }) => [i.code, i.name].join(' ');

export function AddUsageDialog({ rec, onClose }: { rec: Run; onClose: () => void }) {
  const label = useLabel();
  const client = useApiClient();
  const queryClient = useQueryClient();
  const toast = useToast();
  const itemId = useId();
  const qtyId = useId();
  const empId = useId();
  const lotId = useId();
  const faces = useOp(employeesFaces, {});
  const picker = useMemo(() => {
    const hitsById = new Map<string, PickHit>();
    const source = itemPickSource({
      option: (h) => ({ value: h.id, label: itemText(h) }),
      onHits: (hits) => {
        for (const h of hits) hitsById.set(h.id, h);
      },
    });
    return { hitsById, source };
  }, []);
  // a lost answer sent again is the same line (usages.add replay); any change of a field makes a new id (the
  // server refuses the same id with other content)
  const [eventId, setEventId] = useState(() => crypto.randomUUID());
  const [itemOpt, setItemOpt] = useState<Option | null>(null);
  const [chosen, setChosen] = useState<PickHit | null>(null);
  const [qty, setQtyRaw] = useState('');
  const [direction, setDirectionRaw] = useState<'used' | 'returned'>('used');
  // null = untouched (defaults to the signed-in user's employee row when present)
  const [employeeChoice, setEmployeeChoice] = useState<string | null>(null);
  const [lot, setLotRaw] = useState('');
  const changed =
    <T,>(set: (v: T) => void) =>
    (v: T) => {
      set(v);
      setEventId(crypto.randomUUID());
    };
  const setQty = changed(setQtyRaw);
  const setDirection = changed(setDirectionRaw);
  const setEmployee = (v: string) => {
    setMissingSelfError(false);
    setEmployeeChoice(v);
    setEventId(crypto.randomUUID());
  };
  const setLot = changed(setLotRaw);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [missingSelfError, setMissingSelfError] = useState(false);
  const selfEmployee = (faces.data ?? []).find((f) => f.isSelf) ?? null;
  const noSelfEmployee = faces.isSuccess && !selfEmployee;
  const employee = employeeChoice ?? selfEmployee?.id ?? '';
  const unit = unitLabel(chosen?.packaging.baseUnitCode ?? '');

  async function submit() {
    const q = parseQty(qty);
    if (!chosen || q === null || q <= 0) {
      setMissingSelfError(false);
      return setMessage(label(k('addUsage.required')));
    }
    if (!employee) {
      if (noSelfEmployee) {
        setMessage(null);
        return setMissingSelfError(true);
      }
      setMissingSelfError(false);
      return setMessage(label(k('addUsage.required')));
    }
    if (busy) return;
    setBusy(true);
    setMessage(null);
    setMissingSelfError(false);
    try {
      const out = await client.callOp(usagesAdd, {
        clientEventId: eventId,
        runId: rec.id,
        itemId: chosen.id,
        unitId: chosen.baseUnitId,
        qty: q,
        direction,
        employeeId: employee,
        batchId: chosen.tracksBatches && lot ? lot : null,
      });
      await queryClient.invalidateQueries();
      if (out.status === 'confirmed') toast.success(label(k('addUsage.done')));
      else toast.warning(label(k('addUsage.sentToCheck')));
      onClose();
    } catch (e) {
      setMessage(usageRefusalText(e));
      if (runCode(e) === 'run_closed') await queryClient.invalidateQueries();
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog
      title={label(k('addUsage.title'))}
      onClose={onClose}
      buttons={[
        { label: label(k('addUsage.confirm')), primary: true, disabled: busy, onClick: () => void submit() },
        { label: label(k('dialog.back')), onClick: onClose },
      ]}
    >
      <p className="o-fab-dialog__text">{label(k('addUsage.body'))}</p>
      <div className="o-fab-dialog__fields">
        <label className="o-fab-dialog__label" htmlFor={itemId}>
          {label(k('addUsage.item'))}
        </label>
        <Many2One
          id={itemId}
          value={itemOpt}
          onChange={(o) => {
            setItemOpt(o);
            setChosen(o ? (picker.hitsById.get(o.value) ?? null) : null);
            setLot('');
            setEventId(crypto.randomUUID());
          }}
          source={picker.source}
          placeholder={label(k('addUsage.itemPick'))}
          required
        />
        <label className="o-fab-dialog__label" htmlFor={qtyId}>
          {unit ? `${label(k('addUsage.qty'))} (${unit})` : label(k('addUsage.qty'))}
        </label>
        <input id={qtyId} className="o-field__input" inputMode="decimal" value={qty} onChange={(e) => setQty(e.target.value)} />
        <fieldset className="o-fab-dialog__choice">
          <legend className="o-fab-dialog__label">{label(k('addUsage.direction'))}</legend>
          {(['used', 'returned'] as const).map((d) => (
            <label key={d} className="o-radio">
              <input
                type="radio"
                name={`${qtyId}-direction`}
                value={d}
                checked={direction === d}
                onChange={() => {
                  setDirection(d);
                  setLot('');
                }}
              />
              {tf(`usage.direction.${d}`)}
            </label>
          ))}
        </fieldset>
        <label className="o-fab-dialog__label" htmlFor={empId}>
          {label(k('addUsage.employee'))}
        </label>
        <select id={empId} className="o-field__input" value={employee} onChange={(e) => setEmployee(e.target.value)}>
          <option value="">{label(k('addUsage.employeePick'))}</option>
          {(faces.data ?? []).map((f) => (
            <option key={f.id} value={f.id}>
              {f.displayName}
            </option>
          ))}
        </select>
        {noSelfEmployee && !employee && !missingSelfError && (
          <p className="o-fab-dialog__hint">
            <span>{label(k('addUsage.noSelfEmployee'))}</span>
            <Link className="o-btn o-btn--link" to="/a/employes/employes" onClick={onClose}>
              {label(k('addUsage.openEmployees'))}
            </Link>
          </p>
        )}
        {chosen?.tracksBatches && <LotSelect id={lotId} runId={rec.id} itemId={chosen.id} direction={direction} value={lot} required={false} onChange={setLot} />}
      </div>
      {missingSelfError && (
        <p className="o-fab-dialog__error" role="alert">
          <span>{label(k('addUsage.noSelfEmployee'))}</span>
          <Link className="o-btn o-btn--link" to="/a/employes/employes" onClick={onClose}>
            {label(k('addUsage.openEmployees'))}
          </Link>
        </p>
      )}
      {message && (
        <p className="o-fab-dialog__error" role="alert">
          {message}
        </p>
      )}
    </Dialog>
  );
}
