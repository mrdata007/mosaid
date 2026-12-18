// Ventes › Clients › tab "E-mails" (design 2026-11-20; plan Task 10): the customer's address, language and
// "no automatic e-mails"; read for partners.view, saved by customers.set_mail with partners.edit.
import { customersGetMail, customersSetMail, mePermissions } from '@erp/contract';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { createQueryClient } from '../../../api/query';
import { failure, fixture, fixtureTransport } from '../../../api/transport';
import { SessionGate } from '../../../auth/SessionGate';
import { PermissionsProvider } from '../../../shell/context';
import { CustomerMailPanel } from '../CustomerMailPanel';

const SESSION = { 'GET /v1/web/session': { status: 200, body: { state: 'signed_in', displayName: 'Samir Démo' } } };
const ID = '22222222-2222-4222-8222-222222222222';

function mount(o: { codes?: string[]; refuse?: boolean } = {}) {
  const transport = fixtureTransport(
    [
      fixture(mePermissions, o.codes ?? ['partners.view', 'partners.edit']),
      fixture(customersGetMail, { email: 'ancien@exemple.ma', language: 'fr', optedOut: false }),
      o.refuse ? failure(customersSetMail, 400, 'invalid_input') : fixture(customersSetMail, { ok: true }),
    ],
    SESSION,
  );
  render(
    <SessionGate transport={transport} queryClient={createQueryClient()}>
      <PermissionsProvider>
        <CustomerMailPanel rec={{ id: ID }} />
      </PermissionsProvider>
    </SessionGate>,
  );
  return { user: userEvent.setup(), calls: (name: string) => transport.calls.filter((c) => c.name === name).map((c) => c.input) };
}

describe('customer e-mail tab', () => {
  it('shows the saved values and saves the three together', async () => {
    const { user, calls } = mount();
    const email = await screen.findByLabelText('E-mail');
    expect(email).toHaveValue('ancien@exemple.ma');
    // 2026-12-18 info sweep: which e-mails are sent is behind the "i"
    const which = screen.getByText(/Rappels de paiement, relances de devis/);
    expect(which).not.toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Information : E-mails automatiques' }));
    expect(which).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Information : E-mails automatiques' }));
    await user.clear(email);
    await user.type(email, 'nouveau@exemple.ma');
    await user.selectOptions(screen.getByLabelText('Langue'), 'ar');
    await user.click(screen.getByRole('checkbox', { name: /Ne pas envoyer d'e-mails automatiques/ }));
    await user.click(screen.getByRole('button', { name: 'Enregistrer' }));
    await waitFor(() => expect(calls('customers.set_mail')).toEqual([{ customerId: ID, email: 'nouveau@exemple.ma', language: 'ar', optedOut: true }]));
  });

  it('an empty address is saved as none; a refused address is said plainly', async () => {
    const { user, calls } = mount({ refuse: true });
    const email = await screen.findByLabelText('E-mail');
    await user.clear(email);
    await user.click(screen.getByRole('button', { name: 'Enregistrer' }));
    await waitFor(() => expect(calls('customers.set_mail')).toEqual([{ customerId: ID, email: null, language: 'fr', optedOut: false }]));
    expect(await screen.findByRole('alert')).toHaveTextContent(/adresse e-mail/);
  });

  it('without partners.edit: read only, no button', async () => {
    mount({ codes: ['partners.view'] });
    expect(await screen.findByLabelText('E-mail')).toBeDisabled();
    expect(screen.queryByRole('button', { name: 'Enregistrer' })).toBeNull();
  });
});
