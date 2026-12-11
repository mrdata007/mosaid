// UI sweep C (2026-12-11, F014): the « Produit à fabriquer » picker of a new run says where to make a product when the
// company has none, instead of a bare « Aucun résultat ».
import { mePermissions, productsList } from '@erp/contract';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { describe, expect, it } from 'vitest';
import { fixture, fixtureTransport, type FixtureEntry } from '../../../api/transport';
import { createQueryClient } from '../../../api/query';
import { SessionGate } from '../../../auth/SessionGate';
import '../../../i18n';
import { appRoutes } from '../../../router';
import { ShellConfigProvider, type ViewRenderers } from '../../../shell/context';
import { FormView } from '../../../views/form/FormView';
import { chatterServer } from '../../chatter-fixtures';
import { companyServer } from '../../fixtures';
import { APPS } from '../../registry';
import { FABRICATION } from '../app';
import { fabricationServer } from '../fixtures';

const VIEWS: ViewRenderers = {
  form: (p) => (p.action.form && p.recordId ? <FormView def={p.action.form} recordId={p.recordId} /> : null),
};
const MANAGER = ['production.manage', 'production.confirm', 'production.draft', 'catalog.edit', 'stock.view_movements', 'stock.post'];
const apps = [...APPS.filter((a) => a.id !== FABRICATION.id), FABRICATION];

function renderAt(path: string, first: FixtureEntry[]) {
  const transport = fixtureTransport([...first, fixture(mePermissions, MANAGER), ...companyServer(), ...fabricationServer().entries, ...chatterServer().entries], {
    'GET /v1/web/session': { status: 200, body: { state: 'signed_in', displayName: 'Samir' } },
  });
  const router = createMemoryRouter(appRoutes(), { initialEntries: [path] });
  render(
    <SessionGate transport={transport} queryClient={createQueryClient()}>
      <ShellConfigProvider apps={apps} views={VIEWS}>
        <RouterProvider router={router} />
      </ShellConfigProvider>
    </SessionGate>,
  );
  return userEvent.setup();
}

describe('F014 new run: the product picker with no product', () => {
  it('says to create a product first (not a bare « Aucun résultat »)', async () => {
    const user = renderAt('/a/fabrication/ordres/new', [fixture(productsList, [])]);
    const field = await screen.findByPlaceholderText('Produit à fabriquer…', {}, { timeout: 10_000 });
    await user.click(field);
    expect(await screen.findByText(/Aucun produit pour l’instant\. Créez-en un d’abord dans Produits/, {}, { timeout: 10_000 })).toBeInTheDocument();
    expect(screen.queryByText('Aucun résultat')).toBeNull();
  });

  it('with products, typing a name that matches nothing still says « Aucun résultat »', async () => {
    const user = renderAt('/a/fabrication/ordres/new', []);
    const field = await screen.findByPlaceholderText('Produit à fabriquer…', {}, { timeout: 10_000 });
    await user.click(field);
    await user.type(field, 'zzzz');
    expect(await screen.findByText('Aucun résultat', {}, { timeout: 10_000 })).toBeInTheDocument();
    expect(screen.queryByText(/Aucun produit pour l’instant/)).toBeNull();
  });
});
