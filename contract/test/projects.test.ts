// Projets (0066): the contract side. Op names, enums-only list queries, bounded inputs.
import { describe, expect, it } from 'vitest';
import {
  ALL_OPS,
  PROJECTS_OPS,
  ProjectsQuery,
  projectsCreate,
  projectsSetCostKind,
  tasksCreate,
  TasksQuery,
  timesheetsLog,
  TimesheetsQuery,
  timesheetsValidate,
} from '../src/index.js';

const ID = '7d1b2c3e-0000-4000-8000-000000000001';

describe('projects contract', () => {
  it('38 ops, all in ALL_OPS, none for the shop phone, none step-up, names in the five families', () => {
    expect(PROJECTS_OPS.length).toBe(38);
    expect(PROJECTS_OPS.map(o => o.name)).toEqual(expect.arrayContaining([
      'projects.collaborators', 'projects.set_collaborator', 'projects.set_filing',
    ]));
    for (const o of PROJECTS_OPS) {
      expect(ALL_OPS).toContain(o);
      expect([o.name, o.shop, o.stepUp]).toEqual([o.name, false, false]);
      expect(o.name).toMatch(/^(projects|project_tags|task_stages|tasks|timesheets)\.[a-z_]+$/);
    }
    expect(new Set(ALL_OPS.map((o) => o.name)).size).toBe(ALL_OPS.length);
  });

  it('list queries: defaults, enums only', () => {
    expect(TasksQuery.parse({})).toMatchObject({ filters: [], sort: { field: 'position', dir: 'asc' }, projectId: null, parentTaskId: null, groupKey: null });
    expect(TasksQuery.safeParse({ filters: ['blocked'] }).success).toBe(false);
    expect(ProjectsQuery.safeParse({ groupBy: 'manager', search: { field: 'customer', text: 'x' } }).success).toBe(true);
    expect(ProjectsQuery.safeParse({ sort: { field: 'margin', dir: 'asc' } }).success).toBe(false);
    expect(TimesheetsQuery.parse({ filters: ['draft'] })).toMatchObject({ sort: { field: 'work_date', dir: 'desc' }, from: null, to: null });
    expect(TimesheetsQuery.safeParse({ extra: 1 }).success).toBe(false);
  });

  it('writes: minutes 1..1440, photo only file:<uuid>, priority 0 | 1, cost kinds fixed, at most 200 lines validated', () => {
    const line = { clientEventId: ID, projectId: ID, workDate: '2026-03-03', minutes: 30 };
    expect(timesheetsLog.input.parse(line)).toMatchObject({ employeeId: null, taskId: null, note: '' });
    expect(timesheetsLog.input.safeParse({ ...line, minutes: 0 }).success).toBe(false);
    expect(timesheetsLog.input.safeParse({ ...line, minutes: 1441 }).success).toBe(false);
    expect(timesheetsLog.input.safeParse({ ...line, minutes: 1.5 }).success).toBe(false);
    expect(projectsCreate.input.safeParse({ clientEventId: ID, name: 'X', photoPath: 'photos/x.jpg' }).success).toBe(false);
    expect(tasksCreate.input.safeParse({ clientEventId: ID, projectId: ID, title: 'T', priority: 2 }).success).toBe(false);
    expect(projectsSetCostKind.input.safeParse({ source: 'expense', id: ID, kind: 'fuel' }).success).toBe(false);
    expect(projectsSetCostKind.input.safeParse({ source: 'expense', id: ID, kind: null }).success).toBe(true);
    expect(timesheetsValidate.input.safeParse({ lineIds: Array(201).fill(ID) }).success).toBe(false);
    expect(timesheetsValidate.input.safeParse({ lineIds: [] }).success).toBe(false);
  });
});
