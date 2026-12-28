// 0740-0742 on the web: the first count of an imported company (an area chosen with its item count, the sheet read by
// page from the server, unit costs with costs.view only, first-count lines without a reason, "Coût à vérifier"), the
// Inventaire header (stock value, "N produits comptés sur M") and the owner's notice "Facturation officielle activée".
// Invented data only (l3.fixtures IMPORTED_ITEMS).
import { mePermissions } from '@erp/contract';
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, describe, expect, it } from 'vitest';
import { createQueryClient } from '../../../api/query';
import { fixture, fixtureTransport, type FixtureEntry } from '../../../api/transport';
import { SessionGate } from '../../../auth/SessionGate';
import '../../../i18n';
import { appRoutes } from '../../../router';
import { ShellConfigProvider, type ViewRenderers } from '../../../shell/context';
import { FormView } from '../../../views/form/FormView';
import { KanbanView } from '../../../views/kanban/KanbanView';
import { ListView } from '../../../views/list/ListView';
import { accueilServer, OWNER } from '../../accueil/fixtures';
import { chatterServer } from '../../chatter-fixtures';
import { companyServer } from '../../fixtures';
import { APPS } from '../../registry';
import { INVENTAIRE } from '../app';
import { areaOf, areaText, countDraft, linesMissingReason, pageRange, parseCost, sheetSummary, validateCount, validateGate, type CountLine } from '../comptages';
import { inventaireServer } from '../fixtures';
import { l3Server, type L3Options } from '../l3.fixtures';

const VIEWS: ViewRenderers = {
  list: (p) => <ListView {...p} />,
  kanban: (p) => <KanbanView {...p} />,
  form: (p) => (p.action.form && p.recordId ? <FormView def={p.action.form} recordId={p.recordId} /> : null),
};
const KEEPER = ['stock.view_movements', 'stock.post', 'stock.correct', 'purchases.view', 'partners.view'];
const OWNER_STOCK = [...KEEPER, 'stock_value.view', 'costs.view'];
const apps = [...APPS.filter((a) => a.id !== INVENTAIRE.id), INVENTAIRE];

function renderAt(path: string, opts: { permissions?: string[]; first?: FixtureEntry[]; l3?: L3Options; valueView?: boolean; damagedValueCentimes?: number } = {}) {
  const l3 = l3Server(opts.l3);
  const transport = fixtureTransport([...(opts.first ?? []), fixture(mePermissions, opts.permissions ?? KEEPER), ...companyServer(), ...l3.entries, ...inventaireServer({ valueView: opts.valueView, damagedValueCentimes: opts.damagedValueCentimes }).entries, ...chatterServer().entries], {
    'GET /v1/web/session': { status: 200, body: { state: 'signed_in', displayName: 'Samir' } },
    'POST /v1/auth/step-up': { status: 200, body: { ok: true } },
  });
  const router = createMemoryRouter(appRoutes(), { initialEntries: [path] });
  render(
    <SessionGate transport={transport} queryClient={createQueryClient()}>
      <ShellConfigProvider apps={apps} views={VIEWS}>
        <RouterProvider router={router} />
      </ShellConfigProvider>
    </SessionGate>,
  );
  return { router, user: userEvent.setup(), calls: (name: string) => transport.calls.filter((c) => c.name === name) };
}
afterEach(cleanup);

/** Nouveau, a depot, "Une zone", then the area fields; saved -> the sheet. */
async function startArea(r: ReturnType<typeof renderAt>, fill: (u: typeof r.user) => Promise<void>) {
  await r.user.click(await screen.findByRole('link', { name: 'Nouveau' }, { timeout: 15_000 }));
  const location = await screen.findByRole('combobox', { name: 'Emplacement' });
  await r.user.selectOptions(location, await within(location).findByRole('option', { name: 'Dépôt principal' }));
  await r.user.selectOptions(screen.getByRole('combobox', { name: 'Produits' }), 'Une zone');
  await fill(r.user);
  await r.user.click(screen.getByRole('button', { name: 'Commencer le comptage' }));
  await waitFor(() => expect(r.router.state.location.pathname).toMatch(/\/a\/inventaire\/ajustements\/00000000-0000-4000-8090-000000000002$/));
}

const line = (extra: Partial<CountLine>): CountLine => ({
  id: crypto.randomUUID(), itemId: 'x', itemCode: 'QUI-001', itemName: 'Charnière 1', unitCode: 'Unité', tracksBatches: false, batchId: null, batchNumber: null, expiryDate: null,
  expectedQtyBase: '0.000', countedQtyBase: '3.000', differenceQtyBase: null, reason: null, note: null, added: false, stale: false, movementId: null, valueCentimes: null, ...extra,
});

describe('first count rules', () => {
  it('area: blank = none; trimmed; required when the scope is an area', () => {
    const d = countDraft(() => 's');
    expect(areaOf(d)).toBeNull();
    expect(areaOf({ ...d, codePrefix: ' QUI- ' })).toEqual({ category: null, codePrefix: 'QUI-', search: null });
    expect(validateCount({ ...d, locationId: 'l', scope: 'area' })).toEqual({ category: 'required' });
    expect(validateCount({ ...d, locationId: 'l', scope: 'area', category: 'Bois' })).toEqual({});
    expect(areaText({ category: 'Bois', codePrefix: 'BOIS-', search: 'chêne' })).toBe('Zone : Bois · réf. BOIS-… · « chêne »');
  });

  it('cost typed: French amounts, 2 decimals, blank = nothing to send', () => {
    expect(parseCost('3,50')).toBe(350);
    expect(parseCost('1 250')).toBe(125000);
    expect(parseCost('')).toBeNull();
    expect(parseCost('3,505')).toBe('invalid');
    expect(parseCost('-1')).toBe('invalid');
  });

  it('a first-count line needs no reason; the summary is the server one when sent; page range', () => {
    expect(linesMissingReason([line({ firstCount: true }), line({ firstCount: false })])).toHaveLength(1);
    const summary = { total: 500, counted: 3, differences: 3, left: 497, missingReason: 0, firstCount: 500, flagged: 2 };
    expect(sheetSummary({ summary, lines: [] })).toEqual({ ...summary, flaggedCounted: 0, zeroCostCounted: 0 });
    expect(sheetSummary({ lines: [line({})] })).toMatchObject({ total: 1, counted: 1, missingReason: 1 });
    expect(pageRange(40, 10, 50)).toEqual({ from: 41, to: 50, total: 50 });
    expect(pageRange(0, 0, 0)).toEqual({ from: 0, to: 0, total: 0 });
  });

  it('review S1: who may validate what', () => {
    const s = { missingReason: 0, flaggedCounted: 0, zeroCostCounted: 0 };
    expect(validateGate(s, false)).toBe('go');
    expect(validateGate({ ...s, missingReason: 1, flaggedCounted: 1 }, true)).toBe('reason');
    expect(validateGate({ ...s, flaggedCounted: 2 }, false)).toBe('costs');
    expect(validateGate({ ...s, flaggedCounted: 2, zeroCostCounted: 1 }, true)).toBe('confirmZero');
    expect(validateGate({ ...s, flaggedCounted: 2 }, true)).toBe('go');
  });
});

describe('first count screens', () => {
  it('Nouveau for one area: categories with counts, "N articles" said before saving, the area sent (no item list)', async () => {
    const r = renderAt('/a/inventaire/ajustements');
    await startArea(r, async (user) => {
      await user.selectOptions(await screen.findByRole('combobox', { name: 'Catégorie' }), 'Quincaillerie (20)');
      expect(await screen.findByText('20 produits à compter dans cette zone.')).toBeInTheDocument();
    });
    expect(r.calls('stock_counts.start')[0]!.input).toMatchObject({ itemIds: null, area: { category: 'Quincaillerie', codePrefix: null, search: null } });
    expect(await screen.findByText('Zone : Quincaillerie')).toBeInTheDocument();
    expect(await screen.findByRole('textbox', { name: /^Compté Charnière 1$/ })).toBeInTheDocument();
    // the sheet's header is read without its lines; the lines come by page
    expect(r.calls('stock_counts.get').every((c) => (c.input as { withLines: boolean }).withLines === false)).toBe(true);
    expect(r.calls('stock_counts.lines').length).toBeGreaterThan(0);
    // the keeper (no costs.view): no cost on screen
    expect(screen.queryByRole('textbox', { name: /^Coût unitaire/ })).toBeNull();
    // S1: the keeper counts, but validating flagged lines needs someone who sees the costs
    await r.user.type(screen.getByRole('textbox', { name: /^Compté Charnière 1$/ }), '4');
    await r.user.tab();
    await waitFor(() => expect(r.calls('stock_counts.save_lines')).toHaveLength(1));
    expect((await screen.findAllByText('Un responsable doit vérifier les coûts avant de valider.')).length).toBeGreaterThan(0);
    expect(screen.getByRole('button', { name: 'Valider l’inventaire' })).toBeDisabled();
    expect(r.calls('stock_counts.post')).toHaveLength(0);
    expect(screen.getAllByText('Premier comptage').length).toBeGreaterThan(0);
  });

  it('50 lines: pages of 40 from the server; search asks the server; a first-count line is validated without a reason', async () => {
    const r = renderAt('/a/inventaire/ajustements', { permissions: OWNER_STOCK, l3: { costs: true } });
    await startArea(r, async (user) => {
      await user.type(screen.getByRole('textbox', { name: 'Nom ou référence contient' }), 'e');
      expect(await screen.findByText('50 produits à compter dans cette zone.')).toBeInTheDocument();
    });
    expect(await screen.findByText('1–40 sur 50')).toBeInTheDocument();
    await r.user.click(screen.getByRole('button', { name: 'Suivantes' }));
    expect(await screen.findByText('41–50 sur 50')).toBeInTheDocument();
    await r.user.type(screen.getByRole('searchbox', { name: 'Chercher un produit ou un code-barres' }), 'Charnière 7');
    await waitFor(() => expect(r.calls('stock_counts.lines').some((c) => (c.input as { search: string | null }).search === 'Charnière 7')).toBe(true));
    // the cost is labelled with the company's basis
    expect(await screen.findByRole('textbox', { name: /^Coût unitaire HT Charnière 7$/ })).toHaveValue('3,07');
    const qty = await screen.findByRole('textbox', { name: /^Compté Charnière 7$/ });
    await r.user.type(qty, '12');
    await r.user.tab();
    await waitFor(() => expect(r.calls('stock_counts.save_lines')).toHaveLength(1));
    // a difference (0 -> 12) but no reason asked on a first-count line
    expect(screen.queryByRole('combobox', { name: /^Motif Charnière 7$/ })).toBeNull();
    await r.user.click(screen.getByRole('button', { name: 'Valider l’inventaire' }));
    await waitFor(() => expect(screen.getByRole('heading', { level: 1, name: 'INV-2026-0007' })).toBeInTheDocument());
  });

  it('costs.view: the import cost pre-filled and changed on the line; a line without a cost is "Coût à vérifier"', async () => {
    const r = renderAt('/a/inventaire/ajustements', { permissions: OWNER_STOCK, l3: { costs: true } });
    await startArea(r, async (user) => {
      await user.type(screen.getByRole('textbox', { name: 'Référence commence par' }), 'QUI-02');
      expect(await screen.findByText('1 produit à compter dans cette zone.')).toBeInTheDocument();
    });
    // QUI-020 has no import cost: empty field, flagged, said at the bottom with a link to those lines
    const cost = await screen.findByRole('textbox', { name: /^Coût unitaire HT Charnière 20$/ });
    expect(cost).toHaveValue('');
    expect(screen.getAllByText('Coût à vérifier').length).toBeGreaterThan(0);
    expect(screen.getByText(/1 ligne : coût à vérifier/)).toBeInTheDocument();
    // 2026-12-18 info sweep: the check to do stays in the banner; where the cost comes from is behind the "i"
    expect(screen.getByText(/Vérifiez les coûts marqués « Coût à vérifier » avant de valider/)).toBeVisible();
    const origin = screen.getByText('Ce coût est celui importé de votre ancien logiciel.');
    expect(origin).not.toBeVisible();
    await r.user.click(screen.getByRole('button', { name: 'Information : Coût de départ' }));
    expect(origin).toBeVisible();
    await r.user.click(screen.getByRole('button', { name: 'Information : Coût de départ' }));
    await r.user.type(cost, '4,25');
    await r.user.tab();
    await waitFor(() => expect(r.calls('stock_counts.save_lines').map((c) => c.input)).toContainEqual(expect.objectContaining({ lines: [{ lineId: expect.any(String), unitCostCentimes: 425 }] })));
    await waitFor(() => expect(screen.queryByText(/1 ligne : coût à vérifier/)).toBeNull());
  });

  it('costs.view on a sheet with import costs: pre-filled 3,01; a bad amount said on the line, not sent', async () => {
    const r = renderAt('/a/inventaire/ajustements', { permissions: OWNER_STOCK, l3: { costs: true } });
    await startArea(r, async (user) => {
      await user.type(screen.getByRole('textbox', { name: 'Référence commence par' }), 'QUI-001');
      expect(await screen.findByText('1 produit à compter dans cette zone.')).toBeInTheDocument();
    });
    const cost = await screen.findByRole('textbox', { name: /^Coût unitaire HT Charnière 1$/ });
    expect(cost).toHaveValue('3,01');
    await r.user.clear(cost);
    await r.user.type(cost, '3,015');
    await r.user.tab();
    expect(await screen.findByText('Montant non valide (2 décimales maximum). Corrigez-le.')).toBeInTheDocument();
    expect(r.calls('stock_counts.save_lines').filter((c) => JSON.stringify(c.input).includes('unitCostCentimes'))).toHaveLength(0);
  });

  it('S1: a costs.view user counting a line without any cost is asked to confirm "entrés à 0 DH"', async () => {
    const r = renderAt('/a/inventaire/ajustements', { permissions: OWNER_STOCK, l3: { costs: true } });
    await startArea(r, async (user) => {
      await user.type(screen.getByRole('textbox', { name: 'Référence commence par' }), 'QUI-02');
      expect(await screen.findByText('1 produit à compter dans cette zone.')).toBeInTheDocument();
    });
    await r.user.type(await screen.findByRole('textbox', { name: /^Compté Charnière 20$/ }), '6');
    await r.user.tab();
    await waitFor(() => expect(r.calls('stock_counts.save_lines')).toHaveLength(1));
    await r.user.click(screen.getByRole('button', { name: 'Valider l’inventaire' }));
    const dialog = await screen.findByRole('dialog', { name: 'Produits sans coût' });
    expect(within(dialog).getByText('1 produit sera entré à 0 DH (aucun coût connu). Valider quand même ?')).toBeInTheDocument();
    expect(r.calls('stock_counts.post')).toHaveLength(0);
    await r.user.click(within(dialog).getByRole('button', { name: 'Valider à 0 DH' }));
    await waitFor(() => expect(screen.getByRole('heading', { level: 1, name: 'INV-2026-0007' })).toBeInTheDocument());
  });

  it('S2: a ttc company: the cost says TTC and every import cost is to check', async () => {
    const r = renderAt('/a/inventaire/ajustements', { permissions: OWNER_STOCK, l3: { costs: true, basis: 'ttc' } });
    await startArea(r, async (user) => {
      await user.type(screen.getByRole('textbox', { name: 'Référence commence par' }), 'QUI-001');
      expect(await screen.findByText('1 produit à compter dans cette zone.')).toBeInTheDocument();
    });
    expect(await screen.findByRole('textbox', { name: /^Coût unitaire TTC Charnière 1$/ })).toHaveValue('3,01');
    expect(screen.getAllByText('Coût à vérifier').length).toBeGreaterThan(0);
  });

  it('an empty area is refused in plain words', async () => {
    const r = renderAt('/a/inventaire/ajustements');
    await r.user.click(await screen.findByRole('link', { name: 'Nouveau' }));
    await r.user.selectOptions(await screen.findByRole('combobox', { name: 'Emplacement' }), 'Dépôt principal');
    await r.user.selectOptions(screen.getByRole('combobox', { name: 'Produits' }), 'Une zone');
    await r.user.type(screen.getByRole('textbox', { name: 'Nom ou référence contient' }), 'zzz');
    await r.user.click(screen.getByRole('button', { name: 'Commencer le comptage' }));
    expect(await screen.findByText(/Aucun produit dans cette zone/)).toBeInTheDocument();
  });
});

describe('Inventaire header', () => {
  it('stock value (stock_value.view) and "N produits comptés sur M", with "Compter une zone" for stock.post', async () => {
    const r = renderAt('/a/inventaire/apercu', { permissions: OWNER_STOCK, valueView: true });
    const head = await screen.findByRole('region', { name: 'Inventaire' });
    expect(within(head).getByText('3 produits comptés sur 4')).toBeInTheDocument();
    expect(within(head).getByText('Valeur du stock')).toBeInTheDocument();
    const areaLink = within(head).getByRole('link', { name: 'Compter une zone' });
    expect(areaLink).toHaveAttribute('href', '/a/inventaire/ajustements/new');
    // A6: clicking "Compter une zone" preselects "Une zone" (scope: 'area') on the new count sheet
    await r.user.click(areaLink);
    expect(await screen.findByRole('combobox', { name: 'Produits' })).toHaveValue('area');
  });

  it('A6: plain Nouveau on Inventaires still starts with "Tout le stock" (scope: all)', async () => {
    const r = renderAt('/a/inventaire/ajustements', { permissions: OWNER_STOCK });
    await r.user.click(await screen.findByRole('link', { name: 'Nouveau' }));
    expect(await screen.findByRole('combobox', { name: 'Produits' })).toHaveValue('all');
  });

  it('without stock_value.view: no value; without stock.post: no link', async () => {
    renderAt('/a/inventaire/apercu', { permissions: ['stock.view_movements'] });
    const head = await screen.findByRole('region', { name: 'Inventaire' });
    expect(within(head).getByText('3 produits comptés sur 4')).toBeInTheDocument();
    expect(within(head).queryByText('Valeur du stock')).toBeNull();
    expect(within(head).queryByRole('link', { name: 'Compter une zone' })).toBeNull();
  });

  it('C4: shows "dont au rebut : X DH" under Valeur du stock when damagedValueCentimes > 0, and hides it when 0', async () => {
    renderAt('/a/inventaire/apercu', { permissions: OWNER_STOCK, valueView: true, damagedValueCentimes: 45_000 });
    const head = await screen.findByRole('region', { name: 'Inventaire' });
    expect(within(head).getByText('Valeur du stock')).toBeInTheDocument();
    expect(within(head).getByText('dont au rebut :')).toBeInTheDocument();
    expect(within(head).getByText(/450,00\s*DH/)).toBeInTheDocument();

    cleanup();
    renderAt('/a/inventaire/apercu', { permissions: OWNER_STOCK, valueView: true, damagedValueCentimes: 0 });
    const head2 = await screen.findByRole('region', { name: 'Inventaire' });
    expect(within(head2).getByText('Valeur du stock')).toBeInTheDocument();
    expect(within(head2).queryByText('dont au rebut :')).toBeNull();
  });
});

describe('Block C count sheets (C1 & C6)', () => {
  it('C1: Production user (stock.post without stock.correct) sees the waiting-for-owner banner and no hidden dead end', async () => {
    const r = renderAt('/a/inventaire/ajustements', { permissions: ['stock.view_movements', 'stock.post'] });
    await startArea(r, async (user) => {
      await user.selectOptions(await screen.findByRole('combobox', { name: 'Catégorie' }), 'Quincaillerie (20)');
    });
    expect(await screen.findByText('Comptage enregistré. Le propriétaire saisit les coûts et valide.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Valider l’inventaire' })).toBeNull();
  });

  it('C1: starting an overlapping zone shows the message naming the other open count; a disjoint zone succeeds', async () => {
    const r = renderAt('/a/inventaire/ajustements', { permissions: OWNER_STOCK, l3: { costs: true } });
    // Start zone 1: Quincaillerie
    await startArea(r, async (user) => {
      await user.selectOptions(await screen.findByRole('combobox', { name: 'Catégorie' }), 'Quincaillerie (20)');
      // wait for the zone's item count (stock_counts.area_options) before saving, as C6 does
      expect(await screen.findByText(/à compter dans cette zone/, {}, { timeout: 5000 })).toBeInTheDocument();
    });
    // Go back and try overlapping zone (search "Charnière" overlaps Quincaillerie)
    // The router state changes before React shows it (RouterProvider commits in a transition, late under load). Right after
    // the save the first form is still on screen, blanked, with an Emplacement select that looks like a fresh form's
    // and is about to go; filling that one loses the choice (#168). The sheet has no Emplacement select: wait for the
    // first form to be gone, then open the new one.
    await waitFor(() => expect(screen.queryByRole('combobox', { name: 'Emplacement' })).toBeNull(), { timeout: 5000 });
    await act(async () => {
      await r.router.navigate('/a/inventaire/ajustements/new');
    });
    await r.user.selectOptions(await screen.findByRole('combobox', { name: 'Emplacement' }, { timeout: 5000 }), 'Dépôt principal');
    await r.user.selectOptions(await screen.findByRole('combobox', { name: 'Produits' }), 'Une zone');
    await r.user.type(await screen.findByRole('textbox', { name: 'Nom ou référence contient' }), 'Charnière');
    expect(await screen.findByText(/à compter dans cette zone/, {}, { timeout: 5000 })).toBeInTheDocument();
    await r.user.click(screen.getByRole('button', { name: 'Commencer le comptage' }));
    expect(await screen.findByText(/déjà dans le comptage en cours \(Quincaillerie\)/, {}, { timeout: 5000 })).toBeInTheDocument();
    // Switch to disjoint zone "Bois" -> succeeds!
    await r.user.clear(screen.getByRole('textbox', { name: 'Nom ou référence contient' }));
    await r.user.selectOptions(screen.getByRole('combobox', { name: 'Catégorie' }), 'Bois (30)');
    expect(await screen.findByText('30 produits à compter dans cette zone.', {}, { timeout: 5000 })).toBeInTheDocument();
    await r.user.click(screen.getByRole('button', { name: 'Commencer le comptage' }));
    await waitFor(() => expect(r.router.state.location.pathname).toMatch(/\/a\/inventaire\/ajustements\/00000000-0000-4000-8090-000000000003$/), { timeout: 5000 });
  }, 20_000);

  it('C6: hides the Catégorie dropdown in "Une zone" when the company has no categories, while name search keeps working', async () => {
    const r = renderAt('/a/inventaire/ajustements', { permissions: OWNER_STOCK, l3: { costs: true, noCategories: true } });
    await r.user.click(await screen.findByRole('link', { name: 'Nouveau' }));
    await r.user.selectOptions(await screen.findByRole('combobox', { name: 'Emplacement' }), 'Dépôt principal');
    await r.user.selectOptions(screen.getByRole('combobox', { name: 'Produits' }), 'Une zone');
    await waitFor(() => expect(r.calls('stock_counts.area_options').length).toBeGreaterThan(0));
    expect(screen.queryByRole('combobox', { name: 'Catégorie' })).toBeNull();
    expect(screen.getByText('Indiquez un début de référence ou un mot.')).toBeInTheDocument();
    await r.user.type(screen.getByRole('textbox', { name: 'Nom ou référence contient' }), 'Planche');
    expect(await screen.findByText('30 produits à compter dans cette zone.')).toBeInTheDocument();
    await r.user.click(screen.getByRole('button', { name: 'Commencer le comptage' }));
    await waitFor(() => expect(r.router.state.location.pathname).toMatch(/\/a\/inventaire\/ajustements\/00000000-0000-4000-8090-000000000002$/));
  });
});

describe('Facturation officielle activée (Accueil)', () => {
  function accueil(owner: boolean) {
    const transport = fixtureTransport([...companyServer({ isOwner: owner, invoicingLive: true, invoicingAutoNotice: true }), fixture(mePermissions, OWNER), ...accueilServer(OWNER)], {
      'GET /v1/web/session': { status: 200, body: { state: 'signed_in', displayName: 'Samir' } },
    });
    const router = createMemoryRouter(appRoutes(), { initialEntries: ['/a/accueil/accueil'] });
    render(
      <SessionGate transport={transport} queryClient={createQueryClient()}>
        <ShellConfigProvider apps={APPS} views={{}}>
          <RouterProvider router={router} />
        </ShellConfigProvider>
      </SessionGate>,
    );
    return { user: userEvent.setup(), calls: (name: string) => transport.calls.filter((c) => c.name === name) };
  }

  it('the owner sees it once and closes it with Compris', async () => {
    const r = accueil(true);
    expect(await screen.findByText('Facturation officielle activée')).toBeInTheDocument();
    await r.user.click(screen.getByRole('button', { name: "J'ai compris" }));
    await waitFor(() => expect(r.calls('company.ack_invoicing_notice')).toHaveLength(1));
    await waitFor(() => expect(screen.queryByText('Facturation officielle activée')).toBeNull());
  });

  it('anyone else never sees it', async () => {
    accueil(false);
    await screen.findByRole('list', { name: 'Chiffres du jour' });
    expect(screen.queryByText('Facturation officielle activée')).toBeNull();
  });
});
