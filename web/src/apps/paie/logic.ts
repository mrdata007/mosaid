// Paie (payroll C5): the pure part of the run screens. No pay figure is computed here: every amount on screen is
// one the database stored (app._payroll_compute through payroll.run_compute; the run totals of payroll.runs_list).
// This file only reads them, compares stored values with last month's stored values, turns what RH types into
// the payroll.run_fill object, and says the server's codes in this app's words.
import { moroccoDay } from '@erp/contract';
import type { OpInput, OpOutput, payrollRubricsList, payrollRunFill, payrollRunGet, payrollRunsList, payrollSettingsList, payrollSettingsSet } from '@erp/contract';
import { ApiFailure } from '../../api/errors';
import { normalizeNumberText } from '../../views/form/parse';

export type Run = OpOutput<typeof payrollRunGet>;
export type Person = Run['people'][number];
export type Warning = Person['warnings'][number];
export type RunRow = OpOutput<typeof payrollRunsList>[number];
export type Typed = OpInput<typeof payrollRunFill>['typed'];
export type Rubric = OpOutput<typeof payrollRubricsList>[number];
export type PayBasis = 'mois' | 'jour' | 'heure';
export type TimeSource = 'attendance' | 'timesheets' | 'manual';

// ---- months -------------------------------------------------------------------------------------------------

export interface YearMonth {
  year: number;
  month: number;
}

export function previousMonth(ym: YearMonth): YearMonth {
  return ym.month === 1 ? { year: ym.year - 1, month: 12 } : { year: ym.year, month: ym.month - 1 };
}

export function nextMonth(ym: YearMonth): YearMonth {
  return ym.month === 12 ? { year: ym.year + 1, month: 1 } : { year: ym.year, month: ym.month + 1 };
}

/** "2026-11" from a month input -> { 2026, 11 }; null otherwise. */
export function parseMonthInput(text: string): YearMonth | null {
  const m = /^(\d{4})-(\d{2})$/.exec(text.trim());
  if (!m) return null;
  const year = Number(m[1]);
  const month = Number(m[2]);
  return year >= 2000 && year <= 2200 && month >= 1 && month <= 12 ? { year, month } : null;
}

export const monthInputOf = (ym: YearMonth): string => `${ym.year}-${String(ym.month).padStart(2, '0')}`;

/** The month in Morocco at a moment. */
export function monthAt(now: Date): YearMonth {
  const [year, month] = moroccoDay(now).split('-').map(Number) as [number, number];
  return { year, month };
}

/** The month a new run most likely is: the one after the latest live run, else the current month. */
export function suggestedMonth(rows: readonly RunRow[], now: Date): YearMonth {
  const live = rows.filter((r) => r.status !== 'annule' && r.kind === 'principal');
  if (live.length === 0) return monthAt(now);
  const latest = live.reduce((a, b) => (b.year * 12 + b.month > a.year * 12 + a.month ? b : a));
  return nextMonth(latest);
}

/** The principal run of a month that counts (not cancelled): posted first, then checked, then draft. */
export function runOfMonth(rows: readonly RunRow[], ym: YearMonth): RunRow | null {
  const order = { valide: 0, verifie: 1, brouillon: 2, annule: 9 } as const;
  return (
    rows
      .filter((r) => r.kind === 'principal' && r.status !== 'annule' && r.year === ym.year && r.month === ym.month)
      .sort((a, b) => order[a.status] - order[b.status])[0] ?? null
  );
}

// ---- the wizard ---------------------------------------------------------------------------------------------

export const STEPS = ['saisie', 'calcul', 'controle'] as const;
export type Step = (typeof STEPS)[number];

/** The step a run opens on: typed input until a first compute, then the results, the check once checked. */
export function defaultStep(run: Pick<Run, 'status' | 'computedAt'>): Step {
  if (run.status !== 'brouillon') return 'controle';
  return run.computedAt ? 'calcul' : 'saisie';
}

export const parseStep = (s: string | null): Step | null => (STEPS as readonly string[]).includes(s ?? '') ? (s as Step) : null;

export const blockingOf = (ws: readonly Warning[]): Warning[] => ws.filter((w) => w.blocking);

/** Run warnings that stop the check (the server's live list). */
export function runBlocked(run: Pick<Run, 'warnings'>): boolean {
  return run.warnings.some((w) => w.blocking);
}

// ---- what the run read about a person (source / typed, stored by the server) --------------------------------

type Json = Record<string, unknown>;
const obj = (v: unknown): Json | null => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Json) : null);
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : typeof v === 'string' && v.trim() !== '' && Number.isFinite(Number(v)) ? Number(v) : null);

export interface PersonTerms {
  payBasis: PayBasis;
  amountCentimes: number;
  timeSource: TimeSource;
}

/** The pay terms the last compute used (source.profile.terms), or null before a compute / without terms. */
export function sourceTerms(p: Pick<Person, 'source'>): PersonTerms | null {
  const t = obj(obj(obj(p.source)?.profile)?.terms);
  if (!t) return null;
  const basis = t.pay_basis;
  const src = t.time_source;
  const amount = num(t.amount_centimes);
  if ((basis !== 'mois' && basis !== 'jour' && basis !== 'heure') || (src !== 'attendance' && src !== 'timesheets' && src !== 'manual') || amount === null) return null;
  return { payBasis: basis, amountCentimes: amount, timeSource: src };
}

export interface PersonFacts {
  dependents: number;
  payMethod: string;
}

export function sourceFacts(p: Pick<Person, 'source'>): PersonFacts | null {
  const f = obj(obj(obj(p.source)?.profile)?.facts);
  if (!f) return null;
  return { dependents: num(f.dependents) ?? 0, payMethod: typeof f.pay_method === 'string' ? f.pay_method : '' };
}

export type TimeRead =
  | { kind: 'attendance'; fullDays: number; halfDays: number; overtimeMinutes: number; rows: number }
  | { kind: 'timesheets'; minutes: number; days: number; rows: number }
  /** W4-3 (1020): a day worker's timesheets read as daily presence (one date = one day, a half day, overtime). */
  | { kind: 'presence'; fullDays: number; halfDays: number; overtimeMinutes: number; rows: number }
  | { kind: 'timesheets-ignored' }
  | { kind: 'manual' };

/** What the last compute read from Pointage / the timesheets (source.time). */
export function timeRead(p: Pick<Person, 'source'>): TimeRead | null {
  const t = obj(obj(p.source)?.time);
  if (!t) return null;
  if (t.kind === 'attendance') {
    return { kind: 'attendance', fullDays: num(t.full_days) ?? 0, halfDays: num(t.half_days) ?? 0, overtimeMinutes: num(t.overtime_minutes) ?? 0, rows: num(t.rows) ?? 0 };
  }
  if (t.kind === 'timesheets') {
    if (t.minutes === undefined) return { kind: 'timesheets-ignored' };
    if (t.mode === 'daily_presence') {
      return { kind: 'presence', fullDays: num(t.full_days) ?? 0, halfDays: num(t.half_days) ?? 0, overtimeMinutes: num(t.overtime_minutes) ?? 0, rows: num(t.rows) ?? 0 };
    }
    return { kind: 'timesheets', minutes: num(t.minutes) ?? 0, days: num(t.days) ?? 0, rows: num(t.rows) ?? 0 };
  }
  return t.kind === 'manual' ? { kind: 'manual' } : null;
}

export interface PartialMonth {
  from: string;
  to: string;
  workingDays: number;
  paidDays: number;
  monthDays: number;
  absenceDays: number;
}

/**
 * W4-3 (1020, C8/E3): the proration the last compute applied to monthly staff joining or leaving in the month
 * (source.partial_month): paid min(26, working days) / 26, the rest as unpaid absence. Null when none.
 */
export function partialMonth(p: Pick<Person, 'source'>): PartialMonth | null {
  const o = obj(obj(p.source)?.partial_month);
  if (!o || typeof o.from !== 'string' || typeof o.to !== 'string') return null;
  const workingDays = num(o.working_days);
  const paidDays = num(o.paid_days);
  const monthDays = num(o.month_days);
  const absenceDays = num(o.absence_days);
  if (workingDays === null || paidDays === null || monthDays === null || absenceDays === null) return null;
  return { from: o.from, to: o.to, workingDays, paidDays, monthDays, absenceDays };
}

/** The source chip of a person: RH's switch to typed time, then daily presence, then the terms. */
export function sourceLabelKey(terms: Pick<PersonTerms, 'timeSource'>, typed: Typed): 'manual' | 'attendance' | 'timesheets' | 'presence' {
  if (typed.timeSourceOverride === 'manual') return 'manual';
  if (typed.timeMode === 'daily_presence' && terms.timeSource === 'timesheets') return 'presence';
  return terms.timeSource;
}

export const totalOf = (p: Pick<Person, 'totals'>, key: string): number | null => {
  const v = p.totals?.[key];
  return typeof v === 'number' && Number.isSafeInteger(v) ? v : null;
};

/** The source of time this run uses for the person: RH's switch to typed time first, then the terms. */
export function effectiveSource(terms: Pick<PersonTerms, 'timeSource'> | null, typed: Typed): TimeSource | null {
  if (typed.timeSourceOverride === 'manual') return 'manual';
  return terms?.timeSource ?? null;
}

// ---- typing ------------------------------------------------------------------------------------------------

/** "8", "8,5", "8.25", "8:30", "8h30", "8 h" -> minutes; null when not hours (or more than a month of minutes). */
export function parseHours(text: string): number | null {
  const s = normalizeNumberText(text).toLowerCase();
  if (s === '') return null;
  let m = /^(\d{1,3})(?:[h:](\d{1,2}))?h?$/.exec(s);
  if (m && (m[2] === undefined || Number(m[2]) < 60)) {
    const minutes = Number(m[1]) * 60 + Number(m[2] ?? 0);
    return minutes <= 44640 ? minutes : null;
  }
  m = /^(\d{1,3})[,.](\d{1,2})h?$/.exec(s);
  if (!m) return null;
  // decimal hours: hundredths of an hour to whole minutes, from the digits (8,5 -> 510; 7,25 -> 435)
  const hundredths = Number(m[1]) * 100 + Number(m[2]!.padEnd(2, '0'));
  const minutes = (hundredths * 60) / 100;
  if (!Number.isInteger(minutes)) return null;
  return minutes <= 44640 ? minutes : null;
}

/** Minutes -> "8:30" for an input / "8 h 30" style text is the screen's job (formatMinutes). */
export function hoursInput(minutes: number): string {
  return `${Math.floor(minutes / 60)}:${String(minutes % 60).padStart(2, '0')}`;
}

/** Days with halves ("1,5", "2") -> 1.5 / 2; null when not a multiple of a half or out of 0 .. max. */
export function parseHalfDays(text: string, max = 31): number | null {
  const s = normalizeNumberText(text).replace(',', '.');
  if (!/^\d{1,2}(\.(0|5|50))?$/.test(s)) return null;
  const n = Number(s);
  return n <= max ? n : null;
}

/** A whole count 0 .. max ("22") -> 22; null otherwise. */
export function parseCount(text: string, max: number): number | null {
  const s = normalizeNumberText(text);
  if (!/^\d{1,3}$/.test(s)) return null;
  const n = Number(s);
  return n <= max ? n : null;
}

export const halfDaysInput = (n: number): string => String(n).replace('.', ',');

/** The four overtime buckets and their legal premium (Code du travail art. 201: +25 % day, +50 % night; +50 / +100 % on the rest day). */
export const OVERTIME_BUCKETS = ['day', 'night', 'restDay', 'restNight'] as const;
export type OvertimeBucket = (typeof OVERTIME_BUCKETS)[number];

/** Which typed fields fit a person (the server refuses the others: payroll_input_invalid, 0957 _payroll_typed_misfits). */
export interface FillShape {
  fullDays: boolean;
  workedMinutes: boolean;
  daysDeclared: boolean;
  absenceDays: boolean;
  /** W4-3 (1020, E2): the daily presence switch, offered to a day worker on timesheets. */
  presenceSwitch: boolean;
  /** The buckets RH may type: under Pointage (and daily presence) the day bucket is the remainder (never typed). */
  overtime: readonly OvertimeBucket[];
}

export function fillShape(basis: PayBasis, source: TimeSource, dailyPresence = false): FillShape {
  const presenceSwitch = basis === 'jour' && source === 'timesheets';
  return {
    fullDays: source === 'manual' && basis === 'jour',
    workedMinutes: source === 'manual' && basis === 'heure',
    daysDeclared: source === 'manual',
    absenceDays: basis === 'mois',
    presenceSwitch,
    overtime: source === 'attendance' || (presenceSwitch && dailyPresence) ? ['night', 'restDay', 'restNight'] : OVERTIME_BUCKETS,
  };
}

/** What the fill dialog holds: every field as typed text. */
export interface FillDraft {
  manual: boolean;
  reason: string;
  fullDays: string;
  halfDays: string;
  worked: string;
  daysDeclared: string;
  absenceDays: string;
  paidLeaveDays: string;
  paidHolidayDays: string;
  /** W4-2 (E5): public holidays WORKED this month: +100 % money only, the day itself is in the time worked. */
  workedHolidayDays: string;
  overtime: Record<OvertimeBucket, string>;
  variables: { rubric: string; amount: string }[];
  refunds: { rubric: string; amount: string }[];
  /** The employee share of a private health insurance (0974, rubrics with behaviour health_insurance). */
  deductions: { rubric: string; amount: string }[];
  advances: { ref: string; amount: string }[];
  cnssMissingAck: boolean;
  partialMonthAck: boolean;
  excludedTimeAck: boolean;
  /** W4-3 (1020, E2): read the validated timesheets of a day worker as daily presence. */
  dailyPresence: boolean;
  /**
   * What RH typed earlier that this dialog does not show (a field added on the server after this screen): sent back
   * as it was. A fill replaces the whole object, so dropping it here would erase it.
   */
  kept: Typed;
}

/** The typed keys the fill dialog shows and edits; every other key is kept as it was (FillDraft.kept). */
const DIALOG_KEYS: readonly string[] = [
  'timeSourceOverride', 'overrideReason', 'fullDays', 'halfDays', 'workedMinutes', 'daysDeclared', 'absenceDays', 'paidLeaveDays',
  'paidHolidayDays', 'workedHolidayDays', 'overtimeMinutes', 'variables', 'refunds', 'deductions', 'advances', 'cnssMissingAck', 'partialMonthAck', 'excludedTimeAck',
  'timeMode',
];

const minutesText = (m: number | undefined): string => (m ? hoursInput(m) : '');
const countText = (n: number | undefined): string => (n === undefined ? '' : String(n));
const centsText = (c: number): string => {
  const abs = String(c).padStart(3, '0');
  return `${abs.slice(0, -2)},${abs.slice(-2)}`;
};

/** The dialog's starting text from what RH typed last time. */
export function draftOf(typed: Typed): FillDraft {
  const ot = typed.overtimeMinutes ?? {};
  return {
    manual: typed.timeSourceOverride === 'manual',
    reason: typed.overrideReason ?? '',
    fullDays: countText(typed.fullDays),
    halfDays: countText(typed.halfDays),
    worked: minutesText(typed.workedMinutes),
    daysDeclared: countText(typed.daysDeclared),
    absenceDays: typed.absenceDays === undefined ? '' : halfDaysInput(typed.absenceDays),
    paidLeaveDays: typed.paidLeaveDays === undefined ? '' : halfDaysInput(typed.paidLeaveDays),
    paidHolidayDays: typed.paidHolidayDays === undefined ? '' : halfDaysInput(typed.paidHolidayDays),
    workedHolidayDays: typed.workedHolidayDays === undefined ? '' : halfDaysInput(typed.workedHolidayDays),
    overtime: { day: minutesText(ot.day), night: minutesText(ot.night), restDay: minutesText(ot.restDay), restNight: minutesText(ot.restNight) },
    variables: (typed.variables ?? []).map((l) => ({ rubric: l.rubric, amount: centsText(l.amountCentimes) })),
    refunds: (typed.refunds ?? []).map((l) => ({ rubric: l.rubric, amount: centsText(l.amountCentimes) })),
    deductions: (typed.deductions ?? []).map((l) => ({ rubric: l.rubric, amount: centsText(l.amountCentimes) })),
    advances: (typed.advances ?? []).map((l) => ({ ref: l.ref, amount: centsText(l.amountCentimes) })),
    cnssMissingAck: typed.cnssMissingAck === true,
    partialMonthAck: typed.partialMonthAck === true,
    excludedTimeAck: typed.excludedTimeAck === true,
    dailyPresence: typed.timeMode === 'daily_presence',
    kept: Object.fromEntries(Object.entries(typed).filter(([k]) => !DIALOG_KEYS.includes(k))) as Typed,
  };
}

export type FillProblem =
  | 'reason'
  | 'fullDays'
  | 'halfDays'
  | 'worked'
  | 'daysDeclared'
  | 'absenceDays'
  | 'paidLeaveDays'
  | 'paidHolidayDays'
  | 'workedHolidayDays'
  | 'overtime'
  | 'lineRubric'
  | 'lineAmount'
  | 'advanceRef';

/** A money amount typed by RH: 0,01 .. 1 000 000,00 DH (the contract's ceiling). Never a dot for thousands. */
function centimesOf(text: string, parse: (t: string) => number | null): number | null {
  if (/\.\d{3}(?!\d)/.test(text)) return null;
  const c = parse(text);
  return c !== null && c >= 1 && c <= 100_000_000 ? c : null;
}

/**
 * The payroll.run_fill object from the dialog, keeping only what fits the person (basis + source after RH's
 * switch), or the first field that is wrong. `parseMoney` is the app's amount reader (views/form/parse).
 */
export function typedOf(d: FillDraft, basis: PayBasis, termsSource: TimeSource, parseMoney: (t: string) => number | null): Typed | FillProblem {
  // What the dialog does not show goes back as it was (a fill replaces the whole object).
  const out: Typed = { ...d.kept };
  const manual = termsSource !== 'manual' && d.manual;
  if (manual) {
    if (!d.reason.trim()) return 'reason';
    out.timeSourceOverride = 'manual';
    out.overrideReason = d.reason.trim().slice(0, 300);
  }
  const shape = fillShape(basis, manual ? 'manual' : termsSource, d.dailyPresence);
  // W4-3: daily presence only where it fits (a day worker on timesheets, not switched to typed time).
  if (shape.presenceSwitch && d.dailyPresence) out.timeMode = 'daily_presence';
  if (shape.fullDays) {
    if (d.fullDays.trim()) {
      const n = parseCount(d.fullDays, 31);
      if (n === null) return 'fullDays';
      out.fullDays = n;
    }
    if (d.halfDays.trim()) {
      const n = parseCount(d.halfDays, 62);
      if (n === null) return 'halfDays';
      out.halfDays = n;
    }
  }
  if (shape.workedMinutes && d.worked.trim()) {
    const m = parseHours(d.worked);
    if (m === null) return 'worked';
    out.workedMinutes = m;
  }
  if (shape.daysDeclared && d.daysDeclared.trim()) {
    const n = parseCount(d.daysDeclared, 31);
    if (n === null) return 'daysDeclared';
    out.daysDeclared = n;
  }
  if (shape.absenceDays && d.absenceDays.trim()) {
    const n = parseHalfDays(d.absenceDays);
    if (n === null) return 'absenceDays';
    out.absenceDays = n;
  }
  for (const k of ['paidLeaveDays', 'paidHolidayDays', 'workedHolidayDays'] as const) {
    if (d[k].trim()) {
      const n = parseHalfDays(d[k]);
      if (n === null) return k;
      out[k] = n;
    }
  }
  const ot: NonNullable<Typed['overtimeMinutes']> = {};
  for (const b of shape.overtime) {
    if (!d.overtime[b].trim()) continue;
    const m = parseHours(d.overtime[b]);
    if (m === null) return 'overtime';
    if (m > 0) ot[b] = m;
  }
  if (Object.keys(ot).length > 0) out.overtimeMinutes = ot;
  for (const k of ['variables', 'refunds', 'deductions'] as const) {
    const lines: { rubric: string; amountCentimes: number }[] = [];
    for (const l of d[k]) {
      if (!l.rubric && !l.amount.trim()) continue;
      if (!l.rubric) return 'lineRubric';
      const c = centimesOf(l.amount, parseMoney);
      if (c === null) return 'lineAmount';
      lines.push({ rubric: l.rubric, amountCentimes: c });
    }
    if (lines.length > 0) out[k] = lines;
  }
  const advances: { ref: string; amountCentimes: number }[] = [];
  for (const a of d.advances) {
    if (!a.ref.trim() && !a.amount.trim()) continue;
    if (!a.ref.trim()) return 'advanceRef';
    const c = centimesOf(a.amount, parseMoney);
    if (c === null) return 'lineAmount';
    advances.push({ ref: a.ref.trim().slice(0, 60), amountCentimes: c });
  }
  if (advances.length > 0) out.advances = advances;
  if (d.cnssMissingAck) out.cnssMissingAck = true;
  if (d.partialMonthAck) out.partialMonthAck = true;
  if (d.excludedTimeAck) out.excludedTimeAck = true;
  return out;
}

/**
 * The typed rubrics RH may use: an active company gain (or one of the four typed system gains), active refunds, and
 * (0974) the active health insurance shares.
 */
const TYPED_SYSTEM_GAINS = ['prime_imposable', 'indemnite_transport', 'prime_panier', 'indemnite_representation'];
export function typedRubrics(rubrics: readonly Rubric[]): { gains: Rubric[]; refunds: Rubric[]; deductions: Rubric[] } {
  return {
    gains: rubrics.filter((r) => r.active && r.kind === 'gain' && (!r.system || TYPED_SYSTEM_GAINS.includes(r.code))),
    refunds: rubrics.filter((r) => r.active && r.kind === 'refund'),
    deductions: rubrics.filter((r) => r.active && r.kind === 'deduction' && r.behaviour === 'health_insurance'),
  };
}

/** True when RH typed anything for the person (beyond acknowledgements). */
export function hasTyped(t: Typed): boolean {
  return Object.keys(t).some((k) => !['cnssMissingAck', 'partialMonthAck', 'excludedTimeAck'].includes(k));
}

// ---- changed since last month (stored values compared with stored values) ----------------------------------

export type ChangeKind = 'new' | 'gone' | 'basis' | 'amount' | 'source' | 'dependents' | 'payMethod' | 'netToPay';

export interface Change {
  employeeId: string;
  name: string;
  kind: ChangeKind;
  before?: number | string;
  after?: number | string;
}

const paid = (p: Person) => p.excludedReason === null;

/** What differs between last month's run and this one, per person (both are stored previews or posted runs). */
export function changesSince(prev: Pick<Run, 'people'>, now: Pick<Run, 'people'>): Change[] {
  const before = new Map(prev.people.filter(paid).map((p) => [p.employeeId, p]));
  const out: Change[] = [];
  for (const p of now.people.filter(paid)) {
    const b = before.get(p.employeeId);
    const base = { employeeId: p.employeeId, name: p.displayName };
    if (!b) {
      out.push({ ...base, kind: 'new' });
      continue;
    }
    before.delete(p.employeeId);
    const tb = sourceTerms(b);
    const tn = sourceTerms(p);
    if (tb && tn) {
      if (tb.payBasis !== tn.payBasis) out.push({ ...base, kind: 'basis', before: tb.payBasis, after: tn.payBasis });
      else if (tb.amountCentimes !== tn.amountCentimes) out.push({ ...base, kind: 'amount', before: tb.amountCentimes, after: tn.amountCentimes });
      if (tb.timeSource !== tn.timeSource) out.push({ ...base, kind: 'source', before: tb.timeSource, after: tn.timeSource });
    }
    const fb = sourceFacts(b);
    const fn = sourceFacts(p);
    if (fb && fn) {
      if (fb.dependents !== fn.dependents) out.push({ ...base, kind: 'dependents', before: fb.dependents, after: fn.dependents });
      if (fb.payMethod !== fn.payMethod) out.push({ ...base, kind: 'payMethod', before: fb.payMethod, after: fn.payMethod });
    }
    const nb = totalOf(b, 'net_to_pay_centimes');
    const nn = totalOf(p, 'net_to_pay_centimes');
    if (nb !== null && nn !== null && nb !== nn) out.push({ ...base, kind: 'netToPay', before: nb, after: nn });
  }
  for (const b of before.values()) out.push({ employeeId: b.employeeId, name: b.displayName, kind: 'gone' });
  return out;
}

/** The RIB of the person changed after last month's run was prepared (the server keeps the date, never the RIB). */
export function ribChangedSince(ribChangedAt: string | null, prev: Pick<RunRow, 'computedAt' | 'checkedAt'> | null): boolean {
  if (!ribChangedAt || !prev) return false;
  const since = prev.checkedAt ?? prev.computedAt;
  return since !== null && ribChangedAt > since;
}

// ---- warnings and refusals in this app's words --------------------------------------------------------------

/** Every warning code the server writes (0955 engine, 0957 per person, 0958 run level), each with its sentence. */
export const WARNING_CODES = [
  // run level (0958)
  'not_computed', 'stale', 'rate_unverified', 'people_blocked', 'excluded_has_time',
  // per person (0957)
  'pay_facts_missing', 'time_source_overridden', 'typed_input_ignored', 'sheet_unvalidated', 'overtime_moved_exceeds',
  'time_source_unsupported', 'attendance_absences', 'timesheet_unvalidated', 'overtime_not_typed', 'time_source_ignored',
  'rubric_unusable', 'no_cnss_number', 'entered_in_month', 'left_in_month',
  // 0970 (C9, art. 219): paid holiday typed, but fewer dated days last month than the minimum (a hint, never a block)
  'holiday_pay_eligibility',
  // 0973 (C7): a later month of the year is already posted; blocking when it is December or a leaving month
  'ytd_later_month_posted',
  // W4-3 (1020): a partial month the automatic proration cannot count (absence divisor not 26); declared days capped at 26
  'partial_month_divisor', 'declared_days_capped',
  // W4-3 Fable review: typed absence on top of a proration (blocking); declared days typed for a prorated person
  'partial_month_and_absence', 'declared_days_override',
  // 1178: the opening year to date of a mid-year start: missing for someone hired earlier this year; too many months
  'opening_ytd_missing', 'opening_ytd_months_over',
  // 1641: paid by the day or the hour and nothing counted: a payslip of 0 DH
  'no_time_counted',
  // engine (0955)
  'absence_exceeds_month', 'below_smig', 'cimr_rate_missing', 'negative_taxable_base', 'negative_net_to_pay', 'declared_days_over',
  // 1625: the employer's share of the group pension is above what the law exempts (2027)
  'employer_pension_over_limit',
] as const;
export type WarningCode = (typeof WARNING_CODES)[number];

export const warningKey = (code: string): `warn.${WarningCode}` | 'warn.unknown' =>
  (WARNING_CODES as readonly string[]).includes(code) ? (`warn.${code}` as `warn.${WarningCode}`) : 'warn.unknown';

/** Why a run was marked stale (pay_runs.stale_reason), in words. */
export const STALE_REASONS = ['typed_input', 'employee_pay_terms', 'employee_pay_facts', 'payroll_settings'] as const;
export const staleKey = (reason: unknown): `stale.${(typeof STALE_REASONS)[number]}` | 'stale.other' =>
  typeof reason === 'string' && (STALE_REASONS as readonly string[]).includes(reason) ? (`stale.${reason}` as `stale.${(typeof STALE_REASONS)[number]}`) : 'stale.other';

/** Every refusal code of the payroll run ops, said in plain words (errors.<code> in paie.json). */
export const REFUSAL_CODES = [
  'parameter_missing', 'parameter_invalid', 'rate_unverified', 'stale', 'run_exists', 'run_blocked', 'time_source_unsupported',
  'payroll_input_invalid', 'rubric_reserved', 'forbidden_role', 'already_decided', 'self_decision', 'immutable_row',
  'not_found', 'invalid_input', 'invalid_event', 'pin_required',
  // posting (0960/0973): the run is not in the checked state; the ledger rule of the payroll entry is missing
  'invalid_transition', 'rule_missing',
  // 0973 (C7): a later regularisation payslip (December or a leaving month) must be reversed first
  'later_regularisation_posted',
  // C7 (0976): a payslip mention missing at the first print
  'payslip_incomplete',
  'advance_exceeded', 'payments_exist', 'over_allocated', 'insufficient_cash', 'rib_missing', 'rib_invalid', 'rib_length', 'rib_unreadable',
  'simt_emitter_code_missing', 'simt_name_empty', 'transfer_already_paid', 'transfer_exists', 'run_empty',
  // 1171 (P1-12): cash / cheque wages for people in the exported, not voided transfer file
  'wages_in_transfer_file',
  'invalid_amount', 'invalid_date', 'period_locked', 'year_closed',
  // W4-3 for W4-2 (#252): posting refused (run_blocked, detail cnss_subject) for a person outside the CNSS whose
  // preview still has CNSS lines (computed before the switch reached the run): a sentence, never the raw detail
  'run_blocked_cnss_subject',
  // 1177: the opening year to date is locked once a payslip of the year is posted; exempt amounts above the exempt part
  'opening_ytd_locked', 'opening_ytd_exempt_over',
] as const;
export type RefusalCode = (typeof REFUSAL_CODES)[number] | 'network' | 'other';

export function refusalOf(e: unknown): RefusalCode {
  if (!(e instanceof ApiFailure)) return 'other';
  if (e.code === 'network' || e.status >= 500) return 'network';
  if (e.code === 'run_blocked' && e.detail?.startsWith('cnss_subject')) return 'run_blocked_cnss_subject';
  return (REFUSAL_CODES as readonly string[]).includes(e.code) ? (e.code as RefusalCode) : 'other';
}

export function refusalDetailOf(e: unknown): string | undefined {
  return e instanceof ApiFailure ? e.detail : undefined;
}

/** After these refusals what is on screen is out of date: read the run again. */
export const RELOAD_AFTER: readonly RefusalCode[] = ['stale', 'run_blocked', 'already_decided', 'invalid_transition', 'immutable_row', 'not_found', 'other'];

// ---- Paramètres paie: the CIMR contract (0974) ----------------------------------------------------------------

export type SettingsRow = OpOutput<typeof payrollSettingsList>[number];
export type SettingsInput = OpInput<typeof payrollSettingsSet>;
export type CimrProductCode = 'al_kamil' | 'al_mounassib';

/** The company settings in effect on the first of a month (the rows come newest first; any order is accepted). */
export function settingsInEffect(rows: readonly SettingsRow[], ym: YearMonth): SettingsRow | null {
  const first = `${monthInputOf(ym)}-01`;
  return [...rows].filter((r) => r.validFrom <= first).sort((a, b) => (a.validFrom < b.validFrom ? 1 : -1))[0] ?? null;
}

/** A rate typed in percent ("6", "7,8", "12.5") as basis points 0..10 000; '' = none; null = not a rate. */
export function parseRatePercent(text: string): number | null | '' {
  const s = normalizeNumberText(text).replace(',', '.');
  if (s === '') return '';
  if (!/^\d{1,3}(\.\d{1,2})?$/.test(s)) return null;
  const bp = Math.round(Number(s) * 100);
  return bp <= 10_000 ? bp : null;
}

export const ratePercentText = (bp: number | null | undefined): string => (bp === null || bp === undefined ? '' : String(bp / 100).replace('.', ','));

export interface CimrDraft {
  month: string;
  employee: string;
  employer: string;
  product: CimrProductCode;
}

export type CimrProblem = 'month' | 'employee' | 'employer' | 'pair';

/**
 * The payroll.settings_set body that changes only the CIMR contract from a month on: every other value is the one in
 * effect that month (a save replaces the month's row), the product is always sent (the server keeps it for later months).
 */
export function cimrSettingsBody(rows: readonly SettingsRow[], d: CimrDraft): Omit<SettingsInput, 'clientEventId'> | CimrProblem {
  const ym = parseMonthInput(d.month);
  if (!ym) return 'month';
  const employee = parseRatePercent(d.employee);
  if (employee === null) return 'employee';
  const employer = parseRatePercent(d.employer);
  if (employer === null) return 'employer';
  if ((employee === '') !== (employer === '')) return 'pair';
  const base = settingsInEffect(rows, ym);
  return {
    validFrom: `${monthInputOf(ym)}-01`,
    monthlyHours: base?.monthlyHours ?? null,
    hoursPerDay: base?.hoursPerDay ?? null,
    absenceDivisorDays: base?.absenceDivisorDays ?? null,
    irRounding: base?.irRounding ?? null,
    amoSolidarityOnly: base?.amoSolidarityOnly ?? false,
    cimrEmployeeBp: employee === '' ? null : employee,
    cimrEmployerBp: employer === '' ? null : employer,
    workAccidentBp: base?.workAccidentBp ?? null,
    salaryBankAccountId: base?.salaryBankAccountId ?? null,
    cnssHoursRounding: base?.cnssHoursRounding ?? null,
    cimrProduct: d.product,
  };
}

/** Saves the dedicated 6-character SIMT emitter code in payroll_settings without altering the CIMR contract. */
export function simtSettingsBody(rows: readonly SettingsRow[], rawCode: string, now: Date): Omit<SettingsInput, 'clientEventId'> | 'simt_code' {
  const trimmed = rawCode.trim().toUpperCase();
  if (trimmed !== '' && !/^[A-Z0-9]{6}$/.test(trimmed)) return 'simt_code';
  const ym = monthAt(now);
  const base = settingsInEffect(rows, ym);
  return {
    validFrom: `${monthInputOf(ym)}-01`,
    monthlyHours: base?.monthlyHours ?? null,
    hoursPerDay: base?.hoursPerDay ?? null,
    absenceDivisorDays: base?.absenceDivisorDays ?? null,
    irRounding: base?.irRounding ?? null,
    amoSolidarityOnly: base?.amoSolidarityOnly ?? false,
    cimrEmployeeBp: base?.cimrEmployeeBp ?? null,
    cimrEmployerBp: base?.cimrEmployerBp ?? null,
    workAccidentBp: base?.workAccidentBp ?? null,
    salaryBankAccountId: base?.salaryBankAccountId ?? null,
    cnssHoursRounding: base?.cnssHoursRounding ?? null,
    cimrProduct: base?.cimrProduct ?? null,
    simtEmitterCode: trimmed,
  };
}

/** Hours of a normal day as typed ("8", "7,33") in the server's form ("7.33"); '' = the default (8); null = not 1 to 24 hours. */
export function parseHoursPerDay(text: string): string | null {
  const s = normalizeNumberText(text).replace(',', '.');
  if (s === '') return '';
  if (!/^\d{1,2}(\.\d{1,2})?$/.test(s)) return null;
  return Number(s) >= 1 && Number(s) <= 24 ? s : null;
}

export const hoursPerDayText = (hours: string | null | undefined): string => (hours ? String(Number(hours)).replace('.', ',') : '');

/** The payroll.settings_set body that changes only the hours of a normal day from a month on. */
export function hoursSettingsBody(rows: readonly SettingsRow[], d: { month: string; hours: string }): Omit<SettingsInput, 'clientEventId'> | 'month' | 'hours' {
  const ym = parseMonthInput(d.month);
  if (!ym) return 'month';
  const hours = parseHoursPerDay(d.hours);
  if (hours === null) return 'hours';
  const base = settingsInEffect(rows, ym);
  return {
    validFrom: `${monthInputOf(ym)}-01`,
    monthlyHours: base?.monthlyHours ?? null,
    hoursPerDay: hours || null,
    absenceDivisorDays: base?.absenceDivisorDays ?? null,
    irRounding: base?.irRounding ?? null,
    amoSolidarityOnly: base?.amoSolidarityOnly ?? false,
    cimrEmployeeBp: base?.cimrEmployeeBp ?? null,
    cimrEmployerBp: base?.cimrEmployerBp ?? null,
    workAccidentBp: base?.workAccidentBp ?? null,
    salaryBankAccountId: base?.salaryBankAccountId ?? null,
    cnssHoursRounding: base?.cnssHoursRounding ?? null,
    cimrProduct: base?.cimrProduct ?? null,
  };
}

/** What to pay for what is left: the IR in whole dirhams, rounded up (CGI art. 167); the rest to the centime. */
export const payableCentimes = (kind: string, remaining: number): number => (kind === 'ir' ? Math.ceil(remaining / 100) * 100 : remaining);

/** A monthly person typed absent for about a whole month but under 26 days: 1/26 a day would still pay the rest. */
export function looksAbsentAllMonth(text: string): boolean {
  const halves = parseHalfDays(text);
  return halves !== null && halves >= 20 && halves < 26;
}

/** The dialog's starting values: the contract in effect this month. */
export function cimrDraftOf(rows: readonly SettingsRow[], now: Date): CimrDraft {
  const ym = monthAt(now);
  const cur = settingsInEffect(rows, ym);
  return { month: monthInputOf(ym), employee: ratePercentText(cur?.cimrEmployeeBp), employer: ratePercentText(cur?.cimrEmployerBp),
    product: cur?.cimrProduct ?? 'al_kamil' };
}
