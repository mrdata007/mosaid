// Payroll golden payslips G1–G12 (plan docs/superpowers/specs/2026-11-30-payroll-architecture.md §6) and the
// workbook the accountant ticks. The expected figures below are typed from the plan, never computed here.
// The workbook holds live formulas only (house rule); its cached values come from the small evaluator below.
// Run: npx tsx scripts/payroll-golden.ts          writes docs/payroll/golden-payslips-2026.xlsx
//      npx tsx scripts/payroll-golden.ts --check  exits 1 when the committed workbook is out of date
// Invented people only: no real payslip here.
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { crc32, deflateRawSync } from 'node:zlib';

export const WORKBOOK_PATH = fileURLToPath(new URL('../../docs/payroll/golden-payslips-2026.xlsx', import.meta.url));

/** Expected figures of one golden case, in centimes (plan §6). */
export interface GoldenExpected {
  gross: number;
  cnss: number;
  amo: number;
  fraisPro: number;
  netTaxable: number;
  ir: number;
  net: number;
  netToPay: number;
  cnssEmployer: number;
  familyAllowances: number;
  amoEmployer: number;
  tfp: number;
  employerTotal: number;
  /** rubric -> gain in centimes, for the lines the plan spells out */
  gains: Record<string, number>;
  daysDeclared?: number;
}

/** Workbook inputs of one case (dirhams, days, hours), one column of the sheet "Cas". */
export interface GoldenSheetInputs {
  baseMonthly: number;
  absenceDays: number;
  dayRate: number;
  fullDays: number;
  halfDays: number;
  hourlyRate: number;
  hours: number;
  overtimeDay: number;
  overtimeNight: number;
  seniorityYears: number;
  dependents: number;
  advance: number;
}

export interface GoldenCase {
  id: string;
  title: string;
  /** app._payroll_compute p_inputs */
  inputs: Record<string, unknown>;
  sheet: GoldenSheetInputs;
  expected: GoldenExpected;
}

const period = { year: 2026, month: 3 };
const none: GoldenSheetInputs = {
  baseMonthly: 0, absenceDays: 0, dayRate: 0, fullDays: 0, halfDays: 0, hourlyRate: 0, hours: 0,
  overtimeDay: 0, overtimeNight: 0, seniorityYears: 0, dependents: 0, advance: 0,
};
const monthly = (base: number, dependents = 0) => ({ period, pay_basis: 'mois', base_monthly_centimes: base, dependents });

export const GOLDEN: readonly GoldenCase[] = [
  {
    id: 'G1', title: 'SMIG, mensuel (191 h × 17,92)',
    inputs: monthly(342272), sheet: { ...none, baseMonthly: 3422.72 },
    expected: { gross: 342272, cnss: 15334, amo: 7735, fraisPro: 119795, netTaxable: 199408, ir: 0, net: 319203, netToPay: 319300,
      cnssEmployer: 30736, familyAllowances: 21905, amoEmployer: 14067, tfp: 5476, employerTotal: 72184, gains: { base: 342272 } },
  },
  {
    id: 'G2', title: '5 000,00 mensuel',
    inputs: monthly(500000), sheet: { ...none, baseMonthly: 5000 },
    expected: { gross: 500000, cnss: 22400, amo: 11300, fraisPro: 175000, netTaxable: 291300, ir: 0, net: 466300, netToPay: 466300,
      cnssEmployer: 44900, familyAllowances: 32000, amoEmployer: 20550, tfp: 8000, employerTotal: 105450, gains: { base: 500000 } },
  },
  {
    id: 'G3', title: 'Seuil frais pro, 6 500,00 (35 %)',
    inputs: monthly(650000), sheet: { ...none, baseMonthly: 6500 },
    expected: { gross: 650000, cnss: 26880, amo: 14690, fraisPro: 227500, netTaxable: 380930, ir: 4760, net: 603670, netToPay: 603700,
      cnssEmployer: 53880, familyAllowances: 41600, amoEmployer: 26715, tfp: 10400, employerTotal: 132595, gains: { base: 650000 } },
  },
  {
    id: 'G4', title: 'Un dirham au-dessus du seuil, 6 501,00 (25 %)',
    inputs: monthly(650100), sheet: { ...none, baseMonthly: 6501 },
    expected: { gross: 650100, cnss: 26880, amo: 14692, fraisPro: 162525, netTaxable: 446003, ir: 11267, net: 597261, netToPay: 597300,
      cnssEmployer: 53880, familyAllowances: 41606, amoEmployer: 26719, tfp: 10402, employerTotal: 132607, gains: { base: 650100 } },
  },
  {
    id: 'G5', title: '6 500,00, 2 personnes à charge (réduction > impôt)',
    inputs: monthly(650000, 2), sheet: { ...none, baseMonthly: 6500, dependents: 2 },
    expected: { gross: 650000, cnss: 26880, amo: 14690, fraisPro: 227500, netTaxable: 380930, ir: 0, net: 608430, netToPay: 608500,
      cnssEmployer: 53880, familyAllowances: 41600, amoEmployer: 26715, tfp: 10400, employerTotal: 132595, gains: { base: 650000 } },
  },
  {
    id: 'G6', title: '8 000,00, marié + 2 enfants',
    inputs: monthly(800000, 3), sheet: { ...none, baseMonthly: 8000, dependents: 3 },
    expected: { gross: 800000, cnss: 26880, amo: 18080, fraisPro: 200000, netTaxable: 555040, ir: 12675, net: 742365, netToPay: 742400,
      cnssEmployer: 53880, familyAllowances: 51200, amoEmployer: 32880, tfp: 12800, employerTotal: 150760, gains: { base: 800000 } },
  },
  {
    id: 'G7', title: 'Tranche 30 %, 11 000,00',
    inputs: monthly(1100000), sheet: { ...none, baseMonthly: 11000 },
    expected: { gross: 1100000, cnss: 26880, amo: 24860, fraisPro: 275000, netTaxable: 773260, ir: 81978, net: 966282, netToPay: 966300,
      cnssEmployer: 53880, familyAllowances: 70400, amoEmployer: 45210, tfp: 17600, employerTotal: 187090, gains: { base: 1100000 } },
  },
  {
    id: 'G8', title: 'Ancienneté 6 ans + plafond frais pro, base 15 000,00, 2 personnes',
    inputs: { ...monthly(1500000, 2), seniority_start: '2020-01-15' },
    sheet: { ...none, baseMonthly: 15000, seniorityYears: 6, dependents: 2 },
    expected: { gross: 1650000, cnss: 26880, amo: 37290, fraisPro: 291666, netTaxable: 1294164, ir: 246683, net: 1339147, netToPay: 1339200,
      cnssEmployer: 53880, familyAllowances: 105600, amoEmployer: 67815, tfp: 26400, employerTotal: 253695,
      gains: { base: 1500000, anciennete: 150000 } },
  },
  {
    id: 'G9', title: 'Tranche 37 %, 40 000,00, 7 personnes (plafond 6)',
    inputs: monthly(4000000, 7), sheet: { ...none, baseMonthly: 40000, dependents: 7 },
    expected: { gross: 4000000, cnss: 26880, amo: 90400, fraisPro: 291666, netTaxable: 3591054, ir: 1070357, net: 2812363, netToPay: 2812400,
      cnssEmployer: 53880, familyAllowances: 256000, amoEmployer: 164400, tfp: 64000, employerTotal: 538280, gains: { base: 4000000 } },
  },
  {
    id: 'G10', title: 'Journalier BTP: 150,00/jour, 22 jours + 2 demi-journées, 8 h HS 25 %, avance 500,00',
    inputs: { period, pay_basis: 'jour', day_rate_centimes: 15000, full_days: 22, half_days: 2,
      overtime_minutes: { day: 480 }, advances: [{ ref: 'avance-test-1', amount_centimes: 50000 }] },
    sheet: { ...none, dayRate: 150, fullDays: 22, halfDays: 2, overtimeDay: 8, advance: 500 },
    expected: { gross: 363750, cnss: 16296, amo: 8221, fraisPro: 127313, netTaxable: 211920, ir: 0, net: 339233, netToPay: 289300,
      cnssEmployer: 32665, familyAllowances: 23280, amoEmployer: 14950, tfp: 5820, employerTotal: 76715,
      gains: { days: 345000, hs_day: 18750 }, daysDeclared: 23 },
  },
  {
    id: 'G11', title: 'Horaire: 20,00/h, 191 h, 10 h à +25 %, 4 h à +50 %, 3 ans, 1 personne',
    inputs: { period, pay_basis: 'heure', hourly_rate_centimes: 2000, worked_minutes: 191 * 60,
      overtime_minutes: { day: 600, night: 240 }, seniority_start: '2023-01-10', dependents: 1 },
    sheet: { ...none, hourlyRate: 20, hours: 191, overtimeDay: 10, overtimeNight: 4, seniorityYears: 3, dependents: 1 },
    expected: { gross: 439950, cnss: 19710, amo: 9943, fraisPro: 153983, netTaxable: 256314, ir: 0, net: 410297, netToPay: 410300,
      cnssEmployer: 39508, familyAllowances: 28157, amoEmployer: 18082, tfp: 7039, employerTotal: 92786,
      gains: { hours: 382000, hs_day: 25000, hs_night: 12000, anciennete: 20950 } },
  },
  {
    id: 'G12', title: 'Mensuel 7 800,00, 3 jours d’absence non payés (diviseur 26), 1 personne',
    inputs: { ...monthly(780000, 1), absence_days: 3 },
    sheet: { ...none, baseMonthly: 7800, absenceDays: 3, dependents: 1 },
    expected: { gross: 690000, cnss: 26880, amo: 15594, fraisPro: 172500, netTaxable: 475026, ir: 9170, net: 638356, netToPay: 638400,
      cnssEmployer: 53880, familyAllowances: 44160, amoEmployer: 28359, tfp: 11040, employerTotal: 137439,
      gains: { base: 780000, absence: -90000 }, daysDeclared: 23 },
  },
];

// ---------------------------------------------------------------------------------------------
// Workbook layout. Parameter values are the 2026 seed of 0951 (the test checks them against the database).
// ---------------------------------------------------------------------------------------------

export const PARAMS_SHEET = 'Paramètres';
export const CASES_SHEET = 'Cas';
const P = `'${PARAMS_SHEET}'!`;

/** [label, value, where it comes from (legal_parameters code.key)] — row n+2 of the sheet, value in column B. */
export const PARAM_ROWS: readonly [string, number, string][] = [
  ['CNSS salarié (taux, plafonné)', 0.0448, 'payroll.cnss_capped.employee_bp'],
  ['Plafond mensuel CNSS (DH)', 6000, 'payroll.cnss_capped.monthly_ceiling_centimes'],
  ['CNSS patronal (taux, plafonné)', 0.0898, 'payroll.cnss_capped.employer_bp'],
  ['Allocations familiales (taux)', 0.064, 'payroll.family_allowances.employer_bp'],
  ['AMO salarié (taux)', 0.0226, 'payroll.amo.employee_bp'],
  ['AMO patronale (taux)', 0.0411, 'payroll.amo.employer_bp'],
  ['Taxe de formation professionnelle (taux)', 0.016, 'payroll.tfp.employer_bp'],
  ['Frais pro: seuil annuel (DH)', 78000, 'payroll.professional_expenses.annual_threshold_centimes'],
  ['Frais pro: taux sous le seuil', 0.35, 'payroll.professional_expenses.lower_income_bp'],
  ['Frais pro: taux au-dessus', 0.25, 'payroll.professional_expenses.higher_income_bp'],
  ['Frais pro: plafond annuel (DH)', 35000, 'payroll.professional_expenses.annual_cap_centimes'],
  ['Réduction famille par personne / an (DH)', 600, 'payroll.family_reduction.annual_per_person_centimes'],
  ['Réduction famille plafond / an (DH)', 3600, 'payroll.family_reduction.annual_cap_centimes'],
  ['Heures par jour (journaliers)', 8, 'payroll.calculation_defaults.hours_per_day'],
  ['Diviseur absence (jours)', 26, 'payroll.calculation_defaults.absence_divisor_days'],
  ['HS de jour (majoration)', 0.25, 'payroll.overtime.day_bp'],
  ['HS de nuit (majoration)', 0.5, 'payroll.overtime.night_bp'],
  ['Heures par mois (mensuels)', 191, 'payroll.monthly_hours.hours'],
  ['Jours CNSS du mois (mensuels)', 26, 'payroll.declared_days_warning.monthly_days'],
];
const prow = (key: string) => {
  const i = PARAM_ROWS.findIndex((r) => r[2] === key);
  if (i < 0) throw new Error('unknown parameter ' + key);
  return `${P}$B$${i + 2}`;
};
/** IR barème (annual DH): upper limit (blank = none), rate, fixed deduction. */
export const BAREME_FIRST_ROW = PARAM_ROWS.length + 4;
export const BAREME: readonly [number | null, number, number][] = [
  [40000, 0, 0], [60000, 0.1, 4000], [80000, 0.2, 10000], [100000, 0.3, 18000], [180000, 0.34, 22000], [null, 0.37, 27400],
];
export const SENIORITY_FIRST_ROW = BAREME_FIRST_ROW + BAREME.length + 2;
export const SENIORITY: readonly [number, number][] = [[2, 0.05], [5, 0.1], [12, 0.15], [20, 0.2], [25, 0.25]];

type Row = { key: string; label: string; formula?: (c: string) => string; input?: keyof GoldenSheetInputs; money?: boolean };
const r = (rows: Row[], key: string) => {
  const i = rows.findIndex((x) => x.key === key);
  if (i < 0) throw new Error('unknown row ' + key);
  return i + 3;
};

function bareme(sni: string) {
  let f = '0';
  for (let i = BAREME.length - 1; i >= 0; i--) {
    const row = BAREME_FIRST_ROW + i;
    // 1175 R3: the monthly scale × 12: the monthly deduction is the annual one ÷ 12 cut to the centime.
    const tax = `${sni}*${P}$B$${row}-12*TRUNC(${P}$C$${row}/12,2)`;
    f = BAREME[i]![0] === null ? tax : `IF(${sni}<=${P}$A$${row},${tax},${f})`;
  }
  return `MAX(0,${f})`;
}
function seniorityRate(years: string) {
  let f = '0';
  for (let i = 0; i < SENIORITY.length; i++) {
    const row = SENIORITY_FIRST_ROW + i;
    f = `IF(${years}>=${P}$A$${row},${P}$B$${row},${f})`;
  }
  return f;
}

export const CASE_ROWS: Row[] = (() => {
  const rows: Row[] = [];
  const add = (row: Row) => rows.push(row);
  const ref = (key: string) => (c: string) => `${c}${r(rows, key)}`;
  add({ key: 'baseMonthly', label: 'Salaire de base mensuel (DH)', input: 'baseMonthly', money: true });
  add({ key: 'absenceDays', label: 'Jours d’absence non payés', input: 'absenceDays' });
  add({ key: 'dayRate', label: 'Taux journalier (DH)', input: 'dayRate', money: true });
  add({ key: 'fullDays', label: 'Jours complets', input: 'fullDays' });
  add({ key: 'halfDays', label: 'Demi-journées', input: 'halfDays' });
  add({ key: 'hourlyRate', label: 'Taux horaire (DH)', input: 'hourlyRate', money: true });
  add({ key: 'hours', label: 'Heures normales', input: 'hours' });
  add({ key: 'overtimeDay', label: 'Heures sup. de jour (+25 %)', input: 'overtimeDay' });
  add({ key: 'overtimeNight', label: 'Heures sup. de nuit (+50 %)', input: 'overtimeNight' });
  add({ key: 'seniorityYears', label: 'Années d’ancienneté', input: 'seniorityYears' });
  add({ key: 'dependents', label: 'Personnes à charge', input: 'dependents' });
  add({ key: 'advance', label: 'Avance reprise (DH)', input: 'advance', money: true });
  const v = (key: string, c: string) => ref(key)(c);
  add({ key: 'absence', label: 'Retenue absence', money: true,
    formula: (c) => `ROUND(${v('baseMonthly', c)}*${v('absenceDays', c)}/${prow('payroll.calculation_defaults.absence_divisor_days')},2)` });
  add({ key: 'days', label: 'Salaire des jours', money: true,
    formula: (c) => `ROUND(${v('dayRate', c)}*(${v('fullDays', c)}+${v('halfDays', c)}/2),2)` });
  add({ key: 'hoursPay', label: 'Salaire des heures', money: true, formula: (c) => `ROUND(${v('hourlyRate', c)}*${v('hours', c)},2)` });
  add({ key: 'hourly', label: 'Taux horaire de base (HS)',
    formula: (c) => `IF(${v('hourlyRate', c)}>0,${v('hourlyRate', c)},IF(${v('dayRate', c)}>0,${v('dayRate', c)}/${prow('payroll.calculation_defaults.hours_per_day')},${v('baseMonthly', c)}/${prow('payroll.monthly_hours.hours')}))` });
  add({ key: 'hsDay', label: 'HS de jour', money: true,
    formula: (c) => `ROUND(${v('overtimeDay', c)}*${v('hourly', c)}*(1+${prow('payroll.overtime.day_bp')}),2)` });
  add({ key: 'hsNight', label: 'HS de nuit', money: true,
    formula: (c) => `ROUND(${v('overtimeNight', c)}*${v('hourly', c)}*(1+${prow('payroll.overtime.night_bp')}),2)` });
  add({ key: 'seniorityRate', label: 'Taux d’ancienneté', formula: (c) => seniorityRate(v('seniorityYears', c)) });
  add({ key: 'seniority', label: 'Prime d’ancienneté (base + HS, art. 353)', money: true,
    formula: (c) => `ROUND((${v('baseMonthly', c)}-${v('absence', c)}+${v('days', c)}+${v('hoursPay', c)}+${v('hsDay', c)}+${v('hsNight', c)})*${v('seniorityRate', c)},2)` });
  add({ key: 'gross', label: 'Salaire brut', money: true,
    formula: (c) => `${v('baseMonthly', c)}-${v('absence', c)}+${v('days', c)}+${v('hoursPay', c)}+${v('hsDay', c)}+${v('hsNight', c)}+${v('seniority', c)}` });
  add({ key: 'cnss', label: 'CNSS salarié', money: true,
    formula: (c) => `ROUND(MIN(${v('gross', c)},${prow('payroll.cnss_capped.monthly_ceiling_centimes')})*${prow('payroll.cnss_capped.employee_bp')},2)` });
  add({ key: 'amo', label: 'AMO salarié', money: true, formula: (c) => `ROUND(${v('gross', c)}*${prow('payroll.amo.employee_bp')},2)` });
  add({ key: 'fpRate', label: 'Taux frais professionnels',
    formula: (c) => `IF(${v('gross', c)}*12<=${prow('payroll.professional_expenses.annual_threshold_centimes')},${prow('payroll.professional_expenses.lower_income_bp')},${prow('payroll.professional_expenses.higher_income_bp')})` });
  add({ key: 'fraisPro', label: 'Frais professionnels', money: true,
    // 1175 R1: the monthly cap is the annual cap ÷ 12 cut to the centime (2 916,66).
    formula: (c) => `ROUND(MIN(${v('gross', c)}*${v('fpRate', c)},TRUNC(${prow('payroll.professional_expenses.annual_cap_centimes')}/12,2)),2)` });
  add({ key: 'netTaxable', label: 'Salaire net imposable', money: true,
    formula: (c) => `${v('gross', c)}-${v('cnss', c)}-${v('amo', c)}-${v('fraisPro', c)}` });
  add({ key: 'annual', label: 'Net imposable annualisé', money: true, formula: (c) => `${v('netTaxable', c)}*12` });
  add({ key: 'irBareme', label: 'IR annuel (barème mensuel × 12)', money: true, formula: (c) => bareme(v('annual', c)) });
  add({ key: 'family', label: 'Réduction famille annuelle', money: true,
    formula: (c) => `MIN(${v('dependents', c)}*${prow('payroll.family_reduction.annual_per_person_centimes')},${prow('payroll.family_reduction.annual_cap_centimes')})` });
  add({ key: 'ir', label: 'IR du mois', money: true, formula: (c) => `ROUND(MAX(${v('irBareme', c)}-${v('family', c)},0)/12,2)` });
  add({ key: 'net', label: 'Salaire net', money: true,
    formula: (c) => `${v('gross', c)}-${v('cnss', c)}-${v('amo', c)}-${v('ir', c)}` });
  // 1175 R2: the net to pay rounded up to the whole dirham (the difference is the line "Arrondies").
  add({ key: 'netToPay', label: 'Net à payer (arrondi au dirham supérieur)', money: true,
    formula: (c) => `ROUNDUP(${v('net', c)}-${v('advance', c)},0)` });
  add({ key: 'cnssEmployer', label: 'CNSS patronale', money: true,
    formula: (c) => `ROUND(MIN(${v('gross', c)},${prow('payroll.cnss_capped.monthly_ceiling_centimes')})*${prow('payroll.cnss_capped.employer_bp')},2)` });
  add({ key: 'familyAllowances', label: 'Allocations familiales', money: true,
    formula: (c) => `ROUND(${v('gross', c)}*${prow('payroll.family_allowances.employer_bp')},2)` });
  add({ key: 'amoEmployer', label: 'AMO patronale', money: true, formula: (c) => `ROUND(${v('gross', c)}*${prow('payroll.amo.employer_bp')},2)` });
  add({ key: 'tfp', label: 'Taxe de formation professionnelle', money: true,
    formula: (c) => `ROUND(${v('gross', c)}*${prow('payroll.tfp.employer_bp')},2)` });
  add({ key: 'employerTotal', label: 'Total charges patronales', money: true,
    formula: (c) => `${v('cnssEmployer', c)}+${v('familyAllowances', c)}+${v('amoEmployer', c)}+${v('tfp', c)}` });
  return rows;
})();

/** Rows under the computed block: the plan's figures (typed) and the differences (formulas). */
export const CHECK_ROWS = (() => {
  const first = CASE_ROWS.length + 4;
  return { expectedNet: first, expectedEmployer: first + 1, diffNet: first + 2, diffEmployer: first + 3, signed: first + 4 };
})();

export const caseColumn = (i: number) => String.fromCharCode(66 + i); // B..M
export const caseRow = (key: string) => r(CASE_ROWS, key);

// ---------------------------------------------------------------------------------------------
// A small formula evaluator (the subset written above): numbers, cell refs (optionally 'Sheet'!$A$1),
// + - * /, unary minus, comparisons, ROUND / ROUNDUP / TRUNC / MIN / MAX / IF. ROUND behaves like Excel: the value is
// first cut to 15 significant digits, then rounded half away from zero; ROUNDUP (away from zero) and TRUNC (toward
// zero) cut to 15 significant digits the same way first.
// ---------------------------------------------------------------------------------------------

export type Cells = Map<string, number | string | { f: string }>;

export function excelRound(x: number, digits: number): number {
  const scaled = Number((Math.abs(x) * 10 ** digits).toPrecision(15));
  const rounded = (Math.sign(x) * Math.round(scaled)) / 10 ** digits;
  return rounded === 0 ? 0 : rounded; // no -0
}

/** Excel ROUNDUP (mode 'up', away from zero) and TRUNC (mode 'trunc', toward zero), after the same 15-digit cut. */
export function excelCut(x: number, digits: number, mode: 'up' | 'trunc'): number {
  const scaled = Number((Math.abs(x) * 10 ** digits).toPrecision(15));
  const cut = (Math.sign(x) * (mode === 'up' ? Math.ceil(scaled) : Math.floor(scaled))) / 10 ** digits;
  return cut === 0 ? 0 : cut; // no -0
}

export function evaluate(cells: Cells, sheet: string, ref: string, seen = new Set<string>()): number {
  const key = `${sheet}!${ref.replaceAll('$', '')}`;
  const cell = cells.get(key);
  if (cell === undefined || cell === '') return 0;
  if (typeof cell === 'number') return cell;
  if (typeof cell === 'string') throw new Error(`text used as a number: ${key}`);
  if (seen.has(key)) throw new Error(`circular reference: ${key}`);
  seen.add(key);
  const value = evalFormula(cells, sheet, cell.f, seen);
  seen.delete(key);
  return value;
}

function evalFormula(cells: Cells, sheet: string, formula: string, seen: Set<string>): number {
  const tokens = formula.match(/'[^']+'!\$?[A-Z]+\$?\d+|[A-Z]+\$?\d+|\$[A-Z]+\$?\d+|\d+(\.\d+)?(E[+-]?\d+)?|<=|>=|<>|[A-Z]+(?=\()|[-+*/(),<>=]/g);
  if (!tokens || tokens.join('') !== formula.replaceAll(' ', '')) throw new Error('cannot read formula ' + formula);
  let i = 0;
  const peek = () => tokens[i];
  const take = (t?: string) => {
    const tok = tokens[i++];
    if (t !== undefined && tok !== t) throw new Error(`expected ${t} in ${formula}`);
    return tok!;
  };
  const comparison = (): number => {
    const left = sum();
    const op = peek();
    if (op && ['<=', '>=', '<', '>', '=', '<>'].includes(op)) {
      take();
      const right = sum();
      const res = op === '<=' ? left <= right : op === '>=' ? left >= right : op === '<' ? left < right
        : op === '>' ? left > right : op === '=' ? left === right : left !== right;
      return res ? 1 : 0;
    }
    return left;
  };
  const sum = (): number => {
    let v = product();
    while (peek() === '+' || peek() === '-') v = take() === '+' ? v + product() : v - product();
    return v;
  };
  const product = (): number => {
    let v = unary();
    while (peek() === '*' || peek() === '/') v = take() === '*' ? v * unary() : v / unary();
    return v;
  };
  const unary = (): number => (peek() === '-' ? (take(), -unary()) : atom());
  const atom = (): number => {
    const tok = take();
    if (tok === '(') {
      const v = comparison();
      take(')');
      return v;
    }
    if (/^\d/.test(tok)) return Number(tok);
    if (/^[A-Z]+$/.test(tok)) {
      take('(');
      const args: number[] = [];
      if (peek() !== ')') {
        args.push(comparison());
        while (peek() === ',') {
          take();
          args.push(comparison());
        }
      }
      take(')');
      if (tok === 'ROUND') return excelRound(args[0]!, args[1]!);
      if (tok === 'ROUNDUP') return excelCut(args[0]!, args[1]!, 'up');
      if (tok === 'TRUNC') return excelCut(args[0]!, args[1] ?? 0, 'trunc');
      if (tok === 'MIN') return Math.min(...args);
      if (tok === 'MAX') return Math.max(...args);
      if (tok === 'IF') return args[0] ? args[1]! : args[2]!;
      throw new Error('unknown function ' + tok);
    }
    const m = /^(?:'([^']+)'!)?(.+)$/.exec(tok)!;
    return evaluate(cells, m[1] ?? sheet, m[2]!, seen);
  };
  const value = comparison();
  if (i !== tokens.length) throw new Error('trailing tokens in ' + formula);
  return value;
}

// ---------------------------------------------------------------------------------------------
// The workbook.
// ---------------------------------------------------------------------------------------------

export function workbookCells(): Cells {
  const cells: Cells = new Map();
  const ps = (ref: string, v: number | string | { f: string }) => cells.set(`${PARAMS_SHEET}!${ref}`, v);
  ps('A1', 'Paramètre (valeurs 2026, à vérifier par le comptable)');
  ps('B1', 'Valeur');
  ps('C1', 'Code legal_parameters');
  PARAM_ROWS.forEach(([label, value, code], i) => {
    ps(`A${i + 2}`, label);
    ps(`B${i + 2}`, value);
    ps(`C${i + 2}`, code);
  });
  ps(`A${BAREME_FIRST_ROW - 1}`, 'Barème IR annuel: jusqu’à (DH)');
  ps(`B${BAREME_FIRST_ROW - 1}`, 'Taux');
  ps(`C${BAREME_FIRST_ROW - 1}`, 'Somme à déduire (DH)');
  BAREME.forEach(([upTo, rate, deduction], i) => {
    ps(`A${BAREME_FIRST_ROW + i}`, upTo ?? 'au-delà');
    ps(`B${BAREME_FIRST_ROW + i}`, rate);
    ps(`C${BAREME_FIRST_ROW + i}`, deduction);
  });
  ps(`A${SENIORITY_FIRST_ROW - 1}`, 'Ancienneté: à partir de (années)');
  ps(`B${SENIORITY_FIRST_ROW - 1}`, 'Taux');
  SENIORITY.forEach(([years, rate], i) => {
    ps(`A${SENIORITY_FIRST_ROW + i}`, years);
    ps(`B${SENIORITY_FIRST_ROW + i}`, rate);
  });

  const cs = (ref: string, v: number | string | { f: string }) => cells.set(`${CASES_SHEET}!${ref}`, v);
  cs('A1', 'Cas');
  cs('A2', 'Description');
  CASE_ROWS.forEach((row, i) => cs(`A${i + 3}`, row.label));
  cs(`A${CHECK_ROWS.expectedNet}`, 'Net attendu (plan §6)');
  cs(`A${CHECK_ROWS.expectedEmployer}`, 'Charges patronales attendues (plan §6)');
  cs(`A${CHECK_ROWS.diffNet}`, 'Écart net');
  cs(`A${CHECK_ROWS.diffEmployer}`, 'Écart charges patronales');
  cs(`A${CHECK_ROWS.signed}`, 'Vérifié par le comptable (nom, date)');
  GOLDEN.forEach((g, i) => {
    const c = caseColumn(i);
    cs(`${c}1`, g.id);
    cs(`${c}2`, g.title);
    CASE_ROWS.forEach((row, j) => {
      cs(`${c}${j + 3}`, row.input ? g.sheet[row.input] : { f: row.formula!(c) });
    });
    cs(`${c}${CHECK_ROWS.expectedNet}`, g.expected.net / 100);
    cs(`${c}${CHECK_ROWS.expectedEmployer}`, g.expected.employerTotal / 100);
    cs(`${c}${CHECK_ROWS.diffNet}`, { f: `ROUND(${c}${caseRow('net')}-${c}${CHECK_ROWS.expectedNet},2)` });
    cs(`${c}${CHECK_ROWS.diffEmployer}`, { f: `ROUND(${c}${caseRow('employerTotal')}-${c}${CHECK_ROWS.expectedEmployer},2)` });
  });
  return cells;
}

const xml = (s: string) => s.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');
const MAIN = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const PKG_REL = 'http://schemas.openxmlformats.org/package/2006/relationships';

function sheetXml(cells: Cells, sheet: string, styleOf: (ref: string) => number, widths: number[]) {
  const byRow = new Map<number, string[]>();
  const refs = [...cells.keys()].filter((k) => k.startsWith(sheet + '!')).map((k) => k.slice(sheet.length + 1));
  const colNum = (ref: string) => [...ref.match(/^[A-Z]+/)![0]].reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0);
  refs.sort((a, b) => Number(a.match(/\d+/)![0]) - Number(b.match(/\d+/)![0]) || colNum(a) - colNum(b));
  for (const ref of refs) {
    const v = cells.get(`${sheet}!${ref}`)!;
    const row = Number(ref.match(/\d+/)![0]);
    const s = styleOf(ref);
    let c: string;
    if (typeof v === 'string') c = `<c r="${ref}" s="${s}" t="inlineStr"><is><t xml:space="preserve">${xml(v)}</t></is></c>`;
    else if (typeof v === 'number') c = `<c r="${ref}" s="${s}"><v>${v}</v></c>`;
    else c = `<c r="${ref}" s="${s}"><f>${xml(v.f)}</f><v>${Number(evaluate(cells, sheet, ref).toPrecision(15))}</v></c>`;
    if (!byRow.has(row)) byRow.set(row, []);
    byRow.get(row)!.push(c);
  }
  const cols = widths.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`).join('');
  const rows = [...byRow.entries()].map(([n, cs]) => `<row r="${n}">${cs.join('')}</row>`).join('');
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<worksheet xmlns="${MAIN}"><sheetViews><sheetView workbookViewId="0"><pane xSplit="1" ySplit="2" topLeftCell="B3" activePane="bottomRight" state="frozen"/></sheetView></sheetViews><cols>${cols}</cols><sheetData>${rows}</sheetData></worksheet>`;
}

// Styles: 0 normal, 1 bold, 2 money #,##0.00, 3 percent 0.00 %, 4 bold money, 5 wrapped text
const STYLES = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<styleSheet xmlns="${MAIN}"><numFmts count="1"><numFmt numFmtId="164" formatCode="#,##0.00"/></numFmts><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="6"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/><xf numFmtId="164" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/><xf numFmtId="10" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/><xf numFmtId="164" fontId="1" fillId="0" borderId="0" xfId="0" applyNumberFormat="1" applyFont="1"/><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0" applyAlignment="1"><alignment wrapText="1" vertical="top"/></xf></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`;

/** A deterministic zip (deflate, fixed 1980-01-01 timestamps): the same cells give the same bytes. */
function zipParts(parts: [string, string][]): Buffer {
  const files: Buffer[] = [];
  const dir: Buffer[] = [];
  let offset = 0;
  for (const [name, text] of parts) {
    const data = Buffer.from(text, 'utf8');
    const packed = deflateRawSync(data, { level: 9 });
    const crc = crc32(data) >>> 0;
    const nameBuf = Buffer.from(name, 'utf8');
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6);
    local.writeUInt16LE(8, 8);
    local.writeUInt16LE(0, 10);
    local.writeUInt16LE(0x21, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(packed.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    local.writeUInt16LE(0, 28);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(8, 10);
    central.writeUInt16LE(0, 12);
    central.writeUInt16LE(0x21, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(packed.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt32LE(offset, 42);
    files.push(local, nameBuf, packed);
    dir.push(central, nameBuf);
    offset += 30 + nameBuf.length + packed.length;
  }
  const dirBuf = Buffer.concat(dir);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(parts.length, 8);
  end.writeUInt16LE(parts.length, 10);
  end.writeUInt32LE(dirBuf.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...files, dirBuf, end]);
}

export function buildWorkbook(): Buffer {
  const cells = workbookCells();
  const moneyRows = new Set(CASE_ROWS.flatMap((row, i) => (row.money ? [i + 3] : [])));
  [CHECK_ROWS.expectedNet, CHECK_ROWS.expectedEmployer, CHECK_ROWS.diffNet, CHECK_ROWS.diffEmployer].forEach((n) => moneyRows.add(n));
  const rateRows = new Set([caseRow('seniorityRate'), caseRow('fpRate')]);
  const caseStyle = (ref: string) => {
    const col = ref.match(/^[A-Z]+/)![0];
    const row = Number(ref.match(/\d+/)![0]);
    if (row === 1 || col === 'A') return 1;
    if (row === 2) return 5;
    if (row === caseRow('net') || row === caseRow('netToPay') || row === caseRow('employerTotal')) return 4;
    if (moneyRows.has(row)) return 2;
    if (rateRows.has(row)) return 3;
    return 0;
  };
  const paramStyle = (ref: string) => {
    const col = ref.match(/^[A-Z]+/)![0];
    const row = Number(ref.match(/\d+/)![0]);
    if (row === 1 || row === BAREME_FIRST_ROW - 1 || row === SENIORITY_FIRST_ROW - 1) return 1;
    if (col !== 'B') return 0;
    const v = cells.get(`${PARAMS_SHEET}!${ref}`);
    return typeof v === 'number' && v < 1 && v > 0 ? 3 : 0;
  };
  const sheets: [string, string][] = [
    [CASES_SHEET, sheetXml(cells, CASES_SHEET, caseStyle, [46, ...GOLDEN.map(() => 16)])],
    [PARAMS_SHEET, sheetXml(cells, PARAMS_SHEET, paramStyle, [46, 14, 58])],
  ];
  const workbook = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<workbook xmlns="${MAIN}" xmlns:r="${REL}"><sheets>${sheets
    .map(([name], i) => `<sheet name="${xml(name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`)
    .join('')}</sheets><calcPr calcId="191029" fullCalcOnLoad="1"/></workbook>`;
  const wbRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="${PKG_REL}">${sheets
    .map((_, i) => `<Relationship Id="rId${i + 1}" Type="${REL}/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`)
    .join('')}<Relationship Id="rId${sheets.length + 1}" Type="${REL}/styles" Target="styles.xml"/></Relationships>`;
  const types = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>${sheets
    .map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`)
    .join('')}<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>`;
  const rootRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="${PKG_REL}"><Relationship Id="rId1" Type="${REL}/officeDocument" Target="xl/workbook.xml"/></Relationships>`;
  return zipParts([
    ['[Content_Types].xml', types],
    ['_rels/.rels', rootRels],
    ['xl/workbook.xml', workbook],
    ['xl/_rels/workbook.xml.rels', wbRels],
    ...sheets.map(([, body], i): [string, string] => [`xl/worksheets/sheet${i + 1}.xml`, body]),
    ['xl/styles.xml', STYLES],
  ]);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const built = buildWorkbook();
  if (process.argv.includes('--check')) {
    let current: Buffer | undefined;
    try {
      current = readFileSync(WORKBOOK_PATH);
    } catch {
      current = undefined;
    }
    if (!current || !current.equals(built)) {
      console.error('docs/payroll/golden-payslips-2026.xlsx is out of date: run npx tsx scripts/payroll-golden.ts');
      process.exit(1);
    }
  } else {
    mkdirSync(dirname(WORKBOOK_PATH), { recursive: true });
    writeFileSync(WORKBOOK_PATH, built);
    console.log('wrote ' + WORKBOOK_PATH);
  }
}
