// GW2c (credit, warn only) + GW3 (reps): the pure helpers (alert lines, exposure bar, terms note, the rep's
// line figures and limit, replay keys), and the screens on invented fixtures: the V-46 alert on an open quote
// (amounts with payments.view, the sentence only without; Confirmer still runs), the customer's Comptabilité
// tab (set_credit with credit.manage, read-only otherwise), Vendeur on the customer, Portée des vendeurs, and
// the rep's Mes clients -> Ma commande -> Envoyer au bureau (own customers only).
import { customersGet, itemsList, mePermissions, quotesCreate, quotesGet, quotesUpdate, repQuoteCreate, repQuoteSubmit } from '@erp/contract';
import { focusManager } from '@tanstack/react-query';
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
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
import { firstAction, VENTES, visibleApps, visibleMenu } from '../../registry';
import { DEMO_CUSTOMERS, DEMO_UNITS, demoQuote, salesServer } from '../fixtures';
import { productsServer } from '../produits.fixtures';
import { alertApplies, alertLines, colourOnlyLines, exposureBar, parseDays, parseLimit, parseWarnPct, termsNote, type CreditCheck, type Exposure } from '../wholesale/credit';
import { creditRepsServer, OTHER_CUSTOMER, REP_CUSTOMERS, REP_ID, REP_ROLE, withRepFields } from '../wholesale/credit-reps.fixtures';
import { visitInput } from '../wholesale/CustomerSalesPanel';
import { CARTON, TABLE, wholesaleServer } from '../wholesale/fixtures';
import { contentKey, filterCustomers, lineFigures, overLimit, repCanEdit, repLinesInput, repQuoteState, stepQty, type RepCustomer, type RepLine } from '../wholesale/reps';
import { scopeValue } from '../wholesale/RepScopes';
import { nextPosition } from '../wholesale/ZonesPage';
import { parseMoney } from '../../../views/form/parse';
import type { Proposal } from '../wholesale/pricing';

const VIEWS: ViewRenderers = {
  list: (p) => <ListView {...p} />,
  form: (p) => (p.action.form && p.recordId ? <FormView def={p.action.form} recordId={p.recordId} /> : null),
};

const QUOTE = '00000000-0000-4000-8000-000000000950';
const OFFICE = ['sales.view', 'sales.manage', 'sale_prices.view', 'partners.view', 'partners.edit', 'payments.view', 'credit.manage', 'pricelists.manage'];
const NO_MONEY = ['sales.view', 'sales.manage', 'sale_prices.view', 'partners.view'];
const REP = ['sales.own', 'sale_prices.view', 'chatter.post'];

function renderAt(path: string, permissions: string[], opts: { owed?: number; ownLimitBp?: number; first?: FixtureEntry[]; credit?: ReturnType<typeof creditRepsServer> } = {}) {
  const sales = salesServer([demoQuote('draft', QUOTE)]);
  const credit = opts.credit ?? creditRepsServer(opts);
  const ws = wholesaleServer({ create: sales.entries.find((e) => e.op === quotesCreate)!, update: sales.entries.find((e) => e.op === quotesUpdate)! }, { ownLimitBp: opts.ownLimitBp });
  const wrapped = sales.entries.filter((e) => e.op === customersGet || e.op === quotesGet).map((e) => withRepFields(e, credit));
  const first: FixtureEntry[] = [fixture(mePermissions, permissions), ...(opts.first ?? []), ...credit.entries, ...ws.entries, ...wrapped];
  const taken = new Set(first.map((e) => e.op.name));
  const rest = [...sales.entries.filter((e) => e.op !== itemsList), ...productsServer().entries, ...chatterServer().entries].filter((e) => !taken.has(e.op.name));
  const transport = fixtureTransport([...first, ...rest], {
    'GET /v1/web/session': { status: 200, body: { state: 'signed_in', displayName: 'Samir Démo' } },
  });
  const router = createMemoryRouter(appRoutes(), { initialEntries: [path] });
  render(
    <SessionGate transport={transport} queryClient={createQueryClient()}>
      <ShellConfigProvider views={VIEWS}>
        <RouterProvider router={router} />
      </ShellConfigProvider>
    </SessionGate>,
  );
  return { router, transport, user: userEvent.setup(), credit, ws, calls: (name: string) => transport.calls.filter((c) => c.name === name) };
}

/** formatMoney's no-break spaces as plain spaces (the sentences are compared as read). */
const plain = (s: string) => s.replace(/[  ]/g, ' ');

const check = (patch: Partial<CreditCheck> = {}): CreditCheck => ({
  customerId: 'c1',
  creditLimitCentimes: 100_000,
  maxOverdueDays: 30,
  exposureCentimes: 80_000,
  extraCentimes: 136_000,
  totalAfterCentimes: 216_000,
  oldestOverdueDays: null,
  bouncedUnsettled: false,
  overLimit: true,
  overDays: false,
  warn: true,
  colour: 'red',
  ...patch,
});

const exposure = (patch: Partial<Exposure> = {}): Exposure => ({
  customerId: 'c1',
  creditLimitCentimes: 100_000,
  maxOverdueDays: null,
  warnPct: 80,
  invoicesOpenCentimes: 40_000,
  pendingInstrumentsCentimes: 10_000,
  onAccountCentimes: 0,
  receivableCentimes: 50_000,
  deliveredNotInvoicedCentimes: 5_000,
  openOrdersCentimes: 25_000,
  exposureCentimes: 80_000,
  oldestOverdueDays: null,
  bouncedCount: 0,
  bouncedCentimes: 0,
  bouncedUnsettled: false,
  colour: 'orange',
  ...patch,
});

describe('credit (pure)', () => {
  it('V-46 lines: limit + total with this document; days late; bounced only with another reason; none when not over', () => {
    expect(alertLines('Atlas', check()).map(plain)).toEqual(['Atlas a atteint sa limite de crédit de : 1 000,00 DH', 'Montant total dû (y compris ce document) : 2 160,00 DH']);
    expect(alertLines('Atlas', check({ overLimit: false, overDays: true, oldestOverdueDays: 45, warn: true }))).toEqual(['Atlas a une facture en retard de 45 jours (maximum : 30 jours).']);
    expect(alertLines('Atlas', check({ bouncedUnsettled: true }))).toHaveLength(3);
    expect(alertLines('Atlas', check({ overLimit: false, warn: false, bouncedUnsettled: true }))).toEqual([]);
    expect(alertLines('Atlas', check({ overLimit: false, warn: false }))).toEqual([]);
  });

  it('without payments.view: one sentence, no amount, only when red', () => {
    const red = colourOnlyLines('Atlas', 'red');
    expect(red).toHaveLength(1);
    expect(red[0]).not.toMatch(/\d/);
    expect(colourOnlyLines('Atlas', 'orange')).toEqual([]);
  });

  it('the alert is drawn on an open quote only (V-50 / 0186: never on a confirmed order)', () => {
    expect(alertApplies({ kind: 'quote', status: 'draft' })).toBe(true);
    expect(alertApplies({ kind: 'quote', status: 'sent' })).toBe(true);
    expect(alertApplies({ kind: 'quote', status: 'accepted' })).toBe(false);
    expect(alertApplies({ kind: 'order', status: 'open' })).toBe(false);
    expect(alertApplies({ kind: 'order', status: 'closed' })).toBe(false);
  });

  it('exposure bar: four parts against the limit (or the total when over), the limit mark', () => {
    const b = exposureBar(exposure());
    expect(b.scaleCentimes).toBe(100_000);
    expect(b.parts.map((p) => p.pct)).toEqual([40, 10, 5, 25]);
    expect(b.limitPct).toBe(100);
    const over = exposureBar(exposure({ invoicesOpenCentimes: 160_000 }));
    expect(over.scaleCentimes).toBe(200_000);
    expect(over.limitPct).toBe(50);
    expect(exposureBar(exposure({ creditLimitCentimes: null })).limitPct).toBeNull();
    expect(exposureBar(exposure({ creditLimitCentimes: null, invoicesOpenCentimes: 0, pendingInstrumentsCentimes: 0, deliveredNotInvoicedCentimes: 0, openOrdersCentimes: 0 })).parts.every((p) => p.pct === 0)).toBe(true);
  });

  it('terms over 120 days -> "voir le comptable"; limit / days / % parsing', () => {
    expect(termsNote('121')).toMatch(/voir le comptable/);
    expect(termsNote('120')).toBeNull();
    expect(termsNote('')).toBeNull();
    expect(parseLimit('', parseMoney)).toBeNull();
    expect(parseLimit('1 000,50', parseMoney)).toBe(100_050);
    expect(parseLimit('abc', parseMoney)).toBe('invalid');
    expect(parseDays('')).toBeNull();
    expect(parseDays('60')).toBe(60);
    expect(parseDays('3651')).toBe('invalid');
    expect(parseDays('-1')).toBe('invalid');
    expect(parseWarnPct('80')).toBe(80);
    expect(parseWarnPct('80 %')).toBe(80);
    expect(parseWarnPct('0')).toBe('invalid');
    expect(parseWarnPct('101')).toBe('invalid');
  });
});

const repRow = (patch: Partial<RepCustomer>): RepCustomer => ({ id: 'c', name: 'X', photoPath: 'p', city: null, phone: null, zoneId: null, zoneName: null, visitNote: null, salespersonUserId: null, colour: 'green', openBalanceCentimes: 0, ...patch });
const repLine = (patch: Partial<RepLine> = {}): RepLine => ({ key: 'l1', itemId: 'i1', name: 'Table', unitId: null, qty: '3', discount: '', manualDiscount: false, ...patch });
const prop = (patch: Partial<Proposal> = {}): Proposal => ({ itemId: 'i1', unitId: 'u1', qty: '3.000', priceCentimes: 90_000, listPriceCentimes: 100_000, discountBp: 1000, source: 'rule', priceRuleId: 'r1', priceListId: 'l1', vatRateBp: 2000, vatModeSkipped: false, ...patch });

describe('reps (pure)', () => {
  it('cards filter on name, city, zone; quantity steps never under 1', () => {
    const rows = [repRow({ id: 'a', name: 'Atlas', city: 'Rabat' }), repRow({ id: 'b', name: 'Bâti', zoneName: 'Maârif' })];
    expect(filterCustomers(rows, 'maâ').map((r) => r.id)).toEqual(['b']);
    expect(filterCustomers(rows, 'RABAT').map((r) => r.id)).toEqual(['a']);
    expect(filterCustomers(rows, ' ').length).toBe(2);
    expect(stepQty('1', -1)).toBe('1');
    expect(stepQty('2,5', 1)).toBe('3');
    expect(stepQty('', 1)).toBe('1');
  });

  it('line figures: the proposal until the rep types a Rem.%; the server rounding; no price -> not sendable', () => {
    expect(lineFigures(repLine(), prop())).toMatchObject({ list: 100_000, bp: 1000, net: 90_000, vatRateBp: 2000, priceRuleId: 'r1' });
    expect(lineFigures(repLine({ manualDiscount: true, discount: '12,5' }), prop())).toMatchObject({ bp: 1250, net: 87_500 });
    expect(lineFigures(repLine({ manualDiscount: true, discount: '' }), prop())).toMatchObject({ bp: null, net: 100_000 });
    expect(lineFigures(repLine(), prop({ priceCentimes: null }))).toBeNull();
    expect(lineFigures(repLine(), undefined)).toBeNull();
  });

  it('a fresh proposal only reprices the rep line whose quantity changed', () => {
    const stored = { quoteLineId: 'stored1', position: 1, itemId: 'i1', description: 'Profilé', unitId: 'u1', qty: '1.000',
      unitPriceCentimes: 10000, vatRateBp: 2000, ttcCentimes: 12000, listPriceCentimes: 10000, discountBp: null,
      priceSource: 'rule' as const, priceRuleId: 'old' };
    const untouched = repLine({ key: 'first', qty: '1', unitId: 'u1', saved: stored });
    const changed = repLine({ key: 'second', qty: '10', unitId: 'u1', saved: { ...stored, quoteLineId: 'stored2' } });
    const proposals = new Map([
      ['first', prop({ source: 'item', priceRuleId: null, priceCentimes: 10500, listPriceCentimes: 10500, discountBp: null })],
      ['second', prop({ priceCentimes: 9000, listPriceCentimes: 10000 })],
    ]);
    const input = repLinesInput([changed, untouched], proposals, [stored, { ...stored, quoteLineId: 'stored2' }])!;
    expect(input).toMatchObject([
      { quoteLineId: 'stored2', unitPriceCentimes: 9000, discountBp: 1000, priceSource: 'rule', priceRuleId: 'r1' },
      { quoteLineId: 'stored1', qty: 1 },
    ]);
    expect(input[1]).not.toHaveProperty('priceSource');
    expect(input[1]).not.toHaveProperty('unitPriceCentimes');
    expect(lineFigures(untouched, proposals.get('first'))).toMatchObject({ net: 10000, priceSource: 'rule', priceRuleId: 'old' });
    // the draft holds another price, or no longer that line: the price on the screen is sent
    expect(repLinesInput([untouched], proposals, [{ ...stored, unitPriceCentimes: 9500 }])![0]).toMatchObject({ quoteLineId: 'stored1', unitPriceCentimes: 10000 });
    expect(repLinesInput([untouched], proposals, [])![0]).toMatchObject({ quoteLineId: null, unitPriceCentimes: 10000 });
  });

  it('keeps the saved manual list on its original basis and waits for a price on a new basis', () => {
    const saved = { quoteLineId: 'saved', position: 1, itemId: 'i1', description: 'Profilé', unitId: 'piece', qty: '1.000',
      unitPriceCentimes: 14625, listPriceCentimes: 15000, discountBp: 250, vatRateBp: 2000, ttcCentimes: 17550,
      priceSource: 'manual' as const, priceRuleId: null };
    const line = repLine({ saved, unitId: 'piece', qty: '1', manualDiscount: true, discount: '2,5' });
    expect(lineFigures(line, prop())).toMatchObject({ list: 15000, net: 14625, bp: 250 });
    expect(lineFigures({ ...line, qty: '2' }, prop())).toMatchObject({ list: 15000, net: 14625, bp: 250 });
    expect(lineFigures({ ...line, qty: '2', discount: '5' }, prop())).toMatchObject({ list: 15000, net: 14250, bp: 500 });
    const carton = { ...line, unitId: 'carton' };
    expect(lineFigures(carton, undefined)).toBeNull();
    expect(lineFigures(carton, prop({ unitId: 'carton', priceCentimes: null }))).toBeNull();
    expect(repLinesInput([carton], new Map(), [saved])).toBeNull();
  });

  it('the limit: under the proposed net by more than the maximum (G2 rule); the owner has none', () => {
    expect(overLimit(90_000, 90_000, 0)).toBe(false);
    expect(overLimit(89_999, 90_000, 0)).toBe(true);
    expect(overLimit(85_500, 90_000, 500)).toBe(false);
    expect(overLimit(85_499, 90_000, 500)).toBe(true);
    expect(overLimit(1, 90_000, 10_000)).toBe(false);
    expect(overLimit(1, null, 0)).toBe(false);
  });

  it('rep lines: the net, list price and Rem.% the server re-checks; refused when a line has no price or a bad quantity', () => {
    const proposals = new Map([['l1', prop()]]);
    expect(repLinesInput([repLine()], proposals)).toEqual([{ itemId: 'i1', qty: 3, unitPriceCentimes: 90_000, vatRateBp: 2000, listPriceCentimes: 100_000, discountBp: 1000, priceRuleId: 'r1', priceSource: 'rule' }]);
    const quantityPrice = new Map([['l1', prop({ qty: '10.000', priceCentimes: 15000, listPriceCentimes: 15000 })]]);
    expect(repLinesInput([repLine({ qty: '10', manualDiscount: true, discount: '20' })], quantityPrice)![0])
      .toMatchObject({ qty: 10, unitPriceCentimes: 12000, listPriceCentimes: 15000, discountBp: 2000, priceRuleId: null, priceSource: 'manual' });
    expect(repLinesInput([repLine({ unitId: 'u2' })], proposals)![0]).toMatchObject({ unitId: 'u2' });
    expect(repLinesInput([repLine({ qty: '0' })], proposals)).toBeNull();
    expect(repLinesInput([repLine({ manualDiscount: true, discount: 'x' })], proposals)).toBeNull();
    expect(repLinesInput([repLine({ key: 'l2' })], proposals)).toBeNull();
  });

  it('states and who may edit; the same content keeps its replay key', () => {
    expect(repQuoteState({ status: 'draft', submittedAt: null })).toBe('draft');
    expect(repQuoteState({ status: 'draft', submittedAt: '2026-11-19T09:00:00Z' })).toBe('submitted');
    expect(repQuoteState({ status: 'accepted', submittedAt: 'x' })).toBe('confirmed');
    expect(repCanEdit({ status: 'draft', source: 'rep', submittedAt: null })).toBe(true);
    expect(repCanEdit({ status: 'draft', source: 'office', submittedAt: null })).toBe(false);
    expect(repCanEdit({ status: 'draft', source: 'rep', submittedAt: 'x' })).toBe(false);
    expect(contentKey('create', 'c', [])).toBe(contentKey('create', 'c', []));
    expect(contentKey('create', 'c', [])).not.toBe(contentKey('create', 'd', []));
    expect(scopeValue('')).toBeNull();
    expect(scopeValue('all')).toBe('all');
    expect(nextPosition([{ position: 3 }, { position: 1 }])).toBe(4);
    expect(nextPosition([])).toBe(1);
    expect(visitInput('c', null, '  ')).toEqual({ customerId: 'c', zoneId: null, visitNote: null });
  });

  it('a rep sees the Ventes app with Mes clients only; the office does not lose a thing', () => {
    const rep = new Set(REP);
    expect(visibleApps([VENTES], rep)).toHaveLength(1);
    expect(firstAction(VENTES, rep)).toBe('mes-clients');
    expect(visibleMenu(VENTES, rep).flatMap((n) => n.children ?? [n]).map((n) => n.id)).toEqual(['mes-clients']);
    expect(visibleApps([VENTES], new Set(['partners.view']))).toHaveLength(0);
    expect(firstAction(VENTES, new Set(OFFICE))).toBe('devis');
  });
});

describe('credit on screen (fixtures)', () => {
  it('V-46: the open quote over the limit shows the orange alert with the amounts; Confirmer still runs', async () => {
    const { user, calls } = renderAt(`/a/ventes/devis/${QUOTE}`, OFFICE);
    const alert = await screen.findByText(/a atteint sa limite de crédit de : 1 000,00/);
    expect(alert.closest('.o-credit-alert')).not.toBeNull();
    expect(screen.getByText(/Montant total dû \(y compris ce document\) : 17 840,00/)).toBeInTheDocument();
    expect(calls('customers.credit_check')[0]!.input).toMatchObject({ customerId: DEMO_CUSTOMERS[0]!.id, extraCentimes: 1_704_000, excludeOrderId: null });
    expect(screen.getByText('Karim Terrain')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Confirmer' }));
    await waitFor(() => expect(calls('quotes.confirm')).toHaveLength(1));
  });

  it('without payments.view: the sentence only, never an amount', async () => {
    renderAt(`/a/ventes/devis/${QUOTE}`, NO_MONEY, { owed: 120_000 });
    const alert = await screen.findByText(/a atteint sa limite de crédit ou a un retard de paiement/);
    expect(alert.closest('.o-credit-alert')!.textContent).not.toMatch(/\d/);
  });

  it('Comptabilité tab: the card and the limits; credit.manage saves with an event id', async () => {
    const { user, calls } = renderAt(`/a/ventes/clients/${DEMO_CUSTOMERS[0]!.id}`, OFFICE);
    await user.click(await screen.findByRole('tab', { name: 'Comptabilité' }));
    expect(await screen.findByTestId('credit-colour')).toHaveTextContent('Proche de la limite');
    const limit = screen.getByLabelText('Limite de crédit');
    expect(limit).toHaveValue('1000,00');
    await user.clear(limit);
    await user.type(limit, '1500');
    await user.click(within(screen.getByRole('tabpanel')).getByRole('button', { name: 'Enregistrer' }));
    await waitFor(() => expect(calls('customers.set_credit')).toHaveLength(1));
    expect(calls('customers.set_credit')[0]!.input).toMatchObject({ customerId: DEMO_CUSTOMERS[0]!.id, creditLimitCentimes: 150_000, maxOverdueDays: 60, clientEventId: expect.any(String) });
  });

  it('Comptabilité tab read-only without credit.manage', async () => {
    const { user } = renderAt(`/a/ventes/clients/${DEMO_CUSTOMERS[0]!.id}`, OFFICE.filter((c) => c !== 'credit.manage'));
    await user.click(await screen.findByRole('tab', { name: 'Comptabilité' }));
    expect(await screen.findByTestId('credit-limit')).toHaveTextContent('1 000,00');
    expect(screen.queryByLabelText('Limite de crédit')).toBeNull();
  });

  it('Ventes & Achats: Vendeur set with sales.manage, the zone and the visit note shown', async () => {
    const { user, calls } = renderAt(`/a/ventes/clients/${OTHER_CUSTOMER.id}`, OFFICE);
    await user.click(await screen.findByRole('tab', { name: 'Ventes et achats' }));
    const select = await screen.findByLabelText('Vendeur');
    await waitFor(() => expect(within(select).getByRole('option', { name: 'Karim Terrain' })).toBeInTheDocument());
    await user.selectOptions(select, REP_ID);
    await waitFor(() => expect(calls('customers.set_salesperson')[0]!.input).toEqual({ customerId: OTHER_CUSTOMER.id, userId: REP_ID }));
  });
});

describe('reps on screen (fixtures)', () => {
  it('Portée des vendeurs: the rep role gets "Tous les clients"', async () => {
    const { user, calls } = renderAt('/a/ventes/portee-vendeurs', OFFICE);
    const cell = await screen.findByRole('combobox', { name: 'Clients vus Vendeur terrain' });
    // 2026-12-18 info sweep: the sales-office rule stays written; what the setting does is behind the "i"
    expect(screen.getByText('Le bureau des ventes voit toujours tous les clients.')).toBeVisible();
    const what = screen.getByText(/Les clients qu'un vendeur voit sur son téléphone/);
    expect(what).not.toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Information : Portée des clients' }));
    expect(what).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Information : Portée des clients' }));
    await user.selectOptions(cell, 'all');
    await waitFor(() => expect(calls('rep_scopes.set')[0]!.input).toEqual({ roleId: REP_ROLE, userId: null, scope: 'all' }));
  });

  it('Zones and Alerte crédit: what zones are for and the orange colour are behind the "i"; the no-block rule stays written', async () => {
    // 2026-12-18 info sweep
    const zones = renderAt('/a/ventes/zones-livraison', OFFICE);
    await screen.findByRole('textbox', { name: 'Nouvelle zone' });
    const what = screen.getByText(/Les zones servent à classer les clients/);
    expect(what).not.toBeVisible();
    await zones.user.click(screen.getByRole('button', { name: 'Information : Tournées' }));
    expect(what).toBeVisible();
    cleanup();
    const credit = renderAt('/a/ventes/alerte-credit', OFFICE);
    await screen.findByRole('textbox', { name: 'Orange à partir de' });
    expect(screen.getByText('Au-delà de la limite, le devis affiche une alerte sans bloquer sa confirmation.')).toBeVisible();
    const orange = screen.getByText('À ce seuil, le client passe à l’orange.');
    expect(orange).not.toBeVisible();
    await credit.user.click(screen.getByRole('button', { name: "Information : Seuil d'alerte" }));
    expect(orange).toBeVisible();
  });

  it('Mes clients: the office changed the draft while the rep was typing (1608): the typed quantity stays until the rep chooses the latest version', async () => {
    const server = creditRepsServer();
    const line = { quoteLineId: crypto.randomUUID(), itemId: TABLE.id, unitId: DEMO_UNITS[0]!.id, qty: 1, vatRateBp: 2000, unitPriceCentimes: 12000,
      listPriceCentimes: 12000, discountBp: null, priceSource: 'manual' as const };
    server.quotes.push({ id: QUOTE, customerId: REP_CUSTOMERS[0]!.id, status: 'draft', source: 'rep', submittedAt: null, createdAt: '2026-11-19T09:00:00Z', lines: [line] });
    let at = 1;
    const revision = () => String(at).repeat(64);
    const entries = server.entries.map((e): FixtureEntry => {
      if (e.op.name === 'rep.quote_get') return { op: e.op, answer: (raw) => ({ status: 200, body: { data: { ...(e.answer(raw).body as { data: object }).data, revision: revision() } } }) };
      if (e.op.name === 'rep.quote_update') return { op: e.op, answer: (raw) => ((raw as { expectedRevision?: string }).expectedRevision === revision() ? e.answer(raw) : { status: 409, body: { code: 'draft_changed' } }) };
      return e;
    });
    const { user, calls } = renderAt(`/a/ventes/mes-clients?c=${REP_CUSTOMERS[0]!.id}&q=${QUOTE}`, REP, { credit: { ...server, entries } });
    const quantity = () => screen.getByRole('textbox', { name: `Quantité ${TABLE.name}` });
    await user.click(await screen.findByRole('button', { name: `Plus ${TABLE.name}` }));
    expect(quantity()).toHaveValue('2');
    // the office saves 9; the page reads again by itself (the phone comes back to the front)
    at = 2;
    server.quotes[0]!.lines = [{ ...line, quoteLineId: crypto.randomUUID(), qty: 9 }];
    const reads = calls('rep.quote_get').length;
    act(() => focusManager.setFocused(false));
    act(() => focusManager.setFocused(true));
    await act(() => new Promise((r) => setTimeout(r, 50)));
    await waitFor(() => expect(calls('rep.quote_get').length).toBeGreaterThan(reads));
    expect(quantity()).toHaveValue('2');

    const save = screen.getByRole('button', { name: 'Enregistrer le brouillon' });
    await waitFor(() => expect(save).toBeEnabled());
    await user.click(save);
    expect(await screen.findByText(/Ce brouillon a changé/)).toBeInTheDocument();
    expect(calls('rep.quote_update')).toHaveLength(1);
    expect(calls('rep.quote_update')[0]!.input).toMatchObject({ expectedRevision: '1'.repeat(64) });
    expect(quantity()).toHaveValue('2');
    expect(screen.getByRole('link', { name: 'Voir la dernière version' })).toHaveAttribute('target', '_blank');

    await user.click(screen.getByRole('button', { name: 'Abandonner ma saisie et recharger' }));
    await waitFor(() => expect(quantity()).toHaveValue('9'));
    expect(screen.queryByText(/Ce brouillon a changé/)).toBeNull();
    await user.click(screen.getByRole('button', { name: `Plus ${TABLE.name}` }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Enregistrer le brouillon' })).toBeEnabled());
    await user.click(screen.getByRole('button', { name: 'Enregistrer le brouillon' }));
    expect(await screen.findByText('Brouillon enregistré')).toBeInTheDocument();
    expect(calls('rep.quote_update')[1]!.input).toMatchObject({ expectedRevision: '2'.repeat(64), lines: [{ qty: 10 }] });
  }, 60_000);

  it('Mes clients: « Envoyer au bureau » says which version the rep read (1608); after a save whose answer was lost, the quote is read again first', async () => {
    const server = creditRepsServer();
    server.quotes.push({ id: QUOTE, customerId: REP_CUSTOMERS[0]!.id, status: 'draft', source: 'rep', submittedAt: null, createdAt: '2026-11-19T09:00:00Z', lines: [{ quoteLineId: crypto.randomUUID(), itemId: TABLE.id, unitId: DEMO_UNITS[0]!.id, qty: 1, vatRateBp: 2000, unitPriceCentimes: 12000,
      listPriceCentimes: 12000, discountBp: null, priceSource: 'manual' as const }] });
    let at = 1;
    let lost = 2;
    const revision = () => String(at).repeat(64);
    const events = new Set<string>();
    type Sent = { clientEventId: string; expectedRevision?: string };
    const entries = server.entries.map((e): FixtureEntry => {
      if (e.op.name === 'rep.quote_get') return { op: e.op, answer: (raw) => ({ status: 200, body: { data: { ...(e.answer(raw).body as { data: object }).data, revision: revision() } } }) };
      if (e.op.name !== 'rep.quote_update' && e.op.name !== 'rep.quote_submit') return e;
      return { op: e.op, answer: (raw) => {
        const sent = raw as Sent;
        if (!events.has(sent.clientEventId)) {
          if (sent.expectedRevision !== revision()) return { status: 409, body: { code: 'draft_changed' } };
          e.answer(raw);
          events.add(sent.clientEventId);
          at += 1;
        }
        if (e.op.name === 'rep.quote_update' && lost-- > 0) throw new Error('dropped');
        return { status: 200, body: { data: e.op.name === 'rep.quote_update' ? { id: QUOTE, revision: revision() } : { id: QUOTE } } };
      } };
    });
    const { user, calls } = renderAt(`/a/ventes/mes-clients?c=${REP_CUSTOMERS[0]!.id}&q=${QUOTE}`, REP, { credit: { ...server, entries } });
    await user.click(await screen.findByRole('button', { name: `Plus ${TABLE.name}` }));
    const save = screen.getByRole('button', { name: 'Enregistrer le brouillon' });
    await waitFor(() => expect(save).toBeEnabled());
    await user.click(save);
    await waitFor(() => expect(calls('rep.quote_update')).toHaveLength(2), { timeout: 5000 });
    await screen.findByRole('alert');
    await user.click(screen.getByRole('button', { name: `Plus ${TABLE.name}` }));
    const submit = screen.getByRole('button', { name: 'Envoyer au bureau' });
    await waitFor(() => expect(submit).toBeEnabled());
    await user.click(submit);
    await waitFor(() => expect(calls('rep.quote_submit')).toHaveLength(1), { timeout: 5000 });
    const saves = calls('rep.quote_update').map((c) => c.input as Sent & { lines: { qty: number }[] });
    // the same request again (its time of the phone included) says which revision it left; then the new one
    expect(saves.map((s) => s.lines[0]!.qty)).toEqual([2, 2, 2, 3]);
    expect(saves[2]).toEqual(saves[0]);
    expect(saves[3]!.expectedRevision).toBe('2'.repeat(64));
    expect(calls('rep.quote_submit')[0]!.input).toMatchObject({ quoteId: QUOTE, expectedRevision: '3'.repeat(64) });
    expect(screen.queryByText(/Ce brouillon a changé/)).toBeNull();
  }, 60_000);

  it('Mes clients: a quantity-only edit keeps the saved manual price on reopening', async () => {
    const { user, credit, calls } = renderAt('/a/ventes/mes-clients', REP);
    const quoteLineId = crypto.randomUUID();
    const unitId = DEMO_UNITS[0]!.id;
    const customerId = REP_CUSTOMERS[0]!.id;
    credit.quotes.push({
      id: QUOTE, customerId, status: 'draft', source: 'rep', submittedAt: null, createdAt: '2026-11-19T09:00:00Z',
      lines: [{ quoteLineId, itemId: TABLE.id, unitId, qty: 1, vatRateBp: 2000, unitPriceCentimes: 12000,
        listPriceCentimes: 12000, discountBp: null, priceSource: 'manual' }],
    });
    await user.click(await screen.findByRole('button', { name: REP_CUSTOMERS[0]!.name }));
    const openDraft = async () => user.click(await screen.findByRole('button', { name: /Brouillon/ }));
    await openDraft();
    expect(await screen.findByTestId('rep-price')).toHaveTextContent('120,00');
    await user.click(screen.getByRole('button', { name: `Plus ${TABLE.name}` }));
    const save = screen.getByRole('button', { name: 'Enregistrer le brouillon' });
    await waitFor(() => expect(save).toBeEnabled());
    await user.click(save);
    expect(await screen.findByText('Brouillon enregistré')).toBeInTheDocument();
    const updated = calls('rep.quote_update')[0]!.input as { quoteId: string; lines: object[] };
    expect(updated.quoteId).toBe(QUOTE);
    expect(updated.lines).toEqual([{ quoteLineId, itemId: TABLE.id, description: TABLE.name, unitId, qty: 2, vatRateBp: 2000 }]);
    await user.click(screen.getByRole('button', { name: 'Retour au client' }));
    await openDraft();
    expect(await screen.findByTestId('rep-price')).toHaveTextContent('120,00');
    expect(screen.getByRole('textbox', { name: `Quantité ${TABLE.name}` })).toHaveValue('2');
    expect(credit.quotes[0]!.lines[0]).toMatchObject({ quoteLineId, qty: 2, discountBp: null, priceSource: 'manual', unitPriceCentimes: 12000 });
  });

  it('Mes clients: a quantity changed and its price not read yet: neither save nor send can be pressed', async () => {
    const { user, transport } = renderAt('/a/ventes/mes-clients', REP);
    await user.click(await screen.findByRole('button', { name: REP_CUSTOMERS[0]!.name }));
    await user.click(await screen.findByRole('button', { name: 'Nouvelle commande' }));
    await user.type(await screen.findByRole('searchbox', { name: 'Rechercher un produit' }), 'Table');
    await user.click(await screen.findByRole('button', { name: `${TABLE.name} · ${TABLE.code}` }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Enregistrer le brouillon' })).toBeEnabled());
    const post = transport.post.bind(transport);
    transport.post = (...args) => (args[0].endsWith('/prices.for_line') ? new Promise(() => {}) : post(...args));
    const qty = screen.getByRole('textbox', { name: `Quantité ${TABLE.name}` });
    await user.clear(qty);
    await user.type(qty, '10');
    expect(screen.getByRole('button', { name: 'Enregistrer le brouillon' })).toBeDisabled();
    expect(screen.getByRole('button', { name: /Envoyer/ })).toBeDisabled();
  });

  it.each([',', '.'])('Mes clients: preserves typed %s decimals, refuses 7%% on Save and saves 2.5%% at 97.50 DH', async (separator) => {
    const { user, calls } = renderAt('/a/ventes/mes-clients', REP, { ownLimitBp: 500 });
    await user.click(await screen.findByRole('button', { name: REP_CUSTOMERS[0]!.name }));
    await user.click(await screen.findByRole('button', { name: 'Nouvelle commande' }));
    await user.type(await screen.findByRole('searchbox', { name: 'Rechercher un produit' }), 'Table');
    await user.click(await screen.findByRole('button', { name: `${TABLE.name} · ${TABLE.code}` }));
    await waitFor(() => expect(screen.getByTestId('rep-price')).toHaveTextContent('100,00'));
    const discount = screen.getByRole('textbox', { name: `Rem. % ${TABLE.name}` });
    const save = screen.getByRole('button', { name: 'Enregistrer le brouillon' });
    await user.type(discount, '-');
    expect(discount).toHaveValue('-');
    await user.click(save);
    expect(await screen.findByRole('alert')).toHaveTextContent(/Saisissez une remise/);
    expect(calls('rep.quote_create')).toHaveLength(0);
    await user.clear(discount);
    expect(discount).toHaveValue('');
    await user.type(discount, '7');
    expect(screen.queryByRole('alert')).toBeNull();
    await user.click(save);
    expect(await screen.findByRole('alert')).toHaveTextContent(/maximum 5,00 % sous le prix proposé/);
    expect(calls('rep.quote_create')).toHaveLength(0);
    await user.clear(discount);
    await user.type(discount, '2' + separator);
    expect(discount).toHaveValue('2' + separator);
    expect(discount).toBeEnabled();
    await user.type(discount, '5');
    expect(discount).toHaveValue('2' + separator + '5');
    expect(screen.getByTestId('rep-price')).toHaveTextContent('97,50');
    await user.click(save);
    await waitFor(() => expect(calls('rep.quote_create')).toHaveLength(1));
    expect(calls('rep.quote_create')[0]!.input).toMatchObject({
      lines: [{ itemId: TABLE.id, qty: 1, listPriceCentimes: 10000, discountBp: 250, unitPriceCentimes: 9750 }],
    });
    expect(await screen.findByText('Brouillon enregistré')).toBeInTheDocument();
  });

  it.each([
    { limit: 500, percentage: '2,5', submit: false },
    { limit: 10000, percentage: '2.5', submit: true },
  ])('Mes clients: keeps $percentage% when switching to a carton with allowance $limit bp', async ({ limit, percentage, submit }) => {
    const { user, calls, ws } = renderAt('/a/ventes/mes-clients', REP, { ownLimitBp: limit });
    // At catalogue prices this item is 100 DH per piece, 1000 DH per carton.
    ws.rules.clear();
    await user.click(await screen.findByRole('button', { name: REP_CUSTOMERS[0]!.name }));
    await user.click(await screen.findByRole('button', { name: 'Nouvelle commande' }));
    await user.type(await screen.findByRole('searchbox', { name: 'Rechercher un produit' }), 'Table');
    await user.click(await screen.findByRole('button', { name: `${TABLE.name} · ${TABLE.code}` }));
    await waitFor(() => expect(screen.getByTestId('rep-price')).toHaveTextContent('100,00'));
    const discount = screen.getByRole('textbox', { name: `Rem. % ${TABLE.name}` });
    await user.type(discount, percentage);
    expect(screen.getByTestId('rep-price')).toHaveTextContent('97,50');
    await user.selectOptions(screen.getByRole('combobox', { name: `Unité ${TABLE.name}` }), CARTON.id);
    await waitFor(() => expect(screen.getByTestId('rep-price')).toHaveTextContent('975,00'));
    expect(discount).toHaveValue(percentage);
    const save = screen.getByRole('button', { name: submit ? 'Envoyer au bureau' : 'Enregistrer le brouillon' });
    if (limit === 500) {
      await user.clear(discount);
      await user.type(discount, '7');
      await user.click(save);
      expect(await screen.findByRole('alert')).toHaveTextContent(/maximum 5,00 % sous le prix proposé/);
      expect(calls('rep.quote_create')).toHaveLength(0);
      await user.clear(discount);
      await user.type(discount, percentage);
    }
    await user.click(save);
    expect(await screen.findByText(submit ? /Envoyé au bureau/ : 'Brouillon enregistré')).toBeInTheDocument();
    expect(calls('rep.quote_create')[0]!.input).toMatchObject({
      lines: [{ itemId: TABLE.id, unitId: CARTON.id, qty: 1, listPriceCentimes: 100000, discountBp: 250, unitPriceCentimes: 97500, priceSource: 'manual' }],
    });
    expect(calls('rep.quote_submit')).toHaveLength(submit ? 1 : 0);
  });

  it('Mes clients: a double click on Envoyer au bureau creates and submits exactly one quote', async () => {
    const { user, calls, credit, router } = renderAt('/a/ventes/mes-clients', REP);
    await user.click(await screen.findByRole('button', { name: REP_CUSTOMERS[0]!.name }));
    await user.click(await screen.findByRole('button', { name: 'Nouvelle commande' }));
    await user.click(await screen.findByRole('button', { name: `${TABLE.name} · ${TABLE.code}` }));
    await waitFor(() => expect(screen.getByTestId('rep-price')).toHaveTextContent('100,00'));

    await user.dblClick(screen.getByRole('button', { name: 'Envoyer au bureau' }));
    expect(await screen.findByText('Envoyé au bureau', { exact: true })).toBeInTheDocument();
    expect(credit.quotes).toHaveLength(1);
    const quote = credit.quotes[0]!;
    expect(quote.submittedAt).not.toBeNull();
    expect(calls('rep.quote_create')).toHaveLength(1);
    expect(calls('rep.quote_submit')).toHaveLength(1);
    expect(calls('rep.quote_submit')[0]!.input).toMatchObject({ quoteId: quote.id });
    expect(new URLSearchParams(router.state.location.search).get('q')).toBe(quote.id);
  });

  it.each(['before', 'after'])('Mes clients: retry after a 503 %s the server commits reuses the same quote and submit event', async (when) => {
    const credit = creditRepsServer();
    const submit = credit.entries.find((entry) => entry.op === repQuoteSubmit)!;
    const { user, calls, router } = renderAt(`/a/ventes/mes-clients?c=${REP_CUSTOMERS[0]!.id}&q=new`, REP, {
      credit,
      first: [{
        op: repQuoteSubmit,
        answer: (input) => {
          if (when === 'after') submit.answer(input);
          return { status: 503, body: { code: 'unavailable' } };
        },
      }],
    });
    await user.click(await screen.findByRole('button', { name: `${TABLE.name} · ${TABLE.code}` }));
    await waitFor(() => expect(screen.getByTestId('rep-price')).toHaveTextContent('100,00'));
    const send = screen.getByRole('button', { name: 'Envoyer au bureau' });
    await user.click(send);
    expect(await screen.findByRole('alert')).toBeVisible();
    expect(send).toBeEnabled();
    expect(credit.quotes).toHaveLength(1);
    const quote = credit.quotes[0]!;
    expect(quote.submittedAt !== null).toBe(when === 'after');
    const original = calls('rep.quote_submit')[0]!.input as { clientEventId: string };
    expect(original.clientEventId).toBeTruthy();

    await user.click(send);
    expect(await screen.findByText('Envoyé au bureau', { exact: true })).toBeInTheDocument();
    expect(credit.quotes).toHaveLength(1);
    expect(quote.submittedAt).not.toBeNull();
    expect(calls('rep.quote_create')).toHaveLength(1);
    expect(calls('rep.quote_update')).toHaveLength(0);
    expect(calls('rep.quote_submit').map((call) => call.input)).toMatchObject([
      { quoteId: quote.id, clientEventId: original.clientEventId },
      { quoteId: quote.id, clientEventId: original.clientEventId },
    ]);
    expect(new URLSearchParams(router.state.location.search).get('q')).toBe(quote.id);
  });

  it('Mes clients: editing after an unsuccessful send updates the created draft instead of making another', async () => {
    const { user, calls, credit } = renderAt(`/a/ventes/mes-clients?c=${REP_CUSTOMERS[0]!.id}&q=new`, REP, {
      first: [failure(repQuoteSubmit, 503, 'unavailable')],
    });
    await user.click(await screen.findByRole('button', { name: `${TABLE.name} · ${TABLE.code}` }));
    await waitFor(() => expect(screen.getByTestId('rep-price')).toHaveTextContent('100,00'));
    await user.click(screen.getByRole('button', { name: 'Envoyer au bureau' }));
    expect(await screen.findByRole('alert')).toBeVisible();
    const id = credit.quotes[0]!.id;
    await user.click(screen.getByRole('button', { name: `Plus ${TABLE.name}` }));
    const retry = screen.getByRole('button', { name: 'Envoyer au bureau' });
    await waitFor(() => expect(retry).toBeEnabled());
    await user.click(retry);
    expect(await screen.findByText('Envoyé au bureau', { exact: true })).toBeInTheDocument();
    expect(calls('rep.quote_create')).toHaveLength(1);
    expect(calls('rep.quote_update').map((c) => c.input)).toMatchObject([{ quoteId: id, lines: [{ qty: 2 }] }]);
    expect(credit.quotes).toHaveLength(1);
    expect(credit.quotes[0]!.submittedAt).not.toBeNull();
    expect(credit.quotes[0]!.lines[0]!.qty).toBe(2);
  });

  it('Mes clients: refusing creation keeps the lines and reopens the same draft for retry', async () => {
    const { user, calls, credit } = renderAt(`/a/ventes/mes-clients?c=${REP_CUSTOMERS[0]!.id}&q=new`, REP, {
      first: [failure(repQuoteCreate, 409, 'empty_document')],
    });
    await user.click(await screen.findByRole('button', { name: `${TABLE.name} · ${TABLE.code}` }));
    await waitFor(() => expect(screen.getByTestId('rep-price')).toHaveTextContent('100,00'));
    const send = screen.getByRole('button', { name: 'Envoyer au bureau' });
    await user.click(send);
    expect(await screen.findByRole('alert')).toHaveTextContent('Ajoutez au moins un produit.');
    expect(send).toBeEnabled();
    expect(screen.getByTestId('rep-line')).toHaveTextContent(TABLE.name);
    expect(credit.quotes).toHaveLength(0);
    expect(calls('rep.quote_submit')).toHaveLength(0);

    await user.click(send);
    expect(await screen.findByText('Envoyé au bureau', { exact: true })).toBeInTheDocument();
    expect(credit.quotes).toHaveLength(1);
    expect(calls('rep.quote_create')).toHaveLength(2);
    expect(calls('rep.quote_submit')).toHaveLength(1);
  });

  it('Mes clients: own customers only; a new order with + and Envoyer au bureau (create then submit)', async () => {
    const { user, calls, credit } = renderAt('/a/ventes/mes-clients', REP);
    expect(await screen.findByRole('button', { name: REP_CUSTOMERS[0]!.name })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: REP_CUSTOMERS[1]!.name })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: OTHER_CUSTOMER.name })).toBeNull();
    // never an exposure amount: the open balance only
    expect(screen.getAllByText(/Montant dû/).length).toBe(2);
    await user.click(screen.getByRole('button', { name: REP_CUSTOMERS[0]!.name }));
    await user.click(await screen.findByRole('button', { name: 'Nouvelle commande' }));
    await user.type(await screen.findByRole('searchbox', { name: 'Rechercher un produit' }), 'Table');
    await user.click(await screen.findByRole('button', { name: `${TABLE.name} · ${TABLE.code}` }));
    await user.click(screen.getByRole('button', { name: `Plus ${TABLE.name}` }));
    expect(screen.getByRole('textbox', { name: `Quantité ${TABLE.name}` })).toHaveValue('2');
    await waitFor(() => expect(screen.getByTestId('rep-price')).toHaveTextContent('100,00'));
    await user.click(screen.getByRole('button', { name: 'Envoyer au bureau' }));
    expect(await screen.findByText(/Envoyé au bureau : il le confirmera/)).toBeInTheDocument();
    expect(calls('rep.quote_create')[0]!.input).toMatchObject({ customerId: REP_CUSTOMERS[0]!.id, lines: [{ itemId: TABLE.id, qty: 2, unitPriceCentimes: 10_000 }] });
    expect(calls('rep.quote_submit')).toHaveLength(1);
    expect(credit.quotes[0]!.submittedAt).not.toBeNull();
    // The reopened rep quote prices its lines in the stored VAT mode.
    await waitFor(() => expect(calls('prices.for_line').some(c => (c.input as { pricesIncludeVat?: boolean }).pricesIncludeVat === false)).toBe(true));
    // the office ops are never called by the rep's screen
    expect(calls('customers.list')).toHaveLength(0);
    expect(calls('customers.exposure')).toHaveLength(0);
  });
});
