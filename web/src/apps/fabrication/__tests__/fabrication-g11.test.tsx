// G11 (0931): a run whose product goes into stock with nothing recorded against it is never closed at 0 DH. The sheet
// warns before the close (banner, FR + AR); Clôturer asks the total cost ("valuer au coût saisi") and sends it as
// runs.close declaredCostCentimes; the server's run_no_cost refusal is said in plain words; a run with recorded costs
// closes exactly as before (no cost field, no extra key in runs.close).
import { mePermissions, runsClose, type OpInput } from '@erp/contract';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { describe, expect, it } from 'vitest';
import { ApiFailure } from '../../../api/errors';
import { failure, fixture, fixtureTransport, type FixtureEntry } from '../../../api/transport';
import { createQueryClient } from '../../../api/query';
import { SessionGate } from '../../../auth/SessionGate';
import { i18n } from '../../../i18n';
import { appRoutes } from '../../../router';
import { ShellConfigProvider, type ViewRenderers } from '../../../shell/context';
import { FormView } from '../../../views/form/FormView';
import { KanbanView } from '../../../views/kanban/KanbanView';
import { ListView } from '../../../views/list/ListView';
import { chatterServer } from '../../chatter-fixtures';
import { companyServer } from '../../fixtures';
import { locId } from '../../inventaire/fixtures';
import { APPS } from '../../registry';
import { FABRICATION } from '../app';
import { FAB_RUNS, fabricationServer, type FabricationOptions } from '../fixtures';
import { closeInput, runBanner, runCode, runCostState, runRefusalText, type Run } from '../ordres';

const VIEWS: ViewRenderers = {
  list: (p) => <ListView {...p} />,
  kanban: (p) => <KanbanView {...p} />,
  form: (p) => (p.action.form && p.recordId ? <FormView def={p.action.form} recordId={p.recordId} /> : null),
};
const MANAGER = ['production.manage', 'production.confirm', 'production.draft', 'catalog.edit', 'stock.view_movements', 'stock.post'];
const apps = [...APPS.filter((a) => a.id !== FABRICATION.id), FABRICATION];

function renderAt(path: string, opts: { permissions?: string[]; first?: FixtureEntry[]; server?: FabricationOptions } = {}) {
  const fab = fabricationServer(opts.server);
  const transport = fixtureTransport([...(opts.first ?? []), fixture(mePermissions, opts.permissions ?? MANAGER), ...companyServer(), ...fab.entries, ...chatterServer().entries], {
    'GET /v1/web/session': { status: 200, body: { state: 'signed_in', displayName: 'Samir' } },
  });
  const router = createMemoryRouter(appRoutes(), { initialEntries: [path] });
  render(
    <SessionGate transport={transport} queryClient={createQueryClient()}>
      <ShellConfigProvider apps={apps} views={VIEWS}>
        <RouterProvider router={router} />
      </ShellConfigProvider>
    </SessionGate>,
  );
  return { fab, user: userEvent.setup(), calls: (name: string) => transport.calls.filter((c) => c.name === name) };
}

const run = (n: keyof typeof FAB_RUNS, opts?: FabricationOptions): Run => ({ ...fabricationServer(opts).runs.get(FAB_RUNS[n])!.run, projectName: null });
/** The open table run with nothing recorded against it: no line, no minute, nobody on a step. */
const bare = (r: Run): Run => ({ ...r, usages: [], minutes: 0, labourCentimes: r.labourCentimes === null ? null : 0, steps: [], work: [] });
const NONE_FR = 'Aucun coût enregistré sur cet ordre';

describe('G11 pure rules', () => {
  it('runCostState: nothing recorded = none; recorded and worth 0 (seen) = zero; else, closed, or nothing into stock = ok', () => {
    const open = run('open', { costs: true, values: true });
    expect(runCostState(open)).toBe('ok');
    expect(runCostState(bare(open))).toBe('none');
    // minutes alone, or a confirmed line alone, are a cost basis
    expect(runCostState({ ...bare(open), minutes: 12, labourCentimes: 600 })).toBe('ok');
    const line = open.usages.find((u) => u.status === 'confirmed')!;
    expect(runCostState({ ...bare(open), usages: [line] })).toBe('ok');
    // a line of an item at CMUP 0 and no labour: zero (only when the caller sees both figures)
    expect(runCostState({ ...bare(open), usages: [{ ...line, valueCentimes: 0 }] })).toBe('zero');
    expect(runCostState({ ...bare(open), usages: [{ ...line, valueCentimes: null }], labourCentimes: null })).toBe('ok');
    // a waiting or rejected line is not a cost
    expect(runCostState({ ...bare(open), usages: [{ ...line, status: 'rejected' }] })).toBe('none');
    expect(runCostState({ ...bare(open), status: 'closed' })).toBe('ok');
    expect(runCostState({ ...bare(open), unitCode: null })).toBe('ok');
  });

  it('the banner says it before the close, in French and Arabic; an abnormal run keeps its own banner first', async () => {
    const r = bare(run('open'));
    const b = runBanner(r)!;
    expect(b).toEqual({ tone: 'warning', labelKey: 'fabrication:runCost.banner.none' });
    i18n.addResourceBundle('ar', 'fabrication', (await import('../../../i18n/ar/fabrication.json')).default, true, true);
    expect(i18n.getFixedT('fr', 'fabrication')('runCost.banner.none')).toContain(NONE_FR);
    expect(i18n.getFixedT('ar', 'fabrication')('runCost.banner.none')).toContain('لم تُسجَّل أي تكلفة');
    expect(i18n.getFixedT('ar', 'fabrication')('runCost.errors.run_no_cost')).toContain('تعذّر الإغلاق بقيمة \u20660\u00a0DH\u2069');
    expect(runBanner({ ...r, isAbnormal: true })?.tone).toBe('danger');
    expect(runBanner(run('open'))).toBeNull();
  });

  it('runs.close carries the typed cost only when one was typed; run_no_cost in plain words (FR)', () => {
    expect(closeInput('r', true, '2', 'loc', null, 30000)).toEqual({ runId: 'r', outputQty: 2, outputLocationId: 'loc', declaredCostCentimes: 30000 });
    expect(closeInput('r', true, '2', 'loc')).toEqual({ runId: 'r', outputQty: 2, outputLocationId: 'loc' });
    expect(closeInput('r', false, '2', 'loc', null, 30000)).toEqual({ runId: 'r' });
    expect(runCode(new ApiFailure(409, 'run_no_cost'))).toBe('run_no_cost');
    expect(runRefusalText(new ApiFailure(409, 'run_no_cost'))).toContain('Impossible de clôturer à 0 DH');
  });
});

describe('G11 screens', () => {
  /** The open run, stripped of its lines, minutes and running workers. */
  function strip(fab: ReturnType<typeof fabricationServer>) {
    const d = fab.runs.get(FAB_RUNS.open)!;
    d.run.usages = [];
    d.run.minutes = 0;
    d.run.steps = [];
    d.run.work = [];
    d.running = {};
  }

  it('nothing recorded: the banner shows; Clôturer requires the total cost, then sends it in centimes', async () => {
    const { user, calls, fab } = renderAt(`/a/fabrication/ordres/${FAB_RUNS.open}`);
    strip(fab);
    expect(await screen.findByText(new RegExp(NONE_FR))).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Clôturer' }));
    const dialog = await screen.findByRole('dialog', { name: "Clôturer l'ordre de fabrication" });
    const cost = await within(dialog).findByLabelText('Coût total de la production (DH HT)');
    await user.click(within(dialog).getByRole('button', { name: 'Clôturer' }));
    expect(within(dialog).getByRole('alert')).toHaveTextContent('Indiquez un coût total plus grand que zéro');
    expect(calls(runsClose.name)).toHaveLength(0);
    await user.type(cost, '1 250,50');
    await user.click(within(dialog).getByRole('button', { name: 'Clôturer' }));
    await waitFor(() => expect(calls(runsClose.name)).toHaveLength(1));
    expect(calls(runsClose.name)[0]!.input).toEqual({ runId: FAB_RUNS.open, outputQty: 4, outputLocationId: locId(1), declaredCostCentimes: 125050 });
    await waitFor(() => expect(fab.runs.get(FAB_RUNS.open)!.run.status).toBe('closed'));
  });

  it('the server refuses run_no_cost (the run changed meanwhile): said in plain words, nothing closes', async () => {
    const { user, fab } = renderAt(`/a/fabrication/ordres/${FAB_RUNS.open}`, { first: [failure(runsClose, 409, 'run_no_cost')] });
    const d = fab.runs.get(FAB_RUNS.open)!;
    d.run.usages = d.run.usages.filter((u) => u.status === 'confirmed');
    d.running = {};
    await user.click(await screen.findByRole('button', { name: 'Clôturer' }));
    const dialog = await screen.findByRole('dialog', { name: "Clôturer l'ordre de fabrication" });
    await within(dialog).findByLabelText('Quantité produite');
    await user.click(within(dialog).getByRole('button', { name: 'Clôturer' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent("Impossible de clôturer à 0 DH : rien n'est enregistré sur cet ordre.");
    expect(fab.runs.get(FAB_RUNS.open)!.run.status).toBe('open');
  });

  it('recorded costs: no banner, no cost field, runs.close exactly as before', async () => {
    const { user, calls, fab } = renderAt(`/a/fabrication/ordres/${FAB_RUNS.open}`);
    const d = fab.runs.get(FAB_RUNS.open)!;
    d.run.usages = d.run.usages.filter((u) => u.status === 'confirmed');
    d.running = {};
    await user.click(await screen.findByRole('button', { name: 'Clôturer' }));
    const dialog = await screen.findByRole('dialog', { name: "Clôturer l'ordre de fabrication" });
    await within(dialog).findByLabelText('Quantité produite');
    expect(within(dialog).queryByLabelText(/Coût total de la production/)).toBeNull();
    expect(screen.queryByText(new RegExp(NONE_FR))).toBeNull();
    await user.click(within(dialog).getByRole('button', { name: 'Clôturer' }));
    await waitFor(() => expect(calls(runsClose.name)).toHaveLength(1));
    expect(calls(runsClose.name)[0]!.input as OpInput<typeof runsClose>).toEqual({ runId: FAB_RUNS.open, outputQty: 4, outputLocationId: locId(1) });
  });

  it('recorded but worth 0 (costs seen): warned, the cost is optional; empty -> closes without it', async () => {
    const { user, calls, fab } = renderAt(`/a/fabrication/ordres/${FAB_RUNS.open}`, { server: { costs: true, values: true } });
    const d = fab.runs.get(FAB_RUNS.open)!;
    d.run.usages = d.run.usages.filter((u) => u.status === 'confirmed').map((u) => ({ ...u, valueCentimes: 0 }));
    d.run.minutes = 0;
    d.run.labourCentimes = 0;
    d.run.steps = [];
    d.run.work = [];
    d.running = {};
    expect(await screen.findByText(/Les coûts enregistrés sur cet ordre valent 0 DH/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Clôturer' }));
    const dialog = await screen.findByRole('dialog', { name: "Clôturer l'ordre de fabrication" });
    await within(dialog).findByLabelText('Coût total de la production (DH HT, facultatif)');
    await user.click(within(dialog).getByRole('button', { name: 'Clôturer' }));
    await waitFor(() => expect(calls(runsClose.name)).toHaveLength(1));
    expect(calls(runsClose.name)[0]!.input).toEqual({ runId: FAB_RUNS.open, outputQty: 4, outputLocationId: locId(1) });
  });

  it('G11 follow-up: cost labels show HT and a run closed with a declared cost shows the "Coût saisi" badge', async () => {
    const { user, fab } = renderAt(`/a/fabrication/ordres/${FAB_RUNS.open}`, {
      permissions: [...MANAGER, 'costs.view', 'stock_value.view'],
      server: { costs: true, values: true },
    });
    strip(fab);
    expect(await screen.findByText("Main-d'œuvre (HT)", {}, { timeout: 10_000 })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Clôturer' }));
    const dialog = await screen.findByRole('dialog', { name: "Clôturer l'ordre de fabrication" });
    const cost = await within(dialog).findByLabelText('Coût total de la production (DH HT)');
    await user.type(cost, '450,00');
    await user.click(within(dialog).getByRole('button', { name: 'Clôturer' }));
    await waitFor(() => expect(fab.runs.get(FAB_RUNS.open)!.run.status).toBe('closed'));
    expect(await screen.findByText('Valeur produite (HT)', {}, { timeout: 10_000 })).toBeInTheDocument();
    expect(screen.getByText('Coût saisi')).toBeInTheDocument();

    // Vue d'ensemble also shows HT labels and the "Coût saisi" badge
    await user.click(screen.getByRole('link', { name: /Vue d'ensemble/ }));
    expect(await screen.findByText('Coût saisi')).toBeInTheDocument();
    expect(screen.getByText('Valeur produite (HT)')).toBeInTheDocument();
  });

  it('G11 follow-up: a run closed with recorded costs does NOT show the "Coût saisi" badge', async () => {
    renderAt(`/a/fabrication/ordres/${FAB_RUNS.closed}`, {
      permissions: [...MANAGER, 'costs.view', 'stock_value.view'],
      server: { costs: true, values: true },
    });
    expect(await screen.findByText('Valeur produite (HT)', {}, { timeout: 10_000 })).toBeInTheDocument();
    expect(screen.queryByText('Coût saisi')).toBeNull();
  });
});
