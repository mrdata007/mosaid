import { expect, it } from 'vitest';
import { byEmployee } from '../timesheets';

it('groups by employee id and preserves every project in the breakdown', () => {
  const a = { employeeId: 'a', employeeName: 'Samir', projectId: '1', projectName: 'A', minutes: 80, validatedMinutes: 40 };
  const b = { ...a, projectId: '2', projectName: 'B', minutes: 50, validatedMinutes: 50 };
  const c = { ...a, employeeId: 'b' };
  const rows = byEmployee([a, c, b]);
  expect(rows).toHaveLength(2);
  expect(rows[0]).toMatchObject({ minutes: 130, validatedMinutes: 90, entries: [a, b] });
  expect(rows[1]).toMatchObject({ minutes: 80, validatedMinutes: 40, entries: [c] });
  expect(a.minutes).toBe(80);
  expect(byEmployee([])).toEqual([]);
});
