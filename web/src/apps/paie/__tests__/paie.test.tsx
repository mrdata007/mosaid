// Paie C5 screens over an invented server (invented people, invented figures: never a real payslip). The tile by
// right; the month list and opening a month; the wizard: what the run read, the fill per way of paying (Pointage
// day worker switched to typed time with a reason, overtime split), the excluded person's acknowledgement, compute
// and its refusals in words; the check (taux non validés par le comptable, stale, the disabled "Valider la paie"
// placeholder); a person's card (stored lines and totals, changes since last month, RIB changed); cancelling a
// draft; Arabic right to left. No op outside the C2 / C4 payroll ops is ever called.
import {
  mePermissions,
  payrollAdvanceGive,
  payrollAdvancesList,
  payrollEmployeeProfile,
  payrollPaymentSources,
  payrollPayslipsList,
  payrollRubricsList,
  payrollRunCancel,
  payrollRunCheck,
  payrollRunCompute,
  payrollRunFill,
  payrollRunGet,
  payrollRunOpen,
  payrollRunPay,
  payrollRunPaymentCancel,
  payrollRunPost,
  payrollRunPaymentsList,
  payrollRunsList,
  payrollSettingsList,
  payrollSettingsSet,
  payrollTransferBatchesList,
  payrollTransferBatchVoid,
  type OpInput,
  type OpOutput,
} from '@erp/contract';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createQueryClient } from '../../../api/query';
import { failure, fixture, fixtureTransport, type Answer, type FixtureEntry } from '../../../api/transport';
import { SessionGate } from '../../../auth/SessionGate';
import { setLanguage } from '../../../i18n';
import { appRoutes } from '../../../router';
import { ShellConfigProvider } from '../../../shell/context';
import { companyServer } from '../../fixtures';
import { visibleApps } from '../../registry';
import { PAIE } from '../app';
import { invalidatePayroll } from '../fill';

type Run = OpOutput<typeof payrollRunGet>;
type Person = Run['people'][number];
type Row = OpOutput<typeof payrollRunsList>[number];

const RUN = '00000000-0000-4000-8000-00000000a011';
const PREV = '00000000-0000-4000-8000-00000000a010';
const NEW_RUN = '00000000-0000-4000-8000-00000000a012';
const E = (n: number) => `00000000-0000-4000-8000-0000000000e${n}`;
const USER = '00000000-0000-4000-8000-00000000b001';

const VIEW = ['employees.view', 'wages.view', 'payroll.view'];
const RH = [...VIEW, 'employees.edit', 'wages.edit', 'payroll.prepare'];
const OWNER = [...RH, 'payroll.check', 'payroll.post', 'payroll.pay'];
const PAYROLL_OPS = new Set(['payroll.runs_list', 'payroll.run_get', 'payroll.run_open', 'payroll.run_fill', 'payroll.run_compute', 'payroll.run_check', 'payroll.run_cancel', 'payroll.run_post', 'payroll.rubrics_list', 'payroll.employee_profile',
  'payroll.settings_list', 'payroll.settings_set',
  // C7: a posted run lists its payslips
  'payroll.payslips_list']);

const line = (rubric: string, kind: string, position: number, o: Partial<Person['lines'][number]> = {}): Person['lines'][number] => ({
  rubric, kind, quantity: null, unit: null, baseCentimes: null, rateBp: null, gainCentimes: 0, deductionCentimes: 0, employerCentimes: 0, position, ...o,
});

function amina(o: { amount?: number; net?: number; warnings?: Person['warnings'] } = {}): Person {
  return {
    id: '00000000-0000-4000-8000-00000000c001', employeeId: E(1), displayName: 'Amina Démo', excludedReason: null, typed: {},
    inputs: { pay_basis: 'mois' },
    source: { profile: { terms: { pay_basis: 'mois', amount_centimes: o.amount ?? 650_000, time_source: 'manual' }, facts: { dependents: 2, pay_method: 'virement' } }, time: { kind: 'manual' } },
    warnings: o.warnings ?? [],
    lines: [
      line('base', 'gain', 1, { gainCentimes: o.amount ?? 650_000 }),
      line('cnss', 'deduction', 2, { baseCentimes: 600_000, rateBp: 448, deductionCentimes: 26_880 }),
      line('amo', 'deduction', 3, { baseCentimes: 650_000, rateBp: 226, deductionCentimes: 14_690 }),
      line('ir', 'deduction', 4, { baseCentimes: 380_930, deductionCentimes: 0 }),
      line('cnss_employer', 'employer', 5, { baseCentimes: 600_000, rateBp: 898, employerCentimes: 53_880 }),
    ],
    totals: { gross_centimes: o.amount ?? 650_000, net_taxable_centimes: 380_930, net_centimes: 608_430, net_to_pay_centimes: o.net ?? 608_430, employer_total_centimes: 132_595, days_declared: 26 },
    choices: {}, computedAt: '2026-11-28T09:00:00.000Z', filledAt: null,
  };
}

function brahim(computed = true): Person {
  return {
    id: '00000000-0000-4000-8000-00000000c002', employeeId: E(2), displayName: 'Brahim Démo', excludedReason: null, typed: {},
    inputs: computed ? { pay_basis: 'jour' } : null,
    source: computed ? { profile: { terms: { pay_basis: 'jour', amount_centimes: 15_000, time_source: 'attendance' }, facts: null }, time: { kind: 'attendance', rows: 23, full_days: 21, half_days: 2, overtime_minutes: 480 } } : null,
    warnings: computed ? [{ code: 'no_cnss_number', blocking: true }] : [],
    lines: computed ? [line('days', 'gain', 1, { quantity: 22, unit: 'day', baseCentimes: 15_000, gainCentimes: 330_000 })] : [],
    totals: computed ? { gross_centimes: 351_000, net_to_pay_centimes: 320_000, employer_total_centimes: 70_000 } : null,
    choices: null, computedAt: computed ? '2026-11-28T09:00:00.000Z' : null, filledAt: null,
  };
}

function chaimae(): Person {
  return {
    id: '00000000-0000-4000-8000-00000000c003', employeeId: E(3), displayName: 'Chaimae Démo', excludedReason: 'no_pay_terms', typed: {},
    inputs: null, source: null, warnings: [{ code: 'excluded_has_time', blocking: true, detail: { attendance_days: 4.5, timesheet_lines: 0 } }],
    lines: [], totals: null, choices: null, computedAt: '2026-11-28T09:00:00.000Z', filledAt: null,
  };
}

function run(o: Partial<Run> = {}): Run {
  return {
    id: RUN, year: 2026, month: 11, kind: 'principal', status: 'brouillon', preparedBy: USER, computedBy: USER, computedAt: '2026-11-28T09:00:00.000Z',
    checkedBy: null, checkedAt: null, selfChecked: false, staleAt: null, staleReason: null, fresh: true, legal: [],
    warnings: [
      { code: 'rate_unverified', blocking: true, detail: ['payroll.cnss', 'payroll.ir'] },
      { code: 'people_blocked', blocking: true, detail: 1 },
      { code: 'excluded_has_time', blocking: true, detail: 1 },
    ],
    people: [amina(), brahim(), chaimae()],
    ...o,
  };
}

const prevRun = (): Run => ({ ...run({ id: PREV, month: 10, status: 'valide', warnings: [] }), people: [amina({ amount: 600_000, net: 560_000 })] });

const ROWS: Row[] = [
  { id: RUN, year: 2026, month: 11, kind: 'principal', status: 'brouillon', computedAt: '2026-11-28T09:00:00.000Z', checkedAt: null, stale: false, people: 3, included: 2, grossCentimes: 1_001_000, netToPayCentimes: 928_430, employerTotalCentimes: 202_595 },
  { id: PREV, year: 2026, month: 10, kind: 'principal', status: 'valide', computedAt: '2026-10-28T09:00:00.000Z', checkedAt: '2026-10-29T09:00:00.000Z', stale: false, people: 1, included: 1, grossCentimes: 600_000, netToPayCentimes: 560_000, employerTotalCentimes: 120_000 },
];

const RUBRICS: OpOutput<typeof payrollRubricsList> = [
  ['base', 'Salaire de base', 'الأجر الأساسي', 'gain', true], ['days', 'Jours travaillés', 'أيام العمل', 'gain', true],
  ['prime_imposable', 'Prime imposable', 'منحة خاضعة للضريبة', 'gain', true], ['cnss', 'Cotisation CNSS', 'اشتراك الضمان الاجتماعي', 'deduction', true],
  ['amo', 'Cotisation AMO', 'اشتراك التأمين الإجباري عن المرض', 'deduction', true], ['ir', 'Impôt sur le revenu (IR)', 'الضريبة على الدخل', 'deduction', true],
  ['cnss_employer', 'CNSS part patronale', 'حصة المشغل في الضمان الاجتماعي', 'employer', true],
].map(([code, labelFr, labelAr, kind, system], i) => ({
  id: `00000000-0000-4000-8000-0000000d00${String(i).padStart(2, '0')}`, code: code as string, labelFr: labelFr as string, labelAr: labelAr as string,
  kind: kind as 'gain', inCnssBase: true, inIrBase: true, inSeniorityBase: false, ledgerKey: null, system: system as boolean, active: true,
}));
// 0974: the seeded behaviours (an exempt allowance, inactive until its legal ceilings are loaded; the health insurance
// share; the expense refund).
RUBRICS.push(
  { id: '00000000-0000-4000-8000-0000000d0101', code: 'indemnite_transport', labelFr: 'Indemnité de transport', labelAr: 'تعويض عن التنقل', kind: 'gain', inCnssBase: false,
    inIrBase: false, inSeniorityBase: false, ledgerKey: 'payroll_allowances', system: true, active: false, behaviour: 'exempt_allowance', exemptCode: 'transport' },
  { id: '00000000-0000-4000-8000-0000000d0102', code: 'assurance_sante', labelFr: 'Assurance maladie, part salariale', labelAr: 'التأمين الصحي، حصة الأجير', kind: 'deduction',
    inCnssBase: false, inIrBase: false, inSeniorityBase: false, ledgerKey: 'payroll_insurance', system: true, active: true, behaviour: 'health_insurance', exemptCode: null },
  // 1175: the rounding of the net to pay ("Arrondies"), a system gain after the net.
  { id: '00000000-0000-4000-8000-0000000d0104', code: 'arrondi_net', labelFr: 'Arrondies', labelAr: 'فرق التقريب', kind: 'gain', inCnssBase: false,
    inIrBase: false, inSeniorityBase: false, ledgerKey: 'payroll_wages', system: true, active: true, behaviour: null, exemptCode: null },
  { id: '00000000-0000-4000-8000-0000000d0103', code: 'remboursement_frais', labelFr: 'Remboursement de frais justifiés', labelAr: 'استرجاع مصاريف مثبتة', kind: 'refund',
    inCnssBase: false, inIrBase: false, inSeniorityBase: false, ledgerKey: 'payroll_allowances', system: true, active: true, behaviour: null, exemptCode: null },
);

type SettingsRow = OpOutput<typeof payrollSettingsList>[number];
const SETTINGS: SettingsRow[] = [{
  id: '00000000-0000-4000-8000-00000000e501', validFrom: '2026-01-01', monthlyHours: '191.00', hoursPerDay: null, absenceDivisorDays: 26, irRounding: 'centime',
  amoSolidarityOnly: false, cimrEmployeeBp: 600, cimrEmployerBp: 780, workAccidentBp: null, salaryBankAccountId: null, cnssHoursRounding: null,
  updatedAt: '2026-01-02T09:00:00.000Z', cimrProduct: 'al_kamil', simtEmitterCode: null,
}];

// W4-3: E(4) a day worker on timesheets (daily presence), E(5) monthly staff who joined during the month.
const profile = (employeeId: string): OpOutput<typeof payrollEmployeeProfile> => ({
  terms: employeeId === E(3) ? [] : [{ id: '00000000-0000-4000-8000-00000000f001', validFrom: '2026-01-01', payBasis: employeeId === E(2) || employeeId === E(4) ? 'jour' : 'mois',
    amountCentimes: employeeId === E(2) || employeeId === E(4) ? 15_000 : 650_000,
    timeSource: employeeId === E(2) ? 'attendance' : employeeId === E(4) ? 'timesheets' : 'manual', seniorityStart: null, cimrMember: false, contractKind: 'cdi',
    payProfile: 'salarie', cnssSubject: true }],
  facts: [{ id: '00000000-0000-4000-8000-00000000f002', validFrom: '2026-01-01', dependents: 2, maritalStatus: null, address: null, payMethod: 'virement', ribLast4: '1234',
    ribChangedAt: employeeId === E(1) ? '2026-11-05T10:00:00.000Z' : null }],
});

/** What the fake server refused that the real one would refuse too: a body off the contract, or a misfit fill. */
const drift: string[] = [];

type Typed = OpInput<typeof payrollRunFill>['typed'];
/** The database's rule (0957 app._payroll_typed_misfits) over the invented pay terms of profile(). */
function misfits(employeeId: string, t: Typed): string[] {
  const terms = profile(employeeId).terms[0];
  if (!terms) return Object.keys(t).filter((k) => !['cnssMissingAck', 'excludedTimeAck', 'partialMonthAck'].includes(k));
  const src = t.timeSourceOverride ?? terms.timeSource;
  const basis = terms.payBasis;
  const out: string[] = [];
  if ((t.fullDays !== undefined || t.halfDays !== undefined) && !(src === 'manual' && basis === 'jour')) out.push('full_days');
  if (t.workedMinutes !== undefined && !(src === 'manual' && basis === 'heure')) out.push('worked_minutes');
  if (t.daysDeclared !== undefined && src !== 'manual') out.push('days_declared');
  if (t.absenceDays !== undefined && basis !== 'mois') out.push('absence_days');
  if (src === 'attendance' && t.overtimeMinutes?.day !== undefined) out.push('overtime_minutes.day');
  // W4-3 (1020): daily presence only for a day worker on timesheets, never with a typed day bucket.
  if (t.timeMode !== undefined && !(src === 'timesheets' && basis === 'jour')) out.push('time_mode');
  else if (t.timeMode !== undefined && t.overtimeMinutes?.day !== undefined) out.push('overtime_minutes.day');
  return out;
}

/** Every payroll op of the fake server first reads the body with the contract's input schema (and run_fill the misfit rule). */
function strict(e: FixtureEntry): FixtureEntry {
  if (!e.op.name.startsWith('payroll.')) return e;
  return {
    op: e.op,
    answer: (input) => {
      const parsed = e.op.input.safeParse(input);
      if (!parsed.success) {
        drift.push(`${e.op.name}: ${parsed.error.message}`);
        return { status: 400, body: { code: 'invalid_input' } };
      }
      if (e.op.name === payrollRunFill.name) {
        const fill = parsed.data as OpInput<typeof payrollRunFill>;
        const m = misfits(fill.employeeId, fill.typed);
        if (m.length > 0) {
          drift.push(`${e.op.name}: misfit ${m.join(', ')}`);
          return { status: 400, body: { code: 'payroll_input_invalid' } };
        }
      }
      return e.answer(input);
    },
  };
}

type Routes = Record<string, Answer | Answer[] | ((body: unknown) => Answer)>;

const BANK_ID = '00000000-0000-4000-8000-00000000ba01';
const CASH_ID = '00000000-0000-4000-8000-00000000ca01';

const SOURCES: OpOutput<typeof payrollPaymentSources> = {
  bankAccounts: [{ id: BANK_ID, label: 'Compte Principal', bankName: 'BMCE', ribLast4: '1296', isDefault: true }],
  cashRegisters: [{ id: CASH_ID, name: 'Caisse Siège' }],
  defaultBankAccountId: BANK_ID,
  today: '2026-11-30',
};

const PAYMENTS_EMPTY: OpOutput<typeof payrollRunPaymentsList> = {
  runId: RUN,
  number: 'PAIE-2026-0001',
  status: 'valide',
  totals: {
    wages: { dueCentimes: 608_430, paidCentimes: 0, remainingCentimes: 608_430 },
    cnss: { dueCentimes: 95_450, paidCentimes: 0, remainingCentimes: 95_450 },
    ir: { dueCentimes: 12_000, paidCentimes: 0, remainingCentimes: 12_000 },
    cimr: { dueCentimes: 0, paidCentimes: 0, remainingCentimes: 0 },
  },
  payments: [],
  cancelled: [],
};

function renderAt(path: string, o: { permissions?: string[]; first?: FixtureEntry[]; get?: (id: string) => Run; routes?: Routes } = {}) {
  const get = o.get ?? ((id: string) => (id === PREV ? prevRun() : run()));
  const transport = fixtureTransport([
    ...(o.first ?? []).map(strict),
    fixture(mePermissions, o.permissions ?? OWNER),
    strict(fixture(payrollRunsList, ROWS)),
    strict(fixture(payrollRunGet, (i) => get(i.runId))),
    strict(fixture(payrollRubricsList, RUBRICS)),
    strict(fixture(payrollEmployeeProfile, (i) => profile(i.employeeId))),
    strict(fixture(payrollRunOpen, { id: NEW_RUN })),
    strict(fixture(payrollRunFill, { id: '00000000-0000-4000-8000-00000000c009' })),
    strict(fixture(payrollRunCompute, { included: 2, excluded: 1, blocking: 1 })),
    strict(fixture(payrollRunCheck, { id: RUN })),
    strict(fixture(payrollRunCancel, { id: RUN })),
    strict(fixture(payrollSettingsList, SETTINGS)),
    strict(fixture(payrollSettingsSet, { id: '00000000-0000-4000-8000-00000000e502' })),
    strict(fixture(payrollPaymentSources, SOURCES)),
    strict(fixture(payrollAdvancesList, [])),
    strict(fixture(payrollAdvanceGive, { id: '00000000-0000-4000-8000-00000000ad01' })),
    strict(fixture(payrollRunPaymentsList, PAYMENTS_EMPTY)),
    strict(fixture(payrollRunPay, { id: '00000000-0000-4000-8000-00000000fa01' })),
    strict(fixture(payrollTransferBatchesList, [])),
    ...companyServer({ isOwner: true }),
  ], { 'GET /v1/web/session': { status: 200, body: { state: 'signed_in', displayName: 'Samir Démo' } }, ...o.routes });
  const router = createMemoryRouter(appRoutes(), { initialEntries: [path] });
  render(
    <SessionGate transport={transport} queryClient={createQueryClient()}>
      <ShellConfigProvider>
        <RouterProvider router={router} />
      </ShellConfigProvider>
    </SessionGate>,
  );
  const calls = (name: string) => transport.calls.filter((c) => c.name === name);
  const payrollCalls = () => transport.calls.map((c) => c.name).filter((n) => n.startsWith('payroll.') || n.startsWith('payslips.') || n.startsWith('pay_runs.'));
  return { router, user: userEvent.setup(), calls, payrollCalls };
}

const LIST = '/a/paie/mois';
const at = (step: string, extra = '') => `${LIST}?run=${RUN}&step=${step}${extra}`;
const T = { timeout: 10_000 };

afterEach(async () => {
  cleanup();
  await setLanguage('fr');
  const seen = drift.splice(0);
  expect(seen, 'the screens sent a body the contract or the database refuses').toEqual([]);
});

describe('Paie by right', () => {
  it('no payroll.view (RH without it, admin with wages.*): no tile; with it, the tile', () => {
    expect(visibleApps([PAIE], new Set(['employees.view', 'employees.edit', 'wages.view', 'wages.edit']))).toEqual([]);
    expect(visibleApps([PAIE], new Set(VIEW)).map((a) => a.id)).toEqual(['paie']);
  });
});

describe('the fake server and the cache', () => {
  it("refuses what the database would: a typed day count under Pointage, a day bucket under Pointage, a person without terms typing time", () => {
    expect(misfits(E(2), { fullDays: 3 })).toEqual(['full_days']);
    expect(misfits(E(2), { overtimeMinutes: { day: 60 } })).toEqual(['overtime_minutes.day']);
    expect(misfits(E(2), { timeSourceOverride: 'manual', overrideReason: 'r', fullDays: 3, overtimeMinutes: { day: 60 } })).toEqual([]);
    expect(misfits(E(1), { absenceDays: 1, daysDeclared: 20 })).toEqual([]);
    expect(misfits(E(3), { excludedTimeAck: true })).toEqual([]);
    expect(misfits(E(3), { paidLeaveDays: 1 })).toEqual(['paidLeaveDays']);
    expect(payrollRunFill.input.safeParse({ clientEventId: RUN, runId: RUN, employeeId: E(1), typed: { fullDays: 1.5 } }).success).toBe(false);
  });

  it('a payroll write reads again only the payroll queries', async () => {
    const qc = createQueryClient();
    qc.setQueryData(['payroll.run_get', { runId: RUN }], {});
    qc.setQueryData(['payroll.employee_profile', { employeeId: E(1) }], {});
    qc.setQueryData(['orders.list', {}], []);
    await invalidatePayroll(qc);
    expect(qc.getQueryState(['payroll.run_get', { runId: RUN }])?.isInvalidated).toBe(true);
    expect(qc.getQueryState(['payroll.employee_profile', { employeeId: E(1) }])?.isInvalidated).toBe(true);
    expect(qc.getQueryState(['orders.list', {}])?.isInvalidated).toBe(false);
  });
});

describe('Paie screens', { timeout: 60_000 }, () => {
  it('the month list: stored totals, status, nothing to open without payroll.prepare', async () => {
    const { calls } = renderAt(LIST, { permissions: VIEW });
    const list = await screen.findByRole('list', { name: 'Paies' }, T);
    const cards = within(list).getAllByRole('link');
    expect(cards).toHaveLength(2);
    expect(within(cards[0]!).getByText(/novembre 2026/i)).toBeInTheDocument();
    expect(within(cards[0]!).getByText('Brouillon')).toBeInTheDocument();
    expect(within(cards[0]!).getByText(/9\s?284,30/)).toBeInTheDocument();
    expect(within(cards[1]!).getByText('Validée')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Ouvrir un mois' })).toBeNull();
    expect(calls('payroll.run_open')).toHaveLength(0);
  });

  it('opens the month after the latest run, then shows it; a month that exists is said in words', async () => {
    const { user, calls } = renderAt(LIST, { get: (id) => (id === NEW_RUN ? run({ id: NEW_RUN, month: 12, computedAt: null, warnings: [{ code: 'not_computed', blocking: true }], people: [brahim(false)] }) : run()) });
    await user.click(await screen.findByRole('button', { name: 'Ouvrir un mois' }, T));
    expect(screen.getByLabelText('Mois')).toHaveValue('12');
    expect(screen.getByLabelText('Année')).toHaveValue('2026');
    await user.click(screen.getByRole('button', { name: 'Ouvrir' }));
    await waitFor(() => expect(calls('payroll.run_open')).toHaveLength(1));
    expect(calls('payroll.run_open')[0]!.input).toMatchObject({ year: 2026, month: 12 });
    expect(await screen.findByRole('heading', { name: /Paie de décembre 2026/i }, T)).toBeInTheDocument();
    expect(screen.getByText(/^Lancez un premier calcul, puis complétez ce que Mosaid ne peut pas savoir\./)).toBeVisible();
    // 2026-12-18: what Mosaid reads moved behind the "i"
    expect(screen.getByText(/Mosaid lit le pointage/)).not.toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Information : Personnes payées ce mois' }));
    expect(screen.getByText(/Mosaid lit le pointage/)).toBeVisible();
    expect(screen.getByRole('button', { name: 'Lire le temps et calculer' })).toBeInTheDocument();
  });

  it('« Ouvrir un mois » cannot be pressed while the list has not loaded (it used to do nothing)', async () => {
    renderAt(LIST, { first: [{ op: payrollRunsList, answer: () => ({ status: 404, body: { code: 'not_found' } }) }] });
    await screen.findByRole('button', { name: 'Réessayer' }, T);
    expect(screen.getByRole('button', { name: 'Ouvrir un mois' })).toBeDisabled();
  });

  it('run_exists in plain words, with a way to the existing run', async () => {
    const { user } = renderAt(LIST, { first: [failure(payrollRunOpen, 409, 'run_exists')] });
    await user.click(await screen.findByRole('button', { name: 'Ouvrir un mois' }, T));
    await user.selectOptions(screen.getByLabelText('Mois'), '11');
    expect(screen.getByRole('button', { name: 'Voir la paie de ce mois' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Ouvrir' }));
    expect(await screen.findByText('Une paie existe déjà pour ce mois. Ouvrez-la depuis la liste.')).toBeInTheDocument();
  });

  it('step 1: what Pointage read; a day worker switched to typed time needs a reason, then days and overtime by premium go', async () => {
    const { user, calls } = renderAt(at('saisie'));
    const people = await screen.findByRole('list', { name: 'Personnes payées ce mois' }, T);
    const row = within(people).getByText('Brahim Démo').closest('li') as HTMLElement;
    expect(within(row).getByText('Pointage validé : 21 jours et 2 demi-journées. Heures sup. pointées : 8 h.')).toBeInTheDocument();
    expect(within(row).getByText('1 point bloquant')).toBeInTheDocument();
    await user.click(within(row).getByRole('button', { name: 'Saisir le mois de Brahim Démo' }));
    const dialog = await screen.findByRole('dialog', {}, T);
    // Pointage: the day bucket is the roll-call remainder, no day count typed
    expect(await within(dialog).findByLabelText('Nuit (+50 %)', {}, T)).toBeInTheDocument();
    expect(within(dialog).queryByLabelText('Jour (+25 %)')).toBeNull();
    expect(within(dialog).queryByLabelText('Jours complets')).toBeNull();
    expect(within(dialog).getByText(/n'a pas encore de n° CNSS/)).toBeInTheDocument();
    await user.click(within(dialog).getByLabelText('Saisir le temps à la main pour ce mois'));
    await user.type(within(dialog).getByLabelText('Jours complets'), '20');
    await user.type(within(dialog).getByLabelText('Demi-journées'), '2');
    await user.type(within(dialog).getByLabelText('Nuit (+50 %)'), '2:30');
    await user.click(within(dialog).getByRole('button', { name: 'Enregistrer' }));
    expect(within(dialog).getByRole('alert')).toHaveTextContent('Indiquez pourquoi le temps est saisi à la main.');
    expect(calls('payroll.run_fill')).toHaveLength(0);
    await user.type(within(dialog).getByLabelText('Pourquoi ?'), 'Feuille perdue');
    await user.click(within(dialog).getByLabelText(/n'a pas encore de n° CNSS/));
    await user.click(within(dialog).getByRole('button', { name: 'Enregistrer' }));
    await waitFor(() => expect(calls('payroll.run_fill')).toHaveLength(1));
    expect(calls('payroll.run_fill')[0]!.input).toMatchObject({
      runId: RUN, employeeId: E(2),
      typed: { timeSourceOverride: 'manual', overrideReason: 'Feuille perdue', fullDays: 20, halfDays: 2, overtimeMinutes: { night: 150 }, cnssMissingAck: true },
    });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('a fill refused by the server is said in words (payroll_input_invalid)', async () => {
    const { user } = renderAt(at('saisie'), { first: [failure(payrollRunFill, 400, 'payroll_input_invalid')] });
    const people = await screen.findByRole('list', { name: 'Personnes payées ce mois' }, T);
    await user.click(within(people).getByRole('button', { name: 'Saisir le mois de Amina Démo' }));
    const dialog = await screen.findByRole('dialog', {}, T);
    await user.type(await within(dialog).findByLabelText("Jours d'absence non payée", {}, T), '1,5');
    await user.click(within(dialog).getByRole('button', { name: 'Enregistrer' }));
    expect(await within(dialog).findByText(/ne correspond pas à la façon dont cette personne est payée/)).toBeInTheDocument();
  });

  it('someone left out who worked: RH confirms it, the acknowledgement alone is sent', async () => {
    const { user, calls } = renderAt(at('saisie'));
    expect(await screen.findByText('A travaillé ce mois (4,5 jours pointés, 0 ligne de feuilles de temps).', {}, T)).toBeInTheDocument();
    expect(screen.getByText('Pas de conditions de paie')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Je sais, continuer' }));
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Confirmer' }));
    await waitFor(() => expect(calls('payroll.run_fill')).toHaveLength(1));
    expect(calls('payroll.run_fill')[0]!.input).toMatchObject({ employeeId: E(3), typed: { excludedTimeAck: true } });
  });

  it('step 2: stored totals and each net to pay; Recalculer; parameter_missing in words', async () => {
    const { user, calls } = renderAt(at('calcul'), { first: [failure(payrollRunCompute, 409, 'parameter_missing')] });
    const totals = await screen.findByRole('region', { name: 'Totaux du mois' }, T);
    expect(within(totals).getByText(/9\s?284,30/)).toBeInTheDocument();
    const people = screen.getByRole('list', { name: 'Net à payer par personne' });
    expect(within(people).getByText(/6\s?084,30/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Recalculer' }));
    expect(await screen.findByText(/Les taux légaux de ce mois ne sont pas encore chargés dans Mosaid/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Recalculer' }));
    await waitFor(() => expect(calls('payroll.run_compute')).toHaveLength(2));
    expect(await screen.findByText('2 personnes calculées, 1 hors paie, 1 avec un point bloquant.')).toBeInTheDocument();
  });

  it('step 3: unsigned rates and blocking points stop the check, said plainly; the changes since last month', async () => {
    const { calls } = renderAt(at('controle'));
    expect(await screen.findByText('Taux non validés par le comptable', {}, T)).toBeInTheDocument();
    expect(screen.getByText('Cotisations CNSS')).toBeVisible();
    expect(screen.getByText('Impôt sur le revenu')).toBeVisible();
    expect(screen.queryByText(/payroll\./)).toBeNull();
    expect(screen.getByRole('link', { name: 'Ouvrir le calcul de ce mois' })).toHaveAttribute('href', at('calcul'));
    expect(screen.getByRole('button', { name: 'Marquer comme vérifiée' })).toBeDisabled();
    expect(screen.getByText('Impossible tant qu\'il reste un point bloquant (voir plus haut).')).toBeInTheDocument();
    const changes = await screen.findByRole('region', { name: 'Changements depuis le mois dernier' });
    await within(changes).findByText('Comparé à octobre 2026 :', {}, T);
    expect(within(changes).getAllByText('Nouveau ce mois')).toHaveLength(1);
    expect(within(changes).getByText('Salaire ou taux changé')).toBeInTheDocument();
    expect(within(changes).getByText(/6\s?000,00/)).toBeInTheDocument();
    expect(calls('payroll.run_check')).toHaveLength(0);
  });

  it('says at the check, by name, who has no day nor hour this month; the run can still be approved', async () => {
    const none = { ...amina(), warnings: [{ code: 'no_time_counted', blocking: false }] };
    renderAt(at('controle'), { get: (id) => (id === PREV ? prevRun() : run({ warnings: [], people: [none] })) });
    const points = within(await screen.findByRole('region', { name: 'Points à régler' }, T));
    expect(points.getByRole('link', { name: none.displayName })).toBeInTheDocument();
    expect(points.getByText(/Aucun jour ni heure ce mois/)).toBeInTheDocument();
    expect(points.queryByText('Bloquant')).toBeNull();
    expect(screen.getByRole('button', { name: 'Marquer comme vérifiée' })).toBeEnabled();
  });

  it('open on the decision of the owner: the page shows no note about the rates, and never says an accountant checked them', async () => {
    renderAt(at('controle'), { get: (id) => (id === PREV ? prevRun() : run({ warnings: [] })) });
    expect(await screen.findByText('Aucun point bloquant.', {}, T)).toBeInTheDocument();
    expect(screen.queryByText(/expert-comptable|par le comptable/)).toBeNull();
  });

  it('combines all blocked rules, names the resolver and offers a draft with no employee data or technical keys', async () => {
    const blocked = () => run({ warnings: [
      { code: 'rate_unverified', blocking: true, detail: ['payroll.seniority', 'payroll.overtime'] },
      { code: 'rate_unverified', blocking: true, detail: ['payroll.cimr_deduction', 'payroll.cnss_hourly_days', 'payroll.future', 'payroll.overtime'] },
    ] });
    const { calls } = renderAt(at('controle'), { permissions: VIEW, get: blocked });
    const panel = within(await screen.findByRole('status', { name: 'Taux non validés par le comptable' }, T));
    expect(panel.getByText(/comptable de l’équipe Mosaid/)).toBeVisible();
    const labels = ['Prime d’ancienneté', 'Majoration des heures supplémentaires', 'Déduction des cotisations CIMR', 'Conversion des heures en jours déclarés à la CNSS', 'Autre règle de paie à valider'];
    expect(panel.getAllByRole('listitem').map((li) => li.textContent)).toEqual(labels);
    const link = new URL(panel.getByRole('link', { name: /Préparer une demande/ }).getAttribute('href')!);
    expect(link.protocol).toBe('mailto:');
    expect(link.searchParams.get('body')).toBe('Bonjour, pouvez-vous vérifier ces règles de paie pour novembre 2026 ?\n' + labels.join('\n'));
    expect(screen.queryByText(/payroll\./)).toBeNull();
    expect(panel.queryByRole('link', { name: /Ouvrir le calcul/ })).toBeNull();
    expect(calls('payroll.run_check')).toHaveLength(0);
  });

  it('step 3 on a clean run: the check goes; refused as stale it says to recompute', async () => {
    const clean = () => run({ warnings: [], people: [amina()] });
    const { user, calls } = renderAt(at('controle'), { get: (id) => (id === PREV ? prevRun() : clean()), first: [failure(payrollRunCheck, 409, 'stale')] });
    const check = await screen.findByRole('button', { name: 'Marquer comme vérifiée' }, T);
    expect(check).toBeEnabled();
    await user.click(check);
    expect(await screen.findByText(/Des données ont changé depuis le calcul/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Marquer comme vérifiée' }));
    await waitFor(() => expect(calls('payroll.run_check')).toHaveLength(2));
    expect(calls('payroll.run_check')[1]!.input).toMatchObject({ runId: RUN });
  });

  const checkedRun = () => run({ status: 'verifie', checkedAt: '2026-11-29T10:00:00.000Z', warnings: [], people: [amina()] });
  const postedRun = () => run({ status: 'valide', checkedAt: '2026-11-29T10:00:00.000Z', postedAt: '2026-11-30T10:00:00.000Z', number: 'PAIE-2026-0011', warnings: [], people: [amina()] });

  it('a checked run: "Valider la paie" is enabled for payroll.post; the dialog says month, head count and the database net', async () => {
    const { user, calls, payrollCalls } = renderAt(at('controle'), { get: (id) => (id === PREV ? prevRun() : checkedRun()) });
    const post = await screen.findByRole('button', { name: 'Valider la paie' }, T);
    expect(post).toBeEnabled();
    expect(screen.queryByRole('button', { name: 'Annuler ce brouillon' })).toBeNull();
    await user.click(post);
    const dlg = await screen.findByRole('dialog', { name: 'Valider la paie de novembre 2026 ?' });
    expect(within(dlg).getByText(/2 personnes seront payées/)).toBeInTheDocument();
    expect(within(dlg).getByText(/9\s?284,30/)).toBeInTheDocument();
    await user.click(within(dlg).getByRole('button', { name: 'Pas maintenant' }));
    expect(calls('payroll.run_post')).toHaveLength(0);
    for (const name of payrollCalls()) expect(PAYROLL_OPS.has(name), name).toBe(true);
  });

  it('a checked run: no payroll.post means no "Valider la paie" button, only the reason', async () => {
    renderAt(at('controle'), { permissions: RH, get: (id) => (id === PREV ? prevRun() : checkedRun()) });
    expect(await screen.findByText('Réservé au droit « Valider la paie » (en général le gérant).', {}, T)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Valider la paie' })).toBeNull();
  });

  it('a draft run has no "Valider la paie" button', async () => {
    renderAt(at('controle'));
    await screen.findByText('Vérification', {}, T);
    expect(screen.queryByRole('button', { name: 'Valider la paie' })).toBeNull();
  });

  it('posts once with a double tap (one event id), then shows the posted state, the payslips and the next step', async () => {
    let done = false;
    const { user, calls } = renderAt(at('controle'), {
      get: (id) => (id === PREV ? prevRun() : done ? postedRun() : checkedRun()),
      first: [fixture(payrollRunPost, () => ((done = true), { id: RUN })), fixture(payrollPayslipsList, SLIPS)],
    });
    await user.click(await screen.findByRole('button', { name: 'Valider la paie' }, T));
    const dlg = await screen.findByRole('dialog', { name: 'Valider la paie de novembre 2026 ?' });
    await user.dblClick(within(dlg).getByRole('button', { name: 'Valider la paie' }));
    expect(await screen.findByText('Paie validée.', {}, T)).toBeInTheDocument();
    expect(calls('payroll.run_post')).toHaveLength(1);
    expect(calls('payroll.run_post')[0]!.input).toMatchObject({ runId: RUN, clientEventId: expect.stringMatching(/^[0-9a-f-]{36}$/) });
    expect(screen.getByText(/Étape suivante : payez les salaires/)).toBeInTheDocument();
    expect(await screen.findAllByRole('button', { name: 'Bulletin de paie (PDF)' }, T)).toHaveLength(2);
    expect(screen.queryByRole('dialog', { name: 'Valider la paie de novembre 2026 ?' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Valider la paie' })).toBeNull();
  });

  it('the PIN is asked by the shared dialog and the same post is sent again; cancelling it says the PIN is needed', async () => {
    const { user, calls } = renderAt(at('controle'), {
      get: (id) => (id === PREV ? prevRun() : checkedRun()),
      first: [failure(payrollRunPost, 401, 'pin_required'), failure(payrollRunPost, 401, 'pin_required')],
    });
    await user.click(await screen.findByRole('button', { name: 'Valider la paie' }, T));
    const dlg = await screen.findByRole('dialog', { name: 'Valider la paie de novembre 2026 ?' });
    await user.click(within(dlg).getByRole('button', { name: 'Valider la paie' }));
    const pin = await screen.findByRole('dialog', { name: 'Confirmez avec votre code PIN' });
    await user.click(within(pin).getByRole('button', { name: 'Annuler' }));
    expect(await within(dlg).findByText('Votre code PIN est demandé. Recommencez et saisissez-le.')).toBeInTheDocument();
    expect(calls('payroll.run_post')).toHaveLength(1);
    expect(screen.getByRole('dialog', { name: 'Valider la paie de novembre 2026 ?' })).toBeInTheDocument();
  });

  it('PIN accepted: the same post is sent again with the same event id; a close and reopen after a lost answer keeps the id', async () => {
    let done = false;
    const { user, calls } = renderAt(at('controle'), {
      get: (id) => (id === PREV ? prevRun() : done ? postedRun() : checkedRun()),
      first: [failure(payrollRunPost, 401, 'pin_required'), fixture(payrollRunPost, () => ((done = true), { id: RUN })), fixture(payrollPayslipsList, SLIPS)],
      routes: { 'POST /v1/auth/step-up': { status: 200, body: { ok: true } } },
    });
    await user.click(await screen.findByRole('button', { name: 'Valider la paie' }, T));
    const dlg = await screen.findByRole('dialog', { name: 'Valider la paie de novembre 2026 ?' });
    await user.click(within(dlg).getByRole('button', { name: 'Valider la paie' }));
    const pin = await screen.findByRole('dialog', { name: 'Confirmez avec votre code PIN' });
    await user.type(within(pin).getByLabelText(/^Code PIN/), '483920');
    await user.click(within(pin).getByRole('button', { name: 'Valider' }));
    expect(await screen.findByText('Paie validée.', {}, T)).toBeInTheDocument();
    const posts = calls('payroll.run_post');
    expect(posts.length).toBe(2);
    expect((posts[1]!.input as { clientEventId: string }).clientEventId).toBe((posts[0]!.input as { clientEventId: string }).clientEventId);
  });

  it('closing and reopening the dialog after a refusal sends the same event id', async () => {
    const { user, calls } = renderAt(at('controle'), { get: (id) => (id === PREV ? prevRun() : checkedRun()), first: [failure(payrollRunPost, 500, 'internal'), failure(payrollRunPost, 500, 'internal')] });
    const title = 'Valider la paie de novembre 2026 ?';
    for (let i = 0; i < 2; i++) {
      await user.click(await screen.findByRole('button', { name: 'Valider la paie' }, T));
      const dlg = await screen.findByRole('dialog', { name: title });
      await user.click(within(dlg).getByRole('button', { name: 'Valider la paie' }));
      await within(dlg).findByRole('alert', {}, T);
      await user.click(within(dlg).getByRole('button', { name: 'Pas maintenant' }));
    }
    const ids = calls('payroll.run_post').map((c) => (c.input as { clientEventId: string }).clientEventId);
    expect(ids).toHaveLength(2);
    expect(ids[1]).toBe(ids[0]);
  });

  it.each([
    ['stale', 409, /Des données ont changé depuis le calcul/],
    ['invalid_transition', 409, /Cette paie n'est pas vérifiée/],
    ['rate_unverified', 409, /Taux non validés par le comptable/],
    ['rule_missing', 409, /Un compte comptable de la paie manque/],
    ['forbidden_role', 403, /Vous n'avez pas le droit de faire cela dans la paie/],
  ] as const)('posting refused (%s) is said in words, in the dialog', async (code, status, text) => {
    const { user } = renderAt(at('controle'), { get: (id) => (id === PREV ? prevRun() : checkedRun()), first: [failure(payrollRunPost, status, code)] });
    await user.click(await screen.findByRole('button', { name: 'Valider la paie' }, T));
    const dlg = await screen.findByRole('dialog', { name: 'Valider la paie de novembre 2026 ?' });
    await user.click(within(dlg).getByRole('button', { name: 'Valider la paie' }));
    expect(await within(dlg).findByRole('alert', {}, T)).toHaveTextContent(text);
  });

  it("a person's card: stored lines with the company's rubric names, net to pay, employer share, changes and the RIB flag", async () => {
    renderAt(at('calcul', `&p=${E(1)}`));
    expect(await screen.findByRole('heading', { name: 'Amina Démo' }, T)).toBeInTheDocument();
    const gains = await screen.findByRole('region', { name: 'Gains' });
    expect(await within(gains).findByText('Salaire de base', {}, T)).toBeInTheDocument();
    const deductions = screen.getByRole('region', { name: 'Retenues' });
    expect(within(deductions).getByText('Cotisation CNSS')).toBeInTheDocument();
    expect(within(deductions).getByText(/4,48\s%\s×\s6\s?000,00/)).toBeInTheDocument();
    expect(within(deductions).getByText(/268,80/)).toBeInTheDocument();
    expect(screen.getAllByText(/6\s?084,30/).length).toBeGreaterThan(0);
    expect(within(screen.getByRole('region', { name: 'Charges patronales' })).getByText(/1\s?325,95/)).toBeInTheDocument();
    const changes = screen.getByRole('region', { name: 'Changements depuis le mois dernier' });
    expect(await within(changes).findByText('Net à payer', {}, T)).toBeInTheDocument();
    expect(await within(changes).findByText('RIB changé depuis la dernière paie', {}, T)).toBeInTheDocument();
  });

  it('a person card: Arrondies is shown after the net, never among the gains (1175)', async () => {
    const a = amina();
    const rounded: Person = { ...a, lines: [...a.lines, line('arrondi_net', 'gain', 6, { gainCentimes: 70 })],
      totals: { ...a.totals!, net_to_pay_centimes: 608_500, net_rounding_centimes: 70 } };
    renderAt(at('calcul', `&p=${E(1)}`), { get: (id) => (id === PREV ? prevRun() : run({ people: [rounded] })) });
    expect(await screen.findByRole('heading', { name: 'Amina Démo' }, T)).toBeInTheDocument();
    const gains = await screen.findByRole('region', { name: 'Gains' });
    expect(await within(gains).findByText('Salaire de base', {}, T)).toBeInTheDocument();
    expect(within(gains).queryByText('Arrondies')).toBeNull();
    const deductions = screen.getByRole('region', { name: 'Retenues' });
    const net = within(deductions).getByText('Net');
    const rounding = within(deductions).getByText('Arrondies');
    expect(net.compareDocumentPosition(rounding) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(within(deductions).getByText(/0,70/)).toBeInTheDocument();
    expect(screen.getAllByText(/6\s?085,00/).length).toBeGreaterThan(0);
  });

  it('cancel a draft: run_cancel, then back to the list', async () => {
    const { user, calls, router } = renderAt(at('saisie'));
    await user.click(await screen.findByRole('button', { name: 'Annuler ce brouillon' }, T));
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Annuler le brouillon' }));
    await waitFor(() => expect(calls('payroll.run_cancel')).toHaveLength(1));
    expect(calls('payroll.run_cancel')[0]!.input).toMatchObject({ runId: RUN });
    await waitFor(() => expect(router.state.location.search).toBe(''));
  });

  it('Arabic: right to left, the Arabic words and rubric names, never a raw key', async () => {
    await setLanguage('ar');
    renderAt(at('calcul', `&p=${E(1)}`));
    expect(await screen.findByRole('heading', { name: 'Amina Démo' }, T)).toBeInTheDocument();
    expect(document.documentElement.dir).toBe('rtl');
    expect(await screen.findByText('الأجر الأساسي', {}, T)).toBeInTheDocument();
    expect(screen.getAllByText('الصافي الواجب أداؤه').length).toBeGreaterThan(0);
    expect(document.body.textContent).not.toMatch(/\b(warn|errors|fill|totals|person|changes)\.[a-z]/);
  });

  it('prints recorded wage payment dates in day/month/year order with Western digits', async () => {
    const paid = {
      ...PAYMENTS_EMPTY,
      totals: { ...PAYMENTS_EMPTY.totals, wages: { dueCentimes: 608430, paidCentimes: 100000, remainingCentimes: 508430 } },
      payments: [{
        id: '00000000-0000-4000-8000-000000000019', kind: 'wages' as const, method: 'virement' as const, paidOn: '2026-11-29', amountCentimes: 100000,
        bankAccountId: BANK_ID, bankAccountLabel: 'TEST Paie', cashRegisterId: null, cashRegisterName: null,
        reference: null, note: null, ledgerEntryId: null, createdAt: '2026-11-30T09:00:00.000Z',
      }],
    };
    renderAt(at('controle'), {
      get: () => run({ status: 'valide', checkedAt: '2026-11-29T10:00:00.000Z', warnings: [], people: [amina()] }),
      first: [fixture(payrollRunPaymentsList, paid)],
    });
    expect(await screen.findByText(/29\/11\/2026 · Virement/, {}, T)).toBeVisible();
    expect(screen.queryByText(/2026-11-29 ·/)).toBeNull();
  });

  it('posted run (C8): shows Fichier de virement (SIMT / CSV) and Enregistrer le paiement and records a payment', async () => {
    const postedRun = () => run({ status: 'valide', checkedAt: '2026-11-29T10:00:00.000Z', warnings: [], people: [amina()] });
    const { user, calls } = renderAt(at('controle'), { get: (id) => (id === PREV ? prevRun() : postedRun()) });
    const transferBtn = await screen.findByRole('button', { name: 'Fichier de virement' }, T);
    const payBtn = screen.getByRole('button', { name: 'Enregistrer le paiement' });
    expect(transferBtn).toBeEnabled();
    // the payment button waits for the settlements to load for real
    await waitFor(() => expect(payBtn).toBeEnabled(), T);

    await user.click(transferBtn);
    const tDialog = await screen.findByRole('dialog', { name: 'Fichier de virement des salaires' });
    // CSV is the default format.
    expect(within(tDialog).getByLabelText('Format du fichier')).toHaveValue('csv');
    expect(within(tDialog).getByLabelText('Séparateur')).toBeInTheDocument();
    await user.selectOptions(within(tDialog).getByLabelText('Format du fichier'), 'simt34');
    expect(within(tDialog).getByRole('status')).toHaveTextContent('à vérifier avec votre banque avant le premier envoi');
    await user.click(within(tDialog).getAllByRole('button', { name: 'Fermer' })[1]!);

    await user.click(payBtn);
    const pDialog = await screen.findByRole('dialog', { name: 'Enregistrer un paiement' });
    await user.click(within(pDialog).getByRole('button', { name: 'Enregistrer' }));
    await waitFor(() => expect(calls('payroll.run_pay')).toHaveLength(1));
    expect(calls('payroll.run_pay')[0]!.input).toMatchObject({
      runId: RUN, kind: 'wages', method: 'virement', amountCentimes: 608_430, bankAccountId: BANK_ID,
    });
  });

  it('1641: the owner cancels a wrong payment with a reason; a cancelled one stays in the history; others see no button', async () => {
    const PAY = '00000000-0000-4000-8000-000000000020';
    const summary = {
      ...PAYMENTS_EMPTY,
      payments: [{
        id: PAY, kind: 'wages' as const, method: 'especes' as const, paidOn: '2026-11-29', amountCentimes: 100000,
        bankAccountId: null, bankAccountLabel: null, cashRegisterId: CASH_ID, cashRegisterName: 'Caisse', reference: null, note: null,
        ledgerEntryId: null, createdAt: '2026-11-30T09:00:00.000Z',
      }],
      cancelled: [{
        id: '00000000-0000-4000-8000-000000000021', kind: 'cnss' as const, method: 'virement' as const, paidOn: '2026-11-28',
        amountCentimes: 5000, cancelledAt: '2026-11-30T10:00:00.000Z', cancelReason: 'Payé deux fois',
      }],
    };
    const get = () => run({ status: 'valide', checkedAt: '2026-11-29T10:00:00.000Z', warnings: [], people: [amina()] });
    const { user, calls } = renderAt(at('controle'), {
      get, first: [fixture(payrollRunPaymentsList, summary), fixture(payrollRunPaymentCancel, { id: PAY })],
    });
    const history = await screen.findByRole('region', { name: 'Paiements enregistrés' }, T);
    expect(within(history).getByText('Motif : Payé deux fois')).toBeVisible();
    await user.click(await within(history).findByRole('button', { name: 'Annuler ce paiement' }, T));
    const dialog = await screen.findByRole('dialog', { name: 'Annuler ce paiement' });
    expect(within(dialog).getByText(/revient dans la caisse/)).toBeVisible();
    const confirm = within(dialog).getByRole('button', { name: 'Annuler ce paiement' });
    expect(confirm).toBeDisabled(); // a reason first
    await user.type(within(dialog).getByLabelText('Motif'), 'Mauvais montant');
    await user.click(confirm);
    await waitFor(() => expect(calls('payroll.run_payment_cancel')).toHaveLength(1));
    expect(calls('payroll.run_payment_cancel')[0]!.input).toMatchObject({ paymentId: PAY, reason: 'Mauvais montant' });
    expect(payrollRunPaymentCancel.stepUp).toBe(true);
  });

  it('posted run: the IR is proposed in whole dirhams, rounded up, and more is refused', async () => {
    const { user, calls } = renderAt(at('controle'), {
      get: () => run({ status: 'valide', checkedAt: '2026-11-29T10:00:00.000Z', warnings: [], people: [amina()] }),
      first: [fixture(payrollRunPaymentsList, { ...PAYMENTS_EMPTY,
        totals: { ...PAYMENTS_EMPTY.totals, ir: { dueCentimes: 12_345, paidCentimes: 0, remainingCentimes: 12_345 } } })],
    });
    const payBtn = await screen.findByRole('button', { name: 'Enregistrer le paiement' }, T);
    await waitFor(() => expect(payBtn).toBeEnabled(), T);
    await user.click(payBtn);
    const dialog = await screen.findByRole('dialog', { name: 'Enregistrer un paiement' });
    await user.selectOptions(within(dialog).getByLabelText('Objet'), 'ir');
    expect(within(dialog).getByText(/dirhams entiers/)).toBeInTheDocument();
    const amount = within(dialog).getByLabelText('Montant (DH)');
    await user.clear(amount);
    await user.type(amount, '125');
    await user.click(within(dialog).getByRole('button', { name: 'Enregistrer' }));
    expect(within(dialog).getByText('Le montant saisi dépasse le montant dû.')).toBeInTheDocument();
    await user.selectOptions(within(dialog).getByLabelText('Objet'), 'cnss');
    await user.selectOptions(within(dialog).getByLabelText('Objet'), 'ir');
    await user.click(within(dialog).getByRole('button', { name: 'Enregistrer' }));
    await waitFor(() => expect(calls('payroll.run_pay')).toHaveLength(1));
    expect(calls('payroll.run_pay')[0]!.input).toMatchObject({ kind: 'ir', amountCentimes: 12_400 });
  });

  it('person card (C8): gives a mid-month advance on 3431 and displays open advances with Reçu PDF', async () => {
    const advances: OpOutput<typeof payrollAdvancesList> = [{
      id: '00000000-0000-4000-8000-00000000ad10',
      employeeId: E(1),
      employeeName: 'Amina Démo',
      displayNumber: 'AV-2026-0001',
      givenOn: '2026-11-15',
      amountCentimes: 50_000,
      recoveredCentimes: 0,
      remainingCentimes: 50_000,
      method: 'especes',
      bankAccountId: null,
      bankAccountLabel: null,
      cashRegisterId: CASH_ID,
      cashRegisterName: 'Caisse Siège',
      recoverMode: 'next',
      recoverCentimes: null,
      status: 'active',
      note: null,
      ledgerEntryId: null,
      createdAt: '2026-11-15T10:00:00.000Z',
    }];
    const { user, calls } = renderAt(at('calcul', `&p=${E(1)}`), { first: [fixture(payrollAdvancesList, advances)] });
    const sec = await screen.findByRole('region', { name: 'Avances sur salaire' }, T);
    expect(await within(sec).findByText('AV-2026-0001', {}, T)).toBeInTheDocument();
    expect(within(sec).getByRole('button', { name: 'Reçu PDF' })).toBeInTheDocument();

    await user.click(within(sec).getByRole('button', { name: 'Donner une avance' }));
    const dialog = await screen.findByRole('dialog', { name: 'Avance sur salaire — Amina Démo' });
    await user.type(within(dialog).getByLabelText('Montant (DH)'), '400');
    await user.click(within(dialog).getByRole('button', { name: "Enregistrer l'avance" }));
    await waitFor(() => expect(calls('payroll.advance_give')).toHaveLength(1));
    expect(calls('payroll.advance_give')[0]!.input).toMatchObject({
      employeeId: E(1), amountCentimes: 40_000, method: 'especes', cashRegisterId: CASH_ID, recoverMode: 'next',
    });
  });

  it('transfer reissue (C8): PIN challenges retry the download and preserve the explicit reissue confirmation', async () => {
    const postedRun = () => run({ status: 'valide', checkedAt: '2026-11-29T10:00:00.000Z', warnings: [], people: [amina()] });
    const bodies: unknown[] = [];
    const saved: string[] = [];
    const origCreateObjectURL = URL.createObjectURL;
    const origRevokeObjectURL = URL.revokeObjectURL;
    URL.createObjectURL = vi.fn(() => 'blob:transfer');
    URL.revokeObjectURL = vi.fn();
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      saved.push(this.download);
    });
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (_url, init) => {
      const body = JSON.parse(String(init?.body ?? '{}')) as { confirmReissue?: boolean };
      bodies.push(body);
      if (bodies.length === 1 || bodies.length === 3) {
        return Response.json({ code: 'pin_required' }, { status: 401 });
      }
      if (!body.confirmReissue) {
        return new Response(
          JSON.stringify({ code: 'transfer_exists', detail: '2026-12-01|608430', lastBatchDate: '2026-12-01', lastBatchTotalCentimes: 608430 }),
          { status: 409, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response('ok', {
        status: 200,
        headers: { 'Content-Disposition': 'attachment; filename="virement-paie-2026-0001.csv"' },
      });
    });
    try {
      const { user } = renderAt(at('controle'), {
        get: (id) => (id === PREV ? prevRun() : postedRun()),
        routes: { 'POST /v1/auth/step-up': { status: 200, body: { ok: true } } },
      });
      const confirmPin = async () => {
        const pinDialog = await screen.findByRole('dialog', { name: 'Confirmez avec votre code PIN' });
        await user.type(within(pinDialog).getByLabelText(/^Code PIN/), '483920');
        await user.click(within(pinDialog).getByRole('button', { name: 'Valider' }));
      };
      await user.click(await screen.findByRole('button', { name: 'Fichier de virement' }, T));
      const tDialog = await screen.findByRole('dialog', { name: 'Fichier de virement des salaires' });
      await user.click(within(tDialog).getByRole('button', { name: 'Télécharger le fichier' }));
      await confirmPin();

      const alert = await within(tDialog).findByRole('alert', {}, T);
      expect(within(alert).getByText("Un fichier a déjà été généré le 01/12/2026 ; n'envoyez pas les deux.")).toBeInTheDocument();
      expect(within(alert).getByText(/6\s?084,30/)).toBeInTheDocument();

      await user.click(within(alert).getByRole('button', { name: 'Régénérer quand même' }));
      await confirmPin();
      await waitFor(() => expect(saved).toEqual(['virement-paie-2026-0001.csv']));
      expect(bodies).toHaveLength(4);
      expect((bodies[0] as { confirmReissue?: boolean }).confirmReissue).toBeUndefined();
      expect(bodies[1]).toEqual(bodies[0]);
      expect((bodies[2] as { confirmReissue?: boolean }).confirmReissue).toBe(true);
      expect(bodies[3]).toEqual(bodies[2]);
    } finally {
      fetchSpy.mockRestore();
      URL.createObjectURL = origCreateObjectURL;
      URL.revokeObjectURL = origRevokeObjectURL;
      vi.restoreAllMocks();
    }
  });

  it('transfer file: a mistyped date downloads nothing, neither the first time nor when the file is made again', async () => {
    const asked: { executionDate?: string }[] = [];
    const fetched = vi.spyOn(globalThis, 'fetch').mockImplementation(async (_url, init) => {
      asked.push(JSON.parse(String(init?.body ?? '{}')) as { executionDate?: string });
      return Response.json({ code: 'transfer_exists', detail: '2026-12-01|608430', lastBatchDate: '2026-12-01', lastBatchTotalCentimes: 608430 }, { status: 409 });
    });
    try {
      const { user } = renderAt(at('controle'), {
        get: (id) => (id === PREV ? prevRun() : run({ status: 'valide', checkedAt: '2026-11-29T10:00:00.000Z', warnings: [], people: [amina()] })),
      });
      await user.click(await screen.findByRole('button', { name: 'Fichier de virement' }, T));
      const dialog = await screen.findByRole('dialog', { name: 'Fichier de virement des salaires' });
      const button = (name: string) => within(dialog).getByRole('button', { name });
      await waitFor(() => expect(button('Télécharger le fichier')).toBeEnabled());
      const day = within(dialog).getByRole('textbox', { name: "Date d'exécution" });
      const type = async (text: string) => {
        await user.clear(day);
        await user.type(day, text);
      };
      await type('31/11/2026');
      await user.click(button('Télécharger le fichier'));
      expect(day).toHaveFocus();
      expect(asked).toHaveLength(0);
      await type('30/11/2026');
      await user.click(button('Télécharger le fichier'));
      await within(dialog).findByRole('button', { name: 'Régénérer quand même' }, T);
      expect(asked).toEqual([expect.objectContaining({ executionDate: '2026-11-30' })]);
      await type('31/11/2026');
      for (const name of ['Régénérer quand même', 'Télécharger le fichier']) {
        await user.click(button(name));
        expect(day).toHaveFocus();
      }
      expect(asked).toHaveLength(1);
    } finally {
      fetched.mockRestore();
    }
  });

  it('P1-12: cash wages after the bank file are refused in words; the owner voids the file (reason, PIN op)', async () => {
    const postedRun = () => run({ status: 'valide', checkedAt: '2026-11-29T10:00:00.000Z', warnings: [], people: [amina()] });
    const BATCH = '00000000-0000-4000-8000-00000000bb01';
    const batches: OpOutput<typeof payrollTransferBatchesList> = [{
      id: BATCH, format: 'csv', bankAccountId: BANK_ID, bankAccountLabel: 'Compte Démo', beneficiaryCount: 1, totalCentimes: 608_430,
      fileName: 'virement-paie-2026-0001.csv', sha256: 'a'.repeat(64), createdAt: '2026-12-01T09:00:00.000Z', voidedAt: null, voidReason: null,
    }];
    const { user, calls } = renderAt(at('controle'), {
      get: (id) => (id === PREV ? prevRun() : postedRun()),
      first: [
        fixture(payrollTransferBatchesList, batches),
        failure(payrollRunPay, 409, 'wages_in_transfer_file'),
        fixture(payrollTransferBatchVoid, { id: BATCH }),
      ],
    });
    await user.click(await screen.findByRole('button', { name: 'Enregistrer le paiement' }, T));
    const pDialog = await screen.findByRole('dialog', { name: 'Enregistrer un paiement' });
    await user.selectOptions(within(pDialog).getByLabelText('Mode'), 'especes');
    await user.click(within(pDialog).getByRole('button', { name: 'Enregistrer' }));
    expect(await within(pDialog).findByRole('alert', {}, T)).toHaveTextContent("le propriétaire doit d'abord annuler le fichier de virement");
    expect(calls('payroll.run_pay')[0]!.input).toMatchObject({ method: 'especes', cashRegisterId: CASH_ID, bankAccountId: null });
    await user.click(within(pDialog).getAllByRole('button', { name: 'Annuler' }).at(-1)!);

    const sec = await screen.findByRole('region', { name: 'Fichiers générés' }, T);
    await user.click(within(sec).getByRole('button', { name: 'Annuler le fichier de virement' }));
    const vDialog = await screen.findByRole('dialog', { name: 'Annuler le fichier de virement' });
    const confirm = within(vDialog).getByRole('button', { name: 'Annuler le fichier' });
    expect(confirm).toBeDisabled(); // a reason first
    await user.type(within(vDialog).getByLabelText('Motif'), 'Fichier jamais envoyé à la banque');
    await user.click(confirm);
    await waitFor(() => expect(calls('payroll.transfer_batch_void')).toHaveLength(1));
    expect(calls('payroll.transfer_batch_void')[0]!.input).toMatchObject({ batchId: BATCH, reason: 'Fichier jamais envoyé à la banque' });
    expect(payrollTransferBatchVoid.stepUp).toBe(true);
  });

  it('P1-12: a voided file shows Annulé with its reason and no void button; a non-owner never sees the button', async () => {
    const postedRun = () => run({ status: 'valide', checkedAt: '2026-11-29T10:00:00.000Z', warnings: [], people: [amina()] });
    const row = (n: number, voided: boolean): OpOutput<typeof payrollTransferBatchesList>[number] => ({
      id: `00000000-0000-4000-8000-00000000bb0${n}`, format: 'csv', bankAccountId: BANK_ID, bankAccountLabel: 'Compte Démo', beneficiaryCount: 1,
      totalCentimes: 608_430, fileName: `virement-${n}.csv`, sha256: 'a'.repeat(64), createdAt: '2026-12-01T09:00:00.000Z',
      voidedAt: voided ? '2026-12-01T10:00:00.000Z' : null, voidReason: voided ? 'Erreur de RIB' : null,
    });
    renderAt(at('controle'), { get: (id) => (id === PREV ? prevRun() : postedRun()), first: [fixture(payrollTransferBatchesList, [row(2, false), row(1, true)])] });
    const sec = await screen.findByRole('region', { name: 'Fichiers générés' }, T);
    expect(within(sec).getByText('Annulé')).toBeInTheDocument();
    expect(within(sec).getByText('Annulé : Erreur de RIB')).toBeInTheDocument();
    expect(within(sec).getAllByRole('button', { name: 'Annuler le fichier de virement' })).toHaveLength(1);
    cleanup();

    await setLanguage('ar');
    renderAt(at('controle'), { get: (id) => (id === PREV ? prevRun() : postedRun()), first: [fixture(payrollTransferBatchesList, [row(2, false)])] });
    expect(await screen.findByRole('button', { name: 'إلغاء ملف التحويل البنكي' }, T)).toBeInTheDocument();
    cleanup();
    await setLanguage('fr');

    renderAt(at('controle'), {
      permissions: OWNER, get: (id) => (id === PREV ? prevRun() : postedRun()),
      first: [fixture(payrollTransferBatchesList, [row(2, false)]), ...companyServer({ isOwner: false })],
    });
    const sec2 = await screen.findByRole('region', { name: 'Fichiers générés' }, T);
    expect(within(sec2).getByText('virement-2.csv')).toBeInTheDocument();
    expect(within(sec2).queryByRole('button', { name: 'Annuler le fichier de virement' })).toBeNull();
  });

  it('Arabic C8: posted run and advances render RTL with zero raw keys', async () => {
    await setLanguage('ar');
    const postedRun = () => run({ status: 'valide', checkedAt: '2026-11-29T10:00:00.000Z', warnings: [], people: [amina()] });
    renderAt(at('controle'), { get: (id) => (id === PREV ? prevRun() : postedRun()) });
    expect(await screen.findByRole('button', { name: 'ملف التحويل البنكي' }, T)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'تسجيل الأداء' })).toBeInTheDocument();
    expect(document.documentElement.dir).toBe('rtl');
    expect(document.body.textContent).not.toMatch(/\b(warn|errors|fill|totals|person|changes|payments|transfer|advances)\.[a-z]/);
  });

  it('OpenMonthDialog uses the app month picker (FR + AR), never the browser <input type="month">', async () => {
    const { user } = renderAt(LIST);
    await user.click(await screen.findByRole('button', { name: 'Ouvrir un mois' }, T));
    const dialog = await screen.findByRole('dialog', { name: 'Ouvrir la paie d\'un mois' });
    expect(dialog.querySelector('input[type="month"]')).toBeNull();
    expect(within(dialog).getByLabelText('Mois')).toHaveValue('12');
    expect(within(dialog).getByLabelText('Année')).toHaveValue('2026');
  });
});

// Lead MUST-FIX on #236 and decisions D2 / D3 / D4 (0974) on the screens.
describe('Paie 0974: no typed field lost, the insurance share, the CIMR contract', { timeout: 60_000 }, () => {
  it('re-saving a person keeps the insurance share and the fields the dialog does not show', async () => {
    const typed = { deductions: [{ rubric: 'assurance_sante', amountCentimes: 20_000 }], workedHolidayDays: 1,
      refunds: [{ rubric: 'remboursement_frais', amountCentimes: 35_000 }] };
    const { user, calls } = renderAt(at('saisie'), { get: () => run({ people: [{ ...amina(), typed }, brahim(), chaimae()] }) });
    const people = await screen.findByRole('list', { name: 'Personnes payées ce mois' }, T);
    await user.click(within(people).getByRole('button', { name: 'Saisir le mois de Amina Démo' }));
    const dialog = await screen.findByRole('dialog', {}, T);
    const insurance = await within(dialog).findByRole('group', { name: 'Assurance maladie (part salariale)' }, T);
    expect(within(insurance).getByText('Retenue sur le net et déduite du revenu imposable.')).toBeInTheDocument();
    expect(within(dialog).getByText('Frais remboursés sur justificatifs : versés avec la paie, hors IR et CNSS.')).toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: 'Enregistrer' }));
    await waitFor(() => expect(calls('payroll.run_fill')).toHaveLength(1));
    expect(calls('payroll.run_fill')[0]!.input).toMatchObject({ employeeId: E(1), typed });
  });

  it('types an insurance share for a person: sent as deductions', async () => {
    const { user, calls } = renderAt(at('saisie'));
    const people = await screen.findByRole('list', { name: 'Personnes payées ce mois' }, T);
    await user.click(within(people).getByRole('button', { name: 'Saisir le mois de Amina Démo' }));
    const dialog = await screen.findByRole('dialog', {}, T);
    const insurance = await within(dialog).findByRole('group', { name: 'Assurance maladie (part salariale)' }, T);
    await user.click(within(insurance).getByRole('button', { name: "Ajouter une part d'assurance" }));
    await user.selectOptions(within(insurance).getByLabelText('Rubrique'), 'assurance_sante');
    await user.type(within(insurance).getByLabelText('Montant en DH'), '200');
    await user.click(within(dialog).getByRole('button', { name: 'Enregistrer' }));
    await waitFor(() => expect(calls('payroll.run_fill')).toHaveLength(1));
    expect(calls('payroll.run_fill')[0]!.input).toMatchObject({ typed: { deductions: [{ rubric: 'assurance_sante', amountCentimes: 20_000 }] } });
  });

  it('Paramètres paie: the contract in force, Al Mounassib from a month on, the rubrics read-only', async () => {
    const { user, calls } = renderAt('/a/paie/reglages');
    expect(await screen.findByText(/Al Kamil, part salariale 6 %, part patronale 7,8 %/, {}, T)).toBeInTheDocument();
    const cimr = screen.getByRole('region', { name: 'Contrat CIMR' });
    const rubrics = screen.getByRole('list', { name: 'Rubriques de paie' });
    expect(within(rubrics).getByText(/Indemnité exonérée jusqu'au plafond légal \(transport\)/)).toBeInTheDocument();
    expect(within(rubrics).getByText(/Assurance maladie, déduite du revenu imposable/)).toBeInTheDocument();
    expect(within(rubrics).getAllByText(/Inactive/)).toHaveLength(1);
    expect(within(cimr).getByText("Un changement à partir d'un mois ne modifie pas les paramètres déjà enregistrés pour des mois plus tard.")).toBeInTheDocument();
    expect(document.querySelector('input[type="month"]')).toBeNull();
    await user.selectOptions(within(cimr).getByLabelText('À partir du mois'), '09');
    const yearInput = within(cimr).getByLabelText('Année');
    await user.clear(yearInput);
    await user.type(yearInput, '2026');
    await user.clear(screen.getByLabelText('Part patronale (%)'));
    await user.click(screen.getByRole('button', { name: 'Enregistrer le contrat' }));
    expect(screen.getByRole('alert')).toHaveTextContent('Indiquez les deux taux, ou aucun.');
    await user.type(screen.getByLabelText('Part patronale (%)'), '7,8');
    await user.click(screen.getByRole('radio', { name: /Al Mounassib/ }));
    await user.click(screen.getByRole('button', { name: 'Enregistrer le contrat' }));
    await waitFor(() => expect(calls('payroll.settings_set')).toHaveLength(1));
    expect(calls('payroll.settings_set')[0]!.input).toMatchObject({ validFrom: '2026-09-01', cimrEmployeeBp: 600, cimrEmployerBp: 780,
      cimrProduct: 'al_mounassib', monthlyHours: '191.00', absenceDivisorDays: 26, irRounding: 'centime', amoSolidarityOnly: false });

    const simtRegion = screen.getByRole('region', { name: 'Virements SIMT' });
    await user.type(within(simtRegion).getByLabelText('Code émetteur SIMT (6 caractères)'), 'BAD');
    await user.click(within(simtRegion).getByRole('button', { name: 'Enregistrer le code' }));
    expect(within(simtRegion).getByRole('alert')).toHaveTextContent('Le code émetteur SIMT doit contenir exactement 6 chiffres ou lettres.');
    await user.clear(within(simtRegion).getByLabelText('Code émetteur SIMT (6 caractères)'));
    await user.type(within(simtRegion).getByLabelText('Code émetteur SIMT (6 caractères)'), 'ab1234');
    await user.click(within(simtRegion).getByRole('button', { name: 'Enregistrer le code' }));
    await waitFor(() => expect(calls('payroll.settings_set')).toHaveLength(2));
    expect(calls('payroll.settings_set')[1]!.input).toMatchObject({ simtEmitterCode: 'AB1234' });

    const hours = screen.getByRole('region', { name: 'Heures par jour' });
    expect(within(hours).getByText('Une journée normale compte 8 h.')).toBeInTheDocument();
    await user.type(within(hours).getByLabelText("Heures d'une journée normale"), '30');
    await user.click(within(hours).getByRole('button', { name: 'Enregistrer les heures' }));
    expect(within(hours).getByRole('alert')).toHaveTextContent('entre 1 et 24');
    await user.clear(within(hours).getByLabelText("Heures d'une journée normale"));
    await user.type(within(hours).getByLabelText("Heures d'une journée normale"), '7,33');
    await user.click(within(hours).getByRole('button', { name: 'Enregistrer les heures' }));
    await waitFor(() => expect(calls('payroll.settings_set')).toHaveLength(3));
    expect(calls('payroll.settings_set')[2]!.input).toMatchObject({ hoursPerDay: '7.33', monthlyHours: '191.00', cimrEmployeeBp: 600, cimrEmployerBp: 780 });
  });

  // Fable review of #236: the IR paid back is named, and a run under a later regularisation says what to do.
  it('a negative IR line reads "Régularisation IR"; a later December run blocks, said in words', async () => {
    const back = amina({ warnings: [{ code: 'ytd_later_month_posted', blocking: true, detail: 12 }] });
    back.lines = back.lines.map((l) => (l.rubric === 'ir' ? { ...l, deductionCentimes: -18_907 } : l));
    renderAt(at('calcul', `&p=${E(1)}`), { get: () => run({ people: [back, brahim(), chaimae()] }) });
    expect(await screen.findByText('Régularisation IR', {}, T)).toBeInTheDocument();
    expect(screen.getByText(/La paie de décembre \(décembre ou mois de départ\) a déjà régularisé l'IR de l'année : annulez d'abord cette paie/))
      .toBeInTheDocument();
  });

  it('Paramètres paie read-only without payroll.prepare; in Arabic, right to left', async () => {
    await setLanguage('ar');
    const { calls } = renderAt('/a/paie/reglages', { permissions: VIEW });
    expect(await screen.findByRole('heading', { name: 'عقد الصندوق المهني المغربي للتقاعد' }, T)).toBeInTheDocument();
    expect(document.documentElement.dir).toBe('rtl');
    expect(screen.getByText(/الكامل/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'حفظ العقد' })).toBeNull();
    expect(screen.getByText(/تعويض معفى إلى غاية السقف القانوني \(transport\)/)).toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/\breglages\.[a-z]/);
    expect(calls('payroll.settings_set')).toHaveLength(0);
  });
});

// W4-2 (E5 / C9): the worked public holiday is a field of the month fill; the art. 219 hint is a warning, never a block.
describe('Paie W4-2: worked public holidays and the art. 219 hint', { timeout: 60_000 }, () => {
  async function openFill(user: ReturnType<typeof userEvent.setup>, name: string) {
    const people = await screen.findByRole('list', { name: 'Personnes payées ce mois' }, T);
    await user.click(within(people).getByRole('button', { name: `Saisir le mois de ${name}` }));
    return screen.findByRole('dialog', {}, T);
  }

  it('the worked holiday is shown with what it does, starts from what was typed and is sent from the field', async () => {
    const { user, calls } = renderAt(at('saisie'), { get: () => run({ people: [{ ...amina(), typed: { workedHolidayDays: 1.5 } }, brahim(), chaimae()] }) });
    const dialog = await openFill(user, 'Amina Démo');
    const field = within(dialog).getByLabelText('Jour férié travaillé');
    expect(field).toHaveValue('1,5');
    expect(within(dialog).getByText(/^N'ajoute aucun jour déclaré à la CNSS/)).toBeVisible();
    await user.click(within(dialog).getByRole('button', { name: 'Information : Jour férié travaillé' }));
    expect(within(dialog).getByText(/^Ajoute \+100 % du salaire du jour/)).toBeVisible();
    await user.clear(field);
    await user.type(field, '2');
    await user.click(within(dialog).getByRole('button', { name: 'Enregistrer' }));
    await waitFor(() => expect(calls('payroll.run_fill')).toHaveLength(1));
    expect(calls('payroll.run_fill')[0]!.input).toMatchObject({ employeeId: E(1), typed: { workedHolidayDays: 2 } });
  });

  it('a quarter day is refused on the phone, the field marked', async () => {
    const { user, calls } = renderAt(at('saisie'));
    const dialog = await openFill(user, 'Amina Démo');
    await user.type(within(dialog).getByLabelText('Jour férié travaillé'), '1,25');
    await user.click(within(dialog).getByRole('button', { name: 'Enregistrer' }));
    expect(await within(dialog).findByText('Jour férié travaillé : en jours, par demi-journée (ex. 1).')).toBeInTheDocument();
    expect(within(dialog).getByLabelText('Jour férié travaillé')).toHaveAttribute('aria-invalid', 'true');
    expect(calls('payroll.run_fill')).toHaveLength(0);
  });

  it('a day worker with a paid holiday gets the art. 219 hint and can still save; monthly staff never see it', async () => {
    const hint = /Férié non travaillé \(art\. 219\) : un journalier ou un horaire y a droit s'il a travaillé la veille, ou le minimum légal de jours le mois précédent\. À vérifier/;
    const { user, calls } = renderAt(at('saisie'));
    let dialog = await openFill(user, 'Brahim Démo');
    expect(within(dialog).queryByText(hint)).toBeNull();
    await user.type(within(dialog).getByLabelText('Jour férié payé'), '1');
    expect(within(dialog).getByText(hint)).toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: 'Enregistrer' }));
    await waitFor(() => expect(calls('payroll.run_fill')).toHaveLength(1));
    expect(calls('payroll.run_fill')[0]!.input).toMatchObject({ employeeId: E(2), typed: { paidHolidayDays: 1 } });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    dialog = await openFill(user, 'Amina Démo');
    await user.type(within(dialog).getByLabelText('Jour férié payé'), '1');
    expect(within(dialog).queryByText(hint)).toBeNull();
  });

  it("the server's hint (holiday_pay_eligibility) is said with the days and the minimum, as a notice", async () => {
    const p = { ...brahim(), warnings: [{ code: 'holiday_pay_eligibility', blocking: false, detail: { previous_month_days: 9.5, minimum_days: 13 } }] };
    renderAt(at('calcul', `&p=${E(2)}`), { get: () => run({ people: [amina(), p, chaimae()] }) });
    const text = await screen.findByText(/Jour férié payé : 9,5 jours travaillés le mois précédent \(minimum 13\)/, {}, T);
    expect(text.closest('li')).not.toHaveAttribute('data-blocking');
  });

  it('in Arabic: the worked holiday field and the hint, never a raw key', async () => {
    await setLanguage('ar');
    const { user } = renderAt(at('saisie'));
    const people = await screen.findByRole('list', { name: 'الأشخاص المؤدى لهم هذا الشهر' }, T);
    await user.click(within(people).getByRole('button', { name: 'إدخال شهر Brahim Démo' }));
    const dialog = await screen.findByRole('dialog', {}, T);
    expect(within(dialog).getByLabelText('يوم عطلة رسمية معمول فيه')).toBeInTheDocument();
    await user.type(within(dialog).getByLabelText('يوم عطلة رسمية مؤدى عنه'), '1');
    expect(within(dialog).getByText(/المادة 219/)).toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/\bfill\.[a-z]/);
  });
});

// ---- C7: the payslip PDF on a posted run and on a person's card -------------------------------------------------

const SLIP = '00000000-0000-4000-8000-00000000d001';
const SLIP_KARIM = '00000000-0000-4000-8000-00000000d002';
const PDF_PATH = (id: string) => `POST /v1/payroll/payslips/${id}/pdf`;
const posted = (): Run =>
  run({ status: 'valide', checkedAt: '2026-11-29T10:00:00.000Z', postedAt: '2026-11-30T10:00:00.000Z', number: 'PAIE-2026-0011', warnings: [], people: [amina()] });
type Slip = OpOutput<typeof payrollPayslipsList>[number];
const slip = (o: Partial<Slip>): Slip => ({
  id: SLIP, employeeId: E(1), displayName: 'Amina Démo', year: 2026, month: 11, number: 'BP-2026-0021', status: 'valide', cancelledAt: null,
  payBasis: 'mois', payMethod: 'virement', dependents: 2, daysDeclared: 26, grossCentimes: 650_000, netTaxableCentimes: 380_930, irCentimes: 0,
  netCentimes: 608_430, netToPayCentimes: 608_430, employerTotalCentimes: 132_595, totals: { net_to_pay_centimes: 608_430 }, fileId: null, lines: [], ...o,
});
const SLIPS = [slip({}), slip({ id: SLIP_KARIM, employeeId: E(2), displayName: 'Karim Démo', number: 'BP-2026-0022', netToPayCentimes: 320_000 })];
const PDF_OK: Answer = { status: 200, body: { fileName: 'Bulletin de paie - BP-2026-0021.pdf', pdfBase64: 'JVBERi0xLjM=', bytes: 8 } };

describe('Paie C7: Bulletin de paie (PDF)', { timeout: 60_000 }, () => {
  const saved: string[] = [];
  const stubDownloads = () => {
    saved.length = 0;
    URL.createObjectURL = vi.fn(() => 'blob:payslip');
    URL.revokeObjectURL = vi.fn();
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      saved.push(this.download);
    });
  };
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('a posted run lists its payslips; the first print asks the payment date, then the PDF is saved', async () => {
    stubDownloads();
    const bodies: unknown[] = [];
    const { user, calls } = renderAt(at('controle'), {
      permissions: [...VIEW],
      get: () => posted(),
      first: [fixture(payrollPayslipsList, SLIPS)],
      routes: {
        [PDF_PATH(SLIP)]: (body) => {
          bodies.push(body);
          return (body as { paidOn?: string }).paidOn ? PDF_OK : { status: 409, body: { code: 'payslip_incomplete', detail: 'paid_on' } };
        },
      },
    });
    const list = await screen.findByRole('list', { name: 'Bulletins de paie' }, T);
    const rows = within(list).getAllByRole('listitem');
    expect(rows).toHaveLength(2);
    expect(within(rows[0]!).getByText('BP-2026-0021')).toBeInTheDocument();
    expect(within(rows[0]!).getByText(/6\s?084,30/)).toBeInTheDocument();
    await user.click(within(rows[0]!).getByRole('button', { name: 'Bulletin de paie (PDF)' }));
    const dialog = await screen.findByRole('dialog', {}, T);
    expect(within(dialog).getByText('Date de paiement')).toBeInTheDocument();
    const box = within(dialog).getByLabelText('Paiement prévu le');
    expect(within(dialog).getByText(/Imprimer ne règle aucun salaire/)).toBeVisible();
    expect(within(dialog).queryByLabelText('Payé le')).toBeNull();
    await user.clear(box);
    await user.type(box, '30/11/2026{Enter}');
    await user.click(within(dialog).getByRole('button', { name: 'Imprimer le bulletin' }));
    await waitFor(() => expect(saved).toEqual(['Bulletin de paie - BP-2026-0021.pdf']));
    expect(bodies).toEqual([{}, { paidOn: '2026-11-30' }]);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(calls(PDF_PATH(SLIP_KARIM))).toHaveLength(0);
  });

  it('a mention missing on a card is said by name, never a half-empty payslip', async () => {
    stubDownloads();
    const { user } = renderAt(at('controle'), {
      permissions: [...VIEW],
      get: () => posted(),
      first: [fixture(payrollPayslipsList, SLIPS)],
      routes: { [PDF_PATH(SLIP_KARIM)]: { status: 409, body: { code: 'payslip_incomplete', detail: 'employee_cnss,employer_cnss,paid_on' } } },
    });
    const list = await screen.findByRole('list', { name: 'Bulletins de paie' }, T);
    await user.click(within(within(list).getAllByRole('listitem')[1]!).getByRole('button', { name: 'Bulletin de paie (PDF)' }));
    const alert = await screen.findByRole('alert', {}, T);
    expect(within(alert).getByText(/Le bulletin ne peut pas être fait/)).toBeInTheDocument();
    expect(within(alert).getByText("le n° CNSS de l'employé")).toBeInTheDocument();
    expect(within(alert).getByText("le n° d'affiliation CNSS de la société")).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(saved).toEqual([]);
  });

  it("a person's card of a posted run: its payslip and the PDF (already printed: no question)", async () => {
    stubDownloads();
    const { user, calls } = renderAt(at('controle', `&p=${E(1)}`), {
      permissions: [...VIEW],
      get: () => posted(),
      first: [fixture(payrollPayslipsList, SLIPS)],
      routes: { [PDF_PATH(SLIP)]: PDF_OK },
    });
    expect(await screen.findByRole('heading', { name: 'Amina Démo' }, T)).toBeInTheDocument();
    await user.click(await screen.findByRole('button', { name: 'Bulletin de paie (PDF)' }, T));
    await waitFor(() => expect(saved).toEqual(['Bulletin de paie - BP-2026-0021.pdf']));
    expect(calls(PDF_PATH(SLIP))).toHaveLength(1);
  });

  it('no payslip list before posting; a failing list is said, with a retry', async () => {
    renderAt(at('controle'), { get: () => run({ status: 'verifie', checkedAt: '2026-11-29T10:00:00.000Z', warnings: [], people: [amina()] }) });
    expect(await screen.findByRole('button', { name: 'Valider la paie' }, T)).toBeEnabled();
    expect(screen.queryByRole('region', { name: 'Bulletins de paie' })).toBeNull();
    cleanup();
    renderAt(at('controle'), { get: () => posted(), first: [failure(payrollPayslipsList, 500, 'internal')] });
    const card = await screen.findByRole('region', { name: 'Bulletins de paie' }, T);
    expect(await within(card).findByRole('button', { name: /Réessayer/ }, T)).toBeInTheDocument();
  });

  // useOp retries a 5xx twice before it settles on an error: three failures, then the fake server's own answer.
  const down = (op: Parameters<typeof failure>[0]): FixtureEntry[] => [1, 2, 3].map(() => failure(op, 500, 'internal'));

  it('honest states: a failed settlements list says so (not an empty card), retry refetches, payment stays disabled', async () => {
    const postedRun = () => run({ status: 'valide', checkedAt: '2026-11-29T10:00:00.000Z', warnings: [], people: [amina()] });
    const { user, calls } = renderAt(at('controle'), {
      get: (id) => (id === PREV ? prevRun() : postedRun()),
      first: [...down(payrollRunPaymentsList), ...down(payrollTransferBatchesList)],
    });
    await waitFor(() => expect(screen.getAllByRole('button', { name: /Réessayer/ }).length).toBeGreaterThanOrEqual(2), T);
    const retries = screen.getAllByRole('button', { name: /Réessayer/ });
    expect(screen.queryByRole('region', { name: 'Règlements de la paie' })).toBeNull();
    expect(screen.queryByText('Aucun paiement enregistré.')).toBeNull();
    expect(screen.getByRole('button', { name: 'Enregistrer le paiement' })).toBeDisabled();
    const before = calls('payroll.run_payments_list').length;
    await user.click(retries[0]!);
    await waitFor(() => expect(calls('payroll.run_payments_list').length).toBeGreaterThan(before));
  });

  it('honest states: bank sources failed or loading keep the pay / transfer buttons disabled and say why', async () => {
    const postedRun = () => run({ status: 'valide', checkedAt: '2026-11-29T10:00:00.000Z', warnings: [], people: [amina()] });
    const { user } = renderAt(at('controle'), {
      get: (id) => (id === PREV ? prevRun() : postedRun()),
      first: down(payrollPaymentSources),
    });
    await user.click(await screen.findByRole('button', { name: 'Fichier de virement' }, T));
    const tDialog = await screen.findByRole('dialog', { name: 'Fichier de virement des salaires' });
    expect(await within(tDialog).findByRole('button', { name: /Réessayer/ }, T)).toBeInTheDocument();
    expect(within(tDialog).getByRole('button', { name: 'Télécharger le fichier' })).toBeDisabled();
    cleanup();

    const second = renderAt(at('controle'), {
      get: (id) => (id === PREV ? prevRun() : postedRun()),
      first: down(payrollPaymentSources),
    });
    await second.user.click(await screen.findByRole('button', { name: 'Enregistrer le paiement' }, T));
    const pDialog = await screen.findByRole('dialog', { name: 'Enregistrer un paiement' });
    expect(await within(pDialog).findByRole('button', { name: /Réessayer/ }, T)).toBeInTheDocument();
    expect(within(pDialog).getByRole('button', { name: 'Enregistrer' })).toBeDisabled();
  });

  it('honest states: sources still loading keep the payment confirm disabled', async () => {
    const postedRun = () => run({ status: 'valide', checkedAt: '2026-11-29T10:00:00.000Z', warnings: [], people: [amina()] });
    const { user } = renderAt(at('controle'), {
      get: (id) => (id === PREV ? prevRun() : postedRun()),
      first: [{ op: payrollPaymentSources, answer: () => new Promise(() => {}) as never }],
    });
    await user.click(await screen.findByRole('button', { name: 'Enregistrer le paiement' }, T));
    const pDialog = await screen.findByRole('dialog', { name: 'Enregistrer un paiement' });
    expect(within(pDialog).getByRole('button', { name: 'Enregistrer' })).toBeDisabled();
  });

  it('honest states: a failed advances list shows an error with retry, never "none"', async () => {
    const { user, calls } = renderAt(at('calcul', `&p=${E(1)}`), { first: down(payrollAdvancesList) });
    const sec = await screen.findByRole('region', { name: 'Avances sur salaire' }, T);
    const retry = await within(sec).findByRole('button', { name: /Réessayer/ }, T);
    expect(within(sec).queryByText(/Aucune avance/)).toBeNull();
    const before = calls('payroll.advances_list').length;
    await user.click(retry);
    await waitFor(() => expect(calls('payroll.advances_list').length).toBeGreaterThan(before));
  });

  it('Arabic: the payslip list and its buttons in Arabic', async () => {
    await setLanguage('ar');
    renderAt(at('controle'), { get: () => posted(), first: [fixture(payrollPayslipsList, SLIPS)] });
    expect(await screen.findByRole('list', { name: 'قسائم الأجور' }, T)).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: 'قسيمة الأجر (PDF)' })).toHaveLength(2);
  });
});

// W4-3 (1020): the daily presence switch of a day worker on timesheets, the proration of a partial month, both said in
// the month fill. Fails on main: no switch, no presence / partial month text, timeMode is not in the contract.
describe('Paie W4-3: daily presence and partial months', { timeout: 60_000 }, () => {
  const presence = { kind: 'timesheets', mode: 'daily_presence', rows: 22, hash: 'h', minutes: 10_440, days: 22, full_days: 21, half_days: 1, overtime_minutes: 120 };
  function djamal(typed: Person['typed'] = { timeMode: 'daily_presence' }, time: Record<string, unknown> = presence): Person {
    return {
      id: '00000000-0000-4000-8000-00000000c004', employeeId: E(4), displayName: 'Djamal Démo', excludedReason: null, typed,
      inputs: { pay_basis: 'jour', full_days: 21, half_days: 1 },
      source: { profile: { terms: { pay_basis: 'jour', amount_centimes: 15_000, time_source: 'timesheets' }, facts: null }, time },
      warnings: [], lines: [line('days', 'gain', 1, { quantity: 21.5, unit: 'day', baseCentimes: 15_000, gainCentimes: 322_500 })],
      totals: { gross_centimes: 327_188, net_to_pay_centimes: 305_136, employer_total_centimes: 69_003, days_declared: 22 },
      choices: null, computedAt: '2026-11-28T09:00:00.000Z', filledAt: null,
    };
  }
  function fatima(typed: Person['typed'] = {}): Person {
    return {
      id: '00000000-0000-4000-8000-00000000c005', employeeId: E(5), displayName: 'Fatima Démo', excludedReason: null, typed,
      inputs: { pay_basis: 'mois', absence_days: 8 },
      source: { profile: { terms: { pay_basis: 'mois', amount_centimes: 1_300_000, time_source: 'manual' }, facts: null }, time: { kind: 'manual' },
        partial_month: { from: '2026-11-10', to: '2026-11-30', working_days: 18, paid_days: 18, month_days: 26, absence_days: 8 } },
      warnings: [{ code: 'entered_in_month', blocking: false }],
      lines: [line('base', 'gain', 1, { gainCentimes: 1_300_000 }), line('absence', 'gain', 2, { quantity: 8, unit: 'day', gainCentimes: -400_000 })],
      totals: { gross_centimes: 900_000, net_to_pay_centimes: 810_557, employer_total_centimes: 162_870, days_declared: 18 },
      choices: null, computedAt: '2026-11-28T09:00:00.000Z', filledAt: null,
    };
  }
  const openFill = async (user: ReturnType<typeof userEvent.setup>, name: string) => {
    const people = await screen.findByRole('list', { name: 'Personnes payées ce mois' }, T);
    await user.click(within(people).getByRole('button', { name: `Saisir le mois de ${name}` }));
    return screen.findByRole('dialog', {}, T);
  };

  it('the month fill says what daily presence counted and the proration of a partial month', async () => {
    renderAt(at('saisie'), { get: () => run({ people: [djamal(), fatima(), amina()] }) });
    const people = await screen.findByRole('list', { name: 'Personnes payées ce mois' }, T);
    const dj = within(people).getByText('Djamal Démo').closest('li') as HTMLElement;
    expect(within(dj).getByText("Présence journalière (feuilles de temps validées) : 21 jours et 1 demi-journée. Au-delà d'une journée : 2 h en heures sup."))
      .toBeInTheDocument();
    expect(within(dj).getByText('Présence journalière')).toBeInTheDocument();
    const fa = within(people).getByText('Fatima Démo').closest('li') as HTMLElement;
    expect(within(fa).getByText('Mois partiel, du 10 novembre au 30 novembre : 18 jours ouvrables, payé 18/26 du mois (8 jours retirés).')).toBeInTheDocument();
  });

  it('the switch: a day worker on timesheets is counted in days; the day bucket is then the remainder, never typed', async () => {
    const { user, calls } = renderAt(at('saisie'), { get: () => run({ people: [djamal({}, { kind: 'timesheets', rows: 1, hash: 'h', minutes: 480, days: 1 }), amina()] }) });
    const dialog = await openFill(user, 'Djamal Démo');
    const sw = await within(dialog).findByLabelText('Présence journalière : compter les feuilles de temps en jours', {}, T);
    expect(sw).not.toBeChecked();
    expect(within(dialog).getByLabelText('Jour (+25 %)')).toBeInTheDocument();
    await user.click(sw);
    expect(within(dialog).getByText(/Une date validée = 1 jour/)).toBeInTheDocument();
    expect(within(dialog).queryByLabelText('Jour (+25 %)')).toBeNull();
    await user.type(within(dialog).getByLabelText('Nuit (+50 %)'), '1');
    await user.click(within(dialog).getByRole('button', { name: 'Enregistrer' }));
    await waitFor(() => expect(calls('payroll.run_fill')).toHaveLength(1));
    expect(calls('payroll.run_fill')[0]!.input).toMatchObject({ employeeId: E(4), typed: { timeMode: 'daily_presence', overtimeMinutes: { night: 60 } } });
  });

  it('re-saving keeps the switch and the fields the dialog does not show; typed time drops the switch, never the rest', async () => {
    const typed = { timeMode: 'daily_presence' as const, workedHolidayDays: 1 };
    const { user, calls } = renderAt(at('saisie'), { get: () => run({ people: [djamal(typed), amina()] }) });
    let dialog = await openFill(user, 'Djamal Démo');
    expect(await within(dialog).findByLabelText('Présence journalière : compter les feuilles de temps en jours', {}, T)).toBeChecked();
    await user.click(within(dialog).getByRole('button', { name: 'Enregistrer' }));
    await waitFor(() => expect(calls('payroll.run_fill')).toHaveLength(1));
    expect((calls('payroll.run_fill')[0]!.input as { typed: unknown }).typed).toEqual(typed);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    dialog = await openFill(user, 'Djamal Démo');
    await user.click(await within(dialog).findByLabelText('Saisir le temps à la main pour ce mois', {}, T));
    expect(within(dialog).queryByLabelText('Présence journalière : compter les feuilles de temps en jours')).toBeNull();
    await user.type(within(dialog).getByLabelText('Pourquoi ?'), 'Feuilles perdues');
    await user.type(within(dialog).getByLabelText('Jours complets'), '20');
    await user.click(within(dialog).getByRole('button', { name: 'Enregistrer' }));
    await waitFor(() => expect(calls('payroll.run_fill')).toHaveLength(2));
    expect((calls('payroll.run_fill')[1]!.input as { typed: unknown }).typed).toEqual({ workedHolidayDays: 1, timeSourceOverride: 'manual', overrideReason: 'Feuilles perdues', fullDays: 20 });
  });

  it('a partial month: the dialog shows the proration; counting by hand is the confirmation, then the note goes', async () => {
    const { user, calls } = renderAt(at('saisie'), { get: () => run({ people: [fatima(), amina()] }) });
    const dialog = await openFill(user, 'Fatima Démo');
    expect(await within(dialog).findByText(/18 jours ouvrables, payé 18\/26 du mois/, {}, T)).toBeInTheDocument();
    await user.click(within(dialog).getByLabelText(/jours non payés saisis à la main, sans prorata automatique/));
    expect(within(dialog).queryByText(/18 jours ouvrables, payé 18\/26 du mois/)).toBeNull();
    await user.type(within(dialog).getByLabelText("Jours d'absence non payée"), '8');
    await user.click(within(dialog).getByRole('button', { name: 'Enregistrer' }));
    await waitFor(() => expect(calls('payroll.run_fill')).toHaveLength(1));
    expect(calls('payroll.run_fill')[0]!.input).toMatchObject({ employeeId: E(5), typed: { absenceDays: 8, partialMonthAck: true } });
  });

  it('the new warnings in words: declared days capped, a divisor the proration cannot use', async () => {
    const capped: Person = { ...djamal(), warnings: [{ code: 'declared_days_capped', blocking: false, detail: 27 }] };
    const base = fatima();
    const divisor: Person = { ...base, source: { profile: base.source!.profile, time: base.source!.time },
      warnings: [{ code: 'partial_month_divisor', blocking: true, detail: { absence_divisor_days: 30, month_days: 26 } }] };
    renderAt(at('calcul', `&p=${E(4)}`), { get: () => run({ people: [capped, divisor, amina()] }) });
    expect(await screen.findByText('27 jours comptés : la CNSS en reçoit 26 au plus ce mois.', {}, T)).toBeInTheDocument();
    cleanup();
    renderAt(at('calcul', `&p=${E(5)}`), { get: () => run({ people: [capped, divisor, amina()] }) });
    expect(await screen.findByText(/le diviseur d'absence de la société est de 30 jours : le prorata sur 26 jours ne s'applique pas/, {}, T)).toBeInTheDocument();
  });

  it('Fable review: typed absence on top of a proration (blocking) and typed declared days, said with their figures', async () => {
    const both: Person = { ...fatima({ absenceDays: 2 }), warnings: [
      { code: 'partial_month_and_absence', blocking: true, detail: { prorated: 7, typed: 2, total: 9 } },
      { code: 'declared_days_override', blocking: false, detail: { typed: 15, computed: 19 } }] };
    renderAt(at('calcul', `&p=${E(5)}`), { get: () => run({ people: [both, amina()] }) });
    expect(await screen.findByText(/des jours non payés sont déjà saisis \(2\) ; la proration ajouterait 7 jours, soit 9 retirés/, {}, T)).toBeInTheDocument();
    expect(screen.getByText('Jours déclarés à la CNSS saisis (15) au lieu des 19 du prorata.')).toBeInTheDocument();
  });

  it('Arabic: what daily presence counted, the proration and the switch, right to left', async () => {
    await setLanguage('ar');
    const { user } = renderAt(at('saisie'), { get: () => run({ people: [djamal(), fatima(), amina()] }) });
    expect(await screen.findByText(/^الحضور اليومي \(سجلات ساعات عمل مصادق عليها\): 21 يوماً ونصف يوم واحد\./, {}, T)).toBeInTheDocument();
    expect(document.documentElement.dir).toBe('rtl');
    expect(screen.getByText(/^شهر غير كامل، من .+: 18 يوم عمل، يؤدى 18\/26 من الشهر \(8 أيام مخصومة\)\.$/)).toBeInTheDocument();
    const fillDjamal = screen.getAllByRole('button').find((b) => b.getAttribute('aria-label')?.includes('Djamal Démo'))!;
    await user.click(fillDjamal);
    const dialog = await screen.findByRole('dialog', {}, T);
    expect(await within(dialog).findByLabelText('الحضور اليومي: احتساب سجلات ساعات العمل بالأيام', {}, T)).toBeChecked();
    expect(document.body.textContent).not.toMatch(/\b(warn|errors|fill|read|source)\.[a-zA-Z]/);
  });
});
