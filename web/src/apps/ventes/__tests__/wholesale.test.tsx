// GW1 + GW2: pure line pricing (server rounding, proposal kept vs typed price, Remise on all lines),
// packaging helpers (unit picker, packaging cells), and the screens on the wholesale fixtures: a scanned code
// fills a quote line (item + carton), prices.for_line fills Prix unitaire + Rem.% (I-100), a price under the
// limit is refused in French with the maximum, the price list rules tab, the customer's prices, the
// discount limits screen (own row read-only).
import { itemsList, mePermissions, quotesCreate, quotesUpdate } from '@erp/contract';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { describe, expect, it } from 'vitest';
import { createClient } from '../../../api/client';
import { createQueryClient } from '../../../api/query';
import { fixture, fixtureTransport, type Transport } from '../../../api/transport';
import { SessionGate } from '../../../auth/SessionGate';
import '../../../i18n';
import { appRoutes } from '../../../router';
import { ShellConfigProvider, type ViewRenderers } from '../../../shell/context';
import { FormView } from '../../../views/form/FormView';
import { ListView } from '../../../views/list/ListView';
import { chatterServer } from '../../chatter-fixtures';
import { DEMO_CUSTOMERS, DEMO_UNITS, demoQuote, salesServer } from '../fixtures';
import { DEVIS_FORM } from '../devis.form';
import { productsServer } from '../produits.fixtures';
import { CARTON, LIST_ID, RULE_ID, TABLE, TABLE_CARTON_CODE, TABLE_UNIT_CODE, wholesaleServer } from '../wholesale/fixtures';
import { packagingCells, unitOptionsFor, factorText, type ItemPackaging } from '../wholesale/packaging';
import { applyProposal, discountAllLines, documentTotalsOf, lineAmountOf, lineMoney, linesToPrice, liveLineAmounts, liveQuoteTotals, netOf, parsePercentBp, percentInput, pricingKey, underProposal, type PricedLine, type Proposal } from '../wholesale/pricing';
import { priceListInput, priceListsPage, validityText } from '../wholesale/pricelists';
import { ruleInput, ruleProblem, emptyRule } from '../wholesale/PriceRulesPanel';
import { overLimitText, OverLimitFailure } from '../wholesale/lines';
import { ApiFailure } from '../../../api/errors';

const VIEWS: ViewRenderers = {
  list: (p) => <ListView {...p} />,
  form: (p) => (p.action.form && p.recordId ? <FormView def={p.action.form} recordId={p.recordId} /> : null),
};

const SELLER = ['sales.view', 'sales.manage', 'sale_prices.view', 'partners.view', 'catalog.edit'];
const ADMIN = [...SELLER, 'pricelists.manage'];

function renderAt(path: string, permissions = SELLER, ownLimitBp?: number, seed: ReturnType<typeof demoQuote>[] = [], companyPricesIncludeVat = false) {
  const sales = salesServer(seed);
  const create = sales.entries.find((e) => e.op === quotesCreate)!;
  const update = sales.entries.find((e) => e.op === quotesUpdate)!;
  const ws = wholesaleServer({ create, update }, { ownLimitBp, companyPricesIncludeVat });
  const transport = fixtureTransport([fixture(mePermissions, permissions), ...ws.entries, ...sales.entries.filter((e) => e.op !== itemsList && !ws.entries.some((w) => w.op === e.op)), ...productsServer().entries, ...chatterServer().entries], {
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
  return { router, user: userEvent.setup(), ws, sales, transport, calls: (name: string) => transport.calls.filter((c) => c.name === name) };
}

const line = (patch: Partial<PricedLine> = {}): PricedLine => ({ item: { value: 'i1' }, qty: '3', unitId: 'u2', price: '', discount: '', priceRuleId: null, pricedKey: null, priceSource: 'catalog', needsListPrice: false, proposal: null, ...patch });

function delayPriceResponse(transport: Transport) {
  let release!: () => void;
  let requested!: (body: unknown) => void;
  const pending = new Promise<void>((resolve) => { release = resolve; });
  const proposal = new Promise<unknown>((resolve) => { requested = resolve; });
  const post = transport.post.bind(transport);
  transport.post = async (...args) => {
    const answer = await post(...args);
    if (args[0].endsWith('/prices.for_line')) {
      requested(answer.body);
      await pending;
    }
    return answer;
  };
  return { proposal, release };
}

const proposal = (patch: Partial<Proposal> = {}): Proposal => ({
  itemId: 'i1',
  unitId: 'u2',
  qty: '3.000',
  priceCentimes: 90000,
  listPriceCentimes: 100000,
  discountBp: 1000,
  source: 'rule',
  priceRuleId: 'r1',
  priceListId: 'l1',
  vatRateBp: 2000,
  vatModeSkipped: false,
  ...patch,
});

describe('pricing (pure)', () => {
  it('netOf rounds half away from zero, exactly, as the database (round(list x (10000 - d) / 10000))', () => {
    expect(netOf(100000, 1000)).toBe(90000);
    expect(netOf(105, 5000)).toBe(53); // 52.5 -> 53
    expect(netOf(101, 5000)).toBe(51); // 50.5 -> 51
    expect(netOf(999, 333)).toBe(966); // 965.733 -> 966
    expect(netOf(1_000_000_000_000, 1)).toBe(999_900_000_000);
    expect(netOf(1234, null)).toBe(1234);
    expect(netOf(1234, 10000)).toBe(0);
  });

  // The same table of cases as db/test/line-discount-total.test.ts (0716 app._line_amounts), amounts before VAT.
  it("GA-09 lineAmountOf: the database's one rule (a Rem.% line rounded once on qty x list x (1 - r))", () => {
    expect(lineAmountOf(4, 395, 420, 600)).toBe(1579); // 15,79 (not 4 x 3,95 = 15,80)
    expect(lineAmountOf(4, 790, 840, 600)).toBe(3158); // 31,58
    expect(lineAmountOf(1000, 395, 420, 600)).toBe(394800); // 3 948,00
    expect(lineAmountOf('2.000', 395, 420, 600)).toBe(790); // 7,896 -> 7,90 (a delivery of 2 of 4)
    expect(lineAmountOf(3, 420, 420, 0)).toBe(1260); // 0 %: qty x unit price
    expect(lineAmountOf(3, 0, 420, 10000)).toBe(0); // 100 %
    // without a discount: round(qty x unit price), half away from zero
    expect(lineAmountOf(4, 395)).toBe(1580);
    expect(lineAmountOf('2.5', 1999)).toBe(4998); // 4997,5 -> 4998
    expect(lineAmountOf('0.333', 12345)).toBe(4111); // 4110,885
    expect(lineAmountOf('7.125', 99)).toBe(705); // 705,375
    expect(lineAmountOf(12, 100000)).toBe(1200000);
    expect(lineAmountOf(4, 395, null, 600)).toBe(1580); // no list price: plain price
    expect(lineAmountOf(1, 1_000_000_000_000, 1_000_000_000_000, 1)).toBe(999_900_000_000);
  });

  it("W3-A4 documentTotalsOf: VAT rounded once per rate (matches app._doc_vat_allocate)", () => {
    // 3 lines of 10,02 HT at 20 % -> 6,01 VAT (not 6,00), allocated [201, 200, 200]
    const three1002 = documentTotalsOf([
      { amountCentimes: 1002, vatRateBp: 2000 },
      { amountCentimes: 1002, vatRateBp: 2000 },
      { amountCentimes: 1002, vatRateBp: 2000 },
    ]);
    expect([three1002.htCentimes, three1002.vatCentimes, three1002.ttcCentimes]).toEqual([3006, 601, 3607]);
    expect(three1002.lines.map((l) => l.vatCentimes)).toEqual([201, 200, 200]);

    // 3 lines of 0,33 HT at 20 % -> base 99, VAT 20, lines [6, 7, 7], TTC 119
    const three33 = documentTotalsOf([
      { amountCentimes: 33, vatRateBp: 2000 },
      { amountCentimes: 33, vatRateBp: 2000 },
      { amountCentimes: 33, vatRateBp: 2000 },
    ]);
    expect([three33.htCentimes, three33.vatCentimes, three33.ttcCentimes]).toEqual([99, 20, 119]);
    expect(three33.lines.map((l) => l.vatCentimes)).toEqual([6, 7, 7]);

    // Mixed rates (20 %, 10 %, 0 %)
    const mixed = documentTotalsOf([
      { amountCentimes: 1002, vatRateBp: 2000 },
      { amountCentimes: 1002, vatRateBp: 2000 },
      { amountCentimes: 1002, vatRateBp: 2000 },
      { amountCentimes: 105, vatRateBp: 1000 },
      { amountCentimes: 105, vatRateBp: 1000 },
      { amountCentimes: 105, vatRateBp: 1000 },
      { amountCentimes: 500, vatRateBp: 0 },
    ]);
    expect(mixed.byRate).toEqual([
      { vatRateBp: 0, htCentimes: 500, vatCentimes: 0, ttcCentimes: 500 },
      { vatRateBp: 1000, htCentimes: 315, vatCentimes: 32, ttcCentimes: 347 },
      { vatRateBp: 2000, htCentimes: 3006, vatCentimes: 601, ttcCentimes: 3607 },
    ]);

    // TTC mode S = 0,09 (3 x 0,03 TTC at 20 %): line TTC unchanged, VAT = 2, HT = 7
    const ttc9 = documentTotalsOf([
      { amountCentimes: 3, vatRateBp: 2000 },
      { amountCentimes: 3, vatRateBp: 2000 },
      { amountCentimes: 3, vatRateBp: 2000 },
    ], true);
    expect([ttc9.htCentimes, ttc9.vatCentimes, ttc9.ttcCentimes]).toEqual([7, 2, 9]);
    expect(ttc9.lines).toEqual([
      { htCentimes: 3, vatCentimes: 0, ttcCentimes: 3 },
      { htCentimes: 2, vatCentimes: 1, ttcCentimes: 3 },
      { htCentimes: 2, vatCentimes: 1, ttcCentimes: 3 },
    ]);

    // 200 lines of 10,02 HT at 20 % -> VAT 40080, first 80 lines 201, rest 200
    const twoHundred = documentTotalsOf(Array.from({ length: 200 }, () => ({ amountCentimes: 1002, vatRateBp: 2000 })));
    expect([twoHundred.htCentimes, twoHundred.vatCentimes, twoHundred.ttcCentimes]).toEqual([200400, 40080, 240480]);
    expect(twoHundred.lines.slice(0, 80).every((l) => l.vatCentimes === 201)).toBe(true);
    expect(twoHundred.lines.slice(80).every((l) => l.vatCentimes === 200)).toBe(true);
  });

  it('percent: typed -> bp and back; > 100 % or 3 decimals is invalid', () => {
    expect(parsePercentBp('10')).toBe(1000);
    expect(parsePercentBp('12,5')).toBe(1250);
    expect(parsePercentBp(' 7.25 % ')).toBe(725);
    expect(parsePercentBp('')).toBeNull();
    expect(parsePercentBp('101')).toBe('invalid');
    expect(parsePercentBp('1,234')).toBe('invalid');
    expect(parsePercentBp('-5')).toBe('invalid');
    expect(percentInput(1250)).toBe('12,5');
    expect(percentInput(1000)).toBe('10');
    expect(percentInput(null)).toBe('');
  });

  it('a line is priced when (customer, item, unit, qty) changed; never without an item or a quantity', () => {
    const l = line();
    const key = pricingKey('c1', l)!;
    expect(linesToPrice('c1', [l, line({ item: null }), line({ qty: '0' }), line({ pricedKey: key })])).toEqual([0]);
    expect(linesToPrice('c2', [line({ pricedKey: key })])).toEqual([0]);
  });

  it('the proposal fills list price, Rem.% and rule; the net sent uses the server rounding', () => {
    const l = line();
    const out = applyProposal(l, pricingKey('c1', l)!, proposal());
    expect(out).toMatchObject({ price: '1000,00', discount: '10', priceRuleId: 'r1', priceSource: 'rule', proposal: { netCentimes: 90000 } });
    expect(lineMoney(out)).toEqual({ net: 90000, listPriceCentimes: 100000, discountBp: 1000, priceRuleId: 'r1' });
  });

  it('an automatic rule follows the next customer proposal, even when the old line had a discount', () => {
    const previous = applyProposal(line(), pricingKey('c1', line())!, proposal());
    const next = applyProposal(previous, pricingKey('c2', previous)!, proposal({
      priceCentimes: 12000, listPriceCentimes: 12000, discountBp: null, source: 'customer', priceRuleId: null,
    }));
    expect(next).toMatchObject({ priceSource: 'catalog', price: '120,00', discount: '', priceRuleId: null });
  });

  it('opens a legacy line with no price source as catalog, even if the old line has a rule id', () => {
    const quote = demoQuote('draft');
    const { priceSource: _source, ...legacy } = quote.lines[0]!;
    const draft = DEVIS_FORM.toDraft({ ...quote, lines: [{ ...legacy, priceRuleId: RULE_ID }] });
    expect(draft.lines[0]!.priceSource).toBe('catalog');
  });

  it('a typed price survives a new customer or quantity and stays independent of the rule', () => {
    const l = line({ price: '850,00', priceSource: 'manual', pricedKey: pricingKey('c1', line()) });
    const sameLine = applyProposal(l, pricingKey('c2', l)!, proposal());
    expect(sameLine.price).toBe('850,00');
    expect(sameLine.proposal?.netCentimes).toBe(90000);
    expect(underProposal(sameLine)).toBe('under');
    const otherQty = { ...l, qty: '5' };
    expect(applyProposal(otherQty, pricingKey('c2', otherQty)!, proposal())).toMatchObject({ price: '850,00', discount: '', priceRuleId: null });
  });

  it('a discount entered first uses the proposed list price, while a manually cleared price stays empty', () => {
    const l = line({ discount: '20', priceSource: 'manual', needsListPrice: true });
    const key = pricingKey('c1', l)!;
    expect(applyProposal(l, key, proposal())).toMatchObject({ price: '1000,00', discount: '20', priceRuleId: null });
    expect(applyProposal({ ...l, needsListPrice: false }, key, proposal())).toMatchObject({ price: '', discount: '20', priceRuleId: null });
  });

  it('a line without unit takes the unit the server priced in, and is not asked again', () => {
    const l = line({ unitId: null });
    const out = applyProposal(l, pricingKey('c1', l)!, proposal({ unitId: 'base' }));
    expect(out.unitId).toBe('base');
    expect(linesToPrice('c1', [out])).toEqual([]);
  });

  it('no proposal: the person types the price; the VAT-mode skip is a mark', () => {
    const l = line({ price: '12,00', priceSource: 'manual' });
    const unavailable = proposal({ priceCentimes: null, listPriceCentimes: null, discountBp: null, source: null, priceRuleId: null, vatModeSkipped: true });
    const key = pricingKey('c1', l)!;
    const out = applyProposal(l, key, unavailable);
    expect(out.price).toBe('12,00');
    expect(underProposal(out)).toBe('vatSkipped');
    expect(applyProposal({ ...l, priceSource: 'catalog' }, key, unavailable)).toMatchObject({ price: '', discount: '', priceRuleId: null });
  });

  it('Remise on all lines puts the % on every line with a price', () => {
    const out = discountAllLines([line({ price: '100,00' }), line({ price: '' })], 500);
    expect(out.map((l) => l.discount)).toEqual(['5', '']);
    expect(lineMoney(out[0]!)?.net).toBe(9500);
  });

  it('over the limit: the French sentence says the maximum when it is known', () => {
    expect(overLimitText(new OverLimitFailure(500))).toContain('5,00 %');
    expect(overLimitText(new ApiFailure(400, 'discount_over_limit'))).toMatch(/Remise refusée/);
    expect(overLimitText(new ApiFailure(409, 'invalid_event'))).toBeNull();
  });

  it('GA-13 liveLineAmounts & liveQuoteTotals: matches server HT/TTC and GA-09 Rem.% rounding before saving', () => {
    const priced = (patch: Partial<PricedLine> & { vatRateBp: string | null }) => ({ ...line(patch), vatRateBp: patch.vatRateBp });
    // HT line with Rem.%: 4 x 4,20 - 6% = 15,79 HT, 20% VAT = 3,16, TTC = 18,95
    expect(liveLineAmounts(priced({ qty: '4', price: '4,20', discount: '6', vatRateBp: '2000' }), false)).toEqual({ ht: 1579, vat: 316, ttc: 1895 });
    // TTC line: 2 x 81,00 TTC at 10% = 162,00 TTC -> HT = round(16200 * 10000 / 11000) = 14727, VAT = 1473
    expect(liveLineAmounts(priced({ qty: '2', price: '81,00', discount: '', vatRateBp: '1000' }), true)).toEqual({ ht: 14727, vat: 1473, ttc: 16200 });
    // Missing price -> null; totals sum only priced lines
    const blank = priced({ qty: '1', price: '', discount: '', vatRateBp: '2000' });
    expect(liveLineAmounts(blank, false)).toBeNull();
    expect(liveQuoteTotals([blank], false)).toBeNull();
    const a = priced({ qty: '4', price: '4,20', discount: '6', vatRateBp: '2000' });
    const b = priced({ qty: '2', price: '50,00', discount: '', vatRateBp: '1000' });
    expect(liveQuoteTotals([a, b, blank], false)).toEqual({ ht: 11579, vat: 1316, ttc: 12895 });
    // W3-A4: same rate -> VAT rounded once per rate (3 x 10,5 c = 31,5 -> 32), not per line (3 x 11 = 33)
    const c = priced({ qty: '1', price: '1,05', discount: '', vatRateBp: '1000' });
    expect(liveQuoteTotals([c, c, c], false)).toEqual({ ht: 315, vat: 32, ttc: 347 });
  });
});

describe('packaging (pure)', () => {
  const pack: ItemPackaging = {
    itemId: 'i1',
    baseUnitId: 'u1',
    baseUnitCode: 'Unité',
    weightGrams: null,
    barcodes: [],
    packagings: [
      { unitId: 'u2', unitCode: 'Carton', factorToBase: '10.000000', label: 'Carton de 10', forSale: true, forPurchase: false },
      { unitId: 'u3', unitCode: 'Palette', factorToBase: '480.000000', label: null, forSale: false, forPurchase: true },
    ],
  };
  it('the unit picker offers the base unit and the packagings marked for the use (I-99 / I-101)', () => {
    expect(unitOptionsFor(pack, 'sale').map((o) => o.label)).toEqual(['Unité', 'Carton de 10 (10 Unités)']);
    expect(unitOptionsFor(pack, 'purchase').map((o) => o.value)).toEqual(['u1', 'u3']);
    // the line's own unit stays offered
    expect(unitOptionsFor(pack, 'sale', 'u3').map((o) => o.value)).toEqual(['u1', 'u2', 'u3']);
    expect(factorText('0.016667')).toBe('0,016667');
  });
  it('Qté de conditionnements / Conditionnement only when the line unit is a packaging (I-104)', () => {
    expect(packagingCells(pack, 'u2', '3')).toEqual({ qty: '3', name: 'Carton de 10' });
    expect(packagingCells(pack, 'u1', '3')).toEqual({ qty: '', name: '' });
    expect(packagingCells(null, 'u2', '3')).toEqual({ qty: '', name: '' });
  });
});

describe('price lists (pure)', () => {
  it('list page: live lists unless Archivé; the default first', () => {
    const rows = [
      { id: 'a', name: 'B', active: true, isDefault: false, pricesIncludeVat: false, validFrom: null, validTo: null, ruleCount: 0 },
      { id: 'b', name: 'Z', active: true, isDefault: true, pricesIncludeVat: false, validFrom: null, validTo: null, ruleCount: 0 },
      { id: 'c', name: 'A', active: false, isDefault: false, pricesIncludeVat: false, validFrom: null, validTo: null, ruleCount: 0 },
    ];
    const q = { filters: [], groupBy: null, search: null, sort: { field: 'name', dir: 'asc' as const }, offset: 0, limit: 80 };
    expect(priceListsPage(rows, q).rows.map((r) => r.id)).toEqual(['b', 'a']);
    expect(priceListsPage(rows, { ...q, filters: ['archived'] }).rows.map((r) => r.id)).toEqual(['c']);
  });
  it('save input: changed keys only; validity text', () => {
    const rec = { id: 'l', name: 'A', active: true, isDefault: false, pricesIncludeVat: false, validFrom: null, validTo: null, ruleCount: 0, rules: [] };
    expect(priceListInput({ name: 'A', isDefault: true, validFrom: null, validTo: null }, rec)).toEqual({ id: 'l', isDefault: true });
    expect(validityText('2026-12-01', '2026-12-31')).toBe('du 01/12/2026 au 31/12/2026');
  });
  it('rule dialog: a fixed price needs an item (F3); one of fixed / discount is sent', () => {
    expect(ruleProblem({ ...emptyRule(), price: '80' })).toBe('item');
    expect(ruleProblem({ ...emptyRule(), kind: 'discount', discount: '10' })).toBeNull();
    const d = { ...emptyRule(), item: { value: 'i1', label: 'T' }, unitId: 'u2', price: '80,00', minQty: '50' };
    expect(ruleInput(d, 'l1', null)).toEqual({ priceListId: 'l1', itemId: 'i1', unitId: 'u2', minQty: 50, fixedPriceCentimes: 8000, discountBp: null, validFrom: null, validTo: null });
  });
});

describe('screens', () => {
  it('submits a typed 150 DH and 20% when the 100 DH rule arrives after both edits', async () => {
    const { user, calls, ws, transport } = renderAt('/a/ventes/devis/new');
    Object.assign(ws.rules.get(LIST_ID)![0]!, { minQty: '1', fixedPriceCentimes: 10000, discountBp: null });
    const delayed = delayPriceResponse(transport);
    await user.type(await screen.findByRole('combobox', { name: 'Client' }), DEMO_CUSTOMERS[0]!.name.slice(0, 5));
    await user.click(await screen.findByRole('option', { name: DEMO_CUSTOMERS[0]!.name }));
    await user.click(screen.getByRole('button', { name: 'Ajouter un produit' }));
    await user.type(screen.getByRole('combobox', { name: 'Produit 1' }), `${TABLE_UNIT_CODE}{Enter}`);
    expect(await delayed.proposal).toMatchObject({ data: { lines: [{ priceCentimes: 10000, priceRuleId: RULE_ID }] } });
    const price = screen.getByRole('textbox', { name: 'Prix unitaire 1' });
    const discount = screen.getByRole('textbox', { name: 'Rem. % 1' });
    await user.type(price, '150');
    await user.type(discount, '20');
    expect(screen.getByText('Calcul du prix…')).toBeInTheDocument();
    delayed.release();
    await waitFor(() => expect(screen.queryByText('Calcul du prix…')).toBeNull());
    expect(price).toHaveValue('150');
    expect(discount).toHaveValue('20');
    await user.click(screen.getByRole('button', { name: 'Enregistrer' }));
    await waitFor(() => expect(calls('quotes.create')[0]?.input).toMatchObject({
      lines: [{ itemId: TABLE.id, listPriceCentimes: 15000, discountBp: 2000, unitPriceCentimes: 12000, priceRuleId: null }],
    }));
  });

  it('Enregistrer pressed at once after a quantity, before the price was even asked: the new quantity\u2019s price is saved', async () => {
    const { user, calls, transport } = renderAt('/a/ventes/devis/new');
    await user.type(await screen.findByRole('combobox', { name: 'Client' }), DEMO_CUSTOMERS[0]!.name.slice(0, 5));
    await user.click(await screen.findByRole('option', { name: DEMO_CUSTOMERS[0]!.name }));
    await user.click(screen.getByRole('button', { name: 'Ajouter un produit' }));
    await user.type(screen.getByRole('combobox', { name: 'Produit 1' }), TABLE_UNIT_CODE + '{Enter}');
    await waitFor(() => expect(screen.getByRole('textbox', { name: 'Prix unitaire 1' })).toHaveValue('100,00'));
    const delayed = delayPriceResponse(transport);
    const qty = screen.getByRole('textbox', { name: 'Quantité 1' });
    await user.clear(qty);
    await user.type(qty, '10');
    await user.click(screen.getByRole('button', { name: 'Enregistrer' }));
    expect(calls('quotes.create')).toHaveLength(0);
    delayed.release();
    await waitFor(() => expect(calls('quotes.create')[0]?.input).toMatchObject({ lines: [{ qty: 10, unitPriceCentimes: 9000 }] }));
    expect(calls('quotes.create')).toHaveLength(1);
  });

  it.each(['catalog', 'manual'] as const)('reopens a saved %s line and submits the correct price for ten units', async (source) => {
    const { user, calls, sales, router, transport } = renderAt('/a/ventes/devis/new');
    const price = () => screen.getByRole('textbox', { name: 'Prix unitaire 1' });
    const discount = () => screen.getByRole('textbox', { name: 'Rem. % 1' });
    const save = () => user.click(screen.getByRole('button', { name: 'Enregistrer' }));
    await user.type(await screen.findByRole('combobox', { name: 'Client' }), DEMO_CUSTOMERS[0]!.name.slice(0, 5));
    await user.click(await screen.findByRole('option', { name: DEMO_CUSTOMERS[0]!.name }));
    await user.click(screen.getByRole('button', { name: 'Ajouter un produit' }));
    await user.type(screen.getByRole('combobox', { name: 'Produit 1' }), TABLE_UNIT_CODE + '{Enter}');
    await waitFor(() => expect(price()).toHaveValue('100,00'));
    if (source === 'manual') {
      await user.clear(price());
      await user.type(price(), '150');
      await user.type(discount(), '20');
    }
    await save();
    await waitFor(() => expect(router.state.location.pathname).not.toContain('/new'));
    await waitFor(() => expect(calls('quotes.get')).not.toHaveLength(0));
    const id = router.state.location.pathname.split('/').at(-1)!;
    expect(sales.quotes.get(id)!.lines[0]).toMatchObject({ priceSource: source, priceRuleId: null });

    const delayed = delayPriceResponse(transport);
    const qty = await screen.findByRole('textbox', { name: 'Quantité 1' });
    await user.clear(qty);
    await user.type(qty, '10');
    expect(await delayed.proposal).toMatchObject({ data: { lines: [{ qty: '10.000', priceCentimes: 9000, priceRuleId: RULE_ID }] } });
    await save();
    if (source === 'catalog') expect(calls('quotes.update')).toHaveLength(0);
    delayed.release();
    const expected = source === 'catalog'
      ? { unitPriceCentimes: 9000, listPriceCentimes: 10000, discountBp: 1000, priceRuleId: RULE_ID, priceSource: 'rule' }
      : { unitPriceCentimes: 12000, listPriceCentimes: 15000, discountBp: 2000, priceRuleId: null, priceSource: 'manual' };
    await waitFor(() => expect(calls('quotes.update')[0]?.input).toMatchObject({ lines: [{ qty: 10, ...expected }] }));
    expect(sales.quotes.get(id)).toMatchObject({ htCentimes: 10 * expected.unitPriceCentimes, lines: [expected] });
    expect(calls('prices.for_line').filter(c =>
      (c.input as { lines: { qty: number }[] }).lines[0]?.qty === 10)).toHaveLength(1);
  });

  it.each([false, true])('saves ten units in the reopened quote’s VAT mode while the company uses the opposite mode (TTC = %s)', async inclusive => {
    const quote = demoQuote('draft');
    const price = inclusive ? 12000 : 10000;
    const first = { ...quote.lines[0]!, qty: '1.000', unitPriceCentimes: price, listPriceCentimes: price, priceSource: 'catalog' as const,
      htCentimes: 10000, vatCentimes: 2000, ttcCentimes: 12000 };
    const saved = { ...quote, pricesIncludeVat: inclusive, lines: [first], htCentimes: 10000, vatCentimes: 2000, ttcCentimes: 12000 };
    const { user, transport, calls, sales } = renderAt('/a/ventes/devis/' + quote.id, SELLER, 10000, [saved], !inclusive);
    const delayed = delayPriceResponse(transport);
    const qty = await screen.findByRole('textbox', { name: 'Quantité 1' });
    await user.clear(qty);
    await user.type(qty, '10');
    expect(await delayed.proposal).toMatchObject({ data: { lines: [{ priceCentimes: inclusive ? 10800 : 9000 }] } });
    await user.click(screen.getByRole('button', { name: 'Enregistrer' }));
    expect(calls('quotes.update')).toHaveLength(0);
    delayed.release();
    await waitFor(() => expect(sales.quotes.get(quote.id)).toMatchObject({
      pricesIncludeVat: inclusive, htCentimes: 90000, vatCentimes: 18000, ttcCentimes: 108000,
      lines: [{ qty: '10.000', priceSource: 'rule', priceRuleId: RULE_ID, discountBp: 1000 }],
    }));
    expect(calls('prices.for_line').map(c => c.input)).toEqual([
      expect.objectContaining({ pricesIncludeVat: inclusive, lines: [expect.objectContaining({ qty: 10 })] }),
    ]);
  });

  it('editing a price sends the override on that line and omits the other saved line’s pricing', async () => {
    const quote = demoQuote('draft');
    const [first, second] = ['00000000-0000-4000-8000-000000009001', '00000000-0000-4000-8000-000000009002'] as const;
    const saved = { ...quote, lines: [first, second].map((quoteLineId, i) => ({
      ...quote.lines[0]!, position: i + 1, quoteLineId, priceSource: 'rule' as const, priceRuleId: RULE_ID,
    })) };
    const draft = DEVIS_FORM.toDraft(saved);
    const edit = DEVIS_FORM.lines!.columns.find(c => c.id === 'price')!.set!;
    draft.lines[1] = edit(draft.lines[1]!, '150');
    const transport = fixtureTransport([fixture(quotesUpdate, () => ({ ok: true as const }))]);
    await DEVIS_FORM.save(createClient(transport), draft, saved);
    const input = transport.calls[0]!.input as { lines: object[] };
    expect(input.lines[0]).toMatchObject({ quoteLineId: first });
    expect(input.lines[0]).not.toHaveProperty('unitPriceCentimes');
    expect(input.lines[0]).not.toHaveProperty('priceSource');
    expect(input.lines[1]).toMatchObject({ quoteLineId: second, unitPriceCentimes: 15000, priceSource: 'manual', priceRuleId: null });
  });

  it('saves only the expiry after a rule changes, then reopens the automatic HT line at the ten-unit price', async () => {
    const quote = demoQuote('draft');
    const oldId = '00000000-0000-4000-8000-000000009090';
    const line = { ...quote.lines[0]!, qty: '1.000', unitPriceCentimes: 10000, listPriceCentimes: 10000,
      priceSource: 'rule' as const, priceRuleId: oldId, discountBp: null, htCentimes: 10000, vatCentimes: 2000, ttcCentimes: 12000 };
    const saved = { ...quote, pricesIncludeVat: false, lines: [line], htCentimes: 10000, vatCentimes: 2000, ttcCentimes: 12000 };
    const path = '/a/ventes/devis/' + quote.id;
    const { user, router, calls, sales, ws } = renderAt(path, SELLER, 10000, [saved], true);
    const rules = ws.rules.get(LIST_ID)!;
    rules.push({ ...rules[0]!, id: oldId, minQty: '1.000', fixedPriceCentimes: 10500, discountBp: null });

    const expiry = await screen.findByRole('textbox', { name: 'Expiration' });
    await user.clear(expiry);
    await user.type(expiry, '20/12/2026');
    await user.tab();
    await user.click(screen.getByRole('button', { name: 'Enregistrer' }));
    await waitFor(() => expect(sales.quotes.get(quote.id)).toMatchObject({ validUntil: '2026-12-20', lines: [line] }));
    expect(calls('quotes.update')[0]!.input).not.toHaveProperty('lines');

    await act(async () => { await router.navigate('/a/ventes/devis'); });
    await act(async () => { await router.navigate(path); });
    const qty = await screen.findByRole('textbox', { name: 'Quantité 1' });
    await user.clear(qty);
    await user.type(qty, '10');
    await user.click(screen.getByRole('button', { name: 'Enregistrer' }));
    await waitFor(() => expect(sales.quotes.get(quote.id)).toMatchObject({
      htCentimes: 90000, ttcCentimes: 108000, lines: [{ priceSource: 'rule', priceRuleId: RULE_ID, discountBp: 1000 }],
    }));
  });

  it('applies the pending proposal to its line when a preceding line is removed', async () => {
    const { user, transport } = renderAt('/a/ventes/devis/new');
    // line 1 is the new quote's empty starter line (Ali 2026-11-30): no click on "Ajouter un produit" for it
    await user.type(await screen.findByRole('combobox', { name: 'Produit 1' }), `${TABLE_UNIT_CODE}{Enter}`);
    await waitFor(() => expect(screen.getByRole('textbox', { name: 'Prix unitaire 1' })).toHaveValue('100,00'));
    const delayed = delayPriceResponse(transport);
    await user.click(screen.getByRole('button', { name: 'Ajouter un produit' }));
    await user.type(screen.getByRole('combobox', { name: 'Produit 2' }), `${TABLE_CARTON_CODE}{Enter}`);
    expect(await delayed.proposal).toMatchObject({ data: { lines: [{ unitId: CARTON.id }] } });
    await user.click(screen.getByRole('button', { name: 'Supprimer la ligne 1' }));
    delayed.release();
    await waitFor(() => expect(screen.getByRole('textbox', { name: 'Prix unitaire 1' })).toHaveValue('1000,00'));
    expect(screen.getByRole('textbox', { name: 'Rem. % 1' })).toHaveValue('10');
    expect(screen.queryByRole('textbox', { name: 'Prix unitaire 2' })).toBeNull();
  });

  it('quote: a scanned code fills item + carton, the proposal fills Prix unitaire and Rem.% (3 cartons of 10, I-100)', async () => {
    const { user, calls } = renderAt('/a/ventes/devis/new');
    const customer = await screen.findByRole('combobox', { name: 'Client' });
    await user.type(customer, DEMO_CUSTOMERS[0]!.name.slice(0, 5));
    await user.click(await screen.findByRole('option', { name: DEMO_CUSTOMERS[0]!.name }));
    await user.click(screen.getByRole('button', { name: 'Ajouter un produit' }));
    const product = screen.getByRole('combobox', { name: 'Produit 1' });
    // the open list says where a barcode goes (this very cell, then Enter)
    await user.click(product);
    expect(screen.getByText('Code-barres : scannez-le ou saisissez-le, puis appuyez sur Entrée')).toBeInTheDocument();
    await user.type(product, `${TABLE_CARTON_CODE}{Enter}`);
    await waitFor(() => expect(screen.getByRole('combobox', { name: 'Produit 1' })).toHaveValue(TABLE.name));
    expect(screen.getByRole('combobox', { name: 'Unité 1' })).toHaveValue(CARTON.id);
    const qty = screen.getByRole('textbox', { name: 'Quantité 1' });
    await user.clear(qty);
    await user.type(qty, '3');
    await waitFor(() => expect(screen.getByRole('textbox', { name: 'Prix unitaire 1' })).toHaveValue('1000,00'), { timeout: 3000 });
    expect(screen.getByRole('textbox', { name: 'Rem. % 1' })).toHaveValue('10');
    expect(calls('prices.for_line').at(-1)!.input).toMatchObject({ customerId: DEMO_CUSTOMERS[0]!.id, lines: [{ itemId: TABLE.id, unitId: CARTON.id, qty: 3 }] });
    // an unknown code says so under the cell
    await user.click(screen.getByRole('button', { name: 'Ajouter un produit' }));
    await user.type(screen.getByRole('combobox', { name: 'Produit 2' }), 'NOPE123{Enter}');
    expect(await screen.findByText('Code « NOPE123 » introuvable')).toBeInTheDocument();
  });

  it('quote: under the proposal is marked orange and refused in French with the maximum; within the limit it saves', async () => {
    const { user, calls } = renderAt('/a/ventes/devis/new', SELLER, 500);
    await user.type(await screen.findByRole('combobox', { name: 'Client' }), DEMO_CUSTOMERS[0]!.name.slice(0, 5));
    await user.click(await screen.findByRole('option', { name: DEMO_CUSTOMERS[0]!.name }));
    await user.click(screen.getByRole('button', { name: 'Ajouter un produit' }));
    await user.type(screen.getByRole('combobox', { name: 'Produit 1' }), `${TABLE_CARTON_CODE}{Enter}`);
    const price = () => screen.getByRole('textbox', { name: 'Prix unitaire 1' });
    await waitFor(() => expect(price()).toHaveValue('1000,00'), { timeout: 3000 });
    expect(await screen.findByText('Votre remise maximale sous le prix proposé : 5,00 %')).toBeInTheDocument();
    const rem = () => screen.getByRole('textbox', { name: 'Rem. % 1' });
    await user.clear(rem());
    await user.type(rem(), '20');
    expect(rem().closest('td')).toHaveAttribute('data-mark', 'warning');
    await user.click(screen.getByRole('button', { name: 'Enregistrer' }));
    expect(await screen.findByText(/plus de 5,00 %, votre limite/)).toBeInTheDocument();
    await waitFor(() => expect(rem()).toBeEnabled());
    await user.clear(rem());
    await user.type(rem(), '2,5');
    expect(rem()).toHaveValue('2,5');
    await user.click(screen.getByRole('button', { name: 'Enregistrer' }));
    await waitFor(() => expect(calls('quotes.create').length).toBe(2));
    expect(calls('quotes.create').at(-1)!.input).toMatchObject({ lines: [{ itemId: TABLE.id, unitId: CARTON.id, qty: 1, unitPriceCentimes: 97500, listPriceCentimes: 100000, discountBp: 250 }] });
    expect(await screen.findByText('Enregistré')).toBeInTheDocument();
  });

  it('price list: rules tab with today\'s price; a fixed price rule saved from the dialog', async () => {
    const { user, calls } = renderAt(`/a/ventes/listes-prix/${LIST_ID}`, ADMIN);
    expect(await screen.findByText('10 % de remise sur le prix de vente')).toBeInTheDocument();
    expect(await screen.findByText(/90,00/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Ajouter une ligne' }));
    const dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByRole('button', { name: 'Enregistrer et fermer' }));
    expect(within(dialog).getByText('Un prix fixe doit indiquer un produit.')).toBeInTheDocument();
    await user.type(within(dialog).getByRole('combobox', { name: 'Produit' }), 'Table');
    await user.click(await within(dialog).findByRole('option', { name: TABLE.name }));
    await user.type(within(dialog).getByRole('textbox', { name: 'Prix fixe' }), '80');
    await user.clear(within(dialog).getByLabelText('Quantité minimum'));
    await user.type(within(dialog).getByLabelText('Quantité minimum'), '50');
    await user.click(within(dialog).getByRole('button', { name: 'Enregistrer et fermer' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(calls('price_list_rules.save')[0]!.input).toMatchObject({ priceListId: LIST_ID, itemId: TABLE.id, minQty: 50, fixedPriceCentimes: 8000, discountBp: null });
    expect(await screen.findAllByText(/80,00/)).not.toHaveLength(0);
  });

  it('a mistyped date of a price rule: neither "Enregistrer & créer" nor "Enregistrer & fermer" saves it; corrected, that date is sent', async () => {
    const { user, calls } = renderAt(`/a/ventes/listes-prix/${LIST_ID}`, ADMIN);
    await screen.findByText('10 % de remise sur le prix de vente');
    await user.click(screen.getByRole('button', { name: 'Ajouter une ligne' }));
    const dialog = await screen.findByRole('dialog');
    await user.type(within(dialog).getByRole('combobox', { name: 'Produit' }), 'Table');
    await user.click(await within(dialog).findByRole('option', { name: TABLE.name }));
    await user.type(within(dialog).getByRole('textbox', { name: 'Prix fixe' }), '80');
    const from = within(dialog).getByRole('textbox', { name: 'Valable du' });
    await user.type(from, '31/11/2026');
    for (const name of ['Enregistrer et créer', 'Enregistrer et fermer']) {
      await user.click(within(dialog).getByRole('button', { name }));
      expect(from).toHaveFocus();
      expect(from).toHaveValue('31/11/2026');
    }
    expect(calls('price_list_rules.save')).toHaveLength(0);
    await user.clear(from);
    await user.type(from, '30/11/2026');
    await user.click(within(dialog).getByRole('button', { name: 'Enregistrer et créer' }));
    await waitFor(() => expect(calls('price_list_rules.save')).toHaveLength(1));
    expect(calls('price_list_rules.save')[0]!.input).toMatchObject({ validFrom: '2026-11-30' });
  });

  it('H9: a rule\'s item is a button (Enter opens the edit dialog); delete asks first and only the confirm sends it', async () => {
    const { user, calls } = renderAt(`/a/ventes/listes-prix/${LIST_ID}`, ADMIN);
    expect(await screen.findByText('10 % de remise sur le prix de vente')).toBeInTheDocument();
    const edit = within(screen.getAllByRole('row')[1]!).getAllByRole('button')[0]!;
    edit.focus();
    await user.keyboard('{Enter}');
    const dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByRole('button', { name: 'Annuler' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await user.click(screen.getAllByRole('button', { name: /^Supprimer la règle/ })[0]!);
    const confirm = await screen.findByRole('dialog');
    expect(calls('price_list_rules.delete')).toHaveLength(0);
    await user.click(within(confirm).getByRole('button', { name: 'Retour' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(calls('price_list_rules.delete')).toHaveLength(0);
    await user.click(screen.getAllByRole('button', { name: /^Supprimer la règle/ })[0]!);
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Supprimer la règle' }));
    await waitFor(() => expect(calls('price_list_rules.delete')).toHaveLength(1));
  });

  it('price list: a seller (no pricelists.manage) reads the rules without write buttons', async () => {
    renderAt(`/a/ventes/listes-prix/${LIST_ID}`, SELLER);
    expect(await screen.findByText('10 % de remise sur le prix de vente')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Ajouter une ligne' })).toBeNull();
  });

  it('discount limits: the ventes role is set to 5 %; the own row is read-only; a refusal is said in French', async () => {
    const { user, calls } = renderAt('/a/ventes/limites-remise', ADMIN);
    const ventes = await screen.findByRole('textbox', { name: 'Remise max. Ventes' });
    await user.type(ventes, '5');
    await user.click(screen.getByRole('button', { name: 'Enregistrer' }));
    await waitFor(() => expect(calls('discount_limits.set')).toHaveLength(1));
    expect(calls('discount_limits.set')[0]!.input).toEqual({ roleId: expect.any(String), userId: null, maxDiscountBp: 500 });
    // Samir Démo (signed in) is an Admin: his row and his role have no input
    expect(screen.queryByRole('textbox', { name: 'Limite propre Samir Démo' })).toBeNull();
    expect(screen.queryByRole('textbox', { name: 'Remise max. Admin' })).toBeNull();
    expect(screen.getByRole('textbox', { name: 'Limite propre Nadia Bureau' })).toBeInTheDocument();
  });

  it('BUG-008: built-in roles show their French name, never the raw key', async () => {
    renderAt('/a/ventes/limites-remise', ADMIN);
    expect(await screen.findByRole('textbox', { name: 'Remise max. Vérificateur' })).toBeInTheDocument();
    const roles = screen.getByRole('table', { name: 'Rôles' });
    expect(within(roles).getByText('Vérificateur')).toBeInTheDocument();
    expect(within(roles).queryByText('checker')).toBeNull();
  });

  it('customer form: tab Ventes & Achats shows the list and the customer prices; set the list', async () => {
    const { user, calls } = renderAt(`/a/ventes/clients/${DEMO_CUSTOMERS[1]!.id}`, ADMIN);
    await user.click(await screen.findByRole('tab', { name: 'Ventes et achats' }));
    expect(await screen.findByText('Chaise paillée')).toBeInTheDocument();
    expect(screen.getByText(/60,00/)).toBeInTheDocument();
    await user.selectOptions(screen.getByLabelText('Liste de prix'), 'Revendeurs');
    await waitFor(() => expect(calls('customers.set_price_list')).toHaveLength(1));
    expect(calls('customers.set_price_list')[0]!.input).toEqual({ customerId: DEMO_CUSTOMERS[1]!.id, priceListId: LIST_ID });
  });

  it('product form: tab Vente shows the packagings with their ratio and the barcodes', async () => {
    const { user } = renderAt(`/a/ventes/produits/${TABLE.id}`, ADMIN);
    await user.click(await screen.findByRole('tab', { name: 'Vente' }));
    expect((await screen.findAllByText('Carton de 10')).length).toBeGreaterThan(0);
    expect(screen.getByText(`10 ${DEMO_UNITS[0]!.code}s`)).toBeInTheDocument();
    expect(screen.getByText(TABLE_CARTON_CODE)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '→ Codes-barres' })).toBeInTheDocument();
  });

  it('GA-13 & GA-15: new quote shows live line HT and HT/TVA/TTC totals before saving, and labels customer ICE with "ICE :"', async () => {
    const { user, calls } = renderAt('/a/ventes/devis/new');
    await user.type(await screen.findByRole('combobox', { name: 'Client' }), DEMO_CUSTOMERS[0]!.name.slice(0, 5));
    await user.click(await screen.findByRole('option', { name: DEMO_CUSTOMERS[0]!.name }));
    // GA-15: ICE is labelled "ICE : …" instead of "– …"
    expect(await screen.findByText(/ICE : 001122334000055/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Ajouter un produit' }));
    await user.type(screen.getByRole('combobox', { name: 'Produit 1' }), `${TABLE_UNIT_CODE}{Enter}`);
    await waitFor(() => expect(screen.getByRole('textbox', { name: 'Prix unitaire 1' })).toHaveValue('100,00'));
    const qty = screen.getByRole('textbox', { name: 'Quantité 1' });
    await user.clear(qty);
    await user.type(qty, '3');
    // Live line HT = 300,00 DH, TVA 20% = 60,00 DH, TTC = 360,00 DH — all before saving!
    expect(calls('quotes.create')).toHaveLength(0);
    const norm = (el: Element | null) => (el?.textContent ?? '').replace(/\s/g, ' ');
    await waitFor(() => expect(norm(document.querySelector('td[data-col="ht"]'))).toContain('300,00 DH'));
    const totals = document.querySelector('.o-totals');
    expect(norm(totals)).toContain('300,00 DH');
    expect(norm(totals)).toContain('60,00 DH');
    expect(norm(totals)).toContain('360,00 DH');
  });

  it('BUG-053: marks packaging factors, barcodes, and barcode list codes as data-tabular', async () => {
    renderAt('/a/ventes/conditionnements', ADMIN);
    const factorCell = (await screen.findAllByRole('cell', { name: '10' })).find((el) => el.getAttribute('data-col') === 'factor');
    expect(factorCell).toBeDefined();
    expect(factorCell).toHaveAttribute('data-tabular');
    const barcodesCell = document.querySelector('td[data-col="barcodes"]');
    expect(barcodesCell).not.toBeNull();
    expect(barcodesCell).toHaveAttribute('data-tabular');
  });

  it('BUG-053: marks barcode code cells as data-tabular on /a/ventes/codes-barres', async () => {
    renderAt('/a/ventes/codes-barres', ADMIN);
    const codeCell = (await screen.findByRole('cell', { name: TABLE_CARTON_CODE }));
    expect(codeCell).toHaveAttribute('data-col', 'code');
    expect(codeCell).toHaveAttribute('data-tabular');
  });
});
