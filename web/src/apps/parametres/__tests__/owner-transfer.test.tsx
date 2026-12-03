// W4-9: OwnerTransferBox + owner_role_not_assignable UI tests in Parametres (FR + AR).
import {
  mePermissions,
  ownerTransferGet,
  ownerTransferRequest,
  peopleCreate,
  peopleSetRole,
} from '@erp/contract';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, describe, expect, it } from 'vitest';
import { createQueryClient } from '../../../api/query';
import { fixture, fixtureTransport, type FixtureEntry } from '../../../api/transport';
import { SessionGate } from '../../../auth/SessionGate';
import { i18n, setLanguage } from '../../../i18n';
import { appRoutes } from '../../../router';
import { ShellConfigProvider, type ViewRenderers } from '../../../shell/context';
import { FormView } from '../../../views/form/FormView';
import { ListView } from '../../../views/list/ListView';
import { companyServer } from '../../fixtures';
import { adminServer, GOOD_PIN, PERSON, ROLE } from '../fixtures';

const VIEWS: ViewRenderers = {
  list: (p) => <ListView {...p} />,
  form: (p) => (p.action.form && p.recordId ? <FormView def={p.action.form} recordId={p.recordId} /> : null),
};
const OWNER_PERMS = ['users.manage', 'company.edit', 'employees.view', 'sales.view', 'partners.view'];

afterEach(async () => {
  cleanup();
  await setLanguage('fr');
});

function renderAt(
  path: string,
  opts: { owner?: boolean; fresh?: boolean; first?: FixtureEntry[] } = {},
) {
  const admin = adminServer({ owner: opts.owner ?? true, fresh: opts.fresh ?? false });
  const transport = fixtureTransport(
    [
      ...(opts.first ?? []),
      fixture(mePermissions, OWNER_PERMS),
      ...admin.entries,
      ...companyServer({ isOwner: opts.owner ?? true, permissions: OWNER_PERMS }).filter(
        (e) => e.op !== mePermissions && e.op !== ownerTransferGet && e.op.name !== 'me.company',
      ),
      ...companyServer({ isOwner: opts.owner ?? true, permissions: OWNER_PERMS }).filter((e) => e.op.name === 'me.company'),
    ],
    {
      'GET /v1/web/session': { status: 200, body: { state: 'signed_in', displayName: 'Samir Démo' } },
      ...admin.routes,
    },
  );
  const router = createMemoryRouter(appRoutes(), { initialEntries: [path] });
  render(
    <SessionGate transport={transport} queryClient={createQueryClient()}>
      <ShellConfigProvider views={VIEWS}>
        <RouterProvider router={router} />
      </ShellConfigProvider>
    </SessionGate>,
  );
  return {
    router,
    user: userEvent.setup(),
    calls: (name: string) => transport.calls.filter((c) => c.name === name),
  };
}

describe('W4-9 OwnerTransferBox & single-owner rule', () => {
  it('owner requests a transfer (confirmation dialog + PIN) and can cancel while pending', async () => {
    const { user, calls } = renderAt('/a/parametres/general');
    const nav = await screen.findByRole('navigation', { name: 'Sections des paramètres' }, { timeout: 8000 });
    await user.click(within(nav).getByRole('link', { name: 'Utilisateurs' }));
    expect(await screen.findByText('Transfert de propriété', {}, { timeout: 8000 })).toBeInTheDocument();

    const targetSelect = screen.getByLabelText('Nouveau propriétaire');
    const targetOptions = within(targetSelect).getAllByRole('option').map((o) => o.textContent);
    expect(targetOptions.some((x) => x?.includes('Samir Démo'))).toBe(false);
    expect(targetOptions.some((x) => x?.includes('Atelier principal'))).toBe(false);
    expect(targetOptions.some((x) => x?.includes('Karim Exemple'))).toBe(true);

    const demoteSelect = screen.getByLabelText('Votre futur rôle');
    const demoteOptions = within(demoteSelect).getAllByRole('option').map((o) => o.textContent);
    expect(demoteOptions).not.toContain('Propriétaire');

    await user.selectOptions(targetSelect, PERSON.karim);
    await user.selectOptions(demoteSelect, ROLE.admin);
    await user.click(screen.getByRole('button', { name: 'Proposer le transfert' }));

    const dlg = await screen.findByRole('dialog', { name: 'Transférer la propriété ?' });
    expect(within(dlg).getByText(/Karim Exemple/)).toBeInTheDocument();
    await user.click(within(dlg).getByRole('button', { name: "Confirmer l'envoi" }));

    // Fresh PIN step-up asked on ownerTransferRequest
    const pinDlg = await screen.findByRole('dialog', { name: 'Confirmez avec votre code PIN' });
    await user.type(within(pinDlg).getByLabelText(/^Code PIN/), GOOD_PIN);
    await user.click(within(pinDlg).getByRole('button', { name: 'Valider' }));

    await waitFor(() => expect(calls('company.owner_transfer_request')).toHaveLength(2));
    expect(calls('company.owner_transfer_request')[1]!.input).toEqual({
      toUserId: PERSON.karim,
      demoteRoleId: ROLE.admin,
    });
    expect(await screen.findByText('Transfert en attente de confirmation')).toBeInTheDocument();

    // Cancel pending transfer (fresh session now)
    await user.click(screen.getByRole('button', { name: 'Annuler le transfert' }));
    await waitFor(() => expect(calls('company.owner_transfer_cancel')).toHaveLength(1));
    expect(await screen.findByLabelText('Nouveau propriétaire')).toBeInTheDocument();
  });

  it('non-owner does not see OwnerTransferBox', async () => {
    const { user } = renderAt('/a/parametres/general', { owner: false });
    const nav = await screen.findByRole('navigation', { name: 'Sections des paramètres' }, { timeout: 8000 });
    await user.click(within(nav).getByRole('link', { name: 'Utilisateurs' }));
    await screen.findByText('Gérer les utilisateurs', {}, { timeout: 8000 });
    expect(screen.queryByText('Transfert de propriété')).toBeNull();
  });

  it('excludes Propriétaire from role options and translates owner_role_not_assignable in FR and AR', async () => {
    const { user } = renderAt(`/a/parametres/utilisateurs/${PERSON.karim}`, {
      fresh: true,
      first: [{ op: peopleSetRole, answer: () => ({ status: 409, body: { code: 'owner_role_not_assignable' } }) }],
    });
    const roleSelect = await screen.findByRole('combobox', { name: 'Rôle' }, { timeout: 5000 });
    expect(within(roleSelect).getAllByRole('option').map((o) => o.textContent)).not.toContain('Propriétaire');

    await user.selectOptions(roleSelect, ROLE.magasin);
    await user.click(screen.getByRole('button', { name: 'Enregistrer' }));
    expect(
      await screen.findByText('Un seul propriétaire est autorisé : utilisez le transfert de propriété.'),
    ).toBeInTheDocument();

    await setLanguage('ar');
    const roleSelectAr = await screen.findByRole('combobox', { name: 'الدور' });
    expect(within(roleSelectAr).getAllByRole('option').map((o) => o.textContent)).not.toContain('المالك');
    expect(i18n.getFixedT('ar', 'parametres')('users.errors.owner_role_not_assignable')).toBe(
      'يُسمح بمالك واحد فقط: استخدم نقل الملكية.',
    );
  });

  it('new-person form excludes Propriétaire and shows owner_role_not_assignable refusal', async () => {
    const { user } = renderAt('/a/parametres/nouvel-utilisateur', {
      fresh: true,
      first: [{ op: peopleCreate, answer: () => ({ status: 409, body: { code: 'owner_role_not_assignable' } }) }],
    });
    await user.type(await screen.findByLabelText('Nom', {}, { timeout: 5000 }), 'Nabil Test');
    await user.type(screen.getByLabelText('Téléphone'), '0611223344');
    const roleSelect = screen.getByRole('combobox', { name: 'Rôle' });
    expect(within(roleSelect).getAllByRole('option').map((o) => o.textContent)).not.toContain('Propriétaire');
    await user.selectOptions(roleSelect, ROLE.chef);
    await user.click(screen.getByRole('button', { name: 'Enregistrer' }));
    expect(
      await screen.findByText('Un seul propriétaire est autorisé : utilisez le transfert de propriété.'),
    ).toBeInTheDocument();
  });

  it('shows nominee_no_pin and nominee_pin_reset errors in FR and AR when proposing transfer', async () => {
    const { user } = renderAt('/a/parametres/general?section=utilisateurs', {
      fresh: true,
      first: [
        { op: ownerTransferRequest, answer: () => ({ status: 409, body: { code: 'nominee_no_pin' } }) },
      ],
    });
    expect(await screen.findByText('Transfert de propriété', {}, { timeout: 8000 })).toBeInTheDocument();

    await user.selectOptions(screen.getByLabelText('Nouveau propriétaire'), PERSON.karim);
    await user.selectOptions(screen.getByLabelText('Votre futur rôle'), ROLE.admin);
    await user.click(screen.getByRole('button', { name: 'Proposer le transfert' }));

    const dlg = await screen.findByRole('dialog', { name: 'Transférer la propriété ?' });
    await user.click(within(dlg).getByRole('button', { name: "Confirmer l'envoi" }));

    expect(
      await screen.findByText("Cette personne n'a pas encore de code PIN : elle doit d'abord activer son compte."),
    ).toBeInTheDocument();

    expect(i18n.getFixedT('fr', 'parametres')('ownerTransfer.errors.nominee_pin_reset')).toBe(
      'Le code PIN de cette personne a été réinitialisé il y a moins de 7 jours. Attendez 7 jours avant un transfert.',
    );
    await setLanguage('ar');
    expect(i18n.getFixedT('ar', 'parametres')('ownerTransfer.errors.nominee_no_pin')).toBe(
      'لا يملك هذا الشخص رمز PIN بعد: يجب أن يفعّل حسابه أولاً.',
    );
    expect(i18n.getFixedT('ar', 'parametres')('ownerTransfer.errors.nominee_pin_reset')).toBe(
      'أُعيد ضبط رمز PIN لهذا الشخص منذ أقل من 7 أيام. انتظر 7 أيام قبل نقل الملكية.',
    );
  });
});
