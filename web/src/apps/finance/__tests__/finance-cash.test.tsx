import { accountingDashboard, cashForecastGet, type WeeklyMoneyRow } from '@erp/contract';
import { QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it } from 'vitest';
import { createClient } from '../../../api/client';
import { ApiProvider, createQueryClient } from '../../../api/query';
import { failure, fixture, fixtureTransport, type FixtureEntry } from '../../../api/transport';
import '../../../i18n/ns/accueil';
import { dashboardFor, OWNER } from '../../accueil/fixtures';
import { companyServer } from '../../fixtures';
import { FinanceCash, nextWeek } from '../FinanceCash';
import { weekForecast } from '../fixtures';
import { daysUntil, recordLink } from '../week';

const today = '2026-12-15';
const forecast = weekForecast(today);
function show(enabled: boolean, ...entries: FixtureEntry[]) {
  const transport = fixtureTransport([...entries, ...companyServer({ cashForecast: enabled })]);
  const client = createQueryClient();
  render(
    <QueryClientProvider client={client}>
      <ApiProvider client={createClient(transport)}>
        <MemoryRouter><FinanceCash today={today} /></MemoryRouter>
      </ApiProvider>
    </QueryClientProvider>,
  );
  return transport;
}

afterEach(cleanup);

describe('Finance cash', () => {
  it('keeps recorded balances separate from agreed receipts and payments, excluding day eight', async () => {
    const transport = show(true, fixture(cashForecastGet, forecast));
    const panel = await screen.findByRole('region', { name: 'Trésorerie' });
    expect(panel).toHaveTextContent('12 500,00 DH');
    expect(panel).toHaveTextContent('186 400,00 DH');
    expect(panel).toHaveTextContent('Au 05/12/2026');
    expect(panel).toHaveTextContent('Relevé à actualiser');
    expect(panel).toHaveTextContent('15/12/2026 – 21/12/2026');
    expect(panel).toHaveTextContent('1 000,11 DH');
    expect(panel).toHaveTextContent('2 800,07 DH');
    expect(panel).toHaveTextContent('Encaissements incertains exclus');
    expect(panel).not.toHaveTextContent('799,95 DH');
    await userEvent.setup().click(panel.querySelector('summary')!);
    expect(within(panel).getAllByRole('row')).toHaveLength(8);
    expect(panel).not.toHaveTextContent('22/12/2026');
    expect(transport.calls.filter(c => c.name === cashForecastGet.name).map(c => c.input)).toEqual([{ days: 7 }]);
    expect(transport.calls.some(c => c.name === accountingDashboard.name)).toBe(false);
  });

  it('never substitutes zero for missing bank data or fetches a disabled forecast', async () => {
    const transport = show(false, fixture(accountingDashboard, { ...dashboardFor(OWNER),
      cash: { cashCentimes: 98765, bankCentimes: null, bankAsOf: null } }));
    const panel = await screen.findByRole('region');
    expect(panel).toHaveTextContent('987,65 DH');
    expect(panel).toHaveTextContent('Solde non renseigné');
    expect(panel).not.toHaveTextContent('0,00 DH');
    expect(panel).not.toHaveTextContent('Entrées prévues');
    expect(transport.calls.some(c => c.name === cashForecastGet.name)).toBe(false);
  });

  it('allows a failed forecast to be retried without replacing it with a different source', async () => {
    const transport = show(true, failure(cashForecastGet, 500, 'internal'), fixture(cashForecastGet, forecast));
    await userEvent.setup().click(await screen.findByRole('button', { name: 'Réessayer' }));
    expect(await screen.findByRole('region')).toHaveTextContent('Les 7 prochains jours');
    expect(transport.calls.some(c => c.name === accountingDashboard.name)).toBe(false);
  });

  it('rejects incomplete, repeated or outdated forecast days', () => {
    expect(nextWeek(forecast, '2026-12-16')).toBeNull();
    expect(nextWeek({ ...forecast, days: forecast.days.slice(1) }, today)).toBeNull();
    expect(nextWeek({ ...forecast, days: [forecast.days[1]!, ...forecast.days.slice(1)] }, today)).toBeNull();
  });
});

describe('Finance records', () => {
  it('uses company dates across year and DST boundaries', () => {
    expect(daysUntil('2026-12-31', '2027-01-01')).toBe(1);
    expect(daysUntil('2026-03-30', '2026-03-28')).toBe(-2);
    expect(daysUntil(today, today)).toBe(0);
  });

  it('resolves both directions of payments, and withholds unauthorized and plan-locked records', () => {
    const row: WeeklyMoneyRow = { source: 'payment', id: '10000000-0000-4000-8000-000000000009',
      reference: 'LCN-8', status: 'recorded', party: 'Atlas', centimes: '10000', dueDate: today };
    const grants = new Set(OWNER);
    expect(recordLink('incoming', row, grants)).toBe('/a/comptabilite/paiements/' + row.id);
    expect(recordLink('outgoing', row, grants)).toBe('/a/comptabilite/paiements-fournisseurs/' + row.id);
    expect(recordLink('bills', { ...row, source: 'bill' }, grants)).toBe('/a/comptabilite/factures-fournisseurs/' + row.id);
    expect(recordLink('late', { ...row, source: 'invoice' }, new Set())).toBeNull();
    const issued = { ...row, source: 'issued' as const };
    expect(recordLink('outgoing', issued, grants)).toBe('/a/comptabilite/cheques-emis?instrument=' + row.id);
    expect(recordLink('outgoing', issued, new Set([...OWNER, 'plan-locked:pro']))).toBeNull();
  });
});
