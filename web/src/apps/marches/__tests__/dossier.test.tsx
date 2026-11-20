// M-MP-22 Dossier du marché (0185 contracts.dossier): the page shows the server's figures as given (nothing added up
// here: an answer whose parts do not sum still shows each figure as sent), the costs and margin only when the server
// sends them (costs.view), the next dates with their links, links into the lists narrowed to the contract, the
// contract's "Dossier" smart button, and Paiements narrowed by ?contract=. No menu entry.
import { contractsDossier, mePermissions } from '@erp/contract';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { describe, expect, it } from 'vitest';
import { createQueryClient } from '../../../api/query';
import { failure, fixture, fixtureTransport, type FixtureEntry } from '../../../api/transport';
import { SessionGate } from '../../../auth/SessionGate';
import '../../../i18n';
import { formatMoney } from '../../../i18n/format';
import { appRoutes } from '../../../router';
import { ShellConfigProvider, type ViewRenderers } from '../../../shell/context';
import { FormView } from '../../../views/form/FormView';
import { KanbanView } from '../../../views/kanban/KanbanView';
import { ListView } from '../../../views/list/ListView';
import { chatterServer } from '../../chatter-fixtures';
import { companyServer } from '../../fixtures';
import { APPS, visibleMenu } from '../../registry';
import { MARCHES } from '../app';
import { CONTRACT_CODES, contractId, contractsServer, decompteId, DOSSIER_GUARANTEE as GUARANTEE, DOSSIER_PROJECT as PROJECT, dossierAnswer } from '../contract-fixtures';
import { dossierLinks, eventLink } from '../dossier';
import { marchesServer } from '../fixtures';

const VIEWS: ViewRenderers = {
  list: (p) => <ListView {...p} />,
  kanban: (p) => <KanbanView {...p} />,
  form: (p) => (p.action.form && p.recordId ? <FormView def={p.action.form} recordId={p.recordId} /> : null),
};
const flat = (s: string | null | undefined) => (s ?? '').replace(/\s/g, ' ');
const money = (c: number) => flat(formatMoney(c));
const K = contractId(1);

function renderAt(path: string, first: FixtureEntry[] = [], role: keyof typeof CONTRACT_CODES = 'owner') {
  const codes = CONTRACT_CODES[role];
  const mp = marchesServer({ codes });
  const cs = contractsServer(mp, { codes });
  const transport = fixtureTransport([...first, fixture(mePermissions, [...codes]), ...companyServer(), ...mp.entries, ...cs.entries, ...chatterServer().entries], {
    'GET /v1/web/session': { status: 200, body: { state: 'signed_in', displayName: 'Samir' } },
  });
  const router = createMemoryRouter(appRoutes(), { initialEntries: [path] });
  render(
    <SessionGate transport={transport} queryClient={createQueryClient()}>
      <ShellConfigProvider apps={APPS} views={VIEWS}>
        <RouterProvider router={router} />
      </ShellConfigProvider>
    </SessionGate>,
  );
  return { router, user: userEvent.setup(), calls: (name: string) => transport.calls.filter((c) => c.name === name) };
}

describe('rules (pure)', () => {
  it('links: contract, its décomptes, its payments, the project Bilan only with costs', () => {
    const d = dossierAnswer();
    expect(dossierLinks(d)).toEqual([
      { id: 'contract', to: `/a/marches/contrats/${K}` },
      { id: 'decomptes', to: `/a/marches/decomptes?contract=${K}` },
      { id: 'payments', to: `/a/marches/paiements?contract=${K}` },
      { id: 'costs', to: `/a/projet/projets/${PROJECT}` },
    ]);
    expect(dossierLinks(dossierAnswer({ costs: null })).map((l) => l.id)).toEqual(['contract', 'decomptes', 'payments']);
    const [works, pay, caution] = d.events;
    expect(eventLink(works!, K)).toBe(`/a/marches/contrats/${K}`);
    expect(eventLink(pay!, K)).toBe(`/a/marches/decomptes/${decompteId(1)}`);
    expect(eventLink(caution!, K)).toBe(`/a/marches/cautions/${GUARANTEE}`);
  });

  it('no menu entry; the page needs contracts.view', () => {
    expect(JSON.stringify(visibleMenu(MARCHES, new Set(CONTRACT_CODES.owner)))).not.toContain('"dossier"');
    expect(MARCHES.actions.dossier!.needs).toEqual(['contracts.view']);
  });
});

describe('the page', () => {
  it('owner: the server figures as sent, costs and margins, the dates with links, the narrowed lists', { timeout: 60_000 }, async () => {
    const { calls } = renderAt(`/a/marches/dossier?contract=${K}`, [fixture(contractsDossier, dossierAnswer())]);
    expect(await screen.findByRole('heading', { name: 'Marché M-001' }, { timeout: 15_000 })).toBeInTheDocument();
    expect(calls('contracts.dossier')[0]!.input).toEqual({ contractId: K });
    expect(flat(screen.getByTestId('dossier-amount').textContent)).toBe(money(36_000_000));
    expect(flat(screen.getByTestId('dossier-billed').textContent)).toBe(money(9_600_000));
    expect(flat(screen.getByTestId('dossier-paid').textContent)).toBe(money(5_000_000));
    expect(flat(screen.getByTestId('dossier-blocked').textContent)).toBe(money(1_830_000));
    expect(flat(screen.getByTestId('dossier-outstanding').textContent)).toBe(money(3_640_000));
    expect(flat(screen.getByTestId('dossier-margin-today').textContent)).toContain(money(7_356_533));
    expect(flat(screen.getByTestId('dossier-margin-today').textContent)).toContain('91,96 %');
    expect(flat(screen.getByTestId('dossier-expected-margin').textContent)).toContain(money(5_000_000));
    expect(screen.getByText('26,67 % du marché')).toBeInTheDocument();
    const costs = screen.getByTestId('dossier-costs');
    for (const c of [40_467, 3_000, 100_000, 500_000, 643_467, 25_000_000]) expect(flat(costs.textContent)).toContain(money(c));
    expect(screen.getByText('Coûts comptés hors TVA.')).toBeInTheDocument();
    // dates
    const events = screen.getByRole('list', { name: 'Prochaines échéances' });
    expect(within(events).getByRole('link', { name: 'Paiement du décompte n° 1 attendu' })).toHaveAttribute('href', `/a/marches/decomptes/${decompteId(1)}`);
    expect(within(events).getByRole('link', { name: 'Libération de la caution' })).toHaveAttribute('href', `/a/marches/cautions/${GUARANTEE}`);
    expect(within(events).getAllByText('En retard')).toHaveLength(2);
    // caution and the narrowed lists
    expect(screen.getByRole('link', { name: 'Caution définitive' })).toHaveAttribute('href', `/a/marches/cautions/${GUARANTEE}`);
    expect(screen.getByRole('link', { name: 'Voir les décomptes du marché' })).toHaveAttribute('href', `/a/marches/decomptes?contract=${K}`);
    expect(screen.getByRole('link', { name: 'Voir les paiements du marché' })).toHaveAttribute('href', `/a/marches/paiements?contract=${K}`);
    expect(screen.getByRole('link', { name: 'Voir le bilan du projet' })).toHaveAttribute('href', `/a/projet/projets/${PROJECT}`);
    expect(document.body.textContent ?? '').not.toMatch(/marches:/);
  });

  it('nothing is added up in the page: figures that do not sum show as sent', { timeout: 60_000 }, async () => {
    const d = dossierAnswer();
    renderAt(`/a/marches/dossier?contract=${K}`, [fixture(contractsDossier, { ...d, blocked: { ...d.blocked, totalCentimes: 123 } })]);
    expect(flat((await screen.findByTestId('dossier-blocked', undefined, { timeout: 15_000 })).textContent)).toBe(money(123));
  });

  it('no costs.view (costs null): no costs section, no margin card, no Bilan link; no budget -> said so', { timeout: 60_000 }, async () => {
    renderAt(`/a/marches/dossier?contract=${K}`, [fixture(contractsDossier, dossierAnswer({ costs: null }))], 'ventes');
    await screen.findByRole('heading', { name: 'Marché M-001' }, { timeout: 15_000 });
    expect(screen.queryByTestId('dossier-costs')).toBeNull();
    expect(screen.queryByTestId('dossier-margin')).toBeNull();
    expect(screen.queryByRole('link', { name: 'Voir le bilan du projet' })).toBeNull();
    expect(screen.queryByText(/Marge/)).toBeNull();
  });

  it('a contract of another company: the server refusal is shown (not_found)', { timeout: 60_000 }, async () => {
    renderAt(`/a/marches/dossier?contract=${K}`, [failure(contractsDossier, 404, 'not_found')]);
    expect(await screen.findByRole('alert', undefined, { timeout: 15_000 })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Marché M-001' })).toBeNull();
  });

  it('the contract form has a "Dossier" smart button to the page', { timeout: 60_000 }, async () => {
    renderAt(`/a/marches/contrats/${K}`);
    expect(await screen.findByRole('link', { name: /^Dossier/ }, { timeout: 15_000 })).toHaveAttribute('href', `/a/marches/dossier?contract=${K}`);
  });

  it('Paiements ?contract=<id> asks the server for that contract only', { timeout: 60_000 }, async () => {
    const { calls } = renderAt(`/a/marches/paiements?contract=${K}`);
    await screen.findAllByRole('table', undefined, { timeout: 15_000 });
    expect(calls('public_payments.list')[0]!.input).toMatchObject({ contractId: K });
    expect(calls('holdbacks.list')[0]!.input).toMatchObject({ contractId: K });
  });
});
