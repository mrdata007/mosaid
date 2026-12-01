// Audit B3: Documents › Paramètres "Délai de suppression" shows the server's value (drive.retention, no fixed 30)
// and the owner changes it with drive.set_retention (PIN asked by the client); others see it read only.
import { driveRetention, driveSetRetention, mePermissions, type OpInput } from '@erp/contract';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { describe, expect, it } from 'vitest';
import { createQueryClient } from '../../../api/query';
import { fixture, fixtureTransport } from '../../../api/transport';
import { SessionGate } from '../../../auth/SessionGate';
import '../../../i18n';
import { appRoutes } from '../../../router';
import { ShellConfigProvider, type ViewRenderers } from '../../../shell/context';
import { SettingsPage } from '../../../views/settings/SettingsPage';
import { companyServer, planFixtures } from '../../fixtures';
import { binDaysOf } from '../screens';

const VIEWS: ViewRenderers = { settings: (p) => (p.action.settings ? <SettingsPage def={p.action.settings} /> : null) };
const RET = { binDays: 45, refusedPhotoDays: 30, leftWorkerMonths: 12, unattachedHours: 48 };

function renderAt(isOwner: boolean) {
  const state = { ...RET };
  const transport = fixtureTransport(
    [
      fixture(mePermissions, ['drive.view', 'drive.manage']),
      ...companyServer({ isOwner }),
      ...planFixtures(),
      fixture(driveRetention, () => ({ ...state })),
      fixture(driveSetRetention, (i: OpInput<typeof driveSetRetention>) => {
        if (i.binDays !== undefined) state.binDays = i.binDays;
        return { ok: true as const };
      }),
    ],
    { 'GET /v1/web/session': { status: 200, body: { state: 'signed_in', displayName: 'Samir' } } },
  );
  const router = createMemoryRouter(appRoutes(), { initialEntries: ['/a/documents/parametres'] });
  render(
    <SessionGate transport={transport} queryClient={createQueryClient()}>
      <ShellConfigProvider views={VIEWS}>
        <RouterProvider router={router} />
      </ShellConfigProvider>
    </SessionGate>,
  );
  return { user: userEvent.setup(), calls: (name: string) => transport.calls.filter((c) => c.name === name).map((c) => c.input) };
}

describe('Documents › Paramètres › Délai de suppression (B3)', () => {
  it('binDaysOf: a whole number of days in the server bounds (7-3650), else null', () => {
    expect(binDaysOf(' 45 ')).toBe(45);
    expect(binDaysOf('7')).toBe(7);
    expect(binDaysOf('3650')).toBe(3650);
    expect(binDaysOf('6')).toBeNull();
    expect(binDaysOf('3651')).toBeNull();
    expect(binDaysOf('4,5')).toBeNull();
    expect(binDaysOf('')).toBeNull();
  });

  it('owner: the server value (not 30), changed and saved with drive.set_retention', async () => {
    const { user, calls } = renderAt(true);
    const input = await screen.findByRole('textbox', { name: 'Délai de suppression (jours)' });
    expect(input).toHaveValue('45');
    await user.clear(input);
    await user.type(input, '60');
    await user.click(screen.getByRole('button', { name: 'Enregistrer' }));
    await waitFor(() => expect(calls('drive.set_retention')).toEqual([{ binDays: 60 }]));
    await waitFor(() => expect(screen.getByRole('textbox', { name: 'Délai de suppression (jours)' })).toHaveValue('60'));
  });

  it('owner: a number out of bounds is refused on the page, nothing is sent', async () => {
    const { user, calls } = renderAt(true);
    const input = await screen.findByRole('textbox', { name: 'Délai de suppression (jours)' });
    await user.clear(input);
    await user.type(input, '3');
    await user.click(screen.getByRole('button', { name: 'Enregistrer' }));
    expect(await screen.findByText("Rien n'a été modifié : saisissez un nombre entier de jours, de 7 à 3650.")).toBeInTheDocument();
    expect(calls('drive.set_retention')).toEqual([]);
  });

  it('not the owner: the server value read only, with the owner-only note', async () => {
    renderAt(false);
    expect(await screen.findByText('45')).toBeInTheDocument();
    expect(screen.queryByRole('textbox', { name: 'Délai de suppression (jours)' })).toBeNull();
    expect(screen.queryByText('30')).toBeNull();
  });
});
