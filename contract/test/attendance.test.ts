// Pointage (0080): the contract side. 17 ops; the site phone reads and drafts sheets and lists
// proposals, never signs or proposes; sign and day corrections ask for a PIN; no rate on site shapes.
import { describe, expect, it } from 'vitest';
import {
  ALL_OPS,
  ATTENDANCE_OPS,
  attendanceSheetSave,
  DB_CODES,
  SheetView,
  workersAccept,
  workersSave,
  WORKER_TRADES,
} from '../src/index.js';

const ID = '7d1b2c3e-0000-4000-8000-000000000001';

describe('pointage contract', () => {
  it('17 ops in ALL_OPS; shop: sheet_get / sheet_save / list / proposals; step-up: sign, day_correct', () => {
    expect(ATTENDANCE_OPS.length).toBe(17);
    for (const o of ATTENDANCE_OPS) {
      expect(ALL_OPS).toContain(o);
      expect(o.name).toMatch(/^(attendance|workers)\.[a-z_]+$/);
    }
    expect(ATTENDANCE_OPS.filter((o) => o.shop).map((o) => o.name).sort()).toEqual([
      'attendance.list',
      'attendance.sheet_get',
      'attendance.sheet_save',
      'workers.proposals',
    ]);
    expect(ATTENDANCE_OPS.filter((o) => o.stepUp).map((o) => o.name).sort()).toEqual(['attendance.day_correct', 'attendance.sheet_sign']);
    expect(DB_CODES).toEqual(expect.arrayContaining(['worker_busy', 'proposal_pending', 'duplicate_id_number']));
    expect(WORKER_TRADES).toContain('Maçon');
  });

  it('sheet_save: a day is an employee XOR a proposal; defaults; at most 300 rows; extra keys refused', () => {
    const base = { clientEventId: ID, projectId: ID, workDate: '2026-11-18' };
    expect(attendanceSheetSave.input.parse({ ...base, days: [{ employeeId: ID, state: 'present' }] }).days[0]).toEqual({
      employeeId: ID,
      proposalId: null,
      state: 'present',
      minutes: null,
      overtimeMinutes: 0,
      lotId: null,
      note: '',
    });
    expect(attendanceSheetSave.input.safeParse({ ...base, days: [{ state: 'present' }] }).success).toBe(false);
    expect(attendanceSheetSave.input.safeParse({ ...base, days: [{ employeeId: ID, proposalId: ID, state: 'demi' }] }).success).toBe(false);
    expect(attendanceSheetSave.input.safeParse({ ...base, days: [{ employeeId: ID, state: 'malade' }] }).success).toBe(false);
    expect(attendanceSheetSave.input.safeParse({ ...base, days: [{ employeeId: ID, state: 'present', dayRateCentimes: 1 }] }).success).toBe(false);
    expect(attendanceSheetSave.input.safeParse({ ...base, days: Array(301).fill({ employeeId: ID, state: 'absent' }) }).success).toBe(false);
  });

  it('what a site sees has no CIN, CNSS number, rate or gross key', () => {
    const keys = JSON.stringify([SheetView.shape.roster.element.shape, SheetView.shape.days.element.shape].map((s) => Object.keys(s)));
    expect(keys).not.toMatch(/idNumber|cnssNumber|rate|gross/i);
  });

  it('accept needs a CIN; workers.save keeps absent keys absent', () => {
    expect(workersAccept.input.safeParse({ proposalId: ID }).success).toBe(false);
    expect(workersAccept.input.parse({ proposalId: ID, idNumber: 'AB123456' })).toEqual({ proposalId: ID, idNumber: 'AB123456' });
    expect(workersSave.input.parse({ id: ID, trade: 'Maçon' })).toEqual({ id: ID, trade: 'Maçon' });
  });
});
