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
  payrollRunPaymentsList,
  payrollRunsList,
  payrollSettingsList,
  payrollSettingsSet,
  payrollTransferBatchesList,
  type OpInput,
  type OpOutput,
} from '@erp/contract';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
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
const PAYROLL_OPS = new Set(['payroll.runs_list', 'payroll.run_get', 'payroll.run_open', 'payroll.run_fill', 'payroll.run_compute', 'payroll.run_check', 'payroll.run_cancel', 'payroll.rubrics_list', 'payroll.employee_profile',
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
  { id: '00000000-0000-4000-8000-0000000d0103', code: 'remboursement_frais', labelFr: 'Remboursement de frais justifiés', labelAr: 'استرجاع مصاريف مثبتة', kind: 'refund',
    inCnssBase: false, inIrBase: false, inSeniorityBase: false, ledgerKey: 'payroll_allowances', system: true, active: true, behaviour: null, exemptCode: null },
);

type SettingsRow = OpOutput<typeof payrollSettingsList>[number];
const SETTINGS: SettingsRow[] = [{
  id: '00000000-0000-4000-8000-00000000e501', validFrom: '2026-01-01', monthlyHours: '191.00', hoursPerDay: null, absenceDivisorDays: 26, irRounding: 'centime',
  amoSolidarityOnly: false, cimrEmployeeBp: 600, cimrEmployerBp: 780, workAccidentBp: null, salaryBankAccountId: null, cnssHoursRounding: null,
  updatedAt: '2026-01-02T09:00:00.000Z', cimrProduct: 'al_kamil', simtEmitterCode: null,
}];

const profile = (employeeId: string): OpOutput<typeof payrollEmployeeProfile> => ({
  terms: employeeId === E(3) ? [] : [{ id: '00000000-0000-4000-8000-00000000f001', validFrom: '2026-01-01', payBasis: employeeId === E(2) ? 'jour' : 'mois', amountCentimes: employeeId === E(2) ? 15_000 : 650_000,
    timeSource: employeeId === E(2) ? 'attendance' : 'manual', seniorityStart: null, cimrMember: false, contractKind: 'cdi' }],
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
    expect(screen.getByLabelText('Mois')).toHaveValue('2026-12');
    await user.click(screen.getByRole('button', { name: 'Ouvrir' }));
    await waitFor(() => expect(calls('payroll.run_open')).toHaveLength(1));
    expect(calls('payroll.run_open')[0]!.input).toMatchObject({ year: 2026, month: 12 });
    expect(await screen.findByRole('heading', { name: /Paie de décembre 2026/i }, T)).toBeInTheDocument();
    expect(screen.getByText(/Mosaid lit le pointage/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Lire le temps et calculer' })).toBeInTheDocument();
  });

  it('run_exists in plain words, with a way to the existing run', async () => {
    const { user } = renderAt(LIST, { first: [failure(payrollRunOpen, 409, 'run_exists')] });
    await user.click(await screen.findByRole('button', { name: 'Ouvrir un mois' }, T));
    fireEvent.change(screen.getByLabelText('Mois'), { target: { value: '2026-11' } });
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
    expect(await screen.findByText('A travaillé ce mois (4,5 jours pointés, 0 lignes de feuilles de temps).', {}, T)).toBeInTheDocument();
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
    expect(screen.getByText('payroll.cnss, payroll.ir')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Marquer comme vérifiée' })).toBeDisabled();
    expect(screen.getByText('Impossible tant qu\'il reste un point bloquant (voir plus haut).')).toBeInTheDocument();
    const changes = await screen.findByRole('region', { name: 'Changements depuis le mois dernier' });
    await within(changes).findByText('Comparé à octobre 2026 :', {}, T);
    expect(within(changes).getAllByText('Nouveau ce mois')).toHaveLength(1);
    expect(within(changes).getByText('Salaire ou taux changé')).toBeInTheDocument();
    expect(within(changes).getByText(/6\s?000,00/)).toBeInTheDocument();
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

  it('a checked run: "Valider la paie" is there but disabled and says it comes next; no other op is called', async () => {
    const { payrollCalls } = renderAt(at('controle'), { get: (id) => (id === PREV ? prevRun() : run({ status: 'verifie', checkedAt: '2026-11-29T10:00:00.000Z', warnings: [], people: [amina()] })) });
    const post = await screen.findByRole('button', { name: 'Valider la paie' }, T);
    expect(post).toBeDisabled();
    expect(screen.getByText(/la validation \(avec PIN\), les bulletins PDF et l'écriture comptable arrivent/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Annuler ce brouillon' })).toBeNull();
    for (const name of payrollCalls()) expect(PAYROLL_OPS.has(name), name).toBe(true);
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

  it('posted run (C8): shows Fichier de virement (SIMT / CSV) and Enregistrer le paiement and records a payment', async () => {
    const postedRun = () => run({ status: 'valide', checkedAt: '2026-11-29T10:00:00.000Z', warnings: [], people: [amina()] });
    const { user, calls } = renderAt(at('controle'), { get: (id) => (id === PREV ? prevRun() : postedRun()) });
    const transferBtn = await screen.findByRole('button', { name: 'Fichier de virement' }, T);
    const payBtn = screen.getByRole('button', { name: 'Enregistrer le paiement' });
    expect(transferBtn).toBeEnabled();
    expect(payBtn).toBeEnabled();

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

  it('Arabic C8: posted run and advances render RTL with zero raw keys', async () => {
    await setLanguage('ar');
    const postedRun = () => run({ status: 'valide', checkedAt: '2026-11-29T10:00:00.000Z', warnings: [], people: [amina()] });
    renderAt(at('controle'), { get: (id) => (id === PREV ? prevRun() : postedRun()) });
    expect(await screen.findByRole('button', { name: 'ملف التحويل البنكي' }, T)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'تسجيل الأداء' })).toBeInTheDocument();
    expect(document.documentElement.dir).toBe('rtl');
    expect(document.body.textContent).not.toMatch(/\b(warn|errors|fill|totals|person|changes|payments|transfer|advances)\.[a-z]/);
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
    const rubrics = screen.getByRole('list', { name: 'Rubriques de paie' });
    expect(within(rubrics).getByText(/Indemnité exonérée jusqu'au plafond légal \(transport\)/)).toBeInTheDocument();
    expect(within(rubrics).getByText(/Assurance maladie, déduite du revenu imposable/)).toBeInTheDocument();
    expect(within(rubrics).getAllByText(/Inactive/)).toHaveLength(1);
    expect(screen.getByText("Un changement à partir d'un mois ne modifie pas les paramètres déjà enregistrés pour des mois plus tard.")).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('À partir du mois'), { target: { value: '2026-09' } });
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
    const box = within(dialog).getByLabelText('Payé le');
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
    expect(await screen.findByRole('button', { name: 'Valider la paie' }, T)).toBeDisabled();
    expect(screen.queryByRole('region', { name: 'Bulletins de paie' })).toBeNull();
    cleanup();
    renderAt(at('controle'), { get: () => posted(), first: [failure(payrollPayslipsList, 500, 'internal')] });
    const card = await screen.findByRole('region', { name: 'Bulletins de paie' }, T);
    expect(await within(card).findByRole('button', { name: /Réessayer/ }, T)).toBeInTheDocument();
  });

  it('Arabic: the payslip list and its buttons in Arabic', async () => {
    await setLanguage('ar');
    renderAt(at('controle'), { get: () => posted(), first: [fixture(payrollPayslipsList, SLIPS)] });
    expect(await screen.findByRole('list', { name: 'أوراق الأداء' }, T)).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: 'ورقة الأداء (PDF)' })).toHaveLength(2);
  });
});
