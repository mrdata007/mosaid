import { captureStatus, mePermissions } from '@erp/contract';
import { render, screen } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { describe, expect, it } from 'vitest';
import { createQueryClient } from '../../../api/query';
import { fixture, fixtureTransport } from '../../../api/transport';
import { SessionGate } from '../../../auth/SessionGate';
import '../../../i18n';
import { appRoutes } from '../../../router';
import { ShellConfigProvider } from '../../../shell/context';

describe('S6: Capture switched off explains clearly instead of "no access"', () => {
  it('shows manual supplier invoice CTA when owner opens /a/capture/capturer with capture off', async () => {
    const transport = fixtureTransport(
      [
        fixture(mePermissions, ['inbox.submit', 'inbox.view', 'purchases.draft']),
        fixture(captureStatus, { on: false, isOwner: true, canSubmit: true, canProcess: true }),
      ],
      { 'GET /v1/web/session': { status: 200, body: { state: 'signed_in', displayName: 'Nadia' } } },
    );
    const router = createMemoryRouter(appRoutes(), { initialEntries: ['/a/capture/capturer'] });
    render(
      <SessionGate transport={transport} queryClient={createQueryClient()}>
        <ShellConfigProvider views={{}}>
          <RouterProvider router={router} />
        </ShellConfigProvider>
      </SessionGate>,
    );
    expect(await screen.findByText('La lecture automatique des factures est désactivée pour cette société.')).toBeInTheDocument();
    expect(screen.queryByText("Vous n'avez pas accès à cet écran.")).toBeNull();
    expect(screen.getByRole('link', { name: 'Créer la facture fournisseur à la main' })).toHaveAttribute(
      'href',
      '/a/comptabilite/factures-fournisseurs/new',
    );
  });
});
