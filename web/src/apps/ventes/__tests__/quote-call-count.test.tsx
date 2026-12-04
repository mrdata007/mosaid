// GA-04 (W3-C, Grossiste Atlas swarm), measured: a new quote of 20 product lines on an 800-product catalogue.
// Before (swarm, live): adding the 20 lines = 101 calls / 6.7 MB (items.list 316 KB fetched 21 times, vat.rates,
// units.list and items.packaging once per line); saving = 32 calls; Confirmer = 73 calls / 985 KB.
// Here every call the screen makes is counted with the size of its answer: no items.list at all, the lookups
// once, one items.pick per typed search (20 hits at most), the packaging from the pick, and a save / Confirmer
// that refreshes the quote's reads only (never the shell or the catalogue lookups).
import { customersLateStatus, itemsList, itemsPackaging, mePermissions, pricesForLine, type OpOutput } from '@erp/contract';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { describe, expect, it } from 'vitest';
import { createQueryClient, DOCUMENT_WRITE_KEEPS } from '../../../api/query';
import { fixture, fixtureTransport } from '../../../api/transport';
import { SessionGate } from '../../../auth/SessionGate';
import '../../../i18n';
import { appRoutes } from '../../../router';
import { ShellConfigProvider, type ViewRenderers } from '../../../shell/context';
import { FormView } from '../../../views/form/FormView';
import { ListView } from '../../../views/list/ListView';
import { chatterServer } from '../../chatter-fixtures';
import { companyServer } from '../../fixtures';
import { DEMO_CUSTOMERS, DEMO_UNITS, salesServer } from '../fixtures';

const VIEWS: ViewRenderers = {
  list: (p) => <ListView {...p} />,
  form: (p) => (p.action.form && p.recordId ? <FormView def={p.action.form} recordId={p.recordId} /> : null),
};

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
type ListItem = OpOutput<typeof itemsList>[number];
/** The wholesaler's catalogue: 800 products (invented), all with a sale price. */
const CATALOGUE: ListItem[] = Array.from({ length: 800 }, (_, i) => ({
  id: uuid(20_000 + i),
  code: `TEST-${String(i + 1).padStart(4, '0')}`,
  name: `Tige filetée M${(i % 30) + 4} acier zingué — lot ${i + 1}`,
  photoPath: 'placeholder:web',
  baseUnitId: DEMO_UNITS[0]!.id,
  costCentimes: null,
  category: 'Visserie',
  itemType: 'stockable',
  minQtyBase: '10.000',
  tracksBatches: false,
  active: true,
  qtyBase: '250.000',
  salePriceCentimes: 1500,
  saleVatRateBp: 2000,
  invoicePolicy: 'order',
}));
const LINES = 20;
const SELLER = ['sales.view', 'sales.manage', 'sale_prices.view', 'partners.view'];

function renderQuote() {
  const sales = salesServer();
  const transport = fixtureTransport(
    [
      fixture(mePermissions, SELLER),
      ...companyServer(),
      fixture(customersLateStatus, { colour: 'green', oldestDaysLate: 0, totalLateCentimes: 0, bouncedUnsettled: false, warn: false, warnAfterDays: 7 }),
      fixture(itemsList, CATALOGUE),
      fixture(itemsPackaging, (i) => ({ itemId: i.itemId, baseUnitId: DEMO_UNITS[0]!.id, baseUnitCode: DEMO_UNITS[0]!.code, weightGrams: null, packagings: [], barcodes: [] })),
      fixture(pricesForLine, (i) => ({
        maxDiscountBp: 10000,
        lines: i.lines.map((l) => ({ itemId: l.itemId, unitId: l.unitId ?? DEMO_UNITS[0]!.id, qty: l.qty.toFixed(3), priceCentimes: 1500, listPriceCentimes: 1500, discountBp: null, source: 'item' as const, priceRuleId: null, priceListId: null, vatRateBp: 2000, vatModeSkipped: false })),
      })),
      ...sales.entries.filter((e) => e.op !== itemsList),
      ...chatterServer().entries,
    ],
    { 'GET /v1/web/session': { status: 200, body: { state: 'signed_in', displayName: 'Samir Démo' } } },
  );
  // every answer's size, as the browser would download it (the JSON body)
  const sizes: { name: string; bytes: number }[] = [];
  const post = transport.post.bind(transport);
  transport.post = async (path, body, headers) => {
    const answer = await post(path, body, headers);
    sizes.push({ name: decodeURIComponent(path.replace(/^\/v1\/op\//, '')), bytes: JSON.stringify(answer.body).length });
    return answer;
  };
  const router = createMemoryRouter(appRoutes(), { initialEntries: ['/a/ventes/devis/new'] });
  render(
    <SessionGate transport={transport} queryClient={createQueryClient()}>
      <ShellConfigProvider views={VIEWS}>
        <RouterProvider router={router} />
      </ShellConfigProvider>
    </SessionGate>,
  );
  return { user: userEvent.setup(), sizes, router };
}

/** Calls and bytes of a slice of the log, per op. */
function tally(log: readonly { name: string; bytes: number }[]) {
  const per: Record<string, number> = {};
  for (const c of log) per[c.name] = (per[c.name] ?? 0) + 1;
  return { calls: log.length, bytes: log.reduce((n, c) => n + c.bytes, 0), per };
}
const kept = (name: string) => DOCUMENT_WRITE_KEEPS.some((x) => (x.endsWith('.') ? name.startsWith(x) : name === x));

describe('GA-04: a 20-line quote on an 800-product catalogue, every call counted', () => {
  it('adding 20 lines, saving, Confirmer: no items.list, lookups once, one pick per search, small answers', async () => {
    const { user, sizes } = renderQuote();
    const customer = await screen.findByRole('combobox', { name: 'Client' });
    await user.type(customer, DEMO_CUSTOMERS[0]!.name.slice(0, 5));
    await user.click(await screen.findByRole('option', { name: DEMO_CUSTOMERS[0]!.name }));
    const startLines = sizes.length;

    for (let n = 1; n <= LINES; n++) {
      const item = CATALOGUE[100 + n * 7]!;
      await user.click(screen.getByRole('button', { name: 'Ajouter un produit' }));
      // the person types the internal reference, as a wholesaler does, and picks the one product it finds
      await user.type(screen.getByRole('combobox', { name: `Produit ${n}` }), item.code);
      await user.click(await screen.findByRole('option', { name: item.name }));
      const qty = screen.getByRole('textbox', { name: `Quantité ${n}` });
      await user.clear(qty);
      await user.type(qty, '12');
      await waitFor(() => expect(screen.getByRole('textbox', { name: `Prix unitaire ${n}` })).toHaveValue('15,00'), { timeout: 3000 });
    }
    const adding = tally(sizes.slice(startLines));

    const startSave = sizes.length;
    await user.click(screen.getByRole('button', { name: 'Enregistrer' }));
    await screen.findByRole('button', { name: 'Confirmer' }, { timeout: 5000 });
    await waitFor(() => expect(sizes.slice(startSave).some((c) => c.name === 'quotes.get')).toBe(true));
    const saving = tally(sizes.slice(startSave));

    const startConfirm = sizes.length;
    await user.click(screen.getByRole('button', { name: 'Confirmer' }));
    await waitFor(() => expect(sizes.slice(startConfirm).filter((c) => c.name === 'quotes.get').length).toBeGreaterThan(0));
    await new Promise((r) => setTimeout(r, 300));
    const confirming = tally(sizes.slice(startConfirm));

    // what the old picker would have downloaded for the same 20 lines: the whole catalogue, once per line (+1)
    const catalogueBytes = JSON.stringify({ data: CATALOGUE }).length;
    console.info(
      `[GA-04] add ${LINES} lines: ${adding.calls} calls / ${(adding.bytes / 1024).toFixed(1)} KB ${JSON.stringify(adding.per)}; ` +
        `save: ${saving.calls} calls / ${(saving.bytes / 1024).toFixed(1)} KB ${JSON.stringify(saving.per)}; ` +
        `Confirmer: ${confirming.calls} calls / ${(confirming.bytes / 1024).toFixed(1)} KB ${JSON.stringify(confirming.per)}; ` +
        `old picker: items.list ${(catalogueBytes / 1024).toFixed(1)} KB x ${LINES + 1} = ${((catalogueBytes * (LINES + 1)) / 1024 / 1024).toFixed(2)} MB`,
    );

    // never the whole catalogue
    expect(sizes.filter((c) => c.name === 'items.list')).toHaveLength(0);
    // the lookups once for the screen; packaging came with the pick
    for (const once of ['vat.rates', 'units.list']) expect(sizes.filter((c) => c.name === once).length, once).toBeLessThanOrEqual(1);
    expect(adding.per['items.packaging'] ?? 0).toBe(0);
    // one search per typed reference, plus the empty field's first list ONCE for the screen (lead ruling 2026-11-30:
    // an opened empty field lists the first 20 products; that answer is cached, not asked again per line); 20 hits each
    expect(adding.per['items.pick'] ?? 0).toBeLessThanOrEqual(LINES + 1);
    expect(sizes.filter((c) => c.name === 'items.pick').length).toBeLessThanOrEqual(LINES + 1);
    expect(Math.max(...sizes.filter((c) => c.name === 'items.pick').map((c) => c.bytes))).toBeLessThan(20 * 1024);
    // one price proposal per line
    expect(adding.per['prices.for_line'] ?? 0).toBeLessThanOrEqual(LINES);
    expect(adding.calls).toBeLessThanOrEqual(2 * LINES + 5);
    expect(adding.bytes).toBeLessThan(250 * 1024);
    // a save and a Confirmer refresh the quote's reads, never the shell or the catalogue lookups already loaded
    // (a read the saved record's screen shows for the first time, e.g. me.company for its buttons, is asked once)
    const before = new Set(sizes.slice(0, startSave).map((c) => c.name));
    expect(sizes.slice(startSave).filter((c) => kept(c.name) && before.has(c.name)).map((c) => c.name)).toEqual([]);
    expect(sizes.slice(startConfirm).filter((c) => kept(c.name)).map((c) => c.name)).toEqual([]);
    expect(saving.calls).toBeLessThanOrEqual(12);
    expect(confirming.calls).toBeLessThanOrEqual(12);
    expect(confirming.bytes).toBeLessThan(100 * 1024);
  }, 120_000);
});
