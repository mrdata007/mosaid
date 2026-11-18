// Invented sample data for tests and Playwright (no company data in git). Every value goes through
// fixture(), which parses it with the op's output schema: a fixture cannot drift from the contract.
import { devicesList, meCompany, mePermissions } from '@erp/contract';
import { fixture, type FixtureEntry } from '../api/transport';

export const DEMO_COMPANY_ID = '00000000-0000-4000-8000-000000000001';
export const DEMO_USER_ID = '00000000-0000-4000-8000-000000000002';

export const DEMO_PERMISSIONS = ['sales.view', 'sales.manage', 'sales.post', 'partners.view', 'partners.edit'];

export function demoFixtures(): FixtureEntry[] {
  return [
    fixture(mePermissions, DEMO_PERMISSIONS),
    fixture(meCompany, { id: DEMO_COMPANY_ID, name: 'Atelier Démo', invoicingLive: false, pricesIncludeVat: false, lockConfirmedOrders: false }),
    fixture(devicesList, [
      {
        id: '00000000-0000-4000-8000-000000000003',
        label: 'PC bureau',
        userId: DEMO_USER_ID,
        displayName: 'Samir Démo',
        isShop: false,
        enrolledAt: '2026-11-17T08:00:00Z',
        revokedAt: null,
        lastSessionAt: '2026-11-17T09:30:00Z',
      },
    ]),
  ];
}
