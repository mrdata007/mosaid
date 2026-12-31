// The cards of figures under an answer (MoneyCard.tsx): what each one shows, asks for, and says when there is nothing to show.
import { moneyCashThirteenWeeks, moneyMargins, moneyTaxSocial, type CashProjection, type TextChatCard } from '@erp/contract';
import { QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it } from 'vitest';
import { createClient } from '../../api/client';
import { ApiProvider, createQueryClient } from '../../api/query';
import { failure, fixture, fixtureTransport, type FixtureEntry } from '../../api/transport';
import { setLanguage } from '../../i18n';
import '../../i18n/ns/assistant';
import '../../i18n/ns/accueil';
import '../../i18n/ns/views';
import { SCREENS } from '../../apps/finance/screens';
import { CARD_SCREENS, MoneyCard } from '../MoneyCard';

const VILLA = '00000000-0000-4000-8000-000000000001';
const DEPOT = '00000000-0000-4000-8000-000000000002';
const NAMES = [{ id: VILLA, name: 'Villa Anfa' }, { id: DEPOT, name: 'Dépôt Salé' }];

function show(card: TextChatCard, ...entries: FixtureEntry[]) {
  const transport = fixtureTransport(entries);
  render(
    <QueryClientProvider client={createQueryClient()}>
      <ApiProvider client={createClient(transport)}><MemoryRouter><MoneyCard card={card} onLink={() => undefined} /></MemoryRouter></ApiProvider>
    </QueryClientProvider>,
  );
  return { user: userEvent.setup(), transport };
}
const text = () => (document.body.textContent ?? '').replace(/[\u00a0\u202f\u2066-\u2069]/g, ' ');

const margins: FixtureEntry = {
  op: moneyMargins,
  answer: (input) => {
    const { id, search } = input as { id: string | null; search: string };
    const data = id
      ? { state: 'detail', name: NAMES.find((x) => x.id === id)!.name, unit: null, basis: 'ht', sales: '100000', costs: '120050', margin: '-20050', issues: [], rows: [
          { kind: 'sale', id, reference: 'FA-1', date: '2026-12-01', centimes: '100000', minutes: null, quantity: null, amount: null },
          { kind: 'material', id, reference: null, date: null, centimes: '120050', minutes: null, quantity: null, amount: null }] }
      : { state: 'list', scopes: ['site', 'product'], more: false, items: NAMES.filter((x) => x.name.toLowerCase().includes(search.toLowerCase())) };
    return { status: 200, body: { data } };
  },
};

afterEach(async () => {
  cleanup();
  await setLanguage('fr');
});

describe('margin card', () => {
  it('one name found: its margin, sales and costs at once, a loss marked by its sign', async () => {
    show({ kind: 'margins', scope: 'site', search: 'villa' }, margins);
    expect(await screen.findByText('Villa Anfa')).toBeVisible();
    expect(text()).toMatch(/Marge sur le facturé\s*-200,50 DH/);
    expect(text()).toMatch(/Ventes nettes HT\s*1 000,00 DH/);
    expect(text()).toMatch(/Coûts documentés\s*1 200,50 DH/);
    expect(screen.getByRole('link', { name: 'Voir le détail' })).toHaveAttribute('href', '/a/finance/marges');
  });

  it('name not found: says so and offers the list; no name: asks to pick', async () => {
    const { user } = show({ kind: 'margins', scope: 'site', search: 'Chantier Villa' }, margins);
    expect(await screen.findByText(/Nom introuvable/)).toBeVisible();
    await user.click(await screen.findByRole('button', { name: 'Dépôt Salé' }));
    await waitFor(() => expect(text()).toContain('-200,50 DH'));
    cleanup();
    show({ kind: 'margins', scope: 'site', search: '' }, margins);
    expect(await screen.findByText('Choisissez dans la liste.')).toBeVisible();
  });

  it('no right or Finance off: one plain sentence, no figure; a failure can be tried again', async () => {
    show({ kind: 'margins', scope: 'site', search: '' }, failure(moneyMargins, 403, 'forbidden_role'));
    expect(await screen.findByText(/pas ouverts pour votre compte/)).toBeVisible();
    cleanup();
    show({ kind: 'margins', scope: 'site', search: '' }, fixture(moneyMargins, { state: 'off' }));
    expect(await screen.findByText(/pas ouverts pour votre compte/)).toBeVisible();
    cleanup();
    show({ kind: 'margins', scope: 'site', search: '' }, failure(moneyMargins, 500, 'internal'));
    expect(await screen.findByRole('button', { name: 'Réessayer' })).toBeVisible();
  });
});

const day = (n: number) => new Date(Date.UTC(2026, 11, 31 + n)).toISOString().slice(0, 10);
const forecast = (opening = true): CashProjection => {
  const level = (n: number) => (opening ? { with: n < 30 ? '500000' : '250000', without: n < 30 ? '100000' : '-70000' } : { with: null, without: null });
  return {
    state: 'ready', basis: opening ? 'ready' : 'bank', bankDay: null, payroll: false, vat: true,
    opening: opening ? { centimes: '500000', rows: [{ kind: 'cash', label: 'Caisse', date: day(0), centimes: '500000' }] } : null,
    firstWith: null, firstWithout: opening ? day(30) : null, excluded: [],
    weeks: Array.from({ length: 13 }, (_, i) => ({
      from: day(i * 7), to: day(i * 7 + 6), in: null, out: null, ...level(i * 7 + 6),
      days: Array.from({ length: 7 }, (_x, j) => ({ day: day(i * 7 + j), ...level(i * 7 + j), rows: [] })),
    })),
  };
};

describe('cash and VAT cards', () => {
  it('future cash: today, weeks 4, 8 and 13 with and without what customers owe, and the first day below zero', async () => {
    show({ kind: 'cash' }, fixture(moneyCashThirteenWeeks, forecast()));
    expect(await screen.findByText('Solde de départ')).toBeVisible();
    expect(text()).toMatch(/Semaine 4 · 27\/01\/2027\s*5 000,00 DH/);
    expect(text()).toMatch(/Semaine 13 · 31\/03\/2027\s*-700,00 DH/);
    expect(text()).toMatch(/sous zéro\s*Aucune sur les flux connus/);
    expect(text()).toMatch(/sous zéro\s*30\/01\/2027/);
    expect(text()).toContain('Paie non incluse.');
    expect(text()).not.toContain('TVA non incluse.');
  });

  it('future cash without a bank balance, or switched off: the reason, no invented balance', async () => {
    show({ kind: 'cash' }, fixture(moneyCashThirteenWeeks, forecast(false)));
    expect(await screen.findByText(/Solde bancaire manquant/)).toBeVisible();
    expect(text()).not.toContain('DH');
    cleanup();
    show({ kind: 'cash' }, fixture(moneyCashThirteenWeeks, { state: 'disabled' }));
    expect(await screen.findByText(/désactivée pour cette entreprise/)).toBeVisible();
  });

  it('VAT: the period, the difference, each rate and the date; asks to confirm the regime when unknown', async () => {
    const vat = { start: '2026-11-01', end: '2026-11-30', baseDate: '2026-12-31', period: 'monthly' as const, regime: 'debit' as const, estimate: '150000',
      rows: [{ side: 'collected' as const, rateBp: 2000, centimes: '200000' }, { side: 'deductible' as const, rateBp: 2000, centimes: '50000' }], declaration: null };
    show({ kind: 'vat' }, fixture(moneyTaxSocial, { state: 'ready', today: '2026-12-31', vat, cnss: null }));
    expect(await screen.findByText('Écart de TVA')).toBeVisible();
    expect(text()).toMatch(/01\/11\/2026 – 30\/11\/2026/);
    expect(text()).toMatch(/Écart de TVA\s*1 500,00 DH/);
    expect(text()).toMatch(/TVA collectée · 20 %\s*2 000,00 DH/);
    expect(text()).toContain('31/12/2026');
    cleanup();
    show({ kind: 'vat' }, fixture(moneyTaxSocial, { state: 'ready', today: '2026-12-31', vat: null, cnss: null }));
    expect(await screen.findByText(/à confirmer/)).toBeVisible();
  });
});

it('each card opens a page that exists', () => {
  for (const to of Object.values(CARD_SCREENS)) expect(Object.keys(SCREENS), to).toContain(to.split('/').at(-1));
});
