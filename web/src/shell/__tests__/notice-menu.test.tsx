// 0156: the systray bell of the owner and the admins. Nothing drawn without notices (a worker); unread
// counter; opening marks them read (notices.read); a row opens the person.
import { noticesMine, noticesRead } from '@erp/contract';
import { QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { describe, expect, it } from 'vitest';
import { createClient } from '../../api/client';
import { ApiProvider, createQueryClient } from '../../api/query';
import { fixture, fixtureTransport } from '../../api/transport';
import '../../i18n';
import { i18n } from '../../i18n';
import { NoticeMenu, noticeText } from '../NoticeMenu';

const KARIM = '00000000-0000-4000-8000-000000000101';
const SAMIR = '00000000-0000-4000-8000-000000000102';
const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString();

function setup(rows: () => ReturnType<typeof noticesMine.output.parse>) {
  const transport = fixtureTransport([fixture(noticesMine, () => rows()), fixture(noticesRead, () => ({ count: 1 }))]);
  const router = createMemoryRouter(
    [
      { path: '/', element: <NoticeMenu /> },
      { path: '/a/parametres/utilisateurs/:id', element: <p>{'person-page'}</p> },
    ],
    { initialEntries: ['/'] },
  );
  render(
    <QueryClientProvider client={createQueryClient()}>
      <ApiProvider client={createClient(transport)}>
        <RouterProvider router={router} />
      </ApiProvider>
    </QueryClientProvider>,
  );
  return { transport, router, user: userEvent.setup(), calls: (n: string) => transport.calls.filter((c) => c.name === n) };
}

describe('NoticeMenu (0156)', () => {
  it('no notices -> no bell at all', async () => {
    const { calls } = setup(() => []);
    await waitFor(() => expect(calls('notices.mine')).toHaveLength(1));
    expect(screen.queryByRole('button', { name: 'Alertes des comptes' })).toBeNull();
  });

  it('counter of unread; open -> the sentences, marked read; a row opens the person', async () => {
    let read = false;
    const { user, calls, router } = setup(() => [
      { id: '00000000-0000-4000-8000-000000000201', kind: 'member_locked', subjectUserId: KARIM, subjectName: 'Karim Exemple', lockMinutes: 15, createdAt: ago(3), read },
      { id: '00000000-0000-4000-8000-000000000202', kind: 'member_locked', subjectUserId: SAMIR, subjectName: 'Leila Admin', lockMinutes: null, createdAt: ago(60), read: true },
      { id: '00000000-0000-4000-8000-000000000203', kind: 'owner_recovered', subjectUserId: SAMIR, subjectName: 'Samir Démo', lockMinutes: null, createdAt: ago(120), read: true },
    ]);
    const bell = await screen.findByRole('button', { name: 'Alertes des comptes : 1' });
    expect(bell).toHaveTextContent('1');
    read = true;
    await user.click(bell);
    expect(await screen.findByText('Karim Exemple est bloqué 15 minutes (5 codes PIN incorrects)')).toBeInTheDocument();
    expect(screen.getByText("Leila Admin est bloqué jusqu'au déblocage (5 codes PIN incorrects)")).toBeInTheDocument();
    expect(screen.getByText('Samir Démo a récupéré son compte avec un code')).toBeInTheDocument();
    await waitFor(() => expect(calls('notices.read')).toHaveLength(1));
    expect(calls('notices.read')[0]!.input).toEqual({});
    await user.click(screen.getByText('Karim Exemple est bloqué 15 minutes (5 codes PIN incorrects)'));
    expect(router.state.location.pathname).toBe(`/a/parametres/utilisateurs/${KARIM}`);
  });
});

describe('noticeText (0193)', () => {
  const t = i18n.getFixedT('fr', 'shell');
  const n = (kind: Parameters<typeof noticeText>[1]['kind'], lockMinutes: number | null = null) => noticeText(t, { kind, subjectName: 'Karim Exemple', lockMinutes });
  it('the four new kinds in plain French, the old ones unchanged', () => {
    expect(n('account_activated')).toBe("Karim Exemple a activé son compte (fiche d'accès)");
    expect(n('new_browser')).toBe('Nouveau navigateur pour Karim Exemple (mot de passe et code PIN)');
    expect(n('pin_setup_resumed')).toBe('Karim Exemple a repris sa première connexion sur un nouveau navigateur (mot de passe, code PIN à choisir)');
    expect(n('password_locked', 15)).toBe('Karim Exemple est bloqué 15 minutes (5 mots de passe incorrects)');
    expect(n('password_locked', 1)).toBe('Karim Exemple est bloqué 1 minute (5 mots de passe incorrects)');
    expect(n('password_locked')).toBe("Karim Exemple est bloqué jusqu'au déblocage (mots de passe incorrects)");
    expect(n('password_changed')).toBe('Karim Exemple a changé son mot de passe');
    expect(n('member_locked', 15)).toBe('Karim Exemple est bloqué 15 minutes (5 codes PIN incorrects)');
    expect(n('owner_recovered')).toBe('Karim Exemple a récupéré son compte avec un code');
  });
});
