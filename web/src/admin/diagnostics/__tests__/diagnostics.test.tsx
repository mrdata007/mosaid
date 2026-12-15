// Support & diagnostics screens: radar (tabs with counts, flags, sort and filters in the URL, empty state), journal (table,
// timeline, filters sent to the API, drawer with the before / after diff and « — » when nothing is recorded), infrastructure
// (backup red when stale, unknown never green, stub text when nothing is reported).
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { I18nextProvider } from 'react-i18next';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router';
import { describe, expect, it } from 'vitest';
import { adminI18n } from '../../i18n';
import { AdminSessionProvider } from '../../session';
import { fakeServer, newId, ok, sessionAs, type Handler } from '../../__tests__/kit';
import { AuditTrailPage, InfraPage, RadarPage } from '..';
import { diffOf } from '../AuditTrailPage';

function Where() {
  const l = useLocation();
  return <output data-testid="where">{l.pathname + l.search}</output>;
}

function renderDx(routes: Record<string, Handler[]>, path: string) {
  const server = fakeServer({ 'GET /session': [sessionAs('lecture')], ...routes });
  const user = userEvent.setup();
  render(
    <I18nextProvider i18n={adminI18n}>
      <MemoryRouter initialEntries={[path]}>
        <AdminSessionProvider apiOptions={{ fetch: server.fetch, newId }}>
          <Where />
          <Routes>
            <Route path="/diagnostics/activite" element={<RadarPage />} />
            <Route path="/diagnostics/journal" element={<AuditTrailPage />} />
            <Route path="/diagnostics/infrastructure" element={<InfraPage />} />
          </Routes>
        </AdminSessionProvider>
      </MemoryRouter>
    </I18nextProvider>,
  );
  return { ...server, user };
}

const row = (over: Record<string, unknown> = {}) => ({
  id: newId(),
  name: 'Menuiserie Atlas',
  status: 'trial',
  createdAt: '2026-11-01T10:00:00.000Z',
  lastLoginAt: '2026-12-08T09:00:00.000Z',
  invoices7d: 3,
  quotes7d: 1,
  stock7d: 12,
  score: 71,
  flag: 'active',
  ...over,
});
const RADAR = {
  total: 3,
  windowDays: 7,
  counts: { all: 3, active: 1, atRisk: 1, dormant: 1 },
  rows: [
    row(),
    row({ name: 'Atelier Fragile', flag: 'at_risk', score: 26, invoices7d: 0, quotes7d: 0, stock7d: 0 }),
    row({ name: 'Atelier Dormant', flag: 'dormant', score: 0, lastLoginAt: null, invoices7d: 0, quotes7d: 0, stock7d: 0 }),
  ],
};

describe('radar', () => {
  it('shows counts per tab, flags as text, never as colour only; a tab goes to the URL and the API', async () => {
    const { user, calls } = renderDx({ 'GET /diagnostics/companies': [ok(RADAR)] }, '/diagnostics/activite');
    expect(await screen.findByText('Menuiserie Atlas')).toBeInTheDocument();
    const tabs = screen.getByRole('tablist', { name: /niveau d'activité/ });
    expect(within(tabs).getByRole('tab', { name: /Dormantes/ })).toHaveTextContent('1');
    expect(within(tabs).getByRole('tab', { name: /Toutes/ })).toHaveTextContent('3');
    const dormantRow = screen.getByText('Atelier Dormant').closest('tr') as HTMLElement;
    expect(dormantRow).toHaveTextContent('Dormante > 7 j');
    expect(dormantRow).toHaveTextContent('Jamais');
    expect(screen.getByText('Atelier Fragile').closest('tr')).toHaveTextContent('À risque');
    await user.click(within(tabs).getByRole('tab', { name: /Dormantes/ }));
    expect(screen.getByTestId('where')).toHaveTextContent('tab=dormant');
    const last = calls.filter((c) => c.path === '/diagnostics/companies').at(-1)!;
    expect(last.query.get('tab')).toBe('dormant');
  });

  it('a sortable column header sorts and writes the sort in the URL', async () => {
    const { user, calls } = renderDx({ 'GET /diagnostics/companies': [ok(RADAR)] }, '/diagnostics/activite');
    await screen.findByText('Menuiserie Atlas');
    await user.click(screen.getByRole('button', { name: /Trier par Score/ }));
    expect(screen.getByTestId('where')).toHaveTextContent('sort=score');
    expect(calls.filter((c) => c.path === '/diagnostics/companies').at(-1)!.query.get('sort')).toBe('score');
    await user.click(screen.getByRole('button', { name: /Trier par Score/ }));
    expect(screen.getByTestId('where')).toHaveTextContent('dir=asc');
  });

  it('filters in the address are read on load; an empty result offers to reset them', async () => {
    const empty = { total: 0, windowDays: 7, counts: { all: 3, active: 1, atRisk: 1, dormant: 1 }, rows: [] };
    const { user, calls } = renderDx({ 'GET /diagnostics/companies': [ok(empty)] }, '/diagnostics/activite?tab=at_risk&q=zzz');
    expect(await screen.findByText('Aucune entreprise ne correspond à votre recherche')).toBeInTheDocument();
    expect(calls.find((c) => c.path === '/diagnostics/companies')!.query.get('search')).toBe('zzz');
    await user.click(screen.getByRole('button', { name: 'Réinitialiser les filtres' }));
    expect(screen.getByTestId('where')).toHaveTextContent(/^\/diagnostics\/activite$/);
  });
});

const ev = (over: Record<string, unknown> = {}) => ({
  id: newId(),
  at: '2026-12-08T09:30:00.000Z',
  actor: 'staff',
  staffId: newId(),
  staffEmail: 'ali@mosaid.ma',
  action: 'company.set_plan',
  companyId: newId(),
  companyName: 'Menuiserie Atlas',
  target: 'cible',
  reason: 'passage en abonnement payant',
  before: { planState: 'trial', tier: 'pro' },
  after: { planState: 'active', tier: 'pro' },
  ip: '203.0.113.9',
  result: 'ok',
  ...over,
});
const FACETS = { actions: ['company.set_plan', 'staff.disable', 'foo.bar_baz'], staff: [{ id: newId(), email: 'ali@mosaid.ma' }], companies: [{ id: newId(), name: 'Menuiserie Atlas' }] };

describe('journal', () => {
  it('diffOf puts changed fields first and handles nothing recorded', () => {
    expect(diffOf({ a: 1, b: 2 }, { a: 1, b: 3 }).map((d) => [d.key, d.changed])).toEqual([['b', true], ['a', false]]);
    expect(diffOf(null, null)).toEqual([]);
  });

  it('table, drawer with IP and the diff; « — » where nothing was recorded', async () => {
    const rows = [ev(), ev({ action: 'staff.disable', ip: null, before: null, after: null, companyId: null, companyName: null })];
    const { user } = renderDx({ 'GET /diagnostics/audit': [ok({ total: 2, rows })], 'GET /diagnostics/audit/facets': [ok(FACETS)] }, '/diagnostics/journal');
    expect(await screen.findByRole('button', { name: /Abonnement modifié/ })).toBeInTheDocument();
    expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1);
    // French labels everywhere (table, filter options, aria-labels); a code nobody labelled shows as words; never the raw code
    expect(screen.getByRole('option', { name: 'Membre de l’équipe désactivé' })).toBeInTheDocument();
    expect(screen.getByRole('option', { name: 'Foo bar baz' })).toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/company\.set_plan|staff\.disable|foo\.bar_baz/);
    await user.click(screen.getByRole('button', { name: /Voir le détail : Abonnement modifié/ }));
    const drawer = screen.getByRole('dialog', { name: 'Détail de l\'action' });
    expect(drawer).toHaveTextContent('203.0.113.9');
    const planRow = within(drawer).getByText('planState').closest('tr') as HTMLElement;
    expect(planRow).toHaveTextContent('trial');
    expect(planRow).toHaveTextContent('active');
    expect(planRow).toHaveAttribute('data-changed');
    expect(within(drawer).getByText('tier').closest('tr')).not.toHaveAttribute('data-changed');
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /Voir le détail : Membre de l’équipe désactivé/ }));
    const d2 = screen.getByRole('dialog');
    expect(d2).toHaveTextContent("Aucun avant / après n'est enregistré");
    expect(within(d2).getByText('Adresse IP').nextSibling).toHaveTextContent('—');
  });

  it('filters go to the URL and to the API; the timeline groups by day', async () => {
    const { user, calls } = renderDx(
      { 'GET /diagnostics/audit': [ok({ total: 1, rows: [ev()] })], 'GET /diagnostics/audit/facets': [ok(FACETS)] },
      '/diagnostics/journal?vue=timeline&since=2026-12-01',
    );
    expect(await screen.findByRole('button', { name: /Voir le détail : Abonnement modifié/ })).toBeInTheDocument();
    expect(document.querySelectorAll('.mo-dx-timeline h3, section > h3').length).toBeGreaterThan(0);
    expect(calls.find((c) => c.path === '/diagnostics/audit')!.query.get('since')).toBe('2026-12-01');
    await user.selectOptions(await screen.findByLabelText("Type d'action"), 'staff.disable');
    expect(screen.getByTestId('where')).toHaveTextContent('action=staff.disable');
    expect(calls.filter((c) => c.path === '/diagnostics/audit').at(-1)!.query.get('action')).toBe('staff.disable');
  });

  it('empty state with a filter offers to clear it', async () => {
    renderDx({ 'GET /diagnostics/audit': [ok({ total: 0, rows: [] })], 'GET /diagnostics/audit/facets': [ok(FACETS)] }, '/diagnostics/journal?q=zzz');
    expect(await screen.findByText('Aucune action ne correspond à ces filtres')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Réinitialiser les filtres' })).toBeInTheDocument();
  });
});

const INFRA = (backup: Record<string, unknown> | null) => ({
  serverTime: '2026-12-09T08:00:00.000Z',
  lastMigration: '1493_admin_diagnostics',
  databaseBytes: 52_428_800,
  backup,
  backupCheck: { state: 'ok', at: '2026-12-09T03:30:00.000Z', lastOkAt: '2026-12-09T03:30:00.000Z', ageSeconds: 16_000 },
  jobs: [{ job: 'backup', state: 'ok', at: '2026-12-09T03:00:00.000Z', ok: true, detail: 'exit=0', lastOkAt: '2026-12-09T03:00:00.000Z' }],
});
const B = (state: string, over: Record<string, unknown> = {}) => ({ state, at: '2026-12-09T03:00:00.000Z', lastOkAt: '2026-12-09T03:00:00.000Z', ageSeconds: 18_000, sizeBytes: 1_048_576, checksum: 'ab'.repeat(32), ...over });

describe('infrastructure', () => {
  it('a fresh backup is green with age, size and the database facts', async () => {
    renderDx({ 'GET /diagnostics/infra': [ok(INFRA(B('ok')))] }, '/diagnostics/infrastructure');
    const card = (await screen.findByRole('region', { name: 'Sauvegarde nocturne hors site' })) as HTMLElement;
    expect(within(card).getByText('À jour')).toHaveAttribute('data-tone', 'success');
    expect(card).toHaveTextContent('5 h 0 min');
    expect(card).toHaveTextContent('1 Mo');
    expect(screen.getByText('1493_admin_diagnostics')).toBeInTheDocument();
    expect(screen.getByRole('region', { name: 'Contrôle de la sauvegarde' })).toBeInTheDocument();
  });

  it('a stale or failed backup is red with its text; one never reported is neutral, never green', async () => {
    renderDx({ 'GET /diagnostics/infra': [ok(INFRA(B('stale', { ageSeconds: 100_000 })))] }, '/diagnostics/infrastructure');
    const card = (await screen.findByRole('region', { name: 'Sauvegarde nocturne hors site' })) as HTMLElement;
    expect(within(card).getByText('Trop ancienne')).toHaveAttribute('data-tone', 'danger');
    expect(card).toHaveAttribute('data-tone', 'danger');
    expect(card).toHaveTextContent('27 h 46 min');
  });

  it('unknown stays neutral; nothing reported shows the not-wired text', async () => {
    renderDx({ 'GET /diagnostics/infra': [ok(INFRA(B('unknown', { at: null, lastOkAt: null, ageSeconds: null, sizeBytes: null, checksum: null })))] }, '/diagnostics/infrastructure');
    const card = (await screen.findByRole('region', { name: 'Sauvegarde nocturne hors site' })) as HTMLElement;
    expect(within(card).getByText('Inconnu')).toHaveAttribute('data-tone', 'neutral');
    expect(card).toHaveTextContent("Le serveur n'a encore envoyé aucun signal.");
  });

  it('a null backup says it is not wired yet', async () => {
    renderDx({ 'GET /diagnostics/infra': [ok(INFRA(null))] }, '/diagnostics/infrastructure');
    expect(await screen.findByText('Statut de sauvegarde non encore relié')).toBeInTheDocument();
  });
});
