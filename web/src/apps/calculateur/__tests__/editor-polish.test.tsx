// Calculateur screen polish (shots review 2026-12-05): one menu per line instead of three text buttons, « Fabriqué »,
// real plurals in « Calcul incomplet », the big price with a margin slider and the pricing form behind « Plus d'options »,
// the métreur's « À chiffrer » (sent once, the sentence about the responsable shown once), and the phone wizard asking one
// measure per screen and showing the lines as cards.
import { calcAskPrice, calcGet, calcPriceSet, type CalcEstimate } from '@erp/contract';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import '../../../i18n';
import '../../../i18n/ns/calc';
import { CalcEditor } from '../editor';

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
const metreurView = (o: Partial<CalcEstimate> = {}) =>
  estimate({ canPrice: false, canSell: false, rateBp: null, costCentimes: null, priceCentimes: null, minMarginBp: null,
    lines: estimate().lines.map((l) => ({ ...l, unitCostCentimes: null, costSource: null, costCentimes: null, priceCentimes: null })), ...o });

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

describe('desktop (owner)', () => {
  it('explains unit rounding while keeping the full total for 5 pieces', () => {
    show(estimate({ frozen: true, priceCentimes: 289667, keyUnit: { unit: 'piece', from: 'quantite' }, published: { quantite: '5' } }));
    expect(document.querySelector('.o-calc-bigprice__value')!.textContent).toMatch(/2\s?896,67\sDH/);
    expect(document.querySelector('.o-calc-bigprice__key')!.textContent).toMatch(/579,33\sDH/);
    expect(screen.getByText(/calculé à partir du total HT, puis arrondi au centime/)).toBeVisible();
    expect(screen.getByRole('button', { name: 'Nouvelle version' })).toHaveClass('o-btn--secondary');
  });

  it('keeps the rounding note off a calculation without a key unit', () => {
    show(estimate());
    expect(screen.queryByText(/arrondi au centime/)).toBeNull();
  });

  it('shows only the request for pricing while the seller has a weight and no price', () => {
    show(estimate({
      canPrice: false, costCentimes: null, rateBp: null, quoteHtCentimes: null,
      priceCentimes: null, targetHtCentimes: null, keyUnit: { unit: 'kg', from: 'poids' }, published: { poids: '1.12' },
    }));
    expect(document.querySelector('.o-calc-bigprice__value')).toHaveTextContent('À chiffrer');
    expect(document.querySelector('.o-calc-bigprice__key')).toBeNull();
    expect(screen.queryByText(/arrondi au centime/)).toBeNull();
  });

  it('one menu per line holds « Article du stock », « Prix depuis mes achats », « Enlever »; no loose text buttons', async () => {
    show(estimate());
    expect(screen.queryByRole('button', { name: 'Enlever' })).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Actions de la ligne « Profilé IPE 200 »' }));
    expect(screen.getAllByRole('menuitem').map((m) => m.textContent)).toEqual(['Article du stock', 'Prix depuis mes achats', 'Enlever']);
    // a labour line has no stock item to pick
    await userEvent.keyboard('{Escape}');
    await userEvent.click(screen.getByRole('button', { name: 'Actions de la ligne « Soudeur »' }));
    expect(screen.getAllByRole('menuitem').map((m) => m.textContent)).toEqual(['Prix depuis mes achats', 'Enlever']);
  });

  it('« Fabriqué » on the manufactured line only; the red dot word on the missing price; real plural in « Calcul incomplet »', () => {
    show(estimate());
    const rows = screen.getAllByRole('row');
    const steel = rows.find((r) => r.id === 'calc-line-l1')!;
    const weld = rows.find((r) => r.id === 'calc-line-l2')!;
    expect(within(steel).getByText('Fabriqué')).toBeTruthy();
    expect(within(weld).queryByText('Fabriqué')).toBeNull();
    expect(within(weld).getByText('Prix manquant')).toBeTruthy();
    expect(screen.getByText('Calcul incomplet : 1 prix manquant.')).toBeTruthy();
    // where the figures come from, in plain words (no « Formule / Tarif » pill)
    expect(within(steel).getByText('quantité tapée')).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/\(s\)/);
  });

  it('Résultat: big price, a margin slider that sends the rate on release, and the pricing form behind « Plus d\'options »', async () => {
    callOp.mockResolvedValue({ revision: 5 });
    show(estimate());
    expect(document.querySelector('.o-calc-bigprice__value')!.textContent).toMatch(/1\s?560,00\sDH/);
    const slider = screen.getByRole('slider', { name: /Marge \(% du prix de vente\)/ });
    expect(slider.getAttribute('value') ?? (slider as HTMLInputElement).value).toBe('20');
    const more = screen.getByText("Plus d'options").closest('details')!;
    expect(more.open).toBe(false);
    expect(within(more).getByText('Remise au client (%)')).toBeTruthy();
    expect(within(more).getByText('Coefficient (sur le coût)')).toBeTruthy();
    // per-section options stacked: the « Le client voit » select under its label, the rate box with its « % »
    const sec = more.querySelector('.o-calc-secopts li') as HTMLElement;
    expect(within(sec).getByRole('combobox', { name: 'Le client voit' })).toBeTruthy();
    expect(within(sec).getByRole('textbox', { name: 'Marge (%)' }).closest('.o-calc-suffix')!.textContent).toContain('%');
    await userEvent.click(screen.getByRole('button', { name: '30 %' }));
    expect(callOp).toHaveBeenCalledWith(calcPriceSet, expect.objectContaining({ id: 'e1', revision: 4, rateBp: 3000 }));
  });
});

describe('the seller (calc.price without « Voir les coûts », #456)', () => {
  it('sees the sale price and its options and the quote button, never a cost, a margin, a rate or the slider', () => {
    granted = new Set(['calc.use', 'calc.price', 'sales.manage']);
    show(estimate({
      canPrice: false, canSell: true, rateBp: null, costCentimes: null, minMarginBp: null, minJobPriceCentimes: null,
      sections: estimate().sections.map((x) => ({ ...x, rateBp: null, unitCostCentimes: null, costCentimes: null })),
      lines: estimate().lines.map((l) => ({ ...l, unitCostCentimes: null, costSource: null, costCentimes: null })),
    }));
    expect(document.querySelector('.o-calc-bigprice__value')!.textContent).toMatch(/1\s?560,00\sDH/);
    expect(screen.queryByRole('slider')).toBeNull();
    expect(screen.queryByText('Coefficient (sur le coût)')).toBeNull();
    expect(screen.queryByRole('textbox', { name: 'Marge (%)' })).toBeNull();
    expect(screen.queryByText('Marge')).toBeNull();
    const more = screen.getByText("Plus d'options").closest('details')!;
    expect(within(more).getByText('Remise au client (%)')).toBeTruthy();
    expect(screen.getByRole('button', { name: /devis/i })).toBeTruthy();
  });
});

describe('the métreur (calc.use only)', () => {
  beforeEach(() => {
    granted = new Set(['calc.use']);
  });

  it('« À chiffrer » sends once to the owner; the sentence about the responsable is shown once', async () => {
    callOp.mockResolvedValue({ activityId: '00000000-0000-4000-8000-000000000001', alreadyAsked: false });
    show(metreurView());
    expect(screen.getAllByText('Les prix et la marge sont faits par le responsable.')).toHaveLength(1);
    expect(screen.queryByRole('slider')).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'À chiffrer : envoyer au responsable' }));
    expect(callOp).toHaveBeenCalledWith(calcAskPrice, expect.objectContaining({ id: 'e1', lang: 'fr' }));
    expect(await screen.findByText(/Envoyé au responsable/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'À chiffrer : envoyer au responsable' })).toBeNull();
  });

  it('already sent (priceAsked): no button, the state in words; « Fabriqué » still shows (a flag, no figure)', () => {
    show(metreurView({ priceAsked: true }));
    expect(screen.queryByRole('button', { name: /À chiffrer/ })).toBeNull();
    expect(screen.getByText(/Envoyé au responsable/)).toBeTruthy();
    expect(screen.getByText('Fabriqué')).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/DH/);
  });

  it('a frozen calculation offers no send', () => {
    show(metreurView({ frozen: true, status: 'sent' }));
    expect(screen.queryByRole('button', { name: /À chiffrer/ })).toBeNull();
  });
});

describe('phone wizard', () => {
  it('Mesures asks one question per screen, then the lines come as cards with one « Modifier »', async () => {
    phoneScreen(true);
    const variables = [
      { key: 'longueur', labelFr: 'Longueur', labelAr: 'الطول', unit: 'm', value: '40', position: 1 },
      { key: 'largeur', labelFr: 'Largeur', labelAr: 'العرض', unit: 'm', value: '20', position: 2 },
    ];
    show(estimate({ variables }));
    const steps = screen.getByRole('navigation', { name: 'Étapes du calcul' });
    expect(within(steps).getAllByRole('button').map((b) => b.textContent)).toEqual(['1Mesures', '2Lignes', '3Tarifs', '4Résultat', '5Devis']);
    expect(screen.getByText('Question 1 sur 2')).toBeTruthy();
    expect(screen.getByRole('textbox', { name: 'Longueur' })).toBeTruthy();
    expect(screen.queryByRole('textbox', { name: 'Largeur' })).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Suivant' }));
    expect(screen.getByText('Question 2 sur 2')).toBeTruthy();
    expect(screen.getByRole('textbox', { name: 'Largeur' })).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Précédent' }));
    expect(screen.getByText('Question 1 sur 2')).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Suivant' }));
    await userEvent.click(screen.getByRole('button', { name: 'Suivant' }));
    // Lignes: cards, no input box until « Modifier »
    const cards = document.querySelectorAll('.o-calc-lc');
    expect(cards).toHaveLength(2);
    expect(within(cards[0] as HTMLElement).queryByRole('textbox')).toBeNull();
    await userEvent.click(within(cards[1] as HTMLElement).getByRole('button', { name: 'Mettre le prix' }));
    expect(within(cards[1] as HTMLElement).getByRole('textbox', { name: 'Coût unitaire (DH)' })).toBeTruthy();
  });
});

describe('Calculateur Bureau styles', () => {
  it('scopes Bureau rules to data-bureau="page", preserves 48x48 phone touch targets, and fits long sale prices', async () => {
    const { readFileSync } = await import('node:fs');
    const { join } = await import('node:path');
    const css = readFileSync(join(process.cwd(), 'src/apps/calculateur/calc.css'), 'utf8');
    expect(css).toMatch(/html\[data-customer\]\s+\.o-calc\[data-bureau="page"\]/);
    expect(css).toMatch(/@media\s*\(width\s*<\s*48em\)[\s\S]*--o-calc-touch:\s*var\(--mo-s-10\)/);
    expect(css).toMatch(/@media\s*\(width\s*<\s*48em\)[\s\S]*min-block-size:\s*var\(--mo-s-10\)/);
    expect(css).toMatch(/@media\s*\(width\s*<\s*48em\)[\s\S]*min-inline-size:\s*var\(--mo-s-10\)/);
    expect(css).toMatch(/\.o-calc-bigprice\s*\{\s*container-type:\s*inline-size;\s*\}/);
  });
});
