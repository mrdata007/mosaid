// Projets › Projets (catalogue projet.md PR-01 kanban, PR-02 list, PR-10 form, PR-11 "Créer un projet"; Verdict
// PJ1 W8a). A card opens the project's task board (as the reference); the form has the lifecycle statusbar of our
// database (Accepter / Clôturer / Annuler / Rouvrir, W8a rule 2: buttons follow canManage / canClose; a closed or
// cancelled project is read-only), the smart buttons from projects.get (a null count = no button, M-PR-61) and the
// W8b tabs: Feuilles de temps, Bilan (costs.view), Journal (projects.manage) — those two are not drawn and never
// fetched without their code. "Nouveau" opens the PR-11 dialog over the list (?new=1).
import { chantiersGet, customersList, membersPick, projectsAccept, projectsCancel, projectsClose, projectsCreate, projectsGet, projectsList, projectsReopen, projectsSetFiling, projectsSetHealth, projectsUpdate, projectTagsList, type OpOutput } from '@erp/contract';
import { useQueryClient } from '@tanstack/react-query';
import { useId, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router';
import { useApiClient, useOp } from '../../api/query';
import { i18n } from '../../i18n';
import { useLabel, usePermissions } from '../../shell/context';
import { useOpenable } from '../links';
import { grants } from '../permissions';
import { Dialog } from '../../views/dialog/Dialog';
import { Many2One } from '../../views/form/Many2One';
import type { FieldDef, FormAction, FormDef, Many2OneSource, Option, SmartButton } from '../../views/form/types';
import { parseMoney } from '../../views/form/parse';
import { defineKanban } from '../../views/kanban/types';
import { defineList, type ColumnDef, type RowOf } from '../../views/list/types';
import { showStubs } from '../../views/replica';
import { useToast } from '../../views/states/states';
import { BilanPanel, JournalPanel } from './bilan';
import { ProjectCollaborators } from './ProjectCollaborators';
import { ProjectsEmpty } from './empty';
import { withProjectEvent } from './events';
import { boardPath, costBasisMarkerText, formatMinutes, HEALTH_TONE, HEALTHS, healthKey, isFrozen, lifecycleButtons, parseHours, statusKey, toValidatePath, type Health, type ProjectStatus } from './logic';
import { ProjectCard, ProjectsFilters } from './ProjectDirectory';
import { ProjectLinesDialog, ProjectLinesPanel } from './timesheets';
import { pk, Refusal, Row } from './ui';

/** The project as the form shows it; sitePath = its chantier (L8: a chantier IS a project, same id), null = none or not visible. */
export type Project = NonNullable<OpOutput<typeof projectsGet>> & { sitePath?: string | null };
type ProjectRow = RowOf<typeof projectsList>;
const NO_ID = '00000000-0000-4000-8000-000000000000';

const STATUS_TONE = { draft: 'neutral', accepted: 'info', closed: 'success', cancelled: 'danger' } as const;
const STATUS_SHAPE = { draft: 'draft', accepted: 'info', closed: 'ok', cancelled: 'danger' } as const;
const HEALTH_SHAPE = { on_track: 'ok', at_risk: 'warn', off_track: 'danger', on_hold: 'info', done: 'ok' } as const;

export const PROJECT_SEARCH = {
  filters: [
    { id: 'mine', labelKey: pk('filters.mine'), group: 1 },
    { id: 'open', labelKey: pk('filters.open'), group: 2 },
    { id: 'draft', labelKey: pk('filters.draft'), group: 2 },
    { id: 'accepted', labelKey: pk('filters.accepted'), group: 2 },
    { id: 'closed', labelKey: pk('filters.closed'), group: 2 },
    { id: 'cancelled', labelKey: pk('filters.cancelled'), group: 2 },
    { id: 'favourites', labelKey: pk('filters.favourites'), group: 3, stub: true as const },
    { id: 'unassigned', labelKey: pk('filters.unassigned'), group: 3, stub: true as const },
    { id: 'archived', labelKey: pk('filters.archived'), group: 4 },
  ],
  groupBys: [
    { id: 'manager', labelKey: pk('groupBy.manager') },
    { id: 'status', labelKey: pk('groupBy.status') },
    { id: 'health', labelKey: pk('groupBy.health') },
    { id: 'customer', labelKey: pk('groupBy.customer') },
    { id: 'tags', labelKey: pk('groupBy.tags'), stub: true as const },
  ],
  searchFields: [
    { id: 'name', labelKey: pk('search.name') },
    { id: 'customer', labelKey: pk('search.customer') },
  ],
  defaultFilters: [],
  maxGroupBys: 1,
};

/** PR-02: Nom · Client · Chef de projet · statut (dot) · Voir les tâches (stub) — plus our lifecycle status. */
export const PROJETS_LIST = defineList({
  op: projectsList,
  key: 'projet.projets',
  phoneOrder: ['name', 'health', 'status', 'customer', 'manager'],
  rowId: (r: ProjectRow) => r.id,
  columns: [
    { id: 'star', labelKey: pk('columns.favourite'), widget: 'star', value: () => null, width: 40, stub: true },
    { id: 'name', labelKey: pk('columns.name'), widget: 'text', value: (r: ProjectRow) => r.name, sort: 'name', grow: true, strong: true },
    { id: 'customer', labelKey: pk('columns.customer'), widget: 'text', value: (r: ProjectRow) => r.customerName, width: 200 },
    { id: 'manager', labelKey: pk('columns.manager'), widget: 'avatar', value: (r: ProjectRow) => r.managerName, width: 200 },
    { id: 'allocated', labelKey: pk('columns.allocated'), widget: 'text', value: (r: ProjectRow) => formatMinutes(r.allocatedMinutes), width: 110, optional: 'hide' },
    { id: 'spent', labelKey: pk('columns.spent'), widget: 'text', value: (r: ProjectRow) => formatMinutes(r.spentMinutes), width: 110, optional: 'show' },
    { id: 'costBasis', labelKey: pk('columns.costBasis'), widget: 'text', value: (r: ProjectRow) => costBasisMarkerText(r.costBasisMarker, r.costBasisSwitchDate), width: 220, optional: 'show' },
    {
      id: 'health',
      labelKey: pk('columns.health'),
      widget: 'badge',
      value: (r: ProjectRow) => r.health,
      badge: (r: ProjectRow) => (r.health ? { tone: HEALTH_TONE[r.health], s: HEALTH_SHAPE[r.health], labelKey: healthKey(r.health) } : null),
      width: 130,
    },
    {
      id: 'status',
      labelKey: pk('columns.status'),
      widget: 'badge',
      value: (r: ProjectRow) => r.status,
      badge: (r: ProjectRow) => ({ tone: STATUS_TONE[r.status], s: STATUS_SHAPE[r.status], labelKey: statusKey(r.status) }),
      width: 120,
    },
  ] as ColumnDef<ProjectRow>[],
  search: PROJECT_SEARCH,
  sortFields: ['name', 'number', 'created'],
  defaultSort: { field: 'created', dir: 'desc' },
  pageSize: 80,
  selectionActions: [],
  actionMenu: [],
  createStub: false,
  newPath: '/a/projet/projets?new=1',
  createNeeds: ['projects.manage'],
  banner: NewProjectHost,
  empty: ProjectsEmpty,
});

/** PR-01: one card per project; it opens the board of its tasks. */
export const PROJETS_KANBAN = defineKanban({
  list: PROJETS_LIST,
  className: 'o-pj-projects',
  directory: { filters: ProjectsFilters, card: ProjectCard },
  title: (r) => r.name,
  subtitle: (r) => [r.customerName ?? '', i18n.t('kanban.tasks', { ns: 'projet', count: r.openTaskCount })].filter(Boolean).join(' · '),
  badge: (r) => ({ tone: STATUS_TONE[r.status], s: STATUS_SHAPE[r.status], labelKey: statusKey(r.status) }),
  openPath: (r) => isFiled(r) ? `/a/projet/projets/${r.id}` : boardPath(r.id),
  groupLabelKey: (g, key) => (key === null ? null : g === 'status' ? statusKey(key as ProjectStatus) : g === 'health' ? healthKey(key as Health) : null),
});

// ---- PR-11 Créer un projet ---------------------------------------------------------------------------

/** Mounted with the list / kanban: the dialog when the URL says ?new=1 (the "Nouveau" button). */
function NewProjectHost() {
  const [params, setParams] = useSearchParams();
  const granted = usePermissions();
  const label = useLabel();
  if (!grants(granted, ['projects.manage'])) {
    return <p className="o-form-banner" data-tone="info">{label(pk('create.readOnly'))}</p>;
  }
  if (params.get('new') !== '1') return null;
  const close = () => {
    const next = new URLSearchParams(params);
    next.delete('new');
    setParams(next, { replace: true });
  };
  return <NewProjectDialog onClose={close} />;
}

export function NewProjectDialog({ onClose }: { onClose: () => void }) {
  const label = useLabel();
  const client = useApiClient();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const [name, setName] = useState('');
  const [customer, setCustomer] = useState<Option | null>(null);
  const customerId = useId();
  const granted = usePermissions();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [missing, setMissing] = useState(false);
  const sending = useRef(false);
  // one event per dialog (money.tsx rule): kept on a network failure, renewed only after a refusal that wrote nothing
  const [eventKey] = useState(() => `project.new:${crypto.randomUUID()}`);
  const errorId = useId();
  const nameInput = useRef<HTMLInputElement>(null);
  const create = async () => {
    if (!name.trim()) {
      setMissing(true);
      nameInput.current?.focus();
      return;
    }
    if (sending.current) return;
    sending.current = true;
    setBusy(true);
    setError(null);
    try {
      const content = { name: name.trim(), customerId: customer?.value ?? null };
      const { id } = await withProjectEvent(eventKey, (clientEventId) => client.callOp(projectsCreate, { clientEventId, ...content }));
      await queryClient.invalidateQueries();
      onClose();
      void navigate(boardPath(id));
    } catch (e) {
      setError(e);
    } finally {
      sending.current = false;
      setBusy(false);
    }
  };
  return (
    <Dialog
      title={label(pk('create.title'))}
      centered
      compact
      busy={busy}
      onClose={onClose}
      buttons={[
        { label: label(pk('create.submit')), primary: true, onClick: () => void create() },
        { label: label(pk('create.discard')), onClick: onClose },
      ]}
    >
      <label className="o-dialog__field">
        {label(pk('fields.name'))}
        <input
          ref={nameInput}
          className="o-field__input"
          value={name}
          maxLength={120}
          required
          disabled={busy}
          placeholder={label(pk('create.placeholder'))}
          aria-invalid={missing || undefined}
          aria-describedby={missing ? errorId : undefined}
          onChange={(e) => {
            setName(e.target.value);
            setMissing(false);
          }}
        />
      </label>
      {missing && (
        <span id={errorId} className="o-field__error" role="alert">
          {label('views:form.required')}
        </span>
      )}
      {showStubs() && (
        // PR-11: the reference's Feuilles de temps / Facturable boxes and the e-mail alias (no such setting here)
        <div className="o-pj-create__stubs" aria-disabled="true">
          <label className="o-pj-create__check">
            <input type="checkbox" className="o-check" checked disabled readOnly />
            <span>
              <strong>{label(pk('create.timesheets'))}</strong>
              <span className="o-pj-muted">{label(pk('create.timesheetsHelp'))}</span>
            </span>
          </label>
          <label className="o-pj-create__check">
            <input type="checkbox" className="o-check" disabled />
            <span>
              <strong>{label(pk('create.billable'))}</strong>
              <span className="o-pj-muted">{label(pk('create.billableHelp'))}</span>
            </span>
          </label>
          <p className="o-pj-create__alias">
            <strong>{label(pk('create.alias'))}</strong>
            <span className="o-pj-muted">{label(pk('create.aliasPlaceholder'))}</span>
          </p>
        </div>
      )}
      {granted.has('partners.view') && (
        <div className="o-dialog__field" inert={busy}>
          <label htmlFor={customerId}>{label(pk('fields.customer'))}</label>
          <Many2One
            id={customerId}
            value={customer}
            onChange={setCustomer}
            source={customerSource}
            placeholder={label('views:search.placeholder')}
          />
        </div>
      )}
      <Refusal error={error} />
    </Dialog>
  );
}

// ---- PR-10 form --------------------------------------------------------------------------------------

export interface ProjectDraft {
  name: string;
  taskLabel: string;
  customer: Option | null;
  manager: Option | null;
  tags: string[];
  allocated: string;
  description: string;
  health: string;
}

export function projectDraft(r: Project | null): ProjectDraft {
  return {
    name: r?.name ?? '',
    taskLabel: r?.taskLabel ?? '',
    customer: r?.customerId ? { value: r.customerId, label: r.customerName ?? '' } : null,
    manager: r?.managerUserId ? { value: r.managerUserId, label: r.managerName ?? '' } : null,
    tags: r?.tagIds ?? [],
    allocated: formatMinutes(r?.allocatedMinutes ?? null),
    description: r?.description ?? '',
    health: r?.health ?? '',
  };
}

/** What a won tender hands to a new project (navigation state `{ prefill }`, Marchés next.tsx): name, description, its customer if any. */
export interface ProjectPrefill {
  name: string;
  description: string;
  customer: { id: string; name: string } | null;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const isText = (v: unknown, max: number): v is string => typeof v === 'string' && v.trim().length > 0 && v.length <= max;

/** The prefill of a new project from the navigation state, or null when it is not what a won tender writes (every field is checked). */
export function parseProjectPrefill(state: unknown): ProjectPrefill | null {
  const raw = state && typeof state === 'object' ? (state as { prefill?: unknown }).prefill : null;
  if (typeof raw !== 'string' || raw.length === 0 || raw.length > 5_000) return null;
  try {
    const v = JSON.parse(raw) as { name?: unknown; description?: unknown; customer?: { id?: unknown; name?: unknown } | null };
    if (!isText(v.name, 120) || typeof v.description !== 'string' || v.description.length > 2_000) return null;
    let customer: ProjectPrefill['customer'] = null;
    if (v.customer !== null && v.customer !== undefined) {
      if (!isText(v.customer.id, 40) || !UUID.test(v.customer.id) || !isText(v.customer.name, 200)) return null;
      customer = { id: v.customer.id, name: v.customer.name };
    }
    return { name: v.name, description: v.description, customer };
  } catch {
    return null;
  }
}

/** A new project started from a won tender: typed fields filled, the rest as a new project starts; saved by the person. */
export function projectFromPrefill(base: ProjectDraft, p: ProjectPrefill): ProjectDraft {
  return { ...base, name: p.name, description: p.description, customer: p.customer ? { value: p.customer.id, label: p.customer.name } : null };
}

/** The fields that changed, as projects.update takes them (a key absent = unchanged). */
export function projectFields(d: ProjectDraft, r: Project | null) {
  const base = projectDraft(r);
  const f: Record<string, unknown> = {};
  if (d.name.trim() !== base.name) f.name = d.name.trim();
  if (d.taskLabel.trim() !== base.taskLabel) f.taskLabel = d.taskLabel.trim() || null;
  if ((d.customer?.value ?? null) !== (base.customer?.value ?? null)) f.customerId = d.customer?.value ?? null;
  if ((d.manager?.value ?? null) !== (base.manager?.value ?? null)) f.managerUserId = d.manager?.value ?? null;
  if (JSON.stringify(d.tags) !== JSON.stringify(base.tags)) f.tagIds = d.tags;
  if (d.allocated.trim() !== base.allocated) f.allocatedMinutes = parseHours(d.allocated);
  if (d.description !== base.description) f.description = d.description;
  return f;
}

export async function saveProject(client: ReturnType<typeof useApiClient>, d: ProjectDraft, r: Project | null): Promise<string> {
  const fields = projectFields(d, r);
  if (!r) {
    const content = { name: d.name.trim(), ...fields };
    delete (content as Record<string, unknown>).health;
    const { id } = await withProjectEvent('project.form.new', (clientEventId) => client.callOp(projectsCreate, { clientEventId, ...(content as { name: string }) }));
    if (d.health) await client.callOp(projectsSetHealth, { projectId: id, health: d.health as Health });
    return id;
  }
  if (Object.keys(fields).length > 0) await client.callOp(projectsUpdate, { projectId: r.id, fields });
  if (d.health !== (r.health ?? '')) await client.callOp(projectsSetHealth, { projectId: r.id, health: (d.health || null) as Health | null });
  return r.id;
}

const customerSource: Many2OneSource = {
  useOptions(text, _pick, open = true) {
    const t = text.trim();
    const q = useOp(customersList, { filters: ['active'], groupBy: null, search: t ? { field: 'name', text: t } : null, sort: { field: 'name', dir: 'asc' }, offset: 0, limit: 80, groupKey: null }, { enabled: open });
    return { options: (q.data?.rows ?? []).map((c) => ({ value: c.id, label: c.name })), loading: q.isPending };
  },
};
const memberSource: Many2OneSource = {
  useOptions(text) {
    const q = useOp(membersPick, { q: text.trim() || null });
    return { options: (q.data ?? []).map((m) => ({ value: m.userId, label: m.displayName })), loading: q.isPending };
  },
};
export function useTagOptions(): Option[] {
  const q = useOp(projectTagsList, {});
  return (q.data ?? []).map((t) => ({ value: t.id, label: t.name }));
}
function useHealthOptions(): Option[] {
  const label = useLabel();
  return HEALTHS.map((h) => ({ value: h, label: label(healthKey(h)) }));
}

type PF = FieldDef<ProjectDraft, Project>;
const fa = (id: string, o: Partial<FormAction<Project>> = {}): FormAction<Project> => ({ id, labelKey: pk(`actions.${id}`), ...o });

const isFiled = (r: Pick<Project, 'filingState'>) => r.filingState === 'archived' || r.filingState === 'removed';

function filingAction(action: 'archive' | 'restore' | 'remove', version: number): FormAction<Project> {
  const id = action === 'remove' ? 'delete' : action;
  const titleKey = pk(`actions.${id}`);
  return fa(id, {
    needs: ['projects.manage'], requiresClean: true, destructive: action === 'remove',
    confirm: {
      titleKey, confirmKey: titleKey, bodyKey: pk(`filing.${action}`),
      values: rec => ({ name: rec.name }),
    },
    run: (client, rec) => withProjectEvent(`project.filing.${rec.id}.${version}.${action}`,
      clientEventId => client.callOp(projectsSetFiling, { clientEventId, projectId: rec.id, version, action })),
    errorKeys: {
      document_linked: pk('filing.linked'), value_changed: pk('filing.changed'),
      invalid_transition: pk('errors.invalid_transition'), invalid_event: pk('errors.invalid_event'),
    },
  });
}

// A null filingState is the API's name-only projection. A missing field is
// the older response shape, used by established form and replica fixtures.
function projectGear(r: Project | null): FormAction<Project>[] {
  if (!r || r.filingState === null) return [];
  const out: FormAction<Project>[] = [];
  if (r.filingState !== 'removed') out.push(fa('timesheets', { needs: ['timesheets.log'], reads: true, dialog: ProjectLinesDialog }));
  if (!r.canManage) return out;
  if (r.filingVersion != null) out.push(filingAction(isFiled(r) ? 'restore' : 'archive', r.filingVersion));
  if (!isFiled(r)) {
    out.push(fa('duplicate', {
      needs: ['projects.manage'], requiresClean: true, opens: 'duplicate',
      confirm: { titleKey: pk('actions.duplicate'), bodyKey: pk('projectCopy.help'), confirmKey: pk('taskCopy.prepare') },
    }));
    if (r.status === 'draft' && r.filingVersion != null) out.push(filingAction('remove', r.filingVersion));
  }
  return out;
}

/** The lifecycle buttons (W8a rule 2) and their dialogs. */
export function projectActions(r: Project | null): FormAction<Project>[] {
  if (!r || r.filingState === null || isFiled(r)) return [];
  const which = lifecycleButtons(r);
  const out: FormAction<Project>[] = [];
  if (which.includes('accept')) out.push(fa('accept', { primary: true, dialog: AcceptDialog }));
  if (which.includes('close')) out.push(fa('close', { primary: true, dialog: CloseDialog }));
  if (which.includes('cancel')) out.push(fa('cancel', { dialog: CancelDialog }));
  if (which.includes('reopen'))
    out.push(
      fa('reopen', {
        confirm: { titleKey: pk('reopen.title'), bodyKey: pk('reopen.body') },
        run: (c, rec) => c.callOp(projectsReopen, { projectId: rec.id }),
        reloadOnDecided: true,
      }),
    );
  // the reference's header buttons (no portal share in the database): replica build only
  out.push(fa('shareRead', { stub: true }), fa('shareEdit', { stub: true }));
  return out;
}

export function projectSmartButtons(r: Project): SmartButton[] {
  if (r.filingState === null || r.filingState === 'removed') return [];
  const out: SmartButton[] = [{ id: 'tasks', labelKey: pk('smart.tasks'), count: r.taskCount, icon: 'inout', to: boardPath(r.id) }];
  // L8: the chantier of this project (the chantier form already links back to the project)
  if (r.sitePath) out.push({ id: 'site', labelKey: pk('smart.site'), count: null, icon: 'document', to: r.sitePath, fit: true });
  // W2-E (FAB-07.4): the production runs made for this project (every state), back from the run's "Projet" button;
  // only when there are some. runCount is null without production.manage / production.confirm, the same codes that
  // open Fabrication, so no extra needs here.
  if (r.runCount) out.push({ id: 'runs', labelKey: pk('smart.runs'), count: r.runCount, icon: 'flask', to: projectRunsPath(r.id) });
  // L8 / C2 (server needed): quotes.list, orders.list and invoices.list take no project filter, so these stay inert
  if (r.quoteCount !== null) out.push({ id: 'quotes', labelKey: pk('smart.quotes'), count: r.quoteCount, icon: 'sales', inert: true });
  if (r.orderCount !== null) out.push({ id: 'orders', labelKey: pk('smart.orders'), count: r.orderCount, icon: 'sales', inert: true });
  if (r.invoiceCount !== null) out.push({ id: 'invoices', labelKey: pk('smart.invoices'), count: r.invoiceCount, icon: 'invoice', inert: true });
  out.push({ id: 'documents', labelKey: pk('smart.documents'), count: r.documentCount, icon: 'document', inert: true });
  if (r.canManage && r.filingVersion != null) out.push({
    id: 'collaborators', labelKey: pk('smart.collaborators'), count: null, icon: 'swap', needs: ['projects.manage'],
    to: `/a/projet/projets/${r.id}?collaborators=1`,
  });
  return out;
}

/** The runs of a project in Fabrication (every state: f empty; runs.list search by the project's id). */
export const projectRunsPath = (projectId: string) => `/a/fabrication/ordres?${new URLSearchParams({ f: '', q: `project:${projectId}` }).toString()}`;

/** Where a chantier opens (Chantiers app, sites.view). */
export const sitePath = (projectId: string) => `/a/chantiers/chantiers/${encodeURIComponent(projectId)}`;

/**
 * projects.get + its chantier probe (L8): chantiers.get answers null for a project that is not a chantier or a site
 * the person may not see; asked only with sites.view, and never holds the form back (no button while it loads).
 */
function useProject(rid: string | null) {
  const q = useOp(projectsGet, { projectId: rid ?? NO_ID }, { enabled: rid !== null });
  const open = useOpenable();
  const canSites = open(sitePath(rid ?? NO_ID)) !== null;
  const site = useOp(chantiersGet, { projectId: rid ?? NO_ID }, { enabled: rid !== null && canSites });
  const path = site.data && rid ? sitePath(rid) : null;
  const data = useMemo(() => (q.data ? { ...q.data, sitePath: path } : q.data), [q.data, path]);
  return { data, isPending: q.isPending, error: q.error, refetch: () => void q.refetch() };
}

const frozenOrNew = (r: Project | null) => r !== null && isFrozen(r.status);

export const PROJECT_FORM: FormDef<Project, ProjectDraft> = {
  key: 'projet.project.form',
  editNeeds: ['projects.manage'],
  useRecord: useProject,
  recordId: (r) => r.id,
  chatter: (r) => ({ recordType: 'project', recordId: r.id }),
  chatterNeeds: ['projects.manage'],
  titleStar: true,
  titleField: { id: 'name', labelKey: pk('fields.name'), widget: 'char', required: true, placeholderKey: pk('create.placeholder'), get: (d) => d.name, set: (d, v) => ({ ...d, name: String(v ?? '') }) },
  title: (r) => r?.name ?? null,
  groupLabels: [pk('directory.sectionInfo'), pk('directory.sectionTracking')],
  toDraft: projectDraft,
  duplicate: (source, base) => ({
    ...base,
    name: source.name,
    description: source.description,
    taskLabel: source.taskLabel ?? '',
    tags: [...source.tagIds],
    allocated: formatMinutes(source.allocatedMinutes),
    customer: source.customerId && source.customerName ? { value: source.customerId, label: source.customerName } : null,
  }),
  // C1b: "Créer le projet" on a won tender (navigation state, never the URL)
  prefill: (state, base) => {
    const p = parseProjectPrefill(state);
    return p ? projectFromPrefill(base, p) : null;
  },
  validate: (d) => {
    const e: Record<string, 'required' | 'invalidNumber'> = {};
    if (!d.name.trim()) e.name = 'required';
    const m = parseHours(d.allocated);
    if (m !== null && !Number.isInteger(m)) e.allocated = 'invalidNumber';
    return e;
  },
  save: saveProject,
  saveErrorKeys: { project_closed: pk('errors.project_closed'), invalid_event: pk('errors.invalid_event') },
  canEdit: (r) => r === null || (r.filingState !== null && r.canManage && !isFiled(r) && !isFrozen(r.status)),
  status: (r) => r?.status ?? 'draft',
  steps: [
    { id: 'draft', labelKey: statusKey('draft') },
    { id: 'accepted', labelKey: statusKey('accepted') },
    { id: 'closed', labelKey: statusKey('closed') },
  ],
  extraSteps: [{ id: 'cancelled', labelKey: statusKey('cancelled') }],
  banner: (r) => isFiled(r)
    ? { tone: 'info', labelKey: r.canManage ? pk(`filing.${r.filingState}`) : pk('filing.readOnly') }
    : r.status === 'cancelled'
      ? { tone: 'danger', labelKey: pk('banner.cancelled'), text: i18n.t('banner.cancelled', { ns: 'projet', reason: r.cancelReason ?? '' }) }
      : r.status === 'closed'
        ? { tone: 'info', labelKey: pk('banner.closed') }
        : null,
  notice: ProjectCollaborators,
  smartButtons: projectSmartButtons,
  actions: (r) => projectActions(r),
  gear: projectGear,
  left: [
    { id: 'taskLabel', labelKey: pk('fields.taskLabel'), widget: 'char', get: (d) => d.taskLabel, set: (d, v) => ({ ...d, taskLabel: String(v ?? '') }), placeholderKey: pk('fields.taskLabelPlaceholder') } satisfies PF,
    { id: 'customer', labelKey: pk('fields.customer'), widget: 'many2one', opens: 'customer', source: customerSource, get: (d) => d.customer, set: (d, v) => ({ ...d, customer: (v as Option | null) ?? null }), readOnly: frozenOrNew, needs: ['partners.view'] } satisfies PF,
    { id: 'tags', labelKey: pk('fields.tags'), widget: 'tags', useOptions: useTagOptions, get: (d) => d.tags, set: (d, v) => ({ ...d, tags: v as string[] }) } satisfies PF,
  ],
  right: [
    { id: 'manager', labelKey: pk('fields.manager'), widget: 'many2one', source: memberSource, get: (d) => d.manager, set: (d, v) => ({ ...d, manager: (v as Option | null) ?? null }) } satisfies PF,
    { id: 'dates', labelKey: pk('fields.dates'), widget: 'date', get: () => null, stub: true } satisfies PF,
    { id: 'allocated', labelKey: pk('fields.allocated'), widget: 'char', get: (d) => d.allocated, set: (d, v) => ({ ...d, allocated: String(v ?? '') }), placeholderKey: pk('fields.hoursPlaceholder') } satisfies PF,
    { id: 'health', labelKey: pk('fields.health'), widget: 'selection', useOptions: useHealthOptions, get: (d) => d.health, set: (d, v) => ({ ...d, health: String(v ?? '') }) } satisfies PF,
  ],
  tabs: [
    {
      id: 'description',
      labelKey: pk('tabs.description'),
      left: [{ id: 'description', labelKey: pk('tabs.description'), widget: 'text', get: (d) => d.description, set: (d, v) => ({ ...d, description: String(v ?? '') }), placeholderKey: pk('fields.descriptionPlaceholder') } satisfies PF],
    },
    { id: 'parametres', labelKey: pk('tabs.settings'), stub: true },
    { id: 'feuilles', labelKey: pk('tabs.timesheets'), panel: ProjectLinesPanel, needs: ['timesheets.log'], when: (r) => r !== null && r.filingState !== null && r.filingState !== 'removed' },
    { id: 'bilan', labelKey: pk('tabs.bilan'), panel: BilanPanel, needs: ['costs.view'], when: (r) => r !== null && r.filingState !== null && r.canSeeCosts },
    { id: 'journal', labelKey: pk('tabs.journal'), panel: JournalPanel, needs: ['projects.manage'], when: (r) => r !== null && r.filingState !== null },
  ],
};

// ---- dialogs of the lifecycle ------------------------------------------------------------------------

/** Runs one lifecycle write: busy guard, the refusal kept for the dialog, everything read again after. */
function useLifecycle() {
  const queryClient = useQueryClient();
  const toast = useToast();
  const label = useLabel();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const sending = useRef(false);
  async function run(write: () => Promise<unknown>, onDone: () => void) {
    if (sending.current) return;
    sending.current = true;
    setBusy(true);
    setError(null);
    try {
      await write();
      await queryClient.invalidateQueries();
      toast.success(label(pk('done')));
      onDone();
    } catch (e) {
      setError(e);
      await queryClient.invalidateQueries();
    } finally {
      sending.current = false;
      setBusy(false);
    }
  }
  return { busy, error, run };
}

/** Accepter: the TTC sale price and its VAT part (typed), the budget freezes (projects.accept). */
function AcceptDialog({ rec, onClose }: { rec: Project; onClose: () => void }) {
  const label = useLabel();
  const client = useApiClient();
  const w = useLifecycle();
  const [price, setPrice] = useState('');
  const [vat, setVat] = useState('');
  const [bad, setBad] = useState(false);
  const submit = () => {
    const p = parseMoney(price);
    const v = vat.trim() ? parseMoney(vat) : 0;
    if (p === null || v === null || v > p) {
      setBad(true);
      return;
    }
    void w.run(() => client.callOp(projectsAccept, { projectId: rec.id, salePriceCentimes: p, saleVatCentimes: v }), onClose);
  };
  return (
    <Dialog
      title={label(pk('accept.title'))}
      onClose={onClose}
      buttons={[
        { label: label(pk('actions.accept')), primary: true, onClick: submit, disabled: w.busy },
        { label: label('views:dialog.cancel'), onClick: onClose },
      ]}
    >
      <p className="o-pj-dialog__text">{label(pk('accept.body'))}</p>
      <Row labelKey={pk('accept.price')}>{(id) => <input id={id} className="o-field__input" inputMode="decimal" value={price} onChange={(e) => (setPrice(e.target.value), setBad(false))} />}</Row>
      <Row labelKey={pk('accept.vat')}>{(id) => <input id={id} className="o-field__input" inputMode="decimal" value={vat} onChange={(e) => (setVat(e.target.value), setBad(false))} />}</Row>
      {bad && (
        <p className="o-field__error" role="alert">
          {label(pk('accept.invalid'))}
        </p>
      )}
      <Refusal error={w.error} />
    </Dialog>
  );
}

/** Clôturer: refused while a fabrication is open or hours wait for validation (decision 13), with the way out. */
function CloseDialog({ rec, onClose }: { rec: Project; onClose: () => void }) {
  const label = useLabel();
  const granted = usePermissions();
  const client = useApiClient();
  const w = useLifecycle();
  const blocked = w.error !== null && (w.error as { code?: string }).code === 'project_not_closable';
  return (
    <Dialog
      title={label(pk('close.title'))}
      onClose={onClose}
      buttons={[
        { label: label(pk('actions.close')), primary: true, onClick: () => void w.run(() => client.callOp(projectsClose, { projectId: rec.id }), onClose), disabled: w.busy || blocked },
        { label: label('views:dialog.cancel'), onClick: onClose },
      ]}
    >
      <p className="o-pj-dialog__text">{label(pk('close.body'))}</p>
      <Refusal error={w.error} />
      {blocked && grants(granted, ['timesheets.approve']) && (
        <Link className="o-pj-link" to={toValidatePath(rec.name)} onClick={onClose}>
          {label(pk('close.toValidate'))}
        </Link>
      )}
    </Dialog>
  );
}

/** Annuler: a reason is required (projects.cancel); a cancelled job keeps its draft hours. */
function CancelDialog({ rec, onClose }: { rec: Project; onClose: () => void }) {
  const label = useLabel();
  const client = useApiClient();
  const w = useLifecycle();
  const [reason, setReason] = useState('');
  const [missing, setMissing] = useState(false);
  const submit = () => {
    if (!reason.trim()) {
      setMissing(true);
      return;
    }
    void w.run(() => client.callOp(projectsCancel, { projectId: rec.id, reason: reason.trim() }), onClose);
  };
  return (
    <Dialog
      title={label(pk('cancel.title'))}
      onClose={onClose}
      buttons={[
        { label: label(pk('actions.cancel')), destructive: true, onClick: submit, disabled: w.busy },
        { label: label('views:dialog.cancel'), onClick: onClose },
      ]}
    >
      <Row labelKey={pk('cancel.reason')}>{(id) => <textarea id={id} className="o-field__input o-field__textarea" value={reason} onChange={(e) => (setReason(e.target.value), setMissing(false))} />}</Row>
      {missing && (
        <p className="o-field__error" role="alert">
          {label('views:form.required')}
        </p>
      )}
      <Refusal error={w.error} />
    </Dialog>
  );
}
