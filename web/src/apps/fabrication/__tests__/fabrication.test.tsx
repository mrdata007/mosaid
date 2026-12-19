// W7b Fabrication: the tile and menus by right (stubs only in the replica build), runs list / form (states, Nouveau,
// Clôturer with the quantity and the depot, Anormal; labour and values only when the server sends them and the
// person holds costs.view), the run's Vue d'ensemble (minutes per step / employee, reverse a confirmed line),
// Consommations à valider (confirm with or without a corrected quantity, reject, already decided), Atelier en
// direct (who is on which step), Produits fabriqués (rename / remove steps, a new step needs its picture).
import { itemsList, locationsList, mePermissions, productsSave, productsSaveSteps, runsClose, runsCreate, runsList, runsSetAbnormal, unitsList, usagesConfirm, usagesReject, usagesReverse, type OpInput } from '@erp/contract';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { describe, expect, it } from 'vitest';
import { ApiFailure } from '../../../api/errors';
import { failure, fixture, fixtureTransport, type FixtureEntry } from '../../../api/transport';
import { createQueryClient } from '../../../api/query';
import { SessionGate } from '../../../auth/SessionGate';
import '../../../i18n';
import { appRoutes } from '../../../router';
import { ShellConfigProvider, type ViewRenderers } from '../../../shell/context';
import { FormView } from '../../../views/form/FormView';
import { KanbanView } from '../../../views/kanban/KanbanView';
import { ListView } from '../../../views/list/ListView';
import { chatterServer } from '../../chatter-fixtures';
import { companyServer } from '../../fixtures';
import { locId } from '../../inventaire/fixtures';
import { APPS, firstAction, visibleApps, visibleMenu } from '../../registry';
import { anyValue, floorSteps } from '../apercu';
import { FABRICATION } from '../app';
import { confirmInput, reasonText } from '../consommations';
import { FAB_PRODUCTS, FAB_RUNS, fabricationServer, stepId, usageId, workerId, type FabricationOptions } from '../fixtures';
import { ORDRE_FORM, closeInput, minutesText, runActions, runBanner, runCode, runCreateInput, runDraft, runRef, runSmartButtons, splitQuantities, validateRun, type Run } from '../ordres';
import { addStepInput, productDraft, productSaveInput, stepsSaveInput, validateProduct, type Product } from '../produits';

const VIEWS: ViewRenderers = {
  list: (p) => <ListView {...p} />,
  kanban: (p) => <KanbanView {...p} />,
  form: (p) => (p.action.form && p.recordId ? <FormView def={p.action.form} recordId={p.recordId} /> : null),
};

/** The workshop manager of the production template: runs, decisions, catalogue; no cost figures. */
const MANAGER = ['production.manage', 'production.confirm', 'production.draft', 'catalog.edit', 'stock.view_movements', 'stock.post'];
const apps = [...APPS.filter((a) => a.id !== FABRICATION.id), FABRICATION];

function renderAt(path: string, opts: { permissions?: string[]; first?: FixtureEntry[]; server?: FabricationOptions } = {}) {
  const fab = fabricationServer(opts.server);
  const transport = fixtureTransport([...(opts.first ?? []), fixture(mePermissions, opts.permissions ?? MANAGER), ...companyServer(), ...fab.entries, ...chatterServer().entries], {
    'GET /v1/web/session': { status: 200, body: { state: 'signed_in', displayName: 'Samir' } },
    'POST /v1/files': { status: 200, body: { id: '00000000-0000-4000-8000-000000000001', mime: 'image/jpeg', bytes: 10 } },
  });
  const router = createMemoryRouter(appRoutes(), { initialEntries: [path] });
  render(
    <SessionGate transport={transport} queryClient={createQueryClient()}>
      <ShellConfigProvider apps={apps} views={VIEWS}>
        <RouterProvider router={router} />
      </ShellConfigProvider>
    </SessionGate>,
  );
  return { router, fab, user: userEvent.setup(), calls: (name: string) => transport.calls.filter((c) => c.name === name) };
}

const run = (n: keyof typeof FAB_RUNS, opts?: FabricationOptions): Run => ({ ...fabricationServer(opts).runs.get(FAB_RUNS[n])!.run, projectName: null });
const product = (id: string): Product => fabricationServer().products.get(id)!;

describe('Fabrication app by right', () => {
  it('the tile needs production.manage or production.confirm; Ordres de fabrication first', () => {
    expect(visibleApps([FABRICATION], new Set(['sales.view', 'stock.view_movements', 'production.draft']))).toEqual([]);
    expect(visibleApps([FABRICATION], new Set(['production.confirm']))).toHaveLength(1);
    expect(firstAction(FABRICATION, new Set(['production.manage']))).toBe('ordres');
  });

  it('stubs only in the replica build; Consommations needs production.confirm, Rebut stock.view_movements', () => {
    const pilot = JSON.stringify(visibleMenu(FABRICATION, new Set(MANAGER)));
    for (const absent of ['"deconstruction"', '"nomenclatures"', '"analyse"', '"parametres"']) expect(pilot).not.toContain(absent);
    for (const live of ['"ordres"', '"rebut"', '"consommations"', '"atelier"', '"produits"', '"variantes"', '"fiches"']) expect(pilot).toContain(live);
    const replica = JSON.stringify(visibleMenu(FABRICATION, new Set(MANAGER), true));
    for (const stub of ['"deconstruction"', '"nomenclatures"', '"analyse"', '"parametres"']) expect(replica).toContain(stub);
    const planner = JSON.stringify(visibleMenu(FABRICATION, new Set(['production.manage'])));
    expect(planner).not.toContain('"consommations"');
    expect(planner).not.toContain('"rebut"');
  });
});

describe('runs: pure rules', () => {
  it('reference year/number, minutes as people read them (the server figure, rounded)', () => {
    expect(runRef({ number: 7, year: 2026 })).toBe('2026/0007');
    expect(minutesText(0)).toBe('0 min');
    expect(minutesText(44.6)).toBe('45 min');
    expect(minutesText(185)).toBe('3 h 05');
  });

  it('a new run: product and a quantity above zero; the project is optional', () => {
    const d = runDraft(null);
    expect(d.qty).toBe('1');
    expect(validateRun(d)).toEqual({ product: 'required' });
    expect(validateRun({ ...d, product: { value: 'p', label: 'P' }, qty: '0' })).toEqual({ qty: 'invalidNumber' });
    expect(runCreateInput({ ...d, product: { value: 'p', label: 'P' }, qty: '2,5' })).toEqual({ productId: 'p', quantity: 2.5, projectId: null, locationId: null });
  });

  it('buttons by state: En cours = Clôturer · Saisir une consommation · Anormal · Annuler l’ordre; Fait / Annulé = none live', () => {
    const live = (r: Run) => runActions(r).filter((a) => !a.stub).map((a) => [a.id, a.needs]);
    expect(live(run('open'))).toEqual([
      ['close', ['production.manage']],
      ['addUsage', ['production.confirm']],
      ['markAbnormal', ['production.manage']],
      ['cancelRun', ['production.manage']],
    ]);
    expect(live(run('abnormal')).map((x) => x[0])).toEqual(['close', 'addUsage', 'clearAbnormal', 'cancelRun']);
    expect(live(run('closed'))).toEqual([]);
    expect(live(run('cancelled'))).toEqual([]);
    expect(runActions(null).filter((a) => !a.stub)).toEqual([]);
  });

  it('offers split and removal only to planners on untouched orders with enough quantity', () => {
    const live = (r: Run) => ORDRE_FORM.gear!(r).map((a) => [a.id, a.needs]);
    const open = { ...run('open'), canReplan: true, quantity: '1.000' };
    const print = ['printLabels', undefined];
    const duplicate = ['duplicate', ['production.manage']];
    const remove = ['delete', ['production.manage']];
    expect(live(open)).toEqual([print, duplicate, ['split', ['production.manage']], remove]);
    expect(live({ ...open, quantity: '0.001' })).toEqual([print, duplicate, remove]);
    for (const run of [{ ...open, canReplan: false }, { ...open, status: 'closed' as const }]) {
      expect(live(run)).toEqual([print, duplicate]);
    }
    expect(live({ ...open, status: 'cancelled' })).toEqual([duplicate]);
    expect(ORDRE_FORM.gear!(null)).toEqual([]);
  });

  it('copies product, quantity and store only into a new draft', () => {
    const source = { ...run('closed'), quantity: '2.125', locationId: 'store', projectId: 'old' };
    const draft = ORDRE_FORM.duplicate!(source, runDraft(null), { company: null });
    expect(runCreateInput(draft)).toEqual({ productId: source.productId, quantity: 2.125, locationId: 'store', projectId: null });
    expect(draft.lines).toEqual([]);
  });

  it('previews the remaining thousandths before sending anything', () => {
    expect(splitQuantities('2.125', '0,126')).toEqual({ qty: 0.126, remaining: '1,999' });
    expect(splitQuantities('2.125', '2.124')).toEqual({ qty: 2.124, remaining: '0,001' });
    for (const value of ['0', '', 'abc', '-1', '2.125', '3', '0,0001', '1.9999']) expect(splitQuantities('2.125', value)).toBeNull();
  });

  it('banner: an abnormal run says why; a run with something to check says so; a closed run says nothing', () => {
    expect(runBanner(run('abnormal'))).toMatchObject({ tone: 'danger', text: 'Anomalie signalée sur cet ordre : Bois humide, collage à refaire' });
    expect(runBanner({ ...run('open'), needsCheck: true })).toMatchObject({ tone: 'warning' });
    expect(runBanner(run('closed'))).toBeNull();
  });

  it('runs.close sends the quantity and the depot only for a product that goes into stock', () => {
    expect(closeInput('r', true, '3,5', 'loc')).toEqual({ runId: 'r', outputQty: 3.5, outputLocationId: 'loc' });
    expect(closeInput('r', false, '3', 'loc')).toEqual({ runId: 'r' });
  });

  it('refusals in one word: network, forbidden, else the code (unknown = other)', () => {
    expect(runCode(new ApiFailure(0, 'network'))).toBe('network');
    expect(runCode(new ApiFailure(503, 'internal'))).toBe('network');
    expect(runCode(new ApiFailure(403, 'unknown_code'))).toBe('forbidden');
    expect(runCode(new ApiFailure(409, 'run_not_closable'))).toBe('run_not_closable');
    expect(runCode(new ApiFailure(409, 'code_taken'))).toBe('other');
    expect(runCode(new Error('x'))).toBe('other');
  });

  it('labour columns are drawn only when the server sent a figure (null everywhere = no column)', () => {
    expect(anyValue(run('closed').steps, 'labourCentimes')).toBe(false);
    expect(anyValue(run('closed', { costs: true }).steps, 'labourCentimes')).toBe(true);
  });
});

describe('Ordres de fabrication', () => {
  it('the list opens on À faire: the open runs only, with their state', async () => {
    renderAt('/a/fabrication/ordres');
    const rows = await screen.findAllByRole('row', { name: /Table chêne 180/ });
    expect(rows).toHaveLength(2);
    expect(rows[0]).toHaveTextContent('En cours');
    expect(screen.queryByRole('row', { name: /Meuble vasque/ })).toBeNull();
  });

  it('the form of an open run: time spent for everyone, no labour without costs.view, the project name', async () => {
    renderAt(`/a/fabrication/ordres/${FAB_RUNS.open}`, { server: { costs: true } });
    expect(await screen.findByRole('heading', { level: 1, name: '2026/0001' })).toBeInTheDocument();
    expect(screen.getByText('3 h 05')).toBeInTheDocument();
    expect(await screen.findByText('Cuisine Villa Anfa')).toBeInTheDocument();
    expect(screen.queryByText('Main-d’œuvre')).toBeNull();
    expect(screen.queryByText(/Main-d'œuvre/)).toBeNull();
    expect(screen.getByRole('link', { name: /Vue d'ensemble/ })).toHaveAttribute('href', `/a/fabrication/vue-ensemble?run=${FAB_RUNS.open}`);
  });

  it('L10: the list Source column shows the run project (runs.list projectName)', async () => {
    renderAt('/a/fabrication/ordres');
    const rows = await screen.findAllByRole('row', { name: /Table chêne 180/ });
    const withProject = rows.find((r) => r.textContent?.includes('2026/0001'))!;
    expect(withProject.querySelector('td[data-col="source"]')).toHaveTextContent('Cuisine Villa Anfa');
  });

  it('L10: a run made for a readable project links to it; none without a project name', async () => {
    renderAt(`/a/fabrication/ordres/${FAB_RUNS.open}`);
    expect(await screen.findByRole('link', { name: /^Projet/ })).toHaveAttribute('href', expect.stringMatching(/^\/a\/projet\/projets\/.+/));
    const r = run('open');
    expect(runSmartButtons({ ...r, projectName: 'X' }).map((b) => b.id)).toEqual(['overview', 'project']);
    expect(runSmartButtons({ ...r, projectName: null }).map((b) => b.id)).toEqual(['overview']);
  });

  it('with costs.view and a figure from the server, the labour is shown', async () => {
    renderAt(`/a/fabrication/ordres/${FAB_RUNS.closed}`, { permissions: [...MANAGER, 'costs.view'], server: { costs: true } });
    expect(await screen.findByText("Main-d'œuvre (HT)")).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Clôturer' })).toBeNull();
  });

  it('offers labels for open and finished orders only, with no cost or labour figures', async () => {
    const { user } = renderAt(`/a/fabrication/ordres/${FAB_RUNS.open}`);
    await user.click(await screen.findByRole('button', { name: 'Actions' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Imprimer les étiquettes' }));
    const dialog = await screen.findByRole('dialog');
    expect(dialog).toHaveTextContent('2026/0001');
    expect(dialog).toHaveTextContent('Quantité prévue');
    expect(dialog).not.toHaveTextContent('DH');
    expect(ORDRE_FORM.gear!(run('cancelled')).some((a) => a.id === 'printLabels')).toBe(false);
    expect(ORDRE_FORM.gear!(run('closed')).some((a) => a.id === 'printLabels' && a.dialog)).toBe(true);
  });

  it('a person without production.manage sees an open run without its buttons', async () => {
    renderAt(`/a/fabrication/ordres/${FAB_RUNS.open}`, { permissions: ['production.confirm'] });
    expect(await screen.findByRole('heading', { level: 1, name: '2026/0001' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Clôturer' })).toBeNull();
  });

  it('Nouveau: product, quantity, project -> runs.create once; the new run opens', async () => {
    const { user, calls, router } = renderAt('/a/fabrication/ordres/new');
    await user.type(await screen.findByRole('combobox', { name: 'Produit' }), 'Table');
    await user.click(await screen.findByRole('option', { name: 'Table chêne 180' }));
    const qty = screen.getByLabelText('Quantité');
    await user.clear(qty);
    await user.type(qty, '3');
    await user.click(screen.getByRole('combobox', { name: 'Projet' }));
    await user.click(await screen.findByRole('option', { name: 'Cuisine Villa Anfa' }));
    const confirm = screen.getByRole('button', { name: 'Enregistrer et confirmer' });
    expect(confirm).toHaveClass('o-btn--primary');
    expect(screen.queryByRole('button', { name: 'Confirmer' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Enregistrer' })).toBeNull();
    await user.click(confirm);
    await waitFor(() => expect(router.state.location.pathname).not.toMatch(/\/new$/));
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Enregistrer et confirmer' })).toBeNull());
    const sent = calls(runsCreate.name).map((c) => c.input as OpInput<typeof runsCreate>);
    expect(sent).toEqual([{ productId: FAB_PRODUCTS.table, quantity: 3, projectId: '00000000-0000-4000-8075-000000000001', locationId: null }]);
  });

  it('Clôturer with a line still waiting: the server refuses in plain words, nothing closes', async () => {
    const { user, fab } = renderAt(`/a/fabrication/ordres/${FAB_RUNS.open}`);
    await user.click(await screen.findByRole('button', { name: 'Clôturer' }));
    const dialog = await screen.findByRole('dialog', { name: "Clôturer l'ordre de fabrication" });
    await user.click(await within(dialog).findByRole('button', { name: 'Clôturer' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('Impossible de clôturer');
    expect(fab.runs.get(FAB_RUNS.open)!.run.status).toBe('open');
  });

  it('Clôturer a run ready to close: the quantity made and the default depot go to runs.close; the run shows Fait', async () => {
    const first: FixtureEntry[] = [];
    const { user, calls, fab } = renderAt(`/a/fabrication/ordres/${FAB_RUNS.open}`, { first });
    const d = fab.runs.get(FAB_RUNS.open)!;
    d.run.usages = d.run.usages.filter((u) => u.status === 'confirmed');
    d.running = {};
    await user.click(await screen.findByRole('button', { name: 'Clôturer' }));
    const dialog = await screen.findByRole('dialog', { name: "Clôturer l'ordre de fabrication" });
    const qty = await within(dialog).findByLabelText('Quantité produite');
    await user.clear(qty);
    await user.type(qty, '3');
    await user.click(within(dialog).getByRole('button', { name: 'Clôturer' }));
    await waitFor(() => expect(calls(runsClose.name)).toHaveLength(1));
    expect(calls(runsClose.name)[0]!.input).toEqual({ runId: FAB_RUNS.open, outputQty: 3, outputLocationId: locId(1) });
    await waitFor(() => expect(document.querySelector('.o-statusbar__step[aria-current="step"]')).toHaveTextContent('Terminé'));
  });

  it('Marquer anormal sends the reason; the banner says it', async () => {
    const { user, calls } = renderAt(`/a/fabrication/ordres/${FAB_RUNS.open}`);
    await user.click(await screen.findByRole('button', { name: 'Signaler une anomalie' }));
    const dialog = await screen.findByRole('dialog', { name: "Signaler une anomalie sur l'ordre" });
    await user.type(within(dialog).getByLabelText('Motif'), 'Pièce fendue');
    await user.click(within(dialog).getByRole('button', { name: 'Signaler une anomalie' }));
    await waitFor(() => expect(calls(runsSetAbnormal.name)).toHaveLength(1));
    expect(calls(runsSetAbnormal.name)[0]!.input).toEqual({ runId: FAB_RUNS.open, abnormal: true, reason: 'Pièce fendue' });
    expect(await screen.findByText('Anomalie signalée sur cet ordre : Pièce fendue')).toBeInTheDocument();
  });
});

describe('the run’s Vue d’ensemble and the shop floor', () => {
  it('minutes per step and per employee (names from employees.faces); no labour column without costs.view', async () => {
    renderAt(`/a/fabrication/vue-ensemble?run=${FAB_RUNS.closed}`, { server: { costs: true } });
    const steps = await screen.findByRole('table', { name: 'Étapes' });
    expect(within(steps).getByRole('row', { name: /2\. Assemblage/ })).toHaveTextContent('4 h 00');
    const work = screen.getByRole('table', { name: 'Temps par employé' });
    expect(await within(work).findByRole('row', { name: /Hamid/ })).toHaveTextContent('2. Assemblage');
    expect(within(steps).queryByText(/Main-d'œuvre/)).toBeNull();
  });

  it('with costs.view the labour per step is shown', async () => {
    renderAt(`/a/fabrication/vue-ensemble?run=${FAB_RUNS.closed}`, { permissions: [...MANAGER, 'costs.view'], server: { costs: true } });
    const steps = await screen.findByRole('table', { name: 'Étapes' });
    expect(within(steps).getByText("Main-d'œuvre (HT)")).toBeInTheDocument();
  });

  it('a confirmed line can be reversed with a reason (usages.reverse)', async () => {
    const { user, calls } = renderAt(`/a/fabrication/vue-ensemble?run=${FAB_RUNS.open}`);
    await user.click(await screen.findByRole('button', { name: 'Annuler la consommation' }));
    const dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByRole('button', { name: 'Annuler la consommation' }));
    expect(within(dialog).getByRole('alert')).toHaveTextContent('Indiquez le motif.');
    await user.type(within(dialog).getByLabelText('Motif'), 'Mauvais article');
    await user.click(within(dialog).getByRole('button', { name: 'Annuler la consommation' }));
    await waitFor(() => expect(calls(usagesReverse.name)).toHaveLength(1));
    expect(calls(usagesReverse.name)[0]!.input).toEqual({ usageId: usageId(2), reason: 'Mauvais article' });
  });

  it('no run chosen: a plain empty state', async () => {
    renderAt('/a/fabrication/vue-ensemble');
    expect(await screen.findByText('Aucun ordre de fabrication choisi.')).toBeInTheDocument();
  });

  it('floor steps in order with the names of who is on them', () => {
    const names = new Map([
      [stepId(1), 'Découpe'],
      [stepId(2), 'Assemblage'],
    ]);
    const nameOf = (id: string) => (id === workerId(2) ? 'Hamid' : '');
    expect(
      floorSteps(
        [
          { stepId: stepId(2), position: 2, running: [workerId(2), workerId(9)] },
          { stepId: stepId(1), position: 1, running: [] },
        ],
        names,
        nameOf,
      ),
    ).toEqual([
      { stepId: stepId(1), name: 'Découpe', people: [] },
      { stepId: stepId(2), name: 'Assemblage', people: ['Hamid'] },
    ]);
  });

  it('Atelier en direct: each open run with who is on which step', async () => {
    renderAt('/a/fabrication/atelier');
    const cards = await screen.findAllByRole('article', { name: /Table chêne 180/ });
    expect(cards).toHaveLength(2);
    const card = cards.find((c) => c.textContent?.includes('2026/0001'))!;
    const busy = (await within(card).findByText('Hamid')).closest('li')!;
    expect(busy).toHaveTextContent('Rachid');
    // nobody on a step: an empty circle, the word only for screen readers
    expect(within(card).getAllByText('Personne')[0]).toHaveClass('o-sr-only');
    expect(within(card).getByText('En cours')).toBeInTheDocument();
    expect(within(cards.find((c) => c !== card)!).getByText('En attente')).toBeInTheDocument();
    expect(busy).toHaveTextContent('Assemblage');
  });

  it('Atelier en direct with nothing open: the empty state', async () => {
    renderAt('/a/fabrication/atelier', { server: { empty: true } });
    expect(await screen.findByText('Aucun ordre de fabrication en cours.')).toBeInTheDocument();
  });
});

describe('Consommations à valider', () => {
  it('confirm input: the quantity only when the office changed it', () => {
    expect(confirmInput({ id: 'u', proposedQtyBase: '6.000' }, '6')).toEqual({ usageId: 'u', qtyBase: null });
    expect(confirmInput({ id: 'u', proposedQtyBase: '6.000' }, '5,5')).toEqual({ usageId: 'u', qtyBase: 5.5 });
    expect(reasonText('insufficient_stock')).toBe('Stock insuffisant à cet emplacement.');
    expect(reasonText('something_new')).toBe('something_new');
    expect(reasonText(null)).toBe('');
  });

  it('lists the waiting lines with names; Valider with a corrected quantity, Rejeter the other', async () => {
    const { user, calls } = renderAt('/a/fabrication/consommations');
    const first = await screen.findByRole('row', { name: /IT-0104 Plinthe chêne/ });
    expect(first).toHaveTextContent('2026/0001');
    expect(await within(first).findByText('Youssef')).toBeInTheDocument();
    const check = screen.getByRole('row', { name: /IT-0101/ });
    expect(check).toHaveTextContent('À vérifier');
    expect(check).toHaveTextContent('Stock insuffisant à cet emplacement.');
    await user.click(within(first).getByRole('button', { name: 'Valider' }));
    const dialog = await screen.findByRole('dialog', { name: 'Valider la consommation' });
    const qty = within(dialog).getByLabelText(/Quantité/);
    expect(qty).toBeRequired();
    await user.clear(qty);
    await user.type(qty, '5');
    await user.click(within(dialog).getByRole('button', { name: 'Valider' }));
    await waitFor(() => expect(calls(usagesConfirm.name)).toHaveLength(1));
    expect(calls(usagesConfirm.name)[0]!.input).toEqual({ usageId: usageId(1), qtyBase: 5 });
    await waitFor(() => expect(screen.queryByRole('row', { name: /IT-0104/ })).toBeNull());
    await user.click(within(screen.getByRole('row', { name: /IT-0101/ })).getByRole('button', { name: 'Rejeter' }));
    await user.click(within(await screen.findByRole('dialog', { name: 'Rejeter la consommation' })).getByRole('button', { name: 'Rejeter' }));
    await waitFor(() => expect(calls(usagesReject.name)).toHaveLength(1));
    expect(await screen.findByText('Aucune consommation à valider.')).toBeInTheDocument();
  });

  it('G8: the lines show from usages.to_confirm alone, never held back by the whole catalogue (items.list)', async () => {
    // a live company holds 13 000 products: items.list down (or slow) must not keep the page blank
    const { calls } = renderAt('/a/fabrication/consommations', { first: [failure(itemsList, 500, 'internal')] });
    const row = await screen.findByRole('row', { name: /IT-0104 Plinthe chêne/ });
    expect(row).toHaveTextContent('2026/0001');
    expect(row).toHaveTextContent('m²');
    expect(screen.queryByRole('alert')).toBeNull();
    for (const op of [unitsList, locationsList, runsList]) expect(calls(op.name)).toHaveLength(0);
  });

  it('a line decided meanwhile: already_decided in plain words, the list is read again', async () => {
    const { user } = renderAt('/a/fabrication/consommations', { first: [failure(usagesReject, 409, 'already_decided')] });
    const row = await screen.findByRole('row', { name: /IT-0104/ });
    await user.click(within(row).getByRole('button', { name: 'Rejeter' }));
    const dialog = await screen.findByRole('dialog', { name: 'Rejeter la consommation' });
    await user.click(within(dialog).getByRole('button', { name: 'Rejeter' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('déjà été traitée');
  });
});

describe('Produits fabriqués', () => {
  it('save inputs: only what changed; steps by id in their order, a removed step left out', () => {
    const p = product(FAB_PRODUCTS.table);
    const d = productDraft(p);
    expect(d.steps.map((s) => s.name)).toEqual(['Découpe', 'Assemblage', 'Ponçage', 'Vernis']);
    expect(productSaveInput(d, p)).toEqual({ id: p.id });
    expect(stepsSaveInput(d, p)).toBeNull();
    expect(productSaveInput({ ...d, name: ' Table 200 ', stockItem: null }, p)).toEqual({ id: p.id, name: 'Table 200', stockItemId: null });
    const edited = { ...d, steps: [d.steps[1]!, { ...d.steps[0]!, name: 'Découpe CNC' }] };
    expect(stepsSaveInput(edited, p)).toEqual({ productId: p.id, steps: [{ id: stepId(2) }, { id: stepId(1), name: 'Découpe CNC' }] });
  });

  it('a step added in the editor without its picture is refused before any call', () => {
    const d = productDraft(product(FAB_PRODUCTS.table));
    expect(validateProduct({ ...d, steps: [...d.steps, { key: 'n', id: null, name: 'Emballage' }] })).toEqual({ lines: 'required' });
    expect(validateProduct({ ...d, name: ' ' })).toEqual({ name: 'required' });
  });

  it('Ajouter une étape keeps every active step and adds the new one with its picture', () => {
    const p = product(FAB_PRODUCTS.vasque);
    expect(addStepInput(p, ' Emballage ', '00000000-0000-4000-8000-000000000009')).toEqual({
      productId: p.id,
      steps: [{ id: stepId(11) }, { id: stepId(12) }, { name: 'Emballage', photoPath: 'file:00000000-0000-4000-8000-000000000009' }],
    });
  });

  it('the list shows active products with their step count; the form renames a step', async () => {
    const { user, calls } = renderAt('/a/fabrication/fiches');
    const row = await screen.findByRole('row', { name: /Table chêne 180/ });
    expect(row).toHaveTextContent('4');
    expect(screen.queryByRole('row', { name: /Étagère pin/ })).toBeNull();
    await user.click(within(row).getByText('Table chêne 180'));
    const step = await screen.findByLabelText('Étape 1');
    await user.clear(step);
    await user.type(step, 'Découpe CNC');
    await user.click(screen.getByRole('button', { name: 'Enregistrer' }));
    await waitFor(() => expect(calls(productsSaveSteps.name)).toHaveLength(1));
    expect(calls(productsSave.name)).toHaveLength(0);
    expect((calls(productsSaveSteps.name)[0]!.input as OpInput<typeof productsSaveSteps>).steps[0]).toEqual({ id: stepId(1), name: 'Découpe CNC' });
  });

  it('Ajouter une étape uploads the picture, then sends the steps', async () => {
    const { user, calls } = renderAt(`/a/fabrication/fiches/${FAB_PRODUCTS.vasque}`);
    await user.click(await screen.findByRole('button', { name: 'Ajouter une étape' }));
    const dialog = await screen.findByRole('dialog', { name: 'Ajouter une étape' });
    // 2026-12-18 info sweep: "added at the end" stays written; what the workers see is behind the "i"
    expect(within(dialog).getByText("L'étape s'ajoute à la fin.")).toBeVisible();
    const seen = within(dialog).getByText(/Sa photo est celle que les ouvriers voient/);
    expect(seen).not.toBeVisible();
    await user.click(within(dialog).getByRole('button', { name: 'Information : Ce que voient les ouvriers' }));
    expect(seen).toBeVisible();
    await user.click(within(dialog).getByRole('button', { name: 'Information : Ce que voient les ouvriers' }));
    await user.click(within(dialog).getByRole('button', { name: 'Ajouter' }));
    expect(within(dialog).getByRole('alert')).toHaveTextContent("Indiquez le nom de l'étape.");
    await user.type(within(dialog).getByLabelText('Étape'), 'Emballage');
    await user.upload(within(dialog).getByLabelText('Photo'), new File(['jpg'], 'etape.jpg', { type: 'image/jpeg' }));
    await user.click(within(dialog).getByRole('button', { name: 'Ajouter' }));
    await waitFor(() => expect(calls(productsSaveSteps.name)).toHaveLength(1));
    expect(calls('POST /v1/files')).toHaveLength(1);
    const sent = calls(productsSaveSteps.name)[0]!.input as OpInput<typeof productsSaveSteps>;
    expect(sent.steps).toHaveLength(3);
    expect(sent.steps[2]).toMatchObject({ name: 'Emballage', photoPath: expect.stringMatching(/^file:[0-9a-f-]{36}$/) });
  });
});

describe('Consommations Bureau queue summary and filters', () => {
  it('shows the Bureau page shell, queue counts, and filters anomalies in one click', async () => {
    const { user } = renderAt('/a/fabrication/consommations');
    const row = await screen.findByRole('row', { name: /IT-0104 Plinthe chêne/ });
    expect(row.closest('[data-bureau]')).toHaveAttribute('data-bureau', 'page');
    const summary = screen.getByRole('region', { name: 'File de contrôle' });
    expect(summary).toHaveTextContent('2');
    expect(summary).toHaveTextContent('1');
    const checkBtn = screen.getByRole('button', { name: 'À vérifier' });
    await user.click(checkBtn);
    expect(checkBtn).toHaveAttribute('aria-pressed', 'true');
    expect(screen.queryByRole('row', { name: /IT-0104 Plinthe chêne/ })).toBeNull();
    expect(screen.getByRole('row', { name: /IT-0101 Carreau 60x60 gris/ })).toBeInTheDocument();
  });

  it('keeps phone run-link touch targets at 48x48 (--mo-s-10) in fabrication.css', async () => {
    const { readFileSync } = await import('node:fs');
    const { join } = await import('node:path');
    const css = readFileSync(join(process.cwd(), 'src/apps/fabrication/fabrication.css'), 'utf8');
    expect(css).toMatch(/\.o-fab-table--dense\s+td\[data-col="run"\]\s+a\s*\{[^}]*min-block-size:\s*var\(--mo-s-10\)/);
    expect(css).toMatch(/\.o-fab-table--dense\s+td\[data-col="run"\]\s+a\s*\{[^}]*min-inline-size:\s*var\(--mo-s-10\)/);
    expect(css).not.toMatch(/\.o-fab-table--dense\s+td\[data-col="run"\]\s+a\s*\{[^}]*min-block-size:\s*var\(--mo-s-8\)/);
    expect(css).toMatch(/\[data-form="fabrication\.run\.form"\]\s+\.o-form-dirty:has\(>\s*\.o-btn--primary\)\s*>\s*button/);
  });
});
