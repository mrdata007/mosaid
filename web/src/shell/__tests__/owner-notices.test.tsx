// 0194 owner notices (plan §6): "Qui a un rôle d'administrateur et depuis quand" for the owner after his seat
// is activated, and "le propriétaire n'a pas encore activé son compte" for the owner / admins. Asked only by
// people holding users.manage; dismissable; an error shows nothing. Plus the email_cleared notice sentence.
import { mePermissions, noticesOwnerAdmins, noticesOwnerNotActivated } from '@erp/contract';
import { QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it } from 'vitest';
import { createClient } from '../../api/client';
import { ApiProvider, createQueryClient } from '../../api/query';
import { failure, fixture, fixtureTransport, type FixtureEntry } from '../../api/transport';
import '../../i18n';
import { i18n, setLanguage } from '../../i18n';
import { PermissionsProvider } from '../context';
import { noticeText } from '../NoticeMenu';
import { OwnerNotices } from '../OwnerNotices';

const LEILA = '00000000-0000-4000-8000-000000000301';
const OMAR = '00000000-0000-4000-8000-000000000302';
const OWNER = '00000000-0000-4000-8000-000000000303';

function setup(entries: FixtureEntry[]) {
  const transport = fixtureTransport(entries);
  render(
    <QueryClientProvider client={createQueryClient()}>
      <ApiProvider client={createClient(transport)}>
        <PermissionsProvider>
          <OwnerNotices />
        </PermissionsProvider>
      </ApiProvider>
    </QueryClientProvider>,
  );
  return { user: userEvent.setup(), calls: (n: string) => transport.calls.filter((c) => c.name === n) };
}

const admins = (rows: { userId: string; displayName: string }[]) =>
  fixture(
    noticesOwnerAdmins,
    rows.map((r) => ({ ...r, roleName: 'Administrateur', isOwner: false, since: '2026-11-02T09:00:00.000Z' })),
  );

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
});

describe('OwnerNotices', () => {
  it('a person without users.manage: nothing asked, nothing drawn', async () => {
    const { calls } = setup([fixture(mePermissions, ['sales.view']), admins([{ userId: LEILA, displayName: 'Leila Admin' }])]);
    await waitFor(() => expect(calls('me.permissions')).toHaveLength(1));
    expect(calls('notices.owner_admins')).toHaveLength(0);
    expect(calls('notices.owner_not_activated')).toHaveLength(0);
    expect(screen.queryByRole('heading')).toBeNull();
  });

  it('the owner: who holds an admin role and since when; "J\'ai compris" hides it until the list changes', async () => {
    const entries = () => [
      fixture(mePermissions, ['users.manage']),
      admins([{ userId: LEILA, displayName: 'Leila Admin' }]),
      fixture(noticesOwnerNotActivated, []),
    ];
    const { user } = setup(entries());
    expect(await screen.findByRole('heading', { name: "Qui a un rôle d'administrateur et depuis quand" })).toBeInTheDocument();
    expect(screen.getByText('Leila Admin : Administrateur, depuis le 2 novembre 2026')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: "J'ai compris" }));
    expect(screen.queryByRole('heading', { name: /Qui a un rôle/ })).toBeNull();
    // Only ids are remembered, never names.
    expect(localStorage.getItem('mosaid.v1.owner.admins.hiddenOn')).toBe(JSON.stringify(LEILA));
    cleanup();
    setup(entries());
    await waitFor(() => expect(screen.queryByText(/Leila Admin/)).toBeNull());
    cleanup();
    // A new admin: shown again.
    setup([
      fixture(mePermissions, ['users.manage']),
      admins([
        { userId: LEILA, displayName: 'Leila Admin' },
        { userId: OMAR, displayName: 'Omar Gestion' },
      ]),
      fixture(noticesOwnerNotActivated, []),
    ]);
    expect(await screen.findByText(/Omar Gestion/)).toBeInTheDocument();
  });

  it('owner / admin: the sleeping owner reminder, dismissable for the day', async () => {
    const { user } = setup([
      fixture(mePermissions, ['users.manage']),
      fixture(noticesOwnerAdmins, []),
      fixture(noticesOwnerNotActivated, [{ ownerUserId: OWNER, ownerName: 'Patron Exemple', memberSince: '2026-10-01T09:00:00.000Z' }]),
    ]);
    expect(await screen.findByText("Patron Exemple : le propriétaire n'a pas encore activé son compte.")).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: "J'ai compris" }));
    expect(screen.queryByText(/Patron Exemple/)).toBeNull();
  });

  it('errors show nothing (fail safe)', async () => {
    const { calls } = setup([
      fixture(mePermissions, ['users.manage']),
      failure(noticesOwnerAdmins, 500, 'internal'),
      failure(noticesOwnerNotActivated, 403, 'forbidden_role'),
    ]);
    await waitFor(() => expect(calls('notices.owner_not_activated').length).toBeGreaterThanOrEqual(1));
    expect(screen.queryByRole('button', { name: "J'ai compris" })).toBeNull();
  });

  it('names a rejected outgoing cheque or LCN in the owner’s language', async () => {
    const n = {kind:'issued_paper_rejected' as const,subjectName:'Essai',lockMinutes:null};
    i18n.addResourceBundle('ar','shell',(await import('../../i18n/ar/shell.json')).default,true,true);
    expect(noticeText(i18n.getFixedT('fr','shell'),n)).toContain('LCN émis est revenu impayé');
    expect(noticeText(i18n.getFixedT('ar','shell'),n)).toContain('كمبيالة صادرة دون أداء');
  });

  it('email_cleared notice: the person is asked for another address', () => {
    expect(noticeText(i18n.getFixedT('fr', 'shell'), { kind: 'email_cleared', subjectName: 'Nadia', lockMinutes: null })).toBe(
      'Votre adresse e-mail a été confirmée par un autre compte : choisissez-en une autre dans Mon profil',
    );
  });

  it('GA-15: raw role key "owner" is shown in words (Propriétaire in FR, المالك in AR)', async () => {
    const entries = [
      fixture(mePermissions, ['users.manage']),
      fixture(noticesOwnerAdmins, [{ userId: OWNER, displayName: 'Ali Patron', roleName: 'owner', isOwner: true, since: '2026-11-02T09:00:00.000Z' }]),
      fixture(noticesOwnerNotActivated, []),
    ];
    setup(entries);
    expect(await screen.findByText('Ali Patron : Propriétaire, depuis le 2 novembre 2026')).toBeInTheDocument();
    expect(screen.queryByText(/\bowner\b/i)).toBeNull();
    cleanup();
    await setLanguage('ar');
    try {
      setup(entries);
      expect(await screen.findByText(/المالك/)).toBeInTheDocument();
      expect(screen.queryByText(/\bowner\b/i)).toBeNull();
    } finally {
      await setLanguage('fr');
    }
  });
});
