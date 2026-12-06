// Flow gaps (SaaSFrame review 2026-12-06): the quote confirmation with « Ouvrir le devis », the empty calculation without a red
// margin, « Voir la ligne » that opens the line and puts the cursor in its price box, and every model shown when no trade is chosen.
import { calcGet, calcHome, calcQuotePreview, calcToQuote, type CalcEstimate } from '@erp/contract';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setLanguage } from '../../../i18n';
import '../../../i18n/ns/calc';
import { CalcEditor } from '../editor';
import { isEmptyCalc } from '../logic';
import { Home as CalcHome } from '../page';

const callOp = vi.fn();
const reads = new Map<string, unknown>();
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
vi.mock('../pdf', () => ({ CalcPdfActions: () => null }));
vi.mock('../../../shell/context', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../../shell/context')>();
  return { ...real, usePermissions: () => new Set(['calc.use', 'calc.price', 'purchase_prices.view', 'sales.manage']) };
});

const line = (o: Record<string, unknown>) => ({
  id: 'l2', sectionId: 's1', position: 1, kind: 'labour', costCategory: 'labour', label: 'Main-d’œuvre', unit: 'h', itemId: null, itemName: null,
  libraryRowId: null, libraryRowCode: null, rateId: null, rateKey: null, libraryKey: null, inputs: {}, inputLabels: {}, refValues: {},
  qtyTyped: '16', qtyFormula: null, qtyOrigin: 'typed', wasteBp: 0, step: null, publishes: null, publishesBasis: 'net', percentBase: null,
  qtyNet: '16', qty: '16', state: 'active', errorCode: null, errorDetail: null, costMissing: true,
  unitCostCentimes: null, costBasis: 1, costSource: null, costSourceAt: null, costSourceRef: null, percentBp: null, rateBp: null,
  costCentimes: null, priceCentimes: null, manufactured: false, ...o,
});
const estimate = (o: Partial<CalcEstimate> = {}): CalcEstimate => ({
  id: 'e1', rootId: 'e1', version: 1, revision: 4, title: 'Hangar', customerId: null, customerName: null, templateKey: 'libre', templateVersion: 1,
  picture: 'libre', origin: 'calculateur', state: 'draft', status: 'draft', frozen: false, frozenAt: null, quoteId: null, quoteStatus: null, quoteNumber: null,
  openQuotes: 0, openQuoteIds: [], quoteOutOfDate: false, pricingMode: 'margin', discountBp: 0, priceRounding: 0, vatRateBp: 2000, customerMode: 'by_section',
  customerLabel: null, customerUnit: null, customerQtyFrom: null, keyUnit: null, rateKeys: [], variables: [], groups: [],
  sections: [{ id: 's1', groupId: null, position: 1, title: 'Structure', mode: 'lines', priceNo: null, unit: null, qty: null, customerMode: 'detail', customerUnit: null,
    customerQtyFrom: null, vatRateBp: null, rateBp: null, unitCostCentimes: null, costCentimes: null, unitPriceCentimes: null, priceCentimes: null }],
  lines: [line({})],
  published: {}, linesToFix: 0, costsMissing: 1, canPrice: true, canSell: true, priceAsked: false, rateBp: 2000, targetHtCentimes: null, costCentimes: null, priceCentimes: null,
  minMarginBp: 1500, minJobPriceCentimes: null, quoteHtCentimes: null, ...o,
}) as CalcEstimate;
const preview = (o: Record<string, unknown> = {}) => ({
  lines: [], htCentimes: 100_000, vatCentimes: 20_000, ttcCentimes: 120_000, targetHtCentimes: null, exact: true, belowMinimumMargin: false, checks: [], blockers: [], ...o,
});

function show(e: CalcEstimate, p = preview()) {
  reads.set(calcGet.name, e);
  reads.set(calcQuotePreview.name, p);
  render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter>
        <CalcEditor id={e.id} />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  callOp.mockReset();
  reads.clear();
  window.scrollTo = vi.fn() as unknown as typeof window.scrollTo;
  Element.prototype.scrollIntoView = vi.fn();
  Object.defineProperty(window, 'matchMedia', { configurable: true, value: undefined });
});
afterEach(async () => {
  cleanup();
  await setLanguage('fr', document, '');
});

describe('N2: empty calculation', () => {
  it('isEmptyCalc is true only with no cost and no price', () => {
    expect(isEmptyCalc(0, 0)).toBe(true);
    expect(isEmptyCalc(0, 100)).toBe(false);
    expect(isEmptyCalc(100, 0)).toBe(false);
  });
  it('shows « Ajoutez les prix pour voir la marge », never the red « Marge trop basse »', () => {
    show(estimate());
    expect(screen.getByText('Ajoutez les prix pour voir la marge')).toBeTruthy();
    expect(screen.queryByText(/Marge trop basse/)).toBeNull();
    expect(document.querySelector('.o-calc-light')!.getAttribute('data-tone')).toBe('neutral');
  });
  it('a priced calculation under the minimum still shows the red word', () => {
    show(estimate({ costCentimes: 100_000, priceCentimes: 105_000 }));
    expect(screen.getByText(/Marge trop basse/)).toBeTruthy();
  });
  it('Arabic wording, Western digits', async () => {
    await setLanguage('ar', document, '');
    show(estimate());
    expect(screen.getByText('أضف الأسعار لترى الهامش')).toBeTruthy();
  });
});

describe('N3: « Voir la ligne » goes to the price box', () => {
  it('scrolls to the line and puts the cursor in its price field', async () => {
    show(estimate(), preview({ checks: [{ code: 'unpriced', lineId: 'l2' }] }));
    await userEvent.click(screen.getByRole('link', { name: /Voir « Main-d’œuvre »/ }));
    expect(Element.prototype.scrollIntoView).toHaveBeenCalled();
    await waitFor(() => {
      const box = document.querySelector('#calc-line-l2 input[data-price-field]');
      expect(box).toBeTruthy();
      expect(document.activeElement).toBe(box);
    });
  });
  it('on the phone it goes to the lines screen, opens the card and focuses the price box', async () => {
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      value: (q: string) => ({ matches: true, media: q, addEventListener: () => {}, removeEventListener: () => {} }),
    });
    show(estimate({ variables: [] }), preview({ checks: [{ code: 'unpriced', lineId: 'l2' }] }));
    await userEvent.click(screen.getByRole('button', { name: /Devis/ }));
    expect(document.querySelector('#calc-line-l2')).toBeNull();
    await userEvent.click(screen.getByRole('link', { name: /Voir « Main-d’œuvre »/ }));
    await waitFor(() => {
      const box = document.querySelector('#calc-line-l2 input[data-price-field]');
      expect(box).toBeTruthy();
      expect(document.activeElement).toBe(box);
    });
  });
});

describe('quote confirmation', () => {
  it('after « Faire le devis » shows the confirmation and « Ouvrir le devis » to the created quote', async () => {
    callOp.mockResolvedValue({ quoteId: 'q-123', revision: 5 });
    show(estimate({ costsMissing: 0, costCentimes: 100_000, priceCentimes: 125_000 }));
    expect(screen.queryByText('Le devis est fait.')).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Faire le devis' }));
    expect(callOp).toHaveBeenCalledWith(calcToQuote, expect.objectContaining({ id: 'e1' }));
    const done = await screen.findByText('Le devis est fait.');
    const open = done.closest('.o-calc-done')!.querySelector('a')!;
    expect(open.textContent).toBe('Ouvrir le devis');
    expect(open.getAttribute('href')).toMatch(/\/q-123$/);
  });
  it('no confirmation when the server refuses', async () => {
    callOp.mockRejectedValue(new Error('boom'));
    show(estimate({ costsMissing: 0, costCentimes: 100_000, priceCentimes: 125_000 }));
    await userEvent.click(screen.getByRole('button', { name: 'Faire le devis' }));
    await waitFor(() => expect(callOp).toHaveBeenCalled());
    expect(screen.queryByText('Le devis est fait.')).toBeNull();
  });
});

describe('N4: no trade chosen', () => {
  const tile = (key: string, name: string, rank: 'free' | 'other') => ({
    id: `f0000000-0000-4000-8000-0000000000${key.length}${rank.length}`, key, version: 1, name: { fr: name, ar: name }, description: null, picture: key, industries: ['commun' as const], shipped: true, rank,
  });
  function home(templates: ReturnType<typeof tile>[]) {
    reads.set(calcHome.name, { orderedBy: 'none', recent: [], templates });
    render(
      <QueryClientProvider client={new QueryClient()}>
        <MemoryRouter initialEntries={[{ pathname: '/', state: { calcNew: { origin: 'ventes', customerId: null, customerName: null } } }]}>
          <CalcHome />
        </MemoryRouter>
      </QueryClientProvider>,
    );
  }
  it('shows every model tile, not only « Calcul libre »', () => {
    home([tile('libre', 'Calcul libre', 'free'), tile('peinture', 'Peinture', 'other'), tile('menuiserie', 'Menuiserie', 'other')]);
    expect(screen.getByRole('button', { name: /Calcul libre/ })).toBeTruthy();
    expect(screen.getByRole('button', { name: /Peinture/ })).toBeTruthy();
    expect(screen.getByRole('button', { name: /Menuiserie/ })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Autres métiers/ })).toBeNull();
  });
  it('with a trade chosen the others stay under « Autres métiers »', () => {
    home([tile('libre', 'Calcul libre', 'free'), { ...tile('charpente', 'Charpente', 'other'), rank: 'industry' as never }, tile('peinture', 'Peinture', 'other')]);
    expect(screen.queryByRole('button', { name: /Peinture/ })).toBeNull();
    expect(screen.getByRole('button', { name: /Autres métiers/ })).toBeTruthy();
  });
});
