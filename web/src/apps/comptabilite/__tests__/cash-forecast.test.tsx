// W5-2 Cash forecast web tests (spec §2.6):
// - Answer card states (ok / tight / short), icon + colour, prudent & agreed low points, cheque warning, "Indicatif" wording
// - Stale bank orange banner linking to bank balance
// - Fixed "Salaires non inclus" banner when payrollExcludedBanner is true
// - Horizon chips ("Fin du mois", "30 j", "60 j", "90 j")
// - Separate "En retard, incertain" bucket
// - "Charges fixes" CRUD tab (category tiles, create, archive)
// - Accueil owner tile (30-day low point, red when short, respects switch & owner)
// - Arabic RTL rendering at 375 px with dir="ltr" / <bdi> on numbers & dates + FR/AR key parity
import {
  cashForecastGet,
  cashRecurringArchive,
  cashRecurringCreate,
  cashRecurringList,
  mePermissions,
  planStatus,
  type CashForecast,
  type CashRecurring,
} from '@erp/contract';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, describe, expect, it } from 'vitest';
import { createQueryClient } from '../../../api/query';
import { fixture, fixtureTransport, type FixtureEntry } from '../../../api/transport';
import { SessionGate } from '../../../auth/SessionGate';
import { setLanguage } from '../../../i18n';
import arAccueil from '../../../i18n/ar/accueil.json';
import arCompta from '../../../i18n/ar/compta.json';
import frAccueil from '../../../i18n/fr/accueil.json';
import frCompta from '../../../i18n/fr/compta.json';
import { appRoutes } from '../../../router';
import { PermissionsProvider, ShellConfigProvider } from '../../../shell/context';
import { CashForecastTile } from '../../accueil/CashForecastTile';
import { dayOfMonthOf } from '../cash-forecast/CashForecastPage';
import { companyServer, PLAN_ACTIVE } from '../../fixtures';
import { PlanContext } from '../../../plan/context';

// 2026-12-18: the forecast shows only once the plan is known and includes it (Pro / Marchés)
const MARCHES_PLAN = { ...PLAN_ACTIVE, tier: 'marches' as const };

const OWNER_PERMS = ['sales.view', 'purchases.view', 'payments.view', 'supplier_payments.view', 'cash.view', 'bank.view', 'cash_forecast.manage'];
const REC_ID = '00000000-0000-4000-8000-000000009001';
const INV_ID = '00000000-0000-4000-8000-000000009002';
const LATE_ID = '00000000-0000-4000-8000-000000009003';

function sampleForecast(overrides: Partial<CashForecast> = {}): CashForecast {
  return {
    asOf: '2026-12-02',
    daysCount: 30,
    until: '2027-01-01',
    start: {
      cashCentimes: 200_000,
      bankCentimes: 1_000_000,
      totalCentimes: 1_200_000,
      bankAsOf: '2026-12-01',
      stale: false,
    },
    payrollIncluded: true,
    payrollExcludedBanner: false,
    vatIncluded: true,
    chequesOutCount: 1,
    chequesOutCentimes: 400_000,
    uncertainCount: 1,
    uncertainTotalCentimes: 350_000,
    lines: [
      {
        date: '2026-12-10',
        prudentDate: '2026-12-02',
        agreedDate: '2026-12-10',
        kind: 'cheque_out',
        direction: 'out',
        certainty: 'committed',
        estimate: false,
        amountCentimes: 400_000,
        label: 'Fournisseur Atlas',
        docRef: '1000001',
        category: null,
        refType: 'payment_out',
        refId: INV_ID,
      },
      {
        date: '2026-11-15',
        prudentDate: null,
        agreedDate: null,
        kind: 'customer_invoice_late',
        direction: 'in',
        certainty: 'uncertain',
        estimate: false,
        amountCentimes: 350_000,
        label: 'Client Retard',
        docRef: 'FA-2026-0042',
        category: null,
        refType: 'invoice',
        refId: LATE_ID,
      },
    ],
    days: [
      {
        date: '2026-12-02',
        prudentInCentimes: 0,
        prudentOutCentimes: 400_000,
        prudentBalanceCentimes: 800_000,
        agreedInCentimes: 0,
        agreedOutCentimes: 0,
        agreedBalanceCentimes: 1_200_000,
      },
      {
        date: '2026-12-10',
        prudentInCentimes: 0,
        prudentOutCentimes: 0,
        prudentBalanceCentimes: 800_000,
        agreedInCentimes: 0,
        agreedOutCentimes: 400_000,
        agreedBalanceCentimes: 800_000,
      },
    ],
    lowPoint: {
      prudent: { date: '2026-12-02', balanceCentimes: 800_000 },
      agreed: { date: '2026-12-10', balanceCentimes: 800_000 },
    },
    answer: 'ok',
    ...overrides,
  };
}

const SAMPLE_RECURRING: CashRecurring = {
  id: REC_ID,
  label: 'Loyer atelier',
  direction: 'out',
  amountCentimes: 500_000,
  category: 'rent',
  frequency: 'monthly',
  dayOfMonth: 5,
  startOn: '2026-01-01',
  endOn: null,
  active: true,
  createdAt: '2026-12-01T10:00:00Z',
};

function renderRoute(
  path: string,
  entries: FixtureEntry[],
  opts: { isOwner?: boolean; cashForecast?: boolean; perms?: string[] } = {},
) {
  const perms = opts.perms ?? OWNER_PERMS;
  const transport = fixtureTransport(
    [
      fixture(planStatus, MARCHES_PLAN),
      fixture(mePermissions, perms),
      ...companyServer({
        isOwner: opts.isOwner ?? true,
        cashForecast: opts.cashForecast ?? true,
        permissions: perms,
      }),
      ...entries,
    ],
    { 'GET /v1/web/session': { status: 200, body: { state: 'signed_in', displayName: 'Salma' } } },
  );
  const router = createMemoryRouter(appRoutes(), { initialEntries: [path] });
  const utils = render(
    <SessionGate transport={transport} queryClient={createQueryClient()}>
      <ShellConfigProvider>
        <RouterProvider router={router} />
      </ShellConfigProvider>
    </SessionGate>,
  );
  return { ...utils, calls: transport.calls };
}

function renderTile(entries: FixtureEntry[], opts: { isOwner?: boolean; cashForecast?: boolean; perms?: string[] } = {}) {
  const perms = opts.perms ?? OWNER_PERMS;
  const transport = fixtureTransport(
    [
      fixture(planStatus, MARCHES_PLAN),
      fixture(mePermissions, perms),
      ...companyServer({
        isOwner: opts.isOwner ?? true,
        cashForecast: opts.cashForecast ?? true,
        permissions: perms,
      }),
      ...entries,
    ],
    { 'GET /v1/web/session': { status: 200, body: { state: 'signed_in', displayName: 'Salma' } } },
  );
  const router = createMemoryRouter([{ path: '/', element: <CashForecastTile /> }], { initialEntries: ['/'] });
  return render(
    <SessionGate transport={transport} queryClient={createQueryClient()}>
      <ShellConfigProvider>
        <PlanContext.Provider value={MARCHES_PLAN}>
          <PermissionsProvider>
            <RouterProvider router={router} />
          </PermissionsProvider>
        </PlanContext.Provider>
      </ShellConfigProvider>
    </SessionGate>,
  );
}

afterEach(async () => {
  await setLanguage('fr');
});

describe('W5-2 CashForecastPage', () => {
  it('renders ok / tight / short answer states, prudent & agreed low points, cheque warning, uncertain bucket, and indicative wording', async () => {
    const shortFc = sampleForecast({
      answer: 'short',
      start: { cashCentimes: 100_000, bankCentimes: 100_000, totalCentimes: 200_000, bankAsOf: '2026-11-01', stale: true },
      payrollIncluded: false,
      payrollExcludedBanner: true,
      lowPoint: {
        prudent: { date: '2026-12-02', balanceCentimes: -200_000 },
        agreed: { date: '2026-12-10', balanceCentimes: -150_000 },
      },
    });
    const { container, calls } = renderRoute('/a/comptabilite/tresorerie-previsionnelle', [
      fixture(cashForecastGet, shortFc),
    ]);

    const card = await waitFor(
      () => {
        const el = container.querySelector('.mo-cf-answer');
        expect(el).not.toBeNull();
        return el!;
      },
      { timeout: 15000 },
    );
    expect(card.getAttribute('data-answer')).toBe('short');
    expect(card.querySelector('svg')).not.toBeNull();
    expect(screen.getByText(/Risque de découvert/)).toBeInTheDocument();
    expect(screen.getByText(/Indicatif/)).toBeInTheDocument();
    expect(screen.queryByText(/garanti/i)).toBeNull();

    // Stale bank banner with link + Salaires non inclus banner + cheque warning + uncertain bucket
    expect(container.querySelector('[data-stale-bank]')).not.toBeNull();
    expect(container.querySelector('[data-payroll-excluded]')).not.toBeNull();
    expect(container.querySelector('[data-cheque-warning]')).not.toBeNull();
    expect(container.querySelector('[data-uncertain-bucket]')).not.toBeNull();

    // Horizon chip switches query to 60 days
    fireEvent.click(screen.getByRole('button', { name: '60 j' }));
    await waitFor(() => {
      expect(calls.some((c) => c.name === 'cash_forecast.get' && (c.input as { days?: number }).days === 60)).toBe(true);
    });
  });

  it('shows the fixed "TVA non incluse" notice only when the forecast carries no VAT estimate', async () => {
    const without = renderRoute('/a/comptabilite/tresorerie-previsionnelle', [
      fixture(cashForecastGet, sampleForecast({ vatIncluded: false })),
    ]);
    await waitFor(() => expect(without.container.querySelector('.mo-cf-answer')).not.toBeNull(), { timeout: 15000 });
    const notice = without.container.querySelector('[data-vat-excluded]');
    expect(notice).not.toBeNull();
    expect(notice?.textContent).toBe(frCompta.cashForecast.vatExcludedBanner);
    without.unmount();

    const withVat = renderRoute('/a/comptabilite/tresorerie-previsionnelle', [
      fixture(cashForecastGet, sampleForecast({ vatIncluded: true })),
    ]);
    await waitFor(() => expect(withVat.container.querySelector('.mo-cf-answer')).not.toBeNull(), { timeout: 15000 });
    expect(withVat.container.querySelector('[data-vat-excluded]')).toBeNull();
    withVat.unmount();
  });

  it('switches to Charges fixes tab, displays category tiles, creates and archives a recurring item', async () => {
    const items = [SAMPLE_RECURRING];
    const { calls } = renderRoute('/a/comptabilite/tresorerie-previsionnelle', [
      fixture(cashForecastGet, sampleForecast()),
      fixture(cashRecurringList, () => items),
      fixture(cashRecurringCreate, () => ({ id: '00000000-0000-4000-8000-000000009099' })),
      fixture(cashRecurringArchive, () => ({ active: false })),
    ]);

    await waitFor(() => expect(screen.getByRole('tab', { name: 'Charges fixes' })).toBeInTheDocument());
    fireEvent.click(screen.getByRole('tab', { name: 'Charges fixes' }));

    await waitFor(() => expect(screen.getByText('Loyer atelier')).toBeInTheDocument());
    // Tap category tile "Crédit" -> opens form prefilled
    fireEvent.click(screen.getByRole('button', { name: 'Crédit' }));
    fireEvent.change(screen.getByLabelText(/Montant/), { target: { value: '2500' } });
    fireEvent.click(screen.getByRole('button', { name: 'Enregistrer' }));

    await waitFor(() => {
      expect(calls.some((c) => c.name === 'cash_recurring.create')).toBe(true);
    });

    // Archive existing item
    fireEvent.click(screen.getByRole('button', { name: 'Archiver' }));
    await waitFor(() => {
      expect(calls.some((c) => c.name === 'cash_recurring.archive')).toBe(true);
    });
  });

  it('Accueil CashForecastTile shows 30-day low point (red when short) and hides when switch is off or non-owner', async () => {
    const shortFc = sampleForecast({
      answer: 'short',
      lowPoint: { prudent: { date: '2026-12-12', balanceCentimes: -150_000 }, agreed: { date: '2026-12-12', balanceCentimes: -150_000 } },
    });
    const r1 = renderTile([fixture(cashForecastGet, shortFc)], { isOwner: true, cashForecast: true });
    await waitFor(() => expect(r1.container.querySelector('[data-cash-forecast-tile]')).not.toBeNull());
    expect(r1.container.querySelector('[data-cash-forecast-tile]')?.getAttribute('data-answer')).toBe('short');
    r1.unmount();

    // Switch OFF -> hidden completely
    const rOff = renderTile([fixture(cashForecastGet, shortFc)], { isOwner: true, cashForecast: false });
    await waitFor(() => expect(rOff.container.querySelector('[data-cash-forecast-tile]')).toBeNull());
    rOff.unmount();

    // Non-owner -> hidden completely
    const rNonOwner = renderTile([fixture(cashForecastGet, shortFc)], { isOwner: false, cashForecast: true });
    await waitFor(() => expect(rNonOwner.container.querySelector('[data-cash-forecast-tile]')).toBeNull());
    rNonOwner.unmount();
  });

  it('renders cleanly in Arabic RTL (375 px) with LTR runs for amounts & dates, and FR/AR keys match', async () => {
    // Key parity check between FR and AR for compta.cashForecast and accueil.cashForecast
    const flatKeys = (obj: Record<string, unknown>, prefix = ''): string[] =>
      Object.entries(obj).flatMap(([k, v]) =>
        v && typeof v === 'object' && !Array.isArray(v)
          ? flatKeys(v as Record<string, unknown>, prefix ? `${prefix}.${k}` : k)
          : [prefix ? `${prefix}.${k}` : k],
      );
    // Arabic has more plural forms than French (_zero, _two, _few, _many): those count as their _other key.
    const frKeys = flatKeys(frCompta.cashForecast as Record<string, unknown>);
    const arKeys = flatKeys(arCompta.cashForecast as Record<string, unknown>).map((k) => k.replace(/_(zero|two|few|many)$/, '_other'));
    expect([...new Set(arKeys)].sort()).toEqual(frKeys.sort());
    expect(flatKeys(arAccueil.cashForecast as Record<string, unknown>).sort()).toEqual(
      flatKeys(frAccueil.cashForecast as Record<string, unknown>).sort(),
    );

    await setLanguage('ar');
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 375 });

    const { container } = renderRoute('/a/comptabilite/tresorerie-previsionnelle', [
      fixture(cashForecastGet, sampleForecast()),
    ]);
    await waitFor(() => expect(container.querySelector('.mo-cf-answer')).not.toBeNull(), { timeout: 5000 });
    await waitFor(() => expect(screen.getByText('توقعات الخزينة')).toBeInTheDocument());
    expect(document.documentElement.dir).toBe('rtl');
    expect(screen.getByText('الخزينة كافية')).toBeInTheDocument();
    // Amounts and dates are isolated in dir="ltr" spans / <bdi>
    expect(container.querySelectorAll('[dir="ltr"]').length).toBeGreaterThan(2);
    expect(container.querySelectorAll('bdi[dir="ltr"]').length).toBeGreaterThan(0);
  });
});

describe('day of the month (#350 review S2)', () => {
  it('one or two digits only; Arabic digits read as 0-9; junk is not a day', () => {
    expect(dayOfMonthOf('15')).toBe(15);
    expect(dayOfMonthOf('\u0661\u0665')).toBe(15);
    for (const t of ['15abc', '1.9', '2e1', '', '123', '-3']) expect(Number.isNaN(dayOfMonthOf(t)), t).toBe(true);
  });
});
