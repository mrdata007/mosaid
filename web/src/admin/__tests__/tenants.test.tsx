// Tenants & billing screens: the directory (URL-kept filters, sort, drawer on top of the list, activation by transfer), the executive
// strip, renewals and the Ctrl K command palette. The server is a fake fetch (see kit.tsx).
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { I18nextProvider } from 'react-i18next';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router';
import { describe, expect, it } from 'vitest';
import { ToastProvider } from '../../views/states/states';
import { adminI18n } from '../i18n';
import { AdminSessionProvider, useAdminSession } from '../session';
import { CommandPalette, OverviewPage, RenewalsPage, TenantsPage } from '../tenants';
import { todayIso } from '../tenants/ActivationForm';
import { addDays, dhToCentimes, gridTtc, periodEnd, periodStart, setupHt, ttcOf, type TenantOverview } from '../tenants/model';
import { formatDay } from '../format';
import { TableSkeleton } from '../tenants/parts';
import { fail, fakeServer, newId, ok, sessionAs, type Handler } from './kit';

const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';

const row = (over: Record<string, unknown> = {}) => ({
  id: A,
  name: 'Menuiserie Atlas',
  planState: 'active',
  planTier: 'pro',
  status: 'active',
  access: 'full',
  trialEndsOn: null,
  paidUntil: '2027-01-15',
  graceUntil: '2027-01-25',
  billing: null,
  sectors: ['btp'],
  city: 'Casablanca',
  hasIce: true,
  ownerName: 'Karim',
  ownerEmailMasked: 'k***@atlas.ma',
  activeUsers: 4,
  maxLogins: 10,
  activeLogins: 3,
  lastActivityDay: '2026-12-08',
  createdAt: '2026-06-01T09:00:00.000Z',
  testCompany: false,
  dormant: false,
  ...over,
});
const LIST = { rows: [row(), row({ id: B, name: 'Négoce Sud', status: 'expired', planState: 'trial', planTier: 'atelier', paidUntil: null, billing: null, dormant: true, lastActivityDay: null, city: 'Agadir', ownerEmailMasked: null })], total: 2 };

const overview = (over: Record<string, unknown> = {}) => ({
  id: A,
  name: 'Menuiserie Atlas',
  status: 'active',
  planState: 'active',
  access: 'full',
  planTier: 'pro',
  planLabel: 'Pro',
  city: 'Casablanca',
  hasIce: true,
  ownerName: 'Karim',
  ownerEmailMasked: 'k***@atlas.ma',
  createdAt: '2026-06-01T09:00:00.000Z',
  lastActivityDay: '2026-12-08',
  testCompany: false,
  trialEndsOn: null,
  paidUntil: '2027-01-15',
  graceUntil: '2027-01-25',
  billing: null,
  seats: { maxLogins: 10, activeLogins: 3, activeUsers: 4, totalUsers: 5, byRole: [{ role: 'Gérant', owner: true, active: 1 }, { role: 'Magasin', owner: false, active: 3 }] },
  modules: { sectors: ['btp'], industries: ['menuiserie'], constructionPack: true, extraAiDocs: 100, monthlyAiDocs: 200, usedAiDocs: 12, aiSwitchesOn: 2, aiSwitchesTotal: 3 },
  subscription: { planTier: 'pro', period: 'semiannual', status: 'active', paymentRef: 'MOS-1111-2701', amountHtCentimes: 479400, amountTtcCentimes: 575280 },
  priceGrid: [
    { planTier: 'atelier', label: 'Atelier', quarterlyHtCentimes: 89700, yearlyHtCentimes: 299000 },
    { planTier: 'pro', label: 'Pro', quarterlyHtCentimes: 239700, yearlyHtCentimes: 799000 },
    { planTier: 'marches', label: 'Marchés', quarterlyHtCentimes: 224700, yearlyHtCentimes: 749000 },
  ],
  vatBp: 2000,
  graceDays: 10,
  payments: [{ id: '44444444-4444-4444-8444-444444444444', receivedOn: '2026-10-15', reference: 'VIR 4411', planTier: 'pro', period: 'quarterly', periodStart: '2026-10-16', periodEnd: '2027-01-15', ttcCentimes: 287640, invoiceNumber: 'FAC-2026-0001' }],
  planEvents: [],
  ...over,
});

/** 1519: the answer of GET /tenants/:id/activation-ref (no plan choice by default). */
const activationRefOf = (over: Record<string, unknown> = {}) => ({
  companyId: A, planTier: null, period: null, paymentRef: null, nextPaymentRef: 'MOS-1111-2702', amountHtCentimes: null, listHtCentimes: null, discountReason: null,
  ...over,
});

function Probe() {
  const l = useLocation();
  return <output data-testid="url">{l.pathname + l.search}</output>;
}
function Gate({ children }: { children: React.ReactNode }) {
  const s = useAdminSession();
  return s.view === 'signed_in' ? <>{children}</> : null;
}

function renderTenants(routes: Record<string, Handler[]>, path: string) {
  const server = fakeServer(routes);
  const user = userEvent.setup();
  render(
    <I18nextProvider i18n={adminI18n}>
      <MemoryRouter initialEntries={[path]}>
        <AdminSessionProvider apiOptions={{ fetch: server.fetch, newId }}>
          <ToastProvider>
            <Gate>
              <CommandPalette />
              <Probe />
              <Routes>
                <Route path="/abonnements" element={<TenantsPage />} />
                <Route path="/renouvellements" element={<RenewalsPage />} />
                <Route path="/apercu" element={<OverviewPage />} />
                <Route path="*" element={<p>autre page</p>} />
              </Routes>
            </Gate>
          </ToastProvider>
        </AdminSessionProvider>
      </MemoryRouter>
    </I18nextProvider>,
  );
  return { ...server, user };
}

const listCalls = (calls: { method: string; path: string }[]) => calls.filter((c) => c.method === 'GET' && c.path === '/tenants').length;
const base = (role: 'lecture' | 'exploitation' | 'admin' = 'admin'): Record<string, Handler[]> => ({
  'GET /session': [sessionAs(role)],
  'GET /tenants': [ok(LIST)],
  'GET /tenants/filters': [ok({ cities: ['Agadir', 'Casablanca'] })],
  [`GET /tenants/${A}/overview`]: [ok(overview())],
});

describe('tenants directory', () => {
  it('rows with plan, status pills (colour + text), paid-until, seats, last login', async () => {
    renderTenants(base(), '/abonnements');
    const table = await screen.findByRole('table');
    const rows = within(table).getAllByRole('row');
    expect(rows).toHaveLength(3);
    expect(rows[1]).toHaveTextContent('Menuiserie Atlas');
    expect(rows[1]).toHaveTextContent('Pro');
    expect(rows[1]).toHaveTextContent('Active');
    expect(rows[1]).toHaveTextContent('15/01/2027');
    expect(rows[1]).toHaveTextContent('3 / 10');
    expect(rows[1]).toHaveTextContent('08/12/2026');
    expect(rows[2]).toHaveTextContent('Expirée');
    expect(rows[2]).toHaveTextContent('Dormante');
    expect(rows[2]).toHaveTextContent('Jamais');
  });

  it('the skeleton has the table shape and no spinner', () => {
    render(
      <I18nextProvider i18n={adminI18n}>
        <TableSkeleton columns={7} rows={4} label="Chargement" />
      </I18nextProvider>,
    );
    const sk = screen.getByRole('status', { name: 'Chargement' });
    expect(sk.querySelectorAll('tr')).toHaveLength(4);
    expect(sk.querySelectorAll('td')).toHaveLength(28);
  });

  it('filters, sort and page are kept in the URL and sent to the server', async () => {
    const { user, calls } = renderTenants(base(), '/abonnements?plan=pro&sort=name&dir=asc&page=1');
    await screen.findByRole('table');
    const first = calls.find((c) => c.path === '/tenants')!;
    expect(Object.fromEntries(first.query)).toMatchObject({ plan: 'pro', sort: 'name', dir: 'asc', page: '1' });
    await user.selectOptions(screen.getByLabelText('Statut'), 'dormant');
    await waitFor(() => expect(screen.getByTestId('url').textContent).toContain('status=dormant'));
    expect(screen.getByTestId('url').textContent).toContain('plan=pro');
    await waitFor(() => expect(calls.filter((c) => c.path === '/tenants').at(-1)!.query.get('status')).toBe('dormant'));
    await user.selectOptions(screen.getByLabelText('Ville'), 'Agadir');
    await waitFor(() => expect(calls.filter((c) => c.path === '/tenants').at(-1)!.query.get('city')).toBe('Agadir'));
    await user.click(screen.getByRole('button', { name: 'Réinitialiser les filtres' }));
    await waitFor(() => expect(screen.getByTestId('url').textContent).not.toContain('plan='));
  });

  it('a column header sorts: first ascending, then descending; aria-sort follows', async () => {
    const { user, calls } = renderTenants(base(), '/abonnements');
    await screen.findByRole('table');
    await user.click(screen.getByRole('button', { name: 'Trier par Statut' }));
    await waitFor(() => expect(calls.filter((c) => c.path === '/tenants').at(-1)!.query.get('sort')).toBe('status'));
    expect(calls.filter((c) => c.path === '/tenants').at(-1)!.query.get('dir')).toBe('asc');
    expect(screen.getByRole('columnheader', { name: /Statut/ })).toHaveAttribute('aria-sort', 'ascending');
    await user.click(screen.getByRole('button', { name: 'Trier par Statut' }));
    await waitFor(() => expect(calls.filter((c) => c.path === '/tenants').at(-1)!.query.get('dir')).toBe('desc'));
  });

  it('search is debounced into the URL and the request', async () => {
    const { user, calls } = renderTenants(base(), '/abonnements');
    await screen.findByRole('table');
    await user.type(screen.getByRole('searchbox', { name: 'Rechercher une entreprise' }), 'atlas');
    await waitFor(() => expect(screen.getByTestId('url').textContent).toContain('q=atlas'));
    await waitFor(() => expect(calls.filter((c) => c.path === '/tenants').at(-1)!.query.get('search')).toBe('atlas'));
  });

  it('empty with filters offers the one next action: reset', async () => {
    const { user } = renderTenants({ ...base(), 'GET /tenants': [ok({ rows: [], total: 0 })] }, '/abonnements?status=suspended');
    expect(await screen.findByText('Aucune entreprise ne correspond')).toBeInTheDocument();
    await user.click(screen.getAllByRole('button', { name: 'Réinitialiser les filtres' })[0]!);
    await waitFor(() => expect(screen.getByTestId('url').textContent).not.toContain('status='));
  });

  it('a row opens the drawer over the list without reloading it; Esc closes and focus returns to the row', async () => {
    const { user, calls } = renderTenants(base(), '/abonnements?sort=name');
    await screen.findByRole('table');
    expect(listCalls(calls)).toBe(1);
    const rowEl = screen.getByRole('row', { name: 'Ouvrir la fiche de Menuiserie Atlas' });
    await user.click(rowEl);
    const dlg = await screen.findByRole('dialog', { name: 'Fiche de Menuiserie Atlas' });
    expect(screen.getByTestId('url').textContent).toContain(`open=${A}`);
    expect(await within(dlg).findByText(/3 postes de connexion utilisés sur 10/)).toBeInTheDocument();
    expect(within(dlg).getByText('Pack chantier')).toBeInTheDocument();
    expect(within(dlg).getByText(/FAC-2026-0001/)).toBeInTheDocument();
    expect(within(dlg).getByText('Renseigné')).toBeInTheDocument();
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog', { name: /Fiche de/ })).toBeNull());
    expect(screen.getByTestId('url').textContent).toContain('sort=name');
    expect(screen.getByTestId('url').textContent).not.toContain('open=');
    expect(listCalls(calls)).toBe(1);
    expect(rowEl).toHaveFocus();
  });

  it('the drawer traps Tab inside', async () => {
    const { user } = renderTenants(base(), `/abonnements?open=${A}`);
    const dlg = await screen.findByRole('dialog', { name: 'Fiche de Menuiserie Atlas' });
    await within(dlg).findByText('Facturation');
    for (let i = 0; i < 12; i++) await user.tab();
    expect(dlg.contains(document.activeElement)).toBe(true);
  });

  const rel = () => {
    const T = todayIso();
    const start = addDays(T, 31);
    return { T, paidUntil: addDays(T, 30), graceUntil: addDays(T, 40), start, end: periodEnd(start, 'semiannual') };
  };
  const answer = (end: string) => ok({ data: { companyId: A, paymentId: B, invoiceNumber: 'FAC-2026-0002', planTier: 'pro', period: 'semiannual', periodStart: end, paidUntil: end, graceUntil: end, ttcCentimes: 575280, reference: 'VIR 777' } });

  it('activation by transfer: one POST with plan, amount, reference and note, no typed date; toast; list and overview reload', async () => {
    const d = rel();
    const posted: unknown[] = [];
    const routes = {
      ...base(),
      [`GET /tenants/${A}/overview`]: [ok(overview({ paidUntil: d.paidUntil, graceUntil: d.graceUntil }))],
      [`POST /tenants/${A}/activate-virement`]: [((body: unknown) => (posted.push(body), answer(d.end))) as Handler],
    };
    const { user, calls } = renderTenants(routes, `/abonnements?open=${A}&act=1`);
    const form = await screen.findByRole('form', { name: 'Activer un virement' });
    expect(within(form).getByLabelText('Montant reçu à confirmer (TTC)')).toHaveAttribute('readonly');
    expect(within(form).getByLabelText('Montant reçu à confirmer (TTC)')).toHaveValue('5752,80');
    expect(within(form).getByLabelText('Début de la période')).toHaveValue(formatDay(d.start));
    expect(within(form).getByLabelText("Renouvellement (payé jusqu'au)")).toHaveAttribute('readonly');
    expect(within(form).getByLabelText("Renouvellement (payé jusqu'au)")).toHaveValue(formatDay(d.end));
    await user.type(within(form).getByLabelText('Référence du virement'), 'VIR 777');
    await user.type(within(form).getByLabelText('Note interne'), 'Reçu par la banque');
    await user.click(within(form).getByRole('button', { name: 'Activer' }));
    await waitFor(() => expect(posted).toHaveLength(1));
    expect(posted[0]).toMatchObject({ tier: 'pro', period: 'semiannual', receivedOn: d.T, amountTtcCentimes: 575280, reference: 'VIR 777', note: 'Reçu par la banque' });
    expect(posted[0]).not.toHaveProperty('paidUntil');
    expect(await screen.findByText(/Virement enregistré : accès payé jusqu'au/)).toBeInTheDocument();
    await waitFor(() => expect(listCalls(calls)).toBe(2));
    await waitFor(() => expect(screen.getByTestId('url').textContent).not.toContain('act=1'));
  });

  it('a retry of the same form reuses the same event id; after an unknown outcome it waits for a fresh overview and says so', async () => {
    const ids: string[] = [];
    let overviewCalls = 0;
    const routes = {
      ...base(),
      [`GET /tenants/${A}/overview`]: [(() => (overviewCalls++, ok(overview()))) as Handler],
      [`POST /tenants/${A}/activate-virement`]: [
        ((b: unknown) => (ids.push((b as { clientEventId: string }).clientEventId), { status: 503, body: { code: 'busy' } })) as Handler,
        ((b: unknown) => (ids.push((b as { clientEventId: string }).clientEventId), answer('2027-04-15'))) as Handler,
      ],
    };
    const { user } = renderTenants(routes, `/abonnements?open=${A}&act=1`);
    const form = await screen.findByRole('form', { name: 'Activer un virement' });
    await user.click(within(form).getByRole('button', { name: 'Activer' }));
    expect(await within(form).findByRole('alert')).toHaveTextContent("Vérifiez d'abord la liste des paiements");
    await waitFor(() => expect(overviewCalls).toBe(2));
    const again = () => within(screen.getByRole('form', { name: 'Activer un virement' })).getByRole('button', { name: 'Activer' });
    await waitFor(() => expect(again()).toBeEnabled());
    await user.click(again());
    await waitFor(() => expect(ids).toHaveLength(2));
    expect(ids[1]).toBe(ids[0]);
  });

  it('the transfer date cannot be older than 31 days: a clear message and no submit', async () => {
    renderTenants(base(), `/abonnements?open=${A}&act=1`);
    const form = await screen.findByRole('form', { name: 'Activer un virement' });
    fireDate(within(form).getByLabelText('Date du virement'), addDays(todayIso(), -40));
    expect(await within(form).findByText(/doit être comprise entre le/)).toBeInTheDocument();
    expect(within(form).getByRole('button', { name: 'Activer' })).toBeDisabled();
  });

  it('changing plan while the agreed price was below the grid warns that the discount is dropped', async () => {
    const o = overview({ subscription: { planTier: 'pro', period: 'semiannual', status: 'active', paymentRef: 'MOS-1111-2701', amountHtCentimes: 100000, amountTtcCentimes: 120000 } });
    // 1519: the recorded discount comes from the activation form's own read
    const ref = activationRefOf({ planTier: 'pro', period: 'semiannual', paymentRef: 'MOS-1111-2701', amountHtCentimes: 100000, listHtCentimes: 479400, discountReason: 'Remise' });
    const { user } = renderTenants({ ...base(), [`GET /tenants/${A}/overview`]: [ok(o)], [`GET /tenants/${A}/activation-ref`]: [ok(ref)] }, `/abonnements?open=${A}&act=1`);
    const form = await screen.findByRole('form', { name: 'Activer un virement' });
    expect(within(form).queryByText(/cette remise est abandonnée/)).toBeNull();
    await user.selectOptions(within(form).getByLabelText('Offre'), 'atelier');
    expect(await within(form).findByText(/cette remise est abandonnée/)).toBeInTheDocument();
  });

  // follow-up of #646 (1519): a legacy monthly Atelier trial chosen last month (stored MOS-4242-2611) is activated this month
  // (MOS-4242-2612). The overview keeps its 1518 shape; the references and the discount come from GET /tenants/:id/activation-ref.
  const legacy = () =>
    overview({
      planState: 'trial', status: 'trial', planTier: 'atelier', planLabel: 'Atelier', paidUntil: null, graceUntil: null, trialEndsOn: addDays(todayIso(), 5), payments: [], setupDue: true,
      subscription: {
        planTier: 'atelier', period: 'monthly', status: 'pending', paymentRef: 'MOS-4242-2612', amountHtCentimes: 29900, amountTtcCentimes: 35880, monthlyClosed: true,
        nextOptions: [
          { period: 'semiannual', amountHtCentimes: 179400, setupHtCentimes: 0, vatCentimes: 35880, amountTtcCentimes: 215280 },
          { period: 'yearly', amountHtCentimes: 299000, setupHtCentimes: 0, vatCentimes: 59800, amountTtcCentimes: 358800 },
        ],
      },
    });
  const legacyRef = (over: Record<string, unknown> = {}) =>
    activationRefOf({ planTier: 'atelier', period: 'monthly', paymentRef: 'MOS-4242-2612', nextPaymentRef: 'MOS-4242-2612', amountHtCentimes: 29900, listHtCentimes: 29900, ...over });

  it('follow-up #646: a full-price legacy monthly plan gives no discount warning; the hint is the reference the activation records', async () => {
    const { calls } = renderTenants({ ...base(), [`GET /tenants/${A}/overview`]: [ok(legacy())], [`GET /tenants/${A}/activation-ref`]: [ok(legacyRef())] }, `/abonnements?open=${A}&act=1`);
    const form = await screen.findByRole('form', { name: 'Activer un virement' });
    expect(await within(form).findByText('Laissez vide pour utiliser MOS-4242-2612')).toBeInTheDocument();
    expect(within(form).queryByText(/cette remise est abandonnée/)).toBeNull();
    expect(form.textContent).not.toContain('MOS-4242-2611');
    expect(calls.some((c) => c.path === `/tenants/${A}/activation-ref`)).toBe(true);
  });

  it('follow-up #646: a real recorded discount on a legacy monthly row still warns', async () => {
    renderTenants({ ...base(), [`GET /tenants/${A}/overview`]: [ok(legacy())], [`GET /tenants/${A}/activation-ref`]: [ok(legacyRef({ amountHtCentimes: 25000, discountReason: 'Remise de lancement' }))] }, `/abonnements?open=${A}&act=1`);
    const form = await screen.findByRole('form', { name: 'Activer un virement' });
    expect(await within(form).findByText(/cette remise est abandonnée/)).toBeInTheDocument();
  });

  it('follow-up #646: a semiannual row shows its stored reference; changing the period shows the next one (a new plan choice is recorded first)', async () => {
    const ref = activationRefOf({ planTier: 'pro', period: 'semiannual', paymentRef: 'MOS-1111-2701', nextPaymentRef: 'MOS-1111-2702', amountHtCentimes: 479400, listHtCentimes: 479400 });
    const { user } = renderTenants({ ...base(), [`GET /tenants/${A}/activation-ref`]: [ok(ref)] }, `/abonnements?open=${A}&act=1`);
    const form = await screen.findByRole('form', { name: 'Activer un virement' });
    expect(await within(form).findByText('Laissez vide pour utiliser MOS-1111-2701')).toBeInTheDocument();
    await user.selectOptions(within(form).getByLabelText('Période'), 'yearly');
    expect(within(form).getByText('Laissez vide pour utiliser MOS-1111-2702')).toBeInTheDocument();
    // full price: no warning when changing the period
    expect(within(form).queryByText(/cette remise est abandonnée/)).toBeNull();
  });

  it('follow-up #646: the read missing (an older API) or failing: no reference is named and no discount warning, the form still works', async () => {
    for (const answer of [fail(404, 'not_found'), fail(403, 'forbidden_role'), fail(500, 'internal')]) {
      const { calls } = renderTenants({ ...base(), [`GET /tenants/${A}/overview`]: [ok(legacy())], [`GET /tenants/${A}/activation-ref`]: [answer] }, `/abonnements?open=${A}&act=1`);
      const form = await screen.findByRole('form', { name: 'Activer un virement' });
      await waitFor(() => expect(calls.some((c) => c.path === `/tenants/${A}/activation-ref`)).toBe(true));
      await act(async () => {
        await new Promise((r) => setTimeout(r, 0));
      });
      expect(within(form).queryByText(/Laissez vide pour utiliser/)).toBeNull();
      expect(within(form).queryByText(/cette remise est abandonnée/)).toBeNull();
      expect(within(form).getByRole('button', { name: 'Activer' })).toBeEnabled();
      cleanup();
    }
  });

  it('lecture sees no activation button anywhere', async () => {
    renderTenants(base('lecture'), `/abonnements?open=${A}`);
    const dlg = await screen.findByRole('dialog', { name: 'Fiche de Menuiserie Atlas' });
    await within(dlg).findByText('Facturation');
    expect(screen.queryByRole('button', { name: /Activer un virement/ })).toBeNull();
    expect(within(dlg).getByText('Seul un administrateur peut enregistrer un virement.')).toBeInTheDocument();
  });

  it('a suspended or test company cannot be activated', async () => {
    renderTenants({ ...base(), [`GET /tenants/${A}/overview`]: [ok(overview({ status: 'suspended', planState: 'locked' }))] }, `/abonnements?open=${A}`);
    const dlg = await screen.findByRole('dialog', { name: /Fiche de/ });
    const btn = await within(dlg).findByRole('button', { name: 'Activer un virement' });
    expect(btn).toBeDisabled();
  });
});

function fireDate(el: HTMLElement, value: string) {
  // a date input takes its value as a whole
  const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
  act(() => {
    set.call(el, value);
    el.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

describe('executive overview', () => {
  it('five figures, each with its change against the previous period', async () => {
    const kpis = {
      asOf: '2026-12-09',
      mrr: { value: 4_980_000, previous: 4_200_000 },
      paying: { value: 31, previous: 28 },
      trials: { value: 9, previous: 12 },
      expiring: { value: 5, previous: 3 },
      weeklyActive: { value: 684, previous: 700 },
    };
    renderTenants({ 'GET /session': [sessionAs('lecture')], 'GET /executive': [ok(kpis)] }, '/apercu');
    await waitFor(() => expect(document.querySelector('[data-kpi="mrr"]')).not.toBeNull());
    const mrr = document.querySelector('[data-kpi="mrr"]') as HTMLElement;
    expect(mrr).toHaveTextContent('49 800,00');
    expect(mrr).toHaveTextContent('+7 800,00');
    expect(mrr).toHaveTextContent('+19 %');
    expect(mrr).toHaveTextContent('par rapport au mois dernier');
    expect(document.querySelector('[data-kpi="paying"]')).toHaveTextContent('+3');
    expect(document.querySelector('[data-kpi="trials"]')).toHaveTextContent('-3');
    expect(document.querySelector('[data-kpi="trials"]')).toHaveTextContent('par rapport aux 7 jours précédents');
    // more expiring accounts is bad news: red
    expect(document.querySelector('[data-kpi="expiring"] [data-tone]')).toHaveAttribute('data-tone', 'bad');
    expect(document.querySelector('[data-kpi="paying"] [data-tone]')).toHaveAttribute('data-tone', 'good');
    expect(document.querySelector('[data-kpi="weekly"]')).toHaveTextContent('68,4 %');
    expect(document.querySelector('[data-kpi="weekly"]')).toHaveTextContent('-1,6 pts');
  });
});

describe('renewals', () => {
  const rows = [
    { companyId: A, name: 'Menuiserie Atlas', kind: 'paid', dueOn: '2026-12-04', daysLeft: -5, graceUntil: '2026-12-14', status: 'active', planTier: 'pro', city: 'Casablanca', ownerName: 'Karim', ownerEmailMasked: 'k***@atlas.ma', period: 'quarterly', amountTtcCentimes: 287640, lastPaymentOn: '2026-09-04' },
    { companyId: B, name: 'Négoce Sud', kind: 'trial', dueOn: '2026-12-16', daysLeft: 7, graceUntil: null, status: 'trial', planTier: 'atelier', city: null, ownerName: null, ownerEmailMasked: null, period: null, amountTtcCentimes: null, lastPaymentOn: null },
  ];

  it('lists overdue first, with the delay in words and the window sent to the server', async () => {
    const { user, calls } = renderTenants({ 'GET /session': [sessionAs('admin')], 'GET /renewals': [ok({ rows, total: 2 })] }, '/renouvellements');
    const table = await screen.findByRole('table');
    const r = within(table).getAllByRole('row');
    expect(r[1]).toHaveTextContent('en retard de 5 jours');
    expect(r[1]).toHaveTextContent('En retard');
    expect(r[1]).toHaveTextContent('2 876,40');
    expect(r[2]).toHaveTextContent('dans 7 jours');
    expect(r[2]).toHaveTextContent('Essai');
    expect(calls.find((c) => c.path === '/renewals')!.query.get('days')).toBe('14');
    await user.selectOptions(screen.getByLabelText('Échéances'), '30');
    await waitFor(() => expect(calls.filter((c) => c.path === '/renewals').at(-1)!.query.get('days')).toBe('30'));
    await user.click(within(r[1]!).getByRole('button', { name: 'Activer un virement pour Menuiserie Atlas' }));
    await waitFor(() => expect(screen.getByTestId('url').textContent).toBe(`/abonnements?open=${A}&act=1`));
  });

  it('review C of #646: a legacy monthly row shows the semester and the year of its tier and « Mensuel terminé », never the monthly amount', async () => {
    const monthly = { ...rows[0]!, period: 'monthly', amountTtcCentimes: 215280, monthlyClosed: true, yearlyTtcCentimes: 358800 };
    renderTenants({ 'GET /session': [sessionAs('lecture')], 'GET /renewals': [ok({ rows: [monthly], total: 1 })] }, '/renouvellements');
    const table = await screen.findByRole('table');
    const r = within(table).getAllByRole('row');
    expect(r[1]).toHaveTextContent(/Semestriel 2\s152,80 DH ou annuel 3\s588,00 DH/);
    expect(r[1]).toHaveTextContent('Mensuel terminé');
    expect(r[1]!.textContent).not.toMatch(/358,80/);
  });

  it('review C of #646: the drawer of a legacy monthly company states its next payment, not the monthly amount', async () => {
    const o = overview({
      subscription: {
        planTier: 'atelier', period: 'monthly', status: 'active', paymentRef: 'MOS-1111-2701', amountHtCentimes: 29900, amountTtcCentimes: 35880, monthlyClosed: true,
        nextOptions: [
          { period: 'semiannual', amountHtCentimes: 179400, setupHtCentimes: 0, vatCentimes: 35880, amountTtcCentimes: 215280 },
          { period: 'yearly', amountHtCentimes: 299000, setupHtCentimes: 0, vatCentimes: 59800, amountTtcCentimes: 358800 },
        ],
      },
    });
    const { user } = renderTenants({ ...base(), [`GET /tenants/${A}/overview`]: [ok(o)] }, '/abonnements');
    await screen.findByRole('table');
    await user.click(screen.getByRole('row', { name: 'Ouvrir la fiche de Menuiserie Atlas' }));
    const dlg = await screen.findByRole('dialog', { name: 'Fiche de Menuiserie Atlas' });
    expect(await within(dlg).findByText(/Atelier, prochain règlement semestriel 2\s152,80 DH TTC ou annuel 3\s588,00 DH TTC/)).toBeInTheDocument();
    expect(dlg.textContent).not.toMatch(/358,80/);
  });

  it('empty state: one clear next action', async () => {
    const { user } = renderTenants({ 'GET /session': [sessionAs('lecture')], 'GET /renewals': [ok({ rows: [], total: 0 })] }, '/renouvellements');
    expect(await screen.findByText('Aucun renouvellement à traiter')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Voir les abonnements' }));
    await waitFor(() => expect(screen.getByTestId('url').textContent).toBe('/abonnements'));
  });
});

describe('command palette', () => {
  const hits = { rows: [{ id: A, name: 'Menuiserie Atlas', city: 'Casablanca', status: 'active', matched: 'ice', ownerEmailMasked: 'k***@atlas.ma' }, { id: B, name: 'Atlas Négoce', city: null, status: 'trial', matched: 'name', ownerEmailMasked: null }] };
  const routes = (role: 'lecture' | 'admin' = 'admin'): Record<string, Handler[]> => ({ 'GET /session': [sessionAs(role)], 'GET /tenants/search': [ok(hits)], 'GET /renewals': [ok({ rows: [], total: 0 })] });

  it('Ctrl K opens it with the focus in the field; Esc closes it and gives the focus back', async () => {
    const { user } = renderTenants(routes(), '/apercu');
    await waitFor(() => expect(screen.getByTestId('url')).toBeInTheDocument());
    await user.keyboard('{Control>}k{/Control}');
    const dlg = await screen.findByRole('dialog', { name: 'Recherche rapide' });
    const box = within(dlg).getByRole('combobox');
    expect(box).toHaveFocus();
    expect(box).toHaveAttribute('aria-expanded', 'true');
    await user.keyboard('{Tab}{Tab}');
    expect(box).toHaveFocus();
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('dialog', { name: 'Recherche rapide' })).toBeNull();
  });

  it('typing searches companies after a short pause (top results), arrows + Enter open the company', async () => {
    const { user, calls } = renderTenants(routes(), '/apercu');
    await waitFor(() => expect(screen.getByTestId('url')).toBeInTheDocument());
    await user.keyboard('{Control>}k{/Control}');
    const box = await screen.findByRole('combobox');
    await user.type(box, 'atlas');
    const opt = await screen.findByRole('option', { name: /Menuiserie Atlas/ });
    expect(opt).toHaveTextContent('ICE');
    expect(calls.filter((c) => c.path === '/tenants/search').every((c) => c.query.get('q') === 'atlas')).toBe(true);
    expect(calls.filter((c) => c.path === '/tenants/search')).toHaveLength(1); // one call: the letters were typed inside the pause
    expect(screen.getAllByRole('option')[0]).toHaveAttribute('aria-selected', 'true');
    await user.keyboard('{ArrowDown}');
    expect(screen.getByRole('option', { name: /Atlas Négoce/ })).toHaveAttribute('aria-selected', 'true');
    expect(box).toHaveAttribute('aria-activedescendant', screen.getByRole('option', { name: /Atlas Négoce/ }).id);
    await user.keyboard('{Enter}');
    await waitFor(() => expect(screen.getByTestId('url').textContent).toBe(`/abonnements?open=${B}`));
    expect(screen.queryByRole('dialog', { name: 'Recherche rapide' })).toBeNull();
  });

  it('quick actions and pages are listed and filtered as you type', async () => {
    const { user } = renderTenants(routes(), '/apercu');
    await waitFor(() => expect(screen.getByTestId('url')).toBeInTheDocument());
    await user.keyboard('{Control>}k{/Control}');
    await screen.findByRole('combobox');
    expect(screen.getByRole('option', { name: 'Activer un virement' })).toBeInTheDocument();
    expect(screen.getByRole('option', { name: 'Voir les comptes dormants' })).toBeInTheDocument();
    expect(screen.getByRole('option', { name: 'Renouvellements à venir' })).toBeInTheDocument();
    expect(screen.getByRole('option', { name: 'Aperçu' })).toBeInTheDocument();
    await user.type(screen.getByRole('combobox'), 'dorm');
    expect(screen.getAllByRole('option')).toHaveLength(1);
    await user.keyboard('{Enter}');
    await waitFor(() => expect(screen.getByTestId('url').textContent).toBe('/abonnements?status=dormant'));
  });

  it('« Activer un virement » asks for the company, then opens its drawer on the activation form', async () => {
    const { user } = renderTenants(routes(), '/apercu');
    await waitFor(() => expect(screen.getByTestId('url')).toBeInTheDocument());
    await user.keyboard('{Control>}k{/Control}');
    await screen.findByRole('combobox');
    await user.click(screen.getByRole('option', { name: 'Activer un virement' }));
    expect(screen.getByRole('combobox')).toHaveAttribute('placeholder', "Choisissez l'entreprise à activer");
    await user.type(screen.getByRole('combobox'), 'atlas');
    await screen.findByRole('option', { name: /Menuiserie Atlas/ });
    await user.keyboard('{Enter}');
    await waitFor(() => expect(screen.getByTestId('url').textContent).toBe(`/abonnements?open=${A}&act=1`));
  });

  it('lecture does not get the activation action; Cmd K also opens it', async () => {
    const { user } = renderTenants(routes('lecture'), '/apercu');
    await waitFor(() => expect(screen.getByTestId('url')).toBeInTheDocument());
    await user.keyboard('{Meta>}k{/Meta}');
    await screen.findByRole('combobox');
    expect(screen.queryByRole('option', { name: 'Activer un virement' })).toBeNull();
    expect(screen.queryByRole('option', { name: 'Paiement' })).toBeNull();
  });
});

describe('activation rules (same as the database)', () => {
  it('the start follows the old period, a running trial, else the day received', () => {
    expect(periodStart({ receivedOn: '2026-12-09', planState: 'active', paidUntil: '2027-01-15', graceUntil: '2027-01-25', trialEndsOn: null })).toBe('2027-01-16');
    expect(periodStart({ receivedOn: '2027-02-01', planState: 'active', paidUntil: '2027-01-15', graceUntil: '2027-01-25', trialEndsOn: null })).toBe('2027-02-01');
    expect(periodStart({ receivedOn: '2026-12-09', planState: 'trial', paidUntil: null, graceUntil: null, trialEndsOn: '2026-12-20' })).toBe('2026-12-20');
    expect(periodStart({ receivedOn: '2026-12-09', planState: 'trial', paidUntil: null, graceUntil: null, trialEndsOn: '2026-12-01' })).toBe('2026-12-09');
  });
  it('the end is the day before the same day 3 or 12 months later', () => {
    expect(periodEnd('2026-12-09', 'semiannual')).toBe('2027-06-08');
    expect(periodEnd('2026-12-09', 'quarterly')).toBe('2027-03-08');
    expect(periodEnd('2026-12-09', 'yearly')).toBe('2027-12-08');
    expect(periodEnd('2026-11-30', 'quarterly')).toBe('2027-02-27');
    expect(periodEnd('2026-12-31', 'quarterly')).toBe('2027-03-30');
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
  });
  it('TTC rounds half up; amounts in DH parse with a comma or a point', () => {
    expect(ttcOf(89700, 2000)).toBe(107640);
    expect(ttcOf(799000, 2000)).toBe(958800);
    expect(dhToCentimes('1 796,40')).toBe(179640);
    expect(dhToCentimes('896.4')).toBe(89640);
    expect(dhToCentimes('abc')).toBeNull();
    expect(dhToCentimes('٣٠')).toBeNull();
  });

  it('1518: the default amount of a trial company\'s first quarter adds the setup fee (VAT on the total); yearly, or after a payment, never', () => {
    const grid = [
      { planTier: 'atelier', label: 'Atelier', quarterlyHtCentimes: 89700, yearlyHtCentimes: 299000, setupHtCentimes: 99000 },
      { planTier: 'pro', label: 'Pro', quarterlyHtCentimes: 239700, yearlyHtCentimes: 799000, setupHtCentimes: 199000 },
      { planTier: 'marches', label: 'Marchés', quarterlyHtCentimes: 449700, yearlyHtCentimes: 1499000, setupHtCentimes: 399000 },
    ];
    const trial = overview({ planState: 'trial', subscription: null, priceGrid: grid, setupDue: true }) as unknown as TenantOverview;
    expect(gridTtc(trial, 'atelier', 'semiannual')).toBe(215280);
    expect(setupHt(trial, 'atelier', 'quarterly')).toBe(99000);
    expect(gridTtc(trial, 'atelier', 'quarterly')).toBe(226440); // (897,00 + 990,00) HT + 377,40
    expect(gridTtc(trial, 'pro', 'quarterly')).toBe(526440);
    expect(gridTtc(trial, 'marches', 'quarterly')).toBe(1018440);
    expect([setupHt(trial, 'pro', 'yearly'), gridTtc(trial, 'pro', 'yearly')]).toEqual([0, 958800]);
    const paid = overview({ priceGrid: grid, setupDue: false, subscription: null }) as unknown as TenantOverview;
    expect([setupHt(paid, 'atelier', 'quarterly'), gridTtc(paid, 'atelier', 'quarterly')]).toEqual([0, 107640]);
    // the chosen subscription's own amount (the server's snapshot) wins, fee included
    const chosen = overview({ setupDue: true, priceGrid: grid, subscription: { planTier: 'atelier', period: 'quarterly', status: 'pending', paymentRef: 'MOS-1111-2701', amountHtCentimes: 89700, setupHtCentimes: 99000, amountTtcCentimes: 226440 } }) as unknown as TenantOverview;
    expect([setupHt(chosen, 'atelier', 'quarterly'), gridTtc(chosen, 'atelier', 'quarterly')]).toEqual([99000, 226440]);
    // an answer of an older server (no fields): no fee
    expect([setupHt(overview() as unknown as TenantOverview, 'atelier', 'quarterly'), gridTtc(overview() as unknown as TenantOverview, 'atelier', 'quarterly')]).toEqual([0, 107640]);
  });
});
