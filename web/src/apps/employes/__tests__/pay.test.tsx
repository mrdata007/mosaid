// Payroll C2: the "Paie" tab of an employee (payroll.view; changes with payroll.prepare). Invented people, invented
// RIBs. The tab is not drawn without payroll.view (and me.permissions has no payroll code while the company switch
// is off); the RIB is never shown back, only its last four digits; a lost answer is sent again with the same event
// id; French and Arabic (right to left).
import {
  mePermissions,
  payrollEmployeeProfile,
  payrollPayFactsSet,
  payrollPayTermsSet,
  payrollRibSet,
  type OpOutput,
} from '@erp/contract';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { describe, expect, it } from 'vitest';
import { ApiFailure } from '../../../api/errors';
import { createQueryClient } from '../../../api/query';
import { failure, fixture, fixtureTransport, type FixtureEntry } from '../../../api/transport';
import { SessionGate } from '../../../auth/SessionGate';
import { setLanguage } from '../../../i18n';
import { appRoutes } from '../../../router';
import { ShellConfigProvider, type ViewRenderers } from '../../../shell/context';
import { FormView } from '../../../views/form/FormView';
import { companyServer } from '../../fixtures';
import { workerId, workersServer } from '../fixtures';
import { factsInput, isGerant, payRefusalKey, rowInEffect, termsInput, todayIso } from '../pay';

const VIEWS: ViewRenderers = {
  form: (p) => (p.action.form && p.recordId ? <FormView def={p.action.form} recordId={p.recordId} /> : null),
};
const RH = ['employees.view', 'employees.edit', 'wages.view', 'wages.edit'];
const PAY_VIEW = [...RH, 'payroll.view'];
const PAY_EDIT = [...PAY_VIEW, 'payroll.prepare'];
const RIB = '011780000012345678901296';
const EMP = workerId(1);
const FORM = `/a/employes/employes/${EMP}`;
const month = todayIso().slice(0, 7);

type Profile = OpOutput<typeof payrollEmployeeProfile>;
const PROFILE: Profile = {
  terms: [{
    id: '00000000-0000-4000-8000-000000009001', validFrom: '2026-01-01', payBasis: 'mois', amountCentimes: 650_000,
    timeSource: 'manual', seniorityStart: '2019-05-01', cimrMember: false, contractKind: 'cdi', payProfile: 'salarie', cnssSubject: true,
  }],
  facts: [{
    id: '00000000-0000-4000-8000-000000009002', validFrom: '2026-01-01', dependents: 2, maritalStatus: 'marie',
    address: null, payMethod: 'virement', ribLast4: '4321', ribChangedAt: '2026-01-05T09:00:00.000Z',
  }],
};

function renderAt(permissions: string[], first: FixtureEntry[] = [], profile: Profile = PROFILE, owner = true) {
  const w = workersServer({ permissions });
  const transport = fixtureTransport([
    ...first, fixture(mePermissions, permissions), fixture(payrollEmployeeProfile, profile),
    fixture(payrollPayTermsSet, { id: '00000000-0000-4000-8000-000000009101' }),
    fixture(payrollPayFactsSet, { id: '00000000-0000-4000-8000-000000009102' }),
    fixture(payrollRibSet, { id: '00000000-0000-4000-8000-000000009103' }),
    ...companyServer({ isOwner: owner }), ...w.entries,
  ], { 'GET /v1/web/session': { status: 200, body: { state: 'signed_in', displayName: 'Samir Démo' } } });
  const router = createMemoryRouter(appRoutes(), { initialEntries: [FORM] });
  render(
    <SessionGate transport={transport} queryClient={createQueryClient()}>
      <ShellConfigProvider views={VIEWS}>
        <RouterProvider router={router} />
      </ShellConfigProvider>
    </SessionGate>,
  );
  return { user: userEvent.setup(), calls: (name: string) => transport.calls.filter((c) => c.name === name) };
}

async function openTab(user: ReturnType<typeof userEvent.setup>, name = 'Paie') {
  await user.click(await screen.findByRole('tab', { name }, { timeout: 10_000 }));
}

describe('pay tab: inputs (pure)', () => {
  it('sends the typed amount in centimes from the first of the chosen month; refuses garbage and a dot-thousands amount', () => {
    const d = { month: '2026-03', payBasis: 'mois' as const, amount: '6 500,00', timeSource: 'manual' as const, contractKind: 'cdi' as const, seniorityStart: '', cimrMember: false };
    expect(termsInput(EMP, d, 'e')).toEqual({
      clientEventId: 'e', employeeId: EMP, validFrom: '2026-03-01', payBasis: 'mois', amountCentimes: 650_000, timeSource: 'manual',
      seniorityStart: null, cimrMember: false, contractKind: 'cdi',
    });
    expect(termsInput(EMP, { ...d, amount: '6.500' }, 'e')).toBe('pay.errors.amountInvalid');
    expect(termsInput(EMP, { ...d, amount: '0' }, 'e')).toBe('pay.errors.amountInvalid');
    expect(termsInput(EMP, { ...d, amount: ' ' }, 'e')).toBe('pay.errors.required');
    const f = { month: '2026-03', dependents: '3', maritalStatus: null, address: '  ', payMethod: 'especes' as const };
    expect(factsInput(EMP, f, 'e')).toMatchObject({ validFrom: '2026-03-01', dependents: 3, address: null, payMethod: 'especes' });
    expect(factsInput(EMP, { ...f, dependents: '21' }, 'e')).toBe('pay.errors.dependentsInvalid');
    expect(factsInput(EMP, { ...f, dependents: '-1' }, 'e')).toBe('pay.errors.dependentsInvalid');
  });

  it('picks the row in effect (rows come newest first) and says refusals in this screen\'s words', () => {
    const rows = [{ validFrom: '2099-01-01' }, { validFrom: '2026-02-01' }, { validFrom: '2026-01-01' }];
    expect(rowInEffect(rows, '2026-11-30')).toEqual({ validFrom: '2026-02-01' });
    expect(rowInEffect(rows, '2025-12-31')).toBeNull();
    expect(payRefusalKey(new ApiFailure(0, 'network'))).toBe('pay.errors.network');
    expect(payRefusalKey(new ApiFailure(403, 'forbidden_role'))).toBe('pay.errors.forbidden');
    expect(payRefusalKey(new ApiFailure(401, 'pin_required'))).toBe('pay.errors.pinRequired');
  });
});

describe('pay tab', { timeout: 60_000 }, () => {
  it('is not drawn without payroll.view, and no pay is asked from the server', async () => {
    const { calls } = renderAt(RH);
    await screen.findByRole('tab', { name: 'Informations privées' }, { timeout: 10_000 });
    expect(screen.queryByRole('tab', { name: 'Paie' })).toBeNull();
    expect(calls('payroll.employee_profile')).toHaveLength(0);
  });

  it('payroll.view: shows the stored terms and facts, the RIB as its last four digits, and no button to change them', async () => {
    const { user } = renderAt(PAY_VIEW);
    await openTab(user);
    const panel = await screen.findByRole('tabpanel');
    expect(await within(panel).findByText('Salaire de base par mois')).toBeInTheDocument();
    expect(within(panel).getByText(/6\s?500,00/)).toBeInTheDocument();
    expect(within(panel).getByText('•••• 4321')).toBeInTheDocument();
    expect(within(panel).getByText('Marié ou mariée')).toBeInTheDocument();
    expect(within(panel).queryByRole('button', { name: 'Changer le RIB' })).toBeNull();
    expect(within(panel).queryByRole('button', { name: 'Modifier les conditions' })).toBeNull();
  });

  it('an employee without pay terms says so; a refused read is said in plain words', async () => {
    const { user } = renderAt(PAY_EDIT, [], { terms: [], facts: [] });
    await openTab(user);
    expect(await screen.findByText('Pas encore de conditions de paie pour cet employé.')).toBeInTheDocument();
    expect(screen.getByText('Pas encore de situation familiale ni de mode de paiement.')).toBeInTheDocument();
    cleanup();
    const again = renderAt(PAY_EDIT, [failure(payrollEmployeeProfile, 403, 'forbidden_role')]);
    await openTab(again.user);
    expect(await screen.findByText("Vous n'avez pas le droit de voir ou de modifier la paie. Demandez au propriétaire.")).toBeInTheDocument();
  });

  it('payroll.prepare: a lost answer is sent again with the same event id; a changed amount gets a new one', async () => {
    const { user, calls } = renderAt(PAY_EDIT, [failure(payrollPayTermsSet, 503, 'unavailable'), failure(payrollPayTermsSet, 503, 'unavailable')]);
    await openTab(user);
    await user.click(await screen.findByRole('button', { name: 'Modifier les conditions' }));
    const d = await screen.findByRole('dialog', { name: /^Conditions de paie de / });
    const amount = within(d).getByLabelText('Salaire de base par mois');
    await user.clear(amount);
    await user.type(amount, '7 000');
    await user.click(within(d).getByRole('button', { name: 'Enregistrer' }));
    expect(await within(d).findByText(/Vos saisies sont conservées/)).toBeInTheDocument();
    await user.click(within(d).getByRole('button', { name: 'Enregistrer' }));
    await waitFor(() => expect(calls('payroll.pay_terms_set')).toHaveLength(2));
    await user.clear(amount);
    await user.type(amount, '7 100');
    await user.click(within(d).getByRole('button', { name: 'Enregistrer' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: /^Conditions de paie de / })).toBeNull());
    const sent = calls('payroll.pay_terms_set').map((c) => c.input as Record<string, unknown>);
    expect(sent[0]).toMatchObject({ employeeId: EMP, validFrom: `${month}-01`, payBasis: 'mois', amountCentimes: 700_000, contractKind: 'cdi' });
    expect(sent[1]!.clientEventId).toBe(sent[0]!.clientEventId);
    expect(sent[2]).toMatchObject({ amountCentimes: 710_000 });
    expect(sent[2]!.clientEventId).not.toBe(sent[0]!.clientEventId);
  });

  it('changing the RIB: a wrong key is refused on the phone, the 24 digits only are sent, never shown back', async () => {
    const { user, calls } = renderAt(PAY_EDIT);
    await openTab(user);
    await user.click(await screen.findByRole('button', { name: 'Changer le RIB' }));
    const d = await screen.findByRole('dialog', { name: /^RIB de / });
    const field = within(d).getByLabelText('RIB');
    await user.type(field, '0117 8000 0012 3456 7890 1297');
    await user.click(within(d).getByRole('button', { name: 'Enregistrer' }));
    expect(await within(d).findByText(/RIB non valide/)).toBeInTheDocument();
    expect(calls('payroll.rib_set')).toHaveLength(0);
    await user.clear(field);
    await user.type(field, '0117 8000 0012 3456 7890 1296');
    await user.click(within(d).getByRole('button', { name: 'Enregistrer' }));
    await waitFor(() => expect(calls('payroll.rib_set')).toHaveLength(1));
    expect(calls('payroll.rib_set')[0]!.input).toMatchObject({ employeeId: EMP, rib: RIB });
    await waitFor(() => expect(screen.queryByRole('dialog', { name: /^RIB de / })).toBeNull());
    expect(screen.queryByText(RIB)).toBeNull();
  });

  it('family situation: dependents and pay method from the chosen month, no RIB in that write', async () => {
    const { user, calls } = renderAt(PAY_EDIT);
    await openTab(user);
    await user.click(await screen.findByRole('button', { name: 'Modifier la situation' }));
    const d = await screen.findByRole('dialog', { name: /^Situation de / });
    await user.clear(within(d).getByLabelText('Personnes à charge'));
    await user.type(within(d).getByLabelText('Personnes à charge'), '3');
    await user.selectOptions(within(d).getByLabelText('Mode de paiement'), 'especes');
    await user.click(within(d).getByRole('button', { name: 'Enregistrer' }));
    await waitFor(() => expect(calls('payroll.pay_facts_set')).toHaveLength(1));
    const input = calls('payroll.pay_facts_set')[0]!.input as Record<string, unknown>;
    expect(input).toMatchObject({ validFrom: `${month}-01`, dependents: 3, maritalStatus: 'marie', payMethod: 'especes' });
    expect(Object.keys(input)).not.toContain('rib');
  });

  it('in Arabic: the tab, the sections and the masked RIB, right to left', async () => {
    await setLanguage('ar');
    try {
      const { user } = renderAt(PAY_EDIT);
      await openTab(user, 'أداء الأجور');
      expect(await screen.findByText('شروط الأجر')).toBeInTheDocument();
      expect(screen.getByText('الوضعية وطريقة الأداء')).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'تغيير RIB' })).toBeInTheDocument();
      expect(screen.getByText('•••• 4321')).toHaveAttribute('dir', 'ltr');
      expect(document.documentElement.dir).toBe('rtl');
    } finally {
      cleanup();
      await setLanguage('fr');
    }
  });

  it('uses the app month picker (FR + AR), never the browser <input type="month">', async () => {
    const { user, calls } = renderAt(PAY_EDIT);
    await openTab(user);
    await user.click(await screen.findByRole('button', { name: 'Modifier les conditions' }));
    const termsDlg = await screen.findByRole('dialog', { name: /^Conditions de paie de / });
    expect(termsDlg.querySelector('input[type="month"]')).toBeNull();
    await user.selectOptions(within(termsDlg).getByLabelText('À partir du mois'), '02');
    const yearBox = within(termsDlg).getByLabelText('Année');
    await user.clear(yearBox);
    await user.type(yearBox, '2027');
    const amountBox = within(termsDlg).getByLabelText('Salaire de base par mois');
    await user.clear(amountBox);
    await user.type(amountBox, '8000');
    await user.click(within(termsDlg).getByRole('button', { name: 'Enregistrer' }));
    await waitFor(() => expect(calls('payroll.pay_terms_set')).toHaveLength(1));
    expect(calls('payroll.pay_terms_set')[0]!.input).toMatchObject({ validFrom: '2027-02-01' });

    await setLanguage('ar');
    try {
      await user.click(screen.getByRole('button', { name: 'تعديل الوضعية' }));
      const factsDlg = await screen.findByRole('dialog', { name: /^وضعية / });
      expect(factsDlg.querySelector('input[type="month"]')).toBeNull();
      const arMonth = within(factsDlg).getByLabelText('ابتداءً من شهر');
      expect(within(arMonth).getByRole('option', { name: 'يناير' })).toBeInTheDocument();
      await user.selectOptions(arMonth, '04');
      await user.click(within(factsDlg).getByRole('button', { name: 'حفظ' }));
      await waitFor(() => expect(calls('payroll.pay_facts_set')).toHaveLength(1));
      expect((calls('payroll.pay_facts_set')[0]!.input as Record<string, unknown>).validFrom).toMatch(/^\d{4}-04-01$/);
    } finally {
      await setLanguage('fr');
    }
  });
});

// W4-2: the seniority reference date (C11 / D5) and the gérant's confidential profile with its CNSS switch (C23).
describe('pay tab W4-2: seniority reference date, gérant profile', { timeout: 60_000 }, () => {
  const GERANT: Profile = { ...PROFILE, terms: [{ ...PROFILE.terms[0]!, payProfile: 'gerant', cnssSubject: false, amountCentimes: 2_000_000 }] };

  it('sends the profile and the switch only when the owner chose them; a salaried row is always subject', () => {
    const d = { month: '2026-03', payBasis: 'mois' as const, amount: '20 000,00', timeSource: 'manual' as const, contractKind: 'cdi' as const, seniorityStart: '2021-06-20', cimrMember: false };
    expect(termsInput(EMP, { ...d, payProfile: 'gerant', cnssSubject: false }, 'e')).toMatchObject({ payProfile: 'gerant', cnssSubject: false, seniorityStart: '2021-06-20' });
    expect(termsInput(EMP, { ...d, payProfile: 'salarie', cnssSubject: false }, 'e')).toMatchObject({ payProfile: 'salarie', cnssSubject: true });
    const none = termsInput(EMP, d, 'e') as Record<string, unknown>;
    expect(Object.keys(none)).not.toContain('payProfile');
    expect(Object.keys(none)).not.toContain('cnssSubject');
    expect(isGerant(GERANT.terms)).toBe(true);
    expect(isGerant(PROFILE.terms)).toBe(false);
  });

  it('the card names the reference date, the hire date when it is the same, and no date as no seniority bonus', async () => {
    const { user } = renderAt(PAY_VIEW);
    await openTab(user);
    const panel = await screen.findByRole('tabpanel');
    expect(await within(panel).findByText('Date de référence ancienneté')).toBeInTheDocument();
    expect(within(panel).getByText('Profil de paie')).toBeInTheDocument();
    expect(within(panel).getByText('Salarié')).toBeInTheDocument();
    expect(within(panel).queryByText('Assujetti CNSS')).toBeNull();
    cleanup();
    const none = renderAt(PAY_VIEW, [], { ...PROFILE, terms: [{ ...PROFILE.terms[0]!, seniorityStart: null }] });
    await openTab(none.user);
    expect(await screen.findByText("Aucune : pas de prime d'ancienneté")).toBeInTheDocument();
  });

  it('the owner makes someone gérant outside the CNSS: both are sent with the reference date', async () => {
    const { user, calls } = renderAt(PAY_EDIT);
    await openTab(user);
    await user.click(await screen.findByRole('button', { name: 'Modifier les conditions' }));
    const d = await screen.findByRole('dialog', { name: /^Conditions de paie de / });
    // 2026-12-18 info sweep: the rule stays written; how the date is proposed is behind the "i"
    expect(within(d).getByText("Le nouveau taux vaut pour tout le mois de l'anniversaire. Vide : pas de prime d'ancienneté.")).toBeVisible();
    const proposed = within(d).getByText(/Proposée : la date d'embauche/);
    expect(proposed).not.toBeVisible();
    await user.click(within(d).getByRole('button', { name: 'Information : Date de référence ancienneté' }));
    expect(proposed).toBeVisible();
    await user.click(within(d).getByRole('button', { name: 'Information : Date de référence ancienneté' }));
    expect(within(d).getByText('Profil confidentiel : seul le propriétaire modifie ses conditions.')).toBeVisible();
    await user.click(within(d).getByRole('button', { name: 'Information : Profil de paie' }));
    expect(within(d).getByText(/sur le compte des rémunérations des gérants \(61715 par défaut\)/)).toBeVisible();
    await user.click(within(d).getByRole('button', { name: 'Information : Profil de paie' }));
    expect(within(d).queryByLabelText('Assujetti CNSS')).toBeNull();
    await user.selectOptions(within(d).getByLabelText('Profil de paie'), 'gerant');
    const cnss = within(d).getByLabelText('Assujetti CNSS');
    expect(cnss).toBeChecked();
    expect(within(d).getByText(/aucun jour déclaré à la CNSS/)).toBeInTheDocument();
    await user.click(cnss);
    await user.click(within(d).getByRole('button', { name: 'Enregistrer' }));
    await waitFor(() => expect(calls('payroll.pay_terms_set')).toHaveLength(1));
    expect(calls('payroll.pay_terms_set')[0]!.input).toMatchObject({ payProfile: 'gerant', cnssSubject: false, seniorityStart: '2019-05-01' });
  });

  it("RH (not the owner) sees the gérant's terms but cannot change them; for others RH sends no profile (the server keeps it)", async () => {
    const { user } = renderAt(PAY_EDIT, [], GERANT, false);
    await openTab(user);
    const panel = await screen.findByRole('tabpanel');
    expect(await within(panel).findByText('Gérant (confidentiel)')).toBeInTheDocument();
    expect(within(panel).getByText('Assujetti CNSS')).toBeInTheDocument();
    expect(within(panel).getByText('Profil confidentiel du gérant : seul le propriétaire modifie ces conditions.')).toBeInTheDocument();
    expect(within(panel).queryByRole('button', { name: 'Modifier les conditions' })).toBeNull();
    // Facts and RIB are not the confidential part: RH keeps them.
    expect(within(panel).getByRole('button', { name: 'Modifier la situation' })).toBeInTheDocument();
    cleanup();
    const rh = renderAt(PAY_EDIT, [], PROFILE, false);
    await openTab(rh.user);
    await rh.user.click(await screen.findByRole('button', { name: 'Modifier les conditions' }));
    const d = await screen.findByRole('dialog', { name: /^Conditions de paie de / });
    expect(within(d).queryByLabelText('Profil de paie')).toBeNull();
    await rh.user.click(within(d).getByRole('button', { name: 'Enregistrer' }));
    await waitFor(() => expect(rh.calls('payroll.pay_terms_set')).toHaveLength(1));
    const sent = rh.calls('payroll.pay_terms_set')[0]!.input as Record<string, unknown>;
    expect(Object.keys(sent)).not.toContain('payProfile');
    expect(Object.keys(sent)).not.toContain('cnssSubject');
  });

  // Fable review of #252 (MUST): the hire date is proposed for a first row only.
  it('an existing row without a reference date stays without one when the amount changes; a first row proposes the hire date', async () => {
    const { user, calls } = renderAt(PAY_EDIT, [], { ...PROFILE, terms: [{ ...PROFILE.terms[0]!, seniorityStart: null }] });
    await openTab(user);
    await user.click(await screen.findByRole('button', { name: 'Modifier les conditions' }));
    let d = await screen.findByRole('dialog', { name: /^Conditions de paie de / });
    const amount = within(d).getByLabelText('Salaire de base par mois');
    await user.clear(amount);
    await user.type(amount, '7 000');
    await user.click(within(d).getByRole('button', { name: 'Enregistrer' }));
    await waitFor(() => expect(calls('payroll.pay_terms_set')).toHaveLength(1));
    expect(calls('payroll.pay_terms_set')[0]!.input).toMatchObject({ amountCentimes: 700_000, seniorityStart: null });
    cleanup();
    // No pay terms yet: the hire date of the employee (2025-01-01 in the fixture) is proposed.
    const first = renderAt(PAY_EDIT, [], { terms: [], facts: [] });
    await openTab(first.user);
    await first.user.click(await screen.findByRole('button', { name: 'Modifier les conditions' }));
    d = await screen.findByRole('dialog', { name: /^Conditions de paie de / });
    await first.user.type(within(d).getByLabelText('Salaire de base par mois'), '5 000');
    await first.user.click(within(d).getByRole('button', { name: 'Enregistrer' }));
    await waitFor(() => expect(first.calls('payroll.pay_terms_set')).toHaveLength(1));
    expect(first.calls('payroll.pay_terms_set')[0]!.input).toMatchObject({ seniorityStart: '2025-01-01' });
  });

  // Fable review of #252 (SHOULD): the owner's dialog shows the profile of the CHOSEN month and sends it only when touched.
  it("the owner's dialog shows the chosen month's profile and sends none unless touched: never 'salarié' over a gérant row", async () => {
    const rows: Profile['terms'] = [
      { ...PROFILE.terms[0]!, id: '00000000-0000-4000-8000-000000009011', validFrom: '2099-01-01', payProfile: 'gerant', cnssSubject: false },
      PROFILE.terms[0]!,
    ];
    const { user, calls } = renderAt(PAY_EDIT, [], { ...PROFILE, terms: rows });
    await openTab(user);
    await user.click(await screen.findByRole('button', { name: 'Modifier les conditions' }));
    const d = await screen.findByRole('dialog', { name: /^Conditions de paie de / });
    expect(within(d).getByLabelText('Profil de paie')).toHaveValue('salarie');
    // Drive the custom month picker (W4-8) like a user: pick the month, then type the year.
    await user.selectOptions(within(d).getByLabelText('À partir du mois'), '01');
    const yearBox = within(d).getByLabelText('Année');
    await user.clear(yearBox);
    await user.type(yearBox, '2099');
    expect(within(d).getByLabelText('Profil de paie')).toHaveValue('gerant');
    expect(within(d).getByLabelText('Assujetti CNSS')).not.toBeChecked();
    const amount = within(d).getByLabelText('Salaire de base par mois');
    await user.clear(amount);
    await user.type(amount, '21 000');
    await user.click(within(d).getByRole('button', { name: 'Enregistrer' }));
    await waitFor(() => expect(calls('payroll.pay_terms_set')).toHaveLength(1));
    const sent = calls('payroll.pay_terms_set')[0]!.input as Record<string, unknown>;
    expect(sent).toMatchObject({ validFrom: '2099-01-01', amountCentimes: 2_100_000 });
    expect(Object.keys(sent)).not.toContain('payProfile');
    expect(Object.keys(sent)).not.toContain('cnssSubject');
  });

  it('the owner ticking the switch alone sends the kept gérant profile with it', async () => {
    const { user, calls } = renderAt(PAY_EDIT, [], GERANT);
    await openTab(user);
    await user.click(await screen.findByRole('button', { name: 'Modifier les conditions' }));
    const d = await screen.findByRole('dialog', { name: /^Conditions de paie de / });
    expect(within(d).getByLabelText('Profil de paie')).toHaveValue('gerant');
    await user.click(within(d).getByLabelText('Assujetti CNSS'));
    await user.click(within(d).getByRole('button', { name: 'Enregistrer' }));
    await waitFor(() => expect(calls('payroll.pay_terms_set')).toHaveLength(1));
    expect(calls('payroll.pay_terms_set')[0]!.input).toMatchObject({ payProfile: 'gerant', cnssSubject: true });
  });

  it('in Arabic: the reference date and the profile, right to left', async () => {
    await setLanguage('ar');
    try {
      const { user } = renderAt(PAY_VIEW, [], GERANT);
      await openTab(user, 'أداء الأجور');
      expect(await screen.findByText('تاريخ مرجع الأقدمية')).toBeInTheDocument();
      expect(screen.getByText('مسير (سري)')).toBeInTheDocument();
      expect(screen.getByText('خاضع للضمان الاجتماعي')).toBeInTheDocument();
      expect(document.documentElement.dir).toBe('rtl');
    } finally {
      cleanup();
      await setLanguage('fr');
    }
  });
});
