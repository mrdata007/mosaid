// Finance agent V1 web component tests: Accueil tile states, Letter page, Alerts page, Settings page.
import {
  companyDisableFinanceAgent,
  companyEnableFinanceAgent,
  financeAgentSettingsSave,
  financeAgentStatus,
  financeAlertsCount,
  financeAlertsDecide,
  financeAlertsGet,
  financeAlertsList,
  financeAlertsUnmute,
  financeOwnRules,
  financeOwnRuleSave,
  financeLettersLatest,
  financeLettersList,
  financeLettersMarkShared,
  mePermissions,
  type FinanceAlert,
  type FinanceLetter,
} from '@erp/contract';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { describe, expect, it, vi } from 'vitest';
import { createQueryClient } from '../../../api/query';
import { failure, fixture, fixtureTransport, type FixtureEntry } from '../../../api/transport';
import { SessionGate } from '../../../auth/SessionGate';
import '../../../i18n';
import { appRoutes } from '../../../router';
import { ShellConfigProvider } from '../../../shell/context';
import { companyServer } from '../../fixtures';
import { FinanceWeekTile } from '../../accueil/FinanceWeekTile';

const OWNER_PERMS = ['sales.view', 'purchases.view', 'payments.view', 'supplier_payments.view', 'cash.view', 'vat.view'];
const LETTER_ID = '00000000-0000-4000-8000-000000008001';
const ALERT_ID = '00000000-0000-4000-8000-000000008002';
const MUTE_ID = '00000000-0000-4000-8000-000000008003';

const SAMPLE_LETTER: FinanceLetter = {
  id: LETTER_ID,
  weekStart: '2026-11-16',
  weekEnd: '2026-11-22',
  createdAt: '2026-11-23T07:00:00Z',
  notEnoughData: false,
  sections: {
    cashFlow: {
      inTotalCentimes: 4_820_000,
      inCashCentimes: 1_820_000,
      inBankCentimes: 3_000_000,
      outTotalCentimes: 5_190_000,
      outSuppliersCashCentimes: 1_000_000,
      outSuppliersBankCentimes: 4_000_000,
      outExpensesCashCentimes: 190_000,
      outExpensesBankCentimes: 0,
    },
    cashPosition: { cashCentimes: 500_000, bankCentimes: 2_000_000, bankAsOf: '2026-11-01', bankStale: true },
    lateCustomers: { totalCount: 3, totalCentimes: 1_240_000, moreCount: 0, visibleForYou: false, top: [] },
    billsDue: { count: 0, totalCentimes: 0, moreCount: 0, top: [] },
    vat: { computed: false, reason: 'pending_documents', pendingCount: 3, source: 'none' },
    openAlertsCount: 1,
  },
  rendered: {
    fr: {
      title: 'Point de la semaine',
      asOfLine: 'Semaine arrêtée au dimanche 22/11',
      lines: ['Entrées : 48 200 DH, sorties : 51 900 DH.', 'TVA de la période (estimation) : Non calculé — 3 pièces à vérifier.'],
      shareText: 'Point de la semaine\nSemaine arrêtée au dimanche 22/11',
    },
    ar: {
      title: 'ملخص الأسبوع المالي',
      asOfLine: 'أسبوع موقوف يوم الأحد \u206622/11\u2069',
      lines: ['المداخيل: \u206648 200 د.م\u2069'],
      shareText: 'ملخص الأسبوع المالي',
    },
  },
};

const SAMPLE_ALERT: FinanceAlert = {
  id: ALERT_ID,
  rule: 'A3_cash_limit',
  severity: 'high',
  status: 'nouveau',
  detectedDay: '2026-11-22',
  createdAt: '2026-11-23T02:00:00Z',
  subjectType: 'supplier',
  links: [],
  supplierId: '00000000-0000-4000-8000-000000008020',
  supplierName: 'Fournisseur A',
  itemId: null,
  itemName: null,
  locationId: null,
  locationName: null,
  amountCentimes: 700_000,
  metrics: { excessCentimes: 200_000, periodKind: 'day' },
  decidedBy: null,
  decidedAt: null,
  reason: null,
  canDecide: true,
  isSelfActor: false,
  reasonRequired: true,
  canRequestBillCheck: false,
  summary: {
    fr: 'Paiements en espèces à Fournisseur A au-delà de la limite du jour (à vérifier avec votre comptable).',
    ar: 'أداءات نقدية للمورد Fournisseur A تجاوزت السقف.',
  },
};

const STATUS_ON = {
  available: true,
  enabled: true,
  isOwner: true,
  paused: false,
  pausedReason: null,
  letterWeekday: 1,
  vatRegime: 'encaissement' as const,
  vatPeriod: 'monthly' as const,
  vatDeadlineDay: null,
  vatConfirmedAt: null,
  runs: [
    {
      id: '00000000-0000-4000-8000-000000008090',
      kind: 'letter' as const,
      periodKey: 'week:2026-11-22',
      attempts: 1,
      status: 'ok' as const,
      startedAt: '2026-11-23T07:00:00Z',
      finishedAt: '2026-11-23T07:00:02Z',
      errorCode: null,
    },
  ],
  mutes: [
    {
      id: MUTE_ID,
      rule: 'A3_cash_limit' as const,
      supplierId: '00000000-0000-4000-8000-000000008020',
      supplierName: 'Fournisseur A',
      itemId: null,
      itemName: null,
      mutedBy: '00000000-0000-4000-8000-000000000002',
      mutedByName: 'Salma',
      mutedAt: '2026-11-22T10:00:00Z',
      reason: 'Justifié',
    },
  ],
};

function renderRoute(path: string, entries: FixtureEntry[], permissions = OWNER_PERMS) {
  const transport = fixtureTransport([fixture(mePermissions, permissions), ...companyServer(), ...entries], {
    'GET /v1/web/session': { status: 200, body: { state: 'signed_in', displayName: 'Salma' } },
  });
  const router = createMemoryRouter(appRoutes(), { initialEntries: [path] });
  const view = render(
    <SessionGate transport={transport} queryClient={createQueryClient()}>
      <ShellConfigProvider>
        <RouterProvider router={router} />
      </ShellConfigProvider>
    </SessionGate>,
  );
  return { calls: (name: string) => transport.calls.filter((c) => c.name === name), unmount: view.unmount };
}

describe('Finance agent V1 web screens', () => {
  it('FinanceWeekTile hides when flag is off and renders when enabled with letter', async () => {
    const tOff = fixtureTransport(
      [fixture(financeAgentStatus, { ...STATUS_ON, available: false, enabled: false })],
      { 'GET /v1/web/session': { status: 200, body: { state: 'signed_in', displayName: 'Salma' } } },
    );
    const routerOff = createMemoryRouter([{ path: '/', element: <FinanceWeekTile /> }]);
    const { unmount } = render(
      <SessionGate transport={tOff} queryClient={createQueryClient()}>
        <RouterProvider router={routerOff} />
      </SessionGate>,
    );
    await waitFor(() => expect(tOff.calls.some((c) => c.name === 'finance_agent.status')).toBe(true));
    expect(document.querySelector('[data-finance-week-tile]')).toBeNull();
    unmount();

    const tOn = fixtureTransport(
      [
        fixture(financeAgentStatus, STATUS_ON),
        fixture(financeLettersLatest, { letter: SAMPLE_LETTER }),
        fixture(financeAlertsCount, { count: 1 }),
      ],
      { 'GET /v1/web/session': { status: 200, body: { state: 'signed_in', displayName: 'Salma' } } },
    );
    const routerOn = createMemoryRouter([{ path: '/', element: <FinanceWeekTile /> }]);
    render(
      <SessionGate transport={tOn} queryClient={createQueryClient()}>
        <RouterProvider router={routerOn} />
      </SessionGate>,
    );
    expect(await screen.findByText('Semaine arrêtée au dimanche 22/11')).toBeTruthy();
    expect(document.querySelector('[data-finance-alert-badge]')).toBeTruthy();
  });

  it('FinanceLettersPage renders bank stale notice, VAT Non calculé link, and copies without wa.me', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    const { calls } = renderRoute('/a/comptabilite/lettres-finance', [
      fixture(financeAgentStatus, STATUS_ON),
      fixture(financeLettersList, { rows: [SAMPLE_LETTER], total: 1 }),
      fixture(financeLettersMarkShared, { ok: true }),
    ]);

    expect(await screen.findByText('Semaine arrêtée au dimanche 22/11', {}, { timeout: 10_000 })).toBeTruthy();
    expect(screen.getByText('Non calculée')).toBeTruthy();
    expect(document.querySelector('[data-bank-stale="true"]')).toBeTruthy();
    expect(document.querySelector('a[href*="wa.me"]')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Copier' }));
    await waitFor(() => expect(calls('finance_letters.mark_shared')).toHaveLength(1));
    expect(writeText).toHaveBeenCalledWith(SAMPLE_LETTER.rendered.fr.shareText);
  }, 15_000);

  it('FinanceAlertsPage decides alert and handles hidden alert id as not_found', async () => {
    const { calls } = renderRoute('/a/comptabilite/alertes-finance', [
      fixture(financeAgentStatus, STATUS_ON),
      fixture(financeAlertsList, { rows: [SAMPLE_ALERT], total: 1, overflow: [] }),
      fixture(financeAlertsGet, SAMPLE_ALERT),
      fixture(financeAlertsDecide, { id: ALERT_ID }),
    ]);

    expect(await screen.findByText(SAMPLE_ALERT.summary.fr, {}, { timeout: 10_000 })).toBeTruthy();
    const reasonBox = await screen.findByLabelText('Motif / note', {}, { timeout: 10_000 });
    fireEvent.change(reasonBox, { target: { value: 'Vérifié' } });
    fireEvent.click(screen.getByRole('button', { name: 'C’est normal' }));
    await waitFor(() => expect(calls('finance_alerts.decide')).toHaveLength(1));

    // Hidden alert id by query param -> not_found state
    renderRoute(`/a/comptabilite/alertes-finance?id=${ALERT_ID}`, [
      fixture(financeAgentStatus, STATUS_ON),
      fixture(financeAlertsList, { rows: [], total: 0, overflow: [] }),
      failure(financeAlertsGet, 404, 'not_found'),
    ]);
    await waitFor(() => expect(document.querySelector('[data-alert-not-found]')).toBeTruthy());
  });

  it('honest states: a failed alerts list shows an error with retry, never "no alerts"', async () => {
    const { calls } = renderRoute('/a/comptabilite/alertes-finance', [
      fixture(financeAgentStatus, STATUS_ON),
      ...[1, 2, 3].map(() => failure(financeAlertsList, 500, 'internal')),
      fixture(financeAlertsList, { rows: [SAMPLE_ALERT], total: 1, overflow: [] }),
      fixture(financeAlertsGet, SAMPLE_ALERT),
    ]);
    const retry = await screen.findByRole('button', { name: /Réessayer/ }, { timeout: 15_000 });
    expect(screen.queryByText('Aucune alerte')).toBeNull();
    const before = calls('finance_alerts.list').length;
    fireEvent.click(retry);
    await waitFor(() => expect(calls('finance_alerts.list').length).toBeGreaterThan(before));
    expect(await screen.findByText(SAMPLE_ALERT.summary.fr, {}, { timeout: 10_000 })).toBeTruthy();
  }, 30_000);

  it('honest states: a failed letters list shows an error with retry, never "no letter"', async () => {
    const { calls } = renderRoute('/a/comptabilite/lettres-finance', [
      fixture(financeAgentStatus, STATUS_ON),
      ...[1, 2, 3].map(() => failure(financeLettersList, 500, 'internal')),
      fixture(financeLettersList, { rows: [SAMPLE_LETTER], total: 1 }),
    ]);
    const retry = await screen.findByRole('button', { name: /Réessayer/ }, { timeout: 15_000 });
    expect(document.querySelector('[data-finance-letters]')).toBeTruthy();
    const before = calls('finance_letters.list').length;
    fireEvent.click(retry);
    await waitFor(() => expect(calls('finance_letters.list').length).toBeGreaterThan(before));
    expect(await screen.findByText('Semaine arrêtée au dimanche 22/11', {}, { timeout: 10_000 })).toBeTruthy();
  }, 30_000);

  it('FinanceSettingsPage toggles switch, confirms VAT regime, and lifts active mute', async () => {
    const { calls } = renderRoute('/a/comptabilite/reglages-finance', [
      fixture(financeAgentStatus, STATUS_ON),
      fixture(companyDisableFinanceAgent, { ok: true }),
      fixture(companyEnableFinanceAgent, { ok: true }),
      fixture(financeAgentSettingsSave, { ok: true }),
      fixture(financeAlertsUnmute, { id: MUTE_ID }),
    ]);

    expect(await screen.findByText('Réglages de l’agent financier')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Confirmer mon régime TVA' }));
    await waitFor(() => expect(calls('finance_agent.settings_save')).toHaveLength(1));

    fireEvent.click(screen.getByRole('button', { name: 'Réactiver' }));
    await waitFor(() => expect(calls('finance_alerts.unmute')).toHaveLength(1));

    fireEvent.click(screen.getByRole('button', { name: 'Désactiver' }));
    await waitFor(() => expect(calls('company.disable_finance_agent')).toHaveLength(1));
  });

  it('the owner sets, changes and clears their own limits; only what changed is sent, a wrong amount is not', async () => {
    const { calls } = renderRoute('/a/comptabilite/reglages-finance', [
      fixture(financeAgentStatus, STATUS_ON),
      fixture(financeOwnRules, [
        { rule: 'B1_bill', limitCentimes: 1_000_000 }, { rule: 'B2_expense', limitCentimes: null },
        { rule: 'B3_payment', limitCentimes: 2_500_050 }, { rule: 'B4_till', limitCentimes: null },
      ]),
      fixture(financeOwnRuleSave, { ok: true }),
    ]);
    const bill = await screen.findByLabelText<HTMLInputElement>(/facture fournisseur/);
    expect(bill.value).toBe('10000');
    expect(screen.getByLabelText<HTMLInputElement>(/paiement à un fournisseur/).value).toBe('25000,50');
    const card = document.querySelector('[data-own-rules]')!;
    const save = card.querySelector<HTMLButtonElement>('button[type=submit]')!;
    expect(save.disabled).toBe(true);
    const expense = screen.getByLabelText(/Une dépense/);
    for (const wrong of ['abc', '-5', '0,50']) {
      fireEvent.change(expense, { target: { value: wrong } });
      expect(card.querySelector('[role=alert]')?.textContent, wrong).toMatch(/Écrivez un montant/);
      expect(save.disabled).toBe(true);
    }
    fireEvent.change(expense, { target: { value: '5 000 DH' } });
    fireEvent.change(bill, { target: { value: '' } });
    expect(card.querySelector('[role=alert]')).toBeNull();
    fireEvent.click(save);
    await waitFor(() => expect(calls('finance_agent.own_rule_save')).toHaveLength(2));
    expect(calls('finance_agent.own_rule_save').map((c) => c.input)).toEqual([
      { rule: 'B1_bill', limitCentimes: null }, { rule: 'B2_expense', limitCentimes: 500_000 },
    ]);
  });

  it('A10: when finance agent is not available for the company, both Settings and Letters say so with no link', async () => {
    const unavailable = { ...STATUS_ON, available: false, enabled: false };
    const first = renderRoute('/a/comptabilite/reglages-finance', [fixture(financeAgentStatus, unavailable)]);
    expect(await screen.findByText("L'agent financier n'est pas encore disponible pour votre société.")).toBeTruthy();
    expect(screen.queryByRole('link', { name: 'Réglages de l’agent financier' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Activer' })).toBeNull();
    first.unmount();

    renderRoute('/a/comptabilite/lettres-finance', [fixture(financeAgentStatus, unavailable)]);
    expect(await screen.findByText("L'agent financier n'est pas encore disponible pour votre société.")).toBeTruthy();
    expect(screen.queryByRole('link', { name: 'Réglages de l’agent financier' })).toBeNull();
  });

  it('A10: when available is true but disabled, Letters keeps off text and owner link to settings', async () => {
    renderRoute('/a/comptabilite/lettres-finance', [
      fixture(financeAgentStatus, { ...STATUS_ON, available: true, enabled: false, isOwner: true }),
    ]);
    expect(await screen.findByText('L’agent financier est désactivé.')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Réglages' })).toHaveAttribute('href', '/a/comptabilite/reglages-finance');
  });
});
