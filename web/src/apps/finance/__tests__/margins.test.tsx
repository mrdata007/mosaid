import { moneyMargins as op, marginPermissions, type MarginDetail } from '@erp/contract';
import { QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, it } from 'vitest';
import { createClient } from '../../../api/client';
import { ApiProvider, createQueryClient } from '../../../api/query';
import { failure, fixture, fixtureTransport, type FixtureEntry } from '../../../api/transport';
import { setLanguage } from '../../../i18n';
import { grantsAction } from '../../registry';
import { FINANCE } from '../app';
import { Margins } from '../Margins';

const id = '00000000-0000-4000-8000-000000000001';
const base = { id, date: '2026-04-01', reference: 'F-001', quantity: null, minutes: null, amount: null };
function show(detail: MarginDetail) {
  return showEntries(fixture(op, input => input.id ? detail : op.output.parse({
    state: 'list', scopes: ['site','price','product'], items: [{ id, name: 'Atlas' }], more: false,
  })));
}
function showEntries(...entries: FixtureEntry[]) {
  const transport = fixtureTransport(entries);
  render(<QueryClientProvider client={createQueryClient()}><ApiProvider client={createClient(transport)}>
    <Margins />
  </ApiProvider></QueryClientProvider>);
  return userEvent.setup();
}
afterEach(async () => { cleanup(); await setLanguage('fr'); });

it('announces a failed read in Arabic, then retries without exposing revoked details', async () => {
  await setLanguage('ar');
  const user = showEntries(failure(op, 500, 'internal'), failure(op, 403, 'forbidden_role'));
  expect(await screen.findByRole('alert')).toHaveTextContent('تعذّر تحميل بيانات الهوامش.');
  await user.click(screen.getByRole('button', { name: 'إعادة المحاولة' }));
  expect(await screen.findByText('هذه الصفحة غير متاحة لحسابك.')).toHaveAttribute('role', 'status');
  expect(screen.queryByRole('alert')).toBeNull();
  expect(screen.queryByRole('region')).toBeNull();
});

it('requires both the company capability and the right to see costs', () => {
  const grants = new Set<string>(marginPermissions);
  expect(grantsAction(grants, FINANCE.actions.marges!)).toBe(false);
  grants.add('finance:exposure');
  expect(grantsAction(grants, FINANCE.actions.marges!)).toBe(true);
  grants.delete('costs.view');
  expect(grantsAction(grants, FINANCE.actions.marges!)).toBe(false);
});

it('opens signed credits and labour evidence, with no floating point conversion', async () => {
  const user = show({
    state: 'detail', basis: 'ht', unit: null, name: 'Atlas', issues: [],
    sales: '9007199254740994', costs: '1', margin: '9007199254740993',
    rows: [{ ...base, kind: 'sale', centimes: '9007199254740995' },
      { ...base, kind: 'credit', reference: 'AV-1', centimes: '-1' },
      { ...base, kind: 'labour', reference: null, centimes: '1', minutes: '75' }],
  });
  await user.click(await screen.findByRole('button', { name: 'Atlas' }));
  expect(await screen.findByText('90 071 992 547 409,93 DH')).toBeVisible();
  await user.click(screen.getByText(/Ventes nettes/));
  expect(screen.getByText('AV-1')).toBeVisible();
  expect(screen.getByText('-0,01 DH')).toBeVisible();
  await user.click(screen.getByText(/Coûts documentés/));
  await user.click(screen.getAllByText(/Main-d’œuvre/)[0]!);
  expect(screen.getByText('15')).toBeVisible();
});

it('withholds a missing material valuation and rejects an unexplained margin', async () => {
  const detail: MarginDetail = {
    state: 'detail', basis: 'ht', unit: null, name: 'Atlas', issues: ['unpriced'],
    sales: '101', costs: null, margin: null,
    rows: [{ ...base, kind: 'sale', centimes: '101' }, { ...base, kind: 'material', centimes: null }],
  };
  expect(op.output.safeParse({ ...detail, costs: '0', margin: '101', issues: [] }).success).toBe(false);
  const user = show(detail);
  await user.click(await screen.findByRole('button', { name: 'Atlas' }));
  await user.click(await screen.findByText(/Coûts documentés/));
  expect(screen.getAllByText(/Matières et ajustements/)[0]).toHaveTextContent('Non disponible');
  expect(screen.queryByText('0,00 DH')).toBeNull();
});

it('displays the base unit and source amount in Arabic', async () => {
  await setLanguage('ar');
  const user = show({
    state: 'detail', basis: 'ht', unit: 'kg', name: 'Atlas', issues: [],
    sales: null, costs: null, margin: null,
    rows: [{ ...base, kind: 'price', centimes: '30001', quantity: '200', amount: '60002' }],
  });
  await user.click(await screen.findByRole('button', { name: 'أثمان الشراء' }));
  await user.click(await screen.findByRole('button', { name: 'Atlas' }));
  expect(await screen.findByText('\u2066300,01 DH\u2069')).toHaveAttribute('dir','ltr');
  expect(screen.getByText('\u2066600,02 DH\u2069')).toBeVisible();
  expect(screen.getByText('kg')).toBeVisible();
  expect(document.documentElement.dir).toBe('rtl');
});
