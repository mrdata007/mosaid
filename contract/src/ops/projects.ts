// Projets (plan 2026-11-18-plan-new-apps.md §4 + Ali's decision 7; database 0066). Projects (our
// lifecycle draft -> accepted -> closed / cancelled, plus a separate health dot), tasks by stage with a
// server-placed drag, minimal timesheets (typed minutes; a validated line is frozen and counts in the
// job's labour), the owner's sheet (planned vs real, "other" costs by kind) and the project journal.
//
// Rights (all checked in the database): projects, tasks, stages, tags = every member reads (no shop
// phone); projects.manage writes projects and tags and reads the journal; projects.close closes /
// cancels / reopens; tasks.manage writes tasks and stages; timesheets.log logs one's own lines (another
// employee's needs tasks.manage too) and lists them (all lines with timesheets.approve or tasks.manage);
// timesheets.approve validates; costs.view reads money figures (sheet, cost lines, labourCentimes of a
// line; null without it); projects.assign_run sets the kind of a cost.
// Errors: closed / cancelled project -> 409 project_closed (new tasks, task writes, new lines,
// validation); validated line -> 409 immutable_row; future work day -> 400 invalid_date; minutes out of
// 1..1440 -> 400 invalid_quantity; same name of tag -> 409 code_taken; a record of another company ->
// 404 not_found. None is shop, none is step-up.
import { z } from 'zod';
import { defineOp } from '../op.js';
import { GroupKey, Id, IdAnswer, listPage, listQuery, Name, Ok, PhotoPath, Timestamp } from './common.js';
import { IsoDate } from './sales.js';
import { ProjectStatus } from './sites.js';

/** The reference's coloured dot (En bonne voie · En danger · En retard · En attente · Fait); null = not set. */
export const ProjectHealth = z.enum(['on_track', 'at_risk', 'off_track', 'on_hold', 'done']);
export const TaskState = z.enum(['in_progress', 'changes_requested', 'approved', 'done', 'cancelled']);
/** Kinds of the "other" cost of a job (sous-traitance, matériel, transport, frais bancaires, pénalités, autre). */
/** materials and labour (1627): bought or paid without stock or a timesheet; the sheet's otherByKind counts them in `other`. */
export const CostKind = z.enum(['subcontracting', 'equipment', 'transport', 'bank_fees', 'penalties', 'other', 'materials', 'labour']);
/** Kinds returned by projects.cost_lines (0730 adds 'materials' for the materials part of a TTC -> HT switch adjustment). */
export const ProjectCostLineKind = CostKind;
/** Sources of the "other" cost (sites.ts CostSource also lists stock movements and timesheet lines, for lots). */
export const ProjectCostSource = z.enum(['supplier_invoice_line', 'expense']);
/** Sources returned by projects.cost_lines (0730 adds the read-only 'cost_basis_switch' restatement line). */
export const ProjectCostLineSource = z.enum(['supplier_invoice_line', 'expense', 'cost_basis_switch']);
/** 0730: how a project's costs relate to a TTC -> HT switch (null when unswitched or created after the switch). */
export const ProjectCostBasisMarker = z.enum(['ttc_before_switch', 'restated_at_switch']);
export const TimesheetStatus = z.enum(['draft', 'validated']);
/** manual = typed in the office; shop = the shop-floor tap (L4, later); attendance comes with 0086. */
export const TimesheetSource = z.enum(['manual', 'shop']);

const Minutes = z.number().int().min(0).max(10_000_000);
const Text = z.string().max(20_000);
const Title = z.string().trim().min(1).max(200);
const StageName = z.string().trim().min(1).max(60);
const TaskLabel = z.string().trim().min(1).max(60);
const Color = z.number().int().min(0).max(11);

// ---- projects ------------------------------------------------------------------------------------

export const ProjectRow = z.strictObject({
  id: Id,
  number: z.number().int(),
  year: z.number().int(),
  name: z.string(),
  photoPath: z.string(),
  status: ProjectStatus,
  filingState: z.enum(['active', 'archived', 'removed']).nullable().optional(),
  health: ProjectHealth.nullable(),
  customerId: Id.nullable(),
  /** Null without partners.view (the id stays). */
  customerName: z.string().nullable(),
  managerUserId: Id.nullable(),
  managerName: z.string().nullable(),
  allocatedMinutes: z.number().int().nullable(),
  /** Minutes logged on the project (draft + validated lines, every employee). */
  spentMinutes: z.number().int(),
  /** Tasks not done / cancelled and not archived. */
  openTaskCount: z.number().int(),
  tagIds: z.array(Id),
  acceptedAt: Timestamp.nullable(),
  closedAt: Timestamp.nullable(),
  createdAt: Timestamp,
  costBasisMarker: ProjectCostBasisMarker.nullable().default(null),
  costBasisSwitchDate: IsoDate.nullable().default(null),
});

/**
 * Every member (not the shop phone). Filters: 'open' (draft or accepted), 'draft', 'accepted', 'closed',
 * 'cancelled' OR-ed together; 'mine' (I am the manager) AND-ed. Search: name or customer name
 * (contains, any case). Groups: status, health, manager, customer. tagId: projects with that tag.
 */
export const ProjectsQuery = listQuery({
  filters: ['open', 'draft', 'accepted', 'closed', 'cancelled', 'mine', 'archived'],
  groupBys: ['status', 'health', 'manager', 'customer'],
  searchFields: ['name', 'customer'],
  sortFields: ['name', 'number', 'created'],
  defaultSort: { field: 'created', dir: 'desc' },
}).extend({ tagId: Id.nullable().default(null), ...GroupKey });
export const projectsList = defineOp({ name: 'projects.list', input: ProjectsQuery, output: listPage(ProjectRow) });

/** Every member. Counts for the kanban headers: per status and per health (null = no dot). */
export const projectsAggregate = defineOp({
  name: 'projects.aggregate',
  input: z.strictObject({}),
  output: z.strictObject({
    byStatus: z.array(z.strictObject({ status: ProjectStatus, count: z.number().int() })),
    byHealth: z.array(z.strictObject({ health: ProjectHealth.nullable(), count: z.number().int() })),
  }),
});

/**
 * Every member. One project; null for an unknown id or another company's. salePriceCentimes /
 * saleVatCentimes: null without sale_prices.view. Smart-button counts (M-PR-61): quotes / orders /
 * invoices null without sales.view; documents = Drive documents linked to the project that the
 * caller may see (0 without drive.view). can*: what the caller's role allows (the web hides buttons).
 */
export const projectsGet = defineOp({
  name: 'projects.get',
  input: z.strictObject({ projectId: Id }),
  output: ProjectRow.extend({
    filingVersion: z.number().int().nonnegative().nullable().optional(),
    description: z.string(),
    taskLabel: z.string().nullable(),
    cancelReason: z.string().nullable(),
    salePriceCentimes: z.number().int().nullable(),
    saleVatCentimes: z.number().int().nullable(),
    taskCount: z.number().int(),
    quoteCount: z.number().int().nullable(),
    orderCount: z.number().int().nullable(),
    invoiceCount: z.number().int().nullable(),
    documentCount: z.number().int(),
    /** W2-E (FAB-07.4): production runs made for this project, any state; null without production.manage / production.confirm. */
    runCount: z.number().int().nullable(),
    canManage: z.boolean(),
    canClose: z.boolean(),
    canManageTasks: z.boolean(),
    canSeeCosts: z.boolean(),
  }).nullable(),
});

const ProjectFields = {
  customerId: Id.nullable().optional(),
  managerUserId: Id.nullable().optional(),
  description: Text.optional(),
  allocatedMinutes: Minutes.nullable().optional(),
  taskLabel: TaskLabel.nullable().optional(),
  tagIds: z.array(Id).max(50).optional(),
};

/**
 * projects.manage. A draft project (number of the year, stages À faire · En cours · Terminé). Without
 * photoPath the API stores PHOTO_PLACEHOLDER_WEB (the column stays NOT NULL). Same clientEventId +
 * same content -> the same id.
 */
export const projectsCreate = defineOp({
  name: 'projects.create',
  input: z.strictObject({ clientEventId: Id, name: Name, photoPath: PhotoPath.optional(), ...ProjectFields }),
  output: IdAnswer,
});

/** projects.manage. A key absent = unchanged; tagIds replaces the set. Any status. */
export const projectsUpdate = defineOp({
  name: 'projects.update',
  input: z.strictObject({ projectId: Id, fields: z.strictObject({ name: Name.optional(), photoPath: PhotoPath.optional(), ...ProjectFields }) }),
  output: Ok,
});

/** projects.manage. null clears the dot. */
export const projectsSetHealth = defineOp({
  name: 'projects.set_health',
  input: z.strictObject({ projectId: Id, health: ProjectHealth.nullable() }),
  output: Ok,
});

/**
 * projects.manage. Draft -> accepted: TTC sale price and its VAT part, budget frozen (0009 / 0016).
 * Not a draft -> 409 already_decided; VAT above the price -> 400.
 */
export const projectsAccept = defineOp({
  name: 'projects.accept',
  input: z.strictObject({
    projectId: Id,
    salePriceCentimes: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
    saleVatCentimes: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).default(0),
  }),
  output: Ok,
});

/** projects.close. Accepted -> closed (an open run -> 409 project_not_closable; draft too). */
export const projectsClose = defineOp({ name: 'projects.close', input: z.strictObject({ projectId: Id }), output: Ok });
/** projects.close. Draft / accepted -> cancelled with a reason. */
export const projectsCancel = defineOp({
  name: 'projects.cancel',
  input: z.strictObject({ projectId: Id, reason: z.string().trim().min(1).max(500) }),
  output: Ok,
});
/** projects.close. Closed -> accepted (cancelled -> 409 already_decided; else 409 invalid_transition). */
export const projectsReopen = defineOp({ name: 'projects.reopen', input: z.strictObject({ projectId: Id }), output: Ok });

/** projects.manage. Restoring and archiving do not change a project's business status. */
/** Internal roster only. Assigning a member does not change access rights. */
export const projectsCollaborators = defineOp({
  name: 'projects.collaborators',
  input: z.strictObject({ projectId: Id, q: z.string().trim().max(60).nullable().default(null) }),
  output: z.array(z.strictObject({
    userId: Id,
    name: z.string(),
    assigned: z.boolean(),
    available: z.boolean(),
    revision: z.number().int().nonnegative(),
  })),
});

export const projectsSetCollaborator = defineOp({
  name: 'projects.set_collaborator',
  input: z.strictObject({
    projectId: Id,
    userId: Id,
    clientEventId: Id,
    revision: z.number().int().min(0).max(2_147_483_647),
    assigned: z.boolean(),
  }),
  output: IdAnswer,
});

export const projectsSetFiling = defineOp({
  name: 'projects.set_filing',
  input: z.strictObject({
    projectId: Id,
    clientEventId: Id,
    version: z.number().int().min(0).max(2_147_483_647),
    action: z.enum(['archive', 'restore', 'remove']),
  }),
  output: IdAnswer,
});

/**
 * costs.view (owner-only figure). The Bilan tab (M-PR-60): planned (frozen budget totals by kind;
 * sale price null and frozen null without a budget row) vs actual (materials at CMUP, labour = step
 * taps + validated timesheet lines, other by kind, total, sale price, gross margin on the price without
 * VAT; margin null without a sale price). Sum of otherByKind = otherCentimes.
 */
export const projectsSheet = defineOp({
  name: 'projects.sheet',
  input: z.strictObject({ projectId: Id }),
  output: z.strictObject({
    planned: z.strictObject({
      materialCentimes: z.number().int(),
      labourCentimes: z.number().int(),
      overheadCentimes: z.number().int(),
      otherCentimes: z.number().int(),
      totalCentimes: z.number().int(),
      salePriceCentimes: z.number().int().nullable(),
      saleVatCentimes: z.number().int().nullable(),
      frozen: z.boolean().nullable(),
    }),
    actual: z.strictObject({
      materialsCentimes: z.number().int(),
      /** Decimal minutes as the database prints them, e.g. "1072.000". */
      labourMinutes: z.string(),
      labourCentimes: z.number().int(),
      stepLabourCentimes: z.number().int(),
      attendanceLabourCentimes: z.number().int().optional(),
      timesheetMinutes: z.number().int(),
      timesheetLabourCentimes: z.number().int(),
      otherCentimes: z.number().int(),
      otherByKind: z.strictObject({
        subcontracting: z.number().int(),
        equipment: z.number().int(),
        transport: z.number().int(),
        bank_fees: z.number().int(),
        penalties: z.number().int(),
        other: z.number().int(),
      }),
      totalCostCentimes: z.number().int(),
      salePriceCentimes: z.number().int().nullable(),
      saleVatCentimes: z.number().int().nullable(),
      grossMarginCentimes: z.number().int().nullable(),
      grossMarginBp: z.number().int().nullable(),
    }),
  }),
});

/**
 * costs.view. Every line of the "other" figure: confirmed supplier-bill lines without an item (credit
 * notes negative) and confirmed expenses, on the company cost basis. kind = its own kind, else (expense)
 * its category's, else other; kindSet = its own kind is set.
 */
export const projectsCostLines = defineOp({
  name: 'projects.cost_lines',
  input: z.strictObject({ projectId: Id }),
  output: z.array(
    z.strictObject({
      source: ProjectCostLineSource,
      id: Id,
      docId: Id,
      docDate: IsoDate.nullable(),
      label: z.string().nullable(),
      kind: ProjectCostLineKind,
      kindSet: z.boolean(),
      amountCentimes: z.number().int(),
    }),
  ),
});

/** projects.assign_run. Kind of one cost line (null = back to the default). Closed project -> 409 project_closed. */
export const projectsSetCostKind = defineOp({
  name: 'projects.set_cost_kind',
  input: z.strictObject({ source: ProjectCostSource, id: Id, kind: CostKind.nullable() }),
  output: Ok,
});

export const JournalKind = z.enum([
  'project_created',
  'project_accepted',
  'project_closed',
  'note',
  'task_created',
  'task_done',
  'task_cancelled',
  'quote',
  'sales_order',
  'delivery_posted',
  'invoice_posted',
  'credit_note_posted',
  'supplier_invoice',
  'supplier_credit_note',
  'expense',
  'run_created',
  'run_closed',
  'document',
]);

/**
 * projects.manage. Dated events of the project and of its linked records, newest first (Ali's decision
 * 7): project created / accepted / closed, notes on the project (and on its tasks with tasks.manage),
 * tasks created / closed, quotes, orders, posted deliveries and invoices (sales.view), confirmed
 * supplier bills (purchases.view), confirmed expenses (expenses.view), runs, Drive documents linked to
 * the project or its tasks (Drive rules). amountCentimes: TTC of a sale document; a bill = its lines
 * on this project; an expense = its total; null for the rest. Next page: before = the last item.
 */
export const projectsJournal = defineOp({
  name: 'projects.journal',
  input: z.strictObject({
    projectId: Id,
    before: z.strictObject({ at: Timestamp, itemId: z.string().min(1).max(200) }).nullable().default(null),
    limit: z.number().int().min(1).max(100).default(50),
  }),
  output: z.array(
    z.strictObject({
      itemId: z.string(),
      at: Timestamp,
      kind: JournalKind,
      recordType: z.string(),
      recordId: Id,
      label: z.string().nullable(),
      amountCentimes: z.number().int().nullable(),
      authorName: z.string().nullable(),
      body: z.string().nullable(),
    }),
  ),
});

// ---- tags ----------------------------------------------------------------------------------------

export const ProjectTag = z.strictObject({ id: Id, name: z.string(), color: z.number().int() });
/** Every member. The company's tags (projects and tasks share them), by name. */
export const projectTagsList = defineOp({ name: 'project_tags.list', input: z.strictObject({}), output: z.array(ProjectTag) });
/** projects.manage. New (id null) or rename / recolour; same name (any case) -> 409 code_taken. */
export const projectTagsSave = defineOp({
  name: 'project_tags.save',
  input: z.strictObject({ id: Id.nullable().default(null), name: z.string().trim().min(1).max(60), color: Color.default(0) }),
  output: IdAnswer,
});

// ---- stages --------------------------------------------------------------------------------------

export const TaskStage = z.strictObject({
  id: Id,
  name: z.string(),
  position: z.number().int(),
  folded: z.boolean(),
  /** A task dropped here becomes done; a done task dragged out becomes in progress again. */
  isClosed: z.boolean(),
  /** Tasks in the stage, archived ones excluded. */
  taskCount: z.number().int(),
});
/** Every member. The stages of one project in board order ([] for another company's project). */
export const taskStagesList = defineOp({ name: 'task_stages.list', input: z.strictObject({ projectId: Id }), output: z.array(TaskStage) });
/** tasks.manage. New stage at the end (id null; at most 30) or rename / fold / closed flag. */
export const taskStagesSave = defineOp({
  name: 'task_stages.save',
  input: z.strictObject({
    projectId: Id,
    id: Id.nullable().default(null),
    name: StageName,
    folded: z.boolean().default(false),
    isClosed: z.boolean().default(false),
  }),
  output: IdAnswer,
});
/** tasks.manage. Every stage of the project exactly once, in the new order (else 400 invalid_event). */
export const taskStagesReorder = defineOp({
  name: 'task_stages.reorder',
  input: z.strictObject({ projectId: Id, stageIds: z.array(Id).min(1).max(30) }),
  output: Ok,
});

// ---- tasks ---------------------------------------------------------------------------------------

export const TaskAssignee = z.strictObject({ employeeId: Id, name: z.string(), facePhotoPath: z.string() });

export const TaskRow = z.strictObject({
  id: Id,
  projectId: Id,
  projectName: z.string(),
  title: z.string(),
  stageId: Id,
  stageName: z.string(),
  state: TaskState,
  priority: z.number().int(),
  deadline: IsoDate.nullable(),
  plannedMinutes: z.number().int().nullable(),
  spentMinutes: z.number().int(),
  parentTaskId: Id.nullable(),
  subtaskCount: z.number().int(),
  position: z.number().int(),
  assignees: z.array(TaskAssignee),
  tagIds: z.array(Id),
  archived: z.boolean(),
  closedAt: Timestamp.nullable(),
  createdAt: Timestamp,
});

/**
 * Every member. Filters: 'open' / 'closed' (done or cancelled) OR-ed; 'mine' (assigned to my employee),
 * 'unassigned', 'late' (open, deadline before Casablanca today), 'high' (priority 1) AND-ed; 'archived'
 * shows archived tasks only (else they are hidden). Search: title or project name. Groups: project,
 * stage, state, priority. projectId / parentTaskId narrow the list.
 */
export const TasksQuery = listQuery({
  filters: ['open', 'closed', 'mine', 'unassigned', 'late', 'high', 'archived'],
  groupBys: ['project', 'stage', 'state', 'priority'],
  searchFields: ['title', 'project'],
  sortFields: ['position', 'deadline', 'priority', 'created', 'title'],
  defaultSort: { field: 'position', dir: 'asc' },
}).extend({ projectId: Id.nullable().default(null), parentTaskId: Id.nullable().default(null), ...GroupKey });
export const tasksList = defineOp({ name: 'tasks.list', input: TasksQuery, output: listPage(TaskRow) });

/** Every member. Column headers of a board: per stage (count, planned minutes) and per state; archived excluded. */
export const tasksAggregate = defineOp({
  name: 'tasks.aggregate',
  input: z.strictObject({ projectId: Id.nullable().default(null) }),
  output: z.strictObject({
    byStage: z.array(z.strictObject({ stageId: Id, count: z.number().int(), plannedMinutes: z.number().int() })),
    byState: z.array(z.strictObject({ state: TaskState, count: z.number().int() })),
  }),
});

/** Every member. Tasks with a deadline in [from, to] (at most 92 days), archived excluded (PR-23). */
export const tasksCalendar = defineOp({
  name: 'tasks.calendar',
  input: z.strictObject({ from: IsoDate, to: IsoDate, projectId: Id.nullable().default(null) }),
  output: z.array(
    z.strictObject({
      id: Id,
      title: z.string(),
      deadline: IsoDate,
      projectId: Id,
      projectName: z.string(),
      stageId: Id,
      state: TaskState,
      priority: z.number().int(),
    }),
  ),
});

/** Every member. One task, its sub-tasks and parent; null for an unknown id or another company's. */
export const tasksGet = defineOp({
  name: 'tasks.get',
  input: z.strictObject({ taskId: Id }),
  output: TaskRow.extend({
    projectStatus: ProjectStatus.optional(),
    description: z.string(),
    photoPath: z.string().nullable(),
    parentTitle: z.string().nullable(),
    subtasks: z.array(z.strictObject({ id: Id, title: z.string(), state: TaskState, stageId: Id })),
    canEdit: z.boolean(),
  }).nullable(),
});

const TaskFields = {
  parentTaskId: Id.nullable().optional(),
  priority: z.union([z.literal(0), z.literal(1)]).optional(),
  deadline: IsoDate.nullable().optional(),
  plannedMinutes: Minutes.nullable().optional(),
  description: Text.optional(),
  photoPath: PhotoPath.nullable().optional(),
  assigneeIds: z.array(Id).max(50).optional(),
  tagIds: z.array(Id).max(50).optional(),
};

/**
 * tasks.manage. At the end of its stage (the project's first stage when stageId is null); a closed
 * stage makes it done. Sub-tasks: one level, same project (else 400 invalid_event / 404). Same
 * clientEventId + same content -> the same id.
 */
export const tasksCreate = defineOp({
  name: 'tasks.create',
  input: z.strictObject({ clientEventId: Id, projectId: Id, title: Title, stageId: Id.nullable().default(null), ...TaskFields }),
  output: IdAnswer,
});

/** tasks.manage. A key absent = unchanged; assigneeIds / tagIds replace the sets. */
export const tasksUpdate = defineOp({
  name: 'tasks.update',
  input: z.strictObject({ taskId: Id, fields: z.strictObject({ title: Title.optional(), ...TaskFields }) }),
  output: Ok,
});

/**
 * tasks.manage. The drag: the card goes into stageId right after afterTaskId (null = first). The
 * server gives every position (1..n in each stage touched; two drags at once are serialised). The web
 * puts the card back on any error.
 */
export const tasksSetStage = defineOp({
  name: 'tasks.set_stage',
  input: z.strictObject({ taskId: Id, stageId: Id, afterTaskId: Id.nullable().default(null) }),
  output: Ok,
});
/** tasks.manage. done / cancelled set closedAt; the others clear it. */
export const tasksSetState = defineOp({ name: 'tasks.set_state', input: z.strictObject({ taskId: Id, state: TaskState }), output: Ok });
/** tasks.manage. Replaces the assignees (employees, not logins: workers have a face and no login). */
export const tasksAssign = defineOp({
  name: 'tasks.assign',
  input: z.strictObject({ taskId: Id, employeeIds: z.array(Id).max(50) }),
  output: Ok,
});
/** tasks.manage. */
export const tasksArchive = defineOp({ name: 'tasks.archive', input: z.strictObject({ taskId: Id, archived: z.boolean() }), output: Ok });

// ---- timesheets ----------------------------------------------------------------------------------

export const TimesheetRow = z.strictObject({
  id: Id,
  employeeId: Id,
  employeeName: z.string(),
  projectId: Id,
  projectName: z.string(),
  taskId: Id.nullable(),
  taskTitle: z.string().nullable(),
  workDate: IsoDate,
  minutes: z.number().int(),
  note: z.string(),
  status: TimesheetStatus,
  source: TimesheetSource,
  validatedBy: Id.nullable(),
  validatedByName: z.string().nullable(),
  validatedAt: Timestamp.nullable(),
  /** The same employee has a step tap that Casablanca day: possible double count (flag only). */
  overlapsSteps: z.boolean(),
  /** round(minutes x hourly cost copied on the line / 60); null without costs.view. */
  labourCentimes: z.number().int().nullable(),
  costPending: z.boolean().optional(),
  /** A draft the caller may change (own line, or tasks.manage). */
  canEdit: z.boolean(),
});

export const TimesheetGroup = z.strictObject({ key: z.string().nullable(), label: z.string().nullable(), count: z.number().int(), minutes: z.number().int() });

/**
 * timesheets.log. Own lines; every line with timesheets.approve or tasks.manage. Filters: 'draft' /
 * 'validated' OR-ed; 'mine' (my employee), 'overlap' (flagged) AND-ed. FT-03 "À valider" = ['draft'].
 * Search: note, employee name, project name. Groups: employee, project, task, work_date, status;
 * groups and totals carry the minutes.
 */
export const TimesheetsQuery = listQuery({
  filters: ['draft', 'validated', 'mine', 'overlap'],
  groupBys: ['employee', 'project', 'task', 'work_date', 'status'],
  searchFields: ['note', 'employee', 'project'],
  sortFields: ['work_date', 'employee', 'minutes', 'created'],
  defaultSort: { field: 'work_date', dir: 'desc' },
}).extend({
  projectId: Id.nullable().default(null),
  taskId: Id.nullable().default(null),
  employeeId: Id.nullable().default(null),
  from: IsoDate.nullable().default(null),
  to: IsoDate.nullable().default(null),
  ...GroupKey,
});
export const timesheetsList = defineOp({
  name: 'timesheets.list',
  input: TimesheetsQuery,
  output: z.strictObject({
    rows: z.array(TimesheetRow),
    total: z.number().int(),
    groups: z.array(TimesheetGroup),
    totals: z.strictObject({ count: z.number().int(), minutes: z.number().int() }),
  }),
});

/** timesheets.log (same lines as the list). FT-20 "Par employé": minutes per employee and project. */
export const timesheetsAggregate = defineOp({
  name: 'timesheets.aggregate',
  input: z.strictObject({ from: IsoDate.nullable().default(null), to: IsoDate.nullable().default(null), projectId: Id.nullable().default(null) }),
  output: z.array(
    z.strictObject({
      employeeId: Id,
      employeeName: z.string(),
      projectId: Id,
      projectName: z.string(),
      minutes: z.number().int(),
      validatedMinutes: z.number().int(),
    }),
  ),
});

/**
 * timesheets.log. employeeId null = my active employee (created at zero cost on first use; multiple active links need HR). Another
 * employee needs tasks.manage (else 403). The hourly cost is copied now (never returned). Same
 * clientEventId + same content -> the same id.
 */
export const timesheetsLog = defineOp({
  name: 'timesheets.log',
  input: z.strictObject({
    clientEventId: Id,
    employeeId: Id.nullable().default(null),
    projectId: Id,
    taskId: Id.nullable().default(null),
    workDate: IsoDate,
    minutes: z.number().int().min(1).max(1440),
    note: z.string().trim().max(500).default(''),
  }),
  output: IdAnswer,
});

/** timesheets.log. A draft line (own, or tasks.manage); a key absent = unchanged. Changing projectId alone clears taskId. */
export const timesheetsUpdate = defineOp({
  name: 'timesheets.update',
  input: z.strictObject({
    lineId: Id,
    fields: z.strictObject({
      employeeId: Id.optional(),
      projectId: Id.optional(),
      taskId: Id.nullable().optional(),
      workDate: IsoDate.optional(),
      minutes: z.number().int().min(1).max(1440).optional(),
      note: z.string().trim().max(500).optional(),
    }),
  }),
  output: Ok,
});

/** timesheets.log. Deletes a draft line (own, or tasks.manage). */
export const timesheetsDeleteDraft = defineOp({ name: 'timesheets.delete_draft', input: z.strictObject({ lineId: Id }), output: Ok });

/** timesheets.approve. Validates draft lines (already validated ones skipped); validated = lines this call validated. */
export const timesheetsValidate = defineOp({
  name: 'timesheets.validate',
  input: z.strictObject({ lineIds: z.array(Id).min(1).max(200) }),
  output: z.strictObject({ validated: z.number().int() }),
});

export const PROJECTS_OPS = [
  projectsList,
  projectsAggregate,
  projectsGet,
  projectsCreate,
  projectsUpdate,
  projectsSetHealth,
  projectsAccept,
  projectsClose,
  projectsCancel,
  projectsReopen,
  projectsCollaborators,
  projectsSetCollaborator,
  projectsSetFiling,
  projectsSheet,
  projectsCostLines,
  projectsSetCostKind,
  projectsJournal,
  projectTagsList,
  projectTagsSave,
  taskStagesList,
  taskStagesSave,
  taskStagesReorder,
  tasksList,
  tasksAggregate,
  tasksCalendar,
  tasksGet,
  tasksCreate,
  tasksUpdate,
  tasksSetStage,
  tasksSetState,
  tasksAssign,
  tasksArchive,
  timesheetsList,
  timesheetsAggregate,
  timesheetsLog,
  timesheetsUpdate,
  timesheetsDeleteDraft,
  timesheetsValidate,
] as const;
