// Paie C5, the pure part: months, the step a run opens on, what the fill dialog sends for each way of paying
// (never a field the server would refuse as payroll_input_invalid), hours and half-days as typed, the changes
// since last month (stored values only), and every warning / refusal code said in words (FR and AR).
import { describe, expect, it } from 'vitest';
import ar from '../../../i18n/ar/paie.json';
import fr from '../../../i18n/fr/paie.json';
import { ApiFailure } from '../../../api/errors';
import { parseMoney } from '../../../views/form/parse';
import {
  changesSince,
  cimrDraftOf,
  cimrSettingsBody,
  hoursPerDayText,
  hoursSettingsBody,
  looksAbsentAllMonth,
  parseHoursPerDay,
  payableCentimes,
  defaultStep,
  draftOf,
  fillShape,
  partialMonth,
  sourceLabelKey,
  timeRead,
  parseHalfDays,
  parseHours,
  parseMonthInput,
  parseRatePercent,
  previousMonth,
  REFUSAL_CODES,
  refusalOf,
  ribChangedSince,
  runOfMonth,
  STALE_REASONS,
  staleKey,
  suggestedMonth,
  typedOf,
  WARNING_CODES,
  warningKey,
  type FillDraft,
  type Person,
  type RunRow,
  type SettingsRow,
  type Typed,
} from '../logic';

const at = (o: unknown, path: string) => path.split('.').reduce<unknown>((n, k) => (n && typeof n === 'object' ? (n as Record<string, unknown>)[k] : undefined), o);

function row(id: string, year: number, month: number, status: RunRow['status'], extra: Partial<RunRow> = {}): RunRow {
  return { id, year, month, kind: 'principal', status, computedAt: null, checkedAt: null, stale: true, people: 0, included: 0, grossCentimes: 0, netToPayCentimes: 0, employerTotalCentimes: 0, ...extra };
}

function person(employeeId: string, name: string, o: { basis?: string; amount?: number; source?: string; dependents?: number; method?: string; net?: number; excluded?: Person['excludedReason'] } = {}): Person {
  return {
    id: `pe-${employeeId}`, employeeId, displayName: name, excludedReason: o.excluded ?? null, typed: {}, inputs: null,
    source: o.basis ? { profile: { terms: { pay_basis: o.basis, amount_centimes: o.amount ?? 500_000, time_source: o.source ?? 'manual' }, facts: { dependents: o.dependents ?? 0, pay_method: o.method ?? 'virement' } } } : null,
    warnings: [], lines: [], totals: o.net === undefined ? null : { net_to_pay_centimes: o.net }, choices: null, computedAt: null, filledAt: null,
  };
}

const blank = (): FillDraft => draftOf({});

describe('months and steps', () => {
  it('reads a month input, steps back over a year, suggests the month after the latest live run', () => {
    expect(parseMonthInput('2026-11')).toEqual({ year: 2026, month: 11 });
    expect(parseMonthInput('2026-13')).toBeNull();
    expect(parseMonthInput('')).toBeNull();
    expect(previousMonth({ year: 2027, month: 1 })).toEqual({ year: 2026, month: 12 });
    const rows = [row('a', 2026, 10, 'valide'), row('b', 2026, 11, 'annule'), row('c', 2026, 9, 'brouillon')];
    expect(suggestedMonth(rows, new Date(2026, 5, 1))).toEqual({ year: 2026, month: 11 });
    expect(suggestedMonth([], new Date(2026, 5, 15))).toEqual({ year: 2026, month: 6 });
    expect(suggestedMonth([row('d', 2026, 12, 'brouillon')], new Date())).toEqual({ year: 2027, month: 1 });
  });

  it("finds last month's run that counts (never a cancelled one)", () => {
    const rows = [row('x', 2026, 10, 'annule'), row('y', 2026, 10, 'brouillon'), row('z', 2026, 10, 'valide')];
    expect(runOfMonth(rows, { year: 2026, month: 10 })?.id).toBe('z');
    expect(runOfMonth([row('x', 2026, 10, 'annule')], { year: 2026, month: 10 })).toBeNull();
  });

  it('opens a draft on the typed input until a first compute, then on the results; a checked run on the check', () => {
    expect(defaultStep({ status: 'brouillon', computedAt: null })).toBe('saisie');
    expect(defaultStep({ status: 'brouillon', computedAt: '2026-11-30T10:00:00Z' })).toBe('calcul');
    expect(defaultStep({ status: 'verifie', computedAt: '2026-11-30T10:00:00Z' })).toBe('controle');
  });
});

describe('typing', () => {
  it('hours as people write them, to whole minutes', () => {
    expect(parseHours('8')).toBe(480);
    expect(parseHours('7,5')).toBe(450);
    expect(parseHours('7.25')).toBe(435);
    expect(parseHours('7:30')).toBe(450);
    expect(parseHours('7h30')).toBe(450);
    expect(parseHours('191 h')).toBe(11460);
    expect(parseHours('7:75')).toBeNull();
    expect(parseHours('abc')).toBeNull();
    expect(parseHours('8,33')).toBeNull();
    expect(parseHours('745')).toBeNull();
  });

  it('days by halves', () => {
    expect(parseHalfDays('1,5')).toBe(1.5);
    expect(parseHalfDays('2')).toBe(2);
    expect(parseHalfDays('1,25')).toBeNull();
    expect(parseHalfDays('32')).toBeNull();
  });

  it('a day worker on Pointage: no day count, no CNSS days, overtime only moved out of the roll-call total', () => {
    // W4-3: the shape also says whether the daily presence switch is offered (never under Pointage).
    expect(fillShape('jour', 'attendance')).toEqual({ fullDays: false, workedMinutes: false, daysDeclared: false, absenceDays: false, presenceSwitch: false, overtime: ['night', 'restDay', 'restNight'] });
    const d = { ...blank(), fullDays: '20', overtime: { day: '3', night: '2', restDay: '', restNight: '' }, paidHolidayDays: '1' };
    // what does not fit is left out (the server would refuse it), what fits is sent
    expect(typedOf(d, 'jour', 'attendance', parseMoney)).toEqual({ paidHolidayDays: 1, overtimeMinutes: { night: 120 } });
  });

  it('switching a day worker to typed time needs a reason; then days, halves and the day bucket are sent', () => {
    const d = { ...blank(), manual: true, fullDays: '20', halfDays: '2', overtime: { day: '4', night: '', restDay: '', restNight: '' } };
    expect(typedOf(d, 'jour', 'attendance', parseMoney)).toBe('reason');
    expect(typedOf({ ...d, reason: ' feuille perdue ' }, 'jour', 'attendance', parseMoney)).toEqual({
      timeSourceOverride: 'manual', overrideReason: 'feuille perdue', fullDays: 20, halfDays: 2, overtimeMinutes: { day: 240 },
    });
  });

  it('monthly staff: unpaid absence by halves, no worked days; hourly typed: worked hours and CNSS days', () => {
    expect(typedOf({ ...blank(), absenceDays: '1,5', fullDays: '3' }, 'mois', 'manual', parseMoney)).toEqual({ absenceDays: 1.5 });
    expect(typedOf({ ...blank(), absenceDays: '1,25' }, 'mois', 'manual', parseMoney)).toBe('absenceDays');
    expect(typedOf({ ...blank(), worked: '190:30', daysDeclared: '24', absenceDays: '1' }, 'heure', 'manual', parseMoney)).toEqual({ workedMinutes: 11430, daysDeclared: 24 });
    expect(typedOf({ ...blank(), worked: 'beaucoup' }, 'heure', 'manual', parseMoney)).toBe('worked');
  });

  it('bonuses, refunds and advances in centimes; a dot-thousands amount or a missing rubric is refused; acks are kept', () => {
    const d = {
      ...blank(),
      variables: [{ rubric: 'prime_imposable', amount: '250,00' }, { rubric: '', amount: '' }],
      refunds: [{ rubric: 'frais_route', amount: '80' }],
      advances: [{ ref: 'AV-1', amount: '500' }],
      cnssMissingAck: true,
    };
    expect(typedOf(d, 'mois', 'manual', parseMoney)).toEqual({
      variables: [{ rubric: 'prime_imposable', amountCentimes: 25_000 }], refunds: [{ rubric: 'frais_route', amountCentimes: 8_000 }],
      advances: [{ ref: 'AV-1', amountCentimes: 50_000 }], cnssMissingAck: true,
    });
    expect(typedOf({ ...d, variables: [{ rubric: 'prime_imposable', amount: '1.250' }] }, 'mois', 'manual', parseMoney)).toBe('lineAmount');
    expect(typedOf({ ...d, variables: [{ rubric: '', amount: '10' }] }, 'mois', 'manual', parseMoney)).toBe('lineRubric');
    expect(typedOf({ ...d, advances: [{ ref: ' ', amount: '10' }] }, 'mois', 'manual', parseMoney)).toBe('advanceRef');
  });

  it('the dialog starts from what was typed and sends it back unchanged', () => {
    const typed = { timeSourceOverride: 'manual' as const, overrideReason: 'r', fullDays: 21, halfDays: 1, paidLeaveDays: 1.5, overtimeMinutes: { night: 90, day: 60 }, advances: [{ ref: 'A', amountCentimes: 12_345 }], partialMonthAck: true };
    expect(typedOf(draftOf(typed), 'jour', 'attendance', parseMoney)).toEqual(typed);
  });

  // Lead MUST-FIX on #236: a fill replaces the whole object, so re-saving from the web must never drop what was typed
  // (the 0974 health insurance share, the E5 worked public holidays the dialog does not show, any later field).
  it('re-saving keeps the insurance share and every typed field the dialog does not show', () => {
    const typed = { deductions: [{ rubric: 'assurance_sante', amountCentimes: 20_000 }], workedHolidayDays: 1, absenceDays: 2,
      refunds: [{ rubric: 'remboursement_frais', amountCentimes: 35_000 }] };
    expect(typedOf(draftOf(typed), 'mois', 'manual', parseMoney)).toEqual(typed);
    // Edited in the dialog: the insurance share changes, the hidden field stays.
    const d = { ...draftOf(typed), deductions: [{ rubric: 'assurance_sante', amount: '250' }] };
    expect(typedOf(d, 'mois', 'manual', parseMoney)).toEqual({ ...typed, deductions: [{ rubric: 'assurance_sante', amountCentimes: 25_000 }] });
    // Removed in the dialog: gone (the dialog shows it, so its absence is meant).
    expect(typedOf({ ...draftOf(typed), deductions: [] }, 'mois', 'manual', parseMoney)).toEqual({ workedHolidayDays: 1, absenceDays: 2,
      refunds: typed.refunds });
    expect(blank().kept).toEqual({});
  });
});

// W4-2 (E5 / C9): the worked public holidays are a field of the dialog now; the art. 219 hint has its sentence.
describe('W4-2: worked public holidays in the fill, the art. 219 warning', () => {
  it('the dialog shows and edits the worked holidays (no longer kept aside), by half days', () => {
    const d = draftOf({ workedHolidayDays: 1.5, absenceDays: 1 });
    expect(d.workedHolidayDays).toBe('1,5');
    expect(d.kept).toEqual({});
    expect(typedOf({ ...d, workedHolidayDays: '2' }, 'mois', 'manual', parseMoney)).toEqual({ workedHolidayDays: 2, absenceDays: 1 });
    expect(typedOf({ ...d, workedHolidayDays: '' }, 'mois', 'manual', parseMoney)).toEqual({ absenceDays: 1 });
    expect(typedOf({ ...blank(), workedHolidayDays: '1,25' }, 'jour', 'attendance', parseMoney)).toBe('workedHolidayDays');
    // Every pay basis may type it (the engine pays one day's value: base ÷ 26, the day rate, or 8 h × the hourly rate).
    for (const basis of ['mois', 'jour', 'heure'] as const) {
      expect(typedOf({ ...blank(), workedHolidayDays: '1' }, basis, 'manual', parseMoney)).toEqual({ workedHolidayDays: 1 });
    }
  });

  it('holiday_pay_eligibility is a known warning with a sentence in French and Arabic naming the days and the minimum', () => {
    expect(warningKey('holiday_pay_eligibility')).toBe('warn.holiday_pay_eligibility');
    for (const cat of [fr, ar]) {
      expect(at(cat, 'warn.holiday_pay_eligibility')).toEqual(expect.stringMatching(/\{\{days\}\}.*\{\{min\}\}/));
      for (const k of ['fill.workedHolidayDays', 'fill.workedHolidayHelp', 'fill.holidayEligibility', 'fill.problem.workedHolidayDays']) {
        expect(typeof at(cat, k), k).toBe('string');
      }
      // Lead on #252: no legal figure typed in the note; the minimum is the dated legal row's (server warning only).
      expect(String(at(cat, 'fill.holidayEligibility')).replace('219', '')).not.toMatch(/\d/);
    }
  });
});

describe('Paramètres paie: the CIMR contract (0974)', () => {
  const srow = (validFrom: string, o: Partial<SettingsRow> = {}): SettingsRow => ({
    id: `s-${validFrom}`, validFrom, monthlyHours: '191.00', hoursPerDay: null, absenceDivisorDays: 26, irRounding: 'centime', amoSolidarityOnly: false,
    cimrEmployeeBp: null, cimrEmployerBp: null, workAccidentBp: 150, salaryBankAccountId: null, cnssHoursRounding: 'up', updatedAt: '2026-01-01T00:00:00.000Z',
    cimrProduct: null, ...o,
  });
  it('reads a rate in percent, keeps every other setting of the month, sends the product', () => {
    expect([parseRatePercent('6'), parseRatePercent('7,8'), parseRatePercent('12.5'), parseRatePercent(''), parseRatePercent('101'), parseRatePercent('6,123')])
      .toEqual([600, 780, 1250, '', null, null]);
    const rows = [srow('2026-06-01', { cimrEmployeeBp: 600, cimrEmployerBp: 780, cimrProduct: 'al_kamil', irRounding: 'art167' }), srow('2026-01-01')];
    expect(cimrSettingsBody(rows, { month: '2026-09', employee: '6', employer: '7,8', product: 'al_mounassib' })).toEqual({
      validFrom: '2026-09-01', monthlyHours: '191.00', hoursPerDay: null, absenceDivisorDays: 26, irRounding: 'art167', amoSolidarityOnly: false,
      cimrEmployeeBp: 600, cimrEmployerBp: 780, workAccidentBp: 150, salaryBankAccountId: null, cnssHoursRounding: 'up', cimrProduct: 'al_mounassib',
    });
    expect(cimrSettingsBody(rows, { month: '2026-03', employee: '', employer: '', product: 'al_kamil' })).toMatchObject({ irRounding: 'centime', cimrEmployeeBp: null });
    expect(cimrSettingsBody([], { month: '2026-03', employee: '6', employer: '', product: 'al_kamil' })).toBe('pair');
    expect(cimrSettingsBody([], { month: 'x', employee: '', employer: '', product: 'al_kamil' })).toBe('month');
    expect(cimrSettingsBody([], { month: '2026-03', employee: 'six', employer: '1', product: 'al_kamil' })).toBe('employee');
    expect(cimrDraftOf(rows, new Date(2026, 7, 10))).toEqual({ month: '2026-08', employee: '6', employer: '7,8', product: 'al_kamil' });
    expect(cimrDraftOf([], new Date(2026, 7, 10)).product).toBe('al_kamil');
    // The hours of a normal day: only that value changes, the contract of that month stays.
    expect(hoursSettingsBody(rows, { month: '2026-09', hours: '7,33' })).toEqual({
      ...(cimrSettingsBody(rows, { month: '2026-09', employee: '6', employer: '7,8', product: 'al_kamil' }) as object), hoursPerDay: '7.33' });
    expect(hoursSettingsBody(rows, { month: '2026-09', hours: '' })).toMatchObject({ hoursPerDay: null });
    expect(hoursSettingsBody(rows, { month: '', hours: '8' })).toBe('month');
    expect(['0', '25', '7,333', 'x'].map((hours) => hoursSettingsBody(rows, { month: '2026-09', hours }))).toEqual(['hours', 'hours', 'hours', 'hours']);
    expect([parseHoursPerDay('8'), hoursPerDayText('7.30'), hoursPerDayText(null)]).toEqual(['8', '7,3', '']);
  });

  it('the IR is paid in whole dirhams rounded up; a month typed 20 to 25,5 days absent asks for 26', () => {
    expect([payableCentimes('ir', 12_345), payableCentimes('ir', 12_300), payableCentimes('ir', 0), payableCentimes('cnss', 12_345)]).toEqual([12_400, 12_300, 0, 12_345]);
    expect(['', '3', '19,5', '20', '22', '25,5', '26', '30'].map(looksAbsentAllMonth)).toEqual([false, false, false, true, true, true, false, false]);
  });
});

describe('changes since last month (stored values compared)', () => {
  it('new, gone, pay, source, family, payment and net to pay', () => {
    const prev = { people: [
      person('a', 'Amina', { basis: 'mois', amount: 700_000, net: 600_000 }),
      person('b', 'Brahim', { basis: 'jour', amount: 15_000, source: 'attendance', net: 300_000 }),
      person('g', 'Ghita', { basis: 'mois', net: 400_000 }),
      person('x', 'Excl', { excluded: 'no_pay_terms' }),
    ] };
    const now = { people: [
      person('a', 'Amina', { basis: 'mois', amount: 750_000, dependents: 2, method: 'especes', net: 640_000 }),
      person('b', 'Brahim', { basis: 'jour', amount: 15_000, source: 'manual', net: 300_000 }),
      person('n', 'Nadia', { basis: 'heure', net: 100_000 }),
      person('x', 'Excl', { basis: 'mois', net: 1 }),
    ] };
    const kinds = changesSince(prev, now).map((c) => `${c.name}:${c.kind}:${c.before ?? ''}>${c.after ?? ''}`);
    expect(kinds).toEqual([
      'Amina:amount:700000>750000', 'Amina:dependents:0>2', 'Amina:payMethod:virement>especes', 'Amina:netToPay:600000>640000',
      'Brahim:source:attendance>manual', 'Nadia:new:>', 'Excl:new:>', 'Ghita:gone:>',
    ]);
  });

  it("a RIB changed after last month's run was prepared is flagged; no previous run, no flag", () => {
    const prev = row('p', 2026, 10, 'verifie', { computedAt: '2026-10-28T10:00:00.000Z', checkedAt: '2026-10-29T10:00:00.000Z' });
    expect(ribChangedSince('2026-11-02T08:00:00.000Z', prev)).toBe(true);
    expect(ribChangedSince('2026-10-28T12:00:00.000Z', prev)).toBe(false);
    expect(ribChangedSince('2026-11-02T08:00:00.000Z', null)).toBe(false);
    expect(ribChangedSince(null, prev)).toBe(false);
  });
});

describe('codes in words', () => {
  it('every warning, stale reason and refusal code has a sentence in French and in Arabic', () => {
    // 0973 (Fable review): the blocking form of ytd_later_month_posted has its own sentence.
    for (const cat of [fr, ar]) expect(at(cat, 'warn.ytd_later_month_posted_blocking'), 'blocking sentence').toEqual(expect.any(String));
    for (const code of WARNING_CODES) {
      expect(typeof at(fr, warningKey(code)), code).toBe('string');
      expect(typeof at(ar, warningKey(code)), code).toBe('string');
    }
    expect(warningKey('brand_new_code')).toBe('warn.unknown');
    for (const r of STALE_REASONS) expect(typeof at(fr, staleKey(r))).toBe('string');
    expect(staleKey(null)).toBe('stale.other');
    for (const code of [...REFUSAL_CODES, 'network', 'other']) {
      expect(typeof at(fr, `errors.${code}`), code).toBe('string');
      expect(typeof at(ar, `errors.${code}`), code).toBe('string');
    }
  });

  it('maps the payroll refusals the brief lists, the network and the unknown', () => {
    for (const code of ['parameter_missing', 'rate_unverified', 'stale', 'run_exists', 'run_blocked', 'time_source_unsupported', 'payroll_input_invalid', 'rubric_reserved', 'forbidden_role', 'already_decided', 'self_decision']) {
      expect(refusalOf(new ApiFailure(409, code as never))).toBe(code);
    }
    expect(refusalOf(new ApiFailure(0, 'network'))).toBe('network');
    expect(refusalOf(new ApiFailure(503, 'internal' as never))).toBe('network');
    expect(refusalOf(new ApiFailure(409, 'something_new' as never))).toBe('other');
    expect(refusalOf(new Error('x'))).toBe('other');
    expect(fr.controle.ratesTitle).toBe('Taux non validés par le comptable');
  });
});

// W4-3 (1020): daily presence and the proration of a partial month, read from what the server stored.
describe('W4-3: daily presence and partial months', () => {
  it('the switch is offered to a day worker on timesheets only; with it the day bucket is the remainder', () => {
    expect(fillShape('jour', 'timesheets').presenceSwitch).toBe(true);
    expect(fillShape('jour', 'timesheets').overtime).toEqual(['day', 'night', 'restDay', 'restNight']);
    expect(fillShape('jour', 'timesheets', true).overtime).toEqual(['night', 'restDay', 'restNight']);
    for (const [basis, source] of [['jour', 'attendance'], ['jour', 'manual'], ['heure', 'timesheets'], ['mois', 'timesheets']] as const) {
      expect(fillShape(basis, source, true).presenceSwitch, `${basis} ${source}`).toBe(false);
    }
  });

  it('typedOf sends timeMode only where it fits; a switch to typed time drops it; the day bucket is never sent under it', () => {
    const d = { ...blank(), dailyPresence: true, overtime: { day: '2', night: '1', restDay: '', restNight: '' } };
    expect(typedOf(d, 'jour', 'timesheets', parseMoney)).toEqual({ timeMode: 'daily_presence', overtimeMinutes: { night: 60 } });
    expect(typedOf(d, 'mois', 'manual', parseMoney)).toEqual({ overtimeMinutes: { day: 120, night: 60 } });
    expect(typedOf({ ...d, manual: true, reason: 'Feuilles perdues', fullDays: '3' }, 'jour', 'timesheets', parseMoney)).toEqual({
      timeSourceOverride: 'manual', overrideReason: 'Feuilles perdues', fullDays: 3, overtimeMinutes: { day: 120, night: 60 } });
    // A stored switch comes back on, and is never kept twice through FillDraft.kept.
    const again = draftOf({ timeMode: 'daily_presence', futureKey: 1 } as Typed);
    expect(again.dailyPresence).toBe(true);
    expect(again.kept).toEqual({ futureKey: 1 });
    expect(typedOf(again, 'jour', 'timesheets', parseMoney)).toEqual({ futureKey: 1, timeMode: 'daily_presence' });
    expect(typedOf({ ...again, dailyPresence: false }, 'jour', 'timesheets', parseMoney)).toEqual({ futureKey: 1 });
  });

  it('reads what daily presence counted and the partial month; anything else is null', () => {
    expect(timeRead({ source: { time: { kind: 'timesheets', mode: 'daily_presence', rows: 22, minutes: 10_440, days: 22, full_days: 21, half_days: 1, overtime_minutes: 120 } } }))
      .toEqual({ kind: 'presence', fullDays: 21, halfDays: 1, overtimeMinutes: 120, rows: 22 });
    expect(timeRead({ source: { time: { kind: 'timesheets', rows: 1, minutes: 480, days: 1 } } })).toEqual({ kind: 'timesheets', minutes: 480, days: 1, rows: 1 });
    expect(partialMonth({ source: { partial_month: { from: '2026-04-10', to: '2026-04-30', working_days: 18, paid_days: 18, month_days: 26, absence_days: 8 } } }))
      .toEqual({ from: '2026-04-10', to: '2026-04-30', workingDays: 18, paidDays: 18, monthDays: 26, absenceDays: 8 });
    expect(partialMonth({ source: { time: { kind: 'manual' } } })).toBeNull();
    expect(partialMonth({ source: null })).toBeNull();
    expect(partialMonth({ source: { partial_month: { from: '2026-04-10', to: '2026-04-30' } } })).toBeNull();
  });

  it('the source chip: typed time first, then daily presence (timesheets only), then the terms', () => {
    expect(sourceLabelKey({ timeSource: 'timesheets' }, { timeMode: 'daily_presence' })).toBe('presence');
    expect(sourceLabelKey({ timeSource: 'timesheets' }, { timeMode: 'daily_presence', timeSourceOverride: 'manual', overrideReason: 'r' })).toBe('manual');
    expect(sourceLabelKey({ timeSource: 'attendance' }, { timeMode: 'daily_presence' })).toBe('attendance');
    expect(sourceLabelKey({ timeSource: 'timesheets' }, {})).toBe('timesheets');
  });

  it('every new sentence exists in French and Arabic', () => {
    const at = (o: unknown, path: string) => path.split('.').reduce<unknown>((x, k) => (x as Record<string, unknown> | undefined)?.[k], o);
    for (const key of ['source.presence', 'read.presence', 'read.presenceOvertime', 'read.partialMonth', 'fill.dailyPresence', 'fill.dailyPresenceHelp',
      'fill.overtimeHelp.presence', 'field.time_mode', 'warn.partial_month_divisor', 'warn.declared_days_capped',
      'warn.partial_month_and_absence', 'warn.declared_days_override']) {
      expect(typeof at(fr, key), `fr ${key}`).toBe('string');
      expect(typeof at(ar, key), `ar ${key}`).toBe('string');
    }
    expect(warningKey('partial_month_divisor')).toBe('warn.partial_month_divisor');
    expect(warningKey('declared_days_capped')).toBe('warn.declared_days_capped');
  });
});

// W4-3 for W4-2 (#252): posting refused for a person outside the CNSS is said in words, never the raw detail.
describe('W4-3: run_blocked for a person outside the CNSS', () => {
  it('maps run_blocked with the cnss_subject detail to its own sentence; any other run_blocked stays run_blocked', () => {
    expect(refusalOf(new ApiFailure(409, 'run_blocked', undefined, 'cnss_subject'))).toBe('run_blocked_cnss_subject');
    expect(refusalOf(new ApiFailure(409, 'run_blocked'))).toBe('run_blocked');
    expect(fr.errors.run_blocked_cnss_subject).toMatch(/non assujettie à la CNSS/);
    expect(ar.errors.run_blocked_cnss_subject).toMatch(/غير خاضع للضمان الاجتماعي/);
    expect(fr.errors.run_blocked_cnss_subject).not.toMatch(/cnss_subject/);
  });
});
