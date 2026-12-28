// Live test 2026-12-14: typing a quantity then a price quickly (two fields, each saved when left) answered « Quelqu'un a
// modifié ce calcul » to a person working alone, and the price was lost. The saves of one calculation now wait for each
// other and the second one starts from the revision the first one answered; a change made by someone else still answers
// « stale »; a refused save keeps what was typed on screen.
import { calcCostsSet, calcGet, calcQuotePreview, calcSave, calcToQuote, type CalcEstimate } from '@erp/contract';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiFailure } from '../../../api/errors';
import '../../../i18n';
import '../../../i18n/ns/calc';
import { CalcEditor } from '../editor';
import { resetSaveQueues } from '../save-queue';

const callOp = vi.fn();
const reads = new Map<string, unknown>();
let granted = new Set<string>();
vi.mock('../../../api/query', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../../api/query')>();
  return {
    ...real,
    useApiClient: () => ({ callOp }),
    useOp: (op: { name: string }, _input: unknown, opts?: { enabled?: boolean }) => {
      const data = opts?.enabled === false ? undefined : reads.get(op.name);
      return { data, isPending: data === undefined && opts?.enabled !== false, isError: false, error: null, refetch: vi.fn() };
    },
  };
});
// the PDF buttons need a signed-in session; they have their own tests (pdf.test.tsx)
vi.mock('../pdf', () => ({ CalcPdfActions: () => null }));
vi.mock('../../../shell/context', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../../shell/context')>();
  return { ...real, usePermissions: () => granted };
});

const line = (o: Record<string, unknown>) => ({
  id: 'l1', sectionId: 's1', position: 1, kind: 'material', costCategory: 'material', label: 'Profilé IPE 200', unit: 'kg', itemId: null, itemName: null,
  libraryRowId: null, libraryRowCode: null, rateId: null, rateKey: null, libraryKey: null, inputs: {}, inputLabels: {}, refValues: {},
  qtyTyped: '120', qtyFormula: null, qtyOrigin: 'typed', wasteBp: 0, step: null, publishes: null, publishesBasis: 'net', percentBase: null,
  qtyNet: '120', qty: '120', state: 'active', errorCode: null, errorDetail: null, costMissing: false,
  unitCostCentimes: 1040, costBasis: 1, costSource: 'factory', costSourceAt: null, costSourceRef: null, percentBp: null, rateBp: null,
  costCentimes: 124_800, priceCentimes: 156_000, manufactured: true, ...o,
});
const estimate = (o: Partial<CalcEstimate> = {}): CalcEstimate => ({
  id: 'e1', rootId: 'e1', version: 1, revision: 4, title: 'Hangar 20 × 40', customerId: null, customerName: null, templateKey: 'charpente', templateVersion: 1,
  picture: 'charpente', origin: 'calculateur', state: 'draft', status: 'draft', frozen: false, frozenAt: null, quoteId: null, quoteStatus: null, quoteNumber: null,
  openQuotes: 0, openQuoteIds: [], quoteOutOfDate: false, pricingMode: 'margin', discountBp: 0, priceRounding: 0, vatRateBp: 2000, customerMode: 'by_section',
  customerLabel: null, customerUnit: null, customerQtyFrom: null, keyUnit: null, rateKeys: [], variables: [], groups: [],
  sections: [{ id: 's1', groupId: null, position: 1, title: 'Structure', mode: 'lines', priceNo: null, unit: null, qty: null, customerMode: 'detail', customerUnit: null,
    customerQtyFrom: null, vatRateBp: null, rateBp: null, unitCostCentimes: null, costCentimes: 124_800, unitPriceCentimes: null, priceCentimes: 156_000 }],
  lines: [
    line({}),
    line({ id: 'l2', position: 2, kind: 'labour', label: 'Soudeur', unit: 'h', qty: '16', qtyNet: '16', qtyTyped: '16', costMissing: true, unitCostCentimes: null,
      costSource: null, costCentimes: null, priceCentimes: null, manufactured: false }),
  ],
  published: {}, linesToFix: 0, costsMissing: 1, canPrice: true, canSell: true, priceAsked: false, rateBp: 2000, targetHtCentimes: null, costCentimes: 124_800, priceCentimes: 156_000,
  minMarginBp: 1500, minJobPriceCentimes: null, quoteHtCentimes: null, ...o,
}) as CalcEstimate;
function show(e: CalcEstimate) {
  reads.set(calcGet.name, e);
  render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter>
        <CalcEditor id={e.id} />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

function phoneScreen(on: boolean) {
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    value: on ? (q: string) => ({ matches: true, media: q, addEventListener: () => {}, removeEventListener: () => {} }) : undefined,
  });
}

beforeEach(() => {
  callOp.mockReset();
  reads.clear();
  granted = new Set(['calc.use', 'calc.price', 'purchase_prices.view', 'sales.manage']);
  phoneScreen(false);
  window.scrollTo = vi.fn() as unknown as typeof window.scrollTo;
});
afterEach(() => cleanup());

beforeEach(() => {
  callOp.mockReset();
  reads.clear();
  resetSaveQueues();
  granted = new Set(['calc.use', 'calc.price', 'purchase_prices.view', 'sales.manage']);
  phoneScreen(false);
  window.scrollTo = vi.fn() as unknown as typeof window.scrollTo;
});
afterEach(() => cleanup());

const weldRow = () => screen.getAllByRole('row').find((r) => r.id === 'calc-line-l2')!;
const steelRow = () => screen.getAllByRole('row').find((r) => r.id === 'calc-line-l1')!;
const later = <T,>() => {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const p = new Promise<T>((a, b) => { resolve = a; reject = b; });
  return { p, resolve, reject };
};

describe('saves of one calculation, one after the other', () => {
  it('« Faire le devis » pressed at once after a quantity: the quote is asked after the save, from its revision', async () => {
    const first = later<{ revision: number }>();
    callOp.mockImplementation((op: { name: string }) => (op.name === calcSave.name ? first.p : Promise.resolve({ quoteId: 'q1' })));
    reads.set(calcQuotePreview.name, { lines: [], htCentimes: 156_000, vatCentimes: 31_200, ttcCentimes: 187_200, targetHtCentimes: null, exact: true, belowMinimumMargin: false, checks: [], blockers: [] });
    show(estimate());
    const qty = within(weldRow()).getByRole('textbox', { name: 'Quantité' });
    await userEvent.clear(qty);
    await userEvent.type(qty, '10');
    await userEvent.click(screen.getByRole('button', { name: 'Faire le devis' })); // leaving the quantity saves it
    expect(callOp.mock.calls.map((c) => (c[0] as { name: string }).name)).toEqual([calcSave.name]);
    first.resolve({ revision: 5 });
    await waitFor(() => expect(callOp).toHaveBeenCalledTimes(2));
    expect(callOp.mock.calls[1]![0]).toBe(calcToQuote);
    expect(callOp.mock.calls[1]![1]).toMatchObject({ id: 'e1', revision: 5 });
  });

  it('« Faire le devis » with a save that fails: said beside the button, the cursor on the field, and no quote until it is saved', async () => {
    const first = later<{ revision: number }>();
    let save: () => Promise<unknown> = () => first.p;
    callOp.mockImplementation((op: { name: string }) => (op.name === calcSave.name ? save() : Promise.resolve({ quoteId: 'q1' })));
    reads.set(calcQuotePreview.name, { lines: [], htCentimes: 156_000, vatCentimes: 31_200, ttcCentimes: 187_200, targetHtCentimes: null, exact: true, belowMinimumMargin: false, checks: [], blockers: [] });
    show(estimate());
    const sent = () => callOp.mock.calls.map((c) => (c[0] as { name: string }).name);
    const qty = within(weldRow()).getByRole('textbox', { name: 'Quantité' });
    await userEvent.clear(qty);
    await userEvent.type(qty, '10');
    const make = screen.getByRole('button', { name: 'Faire le devis' });
    await userEvent.click(make);
    first.reject(new ApiFailure(0, 'network'));
    const unsaved = "Une modification n'est pas enregistrée. Corrigez-la ou réessayez.";
    expect(await screen.findByText(unsaved, { exact: false })).toBeTruthy();
    expect(qty).toHaveFocus();
    expect(qty).toHaveValue('10');
    expect(sent()).toEqual([calcSave.name]);
    // pressed again: leaving the field sends it again; still refused, still no quote
    save = () => Promise.reject(new ApiFailure(0, 'network'));
    await userEvent.click(make);
    await waitFor(() => expect(qty).toHaveFocus());
    expect(sent()).toEqual([calcSave.name, calcSave.name]);
    expect(screen.getByText(unsaved, { exact: false })).toBeTruthy();
    // the save goes through: the quote is made from it
    save = () => Promise.resolve({ revision: 5 });
    await userEvent.click(make);
    await waitFor(() => expect(sent()).toContain(calcToQuote.name));
    expect(callOp.mock.calls.at(-1)![1]).toMatchObject({ revision: 5 });
  });

  it('« Faire le devis » after a number that cannot be read: nothing is sent', async () => {
    callOp.mockResolvedValue({ quoteId: 'q1' });
    reads.set(calcQuotePreview.name, { lines: [], htCentimes: 156_000, vatCentimes: 31_200, ttcCentimes: 187_200, targetHtCentimes: null, exact: true, belowMinimumMargin: false, checks: [], blockers: [] });
    show(estimate());
    const qty = within(weldRow()).getByRole('textbox', { name: 'Quantité' });
    await userEvent.clear(qty);
    await userEvent.type(qty, 'dix');
    await userEvent.click(screen.getByRole('button', { name: 'Faire le devis' }));
    expect(await screen.findByText("Une modification n'est pas enregistrée.", { exact: false })).toBeTruthy();
    expect(callOp).not.toHaveBeenCalled();
    expect(qty).toHaveFocus();
  });

  it('quantity then price typed quickly: both saved, in order, the price starts from the revision the quantity answered', async () => {
    const first = later<{ revision: number }>();
    callOp.mockImplementation((op: { name: string }) => (op.name === calcSave.name ? first.p : Promise.resolve({ revision: 6 })));
    show(estimate());
    const row = weldRow();
    const qty = within(row).getByRole('textbox', { name: 'Quantité' });
    const cost = within(row).getByRole('textbox', { name: 'Coût unitaire (DH)' });
    await userEvent.clear(qty);
    await userEvent.type(qty, '10');
    await userEvent.click(cost); // leaving the quantity saves it
    await userEvent.type(cost, '50');
    await userEvent.tab(); // leaving the price saves it, while the quantity has not answered yet
    // the price waits: nothing sent but the quantity
    expect(callOp.mock.calls.map((c) => (c[0] as { name: string }).name)).toEqual([calcSave.name]);
    expect(callOp.mock.calls[0]![1]).toMatchObject({ id: 'e1', revision: 4, patch: { lines: { upsert: [{ id: 'l2', qtyTyped: '10' }] } } });
    first.resolve({ revision: 5 });
    await waitFor(() => expect(callOp).toHaveBeenCalledTimes(2));
    expect(callOp.mock.calls[1]![0]).toBe(calcCostsSet);
    expect(callOp.mock.calls[1]![1]).toEqual({ id: 'e1', revision: 5, lines: [{ lineId: 'l2', unitCostCentimes: 5000, costSource: 'typed' }] });
    expect(screen.queryByText(/Quelqu'un a modifié/)).toBeNull();
    expect(cost).toHaveValue('50');
  });

  it('two quick changes of the same line: the second keeps the first (the screen has not read it back yet)', async () => {
    const first = later<{ revision: number }>();
    callOp.mockImplementationOnce(() => first.p).mockResolvedValue({ revision: 6 });
    show(estimate());
    const row = steelRow();
    const qty = within(row).getByRole('textbox', { name: 'Quantité' });
    const label = within(row).getByRole('textbox', { name: 'Ligne' });
    await userEvent.clear(qty);
    await userEvent.type(qty, '130');
    await userEvent.click(label);
    await userEvent.clear(label);
    await userEvent.type(label, 'IPE 220');
    await userEvent.tab();
    first.resolve({ revision: 5 });
    await waitFor(() => expect(callOp).toHaveBeenCalledTimes(2));
    expect(callOp.mock.calls[1]![1]).toMatchObject({ revision: 5, patch: { lines: { upsert: [{ id: 'l1', qtyTyped: '130', label: 'IPE 220' }] } } });
  });

  it('a change made by someone else meanwhile is still refused and said; the typed price stays on screen', async () => {
    callOp.mockRejectedValue(new ApiFailure(409, 'stale'));
    show(estimate());
    const cost = within(weldRow()).getByRole('textbox', { name: 'Coût unitaire (DH)' });
    await userEvent.type(cost, '50');
    await userEvent.tab();
    expect(await screen.findByText("Quelqu'un a modifié ce calcul — rechargé, refaites votre changement.")).toBeTruthy();
    expect(callOp.mock.calls[0]![1]).toMatchObject({ revision: 4 });
    expect(cost).toHaveValue('50');
  });

  it('after a refused save the next save is still sent (the queue does not stay stuck) with the screen revision', async () => {
    callOp.mockRejectedValueOnce(new ApiFailure(0, 'network')).mockResolvedValue({ revision: 5 });
    show(estimate());
    const row = weldRow();
    const qty = within(row).getByRole('textbox', { name: 'Quantité' });
    const cost = within(row).getByRole('textbox', { name: 'Coût unitaire (DH)' });
    await userEvent.clear(qty);
    await userEvent.type(qty, '10');
    await userEvent.click(cost);
    await userEvent.type(cost, '50');
    await userEvent.tab();
    await waitFor(() => expect(callOp).toHaveBeenCalledTimes(2));
    expect(callOp.mock.calls[1]![1]).toMatchObject({ revision: 4, lines: [{ lineId: 'l2', unitCostCentimes: 5000 }] });
    expect(qty).toHaveValue('10');
  });
});
