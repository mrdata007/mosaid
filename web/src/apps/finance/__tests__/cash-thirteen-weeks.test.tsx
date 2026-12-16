import { moneyCashThirteenWeeks, type CashProjection, type CashProjectionLine } from '@erp/contract';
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
  expect(screen.getByText('90 071 992 547 409,93 DH')).toBeVisible();
  expect(screen.getByText('90 071 992 547 409,93 DH')).toHaveAttribute('dir', 'ltr');
  expect(card).not.toHaveTextContent(/[٠-٩۰-۹]/);
});

it('retries failed reads and shows no card or figures when access is revoked', async () => {
  const { user, client } = show(failure(op, 500, 'internal'), failure(op, 403, 'forbidden_role'));
  await user.click(await screen.findByRole('button', { name: /Réessayer/ }));
  await waitFor(() => expect(client.isFetching()).toBe(0));
  expect(screen.queryByRole('region')).toBeNull();
  expect(screen.queryByText(/DH/)).toBeNull();
});
