// 0197 on the partner form (Clients; Fournisseurs reuses the same fields): RC, ville du RC, patente; the shared
// rule of contract legal-ids.ts. An unusual length is a French warning under the field and saving stays allowed;
// a refused value (letters, outside the bounds) blocks the save before any call.
import { mePermissions } from '@erp/contract';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { describe, expect, it } from 'vitest';
import { createQueryClient } from '../../../api/query';
import { fixture, fixtureTransport } from '../../../api/transport';
import { SessionGate } from '../../../auth/SessionGate';
import '../../../i18n';
import { appRoutes } from '../../../router';
import { ShellConfigProvider, type ViewRenderers } from '../../../shell/context';
import { FormView } from '../../../views/form/FormView';
import { chatterServer } from '../../chatter-fixtures';
import { changedFields, createInput, legalIdErrors, legalIdFieldHint, touchesLegal, type CustomerDraft } from '../clients.form';
import { demoCustomers } from '../clients.fixtures';
import { salesServer } from '../fixtures';

const VIEWS: ViewRenderers = {
  list: () => null,
  kanban: () => null,
  form: (p) => (p.action.form && p.recordId ? <FormView def={p.action.form} recordId={p.recordId} /> : null),
};

function renderAt(path: string) {
  const server = salesServer();
  const transport = fixtureTransport([fixture(mePermissions, ['sales.view', 'partners.view', 'partners.edit']), ...server.entries, ...chatterServer().entries], {
    'GET /v1/web/session': { status: 200, body: { state: 'signed_in', displayName: 'Samir' } },
  });
  const router = createMemoryRouter(appRoutes(), { initialEntries: [path] });
  render(
    <SessionGate transport={transport} queryClient={createQueryClient()}>
      <ShellConfigProvider views={VIEWS}>
        <RouterProvider router={router} />
      </ShellConfigProvider>
    </SessionGate>,
  );
  return { user: userEvent.setup(), server };
}

const FIRST = demoCustomers()[0]!;
const draft = (over: Partial<CustomerDraft> = {}): CustomerDraft => ({
  kind: 'company',
  name: 'Atlas',
  legalName: '',
  ice: '',
  taxId: '',
  tradeRegister: '',
  tradeRegisterCity: '',
  professionalTax: '',
  address: '',
  city: '',
  phone: '',
  paymentTermsDays: '',
  ...over,
});

describe('legal-id helpers of the partner form', () => {
  it('hint: refusal, else soft warning, else nothing; RC city missing warned', () => {
    expect(legalIdFieldHint(draft({ tradeRegister: '4567' }), 'tradeRegister')).toBeNull();
    expect(legalIdFieldHint(draft({ tradeRegister: '123456789' }), 'tradeRegister')).toBe("RC inhabituel : 9 chiffres (d'habitude 2 à 7). Vérifiez le numéro.");
    expect(legalIdFieldHint(draft({ tradeRegister: 'RC 12' }), 'tradeRegister')).toBe('RC : uniquement des chiffres (1 à 10).');
    expect(legalIdFieldHint(draft({ taxId: '123456789' }), 'taxId')).toMatch(/^IF inhabituel/);
    expect(legalIdFieldHint(draft({ professionalTax: '50123456' }), 'professionalTax')).toBeNull();
    expect(legalIdFieldHint(draft({ ice: '1234' }), 'ice')).toBe("L'ICE doit avoir 15 chiffres.");
    expect(legalIdFieldHint(draft({ tradeRegister: '4567' }), 'tradeRegisterCity')).toMatch(/^RC sans ville/);
    expect(legalIdFieldHint(draft({ tradeRegister: '4567', tradeRegisterCity: 'Fès' }), 'tradeRegisterCity')).toBeNull();
  });

  it('errors: only the hard rule blocks (an unusual length does not)', () => {
    expect(legalIdErrors(draft({ tradeRegister: '123456789', taxId: '1234567890' }))).toEqual({});
    expect(legalIdErrors(draft({ tradeRegister: 'abc', taxId: '12345', professionalTax: '1234', ice: '12' }))).toEqual({
      tradeRegister: 'invalidNumber',
      taxId: 'invalidNumber',
      professionalTax: 'invalidNumber',
      ice: 'invalidNumber',
    });
  });

  it('create / update send RC, city, patente; they are legal keys (Checker)', () => {
    expect(createInput(draft({ tradeRegister: ' 4567 ', tradeRegisterCity: 'Fès', professionalTax: '50123456' })).legal).toEqual({
      isCompany: true,
      tradeRegister: '4567',
      tradeRegisterCity: 'Fès',
      professionalTax: '50123456',
    });
    const rec = { ...FIRST, checkStatus: 'approved' as const };
    const base = draft({ name: FIRST.name, legalName: FIRST.legalName ?? '', ice: FIRST.ice ?? '', tradeRegister: '12345', tradeRegisterCity: 'Marrakech', address: FIRST.address ?? '', city: FIRST.city ?? '', phone: FIRST.phone ?? '', paymentTermsDays: '30' });
    expect(changedFields(base, rec)).toEqual({});
    expect(changedFields({ ...base, professionalTax: '50123456' }, rec)).toEqual({ professionalTax: '50123456' });
    expect(touchesLegal({ tradeRegister: '1' })).toBe(true);
    expect(touchesLegal({ tradeRegisterCity: 'Fès' })).toBe(true);
    expect(touchesLegal({ professionalTax: '1' })).toBe(true);
  });
});

describe('customer form: the RC field', () => {
  it('label "RC"; an unusual RC shows the French warning and still saves; letters are refused before any call', async () => {
    const { user, server } = renderAt(`/a/ventes/clients/${FIRST.id}`);
    const rc = await screen.findByRole('textbox', { name: 'RC' }, { timeout: 15000 });
    expect(rc).toHaveValue('12345');
    expect(screen.getByRole('textbox', { name: 'Patente (TP)' })).toHaveValue('');
    await user.clear(rc);
    await user.type(rc, 'RC12');
    expect(await screen.findByText('RC : uniquement des chiffres (1 à 10).')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Enregistrer manuellement' }));
    await waitFor(() => expect(screen.getAllByRole('alert').length).toBeGreaterThan(0));
    expect(server.customers.updates).toHaveLength(0);
    await user.clear(rc);
    await user.type(rc, '123456789');
    expect(await screen.findByText("RC inhabituel : 9 chiffres (d'habitude 2 à 7). Vérifiez le numéro.")).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Enregistrer manuellement' }));
    await waitFor(() => expect(server.customers.updates).toEqual([{ customerId: FIRST.id, fields: { tradeRegister: '123456789' } }]));
  });
});
