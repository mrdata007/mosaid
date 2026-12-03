// W4-9: Shell notice sentences + /profil nominee confirmation flow (with PIN step-up).
import { accountGet, ownerTransferConfirm, ownerTransferGet } from '@erp/contract';
import { QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it } from 'vitest';
import { createClient } from '../../api/client';
import { ApiProvider, createQueryClient } from '../../api/query';
import { fixture, fixtureTransport } from '../../api/transport';
import { SessionProvider } from '../../auth/session';
import '../../i18n';
import { i18n, setLanguage } from '../../i18n';
import { noticeText } from '../NoticeMenu';
import { ProfilePage } from '../ProfilePage';

afterEach(async () => {
  cleanup();
  await setLanguage('fr');
});

describe('W4-9 shell notices + /profil owner transfer confirmation', () => {
  it('renders owner transfer notice texts in FR and AR', async () => {
    const tFr = i18n.getFixedT('fr', 'shell');
    expect(noticeText(tFr, { kind: 'owner_transfer_initiated', subjectName: 'Karim', lockMinutes: null })).toContain('Karim');
    expect(noticeText(tFr, { kind: 'owner_transfer_requested', subjectName: 'Samir', lockMinutes: null })).toContain('Samir');
    expect(noticeText(tFr, { kind: 'owner_transfer_cancelled', subjectName: 'Samir', lockMinutes: null })).toContain('Samir');
    expect(noticeText(tFr, { kind: 'owner_transferred', subjectName: 'Karim', lockMinutes: null })).toContain('Karim');

    const tAr = i18n.getFixedT('ar', 'shell');
    expect(noticeText(tAr, { kind: 'owner_transfer_initiated', subjectName: 'كريم', lockMinutes: null })).toContain('كريم');
    expect(noticeText(tAr, { kind: 'owner_transfer_requested', subjectName: 'سمير', lockMinutes: null })).toContain('سمير');
    expect(noticeText(tAr, { kind: 'owner_transfer_cancelled', subjectName: 'سمير', lockMinutes: null })).toContain('سمير');
    expect(noticeText(tAr, { kind: 'owner_transferred', subjectName: 'كريم', lockMinutes: null })).toContain('كريم');
  });

  it('shows pending transfer card for nominee on /profil and confirms with PIN step-up', async () => {
    let pinAsked = false;
    const transfer = {
      id: '00000000-0000-4000-8000-000000000901',
      fromUserId: '00000000-0000-4000-8000-000000000011',
      fromName: 'Samir Démo',
      toUserId: '00000000-0000-4000-8000-000000000012',
      toName: 'Karim Exemple',
      demoteRoleId: '00000000-0000-4000-8000-000000000002',
      demoteRoleName: 'Administration',
      createdAt: '2026-11-18T10:00:00Z',
      expiresAt: '2026-12-02T10:00:00Z',
      canConfirm: true,
      canCancel: false,
    };
    const transport = fixtureTransport(
      [
        fixture(accountGet, { email: 'karim@exemple.test', emailVerified: true, emailClaim: null, hasPassword: true }),
        { op: ownerTransferGet, answer: () => ({ status: 200, body: { data: pinAsked ? null : transfer } }) },
        {
          op: ownerTransferConfirm,
          answer: () => (pinAsked ? { status: 200, body: { data: { ok: true } } } : { status: 401, body: { code: 'pin_required' } }),
        },
      ],
      {
        'GET /v1/web/session': { status: 200, body: { state: 'signed_in', displayName: 'Karim Exemple' } },
        'POST /v1/auth/step-up': () => {
          pinAsked = true;
          return { status: 200, body: { ok: true } };
        },
      },
    );
    const qc = createQueryClient();
    const client = createClient(transport, {
      requestStepUp: async () => {
        pinAsked = true;
        return true;
      },
    });

    render(
      <MemoryRouter>
        <QueryClientProvider client={qc}>
          <SessionProvider transport={transport} queryClient={qc}>
            <ApiProvider client={client}>
              <ProfilePage />
            </ApiProvider>
          </SessionProvider>
        </QueryClientProvider>
      </MemoryRouter>,
    );

    const user = userEvent.setup();
    expect(await screen.findByText('Transfert de propriété')).toBeInTheDocument();
    expect(screen.getByText(/Samir Démo vous propose de devenir propriétaire/)).toBeInTheDocument();

    // S2-1: one tap only opens the confirmation; nothing is sent.
    await user.click(screen.getByRole('button', { name: 'Accepter la propriété' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText('Devenir propriétaire ?')).toBeInTheDocument();
    expect(within(dialog).getByText(/Samir Démo prendra le rôle/)).toBeInTheDocument();
    expect(transport.calls.filter((c) => c.name === 'company.owner_transfer_confirm')).toHaveLength(0);
    // "Annuler" closes it, still nothing sent.
    await user.click(within(dialog).getByRole('button', { name: 'Annuler' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(transport.calls.filter((c) => c.name === 'company.owner_transfer_confirm')).toHaveLength(0);

    await user.click(screen.getByRole('button', { name: 'Accepter la propriété' }));
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Accepter la propriété' }));
    await waitFor(() => expect(screen.getByText('Vous êtes maintenant propriétaire de la société.')).toBeInTheDocument());
    expect(transport.calls.filter((c) => c.name === 'company.owner_transfer_confirm')).toHaveLength(2);
  });

  it('an already decided request says it is no longer pending (not a generic retry)', async () => {
    const transfer = {
      id: '00000000-0000-4000-8000-000000000902',
      fromUserId: '00000000-0000-4000-8000-000000000011',
      fromName: 'Samir Démo',
      toUserId: '00000000-0000-4000-8000-000000000012',
      toName: 'Karim Exemple',
      demoteRoleId: '00000000-0000-4000-8000-000000000002',
      demoteRoleName: 'Administration',
      createdAt: '2026-11-18T10:00:00Z',
      expiresAt: '2026-12-02T10:00:00Z',
      canConfirm: true,
      canCancel: false,
    };
    const transport = fixtureTransport(
      [
        fixture(accountGet, { email: 'karim@exemple.test', emailVerified: true, emailClaim: null, hasPassword: true }),
        { op: ownerTransferGet, answer: () => ({ status: 200, body: { data: transfer } }) },
        { op: ownerTransferConfirm, answer: () => ({ status: 409, body: { code: 'already_decided' } }) },
      ],
      { 'GET /v1/web/session': { status: 200, body: { state: 'signed_in', displayName: 'Karim Exemple' } } },
    );
    const qc = createQueryClient();
    const client = createClient(transport, { requestStepUp: async () => true });
    render(
      <MemoryRouter>
        <QueryClientProvider client={qc}>
          <SessionProvider transport={transport} queryClient={qc}>
            <ApiProvider client={client}>
              <ProfilePage />
            </ApiProvider>
          </SessionProvider>
        </QueryClientProvider>
      </MemoryRouter>,
    );
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Accepter la propriété' }));
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Accepter la propriété' }));
    expect(await screen.findByText("Cette demande de transfert n'est plus en attente.")).toBeInTheDocument();
  });
});
