// Employés › Employés (catalogue employes.md E-01 kanban, E-02 list, E-10 form): the workers of workers.list
// (employees.view: the whole small set, cut in the page) and workers.save (employees.edit; the pay keys with
// wages.edit). The face is the worker's own photo file (file route, the server's rules); the ID card photo is
// never shown. Kanban (default) and list; Activité / Graphique / Pivot / Hiérarchie are not built (gaps E-00).
// "Nouveau" opens the new-employee page (name required; the face is optional: the silhouette otherwise, 0198).
// Catalogues first (i18n/index.ts): the text these screens read loads with them.
import '../../i18n/ns/employes';
import '../../i18n/ns/views';
import { meCompany, workersList, workersSave } from '@erp/contract';
import { useMemo } from 'react';
import { useOp } from '../../api/query';
import { i18n } from '../../i18n';
import { usePermissions } from '../../shell/context';
import type { FieldDef, FormAction, FormDef, Option } from '../../views/form/types';
import { defineKanban } from '../../views/kanban/types';
import { defineLocalList, type BadgeTone } from '../../views/list/types';
import type { Status } from '../../mosaid/Shape';
import type { AppScreens, LabelKey } from '../registry';
import { photoUrl } from '../ventes/produits.values';
import { formatDateValue } from '../../views/list/widgets';
import { listEmpty } from '../../views/states/FilterEmpty';
import { employeeBanner, isPhotoMissing, PAY_BASES, toDraft, touchesIdentity, validateDraft, WORKER_KINDS, WORKER_TRADES, workersPage, workerUpdateInput, type Employee, type EmployeeDraft, type Worker } from './logic';
import { NewEmployeePage } from './new';
import { tradeLabel } from '../../i18n/trade-label';
import { DuplicateEmployee, EmployeeSheet } from './employee-actions';
import { AddPhotoDialog } from './photo';
import { HourlyCostAction } from './wage';
import { PayPanel } from './pay';
import { DEPARTEMENTS_LIST, EMPLOYES_STUBS } from './stubs';
import './employees.css';

const k = (s: string) => `employes:${s}` as LabelKey;
/** Construction pack off (0175): the worker's chantier is hidden, never deleted. */
const useNoSites = () => useOp(meCompany, {}).data?.constructionPack === false;
const kindLabel = (kind: Worker['workerKind']) => i18n.t(`kind.${kind}`, { ns: 'employes' });

const PHOTO_BADGE: { tone: BadgeTone; s: Status; labelKey: LabelKey } = { tone: 'warning', s: 'draft', labelKey: k('photo.badge') };

const KIND_BADGE: Record<string, { tone: BadgeTone; s: Status; labelKey: LabelKey }> = {
  permanent: { tone: 'success', s: 'ok', labelKey: k('kind.permanent') },
  journalier: { tone: 'info', s: 'info', labelKey: k('kind.journalier') },
  tacheron: { tone: 'warning', s: 'draft', labelKey: k('kind.tacheron') },
};

export const EMPLOYES_LIST = defineLocalList({
  op: workersList,
  key: 'employes.list',
  rowId: (w: Worker) => w.id,
  columns: [
    { id: 'name', labelKey: k('columns.name'), widget: 'text', value: (w: Worker) => w.displayName, sort: 'name', grow: true, strong: true },
    { id: 'trade', labelKey: k('columns.trade'), widget: 'text', value: (w: Worker) => tradeLabel(w.trade), sort: 'trade', optional: 'show', width: 150 },
    { id: 'kind', labelKey: k('columns.kind'), widget: 'badge', value: (w: Worker) => w.workerKind, badge: (w: Worker) => KIND_BADGE[w.workerKind] ?? null, optional: 'show', width: 120 },
    // 0106: the chantier of the worker's latest roll call (null when none or a site the caller may not see)
    { id: 'site', labelKey: k('columns.site'), widget: 'text', value: (w: Worker) => w.siteName ?? null, sort: 'site', optional: 'show', width: 150 },
    { id: 'hiredOn', labelKey: k('columns.hiredOn'), widget: 'date', value: (w: Worker) => w.hiredOn, sort: 'hiredOn', optional: 'show', width: 140 },
    { id: 'cnss', labelKey: k('columns.cnss'), widget: 'text', value: (w: Worker) => i18n.t(`cnss.${w.cnssState}`, { ns: 'employes' }), optional: 'show', width: 140 },
    // 0198: still on the company's silhouette (made by an import): "Photo à prendre"
    { id: 'photo', labelKey: k('columns.photo'), widget: 'badge', value: (w: Worker) => (isPhotoMissing(w) ? 'missing' : null), badge: (w: Worker) => (isPhotoMissing(w) ? PHOTO_BADGE : null), optional: 'show', width: 140 },
  ],
  packColumns: ['site'],
  page: (all, query) => workersPage(all, query),
  search: {
    // E-01 filters that our data backs: the kind (Mosaid), Sans n° CNSS, Archivé
    filters: [
      { id: 'permanent', labelKey: k('filterSets.permanent'), group: 1 },
      { id: 'journalier', labelKey: k('filterSets.journalier'), group: 1 },
      { id: 'tacheron', labelKey: k('filterSets.tacheron'), group: 1 },
      { id: 'no_cnss', labelKey: k('filters.noCnss'), group: 2 },
      { id: 'archived', labelKey: k('filters.archived'), group: 3 },
      { id: 'photo_missing', labelKey: k('filters.photoMissing'), group: 4 },
    ],
    groupBys: [],
    searchFields: [
      { id: 'name', labelKey: k('search.name') },
      { id: 'trade', labelKey: k('search.trade') },
      { id: 'site', labelKey: k('search.site') },
    ],
    defaultFilters: [],
    maxGroupBys: 1,
  },
  sortFields: ['name', 'trade', 'site', 'hiredOn'],
  defaultSort: { field: 'name', dir: 'asc' },
  pageSize: 80,
  selectionActions: [],
  actionMenu: [],
  createStub: false,
  createNeeds: ['employees.edit'],
  newPath: '/a/employes/nouveau',
  // the kanban (the default view) shows the same hint as the list: what to click
  empty: listEmpty(['employees.edit']),
  importTarget: 'employees',
});

/**
 * Employés › Photo manquante (0198, employees.edit): the same list opened on "Photo à prendre" (employees made
 * by an import, still on the silhouette). A row opens the form, where "Ajouter la photo" takes the picture.
 */
export const EMPLOYES_PHOTO_LIST: typeof EMPLOYES_LIST = {
  ...EMPLOYES_LIST,
  key: 'employes.photo',
  search: { ...EMPLOYES_LIST.search, defaultFilters: ['photo_missing'] },
};

const kanbanLines = (w: Worker) => [tradeLabel(w.trade), kindLabel(w.workerKind), isPhotoMissing(w) ? i18n.t('photo.badge', { ns: 'employes' }) : ''].filter(Boolean);

export const EMPLOYES_KANBAN = defineKanban({
  className: 'o-employees',
  list: EMPLOYES_LIST,
  title: (w: Worker) => w.displayName,
  subtitle: (w: Worker) => [tradeLabel(w.trade), kindLabel(w.workerKind)].filter(Boolean).join(' · '),
  image: (w: Worker) => photoUrl(w.facePhotoPath),
  lines: kanbanLines,
});

/** workers.list holds the employee (no workers.get): one cached read for the list and the form. */
function useEmployee(id: string | null) {
  const q = useOp(workersList, {}, { enabled: id !== null });
  const granted = usePermissions();
  const wagesEdit = granted.has('wages.edit');
  const data = useMemo(() => {
    if (id === null || q.data === undefined) return undefined;
    const w = q.data.find((x) => x.id === id);
    return w ? { ...w, wagesEdit } : null;
  }, [q.data, id, wagesEdit]);
  return { data, isPending: q.isPending, error: q.error, refetch: () => void q.refetch() };
}

/** Under the chantier: the day of the roll call it comes from (0106 siteLastDay), or that there is none. */
export function siteHint(w: Pick<Worker, 'siteName' | 'siteLastDay'> | null): string | null {
  if (!w) return null;
  if (w.siteName && w.siteLastDay) return i18n.t('form.siteFrom', { ns: 'employes', date: formatDateValue(w.siteLastDay) });
  return w.siteName ? null : i18n.t('form.noSite', { ns: 'employes' });
}

type F = FieldDef<EmployeeDraft, Employee>;
const char = (id: 'trade' | 'idNumber' | 'cnssNumber', extra: Partial<F> = {}): F => ({
  id,
  labelKey: k(`fields.${id}`),
  widget: 'char',
  get: (d) => d[id],
  set: (d, v) => ({ ...d, [id]: String(v ?? '') }),
  ...extra,
});
const date = (id: 'hiredOn' | 'leftOn'): F => ({ id, labelKey: k(`fields.${id}`), widget: 'date', get: (d) => d[id], set: (d, v) => ({ ...d, [id]: typeof v === 'string' && v ? v : null }) });
const kindOptions = (): Option[] => WORKER_KINDS.map((x) => ({ value: x, label: kindLabel(x) }));
// the new-employee page takes any trade typed (suggestions only): a trade outside the list stays selectable on the form
const tradeOptions = (d?: EmployeeDraft): Option[] => {
  const listed: Option[] = WORKER_TRADES.map((x) => ({ value: x, label: tradeLabel(x) }));
  const own = d?.trade.trim() ?? '';
  return own && !(WORKER_TRADES as readonly string[]).includes(own) ? [{ value: own, label: own }, ...listed] : listed;
};
const payOptions = (): Option[] => PAY_BASES.map((x) => ({ value: x, label: i18n.t(`payBasis.${x}`, { ns: 'employes' }) }));
const EDIT = ['employees.edit'] as const;
const WAGES_EDIT = ['wages.edit'] as const;

export const EMPLOYE_FORM: FormDef<Employee, EmployeeDraft> = {
  key: 'employes.form',
  wrapTitle: true,
  editNeeds: EDIT,
  // a new employee starts on its own page (name, optional face)
  newPath: '/a/employes/nouveau',
  useRecord: useEmployee,
  recordId: (w) => w.id,
  title: (w) => w?.displayName ?? null,
  toDraft,
  validate: (d) => validateDraft(d),
  async save(client, d, rec) {
    if (!rec) throw new Error('a new employee is made on its own page');
    const input = workerUpdateInput(d, rec);
    if (input) await client.callOp(workersSave, input);
    return rec.id;
  },
  savedKey: (d, rec) => (rec && touchesIdentity(workerUpdateInput(d, rec)) ? k('form.savedToChecker') : null),
  canEdit: (w) => w === null || w.active,
  status: () => '',
  steps: [],
  extraSteps: [],
  // 0198: an employee still on the silhouette: take the real photo (employees.edit)
  // C4: the hourly cost (employees.set_wage, wages.edit; the server never sends it back)
  actions: (w) => [
    ...(w && w.active && isPhotoMissing(w) ? [{ id: 'addPhoto', labelKey: k('photo.add'), primary: true, needs: EDIT, dialog: AddPhotoDialog }] : []),
    ...(w && w.active ? [{ id: 'hourlyCost', labelKey: k('wage.action'), needs: WAGES_EDIT, dialog: HourlyCostAction }] : []),
  ],
  banner(w) {
    const b = employeeBanner(w);
    return b ? { tone: b.tone, labelKey: k(b.key) } : null;
  },
  photo: (w) => photoUrl(w?.facePhotoPath),
  // S3: notes and activities on the employee (chatter type 'employee': employees.view, as this form)
  chatter: (w) => ({ recordType: 'employee', recordId: w.id }),
  titleField: { id: 'displayName', labelKey: k('fields.displayName'), widget: 'char', required: true, placeholderKey: k('fields.displayNamePlaceholder'), get: (d) => d.displayName, set: (d, v) => ({ ...d, displayName: String(v ?? '') }) },
  // E-10 gear: Imprimer | Archiver · Dupliquer · … — Archiver / Réactiver live (workers.save active)
  gear(w) {
    if (!w) return [];
    const archive: FormAction<Employee> = w.active
      ? { id: 'archive', labelKey: k('actions.archive'), needs: EDIT, destructive: true, confirm: { titleKey: k('actions.archiveTitle'), bodyKey: k('actions.archiveBody'), values: (x) => ({ name: x.displayName }) }, run: (c, x) => c.callOp(workersSave, { id: x.id, active: false }) }
      : { id: 'unarchive', labelKey: k('actions.unarchive'), needs: EDIT,
          errorKeys: { employee_already_active: k('actions.alreadyActive') },
          run: (c, x) => c.callOp(workersSave, { id: x.id, active: true }) };
    return [
      { id: 'print', labelKey: k('actions.print'), needs: ['employees.view'], dialog: EmployeeSheet },
      archive,
      { id: 'duplicate', labelKey: k('actions.duplicate'), needs: EDIT, dialog: DuplicateEmployee },
    ];
  },
  left: [
    { ...char('trade'), widget: 'selection', useOptions: tradeOptions, set: (d, v) => ({ ...d, trade: typeof v === 'string' ? v : '' }) },
    { id: 'workerKind', labelKey: k('fields.workerKind'), widget: 'selection', required: true, useOptions: kindOptions, get: (d) => d.workerKind, set: (d, v) => ({ ...d, workerKind: typeof v === 'string' ? v : '' }) },
    // 0106: read only, from the roll calls (the site is set on the sheets, not on the worker)
    { id: 'site', labelKey: k('fields.site'), widget: 'char', get: (_d, w) => w?.siteName ?? null, readOnly: () => true, hintAlways: true, useHint: (_d, w) => siteHint(w), useHidden: useNoSites },
  ],
  right: [date('hiredOn'), date('leftOn'), { id: 'cnssState', labelKey: k('fields.cnssState'), widget: 'char', get: (_d, w) => (w ? i18n.t(`cnss.${w.cnssState}`, { ns: 'employes' }) : null), readOnly: () => true }],
  tabs: [
    // E-10 Informations privées: CIN and CNSS (employees.view), each change goes to the Checker; never the ID photo
    { id: 'prive', labelKey: k('tabs.prive'), left: [char('idNumber'), char('cnssNumber')], right: [{ id: 'identityStatus', labelKey: k('fields.identityStatus'), widget: 'char', get: (_d, w) => (w ? i18n.t(`identityStatus.${w.identityStatus}`, { ns: 'employes' }) : null), readOnly: () => true }] },
    // Mosaid (Ali): wages only with wages.view; changed only with wages.edit
    {
      id: 'salaire',
      labelKey: k('tabs.salaire'),
      needs: ['wages.view'],
      left: [
        { id: 'payBasis', labelKey: k('fields.payBasis'), widget: 'selection', useOptions: payOptions, get: (d) => d.payBasis, set: (d, v) => ({ ...d, payBasis: typeof v === 'string' && v ? v : null }), readOnly: (w) => !w?.wagesEdit },
        { id: 'dayRate', labelKey: k('fields.dayRate'), widget: 'char', get: (d) => d.dayRate, set: (d, v) => ({ ...d, dayRate: String(v ?? '') }), readOnly: (w) => !w?.wagesEdit, suffix: () => i18n.t('fields.dayRateSuffix', { ns: 'employes' }) },
      ],
      right: [],
    },
    // Payroll C2: pay terms, pay facts and the sealed RIB (payroll.view, hidden while the company switch is off)
    { id: 'paie', labelKey: k('tabs.paie'), needs: ['payroll.view'], panel: PayPanel, when: (w) => w !== null },
  ],
};

export const SCREENS: AppScreens = {
  employes: { list: EMPLOYES_LIST, kanban: EMPLOYES_KANBAN, form: EMPLOYE_FORM },
  'photo-manquante': { list: EMPLOYES_PHOTO_LIST, form: EMPLOYE_FORM },
  nouveau: { page: NewEmployeePage },
  departements: { list: DEPARTEMENTS_LIST },
  'config-departements': { list: DEPARTEMENTS_LIST },
  ...Object.fromEntries(Object.entries(EMPLOYES_STUBS).map(([id, list]) => [id, { list }])),
};
