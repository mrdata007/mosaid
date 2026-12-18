// C4 "Coût horaire" (employees.set_wage, wages.edit): the typed amount in centimes (never computed), no button without
// wages.edit, a lost answer sent again with exactly the same body (the op sets one value: no event id in its input),
// "12.500" refused (never read as thousands), above 10 000 DH refused, 0 only after a second click, refusals in plain
// words, the dialog keyed by the employee.
import { employeesSetWage, mePermissions } from '@erp/contract';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { describe, expect, it } from 'vitest';
import { ApiFailure } from '../../../api/errors';
import { createQueryClient } from '../../../api/query';
import { failure, fixture, fixtureTransport, type FixtureEntry } from '../../../api/transport';
import { SessionGate } from '../../../auth/SessionGate';
import '../../../i18n';
import { appRoutes } from '../../../router';
import { ShellConfigProvider, type ViewRenderers } from '../../../shell/context';
import { FormView } from '../../../views/form/FormView';
import { ListView } from '../../../views/list/ListView';
import { companyServer } from '../../fixtures';
import { workerId, workersServer } from '../fixtures';
import { HourlyCostAction, wageInput, wageRefusalKey } from '../wage';

const VIEWS: ViewRenderers = {
  list: (p) => <ListView {...p} />,
  form: (p) => (p.action.form && p.recordId ? <FormView def={p.action.form} recordId={p.recordId} /> : null),
};
const RH = ['employees.view', 'employees.edit', 'wages.view', 'wages.edit'];

function renderAt(path: string, opts: { permissions?: string[]; first?: FixtureEntry[] } = {}) {
  const permissions = opts.permissions ?? RH;
  const w = workersServer({ permissions });
  const transport = fixtureTransport([...(opts.first ?? []), fixture(mePermissions, permissions), ...companyServer(), ...w.entries], {
    'GET /v1/web/session': { status: 200, body: { state: 'signed_in', displayName: 'Samir Démo' } },
  });
  const router = createMemoryRouter(appRoutes(), { initialEntries: [path] });
  render(
    <SessionGate transport={transport} queryClient={createQueryClient()}>
      <ShellConfigProvider views={VIEWS}>
        <RouterProvider router={router} />
      </ShellConfigProvider>
    </SessionGate>,
  );
  return { user: userEvent.setup(), calls: (name: string) => transport.calls.filter((c) => c.name === name) };
}

const FORM = `/a/employes/employes/${workerId(2)}`;

async function openDialog(user: ReturnType<typeof userEvent.setup>) {
  await user.click(await screen.findByRole('button', { name: 'Coût horaire' }, { timeout: 10_000 }));
  return screen.findByRole('dialog', { name: /^Coût horaire de / });
}

describe('hourly cost: input (pure)', () => {
  it('the typed amount in centimes; empty, garbage, negative and above the ceiling are not sent', () => {
    expect(wageInput(workerId(1), '85,50')).toEqual({ employeeId: workerId(1), hourlyCostCentimes: 8550 });
    // a dot then 3 digits is ambiguous here: refused (comma for the centimes)
    expect(wageInput(workerId(1), ' 1.200 ')).toBe('invalid');
    expect(wageInput(workerId(1), '12.500')).toBe('invalid');
    expect(wageInput(workerId(1), '85.500')).toBe('invalid');
    expect(wageInput(workerId(1), '85.5')).toEqual({ employeeId: workerId(1), hourlyCostCentimes: 8550 });
    // plausibility: 10 000 DH an hour at most
    expect(wageInput(workerId(1), '10000')).toEqual({ employeeId: workerId(1), hourlyCostCentimes: 1_000_000 });
    expect(wageInput(workerId(1), '10 001')).toBe('invalid');
    expect(wageInput(workerId(1), '0')).toEqual({ employeeId: workerId(1), hourlyCostCentimes: 0 });
    expect(wageInput(workerId(1), '  ')).toBe('required');
    expect(wageInput(workerId(1), 'abc')).toBe('invalid');
    expect(wageInput(workerId(1), '-5')).toBe('invalid');
    // the contract takes exactly these keys (no event id: the op sets one value)
    expect(employeesSetWage.input.safeParse(wageInput(workerId(1), '85,50')).success).toBe(true);
  });

  it('refusals said with the screen words', () => {
    expect(wageRefusalKey(new ApiFailure(0, 'network'))).toBe('wage.network');
    expect(wageRefusalKey(new ApiFailure(503, 'unavailable' as never))).toBe('wage.network');
    expect(wageRefusalKey(new ApiFailure(403, 'forbidden_role'))).toBe('wage.forbidden');
    expect(wageRefusalKey(new ApiFailure(404, 'not_found'))).toBe('wage.notFound');
    expect(wageRefusalKey(new Error('x'))).toBeUndefined();
  });
});

describe('hourly cost: dialog', { timeout: 60_000 }, () => {
  it('without wages.edit there is no "Coût horaire"', async () => {
    renderAt(FORM, { permissions: ['employees.view', 'employees.edit', 'wages.view'] });
    await screen.findByRole('tab', { name: 'Informations privées' }, { timeout: 10_000 });
    expect(screen.queryByRole('button', { name: 'Coût horaire' })).toBeNull();
  });

  it('a lost answer: the amount stays, the retry sends exactly the same body; then saved', async () => {
    const { user, calls } = renderAt(FORM, { first: [failure(employeesSetWage, 503, 'unavailable'), fixture(employeesSetWage, { ok: true })] });
    const d = await openDialog(user);
    // 2026-12-18 info sweep: the limit stays written; what the cost is used for is behind the "i"
    expect(within(d).getByText("La valeur actuelle n'est pas affichée : saisissez-en une nouvelle.", { exact: false })).toBeVisible();
    const usedFor = within(d).getByText(/utilisé pour le coût des projets/);
    expect(usedFor).not.toBeVisible();
    await user.click(within(d).getByRole('button', { name: 'Information : Coût horaire' }));
    expect(usedFor).toBeVisible();
    await user.click(within(d).getByRole('button', { name: 'Information : Coût horaire' }));
    await user.click(within(d).getByRole('button', { name: 'Enregistrer' }));
    expect(await within(d).findByText('Saisissez un montant.')).toBeInTheDocument();
    expect(calls('employees.set_wage')).toHaveLength(0);
    await user.type(within(d).getByLabelText('Coût horaire'), '85,50');
    await user.click(within(d).getByRole('button', { name: 'Enregistrer' }));
    expect(await within(d).findByText(/Pas de réponse du serveur/)).toBeInTheDocument();
    expect(within(d).getByLabelText('Coût horaire')).toHaveValue('85,50');
    await user.click(within(d).getByRole('button', { name: 'Enregistrer' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: /^Coût horaire de / })).toBeNull());
    const sent = calls('employees.set_wage').map((c) => c.input);
    expect(sent).toEqual([
      { employeeId: workerId(2), hourlyCostCentimes: 8550 },
      { employeeId: workerId(2), hourlyCostCentimes: 8550 },
    ]);
  });

  it('"12.500" and 10 001 are refused in the dialog; nothing is sent', async () => {
    const { user, calls } = renderAt(FORM);
    const d = await openDialog(user);
    await user.type(within(d).getByLabelText('Coût horaire'), '12.500');
    await user.click(within(d).getByRole('button', { name: 'Enregistrer' }));
    expect(await within(d).findByText(/utilisez la virgule/)).toBeInTheDocument();
    await user.clear(within(d).getByLabelText('Coût horaire'));
    await user.type(within(d).getByLabelText('Coût horaire'), '10 001');
    await user.click(within(d).getByRole('button', { name: 'Enregistrer' }));
    expect(await within(d).findByText(/10 000 DH par heure maximum/)).toBeInTheDocument();
    expect(calls('employees.set_wage')).toHaveLength(0);
  });

  it('0 is saved only after a second click on the sentence that says so', async () => {
    const { user, calls } = renderAt(FORM, { first: [fixture(employeesSetWage, { ok: true })] });
    const d = await openDialog(user);
    await user.type(within(d).getByLabelText('Coût horaire'), '0');
    await user.click(within(d).getByRole('button', { name: 'Enregistrer' }));
    expect(await within(d).findByText(/Coût horaire de 0 DH/)).toBeInTheDocument();
    expect(calls('employees.set_wage')).toHaveLength(0);
    await user.click(within(d).getByRole('button', { name: 'Enregistrer' }));
    await waitFor(() => expect(calls('employees.set_wage')).toHaveLength(1));
    expect(calls('employees.set_wage')[0]!.input).toEqual({ employeeId: workerId(2), hourlyCostCentimes: 0 });
  });

  it('the dialog is keyed by the employee (mounted with key = record id)', () => {
    const el = HourlyCostAction({ rec: { id: workerId(3) } as never, onClose: () => undefined });
    expect(el.key).toBe(workerId(3));
  });

  it('a refusal (403) is said; nothing else is sent', async () => {
    const { user, calls } = renderAt(FORM, { first: [failure(employeesSetWage, 403, 'forbidden_role')] });
    const d = await openDialog(user);
    await user.type(within(d).getByLabelText('Coût horaire'), '90');
    await user.click(within(d).getByRole('button', { name: 'Enregistrer' }));
    expect(await within(d).findByText("Vous n'avez pas le droit de modifier les salaires.")).toBeInTheDocument();
    expect(calls('employees.set_wage')).toHaveLength(1);
  });
});
