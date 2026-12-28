// N1 (REVIEW STOP: stock): "Créer une livraison" on an open order. The plan (what is sent) is pure and tested alone;
// the dialog is tested against the invented server: the quantities start at what is left, a draft note is asked with
// the order lines named, one event id survives a lost answer, and nothing moves stock (no post is ever called).
import { deliveriesCreate, deliveriesPost, locationsList, mePermissions, stockByLocation } from '@erp/contract';
import type { QueryClient } from '@tanstack/react-query';
import { cleanup, configure, getConfig, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { createQueryClient } from '../../../api/query';
import { failure, fixture, fixtureTransport, type FixtureEntry } from '../../../api/transport';
import { SessionGate } from '../../../auth/SessionGate';
import '../../../i18n';
import { appRoutes } from '../../../router';
import { ShellConfigProvider, type ViewRenderers } from '../../../shell/context';
import { FormView } from '../../../views/form/FormView';
import { chatterServer } from '../../chatter-fixtures';
import { companyServer } from '../../fixtures';
import { demoOrder, FORM_ORDERS, ordersServer } from '../commandes.fixtures';
import { salesServer } from '../fixtures';
import { canDeliver, deliverableLines, deliveryNeeds, planDelivery, refusalOf } from '../livraison.logic';
import { ApiFailure } from '../../../api/errors';

const VIEWS: ViewRenderers = { form: (p) => (p.action.form && p.recordId ? <FormView def={p.action.form} recordId={p.recordId} /> : null) };
const NEW_NOTE = '00000000-0000-4000-8000-0000000fa001';

describe('delivery plan (pure)', () => {
  const open = demoOrder('open');
  const [l1, l2] = open.lines;

  it('offers only the ordered quantities still available to new drafts', () => {
    const linked = { ...l1!, availableLineQty: '0.000' };
    const partial = { ...l2!, availableLineQty: '2.125' };
    expect(canDeliver({ ...open, lines: [linked] })).toBe(false);
    expect(deliverableLines({ ...open, lines: [linked, partial] })).toMatchObject([
      { orderLineId: partial.orderLineId, remaining: 2.125 },
    ]);
  });


  it('only item lines of an open order with something left; quantities start at what is left', () => {
    expect(deliverableLines(open).map((l) => [l.orderLineId, l.remaining])).toEqual([
      [l1!.orderLineId, 2],
      [l2!.orderLineId, 8],
    ]);
    expect(canDeliver(open)).toBe(true);
    // delivered in full, cancelled, or a text line: nothing to deliver
    expect(canDeliver(demoOrder('invoiced'))).toBe(false);
    expect(canDeliver(demoOrder('cancelled'))).toBe(false);
    expect(canDeliver({ ...open, lines: [{ ...l1!, itemId: null, deliveredQty: null, deliveredLineQty: null }] })).toBe(false);
    // F18 (1604): a service product (an item with no delivered quantity) is not asked, and does not keep the order to deliver
    const service = { ...l2!, invoicePolicy: null, deliveredQty: null, deliveredLineQty: null, availableLineQty: null };
    expect(canDeliver({ ...open, lines: [service] })).toBe(false);
    expect(deliverableLines({ ...open, lines: [l1!, service] }).map((l) => l.orderLineId)).toEqual([l1!.orderLineId]);
    expect(canDeliver({ ...open, lines: [{ ...l1!, deliveredLineQty: l1!.qty }, service] })).toBe(false);
    // half delivered: the rest
    expect(deliverableLines({ ...open, lines: [{ ...l2!, deliveredLineQty: '3.000' }] })[0]!.remaining).toBe(5);
    // F1: deliver 3 of 3, then credit 1 with return (or bon de retour 1) -> net delivered 2, returned 1 -> 0 left to deliver
    expect(
      deliverableLines({
        ...open,
        lines: [{ ...l1!, qty: '3.000', deliveredLineQty: '2.000', returnedLineQty: '1.000' }],
      }),
    ).toEqual([]);
    expect(
      canDeliver({
        ...open,
        lines: [{ ...l1!, qty: '3.000', deliveredLineQty: '2.000', returnedLineQty: '1.000' }],
      }),
    ).toBe(false);
    // partial delivery (3 of 5) + return 1 -> net delivered 2, returned 1 -> 2 still deliverable (clamped >= 0)
    expect(
      deliverableLines({
        ...open,
        lines: [{ ...l1!, qty: '5.000', deliveredLineQty: '2.000', returnedLineQty: '1.000' }],
      })[0]!.remaining,
    ).toBe(2);
    // bon de retour + credit note with return exceeding ordered -> clamped at 0
    expect(
      canDeliver({
        ...open,
        lines: [{ ...l1!, qty: '3.000', deliveredLineQty: '0.000', returnedLineQty: '4.000' }],
      }),
    ).toBe(false);
  });

  it('uses the selected carton factor and the same typed quantity as posting', () => {
    const order = { ...open, lines: [{ ...l1!, factorToBase: '3.000000' }] };
    const lines = deliverableLines(order);
    for (const value of ['1,5', '١٫٥', '۱.۵']) {
      const typed = { [l1!.orderLineId]: value };
      expect(deliveryNeeds(lines, typed)).toEqual([{ itemId: l1!.itemId, qtyBase: 4.5 }]);
      expect(planDelivery(order, typed)).toMatchObject({ input: { lines: [{ qty: 1.5 }] } });
    }
    for (const value of ['', '0', '٠']) expect(deliveryNeeds(lines, { [l1!.orderLineId]: value })).toEqual([]);
    expect(deliveryNeeds(lines, { [l1!.orderLineId]: '1.0005' })).toMatchObject([{ qtyBase: 3.003 }]);
  });

  it('names the order line and the unit of each line sent; a blank or 0 skips a line', () => {
    const plan = planDelivery(open, { [l1!.orderLineId]: '1,5', [l2!.orderLineId]: '0' });
    expect(plan).toEqual({
      input: {
        customerId: open.customerId,
        salesOrderId: open.id,
        projectId: null,
        locationId: null,
        lines: [expect.objectContaining({ itemId: l1!.itemId, unitId: l1!.unitId, qty: 1.5, salesOrderLineId: l1!.orderLineId })],
      },
    });
  });

  it('refuses nothing, not a number, a negative and more than what is left', () => {
    expect(planDelivery(open, {})).toEqual({ error: 'nothing' });
    expect(planDelivery(open, { [l1!.orderLineId]: '0' })).toEqual({ error: 'nothing' });
    expect(planDelivery(open, { [l1!.orderLineId]: 'abc' })).toEqual({ error: 'invalid' });
    expect(planDelivery(open, { [l1!.orderLineId]: '-1' })).toEqual({ error: 'invalid' });
    expect(planDelivery(open, { [l1!.orderLineId]: '2,001' })).toEqual({ error: 'too_much' });
    expect(planDelivery(open, { [l1!.orderLineId]: '2' })).toHaveProperty('input');
    // a quantity that rounds to 0 is skipped, never sent as 0
    expect(planDelivery(open, { [l1!.orderLineId]: '0,0004' })).toEqual({ error: 'nothing' });
  });

  it('only a lost answer can be asked again', () => {
    expect(refusalOf(new ApiFailure(0, 'network'))).toEqual({ refusal: 'network', retry: true });
    expect(refusalOf(new ApiFailure(500, 'internal'))).toEqual({ refusal: 'network', retry: true });
    expect(refusalOf(new ApiFailure(403, 'forbidden_role'))).toEqual({ refusal: 'forbidden', retry: false });
    expect(refusalOf(new ApiFailure(400, 'invalid_event'))).toEqual({ refusal: 'changed', retry: false });
  });
});

// The first render of the app pulls its lazy chunks in: on a loaded PC that alone can pass the 5 s default wait of
// findBy* (test-setup.ts) and fail the first dialog test. Only the wait is longer; every assertion is unchanged.
const SETUP_WAIT = getConfig().asyncUtilTimeout;
beforeAll(() => configure({ asyncUtilTimeout: 20_000 }));
afterAll(() => configure({ asyncUtilTimeout: SETUP_WAIT }));

// Every query client a test made. TanStack Query batches its notifications with a setTimeout(0) (notifyManager) and
// keeps a garbage-collection timer per query: left alone, one of them can fire after the test environment is torn
// down and fails the whole file ("This error originated in livraison.test.tsx"). After each test: unmount first,
// then cancel and clear the client, then let the timers already queued run while the environment is still there.
const clients: QueryClient[] = [];
afterEach(async () => {
  cleanup();
  for (const c of clients.splice(0)) {
    await c.cancelQueries();
    c.clear();
  }
  await new Promise<void>((resolve) => setTimeout(resolve, 0));
  await new Promise<void>((resolve) => setTimeout(resolve, 0));
});

function renderOrder(id: string, permissions: string[], more: FixtureEntry[] = []) {
  const transport = fixtureTransport([fixture(mePermissions, permissions), ...more, ...companyServer(), ...ordersServer(), ...salesServer().entries, ...chatterServer().entries], {
    'GET /v1/web/session': { status: 200, body: { state: 'signed_in', displayName: 'Samir' } },
  });
  const router = createMemoryRouter(appRoutes(), { initialEntries: [`/a/ventes/commandes/${id}`] });
  const queryClient = createQueryClient();
  clients.push(queryClient);
  render(
    <SessionGate transport={transport} queryClient={queryClient}>
      <ShellConfigProvider views={VIEWS}>
        <RouterProvider router={router} />
      </ShellConfigProvider>
    </SessionGate>,
  );
  return { router, user: userEvent.setup(), calls: (name: string) => transport.calls.filter((c) => c.name === name).map((c) => c.input as Record<string, unknown>) };
}

describe('Créer une livraison (dialog)', () => {
  it('needs sales.manage; not drawn on an order with nothing left to deliver', async () => {
    renderOrder(FORM_ORDERS.open, ['sales.view']);
    await screen.findByRole('heading', { level: 1, name: 'BC-2026-0087' });
    expect(screen.queryByRole('button', { name: 'Créer une livraison' })).toBeNull();
  });

  it('asks a draft note with the quantities left, the order lines named; never posts it', async () => {
    const made = fixture(deliveriesCreate, { id: NEW_NOTE });
    const { user, calls } = renderOrder(FORM_ORDERS.open, ['sales.view', 'sales.manage'], [made]);
    await user.click(await screen.findByRole('button', { name: 'Créer une livraison' }));
    const dialog = await screen.findByRole('dialog', { name: 'Créer une livraison' });
    const boxes = within(dialog).getAllByRole('textbox');
    expect(boxes.map((b) => (b as HTMLInputElement).value)).toEqual(['2', '8']);
    await user.clear(boxes[1]!);
    await user.type(boxes[1]!, '5');
    await user.click(within(dialog).getByRole('button', { name: 'Créer le bon de livraison' }));
    await waitFor(() => expect(calls(deliveriesCreate.name)).toHaveLength(1));
    const sent = calls(deliveriesCreate.name)[0] as { salesOrderId: string; lines: { qty: number; salesOrderLineId: string }[]; clientEventId: string };
    expect(sent.salesOrderId).toBe(FORM_ORDERS.open);
    expect(sent.lines.map((l) => l.qty)).toEqual([2, 5]);
    expect(sent.clientEventId).toMatch(/^[0-9a-f-]{36}$/);
    expect(calls(deliveriesPost.name)).toHaveLength(0);
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Créer une livraison' })).toBeNull());
  });

  it('more than what is left is refused before anything is sent', async () => {
    const { user, calls } = renderOrder(FORM_ORDERS.open, ['sales.view', 'sales.manage'], [fixture(deliveriesCreate, { id: NEW_NOTE })]);
    await user.click(await screen.findByRole('button', { name: 'Créer une livraison' }));
    const dialog = await screen.findByRole('dialog', { name: 'Créer une livraison' });
    const box = within(dialog).getAllByRole('textbox')[0]!;
    await user.clear(box);
    await user.type(box, '3');
    await user.click(within(dialog).getByRole('button', { name: 'Créer le bon de livraison' }));
    await within(dialog).findByText('Une quantité dépasse ce qui reste à livrer. Réduisez-la.');
    expect(calls(deliveriesCreate.name)).toHaveLength(0);
  });

  it('a lost answer: Réessayer sends the same request with the same event id', async () => {
    const { user, calls } = renderOrder(FORM_ORDERS.open, ['sales.view', 'sales.manage'], [failure(deliveriesCreate, 500, 'internal')]);
    await user.click(await screen.findByRole('button', { name: 'Créer une livraison' }));
    const dialog = await screen.findByRole('dialog', { name: 'Créer une livraison' });
    await user.click(within(dialog).getByRole('button', { name: 'Créer le bon de livraison' }));
    await within(dialog).findByText(/Pas de réponse du serveur/);
    await user.click(within(dialog).getByRole('button', { name: 'Réessayer' }));
    await waitFor(() => expect(calls(deliveriesCreate.name)).toHaveLength(2));
    const [a, b] = calls(deliveriesCreate.name);
    expect(b).toEqual(a);
  });

  it('a refusal that wrote nothing unlocks the quantities and renews the event id', async () => {
    const { user, calls } = renderOrder(FORM_ORDERS.open, ['sales.view', 'sales.manage'], [failure(deliveriesCreate, 400, 'invalid_event')]);
    await user.click(await screen.findByRole('button', { name: 'Créer une livraison' }));
    const dialog = await screen.findByRole('dialog', { name: 'Créer une livraison' });
    await user.click(within(dialog).getByRole('button', { name: 'Créer le bon de livraison' }));
    await within(dialog).findByText(/La commande a changé/);
    const box = within(dialog).getAllByRole('textbox')[0]!;
    expect(box).toBeEnabled();
    await user.clear(box);
    await user.type(box, '1');
    await user.click(within(dialog).getByRole('button', { name: 'Créer le bon de livraison' }));
    await waitFor(() => expect(calls(deliveriesCreate.name)).toHaveLength(2));
    const [a, b] = calls(deliveriesCreate.name) as { clientEventId: string }[];
    expect(b!.clientEventId).not.toBe(a!.clientEventId);
  });

  it('no_default_location shows an honest missing-warehouse message instead of "La commande a changé" (BUG-014)', async () => {
    expect(refusalOf(new ApiFailure(409, 'no_default_location'))).toEqual({ refusal: 'no_location', retry: false });
    const { user } = renderOrder(FORM_ORDERS.open, ['sales.view', 'sales.manage'], [failure(deliveriesCreate, 409, 'no_default_location')]);
    await user.click(await screen.findByRole('button', { name: 'Créer une livraison' }));
    const dialog = await screen.findByRole('dialog', { name: 'Créer une livraison' });
    await user.click(within(dialog).getByRole('button', { name: 'Créer le bon de livraison' }));
    expect(await within(dialog).findByText(/Aucun entrepôt par défaut actif/)).toBeInTheDocument();
    expect(within(dialog).queryByText(/La commande a changé/)).toBeNull();
  });

  it('W3-D: offers stores holding the order items (+ main store) and sends chosen locationId', async () => {
    const open = demoOrder('open');
    const [l1, l2] = open.lines;
    const LOC1 = '00000000-0000-4000-8060-000000000001';
    const LOC2 = '00000000-0000-4000-8060-000000000002';
    const LOC3 = '00000000-0000-4000-8060-000000000003';
    const DAMAGED = '00000000-0000-4000-8060-000000000004';
    const { user, calls } = renderOrder(FORM_ORDERS.open, ['sales.view', 'sales.manage'], [
      fixture(deliveriesCreate, { id: NEW_NOTE }),
      fixture(locationsList, [
        { id: LOC1, kind: 'warehouse', name: 'Dépôt principal', photoPath: null, isDefault: true, active: true },
        { id: LOC2, kind: 'warehouse', name: 'Dépôt Ain Sebaâ', photoPath: null, isDefault: false, active: true },
        { id: LOC3, kind: 'warehouse', name: 'Dépôt Vide', photoPath: null, isDefault: false, active: true },
        { id: DAMAGED, kind: 'damaged', name: 'Rebut', photoPath: null, isDefault: false, active: true },
      ]),
      fixture(stockByLocation, [
        { itemId: l1!.itemId!, locationId: LOC2, locationName: 'Dépôt Ain Sebaâ', locationKind: 'warehouse', isDefault: false, active: true, qtyBase: '20.000', valueCentimes: null, unitCostCentimes: null },
        { itemId: l2!.itemId!, locationId: LOC2, locationName: 'Dépôt Ain Sebaâ', locationKind: 'warehouse', isDefault: false, active: true, qtyBase: '20.000', valueCentimes: null, unitCostCentimes: null },
      ]),
    ]);
    await user.click(await screen.findByRole('button', { name: 'Créer une livraison' }));
    const dialog = await screen.findByRole('dialog', { name: 'Créer une livraison' });
    const store = await within(dialog).findByRole('combobox', { name: /Emplacement d.origine/ });
    await waitFor(() => expect(within(store).getAllByRole('option').map((o) => o.textContent)).toEqual(['Dépôt principal', 'Dépôt Ain Sebaâ']));
    // Default main store has 0 -> warns user; picking Ain Sebaâ covers all items.
    expect(within(dialog).getByText(/Stock insuffisant dans cet emplacement/)).toBeInTheDocument();
    await user.selectOptions(store, LOC2);
    expect(within(dialog).getByText(/Stock disponible dans cet emplacement/)).toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: 'Créer le bon de livraison' }));
    await waitFor(() => expect(calls(deliveriesCreate.name)).toHaveLength(1));
    expect(calls(deliveriesCreate.name)[0]).toMatchObject({ locationId: LOC2 });
  });

  it('F1: after deliver 3 + credit 1 with return (or bon de retour), Créer une livraison is not offered', async () => {
    const base = demoOrder('open');
    const returnedOrder = {
      ...base,
      lines: [
        { ...base.lines[0]!, qty: '3.000', orderedQty: '3.000', deliveredQty: '2.000', deliveredLineQty: '2.000', returnedLineQty: '1.000' },
      ],
    };
    const { ordersGet } = await import('@erp/contract');
    renderOrder(FORM_ORDERS.open, ['sales.view', 'sales.manage'], [fixture(ordersGet, returnedOrder)]);
    await screen.findByRole('heading', { level: 1, name: 'BC-2026-0087' });
    expect(screen.queryByRole('button', { name: 'Créer une livraison' })).toBeNull();
  });
});
