// Ali 2026-11-30 (live test, "Mon Atelier (répétition)", ~13 000 products): "when I register a quote the list of
// products does not appear", and the design review of the quote screens. The new quote: one empty starter line,
// "Ajouter un produit" a visible button, the product list drawn on top of the page (a popover placed on the field,
// so the lines table's sideways scroll box cannot clip it), an untouched empty line never blocks a save.
import { itemsSave, mePermissions, quotesCreate, unitsList, unitsSave } from '@erp/contract';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { createQueryClient } from '../../../api/query';
import { failure, fixture, fixtureTransport, type FixtureEntry } from '../../../api/transport';
import { SessionGate } from '../../../auth/SessionGate';
import { currentLanguage, i18n, setLanguage } from '../../../i18n';
import { appRoutes } from '../../../router';
import { ShellConfigProvider, type ViewRenderers } from '../../../shell/context';
import { FormView } from '../../../views/form/FormView';
import { ListView } from '../../../views/list/ListView';
import { chatterServer } from '../../chatter-fixtures';
import { DEMO_CUSTOMERS, quotesFixture, salesServer } from '../fixtures';
import { DEVIS_FORM, formatVatOptionLabel, isBlankLine, newQuoteLine, quoteFromPrefill } from '../devis.form';

const VIEWS: ViewRenderers = {
  list: (p) => <ListView {...p} />,
  form: (p) => (p.action.form && p.recordId ? <FormView def={p.action.form} recordId={p.recordId} /> : null),
};

function renderNew(extra: string[] = [], first: FixtureEntry[] = []) {
  const server = salesServer([]);
  const transport = fixtureTransport([fixture(mePermissions, ['sales.view', 'sales.manage', ...extra]), ...first, quotesFixture(), ...server.entries, ...chatterServer().entries], {
    'GET /v1/web/session': { status: 200, body: { state: 'signed_in', displayName: 'Samir' } },
  });
  const router = createMemoryRouter(appRoutes(), { initialEntries: ['/a/ventes/devis/new'] });
  render(
    <SessionGate transport={transport} queryClient={createQueryClient()}>
      <ShellConfigProvider views={VIEWS}>
        <RouterProvider router={router} />
      </ShellConfigProvider>
    </SessionGate>,
  );
  const calls = (name: string) => transport.calls.filter((c) => c.name === name);
  return { user: userEvent.setup(), calls };
}

const lineRows = () => screen.getAllByRole('row').filter((r) => r.classList.contains('o-lines__row'));

async function pickCustomer(user: ReturnType<typeof userEvent.setup>) {
  const client = await screen.findByRole('combobox', { name: 'Client' }, { timeout: 5000 });
  await user.type(client, 'Ourika');
  await user.click(await screen.findByRole('option', { name: 'Tapis Ourika' }));
}

beforeAll(async () => {
  await import('../screens');
});

afterEach(() => {
  vi.restoreAllMocks();
  // the popover stubs below are put on the prototype: taken off again
  delete (HTMLElement.prototype as Partial<HTMLElement>).showPopover;
  delete (HTMLElement.prototype as Partial<HTMLElement>).hidePopover;
});

describe('new quote: starter line and the add button (design review)', () => {
  it('opens with one empty product line, ready to type in', async () => {
    renderNew();
    expect(await screen.findByRole('heading', { level: 1, name: 'Nouveau devis' }, { timeout: 5000 })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: 'Lignes du devis' })).toBeInTheDocument();
    expect(lineRows()).toHaveLength(1);
    expect(screen.getByRole('combobox', { name: 'Produit 1' })).toHaveValue('');
    expect(screen.getByRole('textbox', { name: 'Quantité 1' })).toHaveValue('1');
  });

  it('can create the first unit and product inside the quote without losing its customer or manual price', async () => {
    const unitId = '00000000-0000-4000-8000-000000000111';
    const itemId = '00000000-0000-4000-8000-000000000222';
    const units: { id: string; code: string; icon: null }[] = [];
    const { user, calls } = renderNew(['catalog.edit'], [
      fixture(unitsList, () => units),
      fixture(unitsSave, () => { units.push({ id: unitId, code: 'kg', icon: null }); return { id: unitId }; }),
      fixture(itemsSave, { id: itemId }),
    ]);
    await pickCustomer(user);
    const price = screen.getByRole('textbox', { name: 'Prix unitaire 1' });
    await user.type(price, '46');
    const product = screen.getByRole('combobox', { name: 'Produit 1' });
    await user.type(product, 'Enduit');
    await user.click(await screen.findByRole('option', { name: 'Créer un produit' }));
    const dialog = within(await screen.findByRole('dialog'));
    expect(dialog.getByRole('textbox', { name: 'Nom' })).toHaveValue('Enduit');
    await user.type(await dialog.findByRole('textbox', { name: /Unité/ }), 'kg');
    await user.click(dialog.getByRole('button', { name: /^Enregistrer/ }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(calls(unitsSave.name)).toHaveLength(1);
    expect(calls(itemsSave.name)[0]?.input).toMatchObject({ name: 'Enduit', baseUnitId: unitId });
    expect(product).toHaveValue('Enduit');
    expect(screen.getByRole('combobox', { name: 'Client' })).toHaveValue('Tapis Ourika');
    expect((price as HTMLInputElement).value).toMatch(/^46(,00)?$/);
  });

  it('says who adds the unit and product when sales has no catalogue rights', async () => {
    const { user, calls } = renderNew();
    await user.type(await screen.findByRole('combobox', { name: 'Produit 1' }), 'Produit absent TEST');
    expect(await screen.findByText(/Demandez au responsable du catalogue ou au propriétaire d’ajouter le produit et son unité/)).toBeInTheDocument();
    expect(screen.queryByRole('option', { name: 'Créer un produit' })).toBeNull();
    expect(calls(unitsSave.name)).toHaveLength(0);
    expect(calls(itemsSave.name)).toHaveLength(0);
  });

  it('"Ajouter un produit" is a visible button (not a small link) and adds a line', async () => {
    const { user } = renderNew();
    await screen.findByRole('heading', { level: 1, name: 'Nouveau devis' }, { timeout: 5000 });
    const add = screen.getByRole('button', { name: 'Ajouter un produit' });
    expect(add).toHaveClass('o-btn');
    expect(add).not.toHaveClass('o-link');
    await user.click(add);
    expect(lineRows()).toHaveLength(2);
    expect(screen.getByRole('combobox', { name: 'Produit 2' })).toBeInTheDocument();
  });

  it('the untouched starter line alone: "Ajoutez au moins une ligne", nothing sent', async () => {
    const { user, calls } = renderNew();
    await pickCustomer(user);
    await user.click(screen.getByRole('button', { name: 'Enregistrer' }));
    expect(await screen.findByText('Ajoutez au moins une ligne')).toBeInTheDocument();
    expect(calls('quotes.create')).toHaveLength(0);
  });

  it('a filled starter line saves; an empty line added and left untouched is not sent', async () => {
    const { user, calls } = renderNew();
    await pickCustomer(user);
    await user.type(within(lineRows()[0]!).getByRole('textbox', { name: 'Description 1' }), 'Pose sur place');
    await user.type(within(lineRows()[0]!).getByRole('textbox', { name: 'Prix unitaire 1' }), '1 200');
    await user.click(screen.getByRole('button', { name: 'Ajouter un produit' }));
    expect(lineRows()).toHaveLength(2);
    await user.click(screen.getByRole('button', { name: 'Enregistrer' }));
    await waitFor(() => expect(calls('quotes.create')).toHaveLength(1));
    expect(calls('quotes.create')[0]!.input).toMatchObject({ customerId: DEMO_CUSTOMERS[3]!.id, lines: [{ description: 'Pose sur place', qty: 1, unitPriceCentimes: 120000, vatRateBp: 2000 }] });
    expect((calls('quotes.create')[0]!.input as { lines: unknown[] }).lines).toHaveLength(1);
  });

  it('pressing Enregistrer again after a failed answer sends the same event, a new quote another one', async () => {
    const { user, calls } = renderNew([], [failure(quotesCreate, 409, 'invalid_event')]);
    await pickCustomer(user);
    await user.type(within(lineRows()[0]!).getByRole('textbox', { name: 'Description 1' }), 'Pose sur place');
    await user.type(within(lineRows()[0]!).getByRole('textbox', { name: 'Prix unitaire 1' }), '1 200');
    await user.click(screen.getByRole('button', { name: 'Enregistrer' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Ce devis est peut-être déjà enregistré : regardez la liste des devis avant de recommencer.');
    await user.click(screen.getByRole('button', { name: 'Enregistrer' }));
    await waitFor(() => expect(calls('quotes.create')).toHaveLength(2));
    const events = calls('quotes.create').map((c) => (c.input as { clientEventId?: string }).clientEventId);
    expect(events[0]).toMatch(/^[0-9a-f-]{36}$/);
    expect(events[1]).toBe(events[0]);
    expect(DEVIS_FORM.toDraft(null).clientEventId).not.toBe(DEVIS_FORM.toDraft(null).clientEventId);
  });

  it('the starter line is only for a quote started blank: a pre-filled quote (won tender) gets none, its given lines kept', () => {
    const blank = DEVIS_FORM.toDraft(null);
    expect(blank.lines).toHaveLength(1);
    expect(isBlankLine(blank.lines[0]!)).toBe(true);
    const fromTender = quoteFromPrefill(blank, { customer: { id: DEMO_CUSTOMERS[0]!.id, name: DEMO_CUSTOMERS[0]!.name }, project: null });
    expect(fromTender.lines).toEqual([]);
    expect(fromTender.customer).toEqual({ value: DEMO_CUSTOMERS[0]!.id, label: DEMO_CUSTOMERS[0]!.name });
    const typed = { ...newQuoteLine(), description: 'Lot 1' };
    expect(quoteFromPrefill({ ...blank, lines: [typed] }, { customer: null, project: null }).lines).toEqual([typed]);
  });

  it('isBlankLine: only a line with nothing typed (quantity and VAT are defaults)', () => {
    const blank = newQuoteLine();
    expect(isBlankLine(blank)).toBe(true);
    expect(isBlankLine({ ...blank, description: 'x' })).toBe(false);
    expect(isBlankLine({ ...blank, price: '10' })).toBe(false);
    expect(isBlankLine({ ...blank, discount: '5' })).toBe(false);
    expect(isBlankLine({ ...blank, item: { value: 'i', label: 'Lampe' } })).toBe(false);
    // a saved line is never dropped
    expect(isBlankLine({ ...blank, quoteLineId: 'saved' })).toBe(false);
  });
});

describe('new quote: the product list is drawn on top of the page (Ali: "the list of products does not appear")', () => {
  it('the product list of a line opens as a popover placed under the field, so the lines table cannot clip it', async () => {
    const show = vi.fn(function (this: HTMLElement) {
      this.dataset.open = '';
    });
    const hide = vi.fn(function (this: HTMLElement) {
      delete this.dataset.open;
    });
    Object.assign(HTMLElement.prototype, { showPopover: show, hidePopover: hide });
    const { user } = renderNew();
    const product = await screen.findByRole('combobox', { name: 'Produit 1' });
    // the field's box in the window (jsdom draws nothing)
    vi.spyOn(product.parentElement!, 'getBoundingClientRect').mockReturnValue(DOMRect.fromRect({ x: 120, y: 300, width: 164, height: 32 }));
    await user.type(product, 'lampe');
    // hidden: jsdom's own sheet hides a [popover] not :popover-open, and the stub cannot open one (the browser test
    // web/e2e/ventes-devis-picker.spec.ts checks the list is the thing on top where the person taps)
    const option = await screen.findByRole('option', { name: 'Lampe en cuivre', hidden: true }, { timeout: 5000 });
    const list = option.closest('ul')!;
    expect(list).toHaveAttribute('popover', 'manual');
    expect(show).toHaveBeenCalled();
    expect(list.dataset.open).toBe('');
    // on the field's box: same start, right under it; at least 288 px wide (a narrow cell keeps names readable)
    expect(list.style.left).toBe('120px');
    expect(list.style.width).toBe('288px');
    expect(list.style.top).toBe('332px');
    await user.click(option);
    expect(product).toHaveValue('Lampe en cuivre');
    expect(hide).toHaveBeenCalled();
  });

  it('a click on the empty product field lists products at once, nothing typed (lead ruling 2026-11-30); one letter narrows', async () => {
    const { user, calls } = renderNew();
    const product = await screen.findByRole('combobox', { name: 'Produit 1' });
    await user.click(product);
    expect(await screen.findByRole('option', { name: 'Lampe en cuivre' }, { timeout: 5000 })).toBeInTheDocument();
    expect(screen.getAllByRole('option').length).toBeGreaterThan(1);
    expect(calls('items.pick')[0]!.input).toEqual({ text: '', limit: 20 });
    // one letter: asked and narrowed (here, the products with an "l")
    await user.type(product, 'l');
    await waitFor(() => expect(calls('items.pick').map((c) => (c.input as { text: string }).text)).toContain('l'));
    expect(await screen.findByRole('option', { name: 'Lampe en cuivre' }, { timeout: 5000 })).toBeInTheDocument();
    await user.click(screen.getByRole('option', { name: 'Lampe en cuivre' }));
    expect(product).toHaveValue('Lampe en cuivre');
  });

  it.each([
    { permissions: ['catalog.edit'], help: /ou avec son unité dans Ventes/ },
    { permissions: [], help: /Demandez au responsable du catalogue/ },
  ])('an empty search gives the next step for $permissions and keeps the draft', async ({ permissions, help }) => {
    const { user, calls } = renderNew(permissions);
    const product = await screen.findByRole('combobox', { name: 'Produit 1' });
    await user.type(product, 'introuvable');
    expect(await screen.findByText(help)).toBeInTheDocument();
    expect(product).toHaveValue('introuvable');
    expect(calls('quotes.create')).toHaveLength(0);
  });

  it('without popover support (older browser) the list stays under the field as before', async () => {
    const { user } = renderNew();
    const product = await screen.findByRole('combobox', { name: 'Produit 1' });
    await user.type(product, 'lampe');
    const option = await screen.findByRole('option', { name: 'Lampe en cuivre' }, { timeout: 5000 });
    expect(option.closest('ul')).not.toHaveAttribute('popover');
  });
});

describe('quote form Arabic VAT option labels (BUG-025) & new quote title/tab (BUG-031)', () => {
  it('translates Exonéré in Arabic and isolates LTR percentage tokens under RTL', async () => {
    const initial = currentLanguage();
    await setLanguage('ar');
    try {
      expect(formatVatOptionLabel({ rateBp: 0, label: 'Exonéré' })).toBe('معفى');
      expect(formatVatOptionLabel({ rateBp: 0, label: 'Exonéré (0 %)' })).toBe('معفى (\u20660 %\u2069)');
      expect(formatVatOptionLabel({ rateBp: 2000, label: 'TVA 20 %' })).toBe('ض.ق.م \u206620 %\u2069');
      expect(formatVatOptionLabel({ rateBp: 1000, label: 'ضريبة 10 %' })).toBe('ضريبة \u206610 %\u2069');
      expect(DEVIS_FORM.title(null)).toBe('عرض أثمان جديد');
      expect(i18n.t('devisForm.tabLines', { ns: 'ventes' })).toBe('سطور عرض الأثمان');
    } finally {
      await setLanguage(initial);
    }
    expect(formatVatOptionLabel({ rateBp: 0, label: 'Exonéré (0 %)' })).toBe('Exonéré (0 %)');
    expect(DEVIS_FORM.title(null)).toBe('Nouveau devis');
  });
});
