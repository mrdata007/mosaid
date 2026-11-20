// Projets › Tâches (catalogue projet.md PR-20 list, PR-21 kanban, PR-23 calendar, PR-30 / PR-31 task form; Verdict
// PJ1 W8a). Every member reads; tasks.manage writes (the server's canEdit says it per task: a closed or cancelled
// project is read-only, 409 project_closed). The state is a pill of its own (tasks.set_state); assignees are
// employees with their faces (rule 5). Sub-tasks: one level, added from the parent's tab. "Lancer" (the timer),
// the favourite star and the Gantt are stubs (replica build only).
import { projectsList, tasksCalendar, tasksCreate, tasksGet, tasksList, tasksSetState, tasksUpdate, type OpOutput } from '@erp/contract';
import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Link } from 'react-router';
import { useApiClient, useOp } from '../../api/query';
import { useLabel } from '../../shell/context';
import type { CalendarViewDef } from '../../views/analysis/types';
import type { FieldDef, FormDef, Many2OneSource, Option } from '../../views/form/types';
import { defineKanban } from '../../views/kanban/types';
import { defineList, type ColumnDef, type RowOf } from '../../views/list/types';
import { Empty, ErrorState, Loading } from '../../views/states/states';
import { withProjectEvent } from './events';
import { formatMinutes, parseHours, stateKey, TASK_STATES, type TaskStateId } from './logic';
import { useTagOptions } from './projects';
import { TaskLinesPanel } from './timesheets';
import { pk, Refusal, StateDot, useEmployeeOptions } from './ui';

export type Task = NonNullable<OpOutput<typeof tasksGet>>;
type TaskRow = RowOf<typeof tasksList>;
const NO_ID = '00000000-0000-4000-8000-000000000000';

const STATE_BADGE: Record<TaskStateId, { tone: 'neutral' | 'warning' | 'success' | 'danger' | 'info'; s: 'info' | 'warn' | 'ok' | 'danger' }> = {
  in_progress: { tone: 'info', s: 'info' },
  changes_requested: { tone: 'warning', s: 'warn' },
  approved: { tone: 'success', s: 'ok' },
  done: { tone: 'success', s: 'ok' },
  cancelled: { tone: 'danger', s: 'danger' },
};
const stateBadge = (s: TaskStateId) => ({ ...STATE_BADGE[s], labelKey: stateKey(s) });

export const TASK_SEARCH = {
  filters: [
    { id: 'mine', labelKey: pk('filters.myTasks'), group: 1 },
    { id: 'unassigned', labelKey: pk('filters.unassigned'), group: 1 },
    { id: 'high', labelKey: pk('filters.high'), group: 2 },
    { id: 'late', labelKey: pk('filters.late'), group: 3 },
    { id: 'open', labelKey: pk('filters.openTasks'), group: 4 },
    { id: 'closed', labelKey: pk('filters.closedTasks'), group: 4 },
    { id: 'archived', labelKey: pk('filters.archived'), group: 5 },
  ],
  groupBys: [
    { id: 'assignees', labelKey: pk('groupBy.assignees'), stub: true as const },
    { id: 'stage', labelKey: pk('groupBy.stage') },
    { id: 'project', labelKey: pk('groupBy.project') },
    { id: 'state', labelKey: pk('groupBy.state') },
    { id: 'priority', labelKey: pk('groupBy.priority') },
  ],
  searchFields: [
    { id: 'title', labelKey: pk('search.title') },
    { id: 'project', labelKey: pk('search.project') },
  ],
  defaultFilters: ['open'],
  maxGroupBys: 1,
};

const taskColumns: ColumnDef<TaskRow>[] = [
  { id: 'star', labelKey: pk('columns.favourite'), widget: 'star', value: () => null, width: 40, stub: true },
  { id: 'title', labelKey: pk('columns.title'), widget: 'text', value: (r) => r.title, sort: 'title', grow: true, strong: true },
  { id: 'project', labelKey: pk('columns.project'), widget: 'text', value: (r) => r.projectName, width: 180 },
  { id: 'assignees', labelKey: pk('columns.assignees'), widget: 'text', value: (r) => r.assignees.map((a) => a.name).join(', '), width: 180 },
  { id: 'spent', labelKey: pk('columns.spent'), widget: 'text', value: (r) => formatMinutes(r.spentMinutes), width: 110 },
  { id: 'planned', labelKey: pk('columns.planned'), widget: 'text', value: (r) => formatMinutes(r.plannedMinutes), width: 110, optional: 'hide' },
  { id: 'deadline', labelKey: pk('columns.deadline'), widget: 'date', value: (r) => r.deadline, sort: 'deadline', width: 110, optional: 'show' },
  { id: 'stage', labelKey: pk('columns.stage'), widget: 'text', value: (r) => r.stageName, width: 130 },
  { id: 'state', labelKey: pk('columns.state'), widget: 'badge', value: (r) => r.state, badge: (r) => stateBadge(r.state), width: 160 },
];

const taskList = (key: string, defaultFilters: string[]) =>
  defineList({
    op: tasksList,
    key,
    rowId: (r: TaskRow) => r.id,
    columns: taskColumns,
    search: { ...TASK_SEARCH, defaultFilters },
    sortFields: ['position', 'deadline', 'priority', 'created', 'title'],
    defaultSort: { field: 'position', dir: 'asc' },
    pageSize: 80,
    selectionActions: [],
    actionMenu: [],
    createStub: false,
    createNeeds: ['tasks.manage'],
  });

/** PR-20 Toutes les tâches (default facet "Tâches ouvertes"). */
export const TACHES_LIST = taskList('projet.taches', ['open']);
/** Mes tâches: assigned to my employee. */
export const MES_TACHES_LIST = taskList('projet.mesTaches', ['mine', 'open']);

const kanbanOf = (list: typeof TACHES_LIST) =>
  defineKanban({
    list,
    title: (r) => r.title,
    subtitle: (r) => [r.projectName, r.deadline ? r.deadline.split('-').reverse().join('/') : ''].filter(Boolean).join(' · '),
    badge: (r) => stateBadge(r.state),
    groupLabelKey: (g, key) => (key !== null && g === 'state' ? stateKey(key as TaskStateId) : g === 'priority' ? pk(`priority.${key ?? '0'}`) : null),
  });
/** PR-21 (all tasks as cards; the board of one project by stage is board.tsx). */
export const TACHES_KANBAN = kanbanOf(TACHES_LIST);
export const MES_TACHES_KANBAN = kanbanOf(MES_TACHES_LIST);

type CalRow = OpOutput<typeof tasksCalendar>[number];
/** PR-23 "Tâches par échéance" (tasks.calendar, at most 92 days per request). */
export const TACHES_CALENDAR: CalendarViewDef<CalRow> = {
  search: { ...TASK_SEARCH, defaultFilters: [] },
  prefsKey: 'projet.taches.calendar',
  op: tasksCalendar,
  input: (p) => ({ from: p.from, to: p.to, projectId: null }),
  opFilters: [],
  maxDays: 92,
  rows: (answer) => ({ rows: answer as CalRow[], truncated: false }),
  rowId: (r) => r.id,
  date: (r) => r.deadline,
  label: (r) => `${r.title} · ${r.projectName}`,
  tone: (r) => STATE_BADGE[r.state].tone,
};

// ---- PR-30 / PR-31 task form -------------------------------------------------------------------------

export interface TaskDraft {
  title: string;
  project: Option | null;
  assignees: string[];
  tags: string[];
  deadline: string | null;
  planned: string;
  priority: boolean;
  description: string;
  state: TaskStateId;
}

export function taskDraft(r: Task | null): TaskDraft {
  return {
    title: r?.title ?? '',
    project: r ? { value: r.projectId, label: r.projectName } : null,
    assignees: r?.assignees.map((a) => a.employeeId) ?? [],
    tags: r?.tagIds ?? [],
    deadline: r?.deadline ?? null,
    planned: formatMinutes(r?.plannedMinutes ?? null),
    priority: (r?.priority ?? 0) === 1,
    description: r?.description ?? '',
    state: r?.state ?? 'in_progress',
  };
}

/** The changed fields (tasks.update: a key absent = unchanged; the sets replace). */
export function taskFields(d: TaskDraft, r: Task) {
  const base = taskDraft(r);
  const f: Record<string, unknown> = {};
  if (d.title.trim() !== base.title) f.title = d.title.trim();
  if (JSON.stringify(d.assignees) !== JSON.stringify(base.assignees)) f.assigneeIds = d.assignees;
  if (JSON.stringify(d.tags) !== JSON.stringify(base.tags)) f.tagIds = d.tags;
  if (d.deadline !== base.deadline) f.deadline = d.deadline;
  if (d.planned.trim() !== base.planned) f.plannedMinutes = parseHours(d.planned);
  if (d.priority !== base.priority) f.priority = d.priority ? 1 : 0;
  if (d.description !== base.description) f.description = d.description;
  return f;
}

const projectSource: Many2OneSource = {
  useOptions(text) {
    const t = text.trim();
    const q = useOp(projectsList, { filters: ['open'], groupBy: null, search: t ? { field: 'name', text: t } : null, sort: { field: 'name', dir: 'asc' }, offset: 0, limit: 8, groupKey: null, tagId: null });
    return { options: (q.data?.rows ?? []).map((p) => ({ value: p.id, label: p.name })), loading: q.isPending };
  },
};
function useStateOptions(): Option[] {
  const label = useLabel();
  return TASK_STATES.map((s) => ({ value: s, label: label(stateKey(s)) }));
}

type TF = FieldDef<TaskDraft, Task>;

export const TASK_FORM: FormDef<Task, TaskDraft> = {
  key: 'projet.task.form',
  editNeeds: ['tasks.manage'],
  useRecord(rid) {
    const q = useOp(tasksGet, { taskId: rid ?? NO_ID }, { enabled: rid !== null });
    return { data: q.data, isPending: q.isPending, error: q.error, refetch: () => void q.refetch() };
  },
  recordId: (r) => r.id,
  chatter: (r) => ({ recordType: 'project_task', recordId: r.id }),
  titleStar: true,
  titleField: { id: 'title', labelKey: pk('fields.title'), widget: 'char', required: true, placeholderKey: pk('fields.titlePlaceholder'), get: (d) => d.title, set: (d, v) => ({ ...d, title: String(v ?? '') }) },
  title: (r) => r?.title ?? null,
  toDraft: taskDraft,
  validate: (d, r) => {
    const e: Record<string, 'required' | 'invalidNumber'> = {};
    if (!d.title.trim()) e.title = 'required';
    if (!r && !d.project) e.project = 'required';
    const m = parseHours(d.planned);
    if (m !== null && !Number.isInteger(m)) e.planned = 'invalidNumber';
    return e;
  },
  async save(client, d, r) {
    if (!r) {
      const content = {
        projectId: d.project!.value,
        stageId: null,
        title: d.title.trim(),
        assigneeIds: d.assignees,
        tagIds: d.tags,
        deadline: d.deadline,
        plannedMinutes: parseHours(d.planned),
        priority: (d.priority ? 1 : 0) as 0 | 1,
        description: d.description,
      };
      const { id } = await withProjectEvent('task.form.new', (clientEventId) => client.callOp(tasksCreate, { clientEventId, ...content }));
      if (d.state !== 'in_progress') await client.callOp(tasksSetState, { taskId: id, state: d.state });
      return id;
    }
    const fields = taskFields(d, r);
    if (Object.keys(fields).length > 0) await client.callOp(tasksUpdate, { taskId: r.id, fields });
    if (d.state !== r.state) await client.callOp(tasksSetState, { taskId: r.id, state: d.state });
    return r.id;
  },
  saveErrorKeys: { project_closed: pk('errors.project_closed'), invalid_event: pk('errors.invalid_event') },
  canEdit: (r) => r === null || r.canEdit,
  status: () => '',
  steps: [],
  extraSteps: [],
  smartButtons: () => [{ id: 'documents', labelKey: pk('smart.documents'), count: null, icon: 'document', stub: true }],
  actions: (r) => (r ? [{ id: 'start', labelKey: pk('actions.start'), primary: true, stub: true }] : []),
  gear: (r) => (r ? [{ id: 'archive', labelKey: pk('actions.archive'), stub: true }, { id: 'duplicate', labelKey: pk('actions.duplicate'), stub: true }] : []),
  left: [
    { id: 'project', labelKey: pk('fields.project'), widget: 'many2one', opens: 'project', required: true, source: projectSource, get: (d) => d.project, set: (d, v) => ({ ...d, project: (v as Option | null) ?? null }), readOnly: (r) => r !== null } satisfies TF,
    { id: 'parent', labelKey: pk('fields.parent'), widget: 'char', get: (_d, r) => r?.parentTitle ?? null, readOnly: () => true, hidden: (r) => !r?.parentTitle } satisfies TF,
    { id: 'assignees', labelKey: pk('fields.assignees'), widget: 'tags', useOptions: useEmployeeOptions, get: (d) => d.assignees, set: (d, v) => ({ ...d, assignees: v as string[] }) } satisfies TF,
    { id: 'tags', labelKey: pk('fields.tags'), widget: 'tags', useOptions: useTagOptions, get: (d) => d.tags, set: (d, v) => ({ ...d, tags: v as string[] }) } satisfies TF,
  ],
  right: [
    { id: 'state', labelKey: pk('fields.state'), widget: 'selection', useOptions: useStateOptions, get: (d) => d.state, set: (d, v) => ({ ...d, state: ((v as string | null) ?? 'in_progress') as TaskStateId }) } satisfies TF,
    { id: 'planned', labelKey: pk('fields.planned'), widget: 'char', placeholderKey: pk('fields.hoursPlaceholder'), get: (d) => d.planned, set: (d, v) => ({ ...d, planned: String(v ?? '') }) } satisfies TF,
    { id: 'spent', labelKey: pk('fields.spent'), widget: 'char', get: (_d, r) => formatMinutes(r?.spentMinutes ?? null), readOnly: () => true, hidden: (r) => r === null } satisfies TF,
    { id: 'deadline', labelKey: pk('fields.deadline'), widget: 'date', get: (d) => d.deadline, set: (d, v) => ({ ...d, deadline: (v as string | null) ?? null }) } satisfies TF,
    { id: 'priority', labelKey: pk('fields.priority'), widget: 'boolean', get: (d) => d.priority, set: (d, v) => ({ ...d, priority: v === true }) } satisfies TF,
  ],
  tabs: [
    {
      id: 'description',
      labelKey: pk('tabs.description'),
      left: [{ id: 'description', labelKey: pk('tabs.description'), widget: 'text', get: (d) => d.description, set: (d, v) => ({ ...d, description: String(v ?? '') }), placeholderKey: pk('fields.taskDescriptionPlaceholder') } satisfies TF],
    },
    { id: 'feuilles', labelKey: pk('tabs.timesheets'), panel: TaskLinesPanel, needs: ['timesheets.log'], when: (r) => r !== null },
    { id: 'soustaches', labelKey: pk('tabs.subtasks'), panel: SubtasksPanel, when: (r) => r !== null && r.parentTaskId === null },
  ],
};

/** PR-30 "Sous-tâches": the children of a task (one level) and a title to add one (tasks.create parentTaskId). */
export function SubtasksPanel({ rec }: { rec: Task }) {
  const label = useLabel();
  const client = useApiClient();
  const queryClient = useQueryClient();
  const q = useOp(tasksList, { filters: [], groupBy: null, search: null, sort: { field: 'position', dir: 'asc' }, offset: 0, limit: 80, groupKey: null, projectId: rec.projectId, parentTaskId: rec.id });
  const [title, setTitle] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [eventKey, setEventKey] = useState(() => `task.sub:${crypto.randomUUID()}`);
  const add = async () => {
    if (!title.trim() || busy) return;
    setBusy(true);
    setError(null);
    try {
      await withProjectEvent(eventKey, (clientEventId) => client.callOp(tasksCreate, { clientEventId, projectId: rec.projectId, stageId: null, title: title.trim(), parentTaskId: rec.id }));
      setEventKey(`task.sub:${crypto.randomUUID()}`);
      setTitle('');
      await queryClient.invalidateQueries();
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="o-pj-tab">
      {q.isPending ? (
        <Loading rows={2} />
      ) : q.isError ? (
        <ErrorState error={q.error} onRetry={() => void q.refetch()} />
      ) : q.data.rows.length === 0 ? (
        <Empty help={label(pk('subtasks.empty'))} />
      ) : (
        <ul className="o-pj-subtasks">
          {q.data.rows.map((s) => (
            <li key={s.id}>
              <StateDot state={s.state} />
              <Link to={`/a/projet/taches/${s.id}`}>{s.title}</Link>
              <span className="o-pj-muted">{s.stageName}</span>
            </li>
          ))}
        </ul>
      )}
      {rec.canEdit && (
        <form
          className="o-pj-inline"
          onSubmit={(e) => {
            e.preventDefault();
            void add();
          }}
        >
          <input className="o-field__input" aria-label={label(pk('subtasks.title'))} placeholder={label(pk('fields.titlePlaceholder'))} value={title} onChange={(e) => setTitle(e.target.value)} />
          <button type="submit" className="o-btn o-btn--secondary" disabled={busy || !title.trim()}>
            {label(pk('subtasks.add'))}
          </button>
        </form>
      )}
      <Refusal error={error} />
    </div>
  );
}
