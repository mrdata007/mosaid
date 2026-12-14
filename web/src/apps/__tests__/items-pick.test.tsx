// GA-04 (W3-C): the product picker over items.pick, the batched names of saved lines (items.names), the lookups kept
// fresh (vat.rates / units.list asked once for many lines) and the write scopes (what a save refreshes).
import { itemsList, itemsNames, itemsPackaging, itemsPick, unitsList, vatRates, type OpOutput } from '@erp/contract';
import { QueryClientProvider } from '@tanstack/react-query';
import { render, renderHook, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState, type ReactNode } from 'react';
import { describe, expect, it } from 'vitest';
import { createClient } from '../../api/client';
import { ApiProvider, createQueryClient, opKey, refreshAfterWrite, refreshes, useOp } from '../../api/query';
import { fixture, fixtureTransport, type FixtureEntry } from '../../api/transport';
import '../../i18n';
import { Many2One } from '../../views/form/Many2One';
import type { Option } from '../../views/form/types';
import { itemPickSource, PICK_LIMIT, rememberHits, useItemName, useItemPick } from '../items-pick';
import { partnerMatches, phoneDigits, searchFold, searchMatch } from '../../lib/search-fold';

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const UNIT = uuid(800);
const ITEMS: OpOutput<typeof itemsList> = Array.from({ length: 60 }, (_, i) => ({
  id: uuid(1000 + i),
  code: `TEST-${String(i + 1).padStart(4, '0')}`,
  name: i === 0 ? 'Tige filetée M8' : `Vis laiton ${i + 1}`,
  photoPath: 'placeholder:web',
  baseUnitId: UNIT,
  minQtyBase: null,
  tracksBatches: false,
  active: i !== 59,
  qtyBase: '1.000',
  salePriceCentimes: null,
  saleVatRateBp: null,
  invoicePolicy: 'order' as const,
}));

function setup(entries: FixtureEntry[] = [fixture(itemsList, ITEMS), fixture(unitsList, [{ id: UNIT, code: 'Unité', icon: null }])]) {
  const transport = fixtureTransport(entries);
  const client = createClient(transport);
  const queryClient = createQueryClient();
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={queryClient}>
      <ApiProvider client={client}>{children}</ApiProvider>
    </QueryClientProvider>
  );
  return { transport, queryClient, wrapper, calls: (name: string) => transport.calls.filter((c) => c.name === name) };
}

describe('search rules of the mock servers (as the database, 0721)', () => {
  it('fold accents and case; every word; phone digits', () => {
    expect(searchFold('Établissements Œuvre ÇA')).toBe('etablissements oeuvre ca');
    expect(searchMatch('Tige filetée M8', 'tige FILETEE')).toBe(true);
    expect(searchMatch('Tige filetée M8', 'tige m10')).toBe(false);
    expect(phoneDigits('+212 6 00-00-00-88')).toBe('600000088');
    expect(partnerMatches({ name: 'Atlas', phone: '0600000088' }, '+212600000088')).toBe(true);
    expect(partnerMatches({ name: 'Atlas', phone: '0600000088' }, '88')).toBe(false);
  });
});

describe('useItemPick / itemPickSource', () => {
  it('retries a search that had no matches on reopening but reuses a populated answer', async () => {
    const { wrapper, calls } = setup();
    const { result, rerender } = renderHook(({ text, open }) => useItemPick(text, open), { wrapper, initialProps: { text: 'absent', open: true } });
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.hits).toEqual([]);
    rerender({ text: 'absent', open: false });
    rerender({ text: 'absent', open: true });
    await waitFor(() => expect(calls(itemsPick.name)).toHaveLength(2));
    rerender({ text: 'vis', open: true });
    await waitFor(() => expect(result.current.hits.length).toBeGreaterThan(0));
    rerender({ text: 'vis', open: false });
    rerender({ text: 'vis', open: true });
    expect(calls(itemsPick.name)).toHaveLength(3);
  });

  it('closed: no call; opened with nothing typed: the first 20 items at once; one letter narrows; then one items.pick per pause, 20 hits at most, active only, accents ignored', async () => {
    const { wrapper, calls } = setup();
    const { result, rerender } = renderHook(({ text, open }) => useItemPick(text, open), { wrapper, initialProps: { text: 'vis', open: false } });
    await new Promise((r) => setTimeout(r, 300));
    expect(calls(itemsPick.name)).toHaveLength(0);
    // lead ruling 2026-11-30 (Ali: "the list of products does not appear"): opened with nothing typed = a list
    // right away, the server's first items (by name), PICK_LIMIT at most, archived ones left out
    rerender({ text: '', open: true });
    await waitFor(() => expect(result.current.hits).toHaveLength(PICK_LIMIT));
    expect(calls(itemsPick.name)).toEqual([{ name: 'items.pick', input: { text: '', limit: 20 } }]);
    expect(result.current.hits[0]!.name).toBe('Tige filetée M8');
    expect(result.current.hits.some((h) => h.code === 'TEST-0060')).toBe(false);
    // one letter asks too and narrows the list
    rerender({ text: 't', open: true });
    await waitFor(() => expect(calls(itemsPick.name).map((c) => (c.input as { text: string }).text)).toEqual(['', 't']));
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.hits.length).toBeGreaterThan(0);
    rerender({ text: 'vis', open: true });
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.hits).toHaveLength(PICK_LIMIT);
    expect(calls(itemsPick.name).at(-1)).toEqual({ name: 'items.pick', input: { text: 'vis', limit: 20 } });
    const before = calls(itemsPick.name).length;
    // typing letter by letter: one call for the last text only
    for (const t of ['t', 'ti', 'tig', 'tige', 'tige f', 'tige filetee']) rerender({ text: t, open: true });
    await waitFor(() => expect(result.current.hits.map((h) => h.name)).toEqual(['Tige filetée M8']));
    expect(calls(itemsPick.name).slice(before).map((c) => (c.input as { text: string }).text)).toEqual(['tige filetee']);
    expect(result.current.loading).toBe(false);
    // an archived item is never offered
    rerender({ text: 'TEST-0060', open: true });
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.hits).toEqual([]);
  });

  it('each hit puts its packaging and its name in the cache: a picked line asks neither again', async () => {
    const { wrapper, queryClient, calls } = setup();
    const { result } = renderHook(() => useItemPick('tige', true), { wrapper });
    await waitFor(() => expect(result.current.hits).toHaveLength(1));
    const id = ITEMS[0]!.id;
    expect(queryClient.getQueryData(opKey(itemsPackaging, { itemId: id }))).toEqual({ itemId: id, baseUnitId: UNIT, baseUnitCode: 'Unité', weightGrams: null, packagings: [], barcodes: [] });
    const pack = renderHook(() => useOp(itemsPackaging, { itemId: id }), { wrapper });
    const name = renderHook(() => useItemName(id), { wrapper });
    expect(pack.result.current.data?.itemId).toBe(id);
    expect(name.result.current).toBe('Tige filetée M8');
    await new Promise((r) => setTimeout(r, 50));
    expect(calls(itemsPackaging.name)).toHaveLength(0);
    expect(calls(itemsNames.name)).toHaveLength(0);
    // a fresher packaging already in the cache is kept
    queryClient.setQueryData(opKey(itemsPackaging, { itemId: id }), { itemId: id, baseUnitId: UNIT, baseUnitCode: 'U', weightGrams: 5, packagings: [], barcodes: [] });
    rememberHits(queryClient, result.current.hits);
    expect((queryClient.getQueryData(opKey(itemsPackaging, { itemId: id })) as { weightGrams: number }).weightGrams).toBe(5);
  });

  it('in a Many2One: typing a reference then Enter picks the hit once the server answered (never the previous list)', async () => {
    const { wrapper, calls } = setup();
    const source = itemPickSource();
    let picked: Option | null = null;
    function Picker() {
      const [v, setV] = useState<Option | null>(null);
      return <Many2One id="p" label="Produit" value={v} onChange={(o) => { picked = o; setV(o); }} source={source} />;
    }
    render(<Picker />, { wrapper });
    const user = userEvent.setup();
    expect(calls(itemsPick.name)).toHaveLength(0);
    // opened (a click, nothing typed): the first products are listed at once, no typing needed
    await user.click(screen.getByRole('combobox', { name: 'Produit' }));
    expect(await screen.findByRole('option', { name: 'Tige filetée M8' })).toBeInTheDocument();
    expect(screen.getAllByRole('option')).toHaveLength(PICK_LIMIT);
    expect(calls(itemsPick.name)).toEqual([{ name: 'items.pick', input: { text: '', limit: 20 } }]);
    await user.type(screen.getByRole('combobox', { name: 'Produit' }), 'TEST-0042{Enter}');
    await waitFor(() => expect(picked).toEqual({ value: ITEMS[41]!.id, label: ITEMS[41]!.name }));
    expect(screen.getByRole('combobox', { name: 'Produit' })).toHaveValue(ITEMS[41]!.name);
  });
});

describe('useItemName (saved lines)', () => {
  it('20 lines on screen = ONE items.names call; an unknown id gives "" (the line keeps its description)', async () => {
    const { wrapper, calls } = setup([fixture(itemsNames, (i) => ITEMS.filter((x) => i.ids.includes(x.id)).map((x) => ({ id: x.id, code: x.code, name: x.name })))]);
    const ids = [...ITEMS.slice(0, 20).map((i) => i.id), uuid(9999)];
    function Lines() {
      return (
        <ul>
          {ids.map((id) => <Line key={id} id={id} />)}
        </ul>
      );
    }
    function Line({ id }: { id: string }) {
      const name = useItemName(id);
      return <li data-testid={id}>{name}</li>;
    }
    render(<Lines />, { wrapper });
    await waitFor(() => expect(screen.getByTestId(ITEMS[19]!.id)).toHaveTextContent(ITEMS[19]!.name));
    expect(screen.getByTestId(uuid(9999))).toHaveTextContent('');
    expect(calls(itemsNames.name)).toHaveLength(1);
    expect((calls(itemsNames.name)[0]!.input as { ids: string[] }).ids).toHaveLength(21);
  });
});

describe('lookups and write scopes (query.ts)', () => {
  it('vat.rates and units.list: 20 line rows mounting one after the other ask each ONCE', async () => {
    const { wrapper, calls } = setup([fixture(vatRates, [{ rateBp: 2000, label: null, active: true }]), fixture(unitsList, [{ id: UNIT, code: 'Unité', icon: null }])]);
    function Row() {
      useOp(vatRates, {});
      useOp(unitsList, {});
      return null;
    }
    function Rows() {
      const [n, setN] = useState(1);
      return (
        <>
          {Array.from({ length: n }, (_, i) => <Row key={i} />)}
          <button type="button" onClick={() => setN(n + 1)}>
            {'+'}
          </button>
        </>
      );
    }
    render(<Rows />, { wrapper });
    const user = userEvent.setup();
    await waitFor(() => expect(calls(vatRates.name)).toHaveLength(1));
    for (let i = 0; i < 19; i++) await user.click(screen.getByRole('button', { name: '+' }));
    await new Promise((r) => setTimeout(r, 50));
    expect(calls(vatRates.name)).toHaveLength(1);
    expect(calls(unitsList.name)).toHaveLength(1);
  });

  it("'document' keeps the shell and the catalogue lookups; { only } refreshes just its reads; 'all' everything", async () => {
    for (const kept of ['me.permissions', 'me.company', 'plan.status', 'notices.mine', 'vat.rates', 'units.list', 'items.list', 'items.pick', 'items.packaging', 'items.names']) expect(refreshes('document', kept), kept).toBe(false);
    for (const fresh of ['quotes.get', 'quotes.list', 'customers.list', 'activities.my_summary', 'checks.waiting', 'chatter.thread', 'items.get', 'stock.items']) expect(refreshes('document', fresh), fresh).toBe(true);
    const scope = { only: ['price_lists.', 'prices.'] };
    expect(refreshes(scope, 'price_lists.get')).toBe(true);
    expect(refreshes(scope, 'prices.for_line')).toBe(true);
    expect(refreshes(scope, 'quotes.get')).toBe(false);
    expect(refreshes('all', 'vat.rates')).toBe(true);

    const queryClient = createQueryClient();
    queryClient.setQueryData(['vat.rates', {}], []);
    queryClient.setQueryData(['quotes.get', { quoteId: 'q' }], null);
    await refreshAfterWrite(queryClient, 'document');
    expect(queryClient.getQueryState(['vat.rates', {}])?.isInvalidated).toBe(false);
    expect(queryClient.getQueryState(['quotes.get', { quoteId: 'q' }])?.isInvalidated).toBe(true);
    await refreshAfterWrite(queryClient);
    expect(queryClient.getQueryState(['vat.rates', {}])?.isInvalidated).toBe(true);
  });
});
