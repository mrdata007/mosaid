// CW1 Chantiers: the tile and menus by right, progress in bp both ways, the request lines as site_requests.draft
// takes them (an untouched blank line is never sent), the office's buttons by right, the event-id rule, the site
// row rule (a chief sees only his site), the create dialog (default lots, direct mode), the form (changed keys
// only), lots progress (chef allowed, planned amount only with costs.view), the team, the site store (Utilisé /
// Compter), the phone request, the office's Refuser / Transférer on a request, and the chief's phone page.
import { mePermissions, type OpInput, chantiersCreate, chantiersSetMembers, chantiersUpdate, projectLotsSetProgress, siteRequestsDecide, siteStockCancelDirectReceipt, siteRequestsDraft, siteRequestsToTransfer, siteStockCount, siteStockUse } from '@erp/contract';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { describe, expect, it } from 'vitest';
import { ApiFailure } from '../../../api/errors';
import { createQueryClient } from '../../../api/query';
import { fixture, fixtureTransport, type FixtureEntry } from '../../../api/transport';
import { SessionGate } from '../../../auth/SessionGate';
import '../../../i18n';
import { appRoutes } from '../../../router';
import { ShellConfigProvider, type ViewRenderers } from '../../../shell/context';
import { FormView } from '../../../views/form/FormView';
import { KanbanView } from '../../../views/kanban/KanbanView';
import { ListView } from '../../../views/list/ListView';
import { chatterServer } from '../../chatter-fixtures';
import { companyServer } from '../../fixtures';
import { APPS, visibleApps, visibleMenu } from '../../registry';
import { CHANTIERS } from '../app';
import { cardSubtitle, chantierDraft, chantierFields, createInput, nextSteps, type Chantier } from '../chantiers';
import { SiteEvent, siteCode, withSiteEvent } from '../events';
import { chantiersServer, itemId, locId, lotId, moveId, OWNER_CODES, receiptId, reqId, ROLE_CODES, siteId, unitId, type ChantiersOptions } from '../fixtures';
import { barPercent, canCancelDirect, directRows, formatBp, newRequestLine, officeLineErrors, parsePercent, requestButtons, requestErrors, requestLinesInput, transferQtyFor } from '../logic';
import { requestSmartButtons, transferItemChange, transferLinesOf, transferPath, type SiteRequest } from '../requests';
import { canSetProgress, withMember, withoutMember } from '../panels';

const VIEWS: ViewRenderers = {
  list: (p) => <ListView {...p} />,
  kanban: (p) => <KanbanView {...p} />,
  form: (p) => (p.action.form && p.recordId ? <FormView def={p.action.form} recordId={p.recordId} /> : null),
};

type Role = keyof typeof ROLE_CODES;

function renderAt(path: string, opts: { role?: Role; first?: FixtureEntry[]; server?: ChantiersOptions } = {}) {
  const codes = opts.server?.codes ?? ROLE_CODES[opts.role ?? 'owner'];
  const cw = chantiersServer({ codes, ...opts.server });
  const own = [...(opts.first ?? []), fixture(mePermissions, [...codes]), ...companyServer(), ...cw.entries];
  // S3: the project's chatter under the site form (ops this server does not answer itself)
  const chatter = chatterServer().entries.filter((e) => !own.some((o) => o.op === e.op));
  const transport = fixtureTransport([...own, ...chatter], {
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
  return { router, cw, user: userEvent.setup(), calls: (name: string) => transport.calls.filter((c) => c.name === name) };
}

describe('Chantiers app by right', () => {
  it('the tile needs sites.view; Demandes and Sur le chantier for every holder; not for a workshop role', () => {
    expect(visibleApps([CHANTIERS], new Set(['sales.view']))).toHaveLength(0);
    expect(visibleApps([CHANTIERS], new Set(ROLE_CODES.chef))).toHaveLength(1);
    const chef = JSON.stringify(visibleMenu(CHANTIERS, new Set(ROLE_CODES.chef)));
    for (const live of ['"chantiers"', '"terrain"', '"demandes"']) expect(chef).toContain(live);
    expect(APPS).toContain(CHANTIERS);
  });
});

describe('B2 transfer lines (pure): the quantity sent is in the item base unit', () => {
  const line = (position: number, itemId: string | null, qty: string, unitId: string | null, unitCode: string | null) => ({ position, itemId, itemName: null, text: 'x', photoPath: null, qty, unitId, unitCode });
  const base = (iid: string) => (iid === itemId(1) ? unitId(1) : iid === itemId(2) ? unitId(2) : null);
  const req = (lines: ReturnType<typeof line>[]) => ({ lines }) as unknown as SiteRequest;

  it('copies the quantity asked only when its unit is the item base unit (or none was given)', () => {
    const out = transferLinesOf(
      req([line(1, itemId(1), '20.000', unitId(1), 'sac'), line(2, itemId(1), '2.000', unitId(3), 'barre'), line(3, null, '5.000', null, null), line(4, null, '3.000', unitId(2), 'm³'), line(5, itemId(2), '1.500', null, null)]),
      base,
    );
    expect(out.map((l) => l.qty)).toEqual(['20', '', '', '', '1,5']);
    expect(out[1]).toMatchObject({ askedQty: '2', askedUnitId: unitId(3) });
  });

  it('another item starts again from the asked quantity in its own base unit', () => {
    const [l] = transferLinesOf(req([line(1, itemId(1), '20.000', unitId(1), 'sac')]), base);
    expect(transferItemChange({ ...l!, qty: '7' }, itemId(2), base).qty).toBe('');
    expect(transferItemChange({ ...l!, qty: '' }, itemId(1), base).qty).toBe('20');
    expect(transferQtyFor({ qty: '4', unitId: null }, unitId(2))).toBe('4');
  });

  it('a text-only line (no item, no unit: "20 palettes") never copies its quantity once an item is picked', () => {
    const [l] = transferLinesOf(req([line(1, null, '20.000', null, null)]), base);
    expect(l).toMatchObject({ qty: '', askedHadItem: false });
    expect(transferItemChange(l!, itemId(1), base).qty).toBe('');
    expect(transferQtyFor({ qty: '20', unitId: null }, unitId(1), false)).toBe('');
  });

  it('the purchase-order button needs purchases.view (a site chief has none)', () => {
    const r = { projectId: siteId(1), purchaseOrderId: 'po1', transferIds: [] } as unknown as SiteRequest;
    expect(requestSmartButtons(r).find((b) => b.id === 'po')).toMatchObject({ needs: ['purchases.view'] });
  });

  it('L10 smart button Transferts: one openable transfer opens it, else inert', () => {
    const r = { projectId: siteId(1), purchaseOrderId: null, transferIds: ['t1'] } as unknown as SiteRequest;
    expect(requestSmartButtons({ ...r, transferPath: transferPath('t1') }).find((b) => b.id === 'transfers')).toMatchObject({ count: 1, to: '/a/inventaire/interne/t1' });
    expect(requestSmartButtons({ ...r, transferPath: null }).find((b) => b.id === 'transfers')).toMatchObject({ inert: true });
  });
});

describe('pure pieces', () => {
  it('progress in bp: 4550 -> "45,5 %", typed "45,5" -> 4550, out of range NaN, empty null; bar capped', () => {
    expect(formatBp(4550)).toBe('45,5 %');
    expect(formatBp(10000)).toBe('100 %');
    expect(formatBp(null)).toBe('');
    expect(parsePercent('45,5')).toBe(4550);
    expect(parsePercent('45 %')).toBe(4500);
    expect(parsePercent('')).toBeNull();
    expect(parsePercent('120')).toBeNaN();
    expect(parsePercent('abc')).toBeNaN();
    expect(barPercent(12000)).toBe(100);
    expect(barPercent(null)).toBe(0);
  });

  it('request lines: an untouched blank line is dropped; a started line needs a quantity above 0', () => {
    const a = { ...newRequestLine('a'), text: ' Treillis soudé ', qty: '5' };
    const b = newRequestLine('b');
    expect(requestErrors([b]).none).toBe(true);
    expect(requestErrors([a, b])).toEqual({ none: false, byLine: {} });
    expect(requestErrors([{ ...a, qty: '0' }]).byLine).toEqual({ a: 'qty' });
    expect(requestLinesInput([a, b])).toEqual([{ itemId: null, text: 'Treillis soudé', photoPath: null, qty: 5, unitId: null }]);
    const photo = { ...newRequestLine('c'), photoPath: 'file:00000000-0000-4000-8000-000000000009', qty: '2,5' };
    expect(requestLinesInput([photo])[0]).toMatchObject({ qty: 2.5, text: '', photoPath: photo.photoPath });
  });

  it("office buttons: only on 'demande', each by its right", () => {
    expect(requestButtons('demande', new Set(ROLE_CODES.owner))).toEqual(['order', 'transfer', 'refuse']);
    expect(requestButtons('demande', new Set(ROLE_CODES.achats))).toEqual(['order']);
    expect(requestButtons('demande', new Set(ROLE_CODES.chef))).toEqual([]);
    expect(requestButtons('commande', new Set(ROLE_CODES.owner))).toEqual([]);
    expect(officeLineErrors([{ key: '1', itemId: null, qty: '2' }, { key: '2', itemId: 'x', qty: '0', unitId: 'u' }, { key: '3', itemId: 'x', qty: '1', unitId: null }], true)).toEqual({ '1': 'item', '2': 'qty', '3': 'unit' });
  });

  it('site store: direct rows by source (the store is the server filter); the one-button cancel needs both rights', () => {
    const rows = [
      { locationId: 'a', qtyBase: '1.000', sourceType: 'site_direct' },
      { locationId: 'a', qtyBase: '3.000', sourceType: 'site_use' },
    ];
    expect(directRows(rows)).toEqual([rows[0]]);
    expect(canCancelDirect(new Set(['stock.correct', 'purchases.post']))).toBe(true);
    expect(canCancelDirect(new Set(['stock.correct']))).toBe(false);
  });

  it('create input: an existing project sends no name; details only when typed', () => {
    expect(createInput({ projectId: '', name: ' Villa ', city: 'Rabat', address: '', mode: 'direct', lots: ['VRD'] })).toEqual({ projectId: null, name: 'Villa', photoPath: null, details: { city: 'Rabat' }, siteMode: 'direct', lots: ['VRD'] });
    expect(createInput({ projectId: siteId(9), name: 'x', city: '', address: '', mode: 'suivi', lots: [] })).toMatchObject({ projectId: siteId(9), name: null, details: {} });
  });

  it('form fields: only the changed keys; a cleared text is null', () => {
    const cw = chantiersServer();
    const getEntry = cw.entries.find((e) => e.op.name === 'chantiers.get')!;
    const rec = (getEntry.answer({ projectId: siteId(1) }).body as { data: Chantier }).data;
    const d = { ...chantierDraft(rec), city: 'Dar Bouazza', architect: '', siteMode: 'suivi' };
    expect(chantierFields(d, rec)).toEqual({ city: 'Dar Bouazza', architect: null, siteMode: 'suivi' });
    expect(chantierFields(chantierDraft(rec), rec)).toEqual({});
    expect(cardSubtitle({ city: 'Bouskoura', openRequests: 2 })).toBe('Bouskoura · 2 demandes');
  });

  it('members: add, change a role, remove (pure); progress by sites.manage or chef / conducteur', () => {
    const one = withMember([], { userId: 'u1', displayName: 'A', role: 'chef' });
    expect(withMember(one, { userId: 'u1', displayName: 'A', role: 'lecture' })).toEqual([{ userId: 'u1', displayName: 'A', role: 'lecture' }]);
    expect(withoutMember(one, 'u1')).toEqual([]);
    expect(canSetProgress(new Set(), { myRole: 'chef' })).toBe(true);
    expect(canSetProgress(new Set(), { myRole: 'magasinier' })).toBe(false);
    expect(canSetProgress(new Set(['sites.manage']), { myRole: null })).toBe(true);
  });

  it('event ids: kept after a network failure, renewed after a refusal that wrote nothing, dropped after a success', async () => {
    let k = 0;
    const e = new SiteEvent(() => `id-${k++}`);
    e.afterFailure('network');
    expect(e.current).toBe('id-0');
    e.afterFailure('pin');
    expect(e.current).toBe('id-0');
    e.afterFailure('invalid_event');
    expect(e.current).toBe('id-0');
    e.afterFailure('insufficient_stock');
    expect(e.current).toBe('id-1');
    const seen: string[] = [];
    const run = (err?: unknown) => withSiteEvent('t', async (id) => (seen.push(id), err ? Promise.reject(err) : id));
    await expect(run(new ApiFailure(0, 'network'))).rejects.toThrow();
    await run();
    await run();
    expect(seen[0]).toBe(seen[1]);
    expect(seen[2]).not.toBe(seen[1]);
  });

  it('stock_moved_after (0104) is said in plain words, not the generic sentence', () => {
    expect(siteCode(new ApiFailure(409, 'stock_moved_after'))).toBe('stock_moved_after');
  });
});

describe('chantiers kanban, list and create', () => {
  it('owner: the active sites as cards (archived one hidden by the default filter); a card opens the form', async () => {
    const { user, router } = renderAt('/a/chantiers/chantiers');
    await screen.findByText('Villa Bouskoura');
    expect(screen.getByText('Immeuble Maarif')).toBeInTheDocument();
    expect(screen.queryByText('Hangar Ain Sebaa')).toBeNull();
    expect(screen.getByText(/^Bouskoura/)).toBeInTheDocument();
    expect(screen.getAllByRole('progressbar', { name: /Avancement/ })[0]).toHaveAttribute('aria-valuenow');
    await user.click(screen.getByText('Villa Bouskoura'));
    await waitFor(() => expect(router.state.location.pathname).toBe(`/a/chantiers/chantiers/${siteId(1)}`));
  });

  it('the site card opens a material request for that site in one action without submitting it', async () => {
    const { user, router, calls } = renderAt('/a/chantiers/chantiers', { role: 'chef' });
    const shortcut = await screen.findByRole('link', { name: /Demander du matériel · Villa Bouskoura/ });
    expect(shortcut.closest('[role="button"]')).toBeNull();
    expect(shortcut).toHaveAttribute('href', `/a/chantiers/demande?p=${siteId(1)}`);
    shortcut.focus();
    await user.keyboard('{Enter}');
    expect(await screen.findByPlaceholderText('par ex. ciment 50 kg')).toBeInTheDocument();
    expect(router.state.location.search).toBe(`?p=${siteId(1)}`);
    expect(calls(siteRequestsDraft.name)).toHaveLength(0);
  });

  it.each([
    ['/a/chantiers/chantiers', 'achats', 'Villa Bouskoura'],
    ['/a/chantiers/chantiers?f=archived', 'owner', 'Hangar Ain Sebaa'],
  ] as const)('hides the request shortcut on %s for %s', async (path, role, name) => {
    renderAt(path, { role });
    await screen.findByText(name);
    expect(screen.queryByRole('link', { name: /Demander du matériel/ })).toBeNull();
  });

  it('the site row rule: the chief sees only the site he is a member of', async () => {
    renderAt('/a/chantiers/chantiers', { role: 'chef' });
    await screen.findByText('Villa Bouskoura');
    expect(screen.queryByText('Immeuble Maarif')).toBeNull();
  });

  it('empty: no site yet', async () => {
    renderAt('/a/chantiers/chantiers', { server: { empty: true } });
    await waitFor(() => expect(document.querySelector('.o-state--loading')).toBeNull());
    expect(screen.queryByText('Villa Bouskoura')).toBeNull();
  });

  it('Nouveau: the dialog sends chantiers.create (direct mode, the nine lots by default, an event id) and opens the form', async () => {
    const { user, router, calls } = renderAt('/a/chantiers/chantiers?new=1');
    const dialog = await screen.findByRole('dialog', { name: 'Nouveau chantier' });
    await user.click(within(dialog).getByRole('button', { name: 'Créer le chantier' }));
    expect(within(dialog).getByRole('alert')).toHaveTextContent('Choisissez un projet ou saisissez un nom.');
    await user.type(within(dialog).getByLabelText('Nom du chantier'), 'Villa Dar Bouazza');
    await user.type(within(dialog).getByLabelText('Ville'), 'Dar Bouazza');
    await user.click(within(dialog).getByLabelText('VRD'));
    await user.click(within(dialog).getByRole('button', { name: 'Créer le chantier' }));
    await waitFor(() => expect(calls(chantiersCreate.name)).toHaveLength(1));
    const sent = calls(chantiersCreate.name)[0]!.input as OpInput<typeof chantiersCreate>;
    expect(sent).toMatchObject({ projectId: null, name: 'Villa Dar Bouazza', siteMode: 'direct', details: { city: 'Dar Bouazza' } });
    expect(sent.lots).toHaveLength(8);
    expect(sent.lots).not.toContain('VRD');
    expect(sent.clientEventId).toMatch(/^[0-9a-f-]{36}$/);
    // the dialog now says what to do next; "Ouvrir le chantier" opens the form
    const next = await screen.findByRole('dialog', { name: 'Enregistré — et ensuite ?' });
    await user.click(within(next).getByRole('button', { name: 'Ouvrir le chantier' }));
    await waitFor(() => expect(router.state.location.pathname).toMatch(/^\/a\/chantiers\/chantiers\/0{8}-0000-4000-8090-/));
  });

  it('after Créer: the panel offers budget, team and pointage, each opening its screen', async () => {
    const { user, router } = renderAt('/a/chantiers/chantiers?new=1', { server: { codes: [...OWNER_CODES, 'attendance.draft'] } });
    const dialog = await screen.findByRole('dialog', { name: 'Nouveau chantier' });
    await user.type(within(dialog).getByLabelText('Nom du chantier'), 'Villa Dar Bouazza');
    await user.click(within(dialog).getByRole('button', { name: 'Créer le chantier' }));
    const next = await screen.findByRole('dialog', { name: 'Enregistré — et ensuite ?' });
    expect(within(next).getAllByRole('button').map((b) => b.textContent).filter(Boolean)).toEqual(['1. Fixer le budget', "2. Ajouter l'équipe", '3. Démarrer le pointage', 'Ouvrir le chantier']);
    await user.click(within(next).getByRole('button', { name: '3. Démarrer le pointage' }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/a/pointage/appel'));
  });

  it('the next steps follow the rights: no pointage step without attendance.draft, no budget without projects.manage', () => {
    const ids = (codes: string[]) => nextSteps('x', new Set(codes)).map((st) => st.id);
    expect(ids(['sites.manage', 'projects.manage', 'attendance.draft'])).toEqual(['budget', 'team', 'pointage']);
    expect(ids(['sites.manage'])).toEqual(['team']);
    expect(nextSteps('abc', new Set(['projects.manage']))[0]!.to).toBe('/a/projet/projets/abc');
  });

  // G10 (Ali's live test 2026-11-30): the name turned red with no message in view (the reason sat at the dialog's foot)
  it('Nouveau with nothing chosen: the reason is under the red name field, tied to it', async () => {
    const { user, calls } = renderAt('/a/chantiers/chantiers?new=1');
    const dialog = await screen.findByRole('dialog', { name: 'Nouveau chantier' });
    await user.click(within(dialog).getByRole('button', { name: 'Créer le chantier' }));
    const name = within(dialog).getByLabelText('Nom du chantier');
    expect(name).toHaveAttribute('aria-invalid', 'true');
    expect(name).toHaveAccessibleDescription('Choisissez un projet ou saisissez un nom.');
    expect(within(name.closest('.o-field') as HTMLElement).getByRole('alert')).toHaveTextContent('Choisissez un projet ou saisissez un nom.');
    expect(within(dialog).getAllByRole('alert')).toHaveLength(1);
    await user.type(name, 'V');
    expect(within(dialog).queryByRole('alert')).toBeNull();
    expect(calls(chantiersCreate.name)).toHaveLength(0);
  });

  it('Nouveau without projects.manage (no name field): the reason is under the project picker', async () => {
    const { user, calls } = renderAt('/a/chantiers/chantiers?new=1', { server: { codes: OWNER_CODES.filter((c) => c !== 'projects.manage') } });
    const dialog = await screen.findByRole('dialog', { name: 'Nouveau chantier' });
    expect(within(dialog).queryByLabelText('Nom du chantier')).toBeNull();
    await user.click(within(dialog).getByRole('button', { name: 'Créer le chantier' }));
    const project = within(dialog).getByRole('combobox', { name: 'Projet' });
    expect(project).toHaveAttribute('aria-invalid', 'true');
    expect(project).toHaveAccessibleDescription('Choisissez un projet ou saisissez un nom.');
    expect(calls(chantiersCreate.name)).toHaveLength(0);
  });
});

describe('chantier form', () => {
  it('Avancement financier shows each lot, signed unassigned cost and the site total', async () => {
    const { user, calls } = renderAt(`/a/chantiers/chantiers/${siteId(1)}`);
    await screen.findByRole('heading', { name: 'Villa Bouskoura' });
    expect(calls('chantiers.costs_by_lot')).toHaveLength(0);
    await user.click(screen.getByRole('tab', { name: 'Avancement financier' }));
    const table = await screen.findByRole('table', { name: 'Coûts par lot' });
    const row = (name: string) => within(table).getByRole('rowheader', { name }).closest('tr')!;
    expect(within(table).getByRole('columnheader', { name: 'Montant prévu' })).toBeInTheDocument();
    const actual = (name: string) => within(row(name)).getAllByRole('cell').at(-1);
    expect(within(row('Gros œuvre')).getAllByRole('cell')[0]).toHaveTextContent(/120\s000,00/);
    expect(actual('Gros œuvre')).toHaveTextContent(/^300,00\sDH$/);
    expect(actual('Électricité')).toHaveTextContent(/^0,00\sDH$/);
    expect(actual('Non affecté')).toHaveTextContent(/^-20,00\sDH$/);
    expect(actual('Coût total du chantier')).toHaveTextContent(/^280,00\sDH$/);
    expect(calls('chantiers.costs_by_lot').map((c) => c.input)).toEqual([{ projectId: siteId(1), includeAssignable: true }]);
  });

  it('shows the current cost assignment and moves or clears it through the real operation', async () => {
    const { user, calls } = renderAt(`/a/chantiers/chantiers/${siteId(1)}`);
    await screen.findByRole('heading', { name: 'Villa Bouskoura' });
    await user.click(screen.getByRole('tab', { name: 'Avancement financier' }));
    const costs = await screen.findByRole('list', { name: 'Coûts à affecter' });
    const assign = within(costs).getByRole('button', { name: 'Affecter un lot à Planche bois' });
    const edit = async (from: string, to: string) => {
      await user.click(assign);
      const dialog = screen.getByRole('dialog', { name: 'Affecter un lot' });
      const lot = within(dialog).getByRole('combobox', { name: 'Lot' });
      expect(lot).toHaveValue(from);
      await user.selectOptions(lot, to);
      await user.click(within(dialog).getByRole('button', { name: 'Enregistrer' }));
      await waitFor(() => expect(dialog).not.toBeInTheDocument());
    };
    await edit(lotId(2), lotId(3));
    expect(calls('chantiers.assign_lot').map((call) => call.input)).toEqual([
      { projectId: siteId(1), source: 'stock_movement', sourceId: moveId(91), lotId: lotId(3) },
    ]);
    const table = await screen.findByRole('table', { name: 'Coûts par lot' });
    const amount = (lot: string) => within(within(table).getByRole('rowheader', { name: lot }).closest('tr')!).getAllByRole('cell').at(-1);
    await waitFor(() => expect(amount('Électricité')).toHaveTextContent(/^300,00\sDH$/));
    await edit(lotId(3), '');
    expect(calls('chantiers.assign_lot').at(-1)?.input).toEqual({
      projectId: siteId(1), source: 'stock_movement', sourceId: moveId(91), lotId: null,
    });
    await waitFor(() => expect(amount('Non affecté')).toHaveTextContent(/^280,00\sDH$/));
    expect(calls('chantiers.costs_by_lot').length).toBeGreaterThanOrEqual(3);
  });

  it('a costs reader without site management gets the summary without assignment controls', async () => {
    const { user, calls } = renderAt(`/a/chantiers/chantiers/${siteId(1)}`, {
      server: { codes: OWNER_CODES.filter((code) => code !== 'sites.manage') },
    });
    await screen.findByRole('heading', { name: 'Villa Bouskoura' });
    await user.click(screen.getByRole('tab', { name: 'Avancement financier' }));
    await screen.findByRole('table', { name: 'Coûts par lot' });
    expect(screen.queryByRole('list', { name: 'Coûts à affecter' })).toBeNull();
    expect(calls('chantiers.costs_by_lot').map((call) => call.input)).toEqual([{ projectId: siteId(1) }]);
  });

  it('a site chief has no financial view and makes no cost request', async () => {
    const { calls } = renderAt(`/a/chantiers/chantiers/${siteId(1)}`, { role: 'chef' });
    await screen.findByRole('heading', { name: 'Villa Bouskoura' });
    expect(screen.queryByRole('tab', { name: 'Avancement financier' })).toBeNull();
    expect(calls('chantiers.costs_by_lot')).toHaveLength(0);
  });

  it('owner edits the city: chantiers.update with that key only', async () => {
    const { user, calls } = renderAt(`/a/chantiers/chantiers/${siteId(1)}`);
    await screen.findByRole('heading', { name: 'Villa Bouskoura' });
    const city = screen.getByLabelText('Ville');
    await user.clear(city);
    await user.type(city, 'Dar Bouazza');
    await user.click(screen.getByRole('button', { name: 'Enregistrer' }));
    await waitFor(() => expect(calls(chantiersUpdate.name)).toHaveLength(1));
    expect(calls(chantiersUpdate.name)[0]!.input).toEqual({ projectId: siteId(1), fields: { city: 'Dar Bouazza' } });
  });

  it('Lots: progress typed in % -> bp; planned amount for the owner only (admin has no costs.view)', async () => {
    const { user, calls } = renderAt(`/a/chantiers/chantiers/${siteId(1)}`);
    await screen.findByRole('heading', { name: 'Villa Bouskoura' });
    await user.click(screen.getByRole('tab', { name: 'Lots' }));
    const table = await screen.findByRole('table', { name: 'Lots' });
    expect(within(table).getByRole('columnheader', { name: 'Montant prévu' })).toBeInTheDocument();
    await user.click(within(table).getByRole('button', { name: 'Avancement Gros œuvre' }));
    const dialog = await screen.findByRole('dialog', { name: /Avancement du lot/ });
    const input = within(dialog).getByLabelText('Avancement (%)');
    await user.clear(input);
    await user.type(input, '45,5');
    await user.click(within(dialog).getByRole('button', { name: 'Enregistrer' }));
    await waitFor(() => expect(calls(projectLotsSetProgress.name)).toHaveLength(1));
    expect(calls(projectLotsSetProgress.name)[0]!.input).toEqual({ lotId: lotId(2), progressBp: 4550 });
  });

  it('admin: no planned amount column (the server sends null, the page draws nothing)', async () => {
    const { user } = renderAt(`/a/chantiers/chantiers/${siteId(1)}`, { role: 'admin' });
    await screen.findByRole('heading', { name: 'Villa Bouskoura' });
    await user.click(screen.getByRole('tab', { name: 'Lots' }));
    const table = await screen.findByRole('table', { name: 'Lots' });
    expect(within(table).queryByRole('columnheader', { name: 'Montant prévu' })).toBeNull();
  });

  it("S3: the site form shows its project's chatter, only with projects.manage (the database's See code)", async () => {
    const owner = renderAt(`/a/chantiers/chantiers/${siteId(1)}`);
    await screen.findByRole('heading', { name: 'Villa Bouskoura' });
    expect(await screen.findByRole('region', { name: 'Discussion' })).toBeInTheDocument();
    await waitFor(() => expect(owner.calls('chatter.summary').map((c) => c.input)).toContainEqual({ recordType: 'project', recordId: siteId(1) }));
    cleanup();
    const chef = renderAt(`/a/chantiers/chantiers/${siteId(1)}`, { role: 'chef' });
    await screen.findByRole('heading', { name: 'Villa Bouskoura' });
    expect(screen.queryByRole('region', { name: 'Discussion' })).toBeNull();
    expect(chef.calls('chatter.summary')).toHaveLength(0);
  });

  it('the chief: read-only site fields, but he may type the progress of a lot', async () => {
    const { user } = renderAt(`/a/chantiers/chantiers/${siteId(1)}`, { role: 'chef' });
    await screen.findByRole('heading', { name: 'Villa Bouskoura' });
    expect(screen.queryByRole('textbox', { name: 'Ville' })).toBeNull();
    await user.click(screen.getByRole('tab', { name: 'Lots' }));
    const table = await screen.findByRole('table', { name: 'Lots' });
    expect(within(table).getByRole('button', { name: 'Avancement Terrassement' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Ajouter un lot' })).toBeNull();
  });

  it('Équipe: add a person as magasinier -> chantiers.set_members with the whole list', async () => {
    const { user, calls } = renderAt(`/a/chantiers/chantiers/${siteId(1)}`);
    await screen.findByRole('heading', { name: 'Villa Bouskoura' });
    await user.click(screen.getByRole('tab', { name: 'Équipe' }));
    const panel = await screen.findByRole('tabpanel');
    await within(panel).findByRole('option', { name: 'Youssef Alami' });
    await user.selectOptions(within(panel).getByRole('combobox', { name: 'Personne' }), 'Youssef Alami');
    const roles = within(panel).getAllByRole('combobox', { name: 'Rôle' });
    await user.selectOptions(roles[roles.length - 1]!, 'Magasinier');
    await user.click(within(panel).getByRole('button', { name: 'Ajouter' }));
    await user.click(within(panel).getByRole('button', { name: "Enregistrer l'équipe" }));
    await waitFor(() => expect(calls(chantiersSetMembers.name)).toHaveLength(1));
    const sent = calls(chantiersSetMembers.name)[0]!.input as OpInput<typeof chantiersSetMembers>;
    expect(sent.members).toEqual([
      { userId: '00000000-0000-4000-8000-000000000002', role: 'chef' },
      { userId: '00000000-0000-4000-8098-000000000001', role: 'conducteur' },
      { userId: '00000000-0000-4000-8098-000000000002', role: 'magasinier' },
    ]);
  });

  it('Stock du chantier: only this store; Utilisé and Compter send the site ops with an event id', async () => {
    const { user, calls } = renderAt(`/a/chantiers/chantiers/${siteId(2)}`);
    await screen.findByRole('heading', { name: 'Immeuble Maarif' });
    await user.click(screen.getByRole('tab', { name: 'Stock du chantier' }));
    const table = await screen.findByRole('table', { name: 'Stock du chantier' });
    expect(within(table).getByText('Fer à béton HA12')).toBeInTheDocument();
    expect(within(table).getByText('Carrelage 60x60')).toBeInTheDocument();
    // the depot's cement is not in this store: read by the store's exact id (0104), never by its name
    expect(within(table).queryByText('Ciment CPJ45 50 kg')).toBeNull();
    expect(calls('stock.on_hand').at(-1)!.input).toMatchObject({ locationId: locId(12), search: null, offset: 0 });
    await user.click(within(table).getByRole('button', { name: 'Utilisé Fer à béton HA12' }));
    let dialog = await screen.findByRole('dialog', { name: /Utilisé/ });
    await user.type(within(dialog).getByLabelText('Quantité utilisée'), '10');
    await user.click(within(dialog).getByRole('button', { name: 'Utilisé' }));
    await waitFor(() => expect(calls(siteStockUse.name)).toHaveLength(1));
    const use = calls(siteStockUse.name)[0]!.input as OpInput<typeof siteStockUse>;
    expect(use).toMatchObject({ projectId: siteId(2), itemId: itemId(3), batchId: null, qtyBase: 10 });
    expect(use.clientEventId).toMatch(/^[0-9a-f-]{36}$/);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await user.click(within(await screen.findByRole('table', { name: 'Stock du chantier' })).getByRole('button', { name: 'Compter Carrelage 60x60' }));
    dialog = await screen.findByRole('dialog', { name: /Compter/ });
    await user.type(within(dialog).getByLabelText('Quantité comptée'), '44');
    await user.click(within(dialog).getByRole('button', { name: 'Compter' }));
    await waitFor(() => expect(calls(siteStockCount.name)).toHaveLength(1));
    expect(calls(siteStockCount.name)[0]!.input).toMatchObject({ projectId: siteId(2), itemId: itemId(4), countedQtyBase: 44 });
  });

  it('Stock du chantier: too much used -> the refusal in plain words, the dialog stays', async () => {
    const { user } = renderAt(`/a/chantiers/chantiers/${siteId(2)}`);
    await screen.findByRole('heading', { name: 'Immeuble Maarif' });
    await user.click(screen.getByRole('tab', { name: 'Stock du chantier' }));
    const table = await screen.findByRole('table', { name: 'Stock du chantier' });
    await user.click(within(table).getByRole('button', { name: 'Utilisé Carrelage 60x60' }));
    const dialog = await screen.findByRole('dialog', { name: /Utilisé/ });
    await user.type(within(dialog).getByLabelText('Quantité utilisée'), '999');
    await user.click(within(dialog).getByRole('button', { name: 'Utilisé' }));
    expect(await within(dialog).findByText('Stock insuffisant. Vérifiez le stock, puis recommencez.')).toBeInTheDocument();
  });

  it('direct mode: the received-and-used rows; the chief (no stock.post) gets no Utilisé button', async () => {
    const { user, calls } = renderAt(`/a/chantiers/chantiers/${siteId(1)}`, { role: 'chef' });
    await screen.findByRole('heading', { name: 'Villa Bouskoura' });
    await user.click(screen.getByRole('tab', { name: 'Stock du chantier' }));
    const direct = await screen.findByRole('region', { name: 'Reçu et utilisé' });
    expect(within(direct).getByText('Sable de rivière')).toBeInTheDocument();
    expect(calls('stock.moves').at(-1)!.input).toMatchObject({ locationId: locId(11), search: null });
    // the chief holds neither stock.correct nor purchases.post: no cancel button
    expect(screen.queryByRole('button', { name: 'Annuler la réception' })).toBeNull();
    expect(screen.queryByRole('button', { name: /^Utilisé/ })).toBeNull();
  });
});

describe('Annuler la réception (direct mode)', () => {
  const open = async (role: Role = 'owner') => {
    const r = renderAt(`/a/chantiers/chantiers/${siteId(1)}`, { role });
    await screen.findByRole('heading', { name: 'Villa Bouskoura' });
    await r.user.click(screen.getByRole('tab', { name: 'Stock du chantier' }));
    return { ...r, direct: await screen.findByRole('region', { name: 'Reçu et utilisé' }) };
  };

  it('confirm dialog, reason required, one op with the row receiptId and a clientEventId; the row goes away', async () => {
    const { user, calls, direct } = await open();
    await user.click(within(direct).getByRole('button', { name: 'Annuler la réception Sable de rivière' }));
    const dialog = await screen.findByRole('dialog', { name: /Annuler la réception : Sable/ });
    await user.click(within(dialog).getByRole('button', { name: 'Annuler la réception' }));
    expect(await within(dialog).findByText('Indiquez le motif.')).toBeInTheDocument();
    expect(calls(siteStockCancelDirectReceipt.name)).toHaveLength(0);
    await user.type(within(dialog).getByLabelText("Motif de l'annulation"), ' Livré au mauvais chantier ');
    await user.click(within(dialog).getByRole('button', { name: 'Annuler la réception' }));
    await waitFor(() => expect(calls(siteStockCancelDirectReceipt.name)).toHaveLength(1));
    const sent = calls(siteStockCancelDirectReceipt.name)[0]!.input as OpInput<typeof siteStockCancelDirectReceipt>;
    expect(sent).toMatchObject({ receiptId: receiptId(1), reason: 'Livré au mauvais chantier' });
    expect(sent.clientEventId).toMatch(/^[0-9a-f-]{36}$/);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await waitFor(() => expect(within(screen.getByRole('region', { name: 'Reçu et utilisé' })).queryByText('Sable de rivière')).toBeNull());
  });

  it('stock_moved_after: the sentence in plain words, the dialog stays', async () => {
    const { user, direct } = await open();
    await user.click(within(direct).getByRole('button', { name: 'Annuler la réception Ciment CPJ45 50 kg' }));
    const dialog = await screen.findByRole('dialog', { name: /Annuler la réception : Ciment/ });
    await user.type(within(dialog).getByLabelText("Motif de l'annulation"), 'erreur');
    await user.click(within(dialog).getByRole('button', { name: 'Annuler la réception' }));
    expect(await within(dialog).findByText('Ce matériel a déjà été utilisé, compté ou transféré après la réception : annulation impossible. Corrigez le stock par un comptage.')).toBeInTheDocument();
  });

  it('no button without both rights (stock.correct and purchases.post)', async () => {
    const without = (code: string) => ROLE_CODES.owner.filter((c) => c !== code);
    for (const missing of ['stock.correct', 'purchases.post']) {
      const r = renderAt(`/a/chantiers/chantiers/${siteId(1)}`, { server: { codes: without(missing) } });
      await screen.findByRole('heading', { name: 'Villa Bouskoura' });
      await r.user.click(screen.getByRole('tab', { name: 'Stock du chantier' }));
      const direct = await screen.findByRole('region', { name: 'Reçu et utilisé' });
      expect(within(direct).getByText('Sable de rivière')).toBeInTheDocument();
      expect(within(direct).queryByRole('button', { name: /Annuler la réception/ })).toBeNull();
      cleanup();
    }
  });
});

describe('material requests', () => {
  it('Demandes list: the requests of the visible sites; the chief does not see the other site’s request', async () => {
    renderAt('/a/chantiers/demandes');
    await screen.findByText('DM-2026-0001');
    expect(screen.getByText('DM-2026-0002')).toBeInTheDocument();
    document.body.innerHTML = '';
    renderAt('/a/chantiers/demandes', { role: 'chef' });
    await screen.findByText('DM-2026-0001');
    expect(screen.queryByText('DM-2026-0002')).toBeNull();
  });

  it('a site chief can start a request directly from the saved site', async () => {
    const { user } = renderAt(`/a/chantiers/chantiers/${siteId(1)}`, { role: 'chef' });
    const shortcut = await screen.findByRole('link', { name: 'Demander du matériel' });
    expect(shortcut).toHaveAttribute('href', `/a/chantiers/demande?p=${siteId(1)}`);
    await user.click(shortcut);
    expect(await screen.findByPlaceholderText('par ex. ciment 50 kg')).toBeInTheDocument();
  });

  it.each([
    [1, 'achats', 'Villa Bouskoura'],
    [3, 'owner', 'Hangar Ain Sebaa'],
  ] as const)('no request link on site %i for %s', async (id, role, name) => {
    renderAt(`/a/chantiers/chantiers/${siteId(id)}`, { role });
    await screen.findByRole('heading', { name });
    expect(screen.queryByRole('link', { name: 'Demander du matériel' })).toBeNull();
  });

  it('the form tab Demandes lists this site’s requests with a link to each', async () => {
    const { user } = renderAt(`/a/chantiers/chantiers/${siteId(1)}`);
    await screen.findByRole('heading', { name: 'Villa Bouskoura' });
    await user.click(screen.getByRole('tab', { name: 'Demandes' }));
    const table = await screen.findByRole('table', { name: 'Demandes' });
    expect(within(table).getByRole('link', { name: 'DM-2026-0001' })).toHaveAttribute('href', `/a/chantiers/demandes/${reqId(1)}`);
    expect(within(table).queryByText('DM-2026-0002')).toBeNull();
  });

  it('the chief asks from the phone page: text + quantity, a blank line dropped; the request opens', async () => {
    const { user, router, calls } = renderAt(`/a/chantiers/demande?p=${siteId(1)}`, { role: 'chef' });
    await user.type(await screen.findByPlaceholderText('par ex. ciment 50 kg'), 'Treillis soudé');
    await user.click(screen.getAllByRole('button', { name: 'Plus' })[0]!);
    await user.click(screen.getByRole('button', { name: 'Autre produit' }));
    await user.click(screen.getByRole('button', { name: 'Envoyer' }));
    await waitFor(() => expect(calls(siteRequestsDraft.name)).toHaveLength(1));
    const sent = calls(siteRequestsDraft.name)[0]!.input as OpInput<typeof siteRequestsDraft>;
    expect(sent).toMatchObject({ projectId: siteId(1), neededOn: null, lines: [{ itemId: null, text: 'Treillis soudé', photoPath: null, qty: 2, unitId: null }] });
    expect(sent.clientEventId).toMatch(/^[0-9a-f-]{36}$/);
    await waitFor(() => expect(router.state.location.pathname).toMatch(/^\/a\/chantiers\/demandes\//));
  });

  it('a mistyped date ("Pour le") sends nothing (it used to go without a date); corrected, the request has it', async () => {
    const { user, calls } = renderAt(`/a/chantiers/demande?p=${siteId(1)}`, { role: 'chef' });
    await user.type(await screen.findByPlaceholderText('par ex. ciment 50 kg'), 'Treillis soudé');
    const day = screen.getByRole('textbox', { name: 'Pour le' });
    await user.type(day, '31/11/2026');
    await user.click(screen.getByRole('button', { name: 'Envoyer' }));
    expect(day).toHaveFocus();
    expect(calls(siteRequestsDraft.name)).toHaveLength(0);
    await user.clear(day);
    await user.type(day, '30/11/2026');
    await user.click(screen.getByRole('button', { name: 'Envoyer' }));
    await waitFor(() => expect(calls(siteRequestsDraft.name)).toHaveLength(1));
    expect(calls(siteRequestsDraft.name)[0]!.input).toMatchObject({ neededOn: '2026-11-30' });
  });

  it('nothing typed: the page says what is missing and sends nothing', async () => {
    const { user, calls } = renderAt(`/a/chantiers/demande?p=${siteId(1)}`, { role: 'chef' });
    await user.click(await screen.findByRole('button', { name: 'Envoyer' }));
    expect(await screen.findByText(/Écrivez ce qu'il faut/)).toBeInTheDocument();
    expect(calls(siteRequestsDraft.name)).toHaveLength(0);
  });

  it('a chosen item sets its unit', async () => {
    const { user, calls } = renderAt(`/a/chantiers/demande?p=${siteId(1)}`, { role: 'chef' });
    const select = await screen.findByRole('combobox', { name: 'Produit' });
    await within(select).findByRole('option', { name: 'Ciment CPJ45 50 kg' });
    await user.selectOptions(select, 'Ciment CPJ45 50 kg');
    await user.click(screen.getByRole('button', { name: 'Envoyer' }));
    await waitFor(() => expect(calls(siteRequestsDraft.name)).toHaveLength(1));
    expect((calls(siteRequestsDraft.name)[0]!.input as OpInput<typeof siteRequestsDraft>).lines[0]).toMatchObject({ itemId: itemId(1), unitId: unitId(1), qty: 1 });
  });

  it('office: Commander / Transférer / Refuser on a request still asked; Refuser needs a reason', async () => {
    const { user, calls } = renderAt(`/a/chantiers/demandes/${reqId(1)}`);
    await screen.findByRole('heading', { name: 'DM-2026-0001' });
    expect(screen.getByRole('button', { name: 'Commander' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Transférer' })).toBeInTheDocument();
    // D14: one main button
    expect(screen.getByRole('button', { name: 'Commander' })).toHaveClass('o-btn--primary');
    expect(screen.getByRole('button', { name: 'Transférer' })).toHaveClass('o-btn--secondary');
    await user.click(screen.getByRole('button', { name: 'Refuser' }));
    const dialog = await screen.findByRole('dialog', { name: 'Refuser la demande' });
    await user.click(within(dialog).getByRole('button', { name: 'Refuser' }));
    expect(within(dialog).getByRole('alert')).toBeInTheDocument();
    await user.type(within(dialog).getByLabelText('Pourquoi ?'), 'Pas avant lundi');
    await user.click(within(dialog).getByRole('button', { name: 'Refuser' }));
    await waitFor(() => expect(calls(siteRequestsDecide.name)).toHaveLength(1));
    expect(calls(siteRequestsDecide.name)[0]!.input).toEqual({ requestId: reqId(1), decision: 'refuse', note: 'Pas avant lundi' });
  });

  it('office: a double click on Refuser sends one decision (no event id in the contract)', async () => {
    const { user, calls } = renderAt(`/a/chantiers/demandes/${reqId(1)}`);
    await screen.findByRole('heading', { name: 'DM-2026-0001' });
    await user.click(screen.getByRole('button', { name: 'Refuser' }));
    const dialog = await screen.findByRole('dialog', { name: 'Refuser la demande' });
    await user.type(within(dialog).getByLabelText('Pourquoi ?'), 'Doublon');
    await user.dblClick(within(dialog).getByRole('button', { name: 'Refuser' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(calls(siteRequestsDecide.name)).toHaveLength(1);
  });

  it('office: Transférer needs an item per line, then sends from the default depot', async () => {
    const { user, calls } = renderAt(`/a/chantiers/demandes/${reqId(1)}`);
    await screen.findByRole('heading', { name: 'DM-2026-0001' });
    await user.click(screen.getByRole('button', { name: 'Transférer' }));
    const dialog = await screen.findByRole('dialog', { name: "Transférer de l'entrepôt au chantier" });
    await user.click(within(dialog).getByRole('button', { name: 'Transférer' }));
    expect(within(dialog).getByRole('alert')).toBeInTheDocument();
    expect(calls(siteRequestsToTransfer.name)).toHaveLength(0);
    expect(within(dialog).getByRole('alert')).toHaveTextContent('Associez cette demande à un produit du catalogue');
    expect(within(dialog).getByRole('alert')).not.toHaveTextContent(/prix|fournisseur/i);
    const item = within(dialog).getByRole('combobox', { name: 'Produit Treillis soudé' });
    expect(item).toHaveFocus();
    await user.click(within(dialog).getByRole('button', { name: 'Aller au champ à compléter' }));
    expect(item).toHaveFocus();
    await user.selectOptions(within(dialog).getByRole('combobox', { name: 'Produit Treillis soudé' }), 'Fer à béton HA12');
    expect(within(dialog).getByRole('alert')).toHaveTextContent('Saisissez une quantité supérieure à 0');
    await user.type(within(dialog).getByRole('textbox', { name: 'Quantité (unité de base) Treillis soudé' }), '5');
    expect(within(dialog).queryByRole('alert')).toBeNull();
    await user.click(within(dialog).getByRole('button', { name: 'Transférer' }));
    await waitFor(() => expect(calls(siteRequestsToTransfer.name)).toHaveLength(1));
    const sent = calls(siteRequestsToTransfer.name)[0]!.input as OpInput<typeof siteRequestsToTransfer>;
    expect(sent).toMatchObject({
      requestId: reqId(1),
      fromLocationId: locId(1),
      lines: [
        { itemId: itemId(1), batchId: null, qtyBase: 20 },
        { itemId: itemId(3), batchId: null, qtyBase: 5 },
      ],
    });
  });

  it('B2: Transférer sends each quantity in the item base unit shown beside it; a line asked in another unit is typed, never copied', async () => {
    const { user, calls } = renderAt(`/a/chantiers/demandes/${reqId(1)}`);
    await screen.findByRole('heading', { name: 'DM-2026-0001' });
    await user.click(screen.getByRole('button', { name: 'Transférer' }));
    const dialog = await screen.findByRole('dialog', { name: "Transférer de l'entrepôt au chantier" });
    // what the site asked stays in view; line 1 is asked in sacs = the cement's base unit: copied
    expect(await within(dialog).findByTestId('asked-1')).toHaveTextContent(/^20.*sac$/);
    expect(within(dialog).getByTestId('base-unit-1')).toHaveTextContent('sac');
    expect(within(dialog).getByRole('textbox', { name: 'Quantité (unité de base) Ciment CPJ45 50 kg' })).toHaveValue('20');
    // the office picks sand (kept in m³) for the line asked as 20 sacs: the box empties, m³ is shown
    await user.selectOptions(within(dialog).getByRole('combobox', { name: 'Produit Ciment CPJ45 50 kg' }), 'Sable de rivière');
    expect(within(dialog).getByTestId('base-unit-1')).toHaveTextContent('m³');
    expect(within(dialog).getByRole('textbox', { name: 'Quantité (unité de base) Ciment CPJ45 50 kg' })).toHaveValue('');
    await user.selectOptions(within(dialog).getByRole('combobox', { name: 'Produit Treillis soudé' }), 'Fer à béton HA12');
    await user.type(within(dialog).getByRole('textbox', { name: 'Quantité (unité de base) Treillis soudé' }), '5');
    await user.click(within(dialog).getByRole('button', { name: 'Transférer' }));
    expect(within(dialog).getByRole('alert')).toBeInTheDocument();
    expect(calls(siteRequestsToTransfer.name)).toHaveLength(0);
    await user.type(within(dialog).getByRole('textbox', { name: 'Quantité (unité de base) Ciment CPJ45 50 kg' }), '1,5');
    await user.click(within(dialog).getByRole('button', { name: 'Transférer' }));
    await waitFor(() => expect(calls(siteRequestsToTransfer.name)).toHaveLength(1));
    const sent = calls(siteRequestsToTransfer.name)[0]!.input as OpInput<typeof siteRequestsToTransfer>;
    // 1,5 m³ of sand (typed in its base unit), never the 20 asked in sacs; the text-only line (no unit) is typed too: 5
    expect(sent.lines).toEqual([
      { itemId: itemId(2), batchId: null, qtyBase: 1.5 },
      { itemId: itemId(3), batchId: null, qtyBase: 5 },
    ]);
  });

  it('L10: a transferred request lists its transfers (transfers.get), each opening in Inventaire', async () => {
    const { user } = renderAt(`/a/chantiers/demandes/${reqId(1)}`);
    await screen.findByRole('heading', { name: 'DM-2026-0001' });
    await user.click(screen.getByRole('button', { name: 'Transférer' }));
    const dialog = await screen.findByRole('dialog', { name: "Transférer de l'entrepôt au chantier" });
    await user.selectOptions(await within(dialog).findByRole('combobox', { name: 'Produit Treillis soudé' }), 'Fer à béton HA12');
    await user.type(within(dialog).getByRole('textbox', { name: 'Quantité (unité de base) Treillis soudé' }), '5');
    await user.click(within(dialog).getByRole('button', { name: 'Transférer' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await user.click(await screen.findByRole('tab', { name: 'Transferts' }));
    const links = await screen.findAllByRole('link', { name: 'Ouvrir le transfert' });
    expect(links).toHaveLength(2);
    expect(links[0]).toHaveAttribute('href', expect.stringMatching(/^\/a\/inventaire\/interne\/00000000-0000-4000-8081-/));
  });

  it('the chief sees his request without any office button; a refused one says why', async () => {
    renderAt(`/a/chantiers/demandes/${reqId(3)}`, { role: 'chef' });
    await screen.findByRole('heading', { name: 'DM-2026-0003' });
    expect(screen.getByText(/Déjà livré la semaine dernière/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Commander' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Refuser' })).toBeNull();
  });
});

describe('Sur le chantier (the chief’s phone page)', () => {
  it('his only site opens by itself; Demander leads to the request page; Stock shows the store', async () => {
    const { user, router } = renderAt('/a/chantiers/terrain', { role: 'chef' });
    await screen.findByRole('heading', { name: 'Villa Bouskoura' });
    await user.click(screen.getByRole('button', { name: 'Suivre mes demandes' }));
    expect(await within(await screen.findByRole('region', { name: 'Suivre mes demandes' })).findByText('DM-2026-0001')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Stock' }));
    const stock = await screen.findByRole('region', { name: 'Stock' });
    expect(await within(stock).findByText('Ciment CPJ45 50 kg')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Demander du matériel' }));
    await waitFor(() => expect(router.state.location.search).toBe(`?p=${siteId(1)}`));
    expect(router.state.location.pathname).toBe('/a/chantiers/demande');
  });

  it('a chief in no team yet: no site to pick, the sentence says who adds him', async () => {
    renderAt('/a/chantiers/terrain', { role: 'chef', server: { empty: true } });
    expect(await screen.findByText("Le bureau doit vous ajouter à l'équipe d'un chantier.")).toBeInTheDocument();
  });
});

describe('G3 Sur le chantier: no site is one empty state, never a stray "Choisissez le chantier"', () => {
  it('a person who can create sites: why + one button to create; no lead line above', async () => {
    renderAt('/a/chantiers/terrain', { server: { empty: true } });
    expect(await screen.findByText('Aucun chantier')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Créer un chantier' })).toHaveAttribute('href', '/a/chantiers/chantiers?new=1');
    expect(screen.queryByText('Choisissez le chantier.')).toBeNull();
  });

  it('a chief who cannot create: the one plain line, no button, no lead line', async () => {
    renderAt('/a/chantiers/terrain', { role: 'chef', server: { empty: true } });
    expect(await screen.findByText("Le bureau doit vous ajouter à l'équipe d'un chantier.")).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Créer un chantier' })).toBeNull();
    expect(screen.queryByText('Choisissez le chantier.')).toBeNull();
  });

  it('the request page too, and with sites the lead stays above the list', async () => {
    renderAt('/a/chantiers/demande', { role: 'chef', server: { empty: true } });
    expect(await screen.findByText('Aucun chantier')).toBeInTheDocument();
    expect(screen.queryByText('Choisissez le chantier.')).toBeNull();
  });
});

describe('FW3 (MOS-UX-014) the owner in no team is not stopped on the phone', () => {
  it('Sur le chantier: the owner sees the sites as office and can open one', async () => {
    renderAt('/a/chantiers/terrain', { server: { noTeam: true } });
    expect(await screen.findByText(/vous les voyez en tant que responsable/)).toBeInTheDocument();
    expect(screen.queryByText("Le bureau doit vous ajouter à l'équipe d'un chantier.")).toBeNull();
    expect(screen.getByRole('link', { name: /Villa Bouskoura/ })).toHaveAttribute('href', `/a/chantiers/terrain?p=${siteId(1)}`);
  });

  it('Demander du matériel: same list, each site leads to the request form', async () => {
    renderAt('/a/chantiers/demande', { server: { noTeam: true } });
    expect(await screen.findByRole('link', { name: /Immeuble Maarif/ })).toHaveAttribute('href', `/a/chantiers/demande?p=${siteId(2)}`);
  });

  it('a chief in no team still gets the sentence that says who adds him (no invented right)', async () => {
    renderAt('/a/chantiers/demande', { role: 'chef', server: { noTeam: true } });
    expect(await screen.findByText("Le bureau doit vous ajouter à l'équipe d'un chantier.")).toBeInTheDocument();
  });
});

describe('Bureau filter bars on Chantiers and Demandes', () => {
  it('switches site filters and city grouping in one click while keeping Mes chantiers combinable', async () => {
    const { user } = renderAt('/a/chantiers/chantiers');
    await screen.findByText('Villa Bouskoura');
    const bar = screen.getByRole('navigation', { name: 'Filtres des chantiers' });
    expect(within(bar).getByRole('button', { name: 'Non archivés' })).toHaveAttribute('aria-pressed', 'true');

    await user.click(screen.getByRole('button', { name: 'Mes chantiers' }));
    expect(screen.getByRole('button', { name: 'Mes chantiers' })).toHaveAttribute('aria-pressed', 'true');
    expect(within(bar).getByRole('button', { name: 'Non archivés' })).toHaveAttribute('aria-pressed', 'true');
    await waitFor(() => expect(screen.queryByText('Immeuble Maarif')).toBeNull());
    expect(screen.getByText('Villa Bouskoura')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Mes chantiers' }));
    await user.click(within(bar).getByRole('button', { name: 'Archivés' }));
    expect(await screen.findByText('Hangar Ain Sebaa')).toBeInTheDocument();
    expect(screen.queryByText('Villa Bouskoura')).toBeNull();
  });

  it('opens on every site that is not archived, so a draft just created is there; En cours keeps the accepted ones', async () => {
    const { user, cw, calls } = renderAt('/a/chantiers/chantiers');
    cw.sites.find((x) => x.name === 'Immeuble Maarif')!.projectStatus = 'draft';
    expect(await screen.findByText('Immeuble Maarif')).toBeInTheDocument();
    expect(screen.getByText('Villa Bouskoura')).toBeInTheDocument();
    expect(screen.queryByText('Hangar Ain Sebaa')).toBeNull();
    expect((calls('chantiers.list').at(-1)!.input as { filters: string[] }).filters).toEqual(['active']);

    const bar = screen.getByRole('navigation', { name: 'Filtres des chantiers' });
    expect(within(bar).getAllByRole('button').map((b) => b.textContent)).toEqual(['Non archivés', 'En cours', 'Brouillons', 'Clôturés', 'Archivés', 'Tous']);
    await user.click(within(bar).getByRole('button', { name: 'En cours' }));
    await waitFor(() => expect(screen.queryByText('Immeuble Maarif')).toBeNull());
    expect(await screen.findByText('Villa Bouskoura')).toBeInTheDocument();
  });

  it('an old ?f=active link selects Non archivés', async () => {
    const { calls } = renderAt('/a/chantiers/chantiers?f=active');
    await screen.findByText('Villa Bouskoura');
    const bar = screen.getByRole('navigation', { name: 'Filtres des chantiers' });
    expect(within(bar).getByRole('button', { name: 'Non archivés' })).toHaveAttribute('aria-pressed', 'true');
    expect((calls('chantiers.list').at(-1)!.input as { filters: string[] }).filters).toEqual(['active']);
  });

  it('filters material requests by status in one click on Demandes', async () => {
    const { user } = renderAt('/a/chantiers/demandes');
    await screen.findByText('DM-2026-0001');
    const bar = screen.getByRole('navigation', { name: 'Filtres des demandes' });
    await user.click(within(bar).getByRole('button', { name: 'Refusées' }));
    await waitFor(() => expect(screen.queryByText('DM-2026-0001')).toBeNull());
    expect(await screen.findByText('DM-2026-0003')).toBeInTheDocument();
  });
});
