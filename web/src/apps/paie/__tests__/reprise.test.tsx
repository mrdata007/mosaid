// Reprise des cumuls (1177-1179) over an invented server (invented company, people and figures). The helpers (the form
// read into centimes with the server's rules, the CSV template and its reading, the refusals), and the screen: who is
// missing before the first run, a person's figures sent with the contract body, "no earlier pay", the CSV import, a
// locked person, Arabic right to left. The only pay ops called are this screen's.
import { mePermissions, payrollOpeningYtdList, payrollOpeningYtdNone, payrollOpeningYtdNoneAll, payrollOpeningYtdSet, type OpOutput } from '@erp/contract';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, describe, expect, it } from 'vitest';
import { ApiFailure } from '../../../api/errors';
import { createQueryClient } from '../../../api/query';
import { fixture, fixtureTransport, type FixtureEntry } from '../../../api/transport';
import { SessionGate } from '../../../auth/SessionGate';
import { setLanguage } from '../../../i18n';
import { appRoutes } from '../../../router';
import { ShellConfigProvider } from '../../../shell/context';
import { companyServer } from '../../fixtures';
import { csvTemplate, emptyOpeningForm, figuresOf, openingRefusalOf, openingYearOf, readOpeningCsv } from '../opening-logic';

type Person = OpOutput<typeof payrollOpeningYtdList>[number];
const E1 = '00000000-0000-4000-8000-00000000e001';
const E2 = '00000000-0000-4000-8000-00000000e002';
const E3 = '00000000-0000-4000-8000-00000000e003';
const E4 = '00000000-0000-4000-8000-00000000e004';
const RH = ['employees.view', 'wages.view', 'payroll.view', 'employees.edit', 'wages.edit', 'payroll.prepare', 'payroll.pay', 'payroll.declare'];
const T = { timeout: 10_000 };
const drift: string[] = [];

const person = (o: Partial<Person> = {}): Person => ({
  employeeId: E1, displayName: 'Salma Démo', idNumber: 'ZT504048', cnssNumber: '123456789', hiredOn: '2026-02-01', leftOn: null, locked: false,
  state: 'missing', opening: null, ...o,
});
const PEOPLE: Person[] = [
  person(),
  person({ employeeId: E2, displayName: 'Karim Démo', idNumber: 'BE123456', cnssNumber: null, hiredOn: '2019-05-01', state: 'missing' }),
  person({ employeeId: E3, displayName: 'Nadia Démo', idNumber: null, cnssNumber: '987654321', hiredOn: '2020-03-01', locked: true, state: 'entered',
    opening: { id: E3, version: 2, kind: 'amounts', monthsPaid: 6, grossCentimes: 12_000_000, grossTaxableCentimes: 12_000_000,
      fraisProCentimes: 1_749_996, netTaxableCentimes: 9_000_000, irCentimes: 2_000_000, daysDeclared: 156, familyDeductedCentimes: 50_000,
      exempt: { transport: 30_000 }, cnssEmployeeCentimes: 161_280, amoEmployeeCentimes: 271_200, cimrEmployeeCentimes: 0, insuranceEmployeeCentimes: 0,
      note: null, enteredAt: '2026-07-01T09:00:00Z', enteredByName: 'Samir Démo' } }),
];

function strict(e: FixtureEntry): FixtureEntry {
  return {
    op: e.op,
    answer: (input) => {
      const parsed = e.op.input.safeParse(input);
      if (!parsed.success) {
        drift.push(`${e.op.name}: ${parsed.error.message}`);
        return { status: 400, body: { code: 'invalid_input' } };
      }
      return e.answer(input);
    },
  };
}

function renderAt(path: string, o: { permissions?: string[]; people?: Person[] } = {}) {
  const transport = fixtureTransport([
    fixture(mePermissions, o.permissions ?? RH),
    ...[
      fixture(payrollOpeningYtdList, () => o.people ?? PEOPLE),
      fixture(payrollOpeningYtdSet, { id: E1 }),
      fixture(payrollOpeningYtdNone, { id: E2 }),
      fixture(payrollOpeningYtdNoneAll, { id: E1 }),
    ].map(strict),
    ...companyServer({ isOwner: true, payrollEnabled: true }),
  ], { 'GET /v1/web/session': { status: 200, body: { state: 'signed_in', displayName: 'Samir Démo' } } });
  const router = createMemoryRouter(appRoutes(), { initialEntries: [path] });
  render(
    <SessionGate transport={transport} queryClient={createQueryClient()}>
      <ShellConfigProvider>
        <RouterProvider router={router} />
      </ShellConfigProvider>
    </SessionGate>,
  );
  const calls = (name: string) => transport.calls.filter((c) => c.name === name);
  const opNames = () => transport.calls.map((c) => c.name).filter((n) => n.startsWith('payroll.'));
  return { user: userEvent.setup(), calls, opNames };
}

afterEach(async () => {
  cleanup();
  await setLanguage('fr');
  expect(drift.splice(0), 'the screen sent a body the contract refuses').toEqual([]);
});

const FULL = { ...emptyOpeningForm(), monthsPaid: '6', grossCentimes: '120 000,00', grossTaxableCentimes: '119 700', fraisProCentimes: '17 499,96',
  netTaxableCentimes: '95 000', irCentimes: '20 000,50', daysDeclared: '156', exemptTransport: '300', cnssEmployeeCentimes: '1 612,80',
  amoEmployeeCentimes: '5 587,24' };

describe('helpers', () => {
  it('the form: dirhams to centimes, empty optional fields are 0, the server rules said first', () => {
    const r = figuresOf(FULL);
    expect(r).toEqual({ ok: true, figures: { monthsPaid: 6, grossCentimes: 12_000_000, grossTaxableCentimes: 11_970_000, fraisProCentimes: 1_749_996,
      netTaxableCentimes: 9_500_000, irCentimes: 2_000_050, daysDeclared: 156, familyDeductedCentimes: 0, exempt: { transport: 30_000 },
      cnssEmployeeCentimes: 161_280, amoEmployeeCentimes: 558_724, cimrEmployeeCentimes: 0, insuranceEmployeeCentimes: 0 } });
    // Fable S2-1: the deductions declared (taxable - frais pro - net taxable = 7 200,04) within the contributions typed.
    expect(figuresOf({ ...FULL, amoEmployeeCentimes: '5 587,23' })).toMatchObject({ ok: false, problem: 'deductions_over_contributions' });
    expect(figuresOf({ ...FULL, monthsPaid: '12' })).toEqual({ ok: false, bad: ['monthsPaid'], problem: null });
    // B1 (review of #356): an Arabic decimal with 3 digits is refused, never read as thousands; with 2 digits it is read
    const badOf = (patch: Partial<typeof FULL>) => {
      const r = figuresOf({ ...FULL, ...patch });
      return 'bad' in r ? r.bad : [];
    };
    expect(badOf({ grossCentimes: '\u0661\u0662\u066b\u0665\u0660\u0660' })).toContain('grossCentimes');
    expect(badOf({ grossCentimes: '\u0661\u0662\u066b\u0665\u0660' })).not.toContain('grossCentimes');
    expect(badOf({ monthsPaid: '\u0666' })).not.toContain('monthsPaid');
    expect(figuresOf({ ...FULL, irCentimes: '' })).toEqual({ ok: false, bad: ['irCentimes'], problem: null });
    expect(figuresOf({ ...FULL, irCentimes: '12,345' })).toMatchObject({ ok: false, bad: ['irCentimes'] });
    expect(figuresOf({ ...FULL, grossTaxableCentimes: '130 000' })).toMatchObject({ ok: false, problem: 'taxable_over_gross' });
    expect(figuresOf({ ...FULL, exemptTransport: '301' })).toMatchObject({ ok: false, problem: 'exempt_over' });
    expect(figuresOf({ ...FULL, daysDeclared: '157' })).toMatchObject({ ok: false, problem: 'days_over' });
  });

  it('the CSV: the template lists who is left to enter; each line is a person and figures, or a reason', () => {
    const tpl = csvTemplate(PEOPLE);
    expect(tpl.split('\r\n')[0]).toBe('cin_ou_cnss;nom;mois;brut;brut_imposable;frais_pro;net_imposable;ir;jours_cnss;reductions_famille;exo_transport;exo_panier;exo_representation;exo_autres;cnss;amo;cimr;assurance');
    expect(tpl.split('\r\n').slice(1, 3)).toEqual(['ZT504048;Salma Démo;;;;;;;;;;;;;;;;', 'BE123456;Karim Démo;;;;;;;;;;;;;;;;']);
    const head = tpl.split('\r\n')[0]!;
    const csv = [head,
      'ZT 504048;Salma;6;120000,00;119700;17499,96;95000;20000,50;156;;300;;;;1612,80;5587,24;;',
      'BE123456;Karim;6;abc;;;;;;;;;;;;;;',
      'XX000000;Inconnu;6;1;1;0;1;0;0;;;;;;0;0;;',
      '987654321;Nadia;6;1;1;0;1;0;0;;;;;;0;0;;',
      'ZT504048;Salma encore;6;1;1;0;1;0;0;;;;;;0;0;;',
      'BE123456;trop court'].join('\n');
    const r = readOpeningCsv(csv, PEOPLE);
    expect(r.header).toBe(true);
    expect(r.lines[0]).toMatchObject({ line: 2, ok: true, employeeId: E1, figures: figuresOf(FULL).ok ? (figuresOf(FULL) as { figures: unknown }).figures : null });
    expect(r.lines.slice(1).map((l) => (l.ok ? 'ok' : l.error))).toEqual(['figures', 'unknown_person', 'locked', 'duplicate', 'columns']);
    expect(readOpeningCsv('nom;brut\nx;1', PEOPLE)).toEqual({ header: false, lines: [] });
  });

  it('refusals and the year', () => {
    expect(openingRefusalOf(new ApiFailure(409, 'opening_ytd_locked'))).toBe('opening_ytd_locked');
    expect(openingRefusalOf(new ApiFailure(400, 'opening_ytd_exempt_over'))).toBe('opening_ytd_exempt_over');
    expect(openingRefusalOf(new ApiFailure(409, 'phone_taken'))).toBe('other');
    expect(openingRefusalOf(new ApiFailure(502, 'internal'))).toBe('network');
    expect(openingYearOf('2026')).toBe(2026);
    expect(openingYearOf('abcd', new Date('2027-03-01T00:00:00Z'))).toBe(2027);
  });
});

describe('Reprise des cumuls', { timeout: 60_000 }, () => {
  it('names who is missing before the first run, states each person, locks a person with a posted payslip', async () => {
    const { opNames } = renderAt('/a/paie/reprise?y=2026');
    expect(await screen.findByText('2 à saisir avant la première paie : Salma Démo, Karim Démo', {}, T)).toBeInTheDocument();
    const list = screen.getByRole('list', { name: 'Salariés de l\'année' });
    // Salma (hired this year) and Karim (hired in 2019): both employed before the month, both refused by the first run.
    expect(within(list).getAllByText('À saisir')).toHaveLength(2);
    expect(within(list).getByText('Saisi')).toBeInTheDocument();
    expect(within(list).getByText(/Saisi par Samir Démo/)).toBeInTheDocument();
    expect(within(list).getByText('Une paie de cette année est validée : la reprise ne peut plus être modifiée.')).toBeInTheDocument();
    // Two people can be entered; the locked one has no button.
    expect(within(list).getAllByRole('button', { name: 'Saisir les cumuls' })).toHaveLength(2);
    expect(within(list).queryByRole('button', { name: 'Corriger' })).toBeNull();
    expect(opNames().every((n) => n.startsWith('payroll.opening_ytd_'))).toBe(true);
  });

  it('a person’s figures go with the contract body; "no earlier pay" for another', async () => {
    const { user, calls } = renderAt('/a/paie/reprise?y=2026');
    const list = await screen.findByRole('list', { name: 'Salariés de l\'année' }, T);
    await user.click(within(list).getAllByRole('button', { name: 'Saisir les cumuls' })[0]!);
    const form = await screen.findByRole('form', { name: 'Cumuls de Salma Démo' }, T);
    await user.type(within(form).getByLabelText('Mois payés'), '6');
    await user.click(within(form).getByRole('button', { name: 'Enregistrer' }));
    expect(await within(form).findByText('Vérifiez les champs en rouge.', {}, T)).toBeInTheDocument();
    expect(calls('payroll.opening_ytd_set')).toHaveLength(0);
    for (const [label, v] of [['Brut (exonérés compris)', '120000'], ['Brut imposable', '120000'], ['Frais professionnels', '17499,96'],
      ['Net imposable', '98175,24'], ['IR retenu', '20000'], ['Jours déclarés CNSS', '156'], ['CNSS salarié', '1612,80'], ['AMO salarié', '2712']] as const) {
      await user.type(within(form).getByLabelText(label), v);
    }
    await user.click(within(form).getByRole('button', { name: 'Enregistrer' }));
    await waitFor(() => expect(calls('payroll.opening_ytd_set')).toHaveLength(1), T);
    expect(calls('payroll.opening_ytd_set')[0]!.input).toMatchObject({ employeeId: E1, year: 2026, note: null,
      figures: { monthsPaid: 6, grossCentimes: 12_000_000, fraisProCentimes: 1_749_996, irCentimes: 2_000_000, daysDeclared: 156, exempt: {} } });
    await user.click(within(list).getAllByRole('button', { name: 'Aucune paie avant Mosaid' })[1]!);
    await waitFor(() => expect(calls('payroll.opening_ytd_none')).toHaveLength(1), T);
    expect(calls('payroll.opening_ytd_none')[0]!.input).toMatchObject({ employeeId: E2, year: 2026, note: null });
  });

  it('"no earlier pay before Mosaid" for everyone listed: one call, after a confirmation', async () => {
    // Fable S2-2: Omar left on 31 May, paid by the old payroll: listed as missing with his own button, never in the bulk.
    const leaver = person({ employeeId: E4, displayName: 'Omar Démo', idNumber: 'OM000001', hiredOn: '2018-01-01', leftOn: '2026-05-31' });
    const { user, calls } = renderAt('/a/paie/reprise?y=2026', { people: [...PEOPLE, leaver] });
    expect(await screen.findByText('3 à saisir avant la première paie : Salma Démo, Karim Démo, Omar Démo', {}, T)).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: 'Saisir les cumuls' })).toHaveLength(3);
    const button = await screen.findByRole('button', { name: 'Aucune paie avant Mosaid pour toutes les personnes listées' }, T);
    expect(button).toBeDisabled();
    await user.click(screen.getByLabelText(/Je confirme : ces 2 personne\(s\)/));
    await user.click(button);
    await waitFor(() => expect(calls('payroll.opening_ytd_none_all')).toHaveLength(1), T);
    expect(calls('payroll.opening_ytd_none_all')[0]!.input).toMatchObject({ year: 2026, employeeIds: [E1, E2], note: null });
  });

  it('view only: no entry, no import', async () => {
    renderAt('/a/paie/reprise?y=2026', { permissions: ['employees.view', 'wages.view', 'payroll.view'] });
    await screen.findByText('2 à saisir avant la première paie : Salma Démo, Karim Démo', {}, T);
    expect(screen.queryByRole('button', { name: 'Saisir les cumuls' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Aucune paie avant Mosaid pour toutes les personnes listées' })).toBeNull();
    expect(screen.queryByText('Import pour plusieurs salariés')).toBeNull();
  });

  it('Arabic, right to left', async () => {
    await setLanguage('ar');
    renderAt('/a/paie/reprise?y=2026');
    expect(await screen.findByText('2 بانتظار إدخال تراكماتهم قبل أول أجر: Salma Démo, Karim Démo', {}, T)).toBeInTheDocument();
    expect(document.documentElement.dir).toBe('rtl');
  });
});
