// Pointage (0080, 0105): the contract side. 19 ops; the site phone reads and drafts sheets and lists
// proposals, never signs or proposes; sign and day corrections ask for a PIN; no rate on site shapes.
import { describe, expect, it } from 'vitest';
import {
  ALL_OPS,
  ATTENDANCE_OPS,
  attendanceSheetSave,
  DB_CODES,
  SheetView,
  workersAccept,
  workersDeleteIdNumber,
  workersPropose,
  workersReject,
  workersSave,
  WORKER_TRADES,
} from '../src/index.js';

const ID = '7d1b2c3e-0000-4000-8000-000000000001';

describe('pointage contract', () => {
  it('19 ops in ALL_OPS; shop: sheet_get / sheet_save / list / my_sites / proposals; step-up: sign, day_correct', () => {
    expect(ATTENDANCE_OPS.length).toBe(19);
    for (const o of ATTENDANCE_OPS) {
      expect(ALL_OPS).toContain(o);
      expect(o.name).toMatch(/^(attendance|workers)\.[a-z_]+$/);
    }
    expect(ATTENDANCE_OPS.filter((o) => o.shop).map((o) => o.name).sort()).toEqual([
      'attendance.list',
      'attendance.my_sites',
      'attendance.sheet_get',
      'attendance.sheet_save',
      'workers.proposals',
    ]);
    // PIN reduction 2026-12-04: signing and correcting ask no PIN (pay is gated at payroll)
    expect(ATTENDANCE_OPS.filter((o) => o.stepUp || o.pinGate).map((o) => o.name).sort()).toEqual([]);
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

  it('propose: idNumber optional, 1-2 letters + digits (spaces / dashes dropped); accept may omit it (the site CIN)', () => {
    const base = { clientEventId: ID, projectId: ID, displayName: 'Y', facePhotoPath: `file:${ID}`, idFileId: ID };
    expect(workersPropose.input.parse(base).idNumber).toBeNull();
    for (const ok of ['BK123456', 'a12345', 'bk 123-456', 'AB.12/34']) expect(workersPropose.input.safeParse({ ...base, idNumber: ok }).success).toBe(true);
    for (const bad of ['123456', 'ABC1234', 'B', 'BK12A4', '']) expect(workersPropose.input.safeParse({ ...base, idNumber: bad }).success).toBe(false);
    expect(workersAccept.input.parse({ proposalId: ID })).toEqual({ proposalId: ID });
    expect(workersAccept.input.safeParse({ proposalId: ID, idNumber: '123456' }).success).toBe(false);
    expect(workersPropose.input.safeParse({ ...base, idNumber: 'A12' }).success).toBe(false);
    expect(workersPropose.input.safeParse({ ...base, idNumber: `AB${'1'.repeat(19)}` }).success).toBe(false);
    expect(workersReject.input.parse({ proposalId: ID, note: 'Non' })).toEqual({ proposalId: ID, note: 'Non', deleteIdNumber: false, clientEventId: null });
    expect(workersDeleteIdNumber.shop).toBe(false);
  });

  it('accept: a typed CIN is checked loosely; workers.save keeps absent keys absent', () => {
    expect(workersAccept.input.safeParse({ proposalId: ID, idNumber: 'AB' }).success).toBe(false);
    expect(workersAccept.input.parse({ proposalId: ID, idNumber: 'AB123456' })).toEqual({ proposalId: ID, idNumber: 'AB123456' });
    expect(workersSave.input.parse({ id: ID, trade: 'Maçon' })).toEqual({ id: ID, trade: 'Maçon' });
  });
});
