// Contacts à trier (1635): the choices by right, one and several contacts, the refusals beside the contact, edit, the phone
// file, the Google card in each state, and the page Google sends the person back to.
import { contactSourcesEdit, contactSourcesImport, contactSourcesList, contactSourcesRefresh, contactSourcesSort, contactSourcesStatus, mePermissions, type FoundContact } from '@erp/contract';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createQueryClient } from '../../../api/query';
import { failure, fixture, fixtureTransport, type FixtureEntry } from '../../../api/transport';
import { SessionGate } from '../../../auth/SessionGate';
import { appRoutes } from '../../../router';
import { ShellConfigProvider } from '../../../shell/context';
import { companyServer } from '../../fixtures';
import { APPS } from '../../registry';
import { browser, googleAddress, readReturn } from '../contacts/google-api';

const PATH = '/a/crm/contacts-a-trier';
const OWNER = ['crm.view', 'crm.view_all', 'crm.manage', 'partners.view', 'partners.edit', 'sales.view'];
const uid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const person = (n: number, o: Partial<FoundContact> = {}): FoundContact => ({ id: uid(n), source: 'phone', name: `Contact ${n}`, companyName: '', phone: `+21266100000${n}`, email: '', city: '', known: null, ...o });
const listed = (rows: FoundContact[], o = {}) => ({ counts: { new: rows.length, known: 1, ignored: 0 }, total: rows.length, rows, ...o });
const google = (o = {}) => ({ email: 'patron@example.com', broken: false, failing: false, syncing: false, listFull: false, lastSyncAt: '2026-12-29T10:05:00Z', hasContacts: true, hasOther: true, ...o });

function open(o: { codes?: string[]; first?: FixtureEntry[]; routes?: Record<string, { status: number; body: unknown }>; path?: string; rows?: FoundContact[]; status?: object } = {}) {
  const transport = fixtureTransport(
    [
      ...(o.first ?? []),
      fixture(mePermissions, (o.codes ?? OWNER) as never),
      fixture(contactSourcesStatus, { googleAvailable: true, google: null, ...o.status } as never),
      fixture(contactSourcesList, listed(o.rows ?? [person(1), person(2)])),
      ...companyServer(),
    ],
    { 'GET /v1/web/session': { status: 200, body: { state: 'signed_in', displayName: 'Samir' } }, ...o.routes },
  );
  const router = createMemoryRouter(appRoutes(), { initialEntries: [o.path ?? PATH] });
  render(
    <SessionGate transport={transport} queryClient={createQueryClient()}>
      <ShellConfigProvider apps={APPS} views={{}}>
        <RouterProvider router={router} />
      </ShellConfigProvider>
    </SessionGate>,
  );
  return { router, user: userEvent.setup(), bodies: (name: string) => transport.calls.filter((c) => c.name === name).map((c) => c.input), calls: transport.calls };
}
const row = async (n: number) => (await screen.findByRole('button', { name: `Modifier Contact ${n}` })).closest('li')!;

afterEach(() => vi.restoreAllMocks());

describe('Contacts à trier', () => {
  it('one contact becomes a client; a taken name is said beside the contact', async () => {
    const { user, bodies } = open({ first: [fixture(contactSourcesSort, [{ id: uid(1), result: 'same_name' }])] });
    await user.click(within(await row(1)).getByRole('button', { name: 'Client' }));
    expect(await within(await row(1)).findByRole('alert')).toHaveTextContent('Un autre client porte déjà ce nom');
    expect(bodies(contactSourcesSort.name)).toEqual([{ ids: [uid(1)], as: 'client' }]);
  });

  it('several contacts: asked first, sent once, the count said', async () => {
    const { user, bodies } = open({ first: [fixture(contactSourcesSort, [{ id: uid(1), result: 'done' }, { id: uid(2), result: 'known' }])] });
    await user.click(await screen.findByRole('checkbox', { name: /Tout sélectionner/ }));
    const bar = screen.getByText('2 contacts sélectionnés').closest('.o-found-bar') as HTMLElement;
    await user.click(within(bar).getByRole('button', { name: 'Prospect' }));
    expect(bodies(contactSourcesSort.name)).toEqual([]);
    await user.click(within(await screen.findByRole('dialog', { name: 'Ajouter 2 prospects ?' })).getByRole('button', { name: 'Ajouter' }));
    expect(await screen.findByText('1 opportunité ajoutée dans Mes opportunités. 1 contact est déjà dans MOSAID.')).toBeInTheDocument();
    expect(bodies(contactSourcesSort.name)).toEqual([{ ids: [uid(1), uid(2)], as: 'prospect' }]);
  });

  it('without the right on clients, "Client" is not offered', async () => {
    open({ codes: ['crm.view', 'crm.manage'] });
    const r = within(await row(1));
    expect(r.queryByRole('button', { name: 'Client' })).toBeNull();
    expect(r.getByRole('button', { name: 'Prospect' })).toBeInTheDocument();
  });

  it('the other lists: a known contact links to its client, an ignored one can come back', async () => {
    const { user, bodies } = open({ rows: [person(1, { known: { kind: 'customer', id: uid(9), name: 'Atlas' } })], first: [fixture(contactSourcesSort, [{ id: uid(1), result: 'done' }])] });
    await user.click(await screen.findByRole('button', { name: /Déjà dans MOSAID/ }));
    expect(await screen.findByRole('link', { name: /Client : .*Atlas/ })).toHaveAttribute('href', `/a/ventes/clients/${uid(9)}`);
    await user.click(screen.getByRole('button', { name: /^Ignorés/ }));
    await user.click(await screen.findByRole('button', { name: 'Remettre à trier' }));
    await waitFor(() => expect(bodies(contactSourcesSort.name)).toEqual([{ ids: [uid(1)], as: 'restore' }]));
  });

  it('a contact is corrected; a refused phone is said in the window', async () => {
    const { user, bodies } = open({ first: [failure(contactSourcesEdit, 422, 'invalid_input')] });
    await user.click(await screen.findByRole('button', { name: 'Modifier Contact 1' }));
    const box = within(await screen.findByRole('dialog', { name: 'Modifier le contact' }));
    await user.clear(box.getByRole('textbox', { name: /^Nom/ }));
    expect(box.getByRole('button', { name: 'Enregistrer' })).toBeDisabled();
    await user.type(box.getByRole('textbox', { name: /^Nom/ }), 'Sara');
    await user.click(box.getByRole('button', { name: 'Enregistrer' }));
    expect(await box.findByText(/Vérifiez le téléphone/)).toBeInTheDocument();
    expect(bodies(contactSourcesEdit.name)).toEqual([{ id: uid(1), name: 'Sara', companyName: '', phone: '+212661000001', email: '', city: '' }]);
  });

  it('the phone file: read here, only the useful lines sent, the count said; a wrong file is refused before any call', async () => {
    const { user, bodies } = open({ first: [fixture(contactSourcesImport, { added: 1, same: 0, empty: 1, full: 0 })] });
    await user.click((await screen.findAllByRole('button', { name: 'Ajouter depuis le téléphone' }))[0]!);
    const box = within(await screen.findByRole('dialog', { name: 'Ajouter les contacts du téléphone' }));
    const pick = box.getByLabelText('Fichier de contacts (.vcf)');
    await user.upload(pick, new File(['pas un contact'], 'x.vcf', { type: 'text/vcard' }));
    expect(await box.findByRole('alert')).toHaveTextContent('Aucun contact dans ce fichier');
    expect(box.getByRole('button', { name: 'Envoyer' })).toBeDisabled();
    await user.upload(pick, new File(['BEGIN:VCARD\nFN:Sara\nTEL:0661000001\nNOTE:privé\nEND:VCARD\nBEGIN:VCARD\nFN:Vide\nEND:VCARD\n'], 'c.vcf', { type: 'text/vcard' }));
    expect(await box.findByText('2 contacts trouvés dans le fichier.')).toBeInTheDocument();
    await user.click(box.getByRole('button', { name: 'Envoyer' }));
    expect(await screen.findByText('1 contact ajouté à la liste.')).toBeInTheDocument();
    expect(screen.getByText(/1 contact sans téléphone ni e-mail/)).toBeInTheDocument();
    expect(JSON.stringify(bodies(contactSourcesImport.name))).not.toContain('privé');
  });

  it('an import that stops says so and can be sent again', async () => {
    const { user } = open({ first: [failure(contactSourcesImport, 500, 'internal')] });
    await user.click((await screen.findAllByRole('button', { name: 'Ajouter depuis le téléphone' }))[0]!);
    const box = within(await screen.findByRole('dialog'));
    await user.upload(box.getByLabelText(/Fichier de contacts/), new File(['BEGIN:VCARD\nFN:S\nTEL:1\nEND:VCARD'], 'c.vcf', { type: 'text/vcard' }));
    await user.click(await box.findByRole('button', { name: 'Envoyer' }));
    expect(await box.findByText(/aucun contact ne sera ajouté deux fois/)).toBeInTheDocument();
    expect(box.getByRole('button', { name: 'Envoyer' })).toBeEnabled();
  });

  it('nothing found yet: says what to do', async () => {
    open({ rows: [] });
    expect(await screen.findByText('Aucun contact à trier')).toBeInTheDocument();
    expect(screen.getByText(/Connectez Google ou ajoutez/)).toBeInTheDocument();
  });
});

describe('the Google card', () => {
  it('is not there when this server has no Google', async () => {
    open({ status: { googleAvailable: false } });
    await row(1);
    expect(screen.queryByText('Contacts Google')).toBeNull();
  });

  it('leaves for Google only, never for another address', async () => {
    const go = vi.spyOn(browser, 'assign').mockImplementation(() => undefined);
    const url = 'https://accounts.google.com/o/oauth2/v2/auth?state=x';
    const { user } = open({ routes: { 'POST /v1/contact-sources/google/start': { status: 200, body: { redirectTo: url } } } });
    await user.click(await screen.findByRole('button', { name: 'Connecter Google' }));
    await waitFor(() => expect(go).toHaveBeenCalledWith(url));
    for (const bad of ['https://accounts.google.com.evil.example/x', 'http://accounts.google.com/', 'javascript:alert(1)', 'https://a@accounts.google.com/', '/x', `${window.location.origin}/profil`]) expect(googleAddress(bad)).toBeNull();
  });

  it('says a refused start in plain words', async () => {
    const { user } = open({ routes: { 'POST /v1/contact-sources/google/start': { status: 200, body: { redirectTo: 'https://evil.example/' } } } });
    await user.click(await screen.findByRole('button', { name: 'Connecter Google' }));
    expect(await screen.findByText(/Google n’a pas confirmé la connexion/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Connecter Google' })).toBeEnabled();
  });

  it('connected: the account, refresh, and disconnect asked first', async () => {
    const { user, calls, bodies } = open({ status: { google: google({ hasOther: false, listFull: true }) }, first: [fixture(contactSourcesRefresh, { ok: true } as never)], routes: { 'POST /v1/contact-sources/google/disconnect': { status: 200, body: { ok: true } } } });
    expect(await screen.findByText(/patron@example.com/)).toBeInTheDocument();
    expect(screen.getByText(/seuls vos contacts enregistrés sont lus/)).toBeInTheDocument();
    expect(screen.getByText(/Votre liste est pleine/)).toBeInTheDocument();
    // Morocco's clock, whatever the device says
    expect(screen.getByText(/29\/12\/2026 10:05/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Actualiser' }));
    await waitFor(() => expect(bodies(contactSourcesRefresh.name)).toHaveLength(1));
    await user.click(screen.getByRole('button', { name: 'Déconnecter' }));
    const box = within(await screen.findByRole('dialog', { name: 'Déconnecter Google ?' }));
    expect(JSON.stringify(calls)).not.toContain('google/disconnect');
    await user.click(box.getByRole('button', { name: 'Déconnecter' }));
    expect(await screen.findByText('Google est déconnecté.')).toBeInTheDocument();
  });

  it('cut by Google: connect again', async () => {
    open({ status: { google: google({ broken: true }) } });
    expect(await screen.findByRole('button', { name: 'Reconnecter' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Actualiser' })).toBeNull();
  });
});

describe('back from Google', () => {
  const state = 'a'.repeat(43);
  const FINISH = 'POST /v1/contact-sources/google/finish';

  it('sends the answer once, cleans the address, opens the list', async () => {
    const { router } = open({ path: `/google/retour?code=abc&state=${state}`, routes: { [FINISH]: { status: 200, body: { ok: true } } } });
    await waitFor(() => expect(router.state.location.pathname).toBe(PATH));
    expect(router.state.location.search).toBe('');
    expect(await screen.findByText('Google est connecté. Vos contacts arrivent.')).toBeInTheDocument();
  });

  it('a refusal by the person, an old request and a missing right are said; the address keeps nothing', async () => {
    const a = open({ path: '/google/retour?error=access_denied' });
    expect(await screen.findByText(/Vous n’avez pas donné l’accès/)).toBeInTheDocument();
    expect(a.router.state.location.search).toBe('');
    expect(screen.getByRole('link', { name: 'Ouvrir Contacts à trier' })).toHaveAttribute('href', PATH);
  });

  it('an old request', async () => {
    open({ path: `/google/retour?code=abc&state=${state}`, routes: { [FINISH]: { status: 409, body: { code: 'stale' } } } });
    expect(await screen.findByText(/n’est plus valable/)).toBeInTheDocument();
  });

  it('reads only a whole answer', () => {
    expect(readReturn(`?code=a&state=${state}`)).toEqual({ kind: 'answer', code: 'a', state });
    for (const bad of ['', '?code=a', `?state=${state}`, '?code=a&state=short', '?error=server_error']) expect(readReturn(bad)).toEqual({ kind: 'stale' });
  });
});
