// FW2 (UX audit 2026-12-01, MOS-UX-015): "Stock insuffisant" on Valider names the product, what is asked and what the
// note's store holds, and the way out (another store). The server's refusal stays the only rule (nothing moved).
// Only existing modules and the fixtures are imported, so this file also runs against main (it fails there).
import { deliveriesPost, mePermissions, stockByLocation } from '@erp/contract';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { describe, expect, it } from 'vitest';
import { createQueryClient } from '../../../api/query';
import { failure, fixture, fixtureTransport, type FixtureEntry } from '../../../api/transport';
import { SessionGate } from '../../../auth/SessionGate';
import '../../../i18n';
import { appRoutes } from '../../../router';
import { ShellConfigProvider, type ViewRenderers } from '../../../shell/context';
import { FormView } from '../../../views/form/FormView';
import { ListView } from '../../../views/list/ListView';
import { chatterServer } from '../../chatter-fixtures';
import { companyServer } from '../../fixtures';
import { INV_DELIVERIES, INV_ITEMS, invItemId, inventaireServer, locId } from '../fixtures';

const VIEWS: ViewRenderers = {
  list: (p) => <ListView {...p} />,
  form: (p) => (p.action.form && p.recordId ? <FormView def={p.action.form} recordId={p.recordId} /> : null),
};
const STOREKEEPER = ['stock.view_movements', 'stock.post', 'purchases.view', 'purchases.draft', 'purchases.manage', 'purchases.post', 'sales.view', 'sales.post', 'partners.view'];

function renderAt(path: string, first: FixtureEntry[]) {
  const inv = inventaireServer();
  const transport = fixtureTransport([...first, fixture(mePermissions, STOREKEEPER), ...companyServer(), ...inv.entries, ...chatterServer().entries], {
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
  return { inv, user: userEvent.setup() };
}

describe('FW2 MOS-UX-015: Stock insuffisant names the product', () => {
  it('Valider refused: which product, how many asked, how many in that store; nothing moved', async () => {
    // the draft note asks 40 of item 1 and 4 of item 3 from Dépôt principal; the store holds 12 and 10 now
    const held = [
      { itemId: invItemId(1), locationId: locId(1), locationName: 'Dépôt principal', locationKind: 'warehouse', isDefault: true, active: true, qtyBase: '12.000', unitCostCentimes: null, valueCentimes: null },
      { itemId: invItemId(3), locationId: locId(1), locationName: 'Dépôt principal', locationKind: 'warehouse', isDefault: true, active: true, qtyBase: '10.000', unitCostCentimes: null, valueCentimes: null },
    ];
    const { user, inv } = renderAt(`/a/inventaire/livraisons/${INV_DELIVERIES.draft}`, [
      failure(deliveriesPost, 409, 'insufficient_stock'),
      ...[1, 2, 3, 4].map(() => fixture(stockByLocation, held as never)),
    ]);
    await user.click(await screen.findByRole('button', { name: 'Valider' }));
    const dialog = await screen.findByRole('dialog', { name: 'Stock insuffisant pour livrer' });
    const list = await within(dialog).findByTestId('short-stock');
    const items = within(list).getAllByRole('listitem');
    expect(items).toHaveLength(1);
    expect(items[0]).toHaveTextContent(new RegExp(`^${INV_ITEMS[0]!.name} : 40 \\S+ demandés, 12 en stock à Dépôt principal\\.$`));
    // the way out: another store on this note (the dialog closes on it)
    await user.click(within(dialog).getByRole('button', { name: 'Choisir un autre entrepôt' }));
    expect(screen.queryByRole('dialog', { name: 'Stock insuffisant pour livrer' })).toBeNull();
    expect(inv.deliveries.get(INV_DELIVERIES.draft)!.status).toBe('draft');
  });
});
