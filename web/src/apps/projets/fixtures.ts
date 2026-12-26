// Invented Projets "server" for tests and Playwright (no company data): three projects (accepted, draft, closed),
// their stages, tasks with a sub-task, employees (one without an hourly cost), timesheet lines in both states, the
// owner's sheet, cost lines and the journal. Every answer goes through the op's output schema (fixture() / the
// transport), so it cannot drift from the contract. What it derives (positions after a drag, labour of validated
// lines, the sheet's totals) stands in for the database in tests only: the screens never compute them. Creates with
// a clientEventId replay as the database does (0066: same id + same content -> same id; other content ->
// invalid_event). Rights follow the caller's codes (`codes`), as the database checks them.
import {
  customersList,
  employeesFaces,
  projectsAccept,
  projectsAggregate,
  projectsCancel,
  projectsClose,
  projectsCostLines,
  projectsCreate,
  projectsGet,
  projectsJournal,
  projectsList,
  projectsReopen,
  projectsSetCostKind,
  projectsSetHealth,
  projectsSheet,
  projectsUpdate,
  projectTagsList,
  projectTagsSave,
  taskStagesList,
  taskStagesReorder,
  taskStagesSave,
  tasksAggregate,
  tasksArchive,
  tasksAssign,
  tasksCalendar,
  tasksCreate,
  tasksGet,
  tasksList,
  tasksSetStage,
  tasksSetState,
  tasksUpdate,
  timesheetsAggregate,
  timesheetsDeleteDraft,
  timesheetsList,
  timesheetsLog,
  timesheetsUpdate,
  timesheetsValidate,
  type OpInput,
  type OpOutput,
} from '@erp/contract';
import { fixture, type Answer, type FixtureEntry } from '../../api/transport';
import { DEMO_MEMBERS } from '../chatter-fixtures';
import { DEMO_USER_ID } from '../fixtures';

const id = (block: string, n: number) => `00000000-0000-4000-${block}-${String(n).padStart(12, '0')}`;
export const projId = (n: number) => id('8070', n);
export const stageId = (n: number) => id('8071', n);
export const taskId = (n: number) => id('8072', n);
export const empId = (n: number) => id('8073', n);
export const lineId = (n: number) => id('8074', n);
export const tagId = (n: number) => id('8075', n);
export const costId = (n: number) => id('8076', n);
const custId = (n: number) => id('8077', n);
const PHOTO = 'web:placeholder';

export type ProjectRec = NonNullable<OpOutput<typeof projectsGet>>;
type ProjectListRow = OpOutput<typeof projectsList>['rows'][number];
type Stage = OpOutput<typeof taskStagesList>[number] & { projectId: string };
type TaskRec = NonNullable<OpOutput<typeof tasksGet>>;
type Line = OpOutput<typeof timesheetsList>['rows'][number];
type CostLine = OpOutput<typeof projectsCostLines>[number];
type JournalItem = OpOutput<typeof projectsJournal>[number] & { projectId: string };
type Sheet = OpOutput<typeof projectsSheet>;

/** The owner's codes for the Projets ops (every check of 0066 passes). */
export const OWNER_CODES = [
  'projects.manage',
  'projects.close',
  'projects.assign_run',
  'costs.view',
  'tasks.manage',
  'timesheets.log',
  'timesheets.approve',
  'sales.view',
  'sale_prices.view',
  'partners.view',
  'drive.view',
  'chatter.post',
];
/** Template roles of db/src/permissions.ts, Projets codes only (admin: no costs.view; production: tasks + hours). */
export const ROLE_CODES = {
  owner: OWNER_CODES,
  admin: OWNER_CODES.filter((c) => c !== 'costs.view'),
  production: ['tasks.manage', 'timesheets.log', 'timesheets.approve', 'chatter.post', 'drive.view'],
  ventes: ['sales.view', 'sale_prices.view', 'partners.view', 'chatter.post', 'drive.view'],
} as const;

export const EMPLOYEES = [
  { id: empId(1), displayName: 'Samir Démo', facePhotoPath: PHOTO, userId: DEMO_USER_ID, hourly: 6000 },
  { id: empId(2), displayName: 'Rachid Ouazzani', facePhotoPath: PHOTO, userId: null, hourly: 4500 },
  // no hourly cost: his lines are worth 0 (W8b rule 3: the orange flag)
  { id: empId(3), displayName: 'Hamid Tazi', facePhotoPath: PHOTO, userId: null, hourly: 0 },
];

export const CUSTOMERS = [
  { id: custId(1), name: 'Client Démo Anfa' },
  { id: custId(2), name: 'Client Démo Agdal' },
];

export const TAGS = [
  { id: tagId(1), name: 'Cuisine', color: 2 },
  { id: tagId(2), name: 'Urgent', color: 1 },
];

export interface ProjetsOptions {
  /** The caller's codes (default: the owner's). */
  codes?: readonly string[];
  /** Casablanca today (a line after it is refused). */
  today?: string;
  /** No project at all (the empty state). */
  empty?: boolean;
  /** 0730: optional cost-basis markers per project id. */
  costBasisMarkers?: Record<string, { marker: 'ttc_before_switch' | 'restated_at_switch'; switchDate: string }>;
  /** 0730: extra cost lines appended to projects.cost_lines (e.g. 'cost_basis_switch'). */
  extraCostLines?: CostLine[];
  attendanceLabourCentimes?: Record<string, number>;
}

const at = (day: string, h: number, m = 0) => `${day}T${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:00.000Z`;

export function projetsServer(opts: ProjetsOptions = {}) {
  const codes = new Set(opts.codes ?? OWNER_CODES);
  const today = opts.today ?? '2026-11-18';
  const has = (c: string) => codes.has(c);
  const me = EMPLOYEES[0]!;
  let clock = Date.UTC(2026, 10, 18, 9, 0);
  const now = () => new Date((clock += 60_000)).toISOString();
  const events = new Map<string, { content: string; answer: unknown }>();
  const calls: { name: string; input: unknown }[] = [];
  let nTask = 50;
  let nLine = 50;
  let nStage = 50;
  let nProject = 50;
  let nTag = 50;
  let nItem = 100;

  type P = Omit<ProjectRec, 'spentMinutes' | 'openTaskCount' | 'taskCount' | 'canManage' | 'canClose' | 'canManageTasks' | 'canSeeCosts'>;
  const project = (n: number, name: string, status: P['status'], extra: Partial<P> = {}): P => ({
    id: projId(n),
    number: n,
    year: 2026,
    name,
    photoPath: PHOTO,
    status,
    health: null,
    customerId: null,
    customerName: null,
    managerUserId: DEMO_USER_ID,
    managerName: DEMO_MEMBERS[0]!.displayName,
    allocatedMinutes: null,
    tagIds: [],
    acceptedAt: status === 'draft' ? null : at('2026-11-02', 9),
    closedAt: status === 'closed' ? at('2026-11-10', 17) : null,
    createdAt: at('2026-11-01', 9, n),
    costBasisMarker: opts.costBasisMarkers?.[projId(n)]?.marker ?? null,
    costBasisSwitchDate: opts.costBasisMarkers?.[projId(n)]?.switchDate ?? null,
    description: '',
    taskLabel: null,
    cancelReason: null,
    salePriceCentimes: null,
    saleVatCentimes: null,
    quoteCount: 1,
    orderCount: 1,
    invoiceCount: 0,
    documentCount: 0,
    runCount: 0,
    ...extra,
  });
  const projects: P[] = opts.empty
    ? []
    : [
        project(1, 'Cuisine villa Anfa', 'accepted', {
          customerId: CUSTOMERS[0]!.id,
          customerName: CUSTOMERS[0]!.name,
          health: 'on_track',
          allocatedMinutes: 40 * 60,
          tagIds: [tagId(1)],
          description: 'Cuisine complète, caissons chêne.',
          salePriceCentimes: 565440,
          saleVatCentimes: 94240,
          invoiceCount: 1,
          documentCount: 2,
        }),
        project(2, 'Portail atelier', 'draft', { customerId: CUSTOMERS[1]!.id, customerName: CUSTOMERS[1]!.name, quoteCount: 0, orderCount: 0 }),
        project(3, 'Escalier métal', 'closed', { health: 'done' }),
      ];
  const tags = TAGS.map((t) => ({ ...t }));
  const stages: Stage[] = [];
  const addStages = (pid: string) => {
    for (const [i, name] of ['À faire', 'En cours', 'Terminé'].entries())
      stages.push({ id: stageId(nStage++), projectId: pid, name, position: i + 1, folded: false, isClosed: name === 'Terminé', taskCount: 0 });
  };
  for (const [i, p] of projects.entries()) {
    for (const [j, name] of ['À faire', 'En cours', 'Terminé'].entries())
      stages.push({ id: stageId(i * 10 + j + 1), projectId: p.id, name, position: j + 1, folded: false, isClosed: name === 'Terminé', taskCount: 0 });
  }
  const stageOf = (sid: string) => stages.find((s) => s.id === sid);
  const firstStage = (pid: string) => stages.filter((s) => s.projectId === pid).sort((a, b) => a.position - b.position)[0];

  type T = Omit<TaskRec, 'projectName' | 'stageName' | 'spentMinutes' | 'subtaskCount' | 'parentTitle' | 'subtasks' | 'canEdit'>;
  const task = (n: number, pn: number, title: string, stage: number, position: number, extra: Partial<T> = {}): T => ({
    id: taskId(n),
    projectId: projId(pn),
    title,
    stageId: stageId((pn - 1) * 10 + stage),
    state: stage === 3 ? 'done' : 'in_progress',
    priority: 0,
    deadline: null,
    plannedMinutes: null,
    parentTaskId: null,
    position,
    assignees: [],
    tagIds: [],
    archived: false,
    closedAt: stage === 3 ? at('2026-11-12', 16) : null,
    createdAt: at('2026-11-03', 8, n),
    description: '',
    photoPath: null,
    ...extra,
  });
  const face = (e: (typeof EMPLOYEES)[number]) => ({ employeeId: e.id, name: e.displayName, facePhotoPath: e.facePhotoPath });
  const tasks: T[] = opts.empty
    ? []
    : [
        task(1, 1, 'Prise de mesures', 3, 1, { assignees: [face(EMPLOYEES[0]!)], plannedMinutes: 120 }),
        task(2, 1, 'Découpe des panneaux', 2, 1, { assignees: [face(EMPLOYEES[1]!), face(EMPLOYEES[2]!)], deadline: '2026-11-20', plannedMinutes: 600, priority: 1 }),
        task(3, 1, 'Montage caissons', 1, 1, { deadline: '2026-11-24', plannedMinutes: 480 }),
        task(4, 1, 'Pose plan de travail', 1, 2, { deadline: '2026-11-27', tagIds: [tagId(2)] }),
        task(5, 1, 'Percer les charnières', 1, 3, { parentTaskId: taskId(3) }),
        task(6, 2, 'Plan du portail', 1, 1),
        task(7, 3, 'Soudure garde-corps', 3, 1, { assignees: [face(EMPLOYEES[1]!)] }),
      ];

  const lines: (Omit<Line, 'projectName' | 'taskTitle' | 'employeeName' | 'labourCentimes' | 'canEdit' | 'validatedByName'> & { hourly: number })[] = [];
  const addLine = (n: number, e: number, t: number, workDate: string, minutes: number, status: Line['status'], extra: Partial<Line> = {}) => {
    const tk = tasks.find((x) => x.id === taskId(t))!;
    lines.push({
      id: lineId(n),
      employeeId: empId(e),
      projectId: tk.projectId,
      taskId: tk.id,
      workDate,
      minutes,
      note: '',
      status,
      source: 'manual',
      validatedBy: status === 'validated' ? DEMO_USER_ID : null,
      validatedAt: status === 'validated' ? at(workDate, 18) : null,
      overlapsSteps: false,
      hourly: EMPLOYEES[e - 1]!.hourly,
      ...extra,
    });
  };
  if (!opts.empty) {
    addLine(1, 1, 1, '2026-11-12', 120, 'validated', { note: 'Relevé cuisine' });
    addLine(2, 2, 2, '2026-11-17', 240, 'draft', { note: 'Découpe chêne' });
    addLine(3, 3, 2, '2026-11-17', 90, 'draft', { note: 'Chants' });
    addLine(4, 1, 2, '2026-11-18', 60, 'draft', { overlapsSteps: true });
    addLine(5, 2, 7, '2026-11-08', 300, 'validated');
  }

  const costLines: CostLine[] = opts.empty
    ? []
    : [
        { source: 'supplier_invoice_line', id: costId(1), docId: costId(11), docDate: '2026-11-05', label: 'Transport panneaux', kind: 'transport', kindSet: true, amountCentimes: 3000 },
        { source: 'expense', id: costId(2), docId: costId(12), docDate: '2026-11-09', label: 'Frais de virement', kind: 'other', kindSet: false, amountCentimes: 467 },
        ...(opts.extraCostLines ?? []),
      ];

  const journal: JournalItem[] = [];
  const log = (pid: string, kind: JournalItem['kind'], recordType: string, recordId: string, label: string | null, extra: Partial<JournalItem> = {}, when = now()) =>
    journal.push({ itemId: `${kind}:${nItem++}`, projectId: pid, at: when, kind, recordType, recordId, label, amountCentimes: null, authorName: DEMO_MEMBERS[0]!.displayName, body: null, ...extra });
  if (!opts.empty) {
    const p1 = projId(1);
    log(p1, 'project_created', 'project', p1, 'Cuisine villa Anfa', {}, at('2026-11-01', 9, 1));
    log(p1, 'quote', 'quote', costId(21), 'D2026/0012', { amountCentimes: 565440 }, at('2026-11-01', 10));
    log(p1, 'project_accepted', 'project', p1, null, {}, at('2026-11-02', 9));
    for (const t of tasks.filter((x) => x.projectId === p1)) log(p1, 'task_created', 'project_task', t.id, t.title, {}, t.createdAt);
    log(p1, 'supplier_invoice', 'supplier_invoice', costId(11), 'Transport panneaux', { amountCentimes: 3000 }, at('2026-11-05', 11));
    log(p1, 'note', 'project', p1, null, { body: 'Le client confirme le chêne clair.' }, at('2026-11-06', 15));
    log(p1, 'task_done', 'project_task', taskId(1), 'Prise de mesures', {}, at('2026-11-12', 16));
    log(p1, 'invoice_posted', 'invoice', costId(22), 'F2026/0040', { amountCentimes: 169632 }, at('2026-11-14', 10));
  }

  // ---- reads -------------------------------------------------------------------------------------
  const ok = (data: unknown): Answer => ({ status: 200, body: { data } });
  const fail = (status: number, code: string): Answer => ({ status, body: { code } });
  const projOf = (pid: string) => projects.find((p) => p.id === pid);
  const visibleLine = (l: (typeof lines)[number]) => has('timesheets.approve') || has('tasks.manage') || l.employeeId === me.id;
  const labour = (l: (typeof lines)[number]) => Math.round((l.minutes * l.hourly) / 60);
  const lineRow = (l: (typeof lines)[number]): Line => {
    const { hourly: _h, ...rest } = l;
    const p = projOf(l.projectId)!;
    return {
      ...rest,
      employeeName: EMPLOYEES.find((e) => e.id === l.employeeId)!.displayName,
      projectName: p.name,
      taskTitle: tasks.find((t) => t.id === l.taskId)?.title ?? null,
      validatedByName: l.validatedBy ? DEMO_MEMBERS[0]!.displayName : null,
      labourCentimes: has('costs.view') ? labour(l) : null,
      canEdit: l.status === 'draft' && (l.employeeId === me.id || has('tasks.manage')),
    };
  };
  const spent = (pred: (l: (typeof lines)[number]) => boolean) => lines.filter(pred).reduce((s, l) => s + l.minutes, 0);
  const openTasks = (pid: string) => tasks.filter((t) => t.projectId === pid && !t.archived && t.state !== 'done' && t.state !== 'cancelled').length;
  const projectRow = (p: P): ProjectListRow => {
    const { description: _d, taskLabel: _l, cancelReason: _c, salePriceCentimes: _s, saleVatCentimes: _v, quoteCount: _q, orderCount: _o, invoiceCount: _i, documentCount: _dc, runCount: _rc, ...row } = p;
    return { ...row, customerName: has('partners.view') ? p.customerName : null, spentMinutes: spent((l) => l.projectId === p.id), openTaskCount: openTasks(p.id) };
  };
  const projectGet = (p: P): ProjectRec => ({
    ...p,
    ...projectRow(p),
    salePriceCentimes: has('sale_prices.view') ? p.salePriceCentimes : null,
    saleVatCentimes: has('sale_prices.view') ? p.saleVatCentimes : null,
    quoteCount: has('sales.view') ? p.quoteCount : null,
    orderCount: has('sales.view') ? p.orderCount : null,
    invoiceCount: has('sales.view') ? p.invoiceCount : null,
    documentCount: has('drive.view') ? p.documentCount : 0,
    runCount: has('production.manage') || has('production.confirm') ? p.runCount : null,
    taskCount: tasks.filter((t) => t.projectId === p.id && !t.archived).length,
    canManage: has('projects.manage'),
    canClose: has('projects.close'),
    canManageTasks: has('tasks.manage'),
    canSeeCosts: has('costs.view'),
  });
  const taskRow = (t: T): OpOutput<typeof tasksList>['rows'][number] => {
    const { description: _d, photoPath: _p, ...row } = t;
    return {
      ...row,
      projectName: projOf(t.projectId)!.name,
      stageName: stageOf(t.stageId)!.name,
      spentMinutes: spent((l) => l.taskId === t.id),
      subtaskCount: tasks.filter((x) => x.parentTaskId === t.id && !x.archived).length,
    };
  };
  const stageRow = (s: Stage) => ({ ...s, taskCount: tasks.filter((t) => t.stageId === s.id && !t.archived).length });

  function page<R>(rows: R[], q: { offset: number; limit: number }, groups: { key: string | null; label: string | null; count: number }[]) {
    return {
      rows: rows.slice(q.offset, q.offset + q.limit),
      total: rows.length,
      groups: groups.map((g) => ({ ...g, htCentimes: null, ttcCentimes: null })),
      totals: null,
    };
  }
  function groupsOf<R>(rows: R[], keyOf: (r: R) => string | null, labelOf: (r: R) => string | null) {
    const out = new Map<string | null, { key: string | null; label: string | null; count: number }>();
    for (const r of rows) {
      const k = keyOf(r);
      const g = out.get(k) ?? { key: k, label: labelOf(r), count: 0 };
      g.count++;
      out.set(k, g);
    }
    return [...out.values()];
  }
  const contains = (hay: string | null, text: string) => (hay ?? '').toLocaleLowerCase('fr').includes(text.toLocaleLowerCase('fr'));

  function listProjects(q: OpInput<typeof projectsList>) {
    const f = q.filters ?? [];
    const st = f.filter((x) => x !== 'mine');
    let rows = projects.filter((p) => (st.length === 0 ? true : st.some((s) => (s === 'open' ? p.status === 'draft' || p.status === 'accepted' : p.status === s))));
    if (f.includes('mine')) rows = rows.filter((p) => p.managerUserId === DEMO_USER_ID);
    if (q.tagId) rows = rows.filter((p) => p.tagIds.includes(q.tagId!));
    if (q.search) rows = rows.filter((p) => contains(q.search!.field === 'name' ? p.name : p.customerName, q.search!.text));
    const sort = q.sort ?? { field: 'created', dir: 'desc' };
    const dir = sort.dir === 'asc' ? 1 : -1;
    rows.sort((a, b) => dir * (sort.field === 'name' ? a.name.localeCompare(b.name, 'fr') : sort.field === 'number' ? a.number - b.number : a.createdAt.localeCompare(b.createdAt)));
    const g = q.groupBy;
    const key = (p: P): string | null => (g === 'status' ? p.status : g === 'health' ? p.health : g === 'manager' ? p.managerUserId : g === 'customer' ? p.customerId : null);
    const label = (p: P): string | null => (g === 'status' ? p.status : g === 'health' ? p.health : g === 'manager' ? p.managerName : g === 'customer' ? p.customerName : null);
    const groups = g ? groupsOf(rows, key, label) : [];
    if (g && q.groupKey) rows = rows.filter((p) => key(p) === q.groupKey!.value);
    return page(rows.map(projectRow), { offset: q.offset ?? 0, limit: q.limit ?? 80 }, groups);
  }

  function listTasks(q: OpInput<typeof tasksList>) {
    const f = q.filters ?? [];
    let rows = tasks.filter((t) => (f.includes('archived') ? t.archived : !t.archived));
    if (q.projectId) rows = rows.filter((t) => t.projectId === q.projectId);
    if (q.parentTaskId) rows = rows.filter((t) => t.parentTaskId === q.parentTaskId);
    const oc = f.filter((x) => x === 'open' || x === 'closed');
    if (oc.length) rows = rows.filter((t) => oc.some((x) => (x === 'closed') === (t.state === 'done' || t.state === 'cancelled')));
    if (f.includes('mine')) rows = rows.filter((t) => t.assignees.some((a) => a.employeeId === me.id));
    if (f.includes('unassigned')) rows = rows.filter((t) => t.assignees.length === 0);
    if (f.includes('late')) rows = rows.filter((t) => t.deadline !== null && t.deadline < today && t.state !== 'done' && t.state !== 'cancelled');
    if (f.includes('high')) rows = rows.filter((t) => t.priority === 1);
    if (q.search) rows = rows.filter((t) => contains(q.search!.field === 'title' ? t.title : projOf(t.projectId)!.name, q.search!.text));
    const sort = q.sort ?? { field: 'position', dir: 'asc' };
    const dir = sort.dir === 'asc' ? 1 : -1;
    const val = (t: T): string | number => (sort.field === 'position' ? t.position : sort.field === 'deadline' ? (t.deadline ?? '9999') : sort.field === 'priority' ? t.priority : sort.field === 'title' ? t.title : t.createdAt);
    rows.sort((a, b) => {
      const x = val(a);
      const y = val(b);
      return dir * (typeof x === 'number' && typeof y === 'number' ? x - y : String(x).localeCompare(String(y), 'fr'));
    });
    const g = q.groupBy;
    const key = (t: T): string | null => (g === 'project' ? t.projectId : g === 'stage' ? t.stageId : g === 'state' ? t.state : g === 'priority' ? String(t.priority) : null);
    const label = (t: T): string | null => (g === 'project' ? projOf(t.projectId)!.name : g === 'stage' ? stageOf(t.stageId)!.name : key(t));
    const groups = g ? groupsOf(rows, key, label) : [];
    if (g && q.groupKey) rows = rows.filter((t) => key(t) === q.groupKey!.value);
    return page(rows.map(taskRow), { offset: q.offset ?? 0, limit: q.limit ?? 80 }, groups);
  }

  function listLines(q: OpInput<typeof timesheetsList>): OpOutput<typeof timesheetsList> {
    const f = q.filters ?? [];
    let rows = lines.filter(visibleLine);
    const st = f.filter((x) => x === 'draft' || x === 'validated');
    if (st.length) rows = rows.filter((l) => st.includes(l.status));
    if (f.includes('mine')) rows = rows.filter((l) => l.employeeId === me.id);
    if (f.includes('overlap')) rows = rows.filter((l) => l.overlapsSteps);
    if (q.projectId) rows = rows.filter((l) => l.projectId === q.projectId);
    if (q.taskId) rows = rows.filter((l) => l.taskId === q.taskId);
    if (q.employeeId) rows = rows.filter((l) => l.employeeId === q.employeeId);
    if (q.from) rows = rows.filter((l) => l.workDate >= q.from!);
    if (q.to) rows = rows.filter((l) => l.workDate <= q.to!);
    const out = rows.map(lineRow);
    let shown = out;
    if (q.search) shown = out.filter((l) => contains(q.search!.field === 'note' ? l.note : q.search!.field === 'employee' ? l.employeeName : l.projectName, q.search!.text));
    const sort = q.sort ?? { field: 'work_date', dir: 'desc' };
    const dir = sort.dir === 'asc' ? 1 : -1;
    shown.sort((a, b) => dir * (sort.field === 'minutes' ? a.minutes - b.minutes : sort.field === 'employee' ? a.employeeName.localeCompare(b.employeeName, 'fr') : a.workDate.localeCompare(b.workDate) || a.id.localeCompare(b.id)));
    const g = q.groupBy;
    const key = (l: Line): string | null => (g === 'employee' ? l.employeeId : g === 'project' ? l.projectId : g === 'task' ? l.taskId : g === 'work_date' ? l.workDate : g === 'status' ? l.status : null);
    const label = (l: Line): string | null => (g === 'employee' ? l.employeeName : g === 'project' ? l.projectName : g === 'task' ? l.taskTitle : key(l));
    const groups = g
      ? groupsOf(shown, key, label).map((x) => ({ ...x, minutes: shown.filter((l) => key(l) === x.key).reduce((s, l) => s + l.minutes, 0) }))
      : [];
    if (g && q.groupKey) shown = shown.filter((l) => key(l) === q.groupKey!.value);
    const offset = q.offset ?? 0;
    const limit = q.limit ?? 80;
    return {
      rows: shown.slice(offset, offset + limit),
      total: shown.length,
      groups,
      totals: { count: shown.length, minutes: shown.reduce((s, l) => s + l.minutes, 0) },
    };
  }

  function sheetOf(pid: string): Sheet {
    const p = projOf(pid)!;
    const tsMin = spent((l) => l.projectId === pid && l.status === 'validated');
    const tsLab = lines.filter((l) => l.projectId === pid && l.status === 'validated').reduce((s, l) => s + labour(l), 0);
    const step = pid === projId(1) ? 3000 : 0;
    const attendance = opts.attendanceLabourCentimes?.[pid] ?? 0;
    let materials = pid === projId(1) ? 70000 : 0;
    const byKind = { subcontracting: 0, equipment: 0, transport: 0, bank_fees: 0, penalties: 0, other: 0 };
    if (pid === projId(1)) {
      for (const c of costLines) {
        if (c.source === 'cost_basis_switch') materials += c.amountCentimes;
        else if (c.kind === 'materials' || c.kind === 'labour') byKind.other += c.amountCentimes;
        else byKind[c.kind] += c.amountCentimes;
      }
    }
    const other = Object.values(byKind).reduce((s, x) => s + x, 0);
    const total = materials + step + tsLab + attendance + other;
    const sale = p.salePriceCentimes;
    const vat = p.saleVatCentimes ?? 0;
    const ht = sale === null ? null : sale - vat;
    const margin = ht === null ? null : ht - total;
    return {
      planned: { materialCentimes: 80000, labourCentimes: 30000, overheadCentimes: 5000, otherCentimes: 5000, totalCentimes: 120000, salePriceCentimes: sale, saleVatCentimes: p.saleVatCentimes, frozen: p.status === 'draft' ? null : true },
      actual: {
        materialsCentimes: materials,
        labourMinutes: `${tsMin + (step ? 30 : 0)}.000`,
        labourCentimes: step + tsLab + attendance,
        stepLabourCentimes: step,
        attendanceLabourCentimes: attendance,
        timesheetMinutes: tsMin,
        timesheetLabourCentimes: tsLab,
        otherCentimes: other,
        otherByKind: byKind,
        totalCostCentimes: total,
        salePriceCentimes: sale,
        saleVatCentimes: p.saleVatCentimes,
        grossMarginCentimes: margin,
        grossMarginBp: margin === null || !ht ? null : Math.round((margin * 10000) / ht),
      },
    };
  }

  /** Replay as the database: the same id with the same content -> the first answer; other content -> invalid_event. */
  function once(eventId: string, content: unknown, run: () => Answer): Answer {
    const c = JSON.stringify(content);
    const seen = events.get(eventId);
    if (seen) return seen.content === c ? ok(seen.answer) : fail(400, 'invalid_event');
    const a = run();
    if (a.status === 200) events.set(eventId, { content: c, answer: (a.body as { data: unknown }).data });
    return a;
  }
  const guard = (code: string): Answer | null => (has(code) ? null : fail(403, 'forbidden'));
  const frozen = (pid: string): Answer | null => {
    const p = projOf(pid);
    if (!p) return fail(404, 'not_found');
    return p.status === 'closed' || p.status === 'cancelled' ? fail(409, 'project_closed') : null;
  };
  /** The drag (0066 task_set_stage): the card after `after` in `stage`; positions 1..n in every stage touched. */
  function place(t: T, sid: string, after: string | null) {
    const from = t.stageId;
    const s = stageOf(sid)!;
    const target = tasks.filter((x) => x.stageId === sid && x.id !== t.id && !x.archived).sort((a, b) => a.position - b.position);
    const i = after === null ? 0 : target.findIndex((x) => x.id === after) + 1;
    target.splice(i, 0, t);
    t.stageId = sid;
    target.forEach((x, n) => (x.position = n + 1));
    tasks.filter((x) => x.stageId === from && !x.archived).sort((a, b) => a.position - b.position).forEach((x, n) => (x.position = n + 1));
    if (s.isClosed && t.state !== 'done') {
      t.state = 'done';
      t.closedAt = now();
      log(t.projectId, 'task_done', 'project_task', t.id, t.title);
    } else if (!s.isClosed && t.state === 'done') {
      t.state = 'in_progress';
      t.closedAt = null;
    }
  }

  const call = (name: string, run: (input: never) => Answer) => (input: unknown) => {
    calls.push({ name, input });
    return run(input as never);
  };
  const entry = (op: { name: string }, run: (input: never) => Answer): FixtureEntry => ({ op: op as never, answer: call(op.name, run) });

  const entries: FixtureEntry[] = [
    fixture(employeesFaces, () => EMPLOYEES.map((e) => ({ id: e.id, displayName: e.displayName, facePhotoPath: e.facePhotoPath }))),
    fixture(customersList, (q) => {
      const rows = CUSTOMERS.filter((c) => !q.search || contains(c.name, q.search.text)).map((c) => ({
        id: c.id,
        name: c.name,
        photoPath: PHOTO,
        legalName: null,
        ice: null,
        taxId: null,
        tradeRegister: null,
        tradeRegisterCity: null,
        professionalTax: null,
        address: null,
        city: null,
        phone: null,
        isCompany: true,
        paymentTermsDays: 30,
        active: true,
        activityState: 'none' as const,
        salesCount: 0,
        invoiceCount: 0,
      }));
      return { rows, total: rows.length, groups: [], totals: null };
    }),
    fixture(projectsList, (q) => listProjects(q)),
    fixture(projectsAggregate, () => ({
      byStatus: (['draft', 'accepted', 'closed', 'cancelled'] as const).map((s) => ({ status: s, count: projects.filter((p) => p.status === s).length })).filter((x) => x.count > 0),
      byHealth: groupsOf(projects, (p) => p.health, () => null).map((g) => ({ health: g.key as ProjectRec['health'], count: g.count })),
    })),
    fixture(projectsGet, (i) => {
      const p = projOf(i.projectId);
      return p ? projectGet(p) : null;
    }),
    entry(projectsCreate, (i: OpInput<typeof projectsCreate>) =>
      guard('projects.manage') ??
      once(i.clientEventId, i, () => {
        const pid = projId(nProject++);
        const cust = CUSTOMERS.find((c) => c.id === i.customerId);
        const n = projects.length + 1;
        projects.push({
          ...project(n, i.name, 'draft', {
            customerId: i.customerId ?? null,
            customerName: cust?.name ?? null,
            managerUserId: i.managerUserId ?? null,
            managerName: DEMO_MEMBERS.find((m) => m.userId === i.managerUserId)?.displayName ?? null,
            allocatedMinutes: i.allocatedMinutes ?? null,
            description: i.description ?? '',
            taskLabel: i.taskLabel ?? null,
            tagIds: i.tagIds ?? [],
            quoteCount: 0,
            orderCount: 0,
            createdAt: now(),
          }),
          id: pid,
        });
        addStages(pid);
        log(pid, 'project_created', 'project', pid, i.name);
        return ok({ id: pid });
      }),
    ),
    entry(projectsUpdate, (i: OpInput<typeof projectsUpdate>) => {
      const p = projOf(i.projectId);
      if (!p) return fail(404, 'not_found');
      const g = guard('projects.manage');
      if (g) return g;
      const f = i.fields;
      if (f.name !== undefined) p.name = f.name;
      if (f.customerId !== undefined) {
        p.customerId = f.customerId;
        p.customerName = CUSTOMERS.find((c) => c.id === f.customerId)?.name ?? null;
      }
      if (f.managerUserId !== undefined) {
        p.managerUserId = f.managerUserId;
        p.managerName = DEMO_MEMBERS.find((m) => m.userId === f.managerUserId)?.displayName ?? null;
      }
      if (f.description !== undefined) p.description = f.description;
      if (f.allocatedMinutes !== undefined) p.allocatedMinutes = f.allocatedMinutes;
      if (f.taskLabel !== undefined) p.taskLabel = f.taskLabel;
      if (f.tagIds !== undefined) p.tagIds = f.tagIds;
      return ok({ ok: true });
    }),
    entry(projectsSetHealth, (i: OpInput<typeof projectsSetHealth>) => {
      const p = projOf(i.projectId);
      if (!p) return fail(404, 'not_found');
      const g = guard('projects.manage');
      if (g) return g;
      p.health = i.health;
      return ok({ ok: true });
    }),
    entry(projectsAccept, (i: OpInput<typeof projectsAccept>) => {
      const p = projOf(i.projectId);
      if (!p) return fail(404, 'not_found');
      const g = guard('projects.manage');
      if (g) return g;
      if (p.status !== 'draft') return fail(409, 'already_decided');
      if ((i.saleVatCentimes ?? 0) > i.salePriceCentimes) return fail(400, 'invalid_input');
      p.status = 'accepted';
      p.salePriceCentimes = i.salePriceCentimes;
      p.saleVatCentimes = i.saleVatCentimes ?? 0;
      p.acceptedAt = now();
      log(p.id, 'project_accepted', 'project', p.id, null);
      return ok({ ok: true });
    }),
    entry(projectsClose, (i: OpInput<typeof projectsClose>) => {
      const p = projOf(i.projectId);
      if (!p) return fail(404, 'not_found');
      const g = guard('projects.close');
      if (g) return g;
      // decision 13: draft hours block the close (as an open run)
      if (p.status !== 'accepted' || lines.some((l) => l.projectId === p.id && l.status === 'draft')) return fail(409, 'project_not_closable');
      p.status = 'closed';
      p.closedAt = now();
      log(p.id, 'project_closed', 'project', p.id, null);
      return ok({ ok: true });
    }),
    entry(projectsCancel, (i: OpInput<typeof projectsCancel>) => {
      const p = projOf(i.projectId);
      if (!p) return fail(404, 'not_found');
      const g = guard('projects.close');
      if (g) return g;
      if (p.status !== 'draft' && p.status !== 'accepted') return fail(409, 'invalid_transition');
      p.status = 'cancelled';
      p.cancelReason = i.reason;
      return ok({ ok: true });
    }),
    entry(projectsReopen, (i: OpInput<typeof projectsReopen>) => {
      const p = projOf(i.projectId);
      if (!p) return fail(404, 'not_found');
      const g = guard('projects.close');
      if (g) return g;
      if (p.status === 'cancelled') return fail(409, 'already_decided');
      if (p.status !== 'closed') return fail(409, 'invalid_transition');
      p.status = 'accepted';
      p.closedAt = null;
      return ok({ ok: true });
    }),
    entry(projectsSheet, (i: OpInput<typeof projectsSheet>) => guard('costs.view') ?? (projOf(i.projectId) ? ok(sheetOf(i.projectId)) : fail(404, 'not_found'))),
    entry(projectsCostLines, (i: OpInput<typeof projectsCostLines>) => guard('costs.view') ?? ok(i.projectId === projId(1) ? costLines : [])),
    entry(projectsSetCostKind, (i: OpInput<typeof projectsSetCostKind>) => {
      const g = guard('projects.assign_run');
      if (g) return g;
      const c = costLines.find((x) => x.id === i.id && x.source === i.source);
      if (!c) return fail(404, 'not_found');
      if (projOf(projId(1))!.status === 'closed') return fail(409, 'project_closed');
      c.kind = i.kind ?? 'other';
      c.kindSet = i.kind !== null;
      return ok({ ok: true });
    }),
    entry(projectsJournal, (i: OpInput<typeof projectsJournal>) => {
      const g = guard('projects.manage');
      if (g) return g;
      const limit = i.limit ?? 50;
      const all = journal
        .filter((x) => x.projectId === i.projectId)
        .sort((a, b) => b.at.localeCompare(a.at) || b.itemId.localeCompare(a.itemId))
        .filter((x) => !i.before || x.at < i.before.at || (x.at === i.before.at && x.itemId < i.before.itemId));
      return ok(all.slice(0, limit).map(({ projectId: _p, ...x }) => x));
    }),
    fixture(projectTagsList, () => [...tags].sort((a, b) => a.name.localeCompare(b.name, 'fr'))),
    entry(projectTagsSave, (i: OpInput<typeof projectTagsSave>) => {
      const g = guard('projects.manage');
      if (g) return g;
      if (tags.some((t) => t.id !== i.id && t.name.toLowerCase() === i.name.toLowerCase())) return fail(409, 'code_taken');
      if (i.id) {
        const t = tags.find((x) => x.id === i.id);
        if (!t) return fail(404, 'not_found');
        t.name = i.name;
        t.color = i.color ?? 0;
        return ok({ id: t.id });
      }
      const t = { id: tagId(nTag++), name: i.name, color: i.color ?? 0 };
      tags.push(t);
      return ok({ id: t.id });
    }),
    fixture(taskStagesList, (i) =>
      stages
        .filter((s) => s.projectId === i.projectId)
        .sort((a, b) => a.position - b.position)
        .map((s) => {
          const { projectId: _p, ...row } = stageRow(s);
          return row;
        }),
    ),
    entry(taskStagesSave, (i: OpInput<typeof taskStagesSave>) => {
      const g = guard('tasks.manage');
      if (g) return g;
      if (i.id) {
        const s = stageOf(i.id);
        if (!s) return fail(404, 'not_found');
        Object.assign(s, { name: i.name, folded: i.folded ?? false, isClosed: i.isClosed ?? false });
        return ok({ id: s.id });
      }
      const mine = stages.filter((s) => s.projectId === i.projectId);
      const s = { id: stageId(nStage++), projectId: i.projectId, name: i.name, position: mine.length + 1, folded: i.folded ?? false, isClosed: i.isClosed ?? false, taskCount: 0 };
      stages.push(s);
      return ok({ id: s.id });
    }),
    entry(taskStagesReorder, (i: OpInput<typeof taskStagesReorder>) => {
      const g = guard('tasks.manage');
      if (g) return g;
      const mine = stages.filter((s) => s.projectId === i.projectId);
      if (mine.length !== i.stageIds.length || !mine.every((s) => i.stageIds.includes(s.id))) return fail(400, 'invalid_event');
      i.stageIds.forEach((sid, n) => (stageOf(sid)!.position = n + 1));
      return ok({ ok: true });
    }),
    fixture(tasksList, (q) => listTasks(q)),
    fixture(tasksAggregate, (i) => {
      const rows = tasks.filter((t) => !t.archived && (!i.projectId || t.projectId === i.projectId));
      return {
        byStage: groupsOf(rows, (t) => t.stageId, () => null).map((g) => ({ stageId: g.key!, count: g.count, plannedMinutes: rows.filter((t) => t.stageId === g.key).reduce((s, t) => s + (t.plannedMinutes ?? 0), 0) })),
        byState: groupsOf(rows, (t) => t.state, () => null).map((g) => ({ state: g.key as T['state'], count: g.count })),
      };
    }),
    fixture(tasksCalendar, (i) =>
      tasks
        .filter((t) => !t.archived && t.deadline !== null && t.deadline >= i.from && t.deadline <= i.to && (!i.projectId || t.projectId === i.projectId))
        .map((t) => ({ id: t.id, title: t.title, deadline: t.deadline!, projectId: t.projectId, projectName: projOf(t.projectId)!.name, stageId: t.stageId, state: t.state, priority: t.priority })),
    ),
    fixture(tasksGet, (i) => {
      const t = tasks.find((x) => x.id === i.taskId);
      if (!t) return null;
      const parent = tasks.find((x) => x.id === t.parentTaskId);
      const p = projOf(t.projectId)!;
      return {
        ...taskRow(t),
        description: t.description,
        photoPath: t.photoPath,
        parentTitle: parent?.title ?? null,
        subtasks: tasks.filter((x) => x.parentTaskId === t.id && !x.archived).map((x) => ({ id: x.id, title: x.title, state: x.state, stageId: x.stageId })),
        canEdit: has('tasks.manage') && p.status !== 'closed' && p.status !== 'cancelled',
      };
    }),
    entry(tasksCreate, (i: OpInput<typeof tasksCreate>) => {
      const g = guard('tasks.manage') ?? frozen(i.projectId);
      if (g) return g;
      return once(i.clientEventId, i, () => {
        const s = i.stageId ? stageOf(i.stageId) : firstStage(i.projectId);
        if (!s || s.projectId !== i.projectId) return fail(404, 'not_found');
        const parent = i.parentTaskId ? tasks.find((x) => x.id === i.parentTaskId) : null;
        if (i.parentTaskId && (!parent || parent.projectId !== i.projectId || parent.parentTaskId)) return fail(400, 'invalid_event');
        const t: T = {
          id: taskId(nTask++),
          projectId: i.projectId,
          title: i.title,
          stageId: s.id,
          state: s.isClosed ? 'done' : 'in_progress',
          priority: i.priority ?? 0,
          deadline: i.deadline ?? null,
          plannedMinutes: i.plannedMinutes ?? null,
          parentTaskId: i.parentTaskId ?? null,
          position: tasks.filter((x) => x.stageId === s.id && !x.archived).length + 1,
          assignees: (i.assigneeIds ?? []).map((eid) => face(EMPLOYEES.find((e) => e.id === eid)!)),
          tagIds: i.tagIds ?? [],
          archived: false,
          closedAt: s.isClosed ? now() : null,
          createdAt: now(),
          description: i.description ?? '',
          photoPath: i.photoPath ?? null,
        };
        tasks.push(t);
        log(t.projectId, 'task_created', 'project_task', t.id, t.title);
        return ok({ id: t.id });
      });
    }),
    entry(tasksUpdate, (i: OpInput<typeof tasksUpdate>) => {
      const t = tasks.find((x) => x.id === i.taskId);
      if (!t) return fail(404, 'not_found');
      const g = guard('tasks.manage') ?? frozen(t.projectId);
      if (g) return g;
      const f = i.fields;
      if (f.title !== undefined) t.title = f.title;
      if (f.priority !== undefined) t.priority = f.priority;
      if (f.deadline !== undefined) t.deadline = f.deadline;
      if (f.plannedMinutes !== undefined) t.plannedMinutes = f.plannedMinutes;
      if (f.description !== undefined) t.description = f.description;
      if (f.parentTaskId !== undefined) t.parentTaskId = f.parentTaskId;
      if (f.tagIds !== undefined) t.tagIds = f.tagIds;
      if (f.assigneeIds !== undefined) t.assignees = f.assigneeIds.map((eid) => face(EMPLOYEES.find((e) => e.id === eid)!));
      return ok({ ok: true });
    }),
    entry(tasksSetStage, (i: OpInput<typeof tasksSetStage>) => {
      const t = tasks.find((x) => x.id === i.taskId);
      const s = stageOf(i.stageId);
      if (!t || !s || s.projectId !== t.projectId) return fail(404, 'not_found');
      const g = guard('tasks.manage') ?? frozen(t.projectId);
      if (g) return g;
      if (i.afterTaskId && !tasks.some((x) => x.id === i.afterTaskId && x.stageId === s.id)) return fail(404, 'not_found');
      place(t, s.id, i.afterTaskId ?? null);
      return ok({ ok: true });
    }),
    entry(tasksSetState, (i: OpInput<typeof tasksSetState>) => {
      const t = tasks.find((x) => x.id === i.taskId);
      if (!t) return fail(404, 'not_found');
      const g = guard('tasks.manage') ?? frozen(t.projectId);
      if (g) return g;
      t.state = i.state;
      t.closedAt = i.state === 'done' || i.state === 'cancelled' ? now() : null;
      if (i.state === 'done') log(t.projectId, 'task_done', 'project_task', t.id, t.title);
      if (i.state === 'cancelled') log(t.projectId, 'task_cancelled', 'project_task', t.id, t.title);
      return ok({ ok: true });
    }),
    entry(tasksAssign, (i: OpInput<typeof tasksAssign>) => {
      const t = tasks.find((x) => x.id === i.taskId);
      if (!t) return fail(404, 'not_found');
      const g = guard('tasks.manage') ?? frozen(t.projectId);
      if (g) return g;
      t.assignees = i.employeeIds.map((eid) => face(EMPLOYEES.find((e) => e.id === eid)!));
      return ok({ ok: true });
    }),
    entry(tasksArchive, (i: OpInput<typeof tasksArchive>) => {
      const t = tasks.find((x) => x.id === i.taskId);
      if (!t) return fail(404, 'not_found');
      const g = guard('tasks.manage');
      if (g) return g;
      t.archived = i.archived;
      return ok({ ok: true });
    }),
    entry(timesheetsList, (q: OpInput<typeof timesheetsList>) => guard('timesheets.log') ?? ok(listLines(q))),
    entry(timesheetsAggregate, (i: OpInput<typeof timesheetsAggregate>) => {
      const g = guard('timesheets.log');
      if (g) return g;
      const rows = lines.filter((l) => visibleLine(l) && (!i.projectId || l.projectId === i.projectId) && (!i.from || l.workDate >= i.from) && (!i.to || l.workDate <= i.to));
      const keys = [...new Set(rows.map((l) => `${l.employeeId}|${l.projectId}`))];
      return ok(
        keys.map((k) => {
          const [e, p] = k.split('|') as [string, string];
          const mine = rows.filter((l) => l.employeeId === e && l.projectId === p);
          return {
            employeeId: e,
            employeeName: EMPLOYEES.find((x) => x.id === e)!.displayName,
            projectId: p,
            projectName: projOf(p)!.name,
            minutes: mine.reduce((s, l) => s + l.minutes, 0),
            validatedMinutes: mine.filter((l) => l.status === 'validated').reduce((s, l) => s + l.minutes, 0),
          };
        }),
      );
    }),
    entry(timesheetsLog, (i: OpInput<typeof timesheetsLog>) => {
      const g = guard('timesheets.log') ?? frozen(i.projectId);
      if (g) return g;
      const eid = i.employeeId ?? me.id;
      if (eid !== me.id && !has('tasks.manage')) return fail(403, 'forbidden');
      if (i.workDate > today) return fail(400, 'invalid_date');
      return once(i.clientEventId, i, () => {
        const e = EMPLOYEES.find((x) => x.id === eid);
        if (!e) return fail(404, 'not_found');
        const l = {
          id: lineId(nLine++),
          employeeId: e.id,
          projectId: i.projectId,
          taskId: i.taskId ?? null,
          workDate: i.workDate,
          minutes: i.minutes,
          note: i.note ?? '',
          status: 'draft' as const,
          source: 'manual' as const,
          validatedBy: null,
          validatedAt: null,
          overlapsSteps: false,
          hourly: e.hourly,
        };
        lines.push(l);
        return ok({ id: l.id });
      });
    }),
    entry(timesheetsUpdate, (i: OpInput<typeof timesheetsUpdate>) => {
      const l = lines.find((x) => x.id === i.lineId);
      if (!l || !visibleLine(l)) return fail(404, 'not_found');
      const g = guard('timesheets.log') ?? frozen(l.projectId);
      if (g) return g;
      if (l.status === 'validated') return fail(409, 'immutable_row');
      if (l.employeeId !== me.id && !has('tasks.manage')) return fail(403, 'forbidden');
      const f = i.fields;
      if (f.workDate !== undefined && f.workDate > today) return fail(400, 'invalid_date');
      if (f.minutes !== undefined) l.minutes = f.minutes;
      if (f.note !== undefined) l.note = f.note;
      if (f.workDate !== undefined) l.workDate = f.workDate;
      if (f.projectId !== undefined && f.projectId !== l.projectId) {
        l.projectId = f.projectId;
        l.taskId = null;
      }
      if (f.taskId !== undefined) l.taskId = f.taskId;
      if (f.employeeId !== undefined) l.employeeId = f.employeeId;
      return ok({ ok: true });
    }),
    entry(timesheetsDeleteDraft, (i: OpInput<typeof timesheetsDeleteDraft>) => {
      const l = lines.find((x) => x.id === i.lineId);
      if (!l || !visibleLine(l)) return fail(404, 'not_found');
      if (l.status === 'validated') return fail(409, 'immutable_row');
      lines.splice(lines.indexOf(l), 1);
      return ok({ ok: true });
    }),
    entry(timesheetsValidate, (i: OpInput<typeof timesheetsValidate>) => {
      const g = guard('timesheets.approve');
      if (g) return g;
      const mine = lines.filter((l) => i.lineIds.includes(l.id));
      if (mine.some((l) => projOf(l.projectId)!.status === 'closed' || projOf(l.projectId)!.status === 'cancelled')) return fail(409, 'project_closed');
      let n = 0;
      for (const l of mine)
        if (l.status === 'draft') {
          l.status = 'validated';
          l.validatedBy = DEMO_USER_ID;
          l.validatedAt = now();
          n++;
        }
      return ok({ validated: n });
    }),
  ];

  return { entries, projects, tasks, lines, stages, journal, costLines, calls, sheetOf, labour };
}

/** The Projets ops added to a fixture set, only those it does not answer yet (replica gates, e2e mixes). */
export function withProjets(existing: FixtureEntry[], opts?: ProjetsOptions): FixtureEntry[] {
  const have = new Set(existing.map((e) => e.op.name));
  return [...existing, ...projetsServer(opts).entries.filter((e) => !have.has(e.op.name))];
}
