// Issue #352: in Arabic the system-created default warehouse reads « المستودع الرئيسي » (display only: the stored name
// stays « Entrepôt principal »); a warehouse the company named or renamed keeps its own spelling.
import { locationsList, mePermissions } from '@erp/contract';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createQueryClient } from '../../../api/query';
import { fixture, fixtureTransport } from '../../../api/transport';
import { SessionGate } from '../../../auth/SessionGate';
import { i18n } from '../../../i18n';
import arCommon from '../../../i18n/ar/common.json';
import { appRoutes } from '../../../router';
import { ShellConfigProvider, type ViewRenderers } from '../../../shell/context';
import { FormView } from '../../../views/form/FormView';
import { ListView } from '../../../views/list/ListView';
import { chatterServer } from '../../chatter-fixtures';
import { companyServer } from '../../fixtures';
import { APPS } from '../../registry';
import { INVENTAIRE } from '../app';
import { inventaireServer } from '../fixtures';
import { locationLabel } from '../location-label';
import { receiptLocationOptions } from '../receptions';

const VIEWS: ViewRenderers = {
  list: (p) => <ListView {...p} />,
  form: (p) => (p.action.form && p.recordId ? <FormView def={p.action.form} recordId={p.recordId} /> : null),
};
const apps = [...APPS.filter((a) => a.id !== INVENTAIRE.id), INVENTAIRE];
const PERMS = ['stock.view_movements', 'stock.post', 'purchases.view', 'purchases.draft', 'purchases.manage', 'purchases.post', 'partners.view'];
const W = '00000000-0000-4000-8000-0000000d0001';
const SCRAP = '00000000-0000-4000-8000-0000000d0002';

function renderNewReceipt(name: string) {
  const places = [
    { id: W, kind: 'warehouse' as const, name, photoPath: null, isDefault: true, active: true },
    { id: SCRAP, kind: 'damaged' as const, name: 'Rebut', photoPath: null, isDefault: false, active: true },
  ];
  const kept = [...companyServer(), ...inventaireServer().entries, ...chatterServer().entries].filter((e) => e.op !== locationsList);
  const transport = fixtureTransport([fixture(locationsList, places), fixture(mePermissions, PERMS), ...kept], {
    'GET /v1/web/session': { status: 200, body: { state: 'signed_in', displayName: 'Samir' } },
  });
  const router = createMemoryRouter(appRoutes(), { initialEntries: ['/a/inventaire/receptions/new'] });
  render(
    <SessionGate transport={transport} queryClient={createQueryClient()}>
      <ShellConfigProvider apps={apps} views={VIEWS}>
        <RouterProvider router={router} />
      </ShellConfigProvider>
    </SessionGate>,
  );
}

beforeEach(async () => {
  i18n.addResourceBundle('ar', 'common', arCommon, true, true);
  await i18n.changeLanguage('ar');
});
afterEach(async () => {
  cleanup();
  await i18n.changeLanguage('fr');
});

describe('Arabic label of the default warehouse (#352)', () => {
  it('the new receipt shows the system default warehouse in Arabic', async () => {
    renderNewReceipt('Entrepôt principal');
    await waitFor(() => expect(screen.getAllByRole('option').some((o) => o.textContent === 'المستودع الرئيسي')).toBe(true));
    expect(screen.queryByRole('option', { name: 'Entrepôt principal' })).toBeNull();
  });

  it('a warehouse renamed by the company keeps its own name in Arabic', async () => {
    renderNewReceipt('Dépôt Agadir Sud');
    await waitFor(() => expect(screen.getAllByRole('option').some((o) => o.textContent === 'Dépôt Agadir Sud')).toBe(true));
    expect(screen.queryByRole('option', { name: 'المستودع الرئيسي' })).toBeNull();
  });

  it('the label rule: exact seeded name only, never a non-default row, French unchanged', async () => {
    expect(locationLabel('Entrepôt principal', true)).toBe('المستودع الرئيسي');
    expect(locationLabel('Entrepôt principal')).toBe('المستودع الرئيسي'); // rows without isDefault (moves, lots)
    expect(locationLabel('Entrepôt principal', false)).toBe('Entrepôt principal');
    expect(locationLabel('Entrepôt principal 2', true)).toBe('Entrepôt principal 2');
    expect(locationLabel(null)).toBeNull();
    expect(receiptLocationOptions([{ id: W, name: 'Entrepôt principal', isDefault: true }], 'default')[0]!.label).toBe('المستودع الرئيسي');
    await i18n.changeLanguage('fr');
    expect(locationLabel('Entrepôt principal', true)).toBe('Entrepôt principal');
  });
});
