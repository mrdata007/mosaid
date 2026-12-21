import { act, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { createQueryClient } from '../../api/query';
import { fixture, fixtureTransport } from '../../api/transport';
import { SessionGate } from '../../auth/SessionGate';
import { setWelcomeOpen } from '../../auth/welcome/welcome-state';
import '../../i18n';
import { mePermissions, noticesOwnerAdmins, noticesOwnerNotActivated } from '@erp/contract';
import { PermissionsProvider } from '../context';
import { OwnerNotices } from '../OwnerNotices';

afterEach(() => {
  setWelcomeOpen(false);
});

describe('OwnerNotices + WelcomeDialog sequencing (A6)', () => {
  it('hides the admin notice while the first-login welcome dialog is open and shows it after dismissal', async () => {
    setWelcomeOpen(true);
    const transport = fixtureTransport(
      [
        fixture(mePermissions, ['users.manage']),
        fixture(noticesOwnerAdmins, [
          { userId: '00000000-0000-4000-8000-000000000002', displayName: 'Karim', roleName: 'admin', isOwner: false, since: '2026-12-20T10:00:00Z' },
        ]),
        fixture(noticesOwnerNotActivated, []),
      ],
      { 'GET /v1/web/session': { status: 200, body: { state: 'signed_in', displayName: 'Nadia' } } },
    );
    render(
      <SessionGate transport={transport} queryClient={createQueryClient()}>
        <PermissionsProvider>
          <OwnerNotices />
        </PermissionsProvider>
      </SessionGate>,
    );
    // While welcome dialog is open, OwnerNotices must not render on top/behind it.
    expect(screen.queryByText(/rôle d'administrateur/i)).toBeNull();
    act(() => setWelcomeOpen(false));
    expect(await screen.findByText(/rôle d'administrateur/i)).toBeInTheDocument();
  });
});
