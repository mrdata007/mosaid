// G3 (UI review 2026-11-30): while the finance agent is OFF for the company, "Lettres" and "Réglages" leave the menu
// and the Alertes screen draws no agent action (classify, mute). The flag is finance_agent.status (available + enabled).
import { financeAgentStatus, financeAlertsGet, financeAlertsList, mePermissions, type FinanceAlert } from '@erp/contract';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { describe, expect, it } from 'vitest';
import { createQueryClient } from '../../../api/query';
import { fixture, fixtureTransport, type FixtureEntry } from '../../../api/transport';
import { SessionGate } from '../../../auth/SessionGate';
import '../../../i18n';
import { appRoutes } from '../../../router';
import { ShellConfigProvider } from '../../../shell/context';
import { companyServer } from '../../fixtures';
import { APPS, visibleMenu } from '../../registry';
import { hiddenFinanceActions } from '../finance/agent-menu';

const PERMS = ['sales.view', 'purchases.view', 'payments.view', 'supplier_payments.view', 'cash.view', 'vat.view', 'ledger.view'];
const ALERT_ID = '00000000-0000-4000-8000-000000008002';
const ON = { available: true, enabled: true, isOwner: true, paused: false, pausedReason: null, letterWeekday: 1, vatRegime: null, vatPeriod: null, vatDeadlineDay: null, vatConfirmedAt: null, runs: [], mutes: [] };
const ALERT: FinanceAlert = {
  id: ALERT_ID, rule: 'A3_cash_limit', severity: 'high', status: 'nouveau', detectedDay: '2026-11-22', createdAt: '2026-11-23T02:00:00Z',
  subjectType: 'supplier', links: [], supplierId: '00000000-0000-4000-8000-000000008020', supplierName: 'Fournisseur A', itemId: null, itemName: null,
  locationId: null, locationName: null, amountCentimes: 700_000, metrics: { excessCentimes: 200_000, periodKind: 'day' },
  decidedBy: null, decidedAt: null, reason: null, canDecide: true, isSelfActor: false, reasonRequired: true, canRequestBillCheck: false,
  summary: { fr: 'Paiements en espèces au-delà de la limite.', ar: 'أداءات نقدية.' },
};

function renderAt(path: string, status: object, perms = PERMS, entries: FixtureEntry[] = []) {
  const transport = fixtureTransport(
    [fixture(mePermissions, perms), ...companyServer(), fixture(financeAgentStatus, status as typeof ON), fixture(financeAlertsList, { rows: [ALERT], total: 1, overflow: [] }), fixture(financeAlertsGet, ALERT), ...entries],
    { 'GET /v1/web/session': { status: 200, body: { state: 'signed_in', displayName: 'Salma' } } },
  );
  const router = createMemoryRouter(appRoutes(), { initialEntries: [path] });
  render(
    <SessionGate transport={transport} queryClient={createQueryClient()}>
      <ShellConfigProvider>
        <RouterProvider router={router} />
      </ShellConfigProvider>
    </SessionGate>,
  );
}

const compta = APPS.find((a) => a.id === 'comptabilite')!;
const ids = (hidden: ReadonlySet<string>) => {
  const out: string[] = [];
  const walk = (nodes: ReturnType<typeof visibleMenu>) => nodes.forEach((n) => (n.action ? out.push(n.action) : walk(n.children ?? [])));
  walk(visibleMenu(compta, new Set(PERMS), false, hidden));
  return out;
};

describe('G3 finance agent off: the menu', () => {
  it('pure: off or unknown hides Lettres and Réglages; the owner keeps Réglages (the only switch) while it is off', () => {
    expect([...hiddenFinanceActions(undefined)]).toEqual(['lettres-finance', 'reglages-finance']);
    expect([...hiddenFinanceActions({ available: false, enabled: false, isOwner: true })]).toEqual(['lettres-finance', 'reglages-finance']);
    expect([...hiddenFinanceActions({ available: true, enabled: false, isOwner: false })]).toEqual(['lettres-finance', 'reglages-finance']);
    expect([...hiddenFinanceActions({ available: true, enabled: false, isOwner: true })]).toEqual(['lettres-finance']);
    expect(hiddenFinanceActions({ available: true, enabled: true, isOwner: false }).size).toBe(0);
  });

  it('visibleMenu leaves the named actions out and keeps Alertes', () => {
    const all = ids(new Set());
    expect(all).toEqual(expect.arrayContaining(['lettres-finance', 'alertes-finance', 'reglages-finance']));
    const off = ids(hiddenFinanceActions({ available: false, enabled: false, isOwner: true }));
    expect(off).toContain('alertes-finance');
    expect(off).not.toContain('lettres-finance');
    expect(off).not.toContain('reglages-finance');
  });

  it('the Analyse menu on screen: agent off = no Lettres, no Réglages; agent on = both', async () => {
    renderAt('/a/comptabilite/tableau-de-bord', { ...ON, available: false, enabled: false });
    const analyse = (await screen.findAllByRole('button', { name: /^Analyse/ }))[0]!;
    await userEvent.setup().click(analyse);
    const menu = await screen.findByRole('menu');
    expect(await within(menu).findByRole('menuitem', { name: 'Alertes' })).toBeInTheDocument();
    expect(within(menu).queryByRole('menuitem', { name: 'Lettres' })).toBeNull();
    expect(within(menu).queryByRole('menuitem', { name: 'Réglages' })).toBeNull();
  });

  it('agent on: Lettres and Réglages are in the Analyse menu', async () => {
    renderAt('/a/comptabilite/tableau-de-bord', ON);
    const analyse = (await screen.findAllByRole('button', { name: /^Analyse/ }))[0]!;
    await userEvent.setup().click(analyse);
    const menu = await screen.findByRole('menu');
    await waitFor(() => expect(within(menu).getByRole('menuitem', { name: 'Lettres' })).toBeInTheDocument());
    expect(within(menu).getByRole('menuitem', { name: 'Réglages' })).toBeInTheDocument();
  });
});

describe('G3 finance agent off: the Alertes screen', () => {
  it('off: the alert stays readable, no classify, no mute, one plain line', async () => {
    renderAt('/a/comptabilite/alertes-finance', { ...ON, enabled: false });
    expect(await screen.findByText('Paiements en espèces au-delà de la limite.')).toBeInTheDocument();
    expect(await screen.findByText(/agent financier est désactivé/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /C’est normal/ })).toBeNull();
    expect(screen.queryByLabelText('Motif / note')).toBeNull();
    expect(screen.queryByRole('button', { name: /Muet|Mettre en sourdine/ })).toBeNull();
  });

  it('on: the classify buttons and the reason box are there', async () => {
    renderAt('/a/comptabilite/alertes-finance', ON);
    expect(await screen.findByLabelText('Motif / note')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /C’est normal/ })).toBeInTheDocument();
  });
});
