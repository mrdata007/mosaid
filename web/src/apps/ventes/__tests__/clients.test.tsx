// V4b + verdict V4 Brief B: Ventes › Commandes › Clients — kanban / list (customers.list: clock, counters)
// and the customer form (customers.get, customers.update, customers.create without a picture; legal changes
// and creates go to the Checker, opened by the database).
import { initialsOf } from '../../../views/kanban/KanbanView';
import { mePermissions } from '@erp/contract';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { describe, expect, it, vi } from 'vitest';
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
import { changedFields, checkBanner, createInput, customerSmartButtons, touchesLegal, type Customer } from '../clients.form';
import { demoCustomers } from '../clients.fixtures';
import { salesServer } from '../fixtures';

const VIEWS: ViewRenderers = {
  list: (p) => <ListView {...p} />,
  kanban: (p) => <KanbanView {...p} />,
  form: (p) => (p.action.form && p.recordId ? <FormView def={p.action.form} recordId={p.recordId} /> : null),
};

const ALL = ['sales.view', 'partners.view', 'partners.edit'];

function renderAt(path: string, permissions = ALL) {
  const server = salesServer();
  const transport = fixtureTransport([fixture(mePermissions, permissions), ...server.entries, ...chatterServer().entries], {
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
  return { router, user: userEvent.setup(), server, calls: (name: string) => transport.calls.filter((c) => c.name === name) };
}

const active = demoCustomers().filter((c) => c.active);
const FIRST = demoCustomers()[0]!;
const FIRST_REC: Customer = { ...FIRST, checkStatus: 'approved' };
const PERSON = demoCustomers().find((c) => !c.isCompany && c.active)!;

describe('Clients kanban / list (V-07)', () => {
  it('kanban by default: archived left out without a facet, initials (never a photo, no grey placeholder), Archivé shows only them', async () => {
    // The first visit loads the action and its screens through Suspense.
    const { user, calls } = renderAt('/a/ventes/clients');
    expect(await screen.findByText(`1-${active.length} / ${active.length}`, {}, { timeout: 15_000 })).toBeInTheDocument();
    expect(calls('customers.list')[0]!.input).toMatchObject({ filters: ['active'], sort: { field: 'name', dir: 'asc' } });
    expect(document.querySelectorAll('.o-facet')).toHaveLength(0);
    const card = screen.getByText(FIRST.name).closest('article')!;
    expect(card).toHaveTextContent('Marrakech');
    // G6: the initials of the name, no grey placeholder drawing
    // H7: the one customer card of every app (Contacts' card)
    expect(card.querySelector('.o-directory-avatar svg')).toBeNull();
    expect(card.querySelector('.o-directory-avatar')?.textContent).toBe(initialsOf(FIRST.name));
    expect(document.querySelector('.o-kanban img')).toBeNull();
    // clock from activityState, counters from salesCount / invoiceCount (verdict V4 Brief B)
    expect(card.querySelector('.o-activity-clock')).not.toBeNull();
    expect(within(card).getByRole('link', { name: `Ventes ${FIRST.salesCount}` })).toBeInTheDocument();
    // Nouveau is live: customers.create without a picture
    expect(screen.getByRole('link', { name: 'Nouveau' })).toHaveAttribute('href', '/a/ventes/clients/new');
    await user.click(screen.getByRole('button', { name: 'Afficher les options de recherche' }));
    await user.click(screen.getByRole('menuitemcheckbox', { name: 'Archivés' }));
    const archived = demoCustomers().length - active.length;
    await waitFor(() => expect(calls('customers.list').at(-1)!.input).toMatchObject({ filters: ['archived'] }));
    expect(await screen.findByText(`1-${archived} / ${archived}`)).toBeInTheDocument();
  });

  it('list view: Nom, Téléphone, Ville; Sociétés filter', async () => {
    const { user, calls } = renderAt('/a/ventes/clients?view=list');
    expect(await screen.findByRole('columnheader', { name: /Nom/ })).toBeInTheDocument();
    expect(screen.getByRole('columnheader', { name: 'Téléphone' })).toBeInTheDocument();
    expect(screen.getByRole('columnheader', { name: /Ville/ })).toBeInTheDocument();
    // not in the database: drawn only in the replica build
    expect(screen.queryByRole('columnheader', { name: 'Vendeur' })).toBeNull();
    expect(screen.queryByRole('columnheader', { name: 'Email' })).toBeNull();
    // Activités is live (activityState)
    expect(screen.getByRole('columnheader', { name: 'Activités' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Afficher les options de recherche' }));
    await user.click(screen.getByRole('menuitemcheckbox', { name: 'Sociétés' }));
    await waitFor(() => expect(calls('customers.list').at(-1)!.input).toMatchObject({ filters: ['companies', 'active'] }));
  });
});

describe('W3-C: search and group-by on 300-customer lists (GA-05 / GA-06 / GA-11)', () => {
  it('GA-06: Enter searches name, phone, ICE or city; a phone written +212 finds the 06 number; the field choice still works', async () => {
    const { user, calls } = renderAt('/a/ventes/clients?view=list');
    const box = await screen.findByRole('combobox', { name: 'Rechercher…' });
    await user.type(box, '+212612341000');
    // the first proposal is the default of Enter
    expect(screen.getAllByRole('option')[0]).toHaveTextContent('Rechercher « +212612341000 » dans Nom, téléphone, ICE ou ville');
    await user.keyboard('{Enter}');
    await waitFor(() => expect(calls('customers.list').at(-1)!.input).toMatchObject({ search: { field: 'all', text: '+212612341000' } }));
    expect(await screen.findByRole('navigation', { name: '1-1 / 1' })).toBeInTheDocument();
    expect(screen.getByText(FIRST.name)).toBeInTheDocument();
    // ICE, then a city typed without its accent (GA-05)
    await user.keyboard('{Backspace}');
    await user.type(box, '001122334000055{Enter}');
    await waitFor(() => expect(calls('customers.list').at(-1)!.input).toMatchObject({ search: { field: 'all', text: '001122334000055' } }));
    expect(await screen.findByRole('navigation', { name: '1-1 / 1' })).toBeInTheDocument();
    await user.keyboard('{Backspace}');
    await user.type(box, 'fes{Enter}');
    const fes = active.filter((c) => c.city === 'Fès').length;
    expect(await screen.findByText(`1-${fes} / ${fes}`)).toBeInTheDocument();
    // the dropdown still offers one field: Téléphone
    await user.keyboard('{Backspace}');
    await user.type(box, '0612341000');
    await user.click(screen.getByRole('option', { name: 'Rechercher « 0612341000 » dans Téléphone' }));
    await waitFor(() => expect(calls('customers.list').at(-1)!.input).toMatchObject({ search: { field: 'phone', text: '0612341000' } }));
    expect(await screen.findByRole('navigation', { name: '1-1 / 1' })).toBeInTheDocument();
  });

  it('GA-11: grouped by city = ONE request and no card; a city opens on a click (its own request)', async () => {
    const { user, calls } = renderAt('/a/ventes/clients?g=city');
    const marrakech = await screen.findByRole('button', { name: 'Marrakech' });
    expect(marrakech).toHaveAttribute('aria-expanded', 'false');
    expect(calls('customers.list')).toHaveLength(1);
    expect(calls('customers.list')[0]!.input).toMatchObject({ groupBy: 'city', groupKey: null });
    expect(document.querySelectorAll('.o-kanban article')).toHaveLength(0);
    await user.click(marrakech);
    expect(marrakech).toHaveAttribute('aria-expanded', 'true');
    expect(await screen.findByText(FIRST.name)).toBeInTheDocument();
    expect(calls('customers.list')).toHaveLength(2);
    expect(calls('customers.list')[1]!.input).toMatchObject({ groupBy: 'city', groupKey: { value: 'Marrakech' } });
    const inMarrakech = active.filter((c) => c.city === 'Marrakech').length;
    expect(document.querySelectorAll('.o-kanban article')).toHaveLength(inMarrakech);
  });
});

describe('Customer form (contacts.md K-10 / K-11)', () => {
  it('1614: the type of customer goes to fiscal.set_customer only when it changed; a new customer does not have it', async () => {
    const { user, calls, router } = renderAt(`/a/ventes/clients/${FIRST.id}`, [...ALL, 'sales.manage']);
    const kind = await screen.findByRole('combobox', { name: 'Type de client' });
    expect(within(kind).getAllByRole('option').map((o) => o.textContent)).toEqual(['', 'Entreprise ou particulier', 'Organisme public', 'Entreprise publique (hors marchés publics)', 'Banque', 'Assurance', 'Grande entreprise qui retient la TVA']);
    await user.type(screen.getByRole('textbox', { name: 'Ville' }), 'x');
    await user.click(screen.getByRole('button', { name: 'Enregistrer' }));
    await waitFor(() => expect(calls('customers.update')).toHaveLength(1));
    expect(calls('fiscal.set_customer')).toHaveLength(0);
    await waitFor(() => expect(screen.getByRole('combobox', { name: 'Type de client' })).toBeEnabled());
    await user.selectOptions(screen.getByRole('combobox', { name: 'Type de client' }), 'LARGE_CORP_ASSUJETTI');
    await user.click(screen.getByRole('button', { name: 'Enregistrer' }));
    await waitFor(() => expect(calls('fiscal.set_customer')).toHaveLength(1));
    expect(calls('fiscal.set_customer')[0]!.input).toEqual({ id: FIRST.id, kind: 'LARGE_CORP_ASSUJETTI', publicProcurement: true, turnoverCentimes: null });
    expect(calls('customers.update')).toHaveLength(1);
    await router.navigate('/a/ventes/clients/new');
    await waitFor(() => expect(screen.queryByRole('combobox', { name: 'Type de client' })).toBeNull());
  });

  it('company: opened with customers.get (no list paging); Société checked, building picture, smart buttons; an ICE change goes to the Checker and shows "waiting"', async () => {
    const { user, server, calls } = renderAt(`/a/ventes/clients/${FIRST.id}`);
    const name = await screen.findByRole('textbox', { name: 'Nom' });
    expect(name).toHaveValue(FIRST.name);
    expect(calls('customers.get')[0]!.input).toEqual({ customerId: FIRST.id, withFiscal: true });
    expect(calls('customers.list')).toHaveLength(0);
    // L7: the counts open the customer's orders / invoices (links, no longer inert)
    expect(screen.getByRole('link', { name: new RegExp(`Ventes\\s*${FIRST.salesCount}`) }).getAttribute('href')).toMatch(/^\/a\/ventes\/commandes\?q=customer/);
    expect(screen.getByRole('link', { name: new RegExp(`Factures\\s*${FIRST.invoiceCount}`) }).getAttribute('href')).toMatch(/^\/a\/ventes\/factures\?q=customer/);
    // approved: no Checker line
    expect(document.querySelector('.o-form-banner')).toBeNull();
    expect(screen.getByRole('radio', { name: 'Société' })).toBeChecked();
    expect(document.querySelector('.o-sheet__picture svg')).not.toBeNull();
    expect(document.querySelector('.o-statusbar')).toBeNull();
    const ice = screen.getByRole('textbox', { name: 'ICE' });
    await user.clear(ice);
    await user.type(ice, '009988776000011');
    await user.click(screen.getByRole('button', { name: 'Enregistrer' }));
    expect(await screen.findByText(/envoyées au Vérificateur/)).toBeInTheDocument();
    // only the changed key is sent (an absent key = unchanged)
    expect(server.customers.updates).toEqual([{ customerId: FIRST.id, fields: { ice: '009988776000011' } }]);
    // read again: the check is waiting
    expect(await screen.findByText(/En attente du Vérificateur/)).toBeInTheDocument();
  });

  it('a phone change is saved without a check; an empty name is refused before any call', async () => {
    const { user, server } = renderAt(`/a/ventes/clients/${FIRST.id}`);
    const phone = await screen.findByRole('textbox', { name: 'Téléphone' });
    await user.clear(phone);
    await user.type(phone, '0522 00 11 22');
    await user.click(screen.getByRole('button', { name: 'Enregistrer' }));
    await waitFor(() => expect(server.customers.updates).toHaveLength(1));
    expect(screen.queryByText(/Vérificateur/)).toBeNull();
    await user.clear(screen.getByRole('textbox', { name: 'Nom' }));
    await user.click(screen.getByRole('button', { name: 'Enregistrer' }));
    expect(await screen.findByText('Ce champ est obligatoire.')).toBeInTheDocument();
    expect(server.customers.updates).toHaveLength(1);
  });

  it('person: Particulier checked, silhouette; without partners.edit everything is read-only', async () => {
    renderAt(`/a/ventes/clients/${PERSON.id}`, ['sales.view', 'partners.view']);
    expect(await screen.findByRole('heading', { level: 1, name: PERSON.name })).toBeInTheDocument();
    expect(screen.getByRole('radio', { name: 'Particulier' })).toBeChecked();
    expect(screen.getByRole('radio', { name: 'Particulier' })).toBeDisabled();
    expect(screen.queryByRole('textbox')).toBeNull();
  });

  it('/new: no picture field (drawn building / silhouette only); create sends name + filled legal keys, no photoPath; toast names the Checker', async () => {
    const { user, server, router } = renderAt('/a/ventes/clients/new');
    const name = await screen.findByRole('textbox', { name: 'Nom' });
    expect(document.querySelector('.o-sheet input[type="file"]')).toBeNull();
    expect(document.querySelector('.o-sheet img')).toBeNull();
    expect(document.querySelector('.o-sheet__picture svg')).not.toBeNull();
    await user.click(screen.getByRole('radio', { name: 'Particulier' }));
    await user.type(name, 'Hassan K.');
    await user.type(screen.getByRole('textbox', { name: 'Ville' }), 'Fès');
    await user.click(screen.getByRole('button', { name: 'Enregistrer' }));
    expect(await screen.findByText(/Client créé/)).toBeInTheDocument();
    expect(server.customers.creates).toEqual([{ name: 'Hassan K.', legal: { isCompany: false, city: 'Fès' } }]);
    await waitFor(() => expect(router.state.location.pathname).toMatch(/^\/a\/ventes\/clients\/0{8}-/));
    expect(await screen.findByText(/En attente du Vérificateur/)).toBeInTheDocument();
  });

  it('an archived customer opens read-only with "Désarchiver" in the gear', async () => {
    const archived = demoCustomers().find((c) => !c.active)!;
    const { user, server } = renderAt(`/a/ventes/clients/${archived.id}`);
    expect(await screen.findByRole('heading', { level: 1, name: archived.name })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Actions' }));
    await user.click(screen.getByRole('menuitem', { name: 'Désarchiver' }));
    await waitFor(() => expect(server.customers.updates).toEqual([{ customerId: archived.id, fields: { active: true } }]));
    expect(await screen.findByRole('textbox', { name: 'Nom' })).toBeInTheDocument();
  });
  it('D5: /new for a company customer defaults Raison sociale from Nom as typed and on save', async () => {
    const { user, server } = renderAt('/a/ventes/clients/new');
    const name = await screen.findByRole('textbox', { name: 'Nom' });
    const legalName = screen.getByRole('textbox', { name: 'Raison sociale' });
    await user.type(name, 'Menuiserie Atlas');
    expect(legalName).toHaveValue('Menuiserie Atlas');
    await user.click(screen.getByRole('button', { name: 'Enregistrer' }));
    expect(await screen.findByText(/Client créé/)).toBeInTheDocument();
    expect(server.customers.creates).toEqual([{ name: 'Menuiserie Atlas', legal: { isCompany: true, legalName: 'Menuiserie Atlas' } }]);
  });

  it('F2: editing phone of an approved company customer with blank legalName does not send legalName or re-open Checker', async () => {
    const blankLegal = demoCustomers().map((c, i) => (i === 0 ? { ...c, legalName: null } : c));
    const server = salesServer([], blankLegal);
    const transport = fixtureTransport([fixture(mePermissions, ALL), ...server.entries, ...chatterServer().entries], {
      'GET /v1/web/session': { status: 200, body: { state: 'signed_in', displayName: 'Samir' } },
    });
    const router = createMemoryRouter(appRoutes(), { initialEntries: [`/a/ventes/clients/${FIRST.id}`] });
    render(
      <SessionGate transport={transport} queryClient={createQueryClient()}>
        <ShellConfigProvider views={VIEWS}>
          <RouterProvider router={router} />
        </ShellConfigProvider>
      </SessionGate>,
    );
    const user = userEvent.setup();
    const phone = await screen.findByRole('textbox', { name: 'Téléphone' });
    await user.clear(phone);
    await user.type(phone, '0522 99 88 77');
    await user.click(screen.getByRole('button', { name: 'Enregistrer' }));
    await waitFor(() => expect(server.customers.updates).toEqual([{ customerId: FIRST.id, fields: { phone: '0522 99 88 77' } }]));
    expect(screen.queryByText(/Vérificateur/)).toBeNull();
  });

  it('F2: renaming an existing company customer whose legalName equals name leaves legalName unchanged', async () => {
    const sameLegal = demoCustomers().map((c, i) => (i === 0 ? { ...c, legalName: c.name } : c));
    const server = salesServer([], sameLegal);
    const transport = fixtureTransport([fixture(mePermissions, ALL), ...server.entries, ...chatterServer().entries], {
      'GET /v1/web/session': { status: 200, body: { state: 'signed_in', displayName: 'Samir' } },
    });
    const router = createMemoryRouter(appRoutes(), { initialEntries: [`/a/ventes/clients/${FIRST.id}`] });
    render(
      <SessionGate transport={transport} queryClient={createQueryClient()}>
        <ShellConfigProvider views={VIEWS}>
          <RouterProvider router={router} />
        </ShellConfigProvider>
      </SessionGate>,
    );
    const user = userEvent.setup();
    const name = await screen.findByRole('textbox', { name: 'Nom' });
    const legalName = screen.getByRole('textbox', { name: 'Raison sociale' });
    expect(legalName).toHaveValue(FIRST.name);
    await user.clear(name);
    await user.type(name, 'Nouveau Nom Commercial');
    expect(legalName).toHaveValue(FIRST.name);
    await user.click(screen.getByRole('button', { name: 'Enregistrer' }));
    await waitFor(() => expect(server.customers.updates).toEqual([{ customerId: FIRST.id, fields: { name: 'Nouveau Nom Commercial' } }]));
  });
});

describe('record bar (computer)', () => {
  it('smart buttons that would wrap fold from the last one into "Plus", and stay links', async () => {
    // jsdom lays nothing out: say "computer", and draw every button after the first one on a second line
    vi.stubGlobal('matchMedia', (query: string) => ({ matches: query === '(width >= 64em)', media: query, addEventListener: () => {}, removeEventListener: () => {} }));
    const top = vi.spyOn(HTMLElement.prototype, 'offsetTop', 'get').mockImplementation(function (this: HTMLElement) {
      return this.parentElement?.classList.contains('o-smart-buttons') && this.previousElementSibling ? 40 : 0;
    });
    try {
      const { user } = renderAt(`/a/ventes/clients/${FIRST.id}`, [...ALL, 'sales.manage']);
      const more = await screen.findByRole('button', { name: 'Plus' }, { timeout: 15_000 });
      await waitFor(() => expect(document.querySelectorAll('.o-smart-buttons > a, .o-smart-buttons > button')).toHaveLength(0));
      await user.click(more);
      const items = screen.getAllByRole('menuitem');
      expect(items.length).toBeGreaterThan(1);
      expect(items.some((x) => x.tagName === 'A' && x.getAttribute('href')?.startsWith('/a/'))).toBe(true);
    } finally {
      top.mockRestore();
      vi.unstubAllGlobals();
    }
  });
});

describe('customer helpers', () => {
  it('createInput: isCompany always, company legalName defaults from name when blank, individual omits it, terms as a number', () => {
    const d = { kind: 'company' as const, name: ' Atlas ', legalName: '', ice: ' 001122334000055 ', taxId: '', tradeRegister: '', tradeRegisterCity: '', professionalTax: '', address: '', city: '', phone: '', paymentTermsDays: '45' };
    expect(createInput(d)).toEqual({ name: 'Atlas', legal: { isCompany: true, legalName: 'Atlas', ice: '001122334000055', paymentTermsDays: 45 } });
    expect(createInput({ ...d, kind: 'individual' })).toEqual({ name: 'Atlas', legal: { isCompany: false, ice: '001122334000055', paymentTermsDays: 45 } });
  });

  it('checkBanner: waiting / rejected say so, approved / none say nothing', () => {
    expect(checkBanner({ ...FIRST_REC, checkStatus: 'waiting' })?.tone).toBe('warning');
    expect(checkBanner({ ...FIRST_REC, checkStatus: 'rejected' })?.tone).toBe('danger');
    expect(checkBanner({ ...FIRST_REC, checkStatus: 'approved' })).toBeNull();
    expect(checkBanner({ ...FIRST_REC, checkStatus: 'none' })).toBeNull();
  });

  it('smart buttons: hidden on null counts (no sales.view), shown with 0', () => {
    // the projects button has no count (customers.get has none) and needs no sales right
    expect(customerSmartButtons({ ...FIRST_REC, salesCount: null, invoiceCount: null }).map((b) => b.id)).toEqual(['projects']);
    expect(customerSmartButtons({ ...FIRST_REC, salesCount: 0, invoiceCount: 2 }).map((b) => [b.id, b.count])).toEqual([
      ['quotes', null],
      ['sales', 0],
      ['invoices', 2],
      ['projects', null],
    ]);
  });
});

describe('changedFields', () => {
  it('sends only changed keys (no silent legalName fill on edit); clearing legalName sends null; legal keys are the database list', () => {
    const base = { kind: 'company' as const, name: FIRST.name, legalName: 'Atelier Atlas SARL', ice: '001122334000055', taxId: '', tradeRegister: '12345', tradeRegisterCity: 'Marrakech', professionalTax: '', address: FIRST.address!, city: 'Marrakech', phone: FIRST.phone ?? '', paymentTermsDays: '30' };
    expect(changedFields(base, FIRST_REC)).toEqual({});
    expect(changedFields({ ...base, legalName: '  ' }, FIRST_REC)).toEqual({ legalName: null });
    expect(changedFields({ ...base, legalName: '', phone: '0522 11 22 33' }, { ...FIRST_REC, legalName: null })).toEqual({ phone: '0522 11 22 33' });
    expect(changedFields({ ...base, kind: 'individual', legalName: '  ' }, FIRST_REC)).toEqual({ isCompany: false, legalName: null });
    expect(changedFields({ ...base, kind: 'individual', paymentTermsDays: '60' }, FIRST_REC)).toEqual({ isCompany: false, paymentTermsDays: 60 });
    expect(touchesLegal({ phone: '1' })).toBe(false);
    expect(touchesLegal({ isCompany: false })).toBe(true);
    expect(touchesLegal({ city: 'Fès' })).toBe(true);
  });
});
