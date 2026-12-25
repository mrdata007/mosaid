// W12 Contacts: one Odoo-look app over the two partner kinds (customers.* and suppliers.*), the same screens as
// Ventes / Comptabilité (no copy), Fournisseurs only with purchases.view, the Configuration lists replica-only.
import {
  bankAccountsList, contactClassificationGet, contactClassificationSave, contactDirectoryList, contactDirectorySave,
  mePermissions, type OpOutput,
} from '@erp/contract';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { describe, expect, it } from 'vitest';
import { createQueryClient } from '../../../api/query';
import { fixture, fixtureTransport, type FixtureEntry } from '../../../api/transport';
import { SessionGate } from '../../../auth/SessionGate';
import '../../../i18n';
import { appRoutes } from '../../../router';
import { ShellConfigProvider, type ViewRenderers } from '../../../shell/context';
import { FormView } from '../../../views/form/FormView';
import { KanbanView } from '../../../views/kanban/KanbanView';
import { ListView } from '../../../views/list/ListView';
import { chatterServer } from '../../chatter-fixtures';
import { comptaServer, supplierId } from '../../comptabilite/fixtures';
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

function renderAt(path: string, permissions: string[], extra: FixtureEntry[] = []) {
  const sales = salesServer();
  const transport = fixtureTransport([...extra, fixture(mePermissions, permissions), ...companyServer(), ...sales.entries, ...comptaServer().entries, ...chatterServer().entries], {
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
    // the card writes the number as the list does
    expect(contactSubtitle('+212600000000', 'فاس')).toBe('\u2066+212 6 00 00 00 00\u2069 · فاس');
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

  it('keeps company bank accounts off the contact-only menu and refuses direct access without a call', async () => {
    const rights = ['partners.view', 'partners.edit'];
    expect(JSON.stringify(visibleMenu(CONTACTS, new Set(rights)))).not.toContain('"comptes-bancaires"');
    const { calls } = renderAt('/a/contacts/comptes-bancaires', rights);
    await waitFor(() => expect(document.querySelector('[data-no-access]')).toBeInTheDocument());
    expect(calls('bank_accounts.list')).toHaveLength(0);
  });

  it.each([
    [[], false],
    [['supplier_payments.view'], false],
    [['supplier_payments.record'], false],
    [['supplier_payments.view', 'supplier_payments.record'], true],
  ] as const)('keeps the company holder and masked RIB, and gates transfers with %j', async (extra, canOrder) => {
    const rights = ['partners.view', 'cash.manage', ...extra];
    expect(JSON.stringify(visibleMenu(CONTACTS, new Set(rights)))).toContain('"comptes-bancaires"');
    const { calls } = renderAt('/a/contacts/comptes-bancaires', rights, [
      fixture(bankAccountsList, [{ id: '00000000-0000-4000-8099-000000000011', label: 'Compte TEST', bankName: 'Banque TEST', ribLast4: '0123', isDefault: true, active: true }]),
    ]);
    expect(await screen.findByText('•••• 0123', {}, { timeout: 8000 })).toBeInTheDocument();
    expect(await screen.findByText('Atelier Démo', { selector: 'dd bdi' })).toBeInTheDocument();
    expect(screen.getByText('Banque TEST')).toBeInTheDocument();
    const link = screen.queryByRole('link', { name: 'Préparer un ordre de virement' });
    if (canOrder) expect(link).toHaveAttribute('href', '/a/comptabilite/lettres-banque');
    else expect(link).toBeNull();
    expect(calls('bank_accounts.list')).toHaveLength(1);
  });

  it('a stub list is "not built" in the pilot build (no request)', async () => {
    const { calls } = renderAt('/a/contacts/pays', ['partners.view']);
    expect(await screen.findByText('Cet écran arrive bientôt.')).toBeInTheDocument();
    expect(calls('web.no_data')).toHaveLength(0);
  });
});

// G10 (Ali's live test 2026-11-30): the phone took "abc"; a wrong ICE showed two errors.
describe('Contacts classification', () => {
  const rights = ['partners.view', 'partners.edit', 'sales.view', 'purchases.view'];
  const id = (n: number) => '00000000-0000-4000-8010-' + String(n).padStart(12, '0');
  const entries: OpOutput<typeof contactDirectoryList> = [
    { id: id(1), name: 'Maroc', details: { kind: 'country', code: 'MA' }, revision: 1, active: true },
    { id: id(2), name: 'Rabat', details: { kind: 'region', countryId: id(1), code: 'RAB' }, revision: 1, active: true },
    { id: id(3), name: 'Groupe TEST', details: { kind: 'country_group', countryIds: [id(1)] }, revision: 1, active: true },
    { id: id(4), name: 'Fidèle', details: { kind: 'tag', color: 2 }, revision: 1, active: true },
    { id: id(5), name: 'Ancienne', details: { kind: 'tag', color: 2 }, revision: 2, active: false },
    { id: id(6), name: 'Sénégal', details: { kind: 'country', code: 'SN' }, revision: 1, active: true },
  ];

  it.each([
    ['etiquettes', 'Nom', { kind: 'tag', color: 0 }],
    ['civilites', 'Titre', { kind: 'title', abbreviation: 'Dr' }],
    ['secteurs', 'Nom', { kind: 'industry', fullName: 'Construction' }],
    ['pays', 'Nom du pays', { kind: 'country', code: 'FR' }],
    ['etats', "Nom de l'État", { kind: 'region', code: 'AGD', countryId: id(1) }],
    ['groupes-pays', 'Nom', { kind: 'country_group', countryIds: [id(1)] }],
    ['banques', 'Nom', { kind: 'bank', countryId: id(1), bic: 'TESTMA01' }],
  ] as const)('creates a %s entry and reloads the saved row', async (route, field, details) => {
    const rows = [...entries];
    const { user, calls } = renderAt('/a/contacts/' + route, rights, [
      fixture(contactDirectoryList, () => [...rows]),
      fixture(contactDirectorySave, (i) => {
        rows.push({ ...i.entry, revision: 1, id: id(20) });
        return { id: id(20) };
      }),
    ]);
    // the header's Nouveau comes first; a kind with no entry yet also offers it in the empty box
    await user.click((await screen.findAllByRole('button', { name: 'Nouveau' }, { timeout: 8000 }))[0]!);
    const d = within(screen.getByRole('dialog'));
    await user.type(d.getByLabelText(field), 'TEST');
    if (details.kind === 'country') await user.type(d.getByLabelText(/Code du pays/), 'fr');
    if (details.kind === 'region') await user.type(d.getByLabelText(/Code de l'État/), 'agd');
    if (details.kind === 'bank') await user.type(d.getByLabelText(/Code BIC/), 'testma01');
    if (details.kind === 'bank' || details.kind === 'region') await user.selectOptions(d.getByRole('combobox'), id(1));
    if (details.kind === 'country_group') await user.click(d.getByLabelText('Maroc'));
    if (details.kind === 'title') await user.type(d.getByLabelText('Abréviation'), 'Dr');
    if (details.kind === 'industry') await user.type(d.getByLabelText('Nom complet'), 'Construction');
    await user.click(d.getByRole('button', { name: 'Enregistrer' }));
    expect(await screen.findByText('TEST', { selector: 'strong bdi' })).toBeVisible();
    expect(calls('contact_directory.save')).toHaveLength(1);
    expect(calls('contact_directory.save')[0]!.input).toMatchObject({
      target: { id: null, revision: null }, entry: { name: 'TEST', details, active: true },
    });
    expect(calls('contact_directory.list').length).toBeGreaterThan(1);
  });

  it.each(['supplier', 'customer'] as const)('saves only the current %s and clears the region when the country changes', async (kind) => {
    const supplier = kind === 'supplier';
    const partner = { kind, id: supplier ? supplierId(1) : demoCustomers()[0]!.id };
    const path = '/a/contacts/' + (supplier ? 'fournisseurs/' : 'contacts/') + partner.id;
    const { user, calls } = renderAt(path, rights, [
      fixture(contactDirectoryList, entries),
      fixture(contactClassificationGet, {
        revision: 3,
        classification: { tagIds: [], titleId: null, industryId: null, countryId: id(1), regionId: id(2), bankId: null },
      }),
      fixture(contactClassificationSave, { ok: true }),
    ]);
    await user.click(await screen.findByRole('tab', { name: 'Classement' }));
    const pnl = within((await screen.findByText('Groupe TEST')).closest('form')!);
    expect(pnl.getByRole('combobox', { name: 'États / Régions' })).toHaveValue(id(2));
    expect(pnl.queryByText('Ancienne')).toBeNull();
    await user.click(pnl.getByLabelText('Fidèle'));
    await user.selectOptions(pnl.getByRole('combobox', { name: 'Pays' }), id(6));
    expect(pnl.getByRole('combobox', { name: 'États / Régions' })).toHaveValue('');
    expect(pnl.queryByText('Groupe TEST')).toBeNull();
    await user.click(pnl.getByRole('button', { name: 'Enregistrer' }));
    expect(await pnl.findByRole('status')).toHaveTextContent('Classement enregistré');
    expect(calls('contact_classification.save')).toHaveLength(1);
    expect(calls('contact_classification.save')[0]!.input).toMatchObject({
      partner, revision: 3, classification: { countryId: id(6), regionId: null, tagIds: [id(4)] },
    });
  });
});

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
