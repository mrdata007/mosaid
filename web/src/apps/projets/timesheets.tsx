// Feuilles de temps (Verdict PJ1 W8b): FT-02 lines, FT-03 "À valider" (tick several -> timesheets.validate), FT-10
// the line form, FT-20 per employee, and the "Feuilles de temps" tabs of the task and project forms. Rules: hours
// typed h:mm and sent as minutes, no future day (rule 6); a validated line shows a lock and no edit, 409
// immutable_row has its sentence (rule 5); overlapsSteps = a visible warning, not a block (rule 4); a line worth 0
// = orange "coût horaire non renseigné", only for cost viewers (rule 3: labourCentimes is null without costs.view).
// Totals are the server's (totals.minutes); nothing is summed here.
import { projectsList, tasksList, timesheetsAggregate, timesheetsDeleteDraft, timesheetsList, timesheetsLog, timesheetsUpdate, timesheetsValidate, type OpOutput } from '@erp/contract';
import { useQueryClient, type QueryClient } from '@tanstack/react-query';
import { useRef, useState } from 'react';
import { Link } from 'react-router';
import { useApiClient, useOp } from '../../api/query';
import { i18n } from '../../i18n';
import { Money } from '../../i18n/Money';
import { badDateIn } from '../../lib/bad-date';
import { useLabel, usePermissions } from '../../shell/context';
import { Dialog } from '../../views/dialog/Dialog';
import { Pager } from '../../views/Pager';
import { DateInput } from '../../views/form/DateInput';
import type { FieldDef, FormAction, FormDef, Many2OneSource, Option } from '../../views/form/types';
import { defineList, defineLocalList, localPage, type ColumnDef, type RowOf, type SelectionDialogProps } from '../../views/list/types';
import { formatDateValue } from '../../views/list/widgets';
import { Empty, ErrorState, Loading, useToast } from '../../views/states/states';
import { grants } from '../permissions';
import type { LabelKey } from '../registry';
import { withProjectEvent } from './events';
import { formatMinutes, isFrozen, lineErrors, missingCost, parseHours, remainingErrors, todayCasablanca, toValidatePath } from './logic';
import type { Project } from './projects';
import { employeeSource, pk, Refusal, Row, useEmployeeOptions } from './ui';

export type Line = RowOf<typeof timesheetsList>;
type Agg = OpOutput<typeof timesheetsAggregate>[number];
type EmployeeSummary = Agg & { entries: Agg[] };

export function byEmployee(lines: readonly Agg[]): EmployeeSummary[] {
  const grouped = new Map<string, EmployeeSummary>();
  for (const line of lines) {
    const summary = grouped.get(line.employeeId) ?? { ...line, minutes: 0, validatedMinutes: 0, entries: [] as Agg[] };
    summary.minutes += line.minutes;
    summary.validatedMinutes += line.validatedMinutes;
    summary.entries.push(line);
    grouped.set(line.employeeId, summary);
  }
  return [...grouped.values()].map(r => ({ ...r, projectName: r.entries.map(e => e.projectName).join(', ') }));
}
const LIST_LIMIT = 80;

export const LINE_SEARCH = {
  filters: [
    { id: 'mine', labelKey: pk('filters.myLines'), group: 1 },
    { id: 'draft', labelKey: pk('filterSets.draftLines'), group: 2 },
    { id: 'validated', labelKey: pk('filterSets.validatedLines'), group: 2 },
    { id: 'overlap', labelKey: pk('filters.overlap'), group: 3 },
  ],
  groupBys: [
    { id: 'employee', labelKey: pk('groupBy.employee') },
    { id: 'project', labelKey: pk('groupBy.project') },
    { id: 'task', labelKey: pk('groupBy.task') },
    { id: 'work_date', labelKey: pk('groupBy.date') },
    { id: 'status', labelKey: pk('groupBy.status') },
  ],
  searchFields: [
    { id: 'employee', labelKey: pk('search.employee') },
    { id: 'project', labelKey: pk('search.project') },
    { id: 'note', labelKey: pk('search.note') },
  ],
  defaultFilters: [],
  maxGroupBys: 1,
};

const STATUS_BADGE = {
  draft: { tone: 'neutral', s: 'draft', labelKey: pk('lineStatus.draft') },
  validated: { tone: 'success', s: 'ok', labelKey: pk('lineStatus.validated') },
} as const;

const lineColumns = (): ColumnDef<Line>[] => [
  { id: 'date', labelKey: pk('columns.date'), widget: 'date', value: (r) => r.workDate, sort: 'work_date', width: 110 },
  { id: 'employee', labelKey: pk('columns.employee'), widget: 'avatar', value: (r) => r.employeeName, sort: 'employee', width: 180 },
  { id: 'project', labelKey: pk('columns.project'), widget: 'text', value: (r) => r.projectName, width: 180 },
  { id: 'task', labelKey: pk('columns.task'), widget: 'text', value: (r) => r.taskTitle, width: 180 },
  { id: 'note', labelKey: pk('columns.note'), widget: 'text', value: (r) => r.note, grow: true },
  { id: 'hours', labelKey: pk('columns.hours'), widget: 'text', value: (r) => formatMinutes(r.minutes), sort: 'minutes', width: 90 },
  { id: 'labour', labelKey: pk('columns.labour'), widget: 'money', value: (r) => r.labourCentimes, width: 120, optional: 'hide', needs: ['costs.view'] },
  // rule 4: a step tap the same day (possible double count): a warning, the line stays valid
  { id: 'overlap', labelKey: pk('columns.overlap'), widget: 'badge', value: (r) => (r.overlapsSteps ? 'overlap' : null), badge: (r) => (r.overlapsSteps ? { tone: 'warning', s: 'warn', labelKey: pk('flags.overlap') } : null), width: 150 },
  // The member can also see that HR still needs to set their own hourly cost.
  { id: 'cost', labelKey: pk('columns.costFlag'), widget: 'badge', value: (r) => ((r.costPending || missingCost(r.labourCentimes)) ? 'nocost' : null), badge: (r) => ((r.costPending || missingCost(r.labourCentimes)) ? { tone: 'warning', s: 'warn', labelKey: pk(r.costPending ? 'flags.costPending' : 'flags.noCost') } : null), width: 200 },
  { id: 'status', labelKey: pk('columns.lineStatus'), widget: 'badge', value: (r) => r.status, badge: (r) => STATUS_BADGE[r.status], width: 110 },
];

/** "Valider" on the ticked lines (FT-03): the server skips the validated ones and says how many it validated. */
function ValidateDialog({ ids, onClose }: SelectionDialogProps) {
  const label = useLabel();
  const client = useApiClient();
  const queryClient = useQueryClient();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const sending = useRef(false);
  const go = async () => {
    if (sending.current) return;
    sending.current = true;
    setBusy(true);
    setError(null);
    try {
      const { validated } = await client.callOp(timesheetsValidate, { lineIds: ids });
      await queryClient.invalidateQueries();
      toast.success(i18n.t('validate.done', { ns: 'projet', count: validated }));
      onClose();
    } catch (e) {
      setError(e);
    } finally {
      sending.current = false;
      setBusy(false);
    }
  };
  return (
    <Dialog
      title={label(pk('validate.title'))}
      onClose={onClose}
      buttons={[
        { label: label(pk('actions.validate')), primary: true, onClick: () => void go(), disabled: busy },
        { label: label('views:dialog.cancel'), onClick: onClose },
      ]}
    >
      <p className="o-pj-dialog__text">{i18n.t('validate.body', { ns: 'projet', count: ids.length })}</p>
      <Refusal error={error} />
    </Dialog>
  );
}

const lineList = (
  key: string,
  defaultFilters: string[],
  emptyHelp: { titleKey: LabelKey; bodyKeys: LabelKey[] },
) =>
  defineList({
    op: timesheetsList,
    key,
    rowId: (r: Line) => r.id,
    columns: lineColumns(),
    ...(key === 'projet.toValidate' ? { openRowLabel: pk('reviewEntry'), selectionHint: pk('validate.hint') } : {}),
    selectionSummary: rows => formatMinutes(rows.reduce((total, r) => total + r.minutes, 0)),
    phoneOrder: ['employee', 'hours', 'project', 'task', 'date', 'overlap', 'cost', 'status'],
    search: { ...LINE_SEARCH, defaultFilters },
    // a day as in the date column (the server sends "2026-11-16")
    groupLabel: (by, key, label) => (by === 'work_date' && key ? formatDateValue(key) : label),
    sortFields: ['work_date', 'employee', 'minutes', 'created'],
    defaultSort: { field: 'work_date', dir: 'desc' },
    pageSize: LIST_LIMIT,
    selectionActions: [{ id: 'validate', labelKey: pk('actions.validate'), stub: false, dialog: ValidateDialog, needs: ['timesheets.approve'] }],
    actionMenu: [],
    createStub: false,
    createNeeds: ['timesheets.log'],
    emptyHelp,
  });

/** FT-02 Toutes les feuilles de temps. */
export const LINES_LIST = lineList('projet.lines', [], {
  titleKey: 'projet:listEmpty.timesheetsTitle',
  bodyKeys: ['projet:listEmpty.timesheetsHelp'],
});
/** FT-03 À valider: the drafts. */
export const TO_VALIDATE_LIST = lineList('projet.toValidate', ['draft'], {
  titleKey: 'projet:listEmpty.toValidateTitle',
  bodyKeys: ['projet:listEmpty.toValidateHelp'],
});

/** FT-20 Par employé: minutes per employee and project (timesheets.aggregate), read only. */
export const PER_EMPLOYEE_LIST = defineLocalList<typeof timesheetsAggregate, EmployeeSummary>({
  op: timesheetsAggregate,
  key: 'projet.perEmployee',
  rowId: (r) => r.employeeId,
  phoneOrder: ['employee', 'hours', 'pending', 'validated', 'project'],
  rowExpand: {
    labelKey: pk('detailByProject'),
    render: ({ row }) => <dl>{row.entries.map(entry => (
      <div className="o-summary-controls" key={entry.projectId}>
        <dt>{entry.projectName}</dt>
        <dd>{formatMinutes(entry.minutes)} {i18n.t('pendingHours', { ns: 'projet' })} {formatMinutes(entry.minutes - entry.validatedMinutes)}</dd>
      </div>
    ))}</dl>,
  },
  columns: [
    { id: 'employee', labelKey: pk('columns.employee'), widget: 'avatar', value: (r) => r.employeeName, sort: 'employee', width: 220 },
    { id: 'project', labelKey: pk('columns.project'), widget: 'text', value: (r) => r.entries.length > 1 ? `${r.entries[0]?.projectName} +${r.entries.length - 1}` : r.projectName, sort: 'project', grow: true },
    { id: 'hours', labelKey: pk('columns.hours'), widget: 'text', value: (r) => formatMinutes(r.minutes), sort: 'minutes', width: 120 },
    { id: 'pending', labelKey: pk('pendingHours'), widget: 'text', value: r => formatMinutes(r.minutes - r.validatedMinutes), width: 128 },
    { id: 'validated', labelKey: pk('columns.validatedHours'), widget: 'text', value: (r) => formatMinutes(r.validatedMinutes), width: 140 },
  ],
  page: (all, q) => {
    const needle = q.search?.field === 'project' ? q.search.text.trim().toLocaleLowerCase('fr') : '';
    const source = needle ? all.filter(line => line.projectName.toLocaleLowerCase('fr').includes(needle)) : all;
    return localPage(byEmployee(source), q, {
      search: { employee: (r) => r.employeeName, project: (r) => r.projectName },
      sort: { employee: (r) => r.employeeName, project: (r) => r.projectName, minutes: (r) => r.minutes },
    });
  },
  search: { filters: [], groupBys: [], searchFields: [{ id: 'employee', labelKey: pk('search.employee') }, { id: 'project', labelKey: pk('search.project') }], defaultFilters: [], maxGroupBys: 1 },
  sortFields: ['employee', 'project', 'minutes'],
  defaultSort: { field: 'employee', dir: 'asc' },
  pageSize: LIST_LIMIT,
  selectionActions: [],
  actionMenu: [],
  createStub: false,
  noCreate: true,
  rowOpens: false,
  emptyHelp: { titleKey: 'projet:listEmpty.perEmployeeTitle', bodyKeys: ['projet:listEmpty.perEmployeeHelp'] },
});

// ---- FT-10 line form ---------------------------------------------------------------------------------

export interface LineDraft {
  workDate: string | null;
  employee: Option | null;
  project: Option | null;
  task: Option | null;
  hours: string;
  note: string;
}

export function lineDraft(r: Line | null, today = todayCasablanca()): LineDraft {
  return {
    workDate: r?.workDate ?? today,
    employee: r ? { value: r.employeeId, label: r.employeeName } : null,
    project: r ? { value: r.projectId, label: r.projectName } : null,
    task: r?.taskId ? { value: r.taskId, label: r.taskTitle ?? '' } : null,
    hours: r ? formatMinutes(r.minutes) : '',
    note: r?.note ?? '',
  };
}

/** The changed fields of a draft line (timesheets.update: a key absent = unchanged). */
export function lineFields(d: LineDraft, r: Line) {
  const f: Record<string, unknown> = {};
  if (d.workDate && d.workDate !== r.workDate) f.workDate = d.workDate;
  if (d.employee && d.employee.value !== r.employeeId) f.employeeId = d.employee.value;
  if (d.project && d.project.value !== r.projectId) f.projectId = d.project.value;
  if ((d.task?.value ?? null) !== r.taskId) f.taskId = d.task?.value ?? null;
  const m = parseHours(d.hours);
  if (m !== null && m !== r.minutes) f.minutes = m;
  if (d.note.trim() !== r.note) f.note = d.note.trim();
  return f;
}

/** A line read from the lists already loaded (no timesheets.get op: gap), else the latest page. */
function cachedLine(qc: QueryClient, id: string): Line | undefined {
  for (const [, data] of qc.getQueriesData<OpOutput<typeof timesheetsList>>({ queryKey: [timesheetsList.name] })) {
    const hit = data?.rows.find((r) => r.id === id);
    if (hit) return hit;
  }
  return undefined;
}

const projectSource: Many2OneSource = {
  useOptions(text) {
    const t = text.trim();
    const q = useOp(projectsList, { filters: ['open'], groupBy: null, search: t ? { field: 'name', text: t } : null, sort: { field: 'name', dir: 'asc' }, offset: 0, limit: 8, groupKey: null, tagId: null });
    return { options: (q.data?.rows ?? []).map((p) => ({ value: p.id, label: p.name })), loading: q.isPending };
  },
};
const taskSource: Many2OneSource = {
  useOptions(text) {
    const t = text.trim();
    const q = useOp(tasksList, { filters: ['open'], groupBy: null, search: t ? { field: 'title', text: t } : null, sort: { field: 'title', dir: 'asc' }, offset: 0, limit: 8, groupKey: null, projectId: null, parentTaskId: null });
    return { options: (q.data?.rows ?? []).map((x) => ({ value: x.id, label: `${x.title} (${x.projectName})` })), loading: q.isPending };
  },
};

type LF = FieldDef<LineDraft, Line>;
const locked = (r: Line | null) => r !== null && !r.canEdit;

export const LINE_FORM: FormDef<Line, LineDraft> = {
  key: 'projet.line.form',
  editNeeds: ['timesheets.log'],
  useRecord(rid) {
    const qc = useQueryClient();
    const hit = rid ? cachedLine(qc, rid) : undefined;
    const q = useOp(timesheetsList, { filters: [], groupBy: null, search: null, sort: { field: 'work_date', dir: 'desc' }, offset: 0, limit: LIST_LIMIT, groupKey: null, projectId: null, taskId: null, employeeId: null, from: null, to: null }, { enabled: rid !== null && hit === undefined });
    if (hit) return { data: hit, isPending: false, error: null, refetch: () => void q.refetch() };
    return { data: q.data ? (q.data.rows.find((r) => r.id === rid) ?? null) : undefined, isPending: q.isPending, error: q.error, refetch: () => void q.refetch() };
  },
  recordId: (r) => r.id,
  title: (r) => (r ? `${r.employeeName} · ${formatDateValue(r.workDate)}` : null),
  toDraft: (r) => lineDraft(r),
  validate: (d, r) => {
    const e: Record<string, 'required' | 'invalidNumber'> = { ...lineErrors(d, todayCasablanca()) };
    if (!r && !d.project) e.project = 'required';
    return e;
  },
  async save(client, d, r) {
    if (!r) {
      const content = { employeeId: d.employee?.value ?? null, projectId: d.project!.value, taskId: d.task?.value ?? null, workDate: d.workDate!, minutes: parseHours(d.hours)!, note: d.note.trim() };
      const { id } = await withProjectEvent('timesheet.form.new', (clientEventId) => client.callOp(timesheetsLog, { clientEventId, ...content }));
      return id;
    }
    const fields = lineFields(d, r);
    if (Object.keys(fields).length > 0) await client.callOp(timesheetsUpdate, { lineId: r.id, fields });
    return r.id;
  },
  saveErrorKeys: { immutable_row: pk('errors.immutable_row'), invalid_date: pk('errors.invalid_date'), project_closed: pk('errors.project_closed'), invalid_event: pk('errors.invalid_event') },
  canEdit: (r) => r === null || r.canEdit,
  sheetBadge: (r) => (r.status === 'validated' ? { labelKey: pk('lineStatus.validated'), icon: 'lock' } : null),
  status: (r) => r?.status ?? 'draft',
  steps: [
    { id: 'draft', labelKey: pk('lineStatus.draft') },
    { id: 'validated', labelKey: pk('lineStatus.validated') },
  ],
  extraSteps: [],
  banner: (r) => (r.overlapsSteps ? { tone: 'warning', labelKey: pk('flags.overlapLong') } : (r.costPending || missingCost(r.labourCentimes)) ? { tone: 'warning', labelKey: pk(r.costPending ? 'flags.costPending' : 'flags.noCostLong') } : null),
  actions: (r) =>
    r && r.status === 'draft'
      ? [
          {
            id: 'validate',
            labelKey: pk('actions.validate'),
            primary: true,
            needs: ['timesheets.approve'],
            run: (c, rec) => c.callOp(timesheetsValidate, { lineIds: [rec.id] }),
            errorKeys: { project_closed: pk('errors.project_closed') },
          } satisfies FormAction<Line>,
        ]
      : [],
  gear: (r) =>
    r && r.canEdit
      ? [
          {
            id: 'delete',
            labelKey: pk('actions.deleteLine'),
            destructive: true,
            confirm: { titleKey: pk('deleteLine.title'), bodyKey: pk('deleteLine.body'), confirmKey: pk('deleteLine.title') },
            run: (c, rec) => c.callOp(timesheetsDeleteDraft, { lineId: rec.id }),
            errorKeys: { immutable_row: pk('errors.immutable_row') },
          },
        ]
      : [],
  left: [
    { id: 'workDate', labelKey: pk('fields.workDate'), widget: 'date', required: true, get: (d) => d.workDate, set: (d, v) => ({ ...d, workDate: (v as string | null) ?? null }), readOnly: locked } satisfies LF,
    { id: 'employee', labelKey: pk('fields.employee'), widget: 'many2one', opens: 'employee', source: employeeSource, placeholderKey: pk('fields.employeeMe'), get: (d) => d.employee, set: (d, v) => ({ ...d, employee: (v as Option | null) ?? null }), readOnly: locked } satisfies LF,
    { id: 'project', labelKey: pk('fields.project'), widget: 'many2one', opens: 'project', required: true, source: projectSource, get: (d) => d.project, set: (d, v) => ({ ...d, project: (v as Option | null) ?? null, task: null }), readOnly: locked } satisfies LF,
    { id: 'task', labelKey: pk('fields.task'), widget: 'many2one', opens: 'project_task', source: taskSource, get: (d) => d.task, set: (d, v) => ({ ...d, task: (v as Option | null) ?? null }), readOnly: locked } satisfies LF,
  ],
  right: [
    { id: 'hours', labelKey: pk('fields.hours'), widget: 'char', required: true, placeholderKey: pk('fields.hoursPlaceholder'), get: (d) => d.hours, set: (d, v) => ({ ...d, hours: String(v ?? '') }), readOnly: locked } satisfies LF,
    { id: 'note', labelKey: pk('fields.note'), widget: 'char', get: (d) => d.note, set: (d, v) => ({ ...d, note: String(v ?? '') }), readOnly: locked } satisfies LF,
    { id: 'labour', labelKey: pk('columns.labour'), widget: 'money', get: (_d, r) => r?.labourCentimes ?? null, readOnly: () => true, needs: ['costs.view'], hidden: (r) => r === null || r.labourCentimes === null } satisfies LF,
    { id: 'validatedBy', labelKey: pk('fields.validatedBy'), widget: 'char', get: (_d, r) => r?.validatedByName ?? null, readOnly: () => true, hidden: (r) => r === null || r.status !== 'validated' } satisfies LF,
  ],
  tabs: [],
};

// ---- the "Feuilles de temps" tabs ---------------------------------------------------------------------

const LINES_INPUT = { groupBy: null, search: null, sort: { field: 'work_date', dir: 'desc' }, offset: 0, limit: LIST_LIMIT, groupKey: null, employeeId: null, from: null, to: null } as const;

/** The lines table of a tab: lock on validated lines, the flags, the server's total. */
function LinesTable({ answer, onDelete }: { answer: OpOutput<typeof timesheetsList>; onDelete?: ((l: Line) => void) | undefined }) {
  const label = useLabel();
  const granted = usePermissions();
  const costs = grants(granted, ['costs.view']);
  return (
    <div className="o-pj-table-wrap" tabIndex={0}>
      <table className="o-pj-lines">
        <thead>
          <tr>
            <th>{label(pk('columns.date'))}</th>
            <th>{label(pk('columns.employee'))}</th>
            <th>{label(pk('columns.note'))}</th>
            <th className="o-pj-num">{label(pk('columns.hours'))}</th>
            {costs && <th className="o-pj-num">{label(pk('columns.labour'))}</th>}
            <th />
          </tr>
        </thead>
        <tbody>
          {answer.rows.map((l) => (
            <tr key={l.id} data-status={l.status}>
              <td dir="ltr">{formatDateValue(l.workDate)}</td>
              <td>{l.employeeName}</td>
              <td>
                {l.note}
                {l.overlapsSteps && <span className="o-pj-flag" data-tone="warning">{label(pk('flags.overlap'))}</span>}
                {(l.costPending || (costs && missingCost(l.labourCentimes))) && <span className="o-pj-flag" data-tone="warning">{label(pk(l.costPending ? 'flags.costPending' : 'flags.noCost'))}</span>}
              </td>
              <td className="o-pj-num" dir="ltr">
                {formatMinutes(l.minutes)}
              </td>
              {costs && <td className="o-pj-num">{l.labourCentimes !== null && <Money centimes={l.labourCentimes} />}</td>}
              <td className="o-pj-lines__end">
                {l.status === 'validated' ? (
                  <span className="o-pj-lock" role="img" aria-label={label(pk('lineStatus.validated'))} title={label(pk('lineStatus.validated'))} />
                ) : (
                  l.canEdit &&
                  onDelete && (
                    <button type="button" className="o-btn o-btn--link o-pj-lines__delete" onClick={() => onDelete(l)}>
                      {label(pk('actions.deleteLine'))}
                    </button>
                  )
                )}
              </td>
            </tr>
          ))}
        </tbody>
        <tfoot>
          <tr>
            <td colSpan={3}>{label(pk('lines.total'))}</td>
            <td className="o-pj-num" dir="ltr">
              {formatMinutes(answer.totals.minutes)}
            </td>
            {costs && <td />}
            <td />
          </tr>
        </tfoot>
      </table>
    </div>
  );
}

/** PR-30 "Feuilles de temps" of a task: its lines and a line to log (timesheets.log, one event per new line). */
export function TaskLinesPanel({ rec }: { rec: { id: string; projectId: string; projectStatus?: string } }) {
  const label = useLabel();
  const granted = usePermissions();
  const client = useApiClient();
  const queryClient = useQueryClient();
  const toast = useToast();
  const q = useOp(timesheetsList, { ...LINES_INPUT, filters: [], projectId: null, taskId: rec.id });
  const employees = useEmployeeOptions();
  const today = todayCasablanca();
  const [draft, setDraft] = useState({ workDate: today as string | null, hours: '', note: '', employee: '' });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const [eventKey, setEventKey] = useState(() => `timesheet.task:${crypto.randomUUID()}`);
  const canLog = grants(granted, ['timesheets.log']) && rec.projectStatus !== 'closed' && rec.projectStatus !== 'cancelled';
  const canOthers = grants(granted, ['tasks.manage']);
  // G12: a corrected value clears its message (and an old refusal) at once, not only at the next "Ajouter"
  const edit = (next: typeof draft) => {
    setDraft(next);
    setError(null);
    if (Object.keys(errors).length) setErrors(remainingErrors(errors, lineErrors(next, today)));
  };

  const log = async () => {
    const errs = lineErrors(draft, today);
    setErrors(errs);
    if (Object.keys(errs).length || busy) return;
    setBusy(true);
    setError(null);
    try {
      await withProjectEvent(eventKey, (clientEventId) =>
        client.callOp(timesheetsLog, { clientEventId, employeeId: draft.employee || null, projectId: rec.projectId, taskId: rec.id, workDate: draft.workDate!, minutes: parseHours(draft.hours)!, note: draft.note.trim() }),
      );
      setEventKey(`timesheet.task:${crypto.randomUUID()}`);
      setDraft({ ...draft, hours: '', note: '' });
      await queryClient.invalidateQueries();
      toast.success(label(pk('lines.logged')));
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  };
  const remove = async (l: Line) => {
    setError(null);
    try {
      await client.callOp(timesheetsDeleteDraft, { lineId: l.id });
      await queryClient.invalidateQueries();
    } catch (e) {
      setError(e);
    }
  };

  return (
    <div className="o-pj-tab">
      {q.isPending ? <Loading rows={3} /> : q.isError ? <ErrorState error={q.error} onRetry={() => void q.refetch()} /> : q.data.rows.length === 0 ? <Empty help={label(pk('lines.empty'))} /> : <LinesTable answer={q.data} onDelete={(l) => void remove(l)} />}
      {canLog && (
        <form
          className="o-pj-log"
          aria-label={label(pk('lines.add'))}
          onSubmit={(e) => {
            e.preventDefault();
            if (!badDateIn(e.currentTarget)) void log();
          }}
        >
          <Row labelKey={pk('fields.workDate')}>{(id) => <DateInput id={id} value={draft.workDate} invalid={!!errors.workDate} onChange={(v) => edit({ ...draft, workDate: v })} />}</Row>
          {canOthers && (
            <Row labelKey={pk('fields.employee')}>
              {(id) => (
                <select id={id} className="o-field__input" value={draft.employee} onChange={(e) => edit({ ...draft, employee: e.target.value })}>
                  <option value="">{label(pk('fields.employeeMe'))}</option>
                  {employees.map((o) => (
                    <option key={o.value} value={o.value}>
                      {o.label}
                    </option>
                  ))}
                </select>
              )}
            </Row>
          )}
          <Row labelKey={pk('fields.hours')}>
            {(id) => <input id={id} className="o-field__input" inputMode="numeric" placeholder={label(pk('fields.hoursPlaceholder'))} aria-invalid={!!errors.hours || undefined} value={draft.hours} onChange={(e) => edit({ ...draft, hours: e.target.value })} />}
          </Row>
          <Row labelKey={pk('fields.note')}>{(id) => <input id={id} className="o-field__input" value={draft.note} onChange={(e) => edit({ ...draft, note: e.target.value })} />}</Row>
          {(errors.workDate || errors.hours) && (
            <p className="o-field__error" role="alert">
              {label(errors.workDate === 'invalidNumber' ? pk('errors.future') : errors.hours === 'invalidNumber' ? pk('errors.hours') : 'views:form.required')}
            </p>
          )}
          <button type="submit" className="o-btn o-btn--primary" disabled={busy}>
            {label(pk('lines.add'))}
          </button>
        </form>
      )}
      <Refusal error={error} />
    </div>
  );
}

export function ProjectLinesDialog({ rec, onClose }: { rec: Project; onClose: () => void }) {
  const label = useLabel();
  return (
    <Dialog title={label(pk('actions.timesheets'))} onClose={onClose}
      buttons={[{ label: i18n.t('dialog.close', { ns: 'views' }), onClick: onClose }]}>
      <strong><bdi>{rec.name}</bdi></strong>
      <ProjectLinesPanel key={rec.id} rec={rec} />
    </Dialog>
  );
}

/** The project's "Feuilles de temps" tab: every line of the job and the way to "À valider". */
export function ProjectLinesPanel({ rec }: { rec: Project }) {
  const label = useLabel();
  const granted = usePermissions();
  const [page, setPage] = useState(1);
  const q = useOp(timesheetsList, { ...LINES_INPUT, offset: (page - 1) * LIST_LIMIT, filters: [], projectId: rec.id, taskId: null });
  return (
    <div className="o-pj-tab">
      {q.isPending ? <Loading rows={3} /> : q.isError ? <ErrorState error={q.error} onRetry={() => void q.refetch()} /> : q.data.rows.length === 0 ? <Empty help={label(pk('lines.empty'))} /> : <LinesTable answer={q.data} />}
      {q.data && (page > 1 || q.data.total > LIST_LIMIT) && (
        <Pager page={page} pageSize={LIST_LIMIT} total={q.data.total} onPage={setPage} />
      )}
      {!isFrozen(rec.status) && grants(granted, ['timesheets.approve']) && (
        <Link className="o-pj-link" to={toValidatePath(rec.name)}>
          {label(pk('lines.toValidate'))}
        </Link>
      )}
    </div>
  );
}
