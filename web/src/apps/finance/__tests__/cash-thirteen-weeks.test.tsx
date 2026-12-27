import { moneyCashThirteenWeeks, simulateCash, type CashProjection, type CashProjectionLine } from '@erp/contract';
import { QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, it } from 'vitest';
import { createClient } from '../../../api/client';
import { ApiProvider, createQueryClient } from '../../../api/query';
import { failure, fixture, fixtureTransport, type FixtureEntry } from '../../../api/transport';
import { setLanguage } from '../../../i18n';
import { addDays } from '../../pointage/logic';
import { CashThirteenWeeks } from '../CashThirteenWeeks';

const op = moneyCashThirteenWeeks;
const date = (n: number) => addDays('2026-02-05', n);
const tax: CashProjectionLine = {
  kind: 'vat', id: null, label: null, reference: '2026-01', due: date(23),
  direction: 'out', centimes: '10001', estimate: true,
};
function scenario(bank = true): CashProjection {
  const balance = (n: number) => bank ? (n < 23 ? '10000' : '-1') : null;
  return {
    state: 'ready', basis: bank ? 'ready' : 'bank', payroll: false, vat: true, bankDay: bank ? date(0) : null,
    opening: bank ? { centimes: '10000', rows: [{ kind: 'bank', date: date(0), label: 'Atlas', centimes: '10000' }] } : null,
    firstWith: bank ? date(23) : null, firstWithout: bank ? date(23) : null,
    excluded: [
      { ...tax, kind: 'customer_invoice_late', direction: 'in', reference: 'FA-9', due: date(-1), centimes: '9007199254740993', estimate: false },
      { ...tax, kind: 'cheque_in', direction: 'in', reference: 'CH-8', due: null, centimes: '888', estimate: false },
    ],
    weeks: Array.from({ length: 13 }, (_, i) => ({
      from: date(i * 7), to: date(i * 7 + 6), in: null, out: i === 3 ? tax.centimes : null,
      with: balance(i * 7 + 6), without: balance(i * 7 + 6),
      days: Array.from({ length: 7 }, (_, j) => {
        const n = i * 7 + j;
        return { day: date(n), with: balance(n), without: balance(n), rows: n === 23 ? [tax] : [] };
      }),
    })),
  };
}
function show(...entries: FixtureEntry[]) {
  const transport = fixtureTransport(entries);
  const client = createQueryClient();
  render(<QueryClientProvider client={client}><ApiProvider client={createClient(transport)}><CashThirteenWeeks /></ApiProvider></QueryClientProvider>);
  return { user: userEvent.setup(), client, transport };
}
afterEach(async () => {
  cleanup();
  await setLanguage('fr');
});

it('opens the first negative day, isolates late and undated evidence and labels the tax estimate', async () => {
  const { user, transport } = show(fixture(op, scenario()));
  const card = await screen.findByRole('region', { name: 'Prévision de trésorerie (13 semaines)' });
  const first = within(card).getAllByRole('button', { name: /Semaine 4.*28\/02\/2026.*-0,01\sDH/ });
  expect(first).toHaveLength(2);
  await user.click(first[0]!);
  const day = card.querySelector('[data-day="2026-02-28"]')!;
  expect(day).toBeVisible();
  expect(day).toHaveFocus();
  expect(day).toHaveTextContent('TVA 2026-01');
  expect(day).toHaveTextContent('100,01 DH');
  expect(day).toHaveTextContent('estimé d’après les saisies en cours');
  expect(day).not.toHaveTextContent('FA-9');
  expect(day).not.toHaveTextContent('CH-8');
  await user.click(screen.getByText(/Solde de départ/));
  expect(screen.getByText('Atlas')).toBeVisible();
  await user.click(screen.getByText(/Échéances passées/));
  expect(screen.getByText('FA-9')).toBeVisible();
  expect(screen.getByText('CH-8')).not.toBeVisible();
  await user.click(screen.getByText(/Sans échéance,/));
  expect(screen.getByText('CH-8')).toBeVisible();
  expect(transport.calls.map(x => x.input)).toEqual([{}]);
});

it('shows dated movements without projecting a starting balance from missing bank data', async () => {
  const { user } = show(fixture(op, scenario(false)));
  expect(await screen.findByText(/Solde bancaire manquant/)).toBeVisible();
  expect(screen.queryByText(/Solde de départ/)).toBeNull();
  expect(screen.queryByText(/Première fin de journée/)).toBeNull();
  await user.click(screen.getByText('Voir les 13 semaines'));
  expect(screen.getByText(/Semaine 4/)).toBeVisible();
  expect(screen.queryByText('0,00 DH')).toBeNull();
});

it('keeps Western digits and exact centimes in the Arabic proof', async () => {
  await setLanguage('ar');
  const { user } = show(fixture(op, scenario()));
  const card = await screen.findByRole('region', { name: 'توقعات الخزينة (13 أسبوعًا)' });
  expect(document.documentElement.dir).toBe('rtl');
  await user.click(screen.getByText(/مبالغ متأخرة/));
  expect(screen.getByText('\u206690 071 992 547 409,93 DH\u2069')).toBeVisible();
  expect(screen.getByText('\u206690 071 992 547 409,93 DH\u2069')).toHaveAttribute('dir', 'ltr');
  expect(card).not.toHaveTextContent(/[٠-٩۰-۹]/);
});

it('retries failed reads and shows no card or figures when access is revoked', async () => {
  const { user, client } = show(failure(op, 500, 'internal'), failure(op, 403, 'forbidden_role'));
  expect(await screen.findByRole('alert')).toHaveTextContent('Impossible de lire la prévision.');
  await user.click(screen.getByRole('button', { name: 'Réessayer' }));
  expect(await screen.findByText('Cette page n’est pas disponible pour votre compte.')).toHaveAttribute('role', 'status');
  expect(screen.queryByRole('alert')).toBeNull();
  await waitFor(() => expect(client.isFetching()).toBe(0));
  expect(screen.queryByRole('region')).toBeNull();
  expect(screen.queryByText(/DH/)).toBeNull();
});

it('uses the first minimum, preserves huge centime totals and refuses unknown closes and dates', () => {
  const data = scenario();
  const input = { date: date(0), frequency: 'weekly' as const, centimes: '9007199254740993' };
  expect(simulateCash(data, input)).toMatchObject({
    totalCentimes: '117093590311632909',
    with: { before: { date: date(23), centimes: '-1' }, after: { date: date(84), centimes: '-117093590311632910' } },
  });
  expect(simulateCash(data, { ...input, date: date(90) })).toMatchObject({ dates: [date(90)] });
  for (const n of [-1, 91]) expect(simulateCash(data, { ...input, date: date(n) })).toEqual({ state: 'outside' });
  for (const centimes of ['0', '-1', '1.2', '1e3']) expect(() => simulateCash(data, { ...input, centimes })).toThrow();
  data.weeks[5]!.days[0]!.without = null;
  expect(simulateCash(data, input)).toEqual({ state: 'unavailable' });
});

it('accepts keyboard input and opens the proof, excludes past and undated entries and never writes', async () => {
  const { user, transport } = show(fixture(op, scenario()));
  const toggle = await screen.findByText('Simuler un achat ou une embauche');
  await user.click(toggle);
  const panel = within(toggle.closest('details')!);
  const amount = panel.getByRole('textbox', { name: /Montant par paiement/ });
  await user.tab();
  await user.tab();
  expect(amount).toHaveFocus();
  expect(panel.getByText('5 février 2026')).toBeVisible();
  await user.keyboard('12,34');
  const after = panel.getAllByText(/^Après/)[0]!;
  expect(after).toHaveTextContent('-12,35 DH');
  expect(after).toHaveTextContent('28/02/2026');
  await user.click(after);
  const proof = within(after.closest('details')!);
  expect(await proof.findByText(/Sortie simulée/)).toHaveTextContent('12,34 DH');
  expect(proof.getByText(/TVA/)).toBeVisible();
  expect(proof.queryByText('FA-9')).toBeNull();
  expect(proof.queryByText('CH-8')).toBeNull();
  await user.click(proof.getByText(/Solde de départ/));
  expect(proof.getByText('Atlas')).toBeVisible();
  await user.selectOptions(panel.getByRole('combobox'), 'weekly');
  const total = panel.getByText(/^Sorties simulées/);
  expect(total).toHaveTextContent('160,42 DH');
  await user.click(total);
  expect(within(total.closest('details')!).getAllByRole('listitem')).toHaveLength(13);
  await user.clear(amount);
  await user.type(amount, '0');
  expect(panel.getByText(/montant positif/)).toBeVisible();
  expect(panel.queryByText(/^Après/)).toBeNull();
  expect(transport.calls.map(c => c.input)).toEqual([{}]);
}, 20_000);

it('explains missing balances without substituting zero and never asks for an amount', async () => {
  const { user } = show(fixture(op, scenario(false)));
  const toggle = await screen.findByText('Simuler un achat ou une embauche');
  await user.click(toggle);
  const panel = within(toggle.closest('details')!);
  expect(panel.getByText(/sans soldes journaliers complets/)).toBeVisible();
  expect(panel.queryByRole('textbox')).toBeNull();
  expect(panel.queryByText(/DH/)).toBeNull();
});

it('accepts Arabic digits while rendering the simulation with Western digits in RTL', async () => {
  await setLanguage('ar');
  const { user } = show(fixture(op, scenario()));
  const toggle = await screen.findByText('محاكاة شراء أو توظيف');
  await user.click(toggle);
  const panel = within(toggle.closest('details')!);
  expect(panel.getByText('5 فبراير 2026')).toBeVisible();
  const amount = panel.getByRole('textbox');
  const typed = '\u0661\u0662\u066b\u0663\u0664';
  await user.type(amount, typed);
  expect(amount).toHaveValue(typed);
  await user.tab();
  expect(amount).toHaveValue('12,34');
  expect(panel.getAllByText(/^بعد المحاكاة/)[0]).toHaveTextContent('-12,35 DH');
  expect(panel.getByText(/^مجموع الأداءات/)).toHaveTextContent('12,34 DH');
  expect(document.documentElement.dir).toBe('rtl');
});
