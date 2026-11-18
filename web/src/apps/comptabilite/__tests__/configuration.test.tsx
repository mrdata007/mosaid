// W3 Configuration: the owner switches (Facturation en service, the invoice number format: owner only, PIN ops,
// format first, its refusals in plain words), everybody else sees them disabled; VAT rates read only; Taxes list.
import { companySetInvoiceNumberFormat, mePermissions } from '@erp/contract';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { describe, expect, it } from 'vitest';
import { createQueryClient } from '../../../api/query';
import { failure, fixture, fixtureTransport, type FixtureEntry } from '../../../api/transport';
import { SessionGate } from '../../../auth/SessionGate';
import '../../../i18n';
import { appRoutes } from '../../../router';
import { ShellConfigProvider, type ViewRenderers } from '../../../shell/context';
import { ListView } from '../../../views/list/ListView';
import { SettingsPage } from '../../../views/settings/SettingsPage';
import { companyServer } from '../../fixtures';
import { salesServer } from '../../ventes/fixtures';

const VIEWS: ViewRenderers = {
  list: (p) => <ListView {...p} />,
  settings: (p) => (p.action.settings ? <SettingsPage def={p.action.settings} /> : null),
};

function renderAt(path: string, opts: { isOwner?: boolean; live?: boolean; first?: FixtureEntry[] } = {}) {
  const transport = fixtureTransport(
    [...(opts.first ?? []), fixture(mePermissions, ['sales.view', 'company.edit']), ...companyServer({ isOwner: opts.isOwner ?? true, invoicingLive: opts.live ?? false }), ...salesServer().entries],
    { 'GET /v1/web/session': { status: 200, body: { state: 'signed_in', displayName: 'Samir' } } },
  );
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

describe('Comptabilité › Paramètres (C-60)', () => {
  it('both owner switches changed in one save: nothing is sent, the screen says one at a time', async () => {
    const { user, calls } = renderAt('/a/comptabilite/parametres');
    const format = await screen.findByRole('textbox', { name: 'Format du numéro de facture' });
    await user.type(format, '0');
    await user.click(screen.getByRole('checkbox', { name: 'Facturation en service' }));
    await user.click(screen.getByRole('button', { name: 'Enregistrer' }));
    expect(await screen.findByText(/enregistrez un réglage à la fois/)).toBeInTheDocument();
    expect(calls(companySetInvoiceNumberFormat.name)).toHaveLength(0);
    expect(calls('company.set_invoicing_live')).toHaveLength(0);
  });

  it('a refused format says what a format needs', async () => {
    const { user } = renderAt('/a/comptabilite/parametres');
    const format = await screen.findByRole('textbox', { name: 'Format du numéro de facture' });
    await user.clear(format);
    await user.type(format, 'F-{{year}-{{number:00000}');
    await user.click(screen.getByRole('button', { name: 'Enregistrer' }));
    expect(await screen.findByText(/il faut \{kind_prefix\}/)).toBeInTheDocument();
  });

  it('invoicing on alone is sent with its own op', async () => {
    const { user, calls } = renderAt('/a/comptabilite/parametres');
    await user.click(await screen.findByRole('checkbox', { name: 'Facturation en service' }));
    await user.click(screen.getByRole('button', { name: 'Enregistrer' }));
    await waitFor(() => expect(calls('company.set_invoicing_live').map((c) => c.input)).toEqual([{ on: true }]));
    expect(calls(companySetInvoiceNumberFormat.name)).toHaveLength(0);
  });

  it('a valid format is saved, and the VAT rates are shown read only', async () => {
    const { user, calls } = renderAt('/a/comptabilite/parametres');
    const format = await screen.findByRole('textbox', { name: 'Format du numéro de facture' });
    await user.clear(format);
    await user.type(format, '{{kind_prefix}/{{year}/{{number:00000}');
    await user.click(screen.getByRole('button', { name: 'Enregistrer' }));
    await waitFor(() => expect(calls(companySetInvoiceNumberFormat.name).map((c) => c.input)).toEqual([{ format: '{kind_prefix}/{year}/{number:00000}' }]));
    expect(calls('company.set_invoicing_live')).toHaveLength(0);
    expect(screen.getByText(/20 %/)).toBeInTheDocument();
  });

  it('format_locked is said plainly', async () => {
    const { user } = renderAt('/a/comptabilite/parametres', { first: [failure(companySetInvoiceNumberFormat, 409, 'format_locked')] });
    const format = await screen.findByRole('textbox', { name: 'Format du numéro de facture' });
    await user.type(format, 'x');
    await user.click(screen.getByRole('button', { name: 'Enregistrer' }));
    expect(await screen.findByText(/Le format ne change plus/)).toBeInTheDocument();
  });

  it('not the owner: both switches disabled with a plain note, nothing to type', async () => {
    renderAt('/a/comptabilite/parametres', { isOwner: false });
    expect(await screen.findByRole('checkbox', { name: 'Facturation en service' })).toBeDisabled();
    expect(screen.queryByRole('textbox', { name: 'Format du numéro de facture' })).toBeNull();
    expect(screen.getByText('{kind_prefix}-{year}-{number:0000}')).toBeInTheDocument();
    expect(screen.getAllByText('Seul le propriétaire peut changer ce réglage.')).toHaveLength(2);
  });
});

describe('Comptabilité › Taxes (C-67)', () => {
  it('lists vat.rates, read only', async () => {
    renderAt('/a/comptabilite/taxes');
    expect(await screen.findAllByRole('row')).not.toHaveLength(0);
    expect(screen.getAllByText(/20 %/).length).toBeGreaterThan(0);
  });
});
