// Chantiers › Chantiers (construction plan §7 PR-01 / PR-02 + M-CH-10; replica-spec M-CW-01 kanban, M-CW-02 list,
// M-CW-10 form, M-CW-11 "Nouveau chantier"). A chantier is a project: the list is chantiers.list (the site row rule
// of the database: only the sites the caller may see), the form edits the site's own fields (chantiers.update,
// sites.manage) and links to the project in Projet for its name, customer, budget and tasks. The tabs: Lots
// (progress), Équipe (members = who sees the site), Stock du chantier (levels, Utilisé / Compter with PIN) and
// Demandes (material requests of this site). Nothing here computes a progress figure: chantiers.get's.
import { chantiersCreate, chantiersGet, chantiersList, chantiersUpdate, DEFAULT_SITE_LOTS, projectsList, type OpOutput } from '@erp/contract';
import { useQueryClient } from '@tanstack/react-query';
import { useId, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router';
import { useApiClient, useOp } from '../../api/query';
import { i18n } from '../../i18n';
import { useLabel, usePermissions } from '../../shell/context';
import { Dialog } from '../../views/dialog/Dialog';
import type { FieldDef, FormAction, FormDef, Option, SmartButton } from '../../views/form/types';
import { defineKanban } from '../../views/kanban/types';
import { codeGroups } from '../../views/list/group-label';
import { defineList, type ColumnDef, type RowOf } from '../../views/list/types';
import { grants } from '../permissions';
import { employeeSource } from '../projets/ui';
import { withSiteEvent } from './events';
import { ck, formatBp, lotLabel, modeKey, type SiteMode } from './logic';
import { LotCostsPanel, LotsPanel, RequestLink, RequestsPanel, TeamPanel } from './panels';
import { ChantiersFilters, SiteCard } from './SiteDirectory';
import { StorePanel } from './store';
import { Refusal, Row } from './ui';
import { importActions } from '../../views/import/ImportGear';

export type Chantier = NonNullable<OpOutput<typeof chantiersGet>>;
type ChantierRow = RowOf<typeof chantiersList>;
type ProjectStatus = Chantier['projectStatus'];
const NO_ID = '00000000-0000-4000-8000-000000000000';

const STATUS_TONE = { draft: 'neutral', accepted: 'info', closed: 'success', cancelled: 'danger' } as const;
const STATUS_SHAPE = { draft: 'draft', accepted: 'info', closed: 'ok', cancelled: 'danger' } as const;
export const projectStatusKey = (s: ProjectStatus) => ck(`projectStatus.${s}`);
export const formPath = (projectId: string) => `/a/chantiers/chantiers/${projectId}`;

export const CHANTIER_SEARCH = {
  filters: [
    { id: 'mine', labelKey: ck('filters.mine'), group: 1 },
    { id: 'active', labelKey: ck('filters.active'), group: 2 },
    { id: 'ongoing', labelKey: ck('filters.ongoing'), group: 2 },
    { id: 'draft', labelKey: ck('filters.draft'), group: 2 },
    { id: 'closed', labelKey: ck('filters.closed'), group: 2 },
    { id: 'archived', labelKey: ck('filters.archived'), group: 2 },
  ],
  groupBys: [
    { id: 'city', labelKey: ck('groupBy.city') },
    { id: 'status', labelKey: ck('groupBy.status') },
  ],
  searchFields: [
    { id: 'name', labelKey: ck('search.name') },
    { id: 'city', labelKey: ck('search.city') },
  ],
  defaultFilters: ['active'],
  maxGroupBys: 1,
};

const label2 = (r: { year: number; number: number }) => `${r.year}-${String(r.number).padStart(4, '0')}`;

/** M-CW-02: N° · Chantier · Ville · Chef · Avancement · Demandes · Début · Statut du projet. */
export const CHANTIERS_LIST = defineList({
  op: chantiersList,
  key: 'chantiers.list',
  rowId: (r: ChantierRow) => r.projectId,
  columns: [
    { id: 'number', labelKey: ck('columns.number'), widget: 'text', value: (r: ChantierRow) => label2(r), sort: 'number', width: 110 },
    { id: 'name', labelKey: ck('columns.name'), widget: 'text', value: (r: ChantierRow) => r.name, sort: 'name', grow: true, strong: true },
    { id: 'city', labelKey: ck('columns.city'), widget: 'text', value: (r: ChantierRow) => r.city || null, sort: 'city', width: 140 },
    { id: 'chief', labelKey: ck('columns.chief'), widget: 'avatar', value: (r: ChantierRow) => r.siteChiefName, width: 170 },
    { id: 'progress', labelKey: ck('columns.progress'), widget: 'text', value: (r: ChantierRow) => formatBp(r.progressBp) || null, width: 110 },
    { id: 'requests', labelKey: ck('columns.requests'), widget: 'text', value: (r: ChantierRow) => (r.openRequests > 0 ? r.openRequests : null), width: 100, danger: (r: ChantierRow) => r.openRequests > 0 },
    { id: 'start', labelKey: ck('columns.start'), widget: 'date', value: (r: ChantierRow) => r.plannedStart, sort: 'planned_start', width: 120, optional: 'show' },
    {
      id: 'status',
      labelKey: ck('columns.status'),
      widget: 'badge',
      value: (r: ChantierRow) => r.projectStatus,
      badge: (r: ChantierRow) => ({ tone: STATUS_TONE[r.projectStatus], s: STATUS_SHAPE[r.projectStatus], labelKey: projectStatusKey(r.projectStatus) }),
      width: 120,
    },
  ] as ColumnDef<ChantierRow>[],
  search: CHANTIER_SEARCH,
  groupLabel: codeGroups({ status: ck('projectStatus') }),
  sortFields: ['number', 'name', 'city', 'planned_start'],
  defaultSort: { field: 'number', dir: 'desc' },
  pageSize: 80,
  selectionActions: [],
  actionMenu: [],
  createStub: false,
  newPath: '/a/chantiers/chantiers?new=1',
  createNeeds: ['sites.manage'],
  banner: NewChantierHost,
});

/** The kanban card's second line: city · open requests (the server's figures); the progress is the bar under the title. */
export function cardSubtitle(r: Pick<ChantierRow, 'city' | 'openRequests'>): string {
  const parts = [r.city];
  if (r.openRequests > 0) parts.push(i18n.t('kanban.requests', { ns: 'chantiers', count: r.openRequests }));
  return parts.filter(Boolean).join(' · ');
}

function SiteRequestAction({ rec }: { rec: ChantierRow }) {
  return isClosed(rec) ? null : <RequestLink rec={rec} siteName={rec.name} />;
}

/** M-CW-01: one card per site; it opens the site's form. */
export const CHANTIERS_KANBAN = defineKanban({
  list: CHANTIERS_LIST,
  className: 'o-cw-sites',
  directory: { filters: ChantiersFilters, card: SiteCard },
  cardAction: SiteRequestAction,
  title: (r) => r.name,
  subtitle: cardSubtitle,
  progress: (r) => (r.progressBp === null ? null : { bp: r.progressBp, text: formatBp(r.progressBp), label: i18n.t('kanban.progress', { ns: 'chantiers', value: formatBp(r.progressBp) }) }),
  badge: (r) => ({ tone: STATUS_TONE[r.projectStatus], s: STATUS_SHAPE[r.projectStatus], labelKey: projectStatusKey(r.projectStatus) }),
  groupLabelKey: (g, key) => (key !== null && g === 'status' ? projectStatusKey(key as ProjectStatus) : null),
});

// ---- M-CW-11 Nouveau chantier ----------------------------------------------------------------------

function NewChantierHost() {
  const [params, setParams] = useSearchParams();
  if (params.get('new') !== '1') return null;
  const close = () => {
    const next = new URLSearchParams(params);
    next.delete('new');
    setParams(next, { replace: true });
  };
  return <NewChantierDialog onClose={close} />;
}

/** What chantiers.create takes from the dialog (pure; the database makes the store, the Drive folders, the lots). */
export function createInput(d: { projectId: string; name: string; city: string; address: string; mode: SiteMode; lots: readonly string[] }) {
  const details: { city?: string; address?: string } = {};
  if (d.city.trim()) details.city = d.city.trim();
  if (d.address.trim()) details.address = d.address.trim();
  return {
    projectId: d.projectId || null,
    name: d.projectId ? null : d.name.trim(),
    photoPath: null,
    details,
    siteMode: d.mode,
    lots: [...d.lots],
  };
}

export function NewChantierDialog({ onClose }: { onClose: () => void }) {
  const label = useLabel();
  const granted = usePermissions();
  const client = useApiClient();
  const queryClient = useQueryClient();
  const [projectId, setProjectId] = useState('');
  const [name, setName] = useState('');
  const [city, setCity] = useState('');
  const [address, setAddress] = useState('');
  const [mode, setMode] = useState<SiteMode>('direct');
  const [lots, setLots] = useState<string[]>([...DEFAULT_SITE_LOTS]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [missing, setMissing] = useState(false);
  // the chantier just made: the dialog turns into the "Fait — et ensuite ?" panel
  const [created, setCreated] = useState<{ id: string; name: string } | null>(null);
  const sending = useRef(false);
  const [eventKey] = useState(() => `chantier.new:${crypto.randomUUID()}`);
  const nameId = useId();
  // G10: the reason sits under the field that turned red (it was at the dialog's foot, out of view on a phone)
  const missingId = useId();
  // a new project needs projects.manage too (chantiers.create); without it, only an existing project
  const canNewProject = grants(granted, ['projects.manage']);
  const projects = useOp(projectsList, { filters: ['open'], groupBy: null, search: null, sort: { field: 'created', dir: 'desc' }, offset: 0, limit: 80, tagId: null, groupKey: null });
  const create = async () => {
    if (!projectId && !name.trim()) {
      setMissing(true);
      return;
    }
    if (sending.current) return;
    sending.current = true;
    setBusy(true);
    setError(null);
    try {
      const content = createInput({ projectId, name, city, address, mode, lots });
      const { id } = await withSiteEvent(eventKey, (clientEventId) => client.callOp(chantiersCreate, { clientEventId, ...content }));
      await queryClient.invalidateQueries();
      setCreated({ id, name: content.name ?? projects.data?.rows.find((p) => p.id === projectId)?.name ?? '' });
    } catch (e) {
      setError(e);
    } finally {
      sending.current = false;
      setBusy(false);
    }
  };
  const toggleLot = (lot: string) => setLots((l) => (l.includes(lot) ? l.filter((x) => x !== lot) : DEFAULT_SITE_LOTS.filter((x) => x === lot || l.includes(x))));
  if (created) return <NextStepsDialog created={created} onClose={onClose} />;
  return (
    <Dialog
      title={label(ck('create.title'))}
      onClose={onClose}
      buttons={[
        { label: label(ck('create.submit')), primary: true, onClick: () => void create(), disabled: busy },
        { label: label('views:dialog.cancel'), onClick: onClose },
      ]}
    >
      <div className="o-cw-create">
        <Row labelKey={ck('create.project')}>
          {(id) => (
            <select
              id={id}
              className="o-field__input"
              value={projectId}
              aria-invalid={(missing && !canNewProject) || undefined}
              aria-describedby={missing && !canNewProject ? missingId : undefined}
              onChange={(e) => (setProjectId(e.target.value), setMissing(false))}
            >
              <option value="">{canNewProject ? label(ck('create.newProject')) : ''}</option>
              {(projects.data?.rows ?? []).map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          )}
        </Row>
        {missing && !canNewProject && <MissingLine id={missingId} />}
        {!projectId && canNewProject && (
          <div className="o-field">
            <label className="o-field__label" htmlFor={nameId}>
              {label(ck('create.name'))}
            </label>
            <div className="o-field__value">
              <input
                id={nameId}
                className="o-field__input"
                value={name}
                placeholder={label(ck('create.namePlaceholder'))}
                aria-invalid={missing || undefined}
                aria-describedby={missing ? missingId : undefined}
                onChange={(e) => (setName(e.target.value), setMissing(false))}
              />
              {missing && <MissingLine id={missingId} />}
            </div>
          </div>
        )}
        <Row labelKey={ck('fields.city')}>{(id) => <input id={id} className="o-field__input" value={city} onChange={(e) => setCity(e.target.value)} />}</Row>
        <Row labelKey={ck('fields.address')}>{(id) => <input id={id} className="o-field__input" value={address} onChange={(e) => setAddress(e.target.value)} />}</Row>
        <fieldset className="o-cw-choice">
          <legend className="o-field__label">{label(ck('fields.siteMode'))}</legend>
          {(['direct', 'suivi'] as const).map((m) => (
            <label key={m} className="o-cw-choice__item">
              <input type="radio" name="site-mode" checked={mode === m} onChange={() => setMode(m)} />
              <span>
                <strong>{label(modeKey(m))}</strong>
                <span className="o-cw-muted">{label(ck(`siteModeHelp.${m}`))}</span>
              </span>
            </label>
          ))}
        </fieldset>
        <fieldset className="o-cw-lots-pick">
          <legend className="o-field__label">{label(ck('create.lots'))}</legend>
          {DEFAULT_SITE_LOTS.map((lot) => (
            <label key={lot} className="o-cw-lots-pick__item">
              <input type="checkbox" className="o-check" checked={lots.includes(lot)} onChange={() => toggleLot(lot)} />
              <span>{lotLabel(lot)}</span>
            </label>
          ))}
        </fieldset>
        <Refusal error={error} />
      </div>
    </Dialog>
  );
}

/** After "Créer le chantier": what to do next, each step a button to the screen that does it (only the ones the person may open). */
export function nextSteps(id: string, granted: ReadonlySet<string>): { id: 'budget' | 'team' | 'pointage'; to: string }[] {
  const steps: { id: 'budget' | 'team' | 'pointage'; to: string }[] = [];
  if (grants(granted, ['projects.manage'])) steps.push({ id: 'budget', to: `/a/projet/projets/${id}` });
  if (grants(granted, ['sites.manage'])) steps.push({ id: 'team', to: formPath(id) });
  if (grants(granted, ['attendance.draft'])) steps.push({ id: 'pointage', to: '/a/pointage/appel' });
  return steps;
}

function NextStepsDialog({ created, onClose }: { created: { id: string; name: string }; onClose: () => void }) {
  const label = useLabel();
  const granted = usePermissions();
  const navigate = useNavigate();
  const go = (to: string) => {
    onClose();
    void navigate(to);
  };
  return (
    <Dialog title={label(ck('next.title'))} onClose={() => go(formPath(created.id))} buttons={[{ label: label(ck('next.open')), primary: true, onClick: () => go(formPath(created.id)) }]}>
      <div className="o-cw-next">
        <p>{label(ck('next.intro'))}</p>
        <ol className="o-cw-next__steps">
          {nextSteps(created.id, granted).map((st) => (
            <li key={st.id}>
              <button type="button" className="o-btn o-btn--secondary" onClick={() => go(st.to)}>
                {label(ck(`next.${st.id}`))}
              </button>
              <span className="o-cw-muted">{label(ck(`next.${st.id}Help`))}</span>
            </li>
          ))}
        </ol>
      </div>
    </Dialog>
  );
}

/** "Choisissez un projet ou donnez un nom.", under the field it is about. */
function MissingLine({ id }: { id: string }) {
  const label = useLabel();
  return (
    <p id={id} className="o-field__error" role="alert">
      {label(ck('create.missing'))}
    </p>
  );
}

// ---- M-CW-10 form ------------------------------------------------------------------------------------

export interface ChantierDraft {
  address: string;
  city: string;
  region: string;
  clientContact: string;
  architect: string;
  designOffice: string;
  controlOffice: string;
  safetyOfficer: string;
  siteChief: Option | null;
  plannedStart: string | null;
  plannedEnd: string | null;
  siteMode: string;
  progressMode: string;
}

const TEXT_KEYS = ['address', 'city', 'region', 'clientContact', 'architect', 'designOffice', 'controlOffice', 'safetyOfficer'] as const;

export function chantierDraft(r: Chantier | null): ChantierDraft {
  return {
    address: r?.address ?? '',
    city: r?.city ?? '',
    region: r?.region ?? '',
    clientContact: r?.clientContact ?? '',
    architect: r?.architect ?? '',
    designOffice: r?.designOffice ?? '',
    controlOffice: r?.controlOffice ?? '',
    safetyOfficer: r?.safetyOfficer ?? '',
    siteChief: r?.siteChiefEmployeeId ? { value: r.siteChiefEmployeeId, label: r.siteChiefName ?? '' } : null,
    plannedStart: r?.plannedStart ?? null,
    plannedEnd: r?.plannedEnd ?? null,
    siteMode: r?.siteMode ?? 'direct',
    progressMode: r?.progressMode ?? 'lots',
  };
}

/** The keys that changed, as chantiers.update takes them (a key absent = unchanged; '' clears a text). */
export function chantierFields(d: ChantierDraft, r: Chantier | null) {
  const base = chantierDraft(r);
  const f: Record<string, unknown> = {};
  for (const k of TEXT_KEYS) if (d[k].trim() !== base[k]) f[k] = d[k].trim() || null;
  if ((d.siteChief?.value ?? null) !== (base.siteChief?.value ?? null)) f.siteChiefEmployeeId = d.siteChief?.value ?? null;
  if (d.plannedStart !== base.plannedStart) f.plannedStart = d.plannedStart;
  if (d.plannedEnd !== base.plannedEnd) f.plannedEnd = d.plannedEnd;
  if (d.siteMode && d.siteMode !== base.siteMode) f.siteMode = d.siteMode;
  if (d.progressMode && d.progressMode !== base.progressMode) f.progressMode = d.progressMode;
  return f;
}

type CF = FieldDef<ChantierDraft, Chantier>;
const text = (id: (typeof TEXT_KEYS)[number], o: Partial<CF> = {}): CF => ({
  id,
  labelKey: ck(`fields.${id}`),
  widget: 'char',
  get: (d) => d[id],
  set: (d, v) => ({ ...d, [id]: String(v ?? '') }),
  ...o,
});
const date = (id: 'plannedStart' | 'plannedEnd'): CF => ({ id, labelKey: ck(`fields.${id}`), widget: 'date', get: (d) => d[id], set: (d, v) => ({ ...d, [id]: (v as string | null) ?? null }) });

function useModeOptions(): Option[] {
  const label = useLabel();
  return (['direct', 'suivi'] as const).map((m) => ({ value: m, label: label(modeKey(m)) }));
}
function useProgressModeOptions(): Option[] {
  const label = useLabel();
  return (['lots', 'bordereau'] as const).map((m) => ({ value: m, label: label(ck(`progressMode.${m}`)) }));
}

export function chantierSmartButtons(r: Chantier): SmartButton[] {
  return [
    // the chantier's project in Projet (name, customer, budget, tasks, Bilan)
    { id: 'project', labelKey: ck('smart.project'), count: null, icon: 'document', to: `/a/projet/projets/${r.projectId}`, fit: true },
    { id: 'requests', labelKey: ck('smart.requests'), count: r.openRequests, icon: 'inout', inert: true },
    { id: 'team', labelKey: ck('smart.team'), count: r.memberCount, icon: 'swap', inert: true },
  ];
}

const fa = (id: string, o: Partial<FormAction<Chantier>> = {}): FormAction<Chantier> => ({ id, labelKey: ck(`actions.${id}`), ...o });

/** Archive / unarchive (chantiers.update archived; sites.manage). */
export function chantierGear(r: Chantier | null): FormAction<Chantier>[] {
  if (!r) return [];
  return [
    r.archived
      ? fa('unarchive', { needs: ['sites.manage'], run: (c, rec) => c.callOp(chantiersUpdate, { projectId: rec.projectId, fields: { archived: false } }) })
      : fa('archive', {
          needs: ['sites.manage'],
          confirm: { titleKey: ck('archive.title'), bodyKey: ck('archive.body') },
          run: (c, rec) => c.callOp(chantiersUpdate, { projectId: rec.projectId, fields: { archived: true } }),
        }),
    // Excel import of the site stores' opening stock (plan T3b, pack; drawn only with data.import + its needs)
    ...(r.archived ? [] : importActions<Chantier>('site_opening_stock')),
  ];
}

const isClosed = (r: Pick<Chantier, 'projectStatus'> | null) => r !== null && (r.projectStatus === 'closed' || r.projectStatus === 'cancelled');

export const CHANTIER_FORM: FormDef<Chantier, ChantierDraft> = {
  key: 'chantiers.form',
  editNeeds: ['sites.manage'],
  // a new site is born in the M-CW-11 dialog over the list (/new stays a read-only blank: canEdit needs a record)
  newPath: '/a/chantiers/chantiers?new=1',
  useRecord(rid) {
    const q = useOp(chantiersGet, { projectId: rid ?? NO_ID }, { enabled: rid !== null });
    return { data: q.data, isPending: q.isPending, error: q.error, refetch: () => void q.refetch() };
  },
  recordId: (r) => r.projectId,
  title: (r) => r?.name ?? null,
  titleLabelKey: ck('form.titleLabel'),
  groupLabels: [ck('form.sectionInfo'), ck('form.sectionPlanning')],
  toDraft: chantierDraft,
  validate: (d) => {
    const e: Record<string, 'required' | 'invalidNumber'> = {};
    if (d.plannedStart && d.plannedEnd && d.plannedEnd < d.plannedStart) e.plannedEnd = 'invalidNumber';
    return e;
  },
  async save(client, d, r) {
    if (!r) throw new Error('chantiers: a new site is made by the Nouveau chantier dialog');
    const fields = chantierFields(d, r);
    if (Object.keys(fields).length > 0) await client.callOp(chantiersUpdate, { projectId: r.projectId, fields });
    return r.projectId;
  },
  saveErrorKeys: { project_closed: ck('errors.project_closed') },
  canEdit: (r) => r !== null && !r.archived && !isClosed(r),
  status: (r) => r?.projectStatus ?? 'draft',
  steps: [
    { id: 'draft', labelKey: projectStatusKey('draft') },
    { id: 'accepted', labelKey: projectStatusKey('accepted') },
    { id: 'closed', labelKey: projectStatusKey('closed') },
  ],
  extraSteps: [{ id: 'cancelled', labelKey: projectStatusKey('cancelled') }],
  banner: (r) => (r.archived ? { tone: 'warning', labelKey: ck('banner.archived') } : isClosed(r) ? { tone: 'info', labelKey: ck('banner.closed') } : null),
  smartButtons: chantierSmartButtons,
  statusLinks: RequestLink,
  actions: () => [],
  gear: chantierGear,
  // S3: a chantier IS its project (same id): the project's notes and activities. The database reads a project's
  // chatter with projects.manage (app.chatter_require), so without it no chatter is drawn (never a refused panel).
  chatter: (r) => ({ recordType: 'project', recordId: r.projectId }),
  chatterNeeds: ['projects.manage'],
  left: [
    { id: 'progress', labelKey: ck('fields.progress'), widget: 'char', get: (_d, r) => formatBp(r?.progress.physicalBp ?? null), readOnly: () => true } satisfies CF,
    text('address'),
    text('city'),
    text('region'),
    { id: 'siteChief', labelKey: ck('fields.siteChief'), widget: 'many2one', opens: 'employee', source: employeeSource, get: (d) => d.siteChief, set: (d, v) => ({ ...d, siteChief: (v as Option | null) ?? null }) } satisfies CF,
    text('clientContact'),
  ],
  right: [
    { id: 'siteMode', labelKey: ck('fields.siteMode'), widget: 'selection', useOptions: useModeOptions, get: (d) => d.siteMode, set: (d, v) => ({ ...d, siteMode: String(v ?? '') }), hintAlways: true, useHint: (d) => i18n.t(`siteModeHelp.${d.siteMode === 'suivi' ? 'suivi' : 'direct'}`, { ns: 'chantiers' }), hintStyle: 'note' } satisfies CF,
    { id: 'progressMode', labelKey: ck('fields.progressMode'), widget: 'selection', useOptions: useProgressModeOptions, get: (d) => d.progressMode, set: (d, v) => ({ ...d, progressMode: String(v ?? '') }) } satisfies CF,
    date('plannedStart'),
    date('plannedEnd'),
  ],
  tabs: [
    { id: 'lots', labelKey: ck('tabs.lots'), panel: LotsPanel, when: (r) => r !== null },
    { id: 'bilan', labelKey: ck('tabs.bilan'), panel: LotCostsPanel, needs: ['costs.view'], when: (r) => r !== null },
    { id: 'team', labelKey: ck('tabs.team'), panel: TeamPanel, when: (r) => r !== null },
    { id: 'store', labelKey: ck('tabs.store'), panel: StorePanel, when: (r) => r !== null },
    { id: 'requests', labelKey: ck('tabs.requests'), panel: RequestsPanel, when: (r) => r !== null },
    {
      id: 'intervenants',
      labelKey: ck('tabs.intervenants'),
      left: [text('architect'), text('designOffice')],
      right: [text('controlOffice'), text('safetyOfficer')],
    },
  ],
};
