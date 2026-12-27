// W2-E Fabrication (trade swarm, Atelier Bois): the run's store (new run, close default), cancel an open run with a
// reason, the office enters a material line (usages.add), the close of a lot-tracked finished item asks the lot
// number + expiry, a lot-tracked line on Consommations à valider offers its lot (required when the server asked for
// it), Nouveau on Produits fabriqués (name + picture, then the form), no inline step row, no reversal on a closed
// run, the polish of Vue d'ensemble (Consommé blank for a rejected line, "< 1 min"); the location kinds (PACK-01).
import { itemsList, itemsPick, mePermissions, productsSave, runsCancel, runsClose, usagesAdd, usagesConfirm, type OpInput } from '@erp/contract';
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
import { INV_ITEMS, invItemId, invUnitId, locId } from '../../inventaire/fixtures';
import { kindOptions, locationDraft } from '../../inventaire/configuration';
import { APPS } from '../../registry';
import { usedQtyText } from '../apercu';
import { FABRICATION } from '../app';
import { confirmInput, reasonText } from '../consommations';
import { FAB_LOTS, FAB_RUNS, fabricationServer, lotId, usageId, workerId, type FabricationOptions } from '../fixtures';
import { closeInput, expiryPast, lotLabel, minutesText, runBanner, runCode, runCreateInput, runDraft, runPlaces, usageRefusalText, type Run } from '../ordres';
import { newProductInput } from '../produits';
import { projectRunsPath, projectSmartButtons } from '../../projets/projects';

const VIEWS: ViewRenderers = {
  list: (p) => <ListView {...p} />,
  kanban: (p) => <KanbanView {...p} />,
  form: (p) => (p.action.form && p.recordId ? <FormView def={p.action.form} recordId={p.recordId} /> : null),
};
const MANAGER = ['production.manage', 'production.confirm', 'production.draft', 'catalog.edit', 'stock.view_movements', 'stock.post'];
const apps = [...APPS.filter((a) => a.id !== FABRICATION.id), FABRICATION];

/** items.list with IT-0104 lot-tracked (the inventory demo has no lot item). */
const lotItems = fixture(
  itemsList,
  INV_ITEMS.map((it) => ({
    id: it.id,
    code: it.code,
    name: it.name,
    photoPath: 'file:00000000-0000-4000-8000-000000000999',
    baseUnitId: invUnitId(it.unit),
    minQtyBase: null,
    tracksBatches: it.id === invItemId(4),
    active: true,
    qtyBase: '10.000',
    salePriceCentimes: null,
    saleVatRateBp: null,
    invoicePolicy: 'order' as const,
  })),
);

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

describe('W2-E pure rules', () => {
  it('a new run sends its store; the stores offered leave out the damaged, inactive and site stores', () => {
    const d = { ...runDraft(null), product: { value: 'p', label: 'P' }, location: locId(3) };
    expect(runCreateInput(d)).toEqual({ productId: 'p', quantity: 1, projectId: null, locationId: locId(3) });
    const all = [
      { id: 'a', active: true, kind: 'warehouse' },
      { id: 'b', active: true, kind: 'damaged' },
      { id: 'c', active: false, kind: 'warehouse' },
      { id: 'd', active: true, kind: 'site' },
      { id: 'e', active: true, kind: 'vehicle' },
    ];
    expect(runPlaces(all).map((l) => l.id)).toEqual(['a', 'e']);
  });

  it('runs.close of a lot-tracked item: the lot number trimmed, the expiry or null', () => {
    expect(closeInput('r', true, '2', 'loc', { number: ' OF-1 ', expiry: '2027-06-30' })).toEqual({ runId: 'r', outputQty: 2, outputLocationId: 'loc', outputBatchNumber: 'OF-1', outputExpiryDate: '2027-06-30' });
    expect(closeInput('r', true, '2', 'loc', { number: 'OF-1', expiry: '' })).toEqual({ runId: 'r', outputQty: 2, outputLocationId: 'loc', outputBatchNumber: 'OF-1', outputExpiryDate: null });
  });

  it('a cancelled run says why; refusals of the new codes in plain words', () => {
    expect(runBanner(run('cancelled'))).toMatchObject({ tone: 'warning', text: 'Ordre annulé : Créé deux fois' });
    // the labour kept on the project is said when the server sends it (costs.view)
    expect(runBanner({ ...run('cancelled'), labourCentimes: 6000 })?.text).toMatch(/^Ordre annulé : Créé deux fois Le temps passé reste compté sur le projet : 60,00\s?DH\.$/);
    expect(expiryPast('2026-01-01', '2026-11-26')).toBe(true);
    expect(expiryPast('2026-11-26', '2026-11-26')).toBe(false);
    expect(expiryPast('', '2026-11-26')).toBe(false);
    expect(runCode(new ApiFailure(409, 'run_has_usage'))).toBe('run_has_usage');
    expect(runCode(new ApiFailure(409, 'batch_expiry_conflict'))).toBe('batch_expiry_conflict');
    expect(runCode(new ApiFailure(409, 'run_closed'))).toBe('run_closed');
    // a material line refused with invalid_movement no longer shows the run-close sentence
    expect(usageRefusalText(new ApiFailure(400, 'invalid_movement'))).toContain('emplacement est archivé');
    expect(usageRefusalText(new ApiFailure(400, 'invalid_movement'))).not.toContain('production');
  });

  it('lots: the run’s quantity out, else the stock, then the expiry; a lot item always says its lot (Automatique = null)', () => {
    expect(lotLabel(FAB_LOTS[0]!)).toBe('LOT-A · sorti pour cet ordre : 2 · péremption 31/01/2027');
    expect(lotLabel({ batchNumber: 'L9', expiryDate: '2027-01-31', outQtyBase: '0.000', stockQtyBase: '0.000' })).toBe('L9 · péremption 31/01/2027');
    expect(lotLabel(FAB_LOTS[1]!)).toBe('LOT-B · en stock : 4');
    expect(confirmInput({ id: 'u', proposedQtyBase: '1.000' }, '1', lotId(1))).toEqual({ usageId: 'u', qtyBase: null, batchId: lotId(1) });
    expect(confirmInput({ id: 'u', proposedQtyBase: '1.000' }, '1', '')).toEqual({ usageId: 'u', qtyBase: null, batchId: null });
    expect(confirmInput({ id: 'u', proposedQtyBase: '1.000' }, '1')).toEqual({ usageId: 'u', qtyBase: null });
    expect(reasonText('batch_required')).toBe('Choisissez le lot dans lequel la matière revient.');
  });

  it('Vue d’ensemble polish: Consommé blank for a rejected / reversed line; a few seconds = "< 1 min"', () => {
    expect(usedQtyText({ status: 'confirmed', qtyBase: '1.500', proposedQtyBase: '2.000' })).toBe('1,5');
    expect(usedQtyText({ status: 'proposed', qtyBase: null, proposedQtyBase: '2.000' })).toBe('2');
    expect(usedQtyText({ status: 'rejected', qtyBase: null, proposedQtyBase: '1.000' })).toBe('');
    expect(minutesText(0.2504)).toBe('< 1 min');
    expect(minutesText(0)).toBe('0 min');
  });

  it('PACK-01: "Chantier" is never offered on a new or edited store, only shown on a site store', () => {
    expect(kindOptions(locationDraft(null))).toEqual(['warehouse', 'vehicle', 'damaged']);
    expect(kindOptions(locationDraft({ id: 'x', kind: 'warehouse', name: 'D', photoPath: null, isDefault: false, active: true }))).not.toContain('site');
    expect(kindOptions(locationDraft({ id: 's', kind: 'site', name: 'Chantier', photoPath: null, isDefault: false, active: true }))).toContain('site');
  });

  it('FAB-07.4: the project form opens its runs in Fabrication (every state, search by project)', () => {
    expect(projectRunsPath('00000000-0000-4000-8075-000000000001')).toBe('/a/fabrication/ordres?f=&q=project%3A00000000-0000-4000-8075-000000000001');
    const rec = { id: 'p', name: 'Cuisine Cèdre', sitePath: null, taskCount: 0, quoteCount: null, orderCount: null, invoiceCount: null, documentCount: 0 };
    const ids = (runCount: number | null) => projectSmartButtons({ ...rec, runCount } as never).map((b) => b.id);
    expect(ids(2)).toContain('runs');
    const btn = projectSmartButtons({ ...rec, runCount: 2 } as never).find((b) => b.id === 'runs');
    expect(btn).toMatchObject({ count: 2, to: projectRunsPath('p') });
    expect(btn?.needs).toBeUndefined();
    expect(ids(0)).not.toContain('runs');
    expect(ids(null)).not.toContain('runs');
  });

  it('a new manufactured product: the name trimmed and the uploaded picture', () => {
    expect(newProductInput(' Armoire ', '00000000-0000-4000-8000-000000000009')).toEqual({ name: 'Armoire', photoPath: 'file:00000000-0000-4000-8000-000000000009' });
  });
});

describe('W2-E screens', () => {
  it('Clôturer a lot-tracked finished item: the lot number (prefilled) and expiry go to runs.close', async () => {
    const { user, calls, fab } = renderAt(`/a/fabrication/ordres/${FAB_RUNS.open}`, { server: { lotOutput: true } });
    const d = fab.runs.get(FAB_RUNS.open)!;
    d.run.usages = d.run.usages.filter((u) => u.status === 'confirmed');
    d.running = {};
    await user.click(await screen.findByRole('button', { name: 'Clôturer' }));
    const dialog = await screen.findByRole('dialog', { name: "Clôturer l'ordre de fabrication" });
    const lot = await within(dialog).findByLabelText('Numéro de lot');
    expect(lot).toHaveValue('OF-2026-0001');
    await user.clear(lot);
    await user.click(within(dialog).getByRole('button', { name: 'Clôturer' }));
    expect(within(dialog).getByRole('alert')).toHaveTextContent('Indiquez le numéro de lot des produits finis.');
    await user.type(lot, 'LOT-TB-01');
    // G2: typed jj/mm/aaaa (our DateInput; the browser's box showed mm/dd/yyyy), sent ISO below
    await user.type(within(dialog).getByLabelText('Date de péremption (facultatif)'), '30/06/2027');
    await user.click(within(dialog).getByRole('button', { name: 'Clôturer' }));
    await waitFor(() => expect(calls(runsClose.name)).toHaveLength(1));
    expect(calls(runsClose.name)[0]!.input).toEqual({ runId: FAB_RUNS.open, outputQty: 4, outputLocationId: locId(1), outputBatchNumber: 'LOT-TB-01', outputExpiryDate: '2027-06-30' });
  });

  it('Clôturer: the run’s store is the default place of the finished goods', async () => {
    const { user, calls, fab } = renderAt(`/a/fabrication/ordres/${FAB_RUNS.open}`);
    const d = fab.runs.get(FAB_RUNS.open)!;
    d.run.usages = d.run.usages.filter((u) => u.status === 'confirmed');
    d.running = {};
    d.run.locationId = locId(3);
    d.run.locationName = 'Camion 1';
    expect(await screen.findByText('Camion 1')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Clôturer' }));
    const dialog = await screen.findByRole('dialog', { name: "Clôturer l'ordre de fabrication" });
    await within(dialog).findByLabelText('Quantité produite');
    await user.click(within(dialog).getByRole('button', { name: 'Clôturer' }));
    await waitFor(() => expect(calls(runsClose.name)).toHaveLength(1));
    expect((calls(runsClose.name)[0]!.input as OpInput<typeof runsClose>).outputLocationId).toBe(locId(3));
  });

  it('Annuler l’ordre: a reason is required; with a confirmed line the server refuses in plain words', async () => {
    const { user, calls } = renderAt(`/a/fabrication/ordres/${FAB_RUNS.open}`);
    await user.click(await screen.findByRole('button', { name: "Annuler l'ordre" }));
    const dialog = await screen.findByRole('dialog', { name: "Annuler l'ordre de fabrication" });
    await user.click(within(dialog).getByRole('button', { name: "Annuler l'ordre" }));
    expect(within(dialog).getByRole('alert')).toHaveTextContent('Indiquez le motif.');
    await user.type(within(dialog).getByLabelText('Motif'), 'Créé par erreur');
    await user.click(within(dialog).getByRole('button', { name: "Annuler l'ordre" }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('consommations validées');
    expect(calls(runsCancel.name)[0]!.input).toEqual({ runId: FAB_RUNS.open, reason: 'Créé par erreur' });
  });

  it('Annuler l’ordre on a run without confirmed line: cancelled, the banner gives the reason', async () => {
    const { user, fab } = renderAt(`/a/fabrication/ordres/${FAB_RUNS.abnormal}`);
    await user.click(await screen.findByRole('button', { name: "Annuler l'ordre" }));
    const dialog = await screen.findByRole('dialog', { name: "Annuler l'ordre de fabrication" });
    await user.type(within(dialog).getByLabelText('Motif'), 'Doublon');
    await user.click(within(dialog).getByRole('button', { name: "Annuler l'ordre" }));
    expect(await screen.findByText('Ordre annulé : Doublon')).toBeInTheDocument();
    expect(fab.runs.get(FAB_RUNS.abnormal)!.run.status).toBe('cancelled');
  });

  it('Saisir une consommation: item, quantity, employee -> usages.add (one event id), confirmed', async () => {
    const { user, calls, fab } = renderAt(`/a/fabrication/ordres/${FAB_RUNS.open}`);
    await user.click(await screen.findByRole('button', { name: 'Saisir une consommation' }));
    const dialog = await screen.findByRole('dialog', { name: 'Saisir une consommation' });
    await user.click(within(dialog).getByRole('button', { name: 'Enregistrer' }));
    expect(within(dialog).getByRole('alert')).toHaveTextContent('Choisissez le composant');
    await user.type(within(dialog).getByRole('combobox', { name: 'Composant' }), 'IT-0101');
    await user.click(await within(dialog).findByRole('option', { name: /IT-0101/ }));
    await user.type(within(dialog).getByLabelText(/^Quantité/), '3');
    await user.click(within(dialog).getByRole('radio', { name: 'Retourné' }));
    await waitFor(() => expect(within(dialog).getByRole('option', { name: 'Hamid' })).toBeInTheDocument());
    await user.selectOptions(within(dialog).getByLabelText('Employé'), workerId(2));
    await user.click(within(dialog).getByRole('button', { name: 'Enregistrer' }));
    await waitFor(() => expect(calls(usagesAdd.name)).toHaveLength(1));
    const sent = calls(usagesAdd.name)[0]!.input as OpInput<typeof usagesAdd>;
    expect(sent).toMatchObject({ runId: FAB_RUNS.open, itemId: invItemId(1), qty: 3, direction: 'returned', employeeId: workerId(2), batchId: null });
    expect(sent.clientEventId).toMatch(/^[0-9a-f-]{36}$/);
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Saisir une consommation' })).toBeNull());
    expect(fab.runs.get(FAB_RUNS.open)!.run.usages.some((u) => u.id === sent.clientEventId && u.status === 'confirmed')).toBe(true);
  });

  it('Consommations: a lot-tracked line asked back (batch_required) needs its lot; the lot goes with usages.confirm', async () => {
    const first = [lotItems];
    const { user, calls, fab } = renderAt('/a/fabrication/consommations', { first });
    const u = fab.runs.get(FAB_RUNS.open)!.run.usages.find((x) => x.id === usageId(1))!;
    Object.assign(u, { direction: 'returned', status: 'needs_check', checkReason: 'batch_required' });
    const row = await screen.findByRole('row', { name: /IT-0104/ });
    expect(row).toHaveTextContent('Choisissez le lot dans lequel la matière revient.');
    await user.click(within(row).getByRole('button', { name: 'Valider' }));
    const dialog = await screen.findByRole('dialog', { name: 'Valider la consommation' });
    const lot = await within(dialog).findByLabelText('Lot');
    await waitFor(() => expect(within(lot).getByRole('option', { name: /LOT-A/ })).toBeInTheDocument());
    expect(within(lot).getByRole('option', { name: 'Choisissez le lot' })).toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: 'Valider' }));
    expect(within(dialog).getByRole('alert')).toHaveTextContent('Choisissez le lot.');
    await user.selectOptions(lot, lotId(1));
    await user.click(within(dialog).getByRole('button', { name: 'Valider' }));
    await waitFor(() => expect(calls(usagesConfirm.name)).toHaveLength(1));
    expect(calls(usagesConfirm.name)[0]!.input).toEqual({ usageId: usageId(1), qtyBase: null, batchId: lotId(1) });
  });

  it('Consommations: a lot-tracked used line offers "Automatique"; Automatique = batchId null', async () => {
    const { user, calls } = renderAt('/a/fabrication/consommations', { first: [lotItems] });
    const row = await screen.findByRole('row', { name: /IT-0104/ });
    await user.click(within(row).getByRole('button', { name: 'Valider' }));
    const dialog = await screen.findByRole('dialog', { name: 'Valider la consommation' });
    const lot = await within(dialog).findByLabelText('Lot');
    expect(within(lot).getByRole('option', { name: /Automatique/ })).toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: 'Valider' }));
    await waitFor(() => expect(calls(usagesConfirm.name)).toHaveLength(1));
    expect(calls(usagesConfirm.name)[0]!.input).toEqual({ usageId: usageId(1), qtyBase: null, batchId: null });
  });

  it('Consommations: the lot stored on the line is preselected and said; switching to Automatique clears it', async () => {
    const { user, calls, fab } = renderAt('/a/fabrication/consommations', { first: [lotItems] });
    fab.runs.get(FAB_RUNS.open)!.run.usages.find((x) => x.id === usageId(1))!.batchId = lotId(2);
    const row = await screen.findByRole('row', { name: /IT-0104/ });
    await user.click(within(row).getByRole('button', { name: 'Valider' }));
    const dialog = await screen.findByRole('dialog', { name: 'Valider la consommation' });
    const lot = await within(dialog).findByLabelText('Lot');
    await waitFor(() => expect(lot).toHaveValue(lotId(2)));
    expect(within(dialog).getByText('Lot indiqué sur la ligne : LOT-B')).toBeInTheDocument();
    await user.selectOptions(lot, '');
    await user.click(within(dialog).getByRole('button', { name: 'Valider' }));
    await waitFor(() => expect(calls(usagesConfirm.name)).toHaveLength(1));
    expect(calls(usagesConfirm.name)[0]!.input).toEqual({ usageId: usageId(1), qtyBase: null, batchId: null });
  });

  async function openAddUsage(user: ReturnType<typeof userEvent.setup>, opts: { pickEmployee?: boolean; query?: string; optionRe?: RegExp } = {}) {
    await user.click(await screen.findByRole('button', { name: 'Saisir une consommation' }));
    const dialog = await screen.findByRole('dialog', { name: 'Saisir une consommation' });
    const itemBox = within(dialog).getByRole('combobox', { name: 'Composant' });
    await user.type(itemBox, opts.query ?? 'IT-0101');
    const opt = await within(dialog).findByRole('option', { name: opts.optionRe ?? /IT-0101/ });
    await user.click(opt);
    const qty = within(dialog).getByLabelText(/^Quantité/);
    await user.type(qty, '3');
    if (opts.pickEmployee !== false) {
      await waitFor(() => expect(within(dialog).getByRole('option', { name: 'Hamid' })).toBeInTheDocument());
      await user.selectOptions(within(dialog).getByLabelText('Employé'), workerId(2));
    }
    return { dialog, qty, save: within(dialog).getByRole('button', { name: 'Enregistrer' }) };
  }
  const eventIds = (calls: (n: string) => { input: unknown }[]) => calls(usagesAdd.name).map((c) => (c.input as OpInput<typeof usagesAdd>).clientEventId);

  it('C2: Saisir une consommation uses searchable items.pick (never items.list), shows unit & lot picker, and defaults Employé to signed-in user', async () => {
    const lotPick = fixture(itemsPick, [
      {
        id: invItemId(4),
        code: 'IT-0104',
        name: 'Plinthe chêne',
        baseUnitId: invUnitId(1),
        tracksBatches: true,
        packaging: { itemId: invItemId(4), baseUnitId: invUnitId(1), baseUnitCode: 'm', weightGrams: null, packagings: [], barcodes: [] },
      },
    ]);
    const { user, calls } = renderAt(`/a/fabrication/ordres/${FAB_RUNS.open}`, { first: [lotPick] });
    const { dialog, save } = await openAddUsage(user, { pickEmployee: false, query: 'IT-0104', optionRe: /IT-0104/ });
    // items.list was never called by AddUsageDialog; items.pick was used instead
    expect(calls('items.list')).toHaveLength(0);
    expect(calls('items.pick').length).toBeGreaterThan(0);
    // Unit code from picked item appears in Quantité label, and Lot picker appears for lot-tracked item
    expect(within(dialog).getByLabelText('Quantité (m)')).toBeInTheDocument();
    expect(await within(dialog).findByLabelText('Lot')).toBeInTheDocument();
    // Signed-in user's employee (Youssef, workerId(1)) is preselected automatically
    await waitFor(() => expect(within(dialog).getByLabelText('Employé')).toHaveValue(workerId(1)));
    await user.click(save);
    await waitFor(() => expect(calls(usagesAdd.name)).toHaveLength(1));
    expect(calls(usagesAdd.name)[0]!.input).toMatchObject({ itemId: invItemId(4), employeeId: workerId(1), qty: 3 });
  });

  it('C2: when signed-in user has no employee row, shows "Ajoutez d\'abord cette personne dans Employés" with link, not generic error', async () => {
    const { user, calls } = renderAt(`/a/fabrication/ordres/${FAB_RUNS.open}`, { server: { noSelfEmployee: true } });
    const { dialog, save } = await openAddUsage(user, { pickEmployee: false });
    expect(within(dialog).getByLabelText('Employé')).toHaveValue('');
    expect(within(dialog).getByText("Ajoutez d'abord cette personne dans Employés")).toBeInTheDocument();
    expect(within(dialog).getByRole('link', { name: 'Ouvrir Employés' })).toHaveAttribute('href', '/a/employes/employes');
    await user.click(save);
    const alert = within(dialog).getByRole('alert');
    expect(alert).toHaveTextContent("Ajoutez d'abord cette personne dans Employés");
    expect(within(alert).getByRole('link', { name: 'Ouvrir Employés' })).toHaveAttribute('href', '/a/employes/employes');
    expect(calls(usagesAdd.name)).toHaveLength(0);
  });

  it('Saisir une consommation: a retry without change keeps the event id', async () => {
    const { user, calls } = renderAt(`/a/fabrication/ordres/${FAB_RUNS.open}`, { first: [failure(usagesAdd, 400, 'invalid_quantity')] });
    const { save } = await openAddUsage(user);
    await user.click(save);
    await waitFor(() => expect(calls(usagesAdd.name)).toHaveLength(1));
    await user.click(save);
    await waitFor(() => expect(calls(usagesAdd.name)).toHaveLength(2));
    const ids = eventIds(calls);
    expect(ids[1]).toBe(ids[0]);
  });

  it('Saisir une consommation: a changed field makes a new event id', async () => {
    const { user, calls } = renderAt(`/a/fabrication/ordres/${FAB_RUNS.open}`, { first: [failure(usagesAdd, 400, 'invalid_quantity')] });
    const { qty, save } = await openAddUsage(user);
    await user.click(save);
    await waitFor(() => expect(calls(usagesAdd.name)).toHaveLength(1));
    await user.type(qty, '5');
    await user.click(save);
    await waitFor(() => expect(calls(usagesAdd.name)).toHaveLength(2));
    const ids = eventIds(calls);
    expect(ids[1]).not.toBe(ids[0]);
    expect((calls(usagesAdd.name)[1]!.input as OpInput<typeof usagesAdd>).qty).toBe(35);
  });

  it('Vue d’ensemble of a closed run: no "Annuler la consommation"', async () => {
    renderAt(`/a/fabrication/vue-ensemble?run=${FAB_RUNS.closed}`);
    await screen.findByRole('table', { name: 'Composants' });
    expect(screen.queryByRole('button', { name: 'Annuler la consommation' })).toBeNull();
  });

  it('Produits fabriqués › Nouveau: name + picture -> upload, products.save, the new form opens', async () => {
    const { user, calls, router } = renderAt('/a/fabrication/fiches');
    await screen.findByRole('row', { name: /Table chêne 180/ });
    await user.click(screen.getByRole('button', { name: 'Nouveau' }));
    const dialog = await screen.findByRole('dialog', { name: 'Nouveau produit fabriqué' });
    // 2026-12-18 info sweep: the next step stays written; what the workers see is behind the "i"
    expect(within(dialog).getByText("Ensuite, sur la fiche : le produit en stock et les étapes.")).toBeVisible();
    const seen = within(dialog).getByText(/Le nom et la photo sont ceux que les ouvriers voient/);
    expect(seen).not.toBeVisible();
    await user.click(within(dialog).getByRole('button', { name: 'Information : Ce que voient les ouvriers' }));
    expect(seen).toBeVisible();
    await user.click(within(dialog).getByRole('button', { name: 'Information : Ce que voient les ouvriers' }));
    await user.click(within(dialog).getByRole('button', { name: 'Créer' }));
    expect(within(dialog).getByRole('alert')).toHaveTextContent('Indiquez le nom du produit.');
    await user.type(within(dialog).getByLabelText('Nom'), 'Armoire cèdre');
    await user.click(within(dialog).getByRole('button', { name: 'Créer' }));
    expect(within(dialog).getByRole('alert')).toHaveTextContent('Choisissez la photo du produit.');
    await user.upload(within(dialog).getByLabelText('Photo'), new File(['jpg'], 'armoire.jpg', { type: 'image/jpeg' }));
    await user.click(within(dialog).getByRole('button', { name: 'Créer' }));
    await waitFor(() => expect(calls(productsSave.name)).toHaveLength(1));
    expect(calls('POST /v1/files')).toHaveLength(1);
    expect(calls(productsSave.name)[0]!.input).toMatchObject({ name: 'Armoire cèdre', photoPath: expect.stringMatching(/^file:[0-9a-f-]{36}$/) });
    await waitFor(() => expect(router.state.location.pathname).toMatch(/^\/a\/fabrication\/fiches\/[0-9a-f-]{36}$/));
  });

  it('Produits fabriqués › Étapes: no inline "Ajouter un produit" row; the hint points to "Ajouter une étape"', async () => {
    renderAt(`/a/fabrication/fiches/${FAB_PRODUCTS_TABLE}`);
    await screen.findByLabelText('Étape 1');
    expect(screen.queryByRole('button', { name: 'Ajouter un produit' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Ajouter une ligne' })).toBeNull();
    expect(screen.getByText(/utilisez « Ajouter une étape » en haut/)).toBeInTheDocument();
  });
});

const FAB_PRODUCTS_TABLE = '00000000-0000-4000-8071-000000000001';
