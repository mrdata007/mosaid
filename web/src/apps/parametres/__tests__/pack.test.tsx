// 0175 the construction pack switch in the web:
//   - tiles: with the pack's codes the home grid shows Chantiers, Pointage, Marchés publics; without them (what
//     me.permissions answers while the pack is off) none of the three, the other apps unchanged
//   - Paramètres généraux: the owner unticks "Pack construction" (PIN asked), me.permissions is read again and the
//     three tiles are gone; ticked again they are back. A non-owner sees the box disabled.
//   - Rôles: the Chef de chantier role is not listed while the pack is off (still there once it is on again)
//   - a pack_off refusal is said in plain words (nothing deleted)
//   - 0972 payroll by plan: on Atelier the owner sees "Disponible avec Pro" instead of a switch; a refusal
//     plan_upgrade_required is said in plain words
import { CONSTRUCTION_PACK_CODES, companySetConstructionPack, mePermissions } from '@erp/contract';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { describe, expect, it } from 'vitest';
import { ApiFailure } from '../../../api/errors';
import { createQueryClient } from '../../../api/query';
import { failure, fixtureTransport, type FixtureEntry } from '../../../api/transport';
import { SessionGate } from '../../../auth/SessionGate';
import { i18n } from '../../../i18n';
import arCommon from '../../../i18n/ar/common.json';
import arParametres from '../../../i18n/ar/parametres.json';
import { appRoutes } from '../../../router';
import { ShellConfigProvider, type ViewRenderers } from '../../../shell/context';
import { ListView } from '../../../views/list/ListView';
import { errorKey } from '../../../views/states/states';
import { companyServer } from '../../fixtures';
import { APPS, visibleApps } from '../../registry';
import { adminServer, GOOD_PIN } from '../fixtures';

const VIEWS: ViewRenderers = { list: (p) => <ListView {...p} /> };
const PACK_APPS = ['chantiers', 'pointage', 'marches'];
const OWNER = ['users.manage', 'company.edit', 'employees.view', 'sales.view', 'sales.manage', 'partners.view', ...CONSTRUCTION_PACK_CODES];

function renderAt(path: string, opts: { owner?: boolean; pack?: boolean; first?: FixtureEntry[]; payrollAvailable?: boolean } = {}) {
  const admin = adminServer({ owner: opts.owner ?? true });
  const transport = fixtureTransport(
    [
      ...(opts.first ?? []),
      ...companyServer({
        isOwner: opts.owner ?? true, constructionPack: opts.pack ?? true, permissions: OWNER,
        ...(opts.payrollAvailable === undefined ? {} : { payrollAvailable: opts.payrollAvailable }),
      }),
      ...admin.entries.filter((e) => e.op !== mePermissions && e.op !== companySetConstructionPack && e.op.name !== 'me.company'),
    ],
    { 'GET /v1/web/session': { status: 200, body: { state: 'signed_in', displayName: 'Samir Démo' } }, ...admin.routes },
  );
  const router = createMemoryRouter(appRoutes(), { initialEntries: [path] });
  render(
    <SessionGate transport={transport} queryClient={createQueryClient()}>
      <ShellConfigProvider views={VIEWS}>
        <RouterProvider router={router} />
      </ShellConfigProvider>
    </SessionGate>,
  );
  return { router, user: userEvent.setup(), calls: (name: string) => transport.calls.filter((c) => c.name === name) };
}

const tile = (name: string) => screen.queryByRole('link', { name });
/**
 * The home grid itself (section "Applications"). The router renders a navigation in a transition, so right after
 * router.navigate('/') the previous page can still be on screen: wait for the grid, then look for tiles inside it
 * (asserting "no Chantiers tile" against the old settings page would pass for the wrong reason, and a later click
 * could hit that old page's checkbox just before the grid replaces it).
 */
const homeGrid = () => screen.findByRole('region', { name: 'Applications' }, { timeout: 8000 });
const gridTile = (grid: HTMLElement, name: string) => within(grid).queryByRole('link', { name });

describe('tiles', () => {
  it('the pack codes show Chantiers, Pointage and Marchés; without them the three are hidden, the rest unchanged', () => {
    const on = visibleApps(APPS, new Set(OWNER)).map((a) => a.id);
    const off = visibleApps(APPS, new Set(OWNER.filter((c) => !CONSTRUCTION_PACK_CODES.includes(c)))).map((a) => a.id);
    for (const id of PACK_APPS) {
      expect(on).toContain(id);
      expect(off).not.toContain(id);
    }
    expect(off).toEqual(on.filter((id) => !PACK_APPS.includes(id)));
  });
});

describe('Paramètres généraux › Pack construction', () => {
  it('owner: untick (PIN asked) -> the three tiles go; tick again -> they come back', { timeout: 120_000 }, async () => {
    const { router, user, calls } = renderAt('/', { first: [failure(companySetConstructionPack, 401, 'pin_required')] });
    expect(await screen.findByRole('link', { name: 'Chantiers' }, { timeout: 8000 })).toBeInTheDocument();
    expect(tile('Pointage')).toBeInTheDocument();
    expect(tile('Marchés publics')).toBeInTheDocument();

    await router.navigate('/a/parametres/general?section=metiers');
    const box = await screen.findByRole('checkbox', { name: 'Pack construction' }, { timeout: 8000 });
    expect(box).toBeChecked();
    expect(box).toBeEnabled();
    // 2026-12-18 info sweep: what switching off does stays written; what the pack holds is behind the "i"
    expect(screen.getByText(/Désactiver masque ces applications et leurs menus/)).toBeVisible();
    const packInfo = screen.getByText(/Chantiers, Pointage, stocks de chantier et Marchés publics/);
    expect(packInfo).not.toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Information : Pack construction' }));
    expect(packInfo).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Information : Pack construction' }));
    await user.click(box);
    const dialog = await screen.findByRole('dialog', { name: 'Confirmez avec votre code PIN' }, { timeout: 8000 });
    await user.type(within(dialog).getByLabelText('Code PIN (6 chiffres)'), GOOD_PIN);
    await user.click(within(dialog).getByRole('button', { name: 'Valider' }));
    await waitFor(() => expect(screen.getByRole('checkbox', { name: 'Pack construction' })).not.toBeChecked(), { timeout: 8000 });
    expect(calls('company.set_construction_pack').map((c) => c.input)).toEqual([{ on: false }, { on: false }]);

    await router.navigate('/');
    const offGrid = await homeGrid();
    expect(gridTile(offGrid, 'Paramètres')).toBeInTheDocument();
    expect(gridTile(offGrid, 'Chantiers')).toBeNull();
    expect(gridTile(offGrid, 'Pointage')).toBeNull();
    expect(gridTile(offGrid, 'Marchés publics')).toBeNull();

    await router.navigate('/a/parametres/general?section=metiers');
    await user.click(await screen.findByRole('checkbox', { name: 'Pack construction' }, { timeout: 8000 }));
    await waitFor(() => expect(screen.getByRole('checkbox', { name: 'Pack construction' })).toBeChecked(), { timeout: 8000 });
    expect(calls('company.set_construction_pack').map((c) => c.input)).toEqual([{ on: false }, { on: false }, { on: true }]);
    await router.navigate('/');
    const onGrid = await homeGrid();
    expect(gridTile(onGrid, 'Chantiers')).toBeInTheDocument();
    expect(gridTile(onGrid, 'Pointage')).toBeInTheDocument();
    expect(gridTile(onGrid, 'Marchés publics')).toBeInTheDocument();
  });

  it('not the owner: the state is shown, the box disabled, with the owner note', async () => {
    renderAt('/a/parametres/general?section=metiers', { owner: false });
    const box = await screen.findByRole('checkbox', { name: 'Pack construction' });
    expect(box).toBeChecked();
    expect(box).toBeDisabled();
    expect(screen.queryByRole('checkbox', { name: 'Activer la paie' })).not.toBeInTheDocument();
    expect(screen.getByText(/Seul le propriétaire peut changer ce réglage/)).toBeInTheDocument();
  });
});

it('lets the owner turn payroll on and off without requesting a PIN', async () => {
  const { user, calls } = renderAt('/a/parametres/general?section=metiers');
  const payroll = await screen.findByRole('checkbox', { name: 'Activer la paie' });
  expect(payroll).not.toBeChecked();
  expect(payroll).toHaveAccessibleDescription(/un seul salarié/);
  await user.click(payroll);
  await waitFor(() => expect(payroll).toBeChecked());
  await user.click(payroll);
  await waitFor(() => expect(payroll).not.toBeChecked());
  expect(calls('company.set_payroll_enabled').map((c) => c.input)).toEqual([{ on: true }, { on: false }]);
});

describe('payroll by plan (0972)', () => {
  it('Atelier: no payroll switch, the box says the plan that has it', async () => {
    renderAt('/a/parametres/general?section=metiers', { payrollAvailable: false });
    expect(await screen.findByText('Disponible avec Pro')).toBeInTheDocument();
    expect(screen.getByText('La paie est comprise dans les formules Pro et Marchés.')).toBeInTheDocument();
    expect(screen.queryByRole('checkbox', { name: 'Activer la paie' })).not.toBeInTheDocument();
    expect(screen.getByRole('checkbox', { name: 'Pack construction' })).toBeInTheDocument();
  });

  it('Pro / Marchés: the switch is drawn as before', async () => {
    renderAt('/a/parametres/general?section=metiers', { payrollAvailable: true });
    expect(await screen.findByRole('checkbox', { name: 'Activer la paie' })).toBeInTheDocument();
    expect(screen.queryByText('Disponible avec Pro')).not.toBeInTheDocument();
  });

  it('a plan_upgrade_required refusal is said in plain words, in French and Arabic', async () => {
    const key = errorKey(new ApiFailure(403, 'plan_upgrade_required'));
    expect(key).toBe('errors.planUpgrade');
    expect(i18n.t(key)).toMatch(/Disponible avec les formules Pro et Marchés/);
    expect(arCommon.errors.planUpgrade).toMatch(/برو والصفقات/);
    expect(arParametres.general.payrollPlanOnly).toMatch(/برو/);
  });
});

describe('Rôles', () => {
  it('the Chef de chantier role is hidden while the pack is off', async () => {
    renderAt('/a/parametres/roles', { pack: false });
    expect(await screen.findByText('Administration')).toBeInTheDocument();
    expect(screen.queryByText('Chef de chantier')).toBeNull();
  });

  it('and listed while it is on', async () => {
    renderAt('/a/parametres/roles', { pack: true });
    expect(await screen.findByText('Chef de chantier')).toBeInTheDocument();
  });
});

describe('pack_off refusal', () => {
  it('says the pack is off and nothing was deleted', () => {
    const key = errorKey(new ApiFailure(403, 'pack_off'));
    expect(key).toBe('errors.packOff');
    expect(i18n.t(key)).toMatch(/pack construction est désactivé.*Rien n'a été supprimé/);
  });
});
