// Pointage (CW2, plan-construction C-6 / C-7, contract attendance.ts): pure helpers of the roll call and the
// office screens. The site chief taps each face (présent / demi-journée / absent, overtime minutes) and signs
// with his PIN; the office validates. Mosaid COUNTS days: no amount is computed here (the gross comes from the
// server, wages.view only).
import type { attendanceDayCorrect, attendanceSheetGet, attendanceSheetSave, OpInput, OpOutput } from '@erp/contract';
import { ApiFailure } from '../../api/errors';
import { formatNumber } from '../../i18n/format';
import { normalizeDigits } from '../../views/form/parse';

export type SheetView = NonNullable<OpOutput<typeof attendanceSheetGet>>;
export type DayRow = SheetView['days'][number];
export type RosterRow = SheetView['roster'][number];
export type DayState = 'present' | 'demi' | 'absent';
export type DayInput = OpInput<typeof attendanceSheetSave>['days'][number];

/**
 * Today in Morocco as YYYY-MM-DD (the database's day; same as Comptabilité money.tsx todayIso, kept here so the
 * e2e fixtures load this file without the screens).
 */
export function todayIso(now = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Casablanca', year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
}

/** The days a roll call may be made for (database: today and the 7 days before, Casablanca time). */
export const DAYS_BACK = 7;

/** YYYY-MM-DD plus n days (UTC arithmetic on a calendar date). */
export function addDays(iso: string, n: number): string {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

/** Today then the 7 days before, newest first. */
export function rollCallDays(now = new Date()): string[] {
  const today = todayIso(now);
  return Array.from({ length: DAYS_BACK + 1 }, (_, i) => addDays(today, -i));
}

/** A day from the URL, kept only inside the window (else today). */
export function pickDay(raw: string | null, now = new Date()): string {
  const days = rollCallDays(now);
  return raw && days.includes(raw) ? raw : days[0]!;
}

// ---- the marks of a roll call ----

/** One face's mark: an employee ("e:<id>") or a proposed worker ("p:<id>"). */
export interface Mark {
  minutes?: number;
  lotId?: string;
  note?: string;
  proposalId?: string;
  state: DayState;
  overtimeMinutes: number;
}
export type Marks = Record<string, Mark>;

export const employeeKey = (id: string) => `e:${id}`;
export const proposalKey = (id: string) => `p:${id}`;

/** The rows that count now: the chief's roll call rows (a reversal / correction is the office's). */
export function rollCallRows(days: readonly DayRow[]): DayRow[] {
  return days.filter((d) => d.entry === 'roll_call');
}

/** The rows of a sheet as the office reads them: the roll call and the office's corrections (never the reversal rows). */
export function officeRows(days: readonly DayRow[]): DayRow[] {
  return days.filter((d) => d.entry !== 'reversal');
}

// ---- a day corrected on a validated sheet (attendance.day_correct, attendance.approve + PIN) ----

/** 'cancel' = the day no longer counts (a reversal only, state null). */
export type CorrectState = DayState | 'cancel';
export interface CorrectDraft {
  state: CorrectState;
  overtimeMinutes: number;
  reason: string;
}
export type DayCorrectContent = Omit<OpInput<typeof attendanceDayCorrect>, 'clientEventId'>;

/** A row the office may correct: not a reversal, not already corrected, not a worker still proposed or refused. */
export function correctable(d: DayRow): boolean {
  return d.entry !== 'reversal' && !d.reversed && d.proposalStatus !== 'propose' && d.proposalStatus !== 'refuse';
}

/** The dialog's start: the row as it is. */
export function correctDraftOf(d: DayRow): CorrectDraft {
  return { state: d.state, overtimeMinutes: d.overtimeMinutes, reason: '' };
}

/** Does the draft change the row? (same state and overtime = nothing to correct; cancelling always does) */
export function correctionChanges(day: Pick<DayRow, 'state' | 'overtimeMinutes'>, d: CorrectDraft): boolean {
  if (d.state === 'cancel') return true;
  const ot = d.state === 'absent' ? 0 : d.overtimeMinutes;
  return d.state !== day.state || ot !== day.overtimeMinutes;
}

/** attendance.day_correct without its event id, or 'reason' when the reason is missing (1 to 500 characters). */
export function dayCorrectContent(dayId: string, d: CorrectDraft): DayCorrectContent | 'reason' {
  const reason = d.reason.trim();
  if (reason.length === 0 || reason.length > 500) return 'reason';
  if (d.state === 'cancel') return { dayId, state: null, minutes: null, overtimeMinutes: null, reason };
  return { dayId, state: d.state, minutes: null, overtimeMinutes: d.state === 'absent' ? 0 : Math.max(0, Math.min(1440, Math.round(d.overtimeMinutes))), reason };
}

function markOf(d: DayInput): Mark {
  return {
    state: d.state, overtimeMinutes: d.overtimeMinutes,
    ...(d.minutes != null ? { minutes: d.minutes } : {}),
    ...(d.lotId ? { lotId: d.lotId } : {}),
    ...(d.note ? { note: d.note } : {}),
    // An accepted proposal has both ids on read. Submit the proposal so the
    // database resolves its employee and preserves the original relationship.
    ...(d.employeeId && d.proposalId ? { proposalId: d.proposalId } : {}),
  };
}

/** The marks of the sheet as the server has it. */
export function marksFrom(view: SheetView | null | undefined): Marks {
  const out: Marks = {};
  for (const d of rollCallRows(view?.days ?? [])) {
    const key = d.employeeId ? employeeKey(d.employeeId) : d.proposalId ? proposalKey(d.proposalId) : null;
    if (key) out[key] = markOf(d);
  }
  return out;
}

/** The marks of days kept in the outbox (the inverse of daysInput). */
export function marksOfDays(days: readonly DayInput[], resolved: Readonly<Record<string, string>> = {}): Marks {
  const out: Marks = {};
  for (const row of days) {
    const d = row.proposalId && resolved[row.proposalId] ? { ...row, employeeId: resolved[row.proposalId]! } : row;
    const key = d.employeeId ? employeeKey(d.employeeId) : d.proposalId ? proposalKey(d.proposalId) : null;
    if (key) out[key] = markOf(d);
  }
  return out;
}

/** The days sent by attendance.sheet_save, in a stable order (same marks = same content = same event id). */
export function daysInput(marks: Marks): DayInput[] {
  return Object.keys(marks)
    .sort()
    .map((key) => {
      const m = marks[key]!;
      const id = key.slice(2);
      const overtimeMinutes = m.state === 'absent' ? 0 : m.overtimeMinutes;
      const who = key.startsWith('e:') && !m.proposalId ? { employeeId: id, proposalId: null } : { employeeId: null, proposalId: m.proposalId ?? id };
      return { ...who, state: m.state, minutes: m.minutes ?? null, overtimeMinutes, lotId: m.lotId ?? null, note: m.note ?? '' };
    });
}

export function sameMarks(a: Marks, b: Marks): boolean {
  return JSON.stringify(daysInput(a)) === JSON.stringify(daysInput(b));
}

export interface Counts {
  present: number;
  demi: number;
  absent: number;
  unmarked: number;
}

export function countMarks(marks: Marks, faces: number): Counts {
  const c: Counts = { present: 0, demi: 0, absent: 0, unmarked: 0 };
  for (const m of Object.values(marks)) c[m.state] += 1;
  c.unmarked = Math.max(0, faces - c.present - c.demi - c.absent);
  return c;
}

/** Overtime choices of the roll call (minutes): big buttons, no typing. */
export const OVERTIME_STEPS = [0, 30, 60, 90, 120, 180, 240] as const;

/** 90 -> "1 h 30", 60 -> "1 h", 30 -> "30 min", 0 -> "0". */
export function formatMinutes(min: number): string {
  if (min <= 0) return '0';
  const h = Math.floor(min / 60);
  const m = min % 60;
  if (h === 0) return `${m} min`;
  return m === 0 ? `${h} h` : `${h} h ${String(m).padStart(2, '0')}`;
}

// ---- who is on the grid ----

export interface Face {
  key: string;
  displayName: string;
  facePhotoPath: string;
  trade: string;
  noCnss: boolean;
  /** A worker proposed from the site, not decided yet (shown "Nouveau"). */
  proposed: boolean;
}

/**
 * The faces of the grid. attendance.sheet_get sends every active worker the caller may tap (verdict C2a: the
 * site phone receives the whole roster); the screen shows the site's team first: workers on this sheet, on the
 * site's previous sheet, and the workers proposed here. The others come behind "Autres ouvriers". When the site
 * has no team yet (first day), everybody is shown.
 */
export function faces(view: SheetView, previous: readonly DayRow[] = []): { team: Face[]; others: Face[] } {
  const onSite = new Set<string>();
  for (const d of [...rollCallRows(view.days), ...rollCallRows([...previous])]) if (d.employeeId) onSite.add(d.employeeId);
  const roster: Face[] = view.roster.map((r) => ({ key: employeeKey(r.employeeId), displayName: r.displayName, facePhotoPath: r.facePhotoPath, trade: r.trade, noCnss: r.noCnss, proposed: false }));
  // a worker counted on the sheet but no longer in the roster (left since): still shown, from the row
  for (const d of rollCallRows(view.days)) {
    if (d.employeeId && !view.roster.some((r) => r.employeeId === d.employeeId))
      roster.push({ key: employeeKey(d.employeeId), displayName: d.displayName, facePhotoPath: d.facePhotoPath, trade: '', noCnss: false, proposed: false });
  }
  const proposed: Face[] = view.proposals.map((p) => ({ key: proposalKey(p.proposalId), displayName: p.displayName, facePhotoPath: p.facePhotoPath, trade: p.trade, noCnss: false, proposed: true }));
  // a proposed worker already on the sheet whose proposal was accepted / refused since: shown from the row
  for (const d of rollCallRows(view.days)) {
    if (d.proposalId && !view.proposals.some((p) => p.proposalId === d.proposalId) && !d.employeeId)
      proposed.push({ key: proposalKey(d.proposalId), displayName: d.displayName, facePhotoPath: d.facePhotoPath, trade: '', noCnss: false, proposed: true });
  }
  const byName = (a: Face, b: Face) => a.displayName.localeCompare(b.displayName, 'fr');
  if (onSite.size === 0) return { team: [...proposed, ...roster.sort(byName)], others: [] };
  const team = roster.filter((f) => onSite.has(f.key.slice(2))).sort(byName);
  const others = roster.filter((f) => !onSite.has(f.key.slice(2))).sort(byName);
  return { team: [...proposed, ...team], others };
}

// ---- refusals said in plain French ----

export const REFUSALS = [
  'network',
  'queued',
  'stale',
  'storage',
  'pin',
  'self',
  'forbidden',
  'not_found',
  'invalid_transition',
  'invalid_date',
  'worker_busy',
  'proposal_pending',
  'duplicate_id_number',
  'already_decided',
  'already_reversed',
  'project_closed',
  'invalid_event',
  'too_large',
  'invalid_file',
  'quota_exceeded',
  'invalid_input',
  'other',
] as const;
export type Refusal = (typeof REFUSALS)[number];

/**
 * The code of a failure. `selfMeans`: on the office's decisions (sheet validate / reject, worker accept /
 * reject) the person holds the right (the screen needs it), so a 403 forbidden_role is the server's
 * four-eyes rule: he signed the sheet / proposed the worker himself.
 */
export function refusalOf(e: unknown, selfMeans = false): Refusal {
  if (!(e instanceof ApiFailure)) return 'other';
  if (e.code === 'network' || e.status >= 500) return 'network';
  if (e.code === 'pin_required') return 'pin';
  if (e.status === 403) return selfMeans && e.code === 'forbidden_role' ? 'self' : 'forbidden';
  if (e.status === 404) return 'not_found';
  if (e.status === 413) return 'too_large';
  return (REFUSALS as readonly string[]).includes(e.code) ? (e.code as Refusal) : 'other';
}

/**
 * Refusals certain to have written nothing (the database raised before its write and the whole transaction
 * rolled back, or the browser refused before sending): only these give the next attempt a new event id (rule of
 * Comptabilité money.tsx). network, a cancelled PIN, invalid_event and unknown answers keep it.
 */
export const NOTHING_WRITTEN: readonly Refusal[] = [
  'self',
  'forbidden',
  'not_found',
  'invalid_transition',
  'invalid_date',
  'worker_busy',
  'proposal_pending',
  'duplicate_id_number',
  'project_closed',
  'already_reversed',
  'too_large',
  'invalid_file',
  'quota_exceeded',
  'invalid_input',
];

// ---- photos of a new day labourer ----

/** The only picture types the server takes for a face or an ID card photo (contract files.ts, 0080). */
export const PHOTO_TYPES = ['image/jpeg', 'image/png', 'image/webp'] as const;
/** Face photo: a photo file (kind face), 5 MB. */
export const FACE_MAX_BYTES = 5 * 1024 * 1024;
/** ID card photo: an encrypted Drive file (kind drive), 25 MB. */
export const ID_MAX_BYTES = 25 * 1024 * 1024;

export type PhotoProblem = 'type' | 'size' | null;

export function photoProblem(file: { type: string; size: number }, maxBytes: number): PhotoProblem {
  if (!(PHOTO_TYPES as readonly string[]).includes(file.type)) return 'type';
  if (file.size <= 0 || file.size > maxBytes) return 'size';
  return null;
}

/**
 * BTP-013: what app.propose_worker_once refuses as invalid_event besides a used ID file (0105): a name empty or
 * over 80, a trade over 60, a note over 500 characters, an ID card that is not jpeg / png / webp. True when none of
 * these holds, so an invalid_event can only be the photo file already used.
 */
export function proposalInputOk(i: { displayName: string; trade: string; note: string }, card: { type: string }): boolean {
  const name = i.displayName.trim();
  return name.length >= 1 && name.length <= 80 && i.trade.trim().length <= 60 && i.note.length <= 500 && (PHOTO_TYPES as readonly string[]).includes(card.type);
}

/** A CIN as the contract takes it (CinRef: 1 or 2 letters then digits, 4 to 20 characters), else null. */
export function normalizeSiteCin(v: string): string | null {
  const n = normalizeDigits(v).replace(/[\s\-./]/g, '').toUpperCase();
  return n.length >= 4 && n.length <= 20 && /^[A-Z]{1,2}[0-9]+$/.test(n) ? n : null;
}

/**
 * The server's Casablanca wall-clock text ('YYYY-MM-DDTHH:MM', 0105) laid out as '18/11/2026 10:00': the digits are
 * moved, never computed (no time zone, no Date). Any other text is printed as it came; null / '' -> ''.
 */
export function wallClock(text: string | null | undefined): string {
  if (!text) return '';
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}:\d{2})/.exec(text);
  return m ? `${m[3]}/${m[2]}/${m[1]} ${m[4]}` : text;
}

/**
 * CIN / CNSS as typed: spaces, dashes, dots and slashes dropped, upper case; null unless 4 to 20 letters / digits.
 * The server normalises the same way (contract attendance.ts IdRef).
 */
export function normalizeIdRef(v: string): string | null {
  const n = normalizeDigits(v).replace(/[\s\-./]/g, '').toUpperCase();
  return /^[A-Z0-9]{4,20}$/.test(n) ? n : null;
}

// ---- the month ----

export interface YearMonth {
  year: number;
  month: number;
}

export function monthOf(iso: string): YearMonth {
  return { year: Number(iso.slice(0, 4)), month: Number(iso.slice(5, 7)) };
}

export function parseMonth(raw: string | null, now = new Date()): YearMonth {
  const m = raw ? /^(\d{4})-(\d{2})$/.exec(raw) : null;
  if (m) {
    const year = Number(m[1]);
    const month = Number(m[2]);
    if (year >= 2000 && year <= 2100 && month >= 1 && month <= 12) return { year, month };
  }
  return monthOf(todayIso(now));
}

export function shiftMonth(ym: YearMonth, n: number): YearMonth {
  const i = ym.year * 12 + (ym.month - 1) + n;
  return { year: Math.floor(i / 12), month: (i % 12) + 1 };
}

export const monthParam = (ym: YearMonth) => `${ym.year}-${String(ym.month).padStart(2, '0')}`;

/** "novembre 2026". */
export function monthLabel(ym: YearMonth, language = 'fr'): string {
  return new Intl.DateTimeFormat(language === 'ar' ? 'ar-MA' : 'fr-MA', { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(Date.UTC(ym.year, ym.month - 1, 1)));
}

/** "mer. 18/11": the short day of a roll call date. */
export function dayLabel(iso: string, language = 'fr'): string {
  const d = new Date(`${iso}T00:00:00Z`);
  const wd = new Intl.DateTimeFormat(language === 'ar' ? 'ar-MA' : 'fr-MA', { weekday: 'short', timeZone: 'UTC' }).format(d);
  const date = `${iso.slice(8, 10)}/${iso.slice(5, 7)}`;
  return `${wd} ${language === 'ar' ? `\u2066${date}\u2069` : date}`;
}

/** Days worked as a number of days: 5 full + 1 half -> 5.5 (counting only, never an amount). */
export function dayTotal(full: number, half: number): number {
  return full + half / 2;
}

/** "5,5". */
export function formatDays(n: number): string {
  return formatNumber(n, { maximumFractionDigits: 1 });
}
