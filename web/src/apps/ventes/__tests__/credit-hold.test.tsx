// 0186 manual credit hold on invented fixtures: the pure helpers (strip lines, reason, refusals, the generic
// French text for credit_hold), the red strip on the quote (instead of the orange alert), the open order (no
// orange alert once confirmed) and the draft delivery note; Confirmer and Valider refused with the French
// sentence; the customer form's badge, Débloquer (credit.manage only) and the dialog (reason required, then the
// PIN, the same clientEventId across the step-up).
import { customersCreditHold, customersGet, repCreditHolds, customersSetCreditHold, deliveriesGet, deliveriesPost, itemsList, mePermissions, quotesConfirm, quotesCreate, quotesGet, quotesUpdate, type OpInput } from '@erp/contract';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { describe, expect, it } from 'vitest';
import { ApiFailure } from '../../../api/errors';
import { createQueryClient } from '../../../api/query';
import { failure, fixture, fixtureTransport, type FixtureEntry } from '../../../api/transport';
import { SessionGate } from '../../../auth/SessionGate';
import { i18n } from '../../../i18n';
import { appRoutes } from '../../../router';
import { ShellConfigProvider, type ViewRenderers } from '../../../shell/context';
import { FormView } from '../../../views/form/FormView';
import { ListView } from '../../../views/list/ListView';
import { errorKey } from '../../../views/states/states';
import { chatterServer } from '../../chatter-fixtures';
import { companyServer } from '../../fixtures';
import { INV_DELIVERIES, inventaireServer, invCustomerId } from '../../inventaire/fixtures';
import { demoOrder, FORM_ORDERS, ordersServer, ordersState } from '../commandes.fixtures';
import { DEMO_CUSTOMERS, demoQuote, salesServer } from '../fixtures';
import { productsServer } from '../produits.fixtures';
import { alertApplies } from '../wholesale/credit';
import { creditRepsServer, customerFrom, holdGuard, OTHER_CUSTOMER, REP_CUSTOMERS, withRepFields } from '../wholesale/credit-reps.fixtures';
import { holdLines, holdRefusal, reasonInput, renewsEvent, sinceText } from '../wholesale/CreditHold';
import { wholesaleServer } from '../wholesale/fixtures';

const VIEWS: ViewRenderers = {
  list: (p) => <ListView {...p} />,
  form: (p) => (p.action.form && p.recordId ? <FormView def={p.action.form} recordId={p.recordId} /> : null),
};

const QUOTE = '00000000-0000-4000-8000-000000000950';
const ATLAS = DEMO_CUSTOMERS[0]!.id;
const OFFICE = ['sales.view', 'sales.manage', 'sale_prices.view', 'partners.view', 'partners.edit', 'payments.view', 'credit.manage', 'pricelists.manage', 'stock.view_movements', 'stock.post', 'sales.post'];
const NO_CREDIT = OFFICE.filter((c) => c !== 'credit.manage');
const REP = ['sales.own', 'sale_prices.view', 'chatter.post'];
const CREDIT_HOLD_TEXT = 'Client bloqué pour dépassement de crédit : la commande ne peut être ni confirmée ni livrée. Le gérant ou le responsable crédit peut lever le blocage.';

function renderAt(path: string, opts: { permissions?: string[]; holds?: Record<string, string>; first?: FixtureEntry[] } = {}) {
  const sales = salesServer([demoQuote('draft', QUOTE)]);
  const credit = creditRepsServer({ holds: opts.holds, permissions: opts.permissions ?? OFFICE });
  const inv = inventaireServer();
  const ws = wholesaleServer({ create: sales.entries.find((e) => e.op === quotesCreate)!, update: sales.entries.find((e) => e.op === quotesUpdate)! });
  const orders = ordersState();
  orders.put(demoOrder('open'));
  const getQuote = sales.entries.find((e) => e.op === quotesGet)!;
  const getDelivery = inv.entries.find((e) => e.op === deliveriesGet)!;
  const guards = [
    holdGuard(sales.entries.find((e) => e.op === quotesConfirm)!, credit, customerFrom(getQuote, (i) => ({ quoteId: (i as { quoteId: string }).quoteId }))),
    holdGuard(inv.entries.find((e) => e.op === deliveriesPost)!, credit, customerFrom(getDelivery, (i) => ({ deliveryNoteId: (i as { deliveryNoteId: string }).deliveryNoteId }))),
  ];
  const wrapped = sales.entries.filter((e) => e.op === customersGet || e.op === quotesGet).map((e) => withRepFields(e, credit));
  const first: FixtureEntry[] = [...(opts.first ?? []), fixture(mePermissions, opts.permissions ?? OFFICE), ...credit.entries, ...ws.entries, ...wrapped, ...guards];
  const taken = new Set(first.map((e) => e.op.name));
  const rest = [...sales.entries.filter((e) => e.op !== itemsList), ...productsServer().entries, ...ordersServer(undefined, orders), ...companyServer(), ...inv.entries, ...chatterServer().entries].filter((e) => !taken.has(e.op.name));
  const transport = fixtureTransport([...first, ...rest], {
    'GET /v1/web/session': { status: 200, body: { state: 'signed_in', displayName: 'Samir Démo' } },
    'POST /v1/auth/step-up': { status: 200, body: { ok: true } },
  });
  const router = createMemoryRouter(appRoutes(), { initialEntries: [path] });
  render(
    <SessionGate transport={transport} queryClient={createQueryClient()}>
      <ShellConfigProvider views={VIEWS}>
        <RouterProvider router={router} />
      </ShellConfigProvider>
    </SessionGate>,
  );
  return { router, user: userEvent.setup(), credit, calls: (name: string) => transport.calls.filter((c) => c.name === name) };
}

const held = { customerId: ATLAS, onHold: true, reason: 'Chèque impayé', since: '2026-11-20T09:30', byName: 'Samir Démo' };

describe('credit hold (pure)', () => {
  it('strip lines: the reason, then since / who; nothing when not on hold', () => {
    expect(holdLines(held)).toEqual(['Client bloqué pour crédit : Chèque impayé', 'Depuis le 20/11/2026 09:30 · par Samir Démo']);
    expect(holdLines({ ...held, byName: null })).toEqual(['Client bloqué pour crédit : Chèque impayé', 'Depuis le 20/11/2026 09:30']);
    expect(holdLines({ customerId: ATLAS, onHold: false, reason: null, since: null, byName: null })).toEqual([]);
    expect(holdLines(undefined)).toEqual([]);
    expect(sinceText('2026-01-05T08:07')).toBe('05/01/2026 08:07');
    expect(sinceText('bizarre')).toBe('bizarre');
  });

  it('the reason is required (trimmed, 1..500)', () => {
    expect(reasonInput('   ')).toBeNull();
    expect(reasonInput('  Chèque impayé ')).toBe('Chèque impayé');
    expect(reasonInput('x'.repeat(500))).toHaveLength(500);
    expect(reasonInput('x'.repeat(501))).toBeNull();
  });

  it('refusals: a cancelled PIN or a network failure keep the event id; forbidden / not found renew it', () => {
    expect(holdRefusal(new ApiFailure(401, 'pin_required'))).toBe('pin');
    expect(holdRefusal(new ApiFailure(0, 'network'))).toBe('network');
    expect(holdRefusal(new ApiFailure(403, 'forbidden_role'))).toBe('forbidden');
    expect(holdRefusal(new ApiFailure(400, 'invalid_event'))).toBe('invalid_event');
    expect(renewsEvent('pin')).toBe(false);
    expect(renewsEvent('network')).toBe(false);
    expect(renewsEvent('invalid_event')).toBe(false);
    expect(renewsEvent('forbidden')).toBe(true);
    expect(renewsEvent('not_found')).toBe(true);
  });

  it('credit_hold has its own French sentence (never the generic one)', () => {
    const key = errorKey(new ApiFailure(409, 'credit_hold'));
    expect(key).toBe('errors.creditHold');
    expect(i18n.t(key)).toBe(CREDIT_HOLD_TEXT);
  });

  it('the orange alert: open quotes only, never a confirmed order', () => {
    expect(alertApplies({ kind: 'quote', status: 'draft' })).toBe(true);
    expect(alertApplies({ kind: 'quote', status: 'sent' })).toBe(true);
    expect(alertApplies({ kind: 'quote', status: 'accepted' })).toBe(false);
    expect(alertApplies({ kind: 'order', status: 'open' })).toBe(false);
  });
});

describe('credit hold on screen (fixtures)', () => {
  it('quote: the red strip instead of the orange alert; Confirmer refused with the French sentence', async () => {
    const { user, calls } = renderAt(`/a/ventes/devis/${QUOTE}`, { holds: { [ATLAS]: 'Chèque impayé' } });
    const strip = await screen.findByTestId('credit-hold', undefined, { timeout: 15_000 });
    expect(strip).toHaveTextContent('Client bloqué pour crédit : Chèque impayé');
    expect(strip).toHaveTextContent('Depuis le 20/11/2026 09:30 · par Samir Démo');
    expect(document.querySelector('.o-credit-alert')).toBeNull();
    expect(calls('customers.credit_check')).toHaveLength(0);
    await user.click(screen.getByRole('button', { name: 'Confirmer' }));
    expect(await screen.findByText(CREDIT_HOLD_TEXT)).toBeInTheDocument();
    expect(calls('quotes.confirm')).toHaveLength(1);
  });

  it('quote not on hold: the orange alert as before, no red strip', async () => {
    renderAt(`/a/ventes/devis/${QUOTE}`);
    await screen.findByText(/a atteint sa limite de crédit de : 1 000,00/, undefined, { timeout: 15_000 });
    expect(screen.queryByTestId('credit-hold')).toBeNull();
  });

  it('confirmed order: no orange alert even over the limit; the red strip while on hold', async () => {
    const free = renderAt(`/a/ventes/commandes/${FORM_ORDERS.open}`);
    await waitFor(() => expect(free.calls('customers.credit_hold')).toHaveLength(1), { timeout: 15_000 });
    await screen.findByRole('heading', { level: 1 }, { timeout: 15_000 });
    expect(document.querySelector('.o-credit-alert')).toBeNull();
    expect(free.calls('customers.credit_check')).toHaveLength(0);
    expect(screen.queryByTestId('credit-hold')).toBeNull();
  });

  it('confirmed order of a customer on hold: the red strip', async () => {
    renderAt(`/a/ventes/commandes/${FORM_ORDERS.open}`, { holds: { [ATLAS]: 'Retard de paiement' } });
    expect(await screen.findByTestId('credit-hold', undefined, { timeout: 15_000 })).toHaveTextContent('Client bloqué pour crédit : Retard de paiement');
    expect(document.querySelector('.o-credit-alert')).toBeNull();
  });

  it('draft delivery note: the red strip; Valider refused with the French sentence', async () => {
    const { user, calls } = renderAt(`/a/inventaire/livraisons/${INV_DELIVERIES.draft}`, { holds: { [invCustomerId(1)]: 'Chèque impayé' } });
    expect(await screen.findByTestId('credit-hold', undefined, { timeout: 15_000 })).toHaveTextContent('Chèque impayé');
    await user.click(screen.getByRole('button', { name: 'Valider' }));
    expect(await screen.findByText(CREDIT_HOLD_TEXT)).toBeInTheDocument();
    expect(calls('deliveries.post').length).toBeGreaterThan(0);
  });

  it('customer on hold: the badge, reason, since and who; Débloquer for credit.manage only', async () => {
    renderAt(`/a/ventes/clients/${ATLAS}`, { holds: { [ATLAS]: 'Chèque impayé' }, permissions: NO_CREDIT });
    const strip = await screen.findByTestId('credit-hold', undefined, { timeout: 15_000 });
    expect(strip).toHaveTextContent('Bloqué (crédit)');
    expect(strip).toHaveTextContent('Client bloqué pour crédit : Chèque impayé');
    expect(strip).toHaveTextContent('par Samir Démo');
    expect(within(strip).queryByRole('button', { name: 'Débloquer' })).toBeNull();
  });

  it('Bloquer le client: the reason is required, then the PIN; the retry carries the same event id; the gear then reads Débloquer le client; Débloquer lifts it', async () => {
    const { user, calls, credit } = renderAt(`/a/ventes/clients/${ATLAS}`, { first: [failure(customersSetCreditHold, 401, 'pin_required')] });
    await screen.findByRole('heading', { level: 1 }, { timeout: 15_000 });
    expect(screen.queryByTestId('credit-hold')).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Actions' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Bloquer le client' }));
    const d = await screen.findByRole('dialog', { name: 'Bloquer le client' });
    await user.click(within(d).getByRole('button', { name: 'Bloquer' }));
    expect(within(d).getByText('Le motif est obligatoire.')).toBeInTheDocument();
    expect(calls('customers.set_credit_hold')).toHaveLength(0);
    await user.type(within(d).getByLabelText('Motif'), 'Chèque impayé');
    await user.click(within(d).getByRole('button', { name: 'Bloquer' }));
    await user.type(await screen.findByLabelText(/^Code PIN/), '482913');
    await user.click(screen.getByRole('button', { name: 'Valider' }));
    const strip = await screen.findByTestId('credit-hold', undefined, { timeout: 15_000 });
    expect(strip).toHaveTextContent('Client bloqué pour crédit : Chèque impayé');
    const sent = calls('customers.set_credit_hold').map((c) => c.input as OpInput<typeof customersSetCreditHold>);
    expect(sent).toHaveLength(2);
    expect(sent[1]).toEqual({ clientEventId: sent[0]!.clientEventId, customerId: ATLAS, onHold: true, reason: 'Chèque impayé' });
    expect(credit.holds.has(ATLAS)).toBe(true);
    // lead 2026-11-20: while on hold the gear item reads "Débloquer le client" and opens the lift dialog
    await user.click(screen.getByRole('button', { name: 'Actions' }));
    expect(screen.queryByRole('menuitem', { name: 'Bloquer le client' })).toBeNull();
    await user.click(await screen.findByRole('menuitem', { name: 'Débloquer le client' }));
    await user.click(within(await screen.findByRole('dialog', { name: 'Débloquer le client' })).getByRole('button', { name: 'Annuler' }));
    // lift
    await user.click(within(strip).getByRole('button', { name: 'Débloquer' }));
    const lift = await screen.findByRole('dialog', { name: 'Débloquer le client' });
    await user.type(within(lift).getByLabelText('Motif'), 'Règlement reçu');
    await user.click(within(lift).getByRole('button', { name: 'Débloquer' }));
    await waitFor(() => expect(screen.queryByTestId('credit-hold')).toBeNull());
    expect(credit.holds.has(ATLAS)).toBe(false);
    const last = calls('customers.set_credit_hold').at(-1)!.input as OpInput<typeof customersSetCreditHold>;
    expect(last).toMatchObject({ onHold: false, reason: 'Règlement reçu' });
    expect(last.clientEventId).not.toBe(sent[0]!.clientEventId);
    await user.click(screen.getByRole('button', { name: 'Actions' }));
    expect(await screen.findByRole('menuitem', { name: 'Bloquer le client' })).toBeInTheDocument();
  });

  it('a cancelled PIN writes nothing and says so', async () => {
    const { user, credit } = renderAt(`/a/ventes/clients/${ATLAS}`, { first: [failure(customersSetCreditHold, 401, 'pin_required')] });
    await screen.findByRole('heading', { level: 1 }, { timeout: 15_000 });
    await user.click(screen.getByRole('button', { name: 'Actions' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Bloquer le client' }));
    const d = await screen.findByRole('dialog', { name: 'Bloquer le client' });
    await user.type(within(d).getByLabelText('Motif'), 'Chèque impayé');
    await user.click(within(d).getByRole('button', { name: 'Bloquer' }));
    await screen.findByLabelText(/^Code PIN/);
    await user.click(screen.getAllByRole('button', { name: 'Annuler' }).at(-1)!);
    expect(await within(d).findByText('Code PIN non confirmé : rien n’a été changé. Recommencez et saisissez le code.')).toBeInTheDocument();
    expect(credit.holds.has(ATLAS)).toBe(false);
  });

  it('the mock answers credit_hold with the API guard (sales.view, or a rep for his own customer); a new reason on a held customer replaces it', async () => {
    const credit = creditRepsServer({ holds: { [ATLAS]: 'Ancien motif' }, permissions: ['sales.own'] });
    const read = credit.entries.find((e) => e.op === customersCreditHold)!;
    expect(read.answer({ customerId: OTHER_CUSTOMER.id })).toEqual({ status: 403, body: { code: 'forbidden_role' } });
    expect(read.answer({ customerId: ATLAS })).toMatchObject({ status: 200 });
    expect(creditRepsServer({ permissions: ['partners.view'] }).entries.find((e) => e.op === customersCreditHold)!.answer({ customerId: ATLAS })).toMatchObject({ status: 403 });
    const office = creditRepsServer({ holds: { [ATLAS]: 'Ancien motif' }, permissions: ['sales.view'] });
    const set = office.entries.find((e) => e.op === customersSetCreditHold)!;
    set.answer({ clientEventId: '00000000-0000-4000-8000-000000009999', customerId: ATLAS, onHold: true, reason: 'Nouveau motif' });
    expect(office.holds.get(ATLAS)!.reason).toBe('Nouveau motif');
  });

  it('rep (Mes clients): one rep.credit_holds call; badge + reason on his own held customer only; never customers.credit_hold', async () => {
    const holds = { [REP_CUSTOMERS[0]!.id]: 'Chèque impayé', [OTHER_CUSTOMER.id]: 'Autre vendeur' };
    const { user, calls } = renderAt('/a/ventes/mes-clients', { permissions: REP, holds });
    const own = await screen.findByRole('button', { name: REP_CUSTOMERS[0]!.name }, { timeout: 15_000 });
    const badge = await within(own).findByTestId('rep-credit-hold');
    expect(badge).toHaveTextContent('Bloqué (crédit)');
    expect(badge).toHaveTextContent('Chèque impayé');
    // the square "blocked" shape, and no milder limit chip beside it
    expect(badge.querySelector('.mo-shape[data-s="danger"]')).not.toBeNull();
    expect(own.querySelector('.o-credit-chip')).toBeNull();
    expect(screen.getByRole('button', { name: REP_CUSTOMERS[1]!.name }).querySelector('.o-credit-chip')).not.toBeNull();
    expect(screen.getAllByTestId('rep-credit-hold')).toHaveLength(1);
    expect(within(screen.getByRole('button', { name: REP_CUSTOMERS[1]!.name })).queryByTestId('rep-credit-hold')).toBeNull();
    expect(screen.queryByText('Autre vendeur')).toBeNull();
    expect(calls('rep.credit_holds')).toHaveLength(1);
    // Ma commande: the red strip; drafting stays open; no set / lift on rep screens
    await user.click(own);
    expect(await screen.findByTestId('rep-credit-hold')).toHaveTextContent('Chèque impayé');
    await user.click(await screen.findByRole('button', { name: 'Nouvelle commande' }));
    expect(await screen.findByTestId('credit-hold')).toHaveTextContent('Client bloqué pour crédit : Chèque impayé — la commande ne pourra pas être confirmée ni livrée');
    expect(screen.getByTestId('credit-hold').querySelector('.mo-shape[data-s="danger"]')).not.toBeNull();
    expect(await screen.findByRole('searchbox', { name: 'Rechercher un produit' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Bloquer|Débloquer/ })).toBeNull();
    expect(calls('customers.credit_hold')).toHaveLength(0);
    expect(calls('customers.set_credit_hold')).toHaveLength(0);
  });

  it('the mock: rep.credit_holds lists his own held customers only', () => {
    const credit = creditRepsServer({ holds: { [REP_CUSTOMERS[1]!.id]: 'A', [OTHER_CUSTOMER.id]: 'B' } });
    const read = credit.entries.find((e) => e.op === repCreditHolds)!;
    expect(read.answer({})).toEqual({ status: 200, body: { data: [{ customerId: REP_CUSTOMERS[1]!.id, reason: 'A', since: '2026-11-20T09:30' }] } });
  });

  it('no gear entry without credit.manage', async () => {
    const { user } = renderAt(`/a/ventes/clients/${ATLAS}`, { permissions: NO_CREDIT });
    await screen.findByRole('heading', { level: 1 }, { timeout: 15_000 });
    await user.click(screen.getByRole('button', { name: 'Actions' }));
    expect(screen.queryByRole('menuitem', { name: 'Bloquer le client' })).toBeNull();
  });
});
