// V6: Ventes › Produits — kanban / list (stock.items; Coût only with costs.view), Variantes (same rows), and
// the product form (items.list + stock.items by code; items.save with only the changed keys; Archiver).
import { itemsGet, mePermissions, itemsList, itemsSave, unitsList } from '@erp/contract';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { describe, expect, it, onTestFinished } from 'vitest';
import { createQueryClient } from '../../../api/query';
import { failure, fixture, fixtureTransport, type FixtureEntry } from '../../../api/transport';
import { SessionGate } from '../../../auth/SessionGate';
import { i18n, setLanguage } from '../../../i18n';
import arVentes from '../../../i18n/ar/ventes.json';
import arViews from '../../../i18n/ar/views.json';
import frVentes from '../../../i18n/fr/ventes.json';
import frViews from '../../../i18n/fr/views.json';
import { appRoutes } from '../../../router';
import { ShellConfigProvider, type ViewRenderers } from '../../../shell/context';
import { FormView } from '../../../views/form/FormView';
import { KanbanView } from '../../../views/kanban/KanbanView';
import { ListView } from '../../../views/list/ListView';
import { chatterServer } from '../../chatter-fixtures';
import { salesServer } from '../fixtures';
import { catalogChanges, changedFields, PRODUIT_FORM, toDraft, type Product } from '../produits.form';
import { answerProducts, demoProducts, productsServer } from '../produits.fixtures';
import { photoUrl } from '../produits.values';
import { PRODUITS_KANBAN, type ProductRow } from '../produits.list';

const VIEWS: ViewRenderers = {
  list: (p) => <ListView {...p} />,
  kanban: (p) => <KanbanView {...p} />,
  form: (p) => (p.action.form && p.recordId ? <FormView def={p.action.form} recordId={p.recordId} /> : null),
};

const SALES = ['sales.view'];
const FULL = ['sales.view', 'catalog.edit', 'costs.view', 'stock_value.view'];

function renderAt(path: string, permissions = FULL, products = demoProducts(), first: FixtureEntry[] = []) {
  const server = productsServer(products);
  const sales = salesServer().entries.filter((e) => e.op !== itemsList);
  const transport = fixtureTransport([...first, fixture(mePermissions, permissions), ...sales, ...server.entries, ...chatterServer().entries], {
    'GET /v1/web/session': { status: 200, body: { state: 'signed_in', displayName: 'Samir' } },
  });
  const router = createMemoryRouter(appRoutes(), { initialEntries: [path] });
  render(
    <SessionGate transport={transport} queryClient={createQueryClient()}>
      <ShellConfigProvider views={VIEWS}>
        <RouterProvider router={router} />
      </ShellConfigProvider>
    </SessionGate>,
  );
  return { router, user: userEvent.setup(), server, calls: (name: string) => transport.calls.filter((c) => c.name === name) };
}

const all = demoProducts();
const active = all.filter((p) => p.active);
const FIRST = all[0]!;

describe('values', () => {
  it('photoUrl: a file path becomes the API address; placeholders draw the placeholder', () => {
    expect(photoUrl('file:0000000A-0000-4000-8000-000000000001')).toBe('/v1/files/0000000a-0000-4000-8000-000000000001');
    expect(photoUrl('placeholder:odoo-import')).toBeNull();
    expect(photoUrl('file:../../etc/passwd')).toBeNull();
    expect(photoUrl(null)).toBeNull();
  });

  it('changedFields: only the keys that changed, the id always', () => {
    const rec: Product = { id: FIRST.id, code: 'IT-0001', name: 'Table', photoPath: 'placeholder:web', baseUnitId: 'u1', minQtyBase: '5.000', tracksBatches: false, active: true, qtyBase: '2.000', usableQtyBase: '2.000', movesIn: 1, movesOut: 0, unitCode: 'Unité', valueCentimes: null, unitCostCentimes: null, salePriceCentimes: null, saleVatRateBp: null, invoicePolicy: 'order' };
    const same = { name: 'Table', code: 'IT-0001', unit: { value: 'u1', label: 'Unité' }, minQty: '5', tracksBatches: false, invoicePolicy: 'order' as const, salePrice: '', saleVat: '', cost: '', itemType: '' as const, category: '' };
    expect(changedFields(same, rec)).toEqual({ id: FIRST.id });
    expect(changedFields({ ...same, name: ' Table basse ', minQty: '', tracksBatches: true }, rec)).toEqual({ id: FIRST.id, name: 'Table basse', minQtyBase: null, tracksBatches: true });
    expect(changedFields({ ...same, minQty: '5,5', unit: { value: 'u2', label: 'm²' } }, rec)).toEqual({ id: FIRST.id, minQtyBase: 5.5, baseUnitId: 'u2' });
    expect(changedFields({ ...same, invoicePolicy: 'delivery' }, rec)).toEqual({ id: FIRST.id, invoicePolicy: 'delivery' });
  });

  it('EPI-001 catalogChanges: a price goes with its rate, a cleared price deletes it, a lone rate is the default rate', () => {
    const before = { name: 'Lait', code: 'IT-1', unit: null, minQty: '', tracksBatches: false, invoicePolicy: 'order' as const, salePrice: '9,50', saleVat: '1000', cost: '7,00', itemType: 'stockable' as const, category: 'Laitier' };
    expect(catalogChanges(before, before)).toEqual({});
    expect(catalogChanges({ ...before, salePrice: '10' }, before)).toEqual({ salePriceCentimes: 1000, saleVatRateBp: 1000 });
    expect(catalogChanges({ ...before, saleVat: '2000' }, before)).toEqual({ salePriceCentimes: 950, saleVatRateBp: 2000 });
    expect(catalogChanges({ ...before, salePrice: '' }, before)).toEqual({ salePriceCentimes: null });
    expect(catalogChanges({ ...before, salePrice: '', saleVat: '2000' }, { ...before, salePrice: '' })).toEqual({ defaultSaleVatRateBp: 2000 });
    expect(catalogChanges({ ...before, cost: '7,25', itemType: 'consumable', category: ' Épicerie ' }, before)).toEqual({ costCentimes: 725, itemType: 'consumable', category: 'Épicerie' });
    expect(catalogChanges({ ...before, category: '' }, before)).toEqual({ category: null });
    // a new product: nothing typed = nothing sent (a person without sale_prices.view never sends a price key)
    expect(catalogChanges(toDraft(null), toDraft(null))).toEqual({});
    expect(catalogChanges({ ...toDraft(null), salePrice: '12,00' }, toDraft(null))).toEqual({ salePriceCentimes: 1200, saleVatRateBp: 2000 });
  });

  it('fixture answer follows stock.items: archived OR active, search code, sort qty', () => {
    const page = answerProducts(all, { filters: ['archived'] });
    expect(page.rows.every((p) => !p.active)).toBe(true);
    expect(answerProducts(all, { search: { field: 'code', text: 'it-000' } }).total).toBe(9);
    const byQty = answerProducts(all, { sort: { field: 'qty', dir: 'desc' } }).rows;
    expect(Number(byQty[0]!.qtyBase)).toBeGreaterThanOrEqual(Number(byQty[1]!.qtyBase));
  });
});

describe('Produits kanban / list (V-10)', () => {
  it('kanban by default: archived left out without a facet, placeholder picture, the stock line; catalogue editors can create', async () => {
    const { calls } = renderAt('/a/ventes/produits');
    expect(await screen.findByText(`1-${active.length} / ${active.length}`)).toBeInTheDocument();
    expect(calls('stock.items')[0]!.input).toMatchObject({ filters: ['active'], sort: { field: 'name', dir: 'asc' } });
    const card = screen.getByText(FIRST.name).closest('article')!;
    expect(card.querySelector('.o-kanban__image svg')).not.toBeNull();
    expect(within(card).getByText(/En stock : \d/)).toBeInTheDocument();
    // Catalogue editors can create even when the company has no product photos.
    expect(card.querySelector('.o-kanban__star')).toBeNull();
    expect(screen.getByRole('link', { name: 'Nouveau' })).toHaveAttribute('href', '/a/ventes/produits/new');
  });

  it('kanban card: nothing in stock shows a red square and "Rupture", stocked cards no chip', () => {
    const badge = PRODUITS_KANBAN.badge!;
    expect(badge({ usableQtyBase: '0.000' } as ProductRow)).toEqual({ tone: 'danger', s: 'danger', labelKey: 'ventes:stockZero' });
    expect(badge({ usableQtyBase: '-1.000' } as ProductRow)).toBeDefined();
    expect(badge({ usableQtyBase: '2.000' } as ProductRow)).toBeUndefined();
  });

  it('kanban card: the sale price only with sale_prices.view', async () => {
    const priced = demoProducts().map((p) => ({ ...p, salePriceCentimes: 4200 }));
    renderAt('/a/ventes/produits', [...FULL, 'sale_prices.view'], priced);
    const card = (await screen.findByText(FIRST.name)).closest('article')!;
    expect(card.querySelector('.o-kanban__price')!.textContent).toMatch(/42,00/);
    cleanup();
    renderAt('/a/ventes/produits', FULL, priced);
    expect((await screen.findByText(FIRST.name)).closest('article')!.querySelector('.o-kanban__price')).toBeNull();
  });

  it('list with costs.view: Coût = server unit cost; En stock; stub columns absent in the pilot build', async () => {
    renderAt('/a/ventes/produits?view=list');
    const row = (await screen.findByRole('cell', { name: FIRST.name })).closest('tr')!;
    expect(screen.getByRole('columnheader', { name: 'Coût' })).toBeInTheDocument();
    expect(screen.queryByRole('columnheader', { name: 'Prix de vente' })).toBeNull();
    expect(screen.queryByRole('columnheader', { name: 'Prévu' })).toBeNull();
    const cost = FIRST.unitCostCentimes!;
    const costCell = row.querySelector('td[data-col="cost"]')!;
    expect(costCell.textContent).toContain(String(Math.floor(cost / 100)));
    expect(row.querySelector('td[data-col="onHand"]')!.textContent).toMatch(/\d,\d\d/);
  });

  it('list without costs.view: no Coût column, not even in the optional columns menu', async () => {
    const { user } = renderAt('/a/ventes/produits?view=list', SALES);
    await screen.findByRole('cell', { name: FIRST.name });
    expect(screen.queryByRole('columnheader', { name: 'Coût' })).toBeNull();
    expect(document.querySelector('td[data-col="cost"]')).toBeNull();
    expect(screen.queryByRole('columnheader', { name: 'Prix de vente' })).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Colonnes optionnelles' }));
    expect(screen.queryByRole('menuitemcheckbox', { name: 'Coût' })).toBeNull();
    expect(screen.queryByRole('menuitemcheckbox', { name: 'Prix de vente' })).toBeNull();
    expect(screen.getByRole('menuitemcheckbox', { name: 'En stock' })).toBeInTheDocument();
  });

  it('GA-12: list with sale_prices.view shows Prix de vente, toggleable in Colonnes optionnelles', async () => {
    const { user } = renderAt('/a/ventes/produits?view=list', [...FULL, 'sale_prices.view']);
    const row = (await screen.findByRole('cell', { name: FIRST.name })).closest('tr')!;
    expect(screen.getByRole('columnheader', { name: 'Prix de vente' })).toBeInTheDocument();
    const priceCell = row.querySelector('td[data-col="price"]')!;
    expect(priceCell.textContent).toContain(String(Math.floor(FIRST.salePriceCentimes! / 100)));
    await user.click(screen.getByRole('button', { name: 'Colonnes optionnelles' }));
    const toggle = screen.getByRole('menuitemcheckbox', { name: 'Prix de vente' });
    expect(toggle).toHaveAttribute('aria-checked', 'true');
    await user.click(toggle);
    expect(screen.queryByRole('columnheader', { name: 'Prix de vente' })).toBeNull();
  });

  it('search by internal reference sends the code search; Archivé shows only archived items', async () => {
    const { user, calls } = renderAt('/a/ventes/produits?view=list');
    await screen.findByRole('cell', { name: FIRST.name });
    await user.click(screen.getByRole('button', { name: 'Afficher les options de recherche' }));
    await user.click(screen.getByRole('menuitemcheckbox', { name: 'Archivés' }));
    await waitFor(() => expect(calls('stock.items').at(-1)!.input).toMatchObject({ filters: ['archived'] }));
    const archived = all.filter((p) => !p.active);
    expect(await screen.findByText(`1-${archived.length} / ${archived.length}`)).toBeInTheDocument();
  });

  it('GA-06 / GA-05: Enter on a reference searches name, reference or barcode (one field), accents ignored; the field choice stays', async () => {
    const { user, calls } = renderAt('/a/ventes/produits?view=list');
    await screen.findByRole('cell', { name: FIRST.name });
    const box = screen.getByRole('combobox', { name: 'Rechercher…' });
    const lamp = all.find((p) => p.code === 'IT-0003')!;
    await user.type(box, 'IT-0003{Enter}');
    await waitFor(() => expect(calls('stock.items').at(-1)!.input).toMatchObject({ search: { field: 'all', text: 'IT-0003' } }));
    expect(await screen.findByRole('navigation', { name: '1-1 / 1' })).toBeInTheDocument();
    expect(screen.getByRole('cell', { name: lamp.name })).toBeInTheDocument();
    // "Chaise paillee" finds "Chaise paillée"
    await user.keyboard('{Backspace}');
    await user.type(box, 'chaise paillee{Enter}');
    expect(await screen.findByRole('cell', { name: 'Chaise paillée' })).toBeInTheDocument();
    // Référence interne alone is still offered
    await user.keyboard('{Backspace}');
    await user.type(box, 'IT-0003');
    await user.click(screen.getByRole('option', { name: 'Rechercher « IT-0003 » dans Référence interne' }));
    await waitFor(() => expect(calls('stock.items').at(-1)!.input).toMatchObject({ search: { field: 'code', text: 'IT-0003' } }));
  });

  it('Variantes de produit: list by default on the same rows, Référence interne first', async () => {
    renderAt('/a/ventes/variantes');
    expect(await screen.findByText(`1-${active.length} / ${active.length}`)).toBeInTheDocument();
    const heads = screen.getAllByRole('columnheader').map((h) => h.textContent?.trim()).filter(Boolean);
    expect(heads[0]).toBe('Référence interne');
    expect(heads).toContain('Nom');
  });
});

describe('Product form (V-11)', () => {
  it('opens from the list: label above the name, tabs, unit and internal reference, Coût with its unit', async () => {
    const { user } = renderAt('/a/ventes/produits?view=list');
    await user.click(await screen.findByRole('cell', { name: FIRST.name }));
    expect(await screen.findByRole('textbox', { name: 'Nom du produit' })).toHaveValue(FIRST.name);
    expect(screen.getByText('Nom du produit', { selector: '.o-sheet__title-label' })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: 'Informations générales' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByRole('textbox', { name: 'Référence interne' })).toHaveValue(FIRST.code);
    expect(screen.queryByRole('combobox', { name: 'Unité de mesure' })).toBeNull();
    expect(screen.getByText(`par ${FIRST.unitCode}`)).toBeInTheDocument();
    // stubs are not in the pilot build: no Prix de vente, no Attributs tab, no smart buttons
    expect(screen.queryByText('Prix de vente')).toBeNull();
    expect(screen.queryByRole('tab', { name: 'Attributs & Variantes' })).toBeNull();
    expect(document.querySelector('.o-smart')).toBeNull();
    expect(document.querySelector('.o-sheet__photo svg')).not.toBeNull();
  });

  it('BUG-002 / BUG-005: the detail loads only items.get (never items.list); a product with no stock shows its catalogue Coût, Catégorie and Type', async () => {
    const stockless = all[3]!;
    expect(stockless.unitCostCentimes).toBeNull();
    const { calls } = renderAt(`/a/ventes/produits/${stockless.id}`);
    expect(await screen.findByRole('textbox', { name: 'Nom du produit' })).toHaveValue(stockless.name);
    // costs.view without costs.edit: the catalogue cost is read, not changed
    expect(await screen.findByText(/347,59/)).toBeInTheDocument();
    expect(screen.queryByRole('textbox', { name: 'Coût' })).toBeNull();
    expect(screen.getByRole('textbox', { name: 'Catégorie de produit' })).toHaveValue('Ameublement');
    expect(screen.getByRole('combobox', { name: 'Type de produit' })).toHaveValue('consumable');
    expect(calls('items.get')).toHaveLength(1);
    expect(calls('items.list')).toHaveLength(0);
  });

  it('BUG-002: without costs.view the catalogue cost stays hidden; Catégorie and Type remain', async () => {
    renderAt(`/a/ventes/produits/${all[3]!.id}`, SALES);
    expect(await screen.findByText('Ameublement')).toBeInTheDocument();
    expect(screen.getByText('Consommable')).toBeInTheDocument();
    expect(screen.queryByText(/347,59/)).toBeNull();
    expect(screen.queryByText('Coût')).toBeNull();
  });

  it('EPI-001: the owner edits Prix de vente + Taxes, Coût, Type and Catégorie; only those keys are sent', async () => {
    const OWNER = [...FULL, 'sale_prices.view', 'costs.edit'];
    const rec = all[3]!;
    const { user, server } = renderAt(`/a/ventes/produits/${rec.id}`, OWNER);
    const price = await screen.findByRole('textbox', { name: 'Prix de vente' });
    await user.clear(price);
    await user.type(price, '12,50');
    await user.selectOptions(screen.getByRole('combobox', { name: 'Taxes à la vente' }), '0');
    const cost = screen.getByRole('textbox', { name: 'Coût' });
    expect(cost).toHaveValue('347,59');
    await user.clear(cost);
    await user.type(cost, '8,10');
    await user.selectOptions(screen.getByRole('combobox', { name: 'Type de produit' }), 'stockable');
    const category = screen.getByRole('textbox', { name: 'Catégorie de produit' });
    await user.clear(category);
    await user.type(category, 'Épicerie');
    await user.click(screen.getByRole('button', { name: 'Enregistrer' }));
    await waitFor(() => expect(server.saves).toEqual([{ id: rec.id, salePriceCentimes: 1250, saleVatRateBp: 0, costCentimes: 810, itemType: 'stockable', category: 'Épicerie' }]));
  });

  it('review nit: a saved retired rate (14 %) is said; a price change needs a new rate, never resends 14 %', async () => {
    const OWNER = [...FULL, 'sale_prices.view', 'costs.edit'];
    const products = demoProducts().map((p, i) => (i === 0 ? { ...p, salePriceCentimes: 1000, saleVatRateBp: 1400 } : p));
    const { user, server } = renderAt(`/a/ventes/produits/${products[0]!.id}`, OWNER, products);
    const vat = await screen.findByRole('combobox', { name: 'Taxes à la vente' });
    expect(vat).toHaveValue('1400');
    expect(within(vat).getByRole('option', { name: /14 % \(retiré\)/ })).toBeInTheDocument();
    expect(screen.getByText('Taux retiré depuis 2026 : choisissez 0 %, 10 % ou 20 % avant de changer le prix.')).toBeInTheDocument();
    const price = screen.getByRole('textbox', { name: 'Prix de vente' });
    await user.clear(price);
    await user.type(price, '11,00');
    await user.click(screen.getByRole('button', { name: 'Enregistrer' }));
    await waitFor(() => expect(document.querySelector('[data-field="saleTaxes"] .o-field__error')).not.toBeNull());
    expect(server.saves).toEqual([]);
    await user.selectOptions(vat, '2000');
    await user.click(screen.getByRole('button', { name: 'Enregistrer' }));
    await waitFor(() => expect(server.saves).toEqual([{ id: products[0]!.id, salePriceCentimes: 1100, saleVatRateBp: 2000 }]));
  });

  it('EPI-001: a new product saves its price and type with the first items.save; no empty Vente tab before it exists', async () => {
    const OWNER = [...FULL, 'sale_prices.view', 'costs.edit'];
    const { user, server } = renderAt('/a/ventes/produits/new', OWNER);
    await user.type(await screen.findByRole('textbox', { name: 'Nom du produit' }), 'Lait UHT 1L');
    expect(screen.queryByRole('tab', { name: 'Vente' })).toBeNull();
    await user.type(screen.getByRole('textbox', { name: 'Prix de vente' }), '9,50');
    expect(screen.getByRole('combobox', { name: 'Taxes à la vente' })).toHaveValue('2000');
    await user.click(screen.getByRole('combobox', { name: 'Unité de mesure' }));
    await user.click(within(await screen.findByRole('listbox')).getAllByRole('option')[0]!);
    await user.click(screen.getByRole('button', { name: 'Enregistrer' }));
    await waitFor(() => expect(server.saves).toHaveLength(1));
    expect(server.saves[0]).toMatchObject({ name: 'Lait UHT 1L', salePriceCentimes: 950, saleVatRateBp: 2000, itemType: 'stockable' });
    expect(server.saves[0]).not.toHaveProperty('costCentimes');
  });

  it.each(['fr', 'ar'] as const)('S1: pre-selects pièce as the default unit on a new product and saves without touching the unit box (%s)', async (lang) => {
    if (lang === 'ar') for (const ns of ['ventes', 'views', 'shell']) i18n.addResourceBundle('ar', ns, (await import(`../../../i18n/ar/${ns}.json`)).default, true, true);
    await i18n.changeLanguage(lang);
    onTestFinished(async () => { await i18n.changeLanguage('fr'); });
    const word = (key: string) => i18n.t(key as never) as string;
    const pieceId = '00000000-0000-4000-8000-000000000811';
    const units = [{ id: '00000000-0000-4000-8000-000000000810', code: 'kg', icon: null }, { id: pieceId, code: 'pièce', icon: null }];
    const server = productsServer(demoProducts());
    const sales = salesServer().entries.filter((e) => e.op !== itemsList && e.op !== unitsList);
    const transport = fixtureTransport([fixture(mePermissions, FULL), ...sales, fixture(unitsList, () => units), ...server.entries, ...chatterServer().entries], {
      'GET /v1/web/session': { status: 200, body: { state: 'signed_in', displayName: 'Samir' } },
    });
    const router = createMemoryRouter(appRoutes(), { initialEntries: ['/a/ventes/produits/new'] });
    render(
      <SessionGate transport={transport} queryClient={createQueryClient()}>
        <ShellConfigProvider views={VIEWS}>
          <RouterProvider router={router} />
        </ShellConfigProvider>
      </SessionGate>,
    );
    const user = userEvent.setup();
    await user.type(await screen.findByRole('textbox', { name: word('ventes:produitForm.nameLabel') }), 'Porte métallique');
    expect(screen.getByRole('combobox', { name: word('ventes:produitForm.fields.unit') })).toHaveValue(lang === 'ar' ? 'قطعة' : 'pièce');
    await user.click(screen.getByRole('button', { name: word('views:form.save') }));
    await waitFor(() => expect(server.saves).toHaveLength(1));
    expect(server.saves[0]).toMatchObject({ name: 'Porte métallique', baseUnitId: pieceId });
  });

  it('keeps the base unit editable for an unused stock item', async () => {
    renderAt(`/a/ventes/produits/${all[3]!.id}`);
    expect(await screen.findByRole('combobox', { name: 'Unité de mesure' })).toBeEnabled();
  });

  it('save sends only the changed keys (name, minimum on the Inventaire tab)', async () => {
    const { user, server } = renderAt(`/a/ventes/produits/${FIRST.id}`);
    const name = await screen.findByRole('textbox', { name: 'Nom du produit' });
    await user.clear(name);
    await user.type(name, 'Table basse');
    await user.click(screen.getByRole('tab', { name: 'Inventaire' }));
    const min = screen.getByRole('textbox', { name: 'Stock minimum' });
    await user.clear(min);
    await user.type(min, '3');
    await user.click(screen.getByRole('button', { name: 'Enregistrer' }));
    await waitFor(() => expect(server.saves).toEqual([{ id: FIRST.id, name: 'Table basse', minQtyBase: 3 }]));
  });

  it.each([
    ['fr', frVentes, frViews, /Un autre produit a déjà cette référence interne \(il est peut-être archivé\)/],
    ['ar', arVentes, arViews, /يوجد منتج آخر بنفس المرجع الداخلي \(قد يكون مؤرشفاً\)/],
  ] as const)('the reference of another product (%s): said so, what was typed stays, another reference is saved', async (lang, ventes, views, reason) => {
    await setLanguage(lang);
    try {
      const { user, server } = renderAt(`/a/ventes/produits/${FIRST.id}`, FULL, undefined, [failure(itemsSave, 409, 'code_taken')]);
      // the fields are drawn again after a save: found again each time
      const code = () => screen.findByRole('textbox', { name: ventes.produitForm.fields.code });
      await user.clear(await code());
      await user.type(await code(), all[1]!.code);
      await user.click(screen.getByRole('button', { name: views.form.save }));
      expect(await screen.findByRole('alert')).toHaveTextContent(reason);
      expect(await code()).toHaveValue(all[1]!.code);
      expect(server.saves).toEqual([]);
      await user.type(await code(), '-B');
      await user.click(screen.getByRole('button', { name: views.form.save }));
      await waitFor(() => expect(server.saves).toEqual([{ id: FIRST.id, code: `${all[1]!.code}-B` }]));
      await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
    } finally {
      await setLanguage('fr');
    }
  });

  it('the other refusals of a product: a reference too long (nothing sent), a unit changed after a stock movement', async () => {
    const { user, server, calls } = renderAt(`/a/ventes/produits/${all[3]!.id}`, FULL, undefined, [failure(itemsSave, 400, 'invalid_event')]);
    const code = () => screen.findByRole('textbox', { name: 'Référence interne' });
    await user.clear(await code());
    await user.type(await code(), 'R'.repeat(41));
    await user.click(screen.getByRole('button', { name: 'Enregistrer' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/trop longue ou trop grande : 120 caractères au plus pour le nom, 40 pour la référence interne/);
    expect(calls('items.save')).toHaveLength(0);
    await user.clear(await code());
    await user.type(await code(), all[3]!.code);
    const unit = screen.getByRole('combobox', { name: 'Unité de mesure' });
    await user.clear(unit);
    await user.type(unit, 'm²');
    await user.click(await screen.findByRole('option', { name: 'm²' }));
    await user.click(screen.getByRole('button', { name: 'Enregistrer' }));
    await waitFor(() => expect(calls('items.save')).toHaveLength(1));
    expect(await screen.findByRole('alert')).toHaveTextContent("L’unité de mesure est fixe après un mouvement de stock.");
    expect(server.saves).toEqual([]);
  });

  it.each([
    ['fr', frVentes, frViews, 'Le produit a encore du stock : videz-le partout avant de changer le suivi par lot.'],
    ['ar', arVentes, arViews, 'ما زال للمنتج مخزون: أفرغه في كل مكان قبل تغيير التتبع بالدفعات.'],
  ] as const)('batch tracking of a product that has stock (1606, %s): locked with its reason; stock received meanwhile: the refusal says it', async (lang, ventes, views, reason) => {
    await setLanguage(lang);
    try {
      const { fields, tabs } = ventes.produitForm;
      const first = renderAt(`/a/ventes/produits/${FIRST.id}`);
      await first.user.click(await screen.findByRole('tab', { name: tabs.inventory }));
      expect(screen.getByRole('checkbox', { name: fields.tracksBatches })).toBeDisabled();
      expect(screen.getByText(reason)).toBeInTheDocument();
      cleanup();

      // the page shows no stock, the server knows better
      const { user, server, calls } = renderAt(`/a/ventes/produits/${all[3]!.id}`, FULL, undefined, [failure(itemsSave, 409, 'invalid_transition')]);
      await user.click(await screen.findByRole('tab', { name: tabs.inventory }));
      expect(screen.queryByText(reason)).toBeNull();
      await user.click(screen.getByRole('checkbox', { name: fields.tracksBatches }));
      await user.click(screen.getByRole('button', { name: views.form.save }));
      expect(await screen.findByRole('alert')).toHaveTextContent(reason);
      expect(calls('items.save')).toHaveLength(1);
      expect(server.saves).toEqual([]);
    } finally {
      await setLanguage('fr');
    }
  });

  it.each([
    ['fr', frVentes, 'Vous ne voyez pas le stock des autres chantiers. S’il en reste, demandez au bureau de changer ce réglage.'],
    ['ar', arVentes, 'لا ترى مخزون الأوراش الأخرى. إذا بقي منه شيء، فاطلب من المكتب تغيير هذا الإعداد.'],
  ] as const)('a person limited to his sites (%s): the batch box says that stock elsewhere may hold it', async (lang, ventes, reason) => {
    await setLanguage(lang);
    try {
      const { user } = renderAt(`/a/ventes/produits/${FIRST.id}`, [...FULL.filter((p) => p !== 'sites.view_all'), 'sites.view']);
      await user.click(await screen.findByRole('tab', { name: ventes.produitForm.tabs.inventory }));
      expect(screen.getByText(reason, { exact: false })).toBeInTheDocument();
      cleanup();
      const office = renderAt(`/a/ventes/produits/${FIRST.id}`, [...FULL, 'sites.view', 'sites.view_all']);
      await office.user.click(await screen.findByRole('tab', { name: ventes.produitForm.tabs.inventory }));
      expect(screen.queryByText(reason, { exact: false })).toBeNull();
    } finally {
      await setLanguage('fr');
    }
  });

  it.each([
    ['fr', frVentes, frViews, 'Une partie du stock ne suit pas ce réglage : changez-le pour pouvoir sortir cette partie.'],
    ['ar', arVentes, arViews, 'جزء من المخزون لا يوافق هذا الإعداد: غيّره لتتمكن من إخراج هذا الجزء.'],
  ] as const)('stock that does not fit the batch setting (1606, %s): the box is open, says why, and is saved', async (lang, ventes, views, reason) => {
    await setLanguage(lang);
    try {
      const got = productsServer().products[0]!;
      const mismatch = fixture(itemsGet, () => ({ ...got, batchMismatch: true, movesIn: null, movesOut: null, qtySold: null }));
      const { user, server } = renderAt(`/a/ventes/produits/${FIRST.id}`, FULL, undefined, [mismatch]);
      await user.click(await screen.findByRole('tab', { name: ventes.produitForm.tabs.inventory }));
      expect(screen.getByText(reason)).toBeInTheDocument();
      await user.click(screen.getByRole('checkbox', { name: ventes.produitForm.fields.tracksBatches }));
      await user.click(screen.getByRole('button', { name: views.form.save }));
      await waitFor(() => expect(server.saves).toEqual([{ id: FIRST.id, tracksBatches: !got.tracksBatches }]));
    } finally {
      await setLanguage('fr');
    }
  });

  it.each([
    ['fr', frVentes, frViews, /Ce produit a déjà servi .* Créez un nouveau produit\./],
    ['ar', arVentes, arViews, /سبق استعمال هذا المنتج .* أنشئ منتجاً جديداً\./],
  ] as const)('a product already used turned into a service (1606, %s): the refusal says to create a new product', async (lang, ventes, views, reason) => {
    await setLanguage(lang);
    try {
      const { fields, types } = ventes.produitForm;
      const { user, server } = renderAt(`/a/ventes/produits/${FIRST.id}`, FULL, undefined, [failure(itemsSave, 409, 'item_type_in_use')]);
      await user.selectOptions(await screen.findByRole('combobox', { name: fields.type }), types.service);
      await user.click(screen.getByRole('button', { name: views.form.save }));
      expect(await screen.findByRole('alert')).toHaveTextContent(reason);
      expect(server.saves).toEqual([]);
    } finally {
      await setLanguage('fr');
    }
  });

  it('Politique de facturation (0077): the item policy with its help; changing it sends only invoicePolicy', async () => {
    const { user, server } = renderAt(`/a/ventes/produits/${FIRST.id}`);
    const policy = await screen.findByRole('combobox', { name: 'Politique de facturation' });
    expect(policy).toHaveValue(FIRST.invoicePolicy);
    expect(within(policy).getAllByRole('option').map((o) => o.textContent).filter(Boolean)).toEqual(['Quantités commandées', 'Quantités livrées']);
    // the help behind the field's "i" since 2026-12-17 (views/info/InfoHint)
    expect(screen.getByRole('button', { name: 'Information : Politique de facturation' })).toHaveAccessibleDescription("Vous pouvez les facturer avant qu'ils ne soient livrés.");
    await user.selectOptions(policy, 'delivery');
    expect(screen.getByText('Facturation après livraison, sur les quantités livrées, non commandées.')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Enregistrer' }));
    await waitFor(() => expect(server.saves).toEqual([{ id: FIRST.id, invoicePolicy: 'delivery' }]));
  });

  it('F18 (1604): on a service the policy help says it is never delivered, whatever the policy', async () => {
    const { user } = renderAt(`/a/ventes/produits/${FIRST.id}`);
    const policy = await screen.findByRole('combobox', { name: 'Politique de facturation' });
    const help = "Un service ne se livre pas : il se facture dès la commande, jusqu'à la quantité commandée.";
    expect(screen.queryByText(help)).toBeNull();
    await user.selectOptions(screen.getByRole('combobox', { name: 'Type de produit' }), 'service');
    await user.selectOptions(policy, 'delivery');
    expect(screen.getByText(help)).toBeInTheDocument();
    expect(screen.queryByText('Facturation après livraison, sur les quantités livrées, non commandées.')).toBeNull();
  });

  it('without costs.view: no Coût field; without catalog.edit: read-only (the policy shown as text)', async () => {
    renderAt(`/a/ventes/produits/${FIRST.id}`, SALES);
    expect(await screen.findByRole('heading', { level: 1, name: FIRST.name })).toBeInTheDocument();
    expect(screen.queryByText('Coût')).toBeNull();
    expect(screen.queryByRole('textbox', { name: 'Nom du produit' })).toBeNull();
    expect(screen.queryByRole('combobox', { name: 'Politique de facturation' })).toBeNull();
    expect(screen.getByText('Quantités commandées')).toBeInTheDocument();
  });

  it('unknown id = the empty page with the way back', async () => {
    renderAt('/a/ventes/produits/00000000-0000-4000-8000-000000009999');
    await waitFor(() => expect(document.querySelector('.o-state--empty, .o-empty')).not.toBeNull());
  });

  it('Archiver from the gear sends items.save active false', async () => {
    const { user, server } = renderAt(`/a/ventes/produits/${FIRST.id}`);
    await screen.findByRole('textbox', { name: 'Nom du produit' });
    await user.click(screen.getByRole('button', { name: 'Actions' }));
    await user.click(screen.getByRole('menuitem', { name: 'Archiver' }));
    await waitFor(() => expect(server.saves).toEqual([{ id: FIRST.id, active: false }]));
  });
});

describe('product minimum quantity (#350 review S5)', () => {
  it('validates the normalised text: Arabic digits pass, junk is refused', () => {
    const e = (minQty: string) => PRODUIT_FORM.validate!({ ...toDraft(null), name: 'Table', minQty }, null).minQty;
    expect(e('2,5')).toBeUndefined();
    expect(e('\u0662\u066b\u0665')).toBeUndefined();
    expect(e('\u0662\u060c\u0665')).toBeUndefined();
    expect(e('abc')).toBe('invalidNumber');
    expect(e('1,2345')).toBe('invalidNumber');
  });
});
