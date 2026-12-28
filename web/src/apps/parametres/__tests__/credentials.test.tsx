// 0193 Paramètres › Utilisateurs: "Générer des identifiants" (PIN asked again in the dialog) -> the "Fiche d'accès"
// shown once (app address, identifier, temporary password, its end, Imprimer / Copier), forgotten on close;
// the badges "Invité · expire le …" / "Actif"; the button never on an owner, a stronger role or a shop account.
import { mePermissions } from '@erp/contract';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createQueryClient } from '../../../api/query';
import { fixture, fixtureTransport, type FixtureEntry, type RouteFixtures } from '../../../api/transport';
import { sheetUntil } from '../../../auth/AccessSheetDialog';
import { SessionGate } from '../../../auth/SessionGate';
import '../../../i18n';
import { appRoutes } from '../../../router';
import { ShellConfigProvider, type ViewRenderers } from '../../../shell/context';
import { FormView } from '../../../views/form/FormView';
import { KanbanView } from '../../../views/kanban/KanbanView';
import { ListView } from '../../../views/list/ListView';
import { companyServer } from '../../fixtures';
import { adminServer, demoPeople, GOOD_PIN, PERSON, type AdminOptions } from '../fixtures';
import { accessState, canIssueCredentials, inviteState, pendingInvites } from '../logic';
import { accessBadge, personActions } from '../users';

const VIEWS: ViewRenderers = {
  list: (p) => <ListView {...p} />,
  kanban: (p) => <KanbanView {...p} />,
  form: (p) => (p.action.form && p.recordId ? <FormView def={p.action.form} recordId={p.recordId} /> : null),
};

const OWNER_CODES = ['users.manage', 'company.edit', 'employees.view', 'sales.view', 'sales.manage'];

function renderAt(path: string, opts: { permissions?: string[]; admin?: AdminOptions; first?: FixtureEntry[]; recoveryEmail?: string; routes?: RouteFixtures } = {}) {
  const admin = adminServer(opts.admin);
  const transport = fixtureTransport([...(opts.first ?? []), fixture(mePermissions, opts.permissions ?? OWNER_CODES), ...companyServer({ isOwner: opts.admin?.owner ?? true, recoveryEmail: opts.recoveryEmail ?? null }), ...admin.entries], {
    'GET /v1/web/session': { status: 200, body: { state: 'signed_in', displayName: 'Samir Démo' } },
    'POST /v1/files': (b) => ({ status: 200, body: { id: new URLSearchParams((b as { query: string }).query).get('id'), mime: 'image/png', bytes: 10 } }),
    ...admin.routes,
    ...opts.routes,
  });
  const router = createMemoryRouter(appRoutes(), { initialEntries: [path] });
  render(
    <SessionGate transport={transport} queryClient={createQueryClient()}>
      <ShellConfigProvider views={VIEWS}>
        <RouterProvider router={router} />
      </ShellConfigProvider>
    </SessionGate>,
  );
  return { router, admin, user: userEvent.setup(), calls: (name: string) => transport.calls.filter((c) => c.name === name) };
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-11-20T10:00:00Z'));
});
afterEach(() => { vi.useRealTimers(); });

describe('0193 access sheets', () => {
  const person = (id: string) => demoPeople().find((p) => p.userId === id)!;

  it('rules: the button never on an owner, a person the caller may not manage, a shop account or an archived person', () => {
    expect(canIssueCredentials(person(PERSON.karim))).toBe(true);
    expect(canIssueCredentials(person(PERSON.owner))).toBe(false);
    expect(canIssueCredentials({ ...person(PERSON.karim), manageable: false })).toBe(false);
    expect(canIssueCredentials(person(PERSON.shop))).toBe(false);
    expect(canIssueCredentials(person(PERSON.archived))).toBe(false);
    expect(personActions(person(PERSON.karim)).map((a) => a.id)).toContain('credentials');
    expect(personActions(person(PERSON.shop)).map((a) => a.id)).not.toContain('credentials');
  });

  it('marks an unused sheet as expired once its deadline has passed', () => {
    vi.setSystemTime(new Date('2026-11-26T12:00:00Z'));
    expect(accessBadge(person(PERSON.noPin))?.text).toMatch(/^Fiche expirée le 25\/11\/2026/);
  });

  it('badges: an unused sheet -> "Invité · expire le …"; his own password -> "Actif"; none -> nothing', () => {
    expect(accessState(person(PERSON.noPin))).toBe('invited');
    expect(accessBadge(person(PERSON.noPin))?.text).toBe(`Invité · expire le ${sheetUntil('2026-11-25T10:00:00Z')}`);
    expect(sheetUntil('2026-11-25T10:00:00Z')).toMatch(/^25\/11\/2026 \d{2}:\d{2}$/);
    expect(accessState(person(PERSON.karim))).toBe('active');
    expect(accessBadge(person(PERSON.karim))).toMatchObject({ tone: 'success', labelKey: 'parametres:users.access.active' });
    expect(accessState(person(PERSON.nadia))).toBeNull();
    expect(accessState({ ...person(PERSON.shop), hasPassword: true })).toBeNull();
  });

  it('the list shows the badges', async () => {
    renderAt('/a/parametres/utilisateurs');
    const hind = within(await screen.findByRole('table')).getByText('Hind Nouvelle').closest('tr')!;
    expect(within(hind).getByText(/^Invité · expire le 25\/11\/2026/)).toBeInTheDocument();
    expect(within(screen.getByText('Karim Exemple').closest('tr')!).getAllByText('Actif').length).toBe(2);
  });

  it('Générer des identifiants: PIN in the dialog, then the sheet shown once; closing forgets it', async () => {
    const { user, calls, admin } = renderAt(`/a/parametres/utilisateurs/${PERSON.karim}`);
    await user.click(await screen.findByRole('button', { name: 'Générer des identifiants' }));
    const ask = await screen.findByRole('dialog', { name: 'Générer des identifiants' });
    expect(within(ask).getByText(/valables 7 jours et une seule fois/)).toBeInTheDocument();
    await user.click(within(ask).getByRole('button', { name: 'Générer la fiche' }));
    await user.type(await within(screen.getByRole('dialog')).findByLabelText('Code PIN (6 chiffres)'), GOOD_PIN);
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Valider' }));

    const sheet = await screen.findByRole('dialog', { name: "Fiche d'accès" });
    const password = admin.state.sheets[0]!;
    expect(password).toMatch(/^[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}$/);
    expect(within(sheet).getByText(password)).toBeInTheDocument();
    expect(within(sheet).getByText(window.location.origin)).toBeInTheDocument();
    expect(within(sheet).getByText('+212612340012')).toBeInTheDocument();
    expect(within(sheet).getByText(/^Valable jusqu'au 25\/11\/2026/)).toBeInTheDocument();
    expect(within(sheet).getByText(/À usage unique : vous choisirez votre mot de passe/)).toBeInTheDocument();
    expect(within(sheet).getByText(/Ce mot de passe ne sera plus affiché/)).toBeInTheDocument();
    expect(calls('POST /v1/auth/credentials')).toHaveLength(2);
    expect(calls('POST /v1/auth/credentials')[1]!.input).toEqual({ userId: PERSON.karim });
    expect(calls('POST /v1/auth/step-up')).toHaveLength(1);

    // Copier: the whole sheet as text
    const writeText = vi.fn((_text: string) => Promise.resolve());
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    await user.click(within(sheet).getByRole('button', { name: 'Copier' }));
    await waitFor(() => expect(writeText).toHaveBeenCalledTimes(1));
    expect(writeText.mock.calls[0]![0]).toContain(`Mot de passe provisoire : ${password}`);
    // Imprimer: the browser's print
    const print = vi.spyOn(window, 'print').mockImplementation(() => undefined);
    await user.click(within(sheet).getByRole('button', { name: 'Imprimer' }));
    expect(print).toHaveBeenCalledTimes(1);
    print.mockRestore();

    // never in storage or the address bar; gone after close
    expect(JSON.stringify({ ...localStorage, ...sessionStorage })).not.toContain(password);
    expect(window.location.href).not.toContain(password);
    await user.click(within(sheet).getAllByRole('button', { name: 'Fermer' }).at(-1)!);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(document.body.textContent).not.toContain(password);
    expect(admin.state.people.find((p) => p.userId === PERSON.karim)!.invitedUntil).not.toBeNull();
  });

  it('no button on an owner', async () => {
    renderAt(`/a/parametres/utilisateurs/${PERSON.otherOwner}`);
    expect(await screen.findByText("Propriétaire du compte : personne d'autre ne peut le modifier.")).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Générer des identifiants' })).toBeNull();
  });

  it('a refusal is said plainly', async () => {
    const { user } = renderAt(`/a/parametres/utilisateurs/${PERSON.karim}`, { admin: { fresh: true }, routes: { 'POST /v1/auth/credentials': { status: 403, body: { code: 'forbidden_role' } } } });
    await user.click(await screen.findByRole('button', { name: 'Générer des identifiants' }));
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Générer la fiche' }));
    expect(await screen.findByText("Vous ne pouvez pas générer d'identifiants pour cette personne.")).toBeInTheDocument();
  });
});

describe('0193 access sheet: QA fixes', () => {
  const SHEET_ANSWER = { status: 200, body: { login: '+212612340012', temporaryPassword: 'K7QM-4HX2-0042', expiresAt: '2026-11-25T10:00:00Z' } };

  it('a blocked clipboard is not a success: a warning, and a note stays in the dialog', async () => {
    const { user } = renderAt(`/a/parametres/utilisateurs/${PERSON.karim}`, { admin: { fresh: true } });
    await user.click(await screen.findByRole('button', { name: 'Générer des identifiants' }));
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Générer la fiche' }));
    const sheet = await screen.findByRole('dialog', { name: "Fiche d'accès" });
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: () => Promise.reject(new Error('blocked')) }, configurable: true });
    await user.click(within(sheet).getByRole('button', { name: 'Copier' }));
    expect(await within(sheet).findByText(/La copie n'a pas marché/)).toHaveAttribute('role', 'alert');
    expect(screen.queryByText('Fiche copiée')).toBeNull();
  });

  it('refused after a good PIN: back to the first step with the reason; Réessayer sends again without the PIN', async () => {
    const { user, calls } = renderAt(`/a/parametres/utilisateurs/${PERSON.karim}`, {
      routes: { 'POST /v1/auth/credentials': [{ status: 401, body: { code: 'pin_required' } }, { status: 503, body: { code: 'busy' } }, SHEET_ANSWER] },
    });
    await user.click(await screen.findByRole('button', { name: 'Générer des identifiants' }));
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Générer la fiche' }));
    await user.type(await within(screen.getByRole('dialog')).findByLabelText('Code PIN (6 chiffres)'), GOOD_PIN);
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Valider' }));
    const retry = await screen.findByRole('button', { name: 'Réessayer' });
    const ask = screen.getByRole('dialog', { name: 'Générer des identifiants' });
    expect(within(ask).queryByLabelText('Code PIN (6 chiffres)')).toBeNull();
    await waitFor(() => expect(ask.contains(document.activeElement)).toBe(true));
    await user.click(retry);
    expect(await screen.findByRole('dialog', { name: "Fiche d'accès" })).toBeInTheDocument();
    expect(calls('POST /v1/auth/credentials')).toHaveLength(3);
    expect(calls('POST /v1/auth/step-up')).toHaveLength(1);
  });

  it('refused (403) after a good PIN: the plain sentence on the first step', async () => {
    const { user } = renderAt(`/a/parametres/utilisateurs/${PERSON.karim}`, {
      routes: { 'POST /v1/auth/credentials': [{ status: 401, body: { code: 'pin_required' } }, { status: 403, body: { code: 'forbidden_role' } }] },
    });
    await user.click(await screen.findByRole('button', { name: 'Générer des identifiants' }));
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Générer la fiche' }));
    await user.type(await within(screen.getByRole('dialog')).findByLabelText('Code PIN (6 chiffres)'), GOOD_PIN);
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Valider' }));
    expect(await screen.findByText("Vous ne pouvez pas générer d'identifiants pour cette personne.")).toBeInTheDocument();
    expect(screen.getByRole('dialog', { name: 'Générer des identifiants' })).toBeInTheDocument();
    expect(screen.queryByLabelText('Code PIN (6 chiffres)')).toBeNull();
  });

  it('a wrong PIN: said, the field emptied and focused', async () => {
    const { user } = renderAt(`/a/parametres/utilisateurs/${PERSON.karim}`);
    await user.click(await screen.findByRole('button', { name: 'Générer des identifiants' }));
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Générer la fiche' }));
    const field = await within(screen.getByRole('dialog')).findByLabelText('Code PIN (6 chiffres)');
    await user.type(field, '111222');
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Valider' }));
    expect(await within(screen.getByRole('dialog')).findByText('Code PIN incorrect. Réessayez.')).toBeInTheDocument();
    const again = within(screen.getByRole('dialog')).getByLabelText('Code PIN (6 chiffres)');
    expect(again).toHaveValue('');
    expect(again).toHaveFocus();
  });
});

describe('next step after adding a person, and the pending invites', () => {
  const person = (id: string) => demoPeople().find((p) => p.userId === id)!;
  const ROLE_CHEF = demoPeople().find((p) => p.userId === PERSON.karim)!.roleId;

  it('his phone is the one primary choice for someone with no access yet (the sheet, which asks for an e-mail, stays secondary)', () => {
    const fresh = { ...person(PERSON.nadia), hasPin: false };
    const actions = personActions(fresh);
    expect(actions.find((a) => a.id === 'enrol')?.primary).toBe(true);
    expect(actions.find((a) => a.id === 'credentials')?.primary).toBeFalsy();
    expect(personActions(person(PERSON.karim)).find((a) => a.id === 'enrol')?.primary).toBe(false);
  });

  it("after Enregistrer: Donner l'accès shows the access sheet, closing it opens the form of the person", async () => {
    const { user, router, admin } = renderAt('/a/parametres/nouvel-utilisateur', { admin: { fresh: true } });
    await user.type(await screen.findByLabelText('Nom'), 'Salma Comptable');
    await user.type(screen.getByLabelText('Téléphone'), '06 22 33 44 55');
    await user.selectOptions(screen.getByRole('combobox', { name: 'Rôle' }), ROLE_CHEF);
    await user.click(screen.getByRole('button', { name: 'Enregistrer' }));
    await user.click(await screen.findByRole('button', { name: "Donner l'accès" }));
    const ask = await screen.findByRole('dialog', { name: 'Générer des identifiants' });
    await user.click(within(ask).getByRole('button', { name: 'Générer la fiche' }));
    const sheet = await screen.findByRole('dialog', { name: "Fiche d'accès" });
    expect(within(sheet).getByText(admin.state.sheets[0]!)).toBeInTheDocument();
    await user.click(within(sheet).getAllByRole('button', { name: 'Fermer' }).at(-1)!);
    await waitFor(() => expect(router.state.location.pathname).toMatch(/^\/a\/parametres\/utilisateurs\/.+/));
  });

  it('rules: pending = sheet not used yet (even over) or nothing given; never an owner, a shop phone, an archived or a signed-in person', () => {
    const all = demoPeople();
    expect(pendingInvites(all).map((p) => p.displayName)).toEqual(['Hind Nouvelle']);
    expect(pendingInvites([{ ...person(PERSON.nadia), hasPin: false }]).map((p) => p.displayName)).toEqual(['Nadia Fictive']);
    expect(pendingInvites([{ ...person(PERSON.karim), hasPassword: true, invitedUntil: null }])).toEqual([]);
    expect(inviteState({ invitedUntil: '2026-11-25T10:00:00Z' }, new Date('2026-11-20T00:00:00Z'))).toBe('valid');
    expect(inviteState({ invitedUntil: '2026-11-25T10:00:00Z' }, new Date('2026-12-01T00:00:00Z'))).toBe('expired');
    expect(inviteState({ invitedUntil: null }, new Date())).toBe('none');
  });

  it('the list has "Invitations en attente" with Renvoyer la fiche (same sheet dialog), and never a password', async () => {
    vi.setSystemTime(new Date('2026-11-26T10:00:00Z'));
    const { user, admin, calls } = renderAt('/a/parametres/utilisateurs');
    const panel = await screen.findByRole('region', { name: 'Invitations en attente (1)' });
    expect(within(panel).getByText('Hind Nouvelle')).toBeInTheDocument();
    expect(within(panel).getByText(/^Fiche expirée le 25\/11\/2026/)).toBeInTheDocument();
    expect(within(panel).getByRole('button', { name: 'Renvoyer le code' })).toBeInTheDocument();
    expect(within(panel).queryByText(/[0-9A-Z]{4}-[0-9A-Z]{4}-[0-9A-Z]{4}/)).toBeNull();
    await user.click(within(panel).getByRole('button', { name: 'Renvoyer la fiche' }));
    const ask = await screen.findByRole('dialog', { name: 'Générer des identifiants' });
    await user.click(within(ask).getByRole('button', { name: 'Générer la fiche' }));
    await user.type(await within(screen.getByRole('dialog')).findByLabelText('Code PIN (6 chiffres)'), GOOD_PIN);
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Valider' }));
    const sheet = await screen.findByRole('dialog', { name: "Fiche d'accès" });
    const password = admin.state.sheets[0]!;
    expect(within(sheet).getByText(password)).toBeInTheDocument();
    expect(calls('POST /v1/auth/credentials').at(-1)!.input).toEqual({ userId: PERSON.noPin });
    await user.click(within(sheet).getAllByRole('button', { name: 'Fermer' }).at(-1)!);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(document.body.textContent).not.toContain(password);
  });

  it('without users.manage nothing is drawn', async () => {
    renderAt('/a/parametres/utilisateurs', { permissions: ['company.edit'] });
    await screen.findByRole('heading').catch(() => undefined);
    expect(screen.queryByRole('region', { name: /Invitations en attente/ })).toBeNull();
  });
});
