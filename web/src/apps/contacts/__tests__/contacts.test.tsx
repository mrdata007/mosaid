// W12 Contacts: one Odoo-look app over the two partner kinds (customers.* and suppliers.*), the same screens as
// Ventes / Comptabilité (no copy), Fournisseurs only with purchases.view, the Configuration lists replica-only.
import { mePermissions } from '@erp/contract';
import { act, render, screen, waitFor, within } from '@testing-library/react';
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
import { KanbanView } from '../../../views/kanban/KanbanView';
import { ListView } from '../../../views/list/ListView';
import { chatterServer } from '../../chatter-fixtures';
import { comptaServer } from '../../comptabilite/fixtures';
import { companyServer } from '../../fixtures';
import { APPS, visibleApps, visibleMenu } from '../../registry';
import { demoCustomers } from '../../ventes/clients.fixtures';
import { salesServer } from '../../ventes/fixtures';
import { CONTACTS } from '../app';
import { contactSubtitle, SCREENS } from '../screens';
import { SCREENS as VENTES_SCREENS } from '../../ventes/screens';

const VIEWS: ViewRenderers = {
  list: (p) => <ListView {...p} />,
  kanban: (p) => <KanbanView {...p} />,
  form: (p) => (p.action.form && p.recordId ? <FormView def={p.action.form} recordId={p.recordId} /> : null),
};

function renderAt(path: string, permissions: string[]) {
  const sales = salesServer();
  const transport = fixtureTransport([fixture(mePermissions, permissions), ...companyServer(), ...sales.entries, ...comptaServer().entries, ...chatterServer().entries], {
    'GET /v1/web/session': { status: 200, body: { state: 'signed_in', displayName: 'Samir Démo' } },
  });
  render(
    <SessionGate transport={transport} queryClient={createQueryClient()}>
      <ShellConfigProvider views={VIEWS}>
        <RouterProvider router={createMemoryRouter(appRoutes(), { initialEntries: [path] })} />
      </ShellConfigProvider>
    </SessionGate>,
  );
  return { sales, user: userEvent.setup(), calls: (name: string) => transport.calls.filter((c) => c.name === name) };
}

describe('Contacts app', () => {
  it('partners.view opens it; Fournisseurs needs purchases.view; Configuration is replica-only', () => {
    expect(visibleApps(APPS, new Set(['partners.view'])).map((a) => a.id)).toContain('contacts');
    expect(visibleMenu(CONTACTS, new Set(['partners.view'])).map((n) => n.id)).toEqual(['contacts']);
    expect(visibleMenu(CONTACTS, new Set(['partners.view', 'purchases.view'])).map((n) => n.id)).toEqual(['contacts', 'fournisseurs']);
    expect(visibleMenu(CONTACTS, new Set(['partners.view', 'purchases.view']), true).map((n) => n.id)).toEqual(['contacts', 'fournisseurs', 'configuration']);
  });

  it('the same customer screens as Ventes (one definition, no copy)', () => {
    expect(SCREENS.contacts!.list).toBe(VENTES_SCREENS.clients!.list);
    // G10: the Ventes form itself (same key, record, save, fields), with the field messages of contacts/form.ts around it
    const form = SCREENS.contacts!.form!;
    const ventes = VENTES_SCREENS.clients!.form!;
    expect(form.key).toBe(ventes.key);
    expect(form.useRecord).toBe(ventes.useRecord);
    expect(form.save).toBe(ventes.save);
    expect(form.left.map((f) => f.id)).toEqual(ventes.left.map((f) => f.id));
    expect(form.right.map((f) => f.id)).toEqual(ventes.right.map((f) => f.id));
    expect(SCREENS.etiquettes!.list!.source).toEqual({ kind: 'none' });
  });

  it('keeps the number in reading order and omits missing parts on partner cards', () => {
    expect(SCREENS.contacts!.kanban?.className).toBe('o-contacts-page');
    expect(SCREENS.fournisseurs!.kanban?.className).toBe('o-contacts-page');
    expect(contactSubtitle('+212 600 00 00 00', 'فاس')).toBe('\u2066+212 600 00 00 00\u2069 · فاس');
    expect(contactSubtitle('06 00 00 00 00', '')).toBe('\u206606 00 00 00 00\u2069');
    expect(contactSubtitle(null, 'Fès')).toBe('Fès');
    expect(contactSubtitle(null, '')).toBe('');
  });

  it('shares only the internal path and hides write actions from a reader', async () => {
    const row = demoCustomers().find((r) => r.active)!;
    const path = `/a/contacts/contacts/${row.id}`;
    const { user, calls } = renderAt(`${path}?lang=fr#section`, ['partners.view', 'sales.view']);
    await user.click(await screen.findByRole('button', { name: 'Actions' }));
    expect(screen.queryByRole('menuitem', { name: /Dupliquer|Supprimer|Archiver/ })).toBeNull();
    await user.click(screen.getByRole('menuitem', { name: 'Partager' }));
    const dialog = within(screen.getByRole('dialog'));
    expect(dialog.getByLabelText('Lien interne')).toHaveValue(window.location.origin + path);
    await user.click(dialog.getByText('Copier le lien'));
    expect(await dialog.findByText('Lien copié.')).toBeVisible();
    expect(await navigator.clipboard.readText()).toBe(window.location.origin + path);
    expect(calls('customers.update')).toHaveLength(0);
  });

  it('starts a separate unsaved copy with fresh identity and contact details', async () => {
    const row = demoCustomers().find((r) => r.active && r.city)!;
    const { user, calls } = renderAt(`/a/contacts/contacts/${row.id}`, ['partners.view', 'partners.edit', 'sales.view']);
    await user.click(await screen.findByRole('button', { name: 'Actions' }));
    await user.click(screen.getByRole('menuitem', { name: 'Dupliquer' }));
    expect(await screen.findByText(/Copie de «/)).toHaveTextContent(row.name);
    expect(screen.getByLabelText('Ville')).toHaveValue(row.city);
    for (const field of ['Nom', 'Téléphone', 'ICE', 'Raison sociale']) expect(screen.getByLabelText(field)).toHaveValue('');
    expect(calls('customers.create')).toHaveLength(0);
    expect(calls('customers.update')).toHaveLength(0);
  });

  it('keeps the original if the user backs out of a soft delete', async () => {
    const row = demoCustomers().find((r) => r.active)!;
    const { user, calls } = renderAt(`/a/contacts/contacts/${row.id}`, ['partners.view', 'partners.edit', 'sales.view']);
    await user.click(await screen.findByRole('button', { name: 'Actions' }));
    await user.click(screen.getByRole('menuitem', { name: 'Supprimer' }));
    expect(screen.getByRole('dialog')).toHaveTextContent(row.name);
    await user.keyboard('{Escape}');
    expect(calls('customers.update')).toHaveLength(0);
  });

  it('Contacts opens the customers kanban on customers.list', async () => {
    const { calls } = renderAt('/a/contacts/contacts', ['partners.view', 'sales.view']);
    await waitFor(() => expect(calls('customers.list').length).toBeGreaterThan(0));
    expect(calls('suppliers.list')).toHaveLength(0);
    const withPhone = demoCustomers().find((row) => row.phone && row.active)!;
    expect(await screen.findByText((_, node) =>
      node?.classList.contains('o-kanban__subline') === true && !!node.textContent?.includes(withPhone.phone!)
    )).toBeInTheDocument();
  });

  it('Fournisseurs opens the suppliers on suppliers.list', async () => {
    const { calls } = renderAt('/a/contacts/fournisseurs?view=list', ['partners.view', 'purchases.view', 'purchase_prices.view']);
    expect(await screen.findByText('Bois du Moyen Atlas')).toBeInTheDocument();
    expect(calls('suppliers.list').length).toBeGreaterThan(0);
  });

  it('a stub list is "not built" in the pilot build (no request)', async () => {
    const { calls } = renderAt('/a/contacts/pays', ['partners.view']);
    expect(await screen.findByText('Cet écran arrive bientôt.')).toBeInTheDocument();
    expect(calls('web.no_data')).toHaveLength(0);
  });
});

// G10 (Ali's live test 2026-11-30): the phone took "abc"; a wrong ICE showed two errors.
describe('Contacts form: field messages', () => {
  const EDIT = ['partners.view', 'partners.edit', 'sales.view'];
  const FIRST = demoCustomers()[0]!;
  it('opens posted invoices by exact customer ID and shows the name even for an empty list', async () => {
    const { user, calls } = renderAt(`/a/contacts/contacts/${FIRST.id}`, ['partners.view', 'sales.view']);
    const invoices = await screen.findByRole('link', { name: /Factures/ });
    await act(async () => { await user.click(invoices); });
    const label = `Client : ${FIRST.name}`;
    const chip = await screen.findByTitle(label, {}, { timeout: 15000 });
    expect(chip).toHaveTextContent(label);
    expect(chip.closest('.o-facet')?.querySelector('button')?.getAttribute('aria-label')).toContain(FIRST.name);
    expect(document.querySelector('.o-searchview')).not.toHaveTextContent(FIRST.id);
    await waitFor(() => expect(calls('invoices.list')[0]?.input).toMatchObject({ search: { field: 'customerId', text: FIRST.id }, filters: expect.arrayContaining(['posted']) }));
  });

  it('does not request a customer record without partners.view or display its ID', async () => {
    const { calls } = renderAt(`/a/ventes/factures?q=customerId%3A${FIRST.id}&f=posted`, ['sales.view']);
    await waitFor(() => expect(calls('invoices.list').length).toBeGreaterThan(0));
    expect(calls('customers.get')).toHaveLength(0);
    expect(document.querySelector('.o-facet[data-kind="search"]')).toHaveTextContent('Client');
    expect(document.querySelector('.o-searchview')).not.toHaveTextContent(FIRST.id);
  });
  const fieldOf = (input: HTMLElement) => input.closest('.o-field') as HTMLElement;

  it('the phone refuses "abc" under the field and sends nothing; a real number is then saved', async () => {
    const { user, sales, calls } = renderAt(`/a/contacts/contacts/${FIRST.id}`, EDIT);
    const phone = await screen.findByRole('textbox', { name: 'Téléphone' }, { timeout: 15000 });
    await user.clear(phone);
    await user.type(phone, 'abc');
    expect(within(fieldOf(phone)).getByText(/Téléphone invalide/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Enregistrer' }));
    expect(calls('customers.update')).toHaveLength(0);
    expect(screen.queryByText('Nombre invalide')).toBeNull();
    await user.clear(phone);
    await user.type(phone, '06 12 34 56 78');
    expect(within(fieldOf(phone)).queryByText(/Téléphone invalide/)).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Enregistrer' }));
    await waitFor(() => expect(sales.customers.updates).toEqual([{ customerId: FIRST.id, fields: { phone: '06 12 34 56 78' } }]));
  });

  it('a wrong ICE says one clear thing under the field (no second "Nombre invalide") and is not sent', async () => {
    const { user, calls } = renderAt(`/a/contacts/contacts/${FIRST.id}`, EDIT);
    const ice = await screen.findByRole('textbox', { name: 'ICE' }, { timeout: 15000 });
    await user.clear(ice);
    await user.type(ice, '123');
    await user.click(screen.getByRole('button', { name: 'Enregistrer' }));
    expect(within(fieldOf(ice)).getByText("L'ICE doit avoir 15 chiffres.")).toBeInTheDocument();
    expect(screen.queryByText('Nombre invalide')).toBeNull();
    expect(calls('customers.update')).toHaveLength(0);
  });

  // FW4 (MOS-UI-003): the ICE message is the field's error: red, linked, the field invalid, the cursor in it
  it('a refused ICE marks the field invalid, links its message, moves the cursor there; the field takes digits only, 15 at most', async () => {
    const { user } = renderAt(`/a/contacts/contacts/${FIRST.id}`, EDIT);
    const ice = await screen.findByRole('textbox', { name: 'ICE' }, { timeout: 15000 });
    expect(ice).toHaveAttribute('inputmode', 'numeric');
    expect(ice).toHaveAttribute('maxlength', '15');
    await user.clear(ice);
    await user.type(ice, '123');
    expect(ice).not.toHaveAttribute('aria-invalid');
    await user.click(screen.getByRole('button', { name: 'Enregistrer' }));
    await waitFor(() => expect(ice).toHaveAttribute('aria-invalid', 'true'));
    const message = within(fieldOf(ice)).getByText("L'ICE doit avoir 15 chiffres.");
    expect(message).toHaveAttribute('role', 'alert');
    expect(message).toHaveClass('o-field__error');
    expect(ice.getAttribute('aria-describedby')?.split(' ')).toContain(message.id);
    await waitFor(() => expect(ice).toHaveFocus());
  });
});

describe('Contacts directory shortcuts', () => {
  const first = demoCustomers()[0]!;

  it('shows the dial link and targets the exact customer for posted invoices', async () => {
    renderAt('/a/contacts/contacts', ['partners.view', 'sales.view']);
    const card = within(await screen.findByRole('article', { name: first.name }));
    expect(card.getByRole('link', { name: /Appeler/ })).toHaveAttribute('href', 'tel:' + first.phone!.replaceAll(' ', ''));
    const href = card.getByRole('link', { name: /Factures/ }).getAttribute('href')!;
    const url = new URL(href, 'http://localhost');
    expect(url.pathname).toBe('/a/ventes/factures');
    expect(url.searchParams.get('q')).toBe('customerId:' + first.id);
    expect(url.searchParams.get('f')).toBe('posted');
  });

  it('hides sales and invoice links without sales.view, even if the fixture provides counters', async () => {
    renderAt('/a/contacts/contacts', ['partners.view']);
    const card = within(await screen.findByRole('article', { name: first.name }));
    expect(card.queryByRole('link', { name: /Ventes|Factures/ })).toBeNull();
    expect(card.getByRole('button', { name: /Atelier Atlas/ })).toBeEnabled();
  });
});
