// Calculateur phase 3 — « Préparer les achats »: the buyer can skip a line (« Ne pas acheter cette ligne »), so one free
// material line with no article no longer blocks every order. Quantities come from the server (fixtures here).
import { purchaseOrdersCalcPlan, purchaseOrdersCreateFromCalc, type OpInput, type OpOutput } from '@erp/contract';
import { QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { afterEach, expect, it } from 'vitest';
import { createClient } from '../../../api/client';
import { ApiProvider, createQueryClient } from '../../../api/query';
import { fixture, fixtureTransport } from '../../../api/transport';
import { i18n } from '../../../i18n';
import arCalc from '../../../i18n/ar/calc.json';
import { Purchases } from '../connections';

const E = '11111111-1111-4111-8111-111111111111';
const P = '22222222-2222-4222-8222-222222222222';
const SAND = '33333333-3333-4333-8333-333333333333';
const SCREW = '44444444-4444-4444-8444-444444444444';
const ITEM = '55555555-5555-4555-8555-555555555555';
const SUP = '66666666-6666-4666-8666-666666666666';
const PO = '77777777-7777-4777-8777-777777777777';

type Line = OpOutput<typeof purchaseOrdersCalcPlan>['lines'][number];
const sand = (skipped: boolean): Line => ({
  lineId: SAND, kind: 'material', label: 'Sable', itemId: null, unit: 'kg', requiredQty: null, availableQty: null,
  buyQty: skipped ? '0' : null, supplierId: null, supplierName: null, unitPriceHtCentimes: null, vatRateBp: null, skipped,
});
const screw: Line = {
  lineId: SCREW, kind: 'material', label: 'Vis', itemId: ITEM, unit: 'pce', requiredQty: '500', availableQty: '0', buyQty: '500',
  supplierId: SUP, supplierName: 'Quincaillerie', unitPriceHtCentimes: 7, vatRateBp: 2000, skipped: false,
};

const seen = { plan: [] as OpInput<typeof purchaseOrdersCalcPlan>[], create: [] as OpInput<typeof purchaseOrdersCreateFromCalc>[] };
function mount() {
  seen.plan = [];
  seen.create = [];
  const transport = fixtureTransport([
    fixture(purchaseOrdersCalcPlan, (i) => {
      seen.plan.push(i);
      const skip = i.choices.some((c) => c.lineId === SAND && c.skip);
      return { projectId: P, orders: [], lines: [sand(skip), screw] };
    }),
    fixture(purchaseOrdersCreateFromCalc, (i) => { seen.create.push(i); return { ids: [PO] }; }),
  ]);
  return render(
    <QueryClientProvider client={createQueryClient()}>
      <MemoryRouter>
        <ApiProvider client={createClient(transport)}><Purchases id={E} /></ApiProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

afterEach(async () => {
  cleanup();
  await i18n.changeLanguage('fr');
});

it('a free line blocks the drafts until the buyer skips it; the skip is sent to the server and only the rest is ordered', async () => {
  const user = userEvent.setup();
  mount();
  const create = await screen.findByRole('button', { name: 'Créer les commandes en brouillon' });
  expect(create).toBeDisabled();
  const sandBox = screen.getByRole('group', { name: 'Sable' });
  await user.click(within(sandBox).getByRole('checkbox', { name: 'Ne pas acheter cette ligne' }));
  await waitFor(() => expect(seen.plan.at(-1)?.choices).toEqual([{ lineId: SAND, skip: true }]));
  await waitFor(() => expect(screen.getByRole('button', { name: 'Créer les commandes en brouillon' })).toBeEnabled());
  expect(within(screen.getByRole('group', { name: 'Sable' })).queryByRole('textbox')).toBeNull();
  await user.click(screen.getByRole('button', { name: 'Créer les commandes en brouillon' }));
  await waitFor(() => expect(seen.create).toHaveLength(1));
  expect(seen.create[0]!.choices).toEqual([expect.objectContaining({ lineId: SAND, skip: true })]);
  expect(await screen.findByRole('link', { name: 'Ouvrir la commande 1' })).toBeInTheDocument();
});

it('when every line is skipped there is nothing to order, but the lines stay on screen to undo the skip', async () => {
  const user = userEvent.setup();
  mount();
  const sandBox = await screen.findByRole('group', { name: 'Sable' });
  await user.click(within(sandBox).getByRole('checkbox', { name: 'Ne pas acheter cette ligne' }));
  await user.click(within(screen.getByRole('group', { name: 'Vis' })).getByRole('checkbox', { name: 'Ne pas acheter cette ligne' }));
  expect(screen.getByRole('button', { name: 'Créer les commandes en brouillon' })).toBeDisabled();
  await user.click(within(screen.getByRole('group', { name: 'Vis' })).getByRole('checkbox', { name: 'Ne pas acheter cette ligne' }));
  expect(screen.getByRole('button', { name: 'Créer les commandes en brouillon' })).toBeEnabled();
});

it('keeps the price per 100 and uses the run count for the French and Arabic factory labels', () => {
  const labels = i18n.cloneInstance();
  labels.addResourceBundle('ar', 'calc', arCalc, true, true);
  const text = (lng: string, count: number) => labels.t('bridge.useFactory', { ns: 'calc', lng, count, amount: '12 500,00 DH' });
  expect(text('fr', 1)).toBe('Utiliser 12 500,00 DH pour 100 unités · 1 fabrication');
  expect(text('fr', 2)).toMatch(/2 fabrications$/);
  expect(text('ar', 1)).toBe('استعمل 12 500,00 DH لكل 100 وحدة · عملية تصنيع واحدة');
  expect(text('ar', 2)).toMatch(/عمليتا تصنيع$/);
  expect(text('ar', 3)).toMatch(/3 عمليات تصنيع$/);
  expect(text('ar', 12)).toMatch(/12 عملية تصنيع$/);
});

it('has the Arabic label', () => {
  expect(arCalc.bridge.skip).toBe('لا تشترِ هذا السطر');
  expect(arCalc.errors.calc_unallocated_cost.length).toBeGreaterThan(10);
});
