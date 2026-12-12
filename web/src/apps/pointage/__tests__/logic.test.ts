// Pointage pure helpers: the day window, the marks sent by sheet_save (stable order = same event id), the site's
// team on the grid, the refusals (four eyes), the event-id rule, the photo checks, the CIN in the note, months.
import { afterEach, describe, expect, it } from 'vitest';
import { ApiFailure } from '../../../api/errors';
import { fixtureTransport } from '../../../api/transport';
import { fileKey, resetPending, uploadPhoto, withEvent } from '../events';
import { photoUploadRoute } from '../fixtures';
import {
  countMarks,
  dayLabel,
  daysInput,
  faces,
  formatMinutes,
  marksFrom,
  marksOfDays,
  monthLabel,
  normalizeIdRef,
  normalizeSiteCin,
  wallClock,
  NOTHING_WRITTEN,
  parseMonth,
  photoProblem,
  pickDay,
  refusalOf,
  rollCallDays,
  sameMarks,
  shiftMonth,
  type SheetView,
  proposalInputOk,
} from '../logic';

const NOW = new Date('2026-11-18T09:00:00Z');
const uuid = (n: number) => `00000000-0000-4000-8000-0000000b${String(n).padStart(4, '0')}`;

afterEach(() => resetPending());

describe('the day window', () => {
  it('today and the 7 days before, Casablanca time, newest first', () => {
    const days = rollCallDays(NOW);
    expect(days).toHaveLength(8);
    expect(days[0]).toBe('2026-11-18');
    expect(days[7]).toBe('2026-11-11');
    // 23:30 UTC on 18 June 2024 is already the 19th in Casablanca (UTC+1)
    expect(rollCallDays(new Date('2024-06-18T23:30:00Z'))[0]).toBe('2024-06-19');
  });

  it('a day from the URL outside the window falls back to today', () => {
    expect(pickDay('2026-11-15', NOW)).toBe('2026-11-15');
    expect(pickDay('2026-11-10', NOW)).toBe('2026-11-18');
    expect(pickDay('2026-11-19', NOW)).toBe('2026-11-18');
    expect(pickDay(null, NOW)).toBe('2026-11-18');
  });
});

describe('marks', () => {
  it('sheet_save days: sorted by key (same marks = same content), absent never carries overtime', () => {
    const a = { [`p:${uuid(2)}`]: { state: 'demi' as const, overtimeMinutes: 30 }, [`e:${uuid(1)}`]: { state: 'absent' as const, overtimeMinutes: 60 } };
    const b = { [`e:${uuid(1)}`]: { state: 'absent' as const, overtimeMinutes: 60 }, [`p:${uuid(2)}`]: { state: 'demi' as const, overtimeMinutes: 30 } };
    expect(daysInput(a)).toEqual([
      { employeeId: uuid(1), proposalId: null, state: 'absent', minutes: null, overtimeMinutes: 0, lotId: null, note: '' },
      { employeeId: null, proposalId: uuid(2), state: 'demi', minutes: null, overtimeMinutes: 30, lotId: null, note: '' },
    ]);
    expect(JSON.stringify(daysInput(a))).toBe(JSON.stringify(daysInput(b)));
    expect(sameMarks(a, b)).toBe(true);
    expect(countMarks(a, 5)).toEqual({ present: 0, demi: 1, absent: 1, unmarked: 3 });
  });

  it('marks from the server: roll call rows only (a reversal / correction is the office\'s)', () => {
    const row = (n: number, entry: 'roll_call' | 'reversal', employeeId: string | null, proposalId: string | null = null) => ({
      id: uuid(100 + n), employeeId, proposalId, displayName: 'X', facePhotoPath: '', proposalStatus: null, state: 'present' as const, minutes: null, overtimeMinutes: 30, lotId: null, note: '', entry, reversesDayId: null, reason: null, reversed: false, createdAt: '',
    });
    const view = { projectId: uuid(9), workDate: '2026-11-18', sheet: null, days: [row(1, 'roll_call', uuid(1)), row(2, 'reversal', uuid(2)), row(3, 'roll_call', null, uuid(3))], roster: [], proposals: [] } as SheetView;
    const rich = marksFrom({ ...view, days: [{ ...row(4, 'roll_call', uuid(4), uuid(5)), lotId: uuid(6), minutes: 205, note: 'Mur nord' }, ...view.days] });
    rich[`e:${uuid(1)}`] = { state: 'demi', overtimeMinutes: 0 };
    const saved = daysInput(rich);
    expect(saved).toContainEqual({ employeeId: null, proposalId: uuid(5), minutes: 205, note: 'Mur nord', lotId: uuid(6), state: 'present', overtimeMinutes: 30 });
    expect(daysInput(marksOfDays(saved)).sort((a, b) => String(a.proposalId).localeCompare(String(b.proposalId)))).toEqual([...saved].sort((a, b) => String(a.proposalId).localeCompare(String(b.proposalId))));
    expect(marksFrom(view)).toEqual({ [`e:${uuid(1)}`]: { state: 'present', overtimeMinutes: 30 }, [`p:${uuid(3)}`]: { state: 'present', overtimeMinutes: 30 } });
  });
});

describe('faces on the grid', () => {
  const roster = (n: number, name: string) => ({ employeeId: uuid(n), displayName: name, facePhotoPath: '', trade: 'Maçon', workerKind: 'journalier' as const, noCnss: n === 3 });
  const view = (days: SheetView['days'] = []): SheetView => ({ projectId: uuid(9), workDate: '2026-11-18', sheet: null, days, roster: [roster(1, 'Ziad'), roster(2, 'Ali'), roster(3, 'Badr')], proposals: [{ proposalId: uuid(50), displayName: 'Omar', facePhotoPath: '', trade: '' }] });
  const prevRow = (employeeId: string) => ({ id: uuid(200), employeeId, proposalId: null, displayName: '', facePhotoPath: '', proposalStatus: null, state: 'present' as const, minutes: null, overtimeMinutes: 0, lotId: null, note: '', entry: 'roll_call' as const, reversesDayId: null, reason: null, reversed: false, createdAt: '' });

  it('first day of a site (no team yet): everybody, the proposed first', () => {
    const f = faces(view());
    expect(f.team.map((x) => x.displayName)).toEqual(['Omar', 'Ali', 'Badr', 'Ziad']);
    expect(f.others).toEqual([]);
    expect(f.team.find((x) => x.displayName === 'Badr')?.noCnss).toBe(true);
    expect(f.team[0]?.proposed).toBe(true);
  });

  it('the team = the previous sheet\'s workers; the rest behind "Autres ouvriers"', () => {
    const f = faces(view(), [prevRow(uuid(1))]);
    expect(f.team.map((x) => x.displayName)).toEqual(['Omar', 'Ziad']);
    expect(f.others.map((x) => x.displayName)).toEqual(['Ali', 'Badr']);
  });
});

describe('refusals', () => {
  it('403 forbidden_role on an office decision = four eyes ("self"); elsewhere = no right', () => {
    const e = new ApiFailure(403, 'forbidden_role');
    expect(refusalOf(e, true)).toBe('self');
    expect(refusalOf(e)).toBe('forbidden');
    expect(refusalOf(new ApiFailure(0, 'network'))).toBe('network');
    expect(refusalOf(new ApiFailure(502, 'internal'))).toBe('network');
    expect(refusalOf(new ApiFailure(409, 'worker_busy'))).toBe('worker_busy');
    expect(refusalOf(new ApiFailure(401, 'pin_required'))).toBe('pin');
    expect(refusalOf(new ApiFailure(200, 'bad_answer'))).toBe('other');
    expect(NOTHING_WRITTEN).not.toContain('network');
    expect(NOTHING_WRITTEN).not.toContain('invalid_event');
    expect(NOTHING_WRITTEN).not.toContain('other');
  });
});

describe('event ids (money.tsx rule)', () => {
  it('kept after a network failure, renewed after a refusal that wrote nothing, dropped after a success', async () => {
    const seen: string[] = [];
    const fail = (e: ApiFailure) => async (id: string) => {
      seen.push(id);
      throw e;
    };
    await expect(withEvent('k', fail(new ApiFailure(0, 'network')))).rejects.toThrow();
    await expect(withEvent('k', fail(new ApiFailure(0, 'network')))).rejects.toThrow();
    expect(seen[0]).toBe(seen[1]);
    await expect(withEvent('k', fail(new ApiFailure(409, 'worker_busy')))).rejects.toThrow();
    await withEvent('k', async (id) => seen.push(id));
    expect(seen[2]).toBe(seen[0]);
    expect(seen[3]).not.toBe(seen[2]);
    await withEvent('k', async (id) => seen.push(id));
    expect(seen[4]).not.toBe(seen[3]);
  });

  it('a photo keeps its file id until it is accepted; kind drive for the ID card', async () => {
    let n = 0;
    const t = fixtureTransport([], {
      'POST /v1/files': (body) => (++n === 1 ? { status: 503, body: { code: 'internal' } } : photoUploadRoute(body)),
    });
    const file = new File(['abc'], 'cin.jpg', { type: 'image/jpeg', lastModified: 1 });
    const key = fileKey('id', file);
    await expect(uploadPhoto(t, key, 'drive', file)).rejects.toThrow();
    const id = await uploadPhoto(t, key, 'drive', file);
    const queries = t.calls.map((c) => (c.input as { query: string }).query);
    expect(queries[0]).toBe(queries[1]);
    expect(queries[0]).toBe(`id=${id}&kind=drive`);
  });
});

describe('photos and identity', () => {
  it('only jpeg / png / webp, within the size of their kind', () => {
    expect(photoProblem({ type: 'image/jpeg', size: 10 }, 100)).toBeNull();
    expect(photoProblem({ type: 'image/webp', size: 10 }, 100)).toBeNull();
    expect(photoProblem({ type: 'application/pdf', size: 10 }, 100)).toBe('type');
    expect(photoProblem({ type: 'image/heic', size: 10 }, 100)).toBe('type');
    expect(photoProblem({ type: 'image/png', size: 101 }, 100)).toBe('size');
    expect(photoProblem({ type: 'image/png', size: 0 }, 100)).toBe('size');
  });

  it('CIN / CNSS: spaces, dashes, dots, slashes dropped, upper case, 4 to 20 letters or numbers', () => {
    expect(normalizeIdRef(' bk-556.677/ ')).toBe('BK556677');
    expect(normalizeIdRef('AB1')).toBeNull();
    expect(normalizeIdRef('AB12')).toBe('AB12');
    expect(normalizeIdRef('A'.repeat(21))).toBeNull();
    expect(normalizeIdRef('AB12=+')).toBeNull();
  });

  it('the site CIN as the contract takes it: 1 or 2 letters then digits', () => {
    expect(normalizeSiteCin('bk 556-677')).toBe('BK556677');
    expect(normalizeSiteCin('a.12/345')).toBe('A12345');
    expect(normalizeSiteCin('ABC123')).toBeNull();
    expect(normalizeSiteCin('123456')).toBeNull();
    expect(normalizeSiteCin('')).toBeNull();
  });

  it("the server's wall-clock text is laid out, never computed", () => {
    expect(wallClock('2026-11-18T10:05')).toBe('18/11/2026 10:05');
    expect(wallClock('2026-11-18T23:59:00')).toBe('18/11/2026 23:59');
    expect(wallClock('hier soir')).toBe('hier soir');
    expect(wallClock(null)).toBe('');
  });
});

describe('months and minutes', () => {
  it('shows the Arabic weekday and month and keeps the numeric date in reading order', () => {
    expect(dayLabel('2026-11-18', 'ar')).toBe('الأربعاء \u206618/11\u2069');
    expect(monthLabel({ year: 2026, month: 11 }, 'ar')).toBe('نونبر 2026');
  });

  it('parse, shift, label', () => {
    expect(parseMonth('2026-02', NOW)).toEqual({ year: 2026, month: 2 });
    expect(parseMonth('2026-13', NOW)).toEqual({ year: 2026, month: 11 });
    expect(parseMonth(null, NOW)).toEqual({ year: 2026, month: 11 });
    expect(shiftMonth({ year: 2026, month: 1 }, -1)).toEqual({ year: 2025, month: 12 });
    expect(shiftMonth({ year: 2026, month: 12 }, 1)).toEqual({ year: 2027, month: 1 });
    expect(monthLabel({ year: 2026, month: 11 })).toBe('novembre 2026');
  });

  it('overtime minutes in words', () => {
    expect(formatMinutes(0)).toBe('0');
    expect(formatMinutes(30)).toBe('30 min');
    expect(formatMinutes(60)).toBe('1 h');
    expect(formatMinutes(90)).toBe('1 h 30');
  });
});

describe('BTP-013 proposalInputOk (what else the server refuses as invalid_event)', () => {
  it('a valid name, trade, note and an image card -> true; anything else -> false', () => {
    const ok = { displayName: 'Brahim Lahlou', trade: 'Coffreur', note: '' };
    expect(proposalInputOk(ok, { type: 'image/jpeg' })).toBe(true);
    expect(proposalInputOk({ ...ok, displayName: '   ' }, { type: 'image/jpeg' })).toBe(false);
    expect(proposalInputOk({ ...ok, displayName: 'x'.repeat(81) }, { type: 'image/jpeg' })).toBe(false);
    expect(proposalInputOk({ ...ok, trade: 'x'.repeat(61) }, { type: 'image/png' })).toBe(false);
    expect(proposalInputOk({ ...ok, note: 'x'.repeat(501) }, { type: 'image/webp' })).toBe(false);
    expect(proposalInputOk(ok, { type: 'image/heic' })).toBe(false);
  });
});

it('restores a queued accepted proposal under the employee card while retaining its source', () => {
  const original = { 'e:worker': { state: 'present' as const, proposalId: 'applicant', minutes: 435, overtimeMinutes: 15, lotId: 'site', note: 'A' } };
  expect(marksOfDays(daysInput(original), { applicant: 'worker' })).toEqual(original);
});
