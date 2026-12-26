import { mePermissions, planStatus } from '@erp/contract';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { act } from 'react';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createQueryClient } from '../../../api/query';
import { fixture, fixtureTransport } from '../../../api/transport';
import { chatterServer } from '../../../apps/chatter-fixtures';
import { companyServer, demoPlan } from '../../../apps/fixtures';
import { draftFromSale } from '../../../apps/ventes/order-copy';
import { lineToFix } from '../../../apps/ventes/devis.form';
import { DEMO_CUSTOMERS, demoQuote, demoQuotes, quotesFixture, salesServer } from '../../../apps/ventes/fixtures';
import { SessionGate } from '../../../auth/SessionGate';
import '../../../i18n';
import { appRoutes } from '../../../router';
import { ShellConfigProvider, type ViewRenderers } from '../../../shell/context';
import { ListView } from '../../list/ListView';
import { FormView } from '../FormView';

const VIEWS: ViewRenderers = {
  list: (p) => <ListView {...p} />,
  form: (p) => (p.action.form && p.recordId ? <FormView def={p.action.form} recordId={p.recordId} /> : null),
};

function renderForm(path: string, seed = [demoQuote('draft')], routes = {}, permissions = ['sales.view', 'sales.manage'], access: 'full' | 'read_only' = 'full') {
  const server = salesServer(seed);
  const transport = fixtureTransport([fixture(planStatus, demoPlan({ access })), fixture(mePermissions, permissions), quotesFixture(), ...server.entries, ...chatterServer().entries, ...companyServer()], {
    'GET /v1/web/session': { status: 200, body: { state: 'signed_in', displayName: 'Samir' } },
    ...routes,
  });
  const router = createMemoryRouter(appRoutes(), { initialEntries: [path] });
  const user = userEvent.setup();
  render(
    <SessionGate transport={transport} queryClient={createQueryClient()}>
      <ShellConfigProvider views={VIEWS}>
        <RouterProvider router={router} />
      </ShellConfigProvider>
    </SessionGate>,
  );
  const calls = (name: string) => transport.calls.filter((c) => c.name === name);
  return { router, user, server, calls };
}

const QUOTE = demoQuote('draft');
const path = (id = QUOTE.id) => `/a/ventes/devis/${id}`;
const lineRows = () => screen.getAllByRole('row').filter((r) => r.classList.contains('o-lines__row'));

beforeEach(() => vi.restoreAllMocks());

describe('form: read and states', () => {
  it('read-only company: workflow buttons and Nouveau are greyed with the reason, Aperçu stays', async () => {
    renderForm(path(), [demoQuote('draft')], {}, ['sales.view', 'sales.manage'], 'read_only');
    expect(await screen.findByRole('button', { name: 'Confirmer' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Nouveau' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Aperçu' })).toBeEnabled();
    expect(screen.getByText("Lecture seule : impossible d'ajouter ou de modifier.")).toBeInTheDocument();
  });

  it('draft quote: title, statusbar on Devis, customer read-only once saved, lines and server totals', async () => {
    renderForm(path());
    expect(await screen.findByRole('heading', { level: 1, name: 'Devis' })).toBeInTheDocument();
    expect(screen.getByText('Devis', { selector: '.o-statusbar__step' })).toHaveAttribute('aria-current', 'step');
    // read-only: the customer of a saved quote is not an input
    expect(screen.queryByRole('combobox', { name: 'Client' })).toBeNull();
    expect(screen.getByText(DEMO_CUSTOMERS[0]!.name)).toBeInTheDocument();
    // V-03: the customer's address block and ICE under the name (from customers.list)
    // (each line of the block sits in its own <bdi>, so a Latin address reads in order in an Arabic page)
    const block = (await screen.findByText('12, rue des Artisans, Quartier Industriel')).closest('.o-field__hint')!;
    expect(block.textContent).toMatch(/^12, rue des Artisans, Quartier Industriel\s+Marrakech\s+ICE\s*:\s*001122334000055$/);
    // L6: opened by URL, without a list, there is no count to show: no record pager
    expect(screen.queryByText('1 / 1')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Suivant' })).toBeNull();
    expect(lineRows()).toHaveLength(2);
    const totals = screen.getByText('Total TTC', { selector: 'dt' }).closest('.o-totals__row')!;
    expect(totals.textContent?.replace(/\s/g, ' ')).toContain('17 040,00 DH');
    // the item name of a saved line comes from items.list
    await waitFor(() => expect(within(lineRows()[0]!).getByRole('combobox', { name: 'Produit 1' })).toHaveValue('Table en noyer'));
  });

  it.each([
    // The production actions include pro formas for live quotes. Terminal states remain read-only.
    ['sent', 'Envoyé', ['Envoyer par e-mail', 'Confirmer', 'Envoyer la facture pro forma', 'Aperçu']],
    // cancelled: read-only, no "Mettre en devis" (Fable task D)
    ['cancelled', 'Annulé', ['Aperçu']],
    // accepted: « Créer la facture » (the quote's order, flow gap #3)
    ['accepted', 'Commande client', ['Créer la facture', 'Envoyer la facture pro forma', 'Aperçu']],
    ['refused', 'Refusé', ['Aperçu']],
  ] as const)('%s quote: current step "%s", buttons %j, nothing editable', async (status, step, buttons) => {
    renderForm(path(), [demoQuote(status)]);
    expect(await screen.findByText(step, { selector: '.o-statusbar__step' })).toHaveAttribute('aria-current', 'step');
    const bar = document.querySelector('.o-statusbar__buttons')!;
    expect(within(bar as HTMLElement).getAllByRole('button').map((b) => b.textContent)).toEqual(buttons);
    expect(screen.queryByRole('button', { name: 'Ajouter un produit' })).toBeNull();
    expect(screen.queryAllByRole('textbox')).toHaveLength(0);
  });

  it('replica build: "Produits optionnels" only on a quote; a locked record shows the customer as a teal link', async () => {
    vi.stubEnv('VITE_REPLICA', '1');
    try {
      renderForm(path(), [demoQuote('cancelled')]);
      await screen.findByText('Annulé', { selector: '.o-statusbar__step' });
      expect(screen.getAllByRole('tab').map((x) => x.textContent)).toEqual(['Lignes du devis', 'Autres informations']);
      expect(screen.getByText(DEMO_CUSTOMERS[0]!.name)).toHaveClass('o-field__text--link');
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('a locked line does not print the product name a second time as its description', async () => {
    const quote = demoQuote('sent');
    const lines = quote.lines.map((l, i) => (i === 0 ? { ...l, description: 'Table en noyer' } : l));
    const { user } = renderForm(path(), [{ ...quote, lines }]);
    await user.click(await screen.findByRole('button', { name: 'Détails et historique' }));
    await waitFor(() => expect(lineRows()[0]).toHaveTextContent('Table en noyer'));
    expect(lineRows()[0]!.textContent!.split('Table en noyer')).toHaveLength(2);
  });

  it('a record address on a screen without a form says it does not exist, with a way back', async () => {
    renderForm('/a/inventaire/lots/00000000-0000-4000-8000-000000000000', [], {}, ['stock.view_movements']);
    expect(await screen.findByRole('link', { name: 'Retour à la liste' })).toHaveAttribute('href', '/a/inventaire/lots');
  });

  it('a quote that does not exist -> empty state', async () => {
    renderForm(path('00000000-0000-4000-8000-000000000999'));
    expect(await screen.findByRole('heading', { level: 1, name: 'Cet enregistrement n\'existe pas ou n\'est plus disponible.' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Retour à la liste' })).toHaveAttribute('href', '/a/ventes/devis');
    expect(screen.queryByRole('button', { name: 'Réessayer' })).toBeNull();
  });

  it('an address that holds no record id -> the same words, not "try again"', async () => {
    renderForm(path('abc'));
    expect(await screen.findByRole('heading', { level: 1, name: /n'existe pas/ })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Réessayer' })).toBeNull();
  });
});

describe('form: editing', () => {
  it('editing a line shows the dirty indicator; amounts of edited lines wait for the server; save sends quotes.update', async () => {
    const { user, calls } = renderForm(path());
    await screen.findByRole('heading', { level: 1, name: 'Devis' });
    const save = screen.getByRole('button', { name: 'Enregistrer' });
    expect(save).toBeDisabled();
    const qty = within(lineRows()[0]!).getByRole('textbox', { name: 'Quantité 1' });
    await user.clear(qty);
    await user.type(qty, '3');
    expect(save).toBeEnabled();
    // W3-E GA-13: the edited line shows its amount live (3 x 4 500 = 13 500 HT) before the save
    expect(within(lineRows()[0]!).getByText(/13\s500,00/)).toBeInTheDocument();
    await user.click(save);
    await waitFor(() => expect(calls('quotes.update')).toHaveLength(1));
    expect(calls('quotes.update')[0]!.input).toMatchObject({ quoteId: QUOTE.id, lines: [{ qty: 3, unitPriceCentimes: 450000, vatRateBp: 2000 }, { qty: 8 }] });
    expect(await screen.findByText('Enregistré')).toBeInTheDocument();
    // after the save the totals are the server's again (3 x 4 500 + 8 x 650 = 18 700 HT)
    await waitFor(() => expect(screen.getByText('Total HT', { selector: 'dt' }).closest('.o-totals__row')!.textContent?.replace(/\s/g, ' ')).toContain('18 700,00 DH'));
    expect(save).toBeDisabled();
  });

  it('Expiration typed as 20/12/2026 is sent to the API as ISO 2026-12-20', async () => {
    const { user, calls } = renderForm(path());
    await screen.findByRole('heading', { level: 1, name: 'Devis' });
    const exp = screen.getByRole('textbox', { name: 'Expiration' });
    expect(exp).toHaveValue('16/12/2026');
    await user.clear(exp);
    await user.type(exp, '20/12/2026');
    await user.tab();
    await user.click(screen.getByRole('button', { name: 'Enregistrer' }));
    await waitFor(() => expect(calls('quotes.update')).toHaveLength(1));
    expect(calls('quotes.update')[0]!.input).toMatchObject({ validUntil: '2026-12-20' });
    expect(calls('quotes.update')[0]!.input).not.toHaveProperty('lines');
  });

  // 2026-12-22: 31/11/2026 was saved as the date that stood in the box before, without a word.
  it('a mistyped date holds Enregistrer back, with the cursor in the box; corrected, that date is sent', async () => {
    const { user, calls } = renderForm(path());
    await screen.findByRole('heading', { level: 1, name: 'Devis' });
    const exp = screen.getByRole('textbox', { name: 'Expiration' });
    await user.clear(exp);
    await user.type(exp, '20/12/2026');
    await user.tab();
    await user.clear(exp);
    await user.type(exp, '31/11/2026');
    await user.click(screen.getByRole('button', { name: 'Enregistrer' }));
    expect(exp).toHaveFocus();
    expect(exp).toHaveValue('31/11/2026');
    expect(screen.getByText('Date invalide (jj/mm/aaaa)')).toBeInTheDocument();
    expect(calls('quotes.update')).toHaveLength(0);
    await user.clear(exp);
    await user.type(exp, '30/11/2026');
    await user.click(screen.getByRole('button', { name: 'Enregistrer' }));
    await waitFor(() => expect(calls('quotes.update')).toHaveLength(1));
    expect(calls('quotes.update')[0]!.input).toMatchObject({ validUntil: '2026-11-30' });
  });

  it('a mistyped date holds the other buttons back too, even with nothing else changed (Confirmer)', async () => {
    const { user, calls } = renderForm(path());
    await screen.findByRole('heading', { level: 1, name: 'Devis' });
    const exp = screen.getByRole('textbox', { name: 'Expiration' });
    await user.clear(exp);
    await user.type(exp, '31/11/2026');
    await user.click(screen.getByRole('button', { name: 'Confirmer' }));
    expect(exp).toHaveFocus();
    expect(exp).toHaveValue('31/11/2026');
    expect(calls('quotes.confirm')).toHaveLength(0);
    expect(calls('quotes.update')).toHaveLength(0);
  });

  it.each(['-1', '0'])('rejects quote quantity %s before sending the lines', async (value) => {
    const { user, calls } = renderForm(path());
    const qty = await screen.findByRole('textbox', { name: 'Quantité 1' });
    await user.clear(qty);
    await user.type(qty, value);
    await user.click(screen.getByRole('button', { name: 'Enregistrer' }));
    const alerts = await screen.findAllByRole('alert');
    expect(alerts.some((a) => a.textContent?.includes('La quantité doit être supérieure à zéro'))).toBe(true);
    expect(calls('quotes.update')).toHaveLength(0);
  });

  // Live test 2026-12-14: a negative quantity made the totals vanish and its message sat under the table, cut off by
  // the sideways scroll. The message is now under the quantity itself and the totals area stays, « à corriger ».
  it('negative quantity: the message under the quantity field, the totals stay and say « à corriger »; fixed -> amounts again', async () => {
    const { user, calls } = renderForm(path());
    const qty = await screen.findByRole('textbox', { name: 'Quantité 1' });
    await user.clear(qty);
    await user.type(qty, '-3');
    expect(qty).toHaveAttribute('aria-invalid', 'true');
    const cell = qty.closest('td')!;
    expect(within(cell).getByRole('alert')).toHaveTextContent('La quantité doit être supérieure à zéro.');
    expect(qty).toHaveAttribute('aria-describedby', within(cell).getByRole('alert').id);
    const toFix = screen.getAllByText('à corriger');
    expect(toFix).toHaveLength(3);
    for (const dd of toFix) expect(dd.closest('.o-totals__row')).toHaveAttribute('data-pending');
    // fixed: the amounts come back, the mark goes
    await user.clear(qty);
    await user.type(qty, '3');
    expect(screen.queryByText('à corriger')).toBeNull();
    expect(within(cell).queryByRole('alert')).toBeNull();
    expect(document.querySelectorAll('.o-totals__row').length).toBeGreaterThan(0);
    expect(calls('quotes.update')).toHaveLength(0);
  });

  it('after Enregistrer with a negative quantity, the lines message sits at the start of the lines box (sticky, never scrolled away)', async () => {
    const { user } = renderForm(path());
    const qty = await screen.findByRole('textbox', { name: 'Quantité 1' });
    await user.clear(qty);
    await user.type(qty, '-1');
    await user.click(screen.getByRole('button', { name: 'Enregistrer' }));
    // the cell says it under the field; the lines say it once more after Enregistrer
    const msgs = await screen.findAllByText('La quantité doit être supérieure à zéro.');
    expect(msgs.some((m) => m.closest('td[data-col="qty"]') !== null)).toBe(true);
    // form.css: .o-lines > .o-field__error is sticky at the inline start of the scrolling lines box
    expect(msgs.some((m) => m.matches('.o-lines > .o-field__error'))).toBe(true);
  });

  it('lineToFix: zero / negative / unreadable quantity or a negative price; empty and saved lines are fine', () => {
    const l = (qty: string, price = '10,00', saved: { ht: number } | null = null) => ({ qty, price, saved });
    expect(lineToFix(l('-3'))).toBe(true);
    expect(lineToFix(l('0'))).toBe(true);
    expect(lineToFix(l('abc'))).toBe(true);
    expect(lineToFix(l('2', '-5,00'))).toBe(true);
    expect(lineToFix(l('2'))).toBe(false);
    expect(lineToFix(l('', ''))).toBe(false);
    expect(lineToFix(l('-3', '10,00', { ht: 100 }))).toBe(false);
  });

  it('invalid amount and empty lines are refused before sending', async () => {
    const { user, calls } = renderForm(path());
    await screen.findByRole('heading', { level: 1, name: 'Devis' });
    const price = within(lineRows()[1]!).getByRole('textbox', { name: 'Prix unitaire 2' });
    await user.clear(price);
    await user.type(price, '12,345');
    await user.click(screen.getByRole('button', { name: 'Enregistrer' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Montant invalide');
    expect(calls('quotes.update')).toHaveLength(0);
    // delete both lines -> "add at least one line"
    await user.click(screen.getByRole('button', { name: 'Supprimer la ligne 2' }));
    await user.click(screen.getByRole('button', { name: 'Supprimer la ligne 1' }));
    await user.click(screen.getByRole('button', { name: 'Enregistrer' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Ajoutez au moins une ligne');
  });

  it('a refused save puts the cursor on the first invalid field (FW4, MOS-UI-003)', async () => {
    const { user } = renderForm('/a/ventes/devis/new', []);
    await screen.findByRole('heading', { level: 1, name: 'Nouveau devis' });
    await user.click(screen.getByRole('button', { name: 'Enregistrer' }));
    const client = await screen.findByRole('combobox', { name: 'Client' });
    expect(client).toHaveAttribute('aria-invalid', 'true');
    await waitFor(() => expect(client).toHaveFocus());
    expect(client.getAttribute('aria-describedby')).toMatch(/-error/);
  });

  it('discard (↺) puts the saved values back', async () => {
    const { user } = renderForm(path());
    await screen.findByRole('heading', { level: 1, name: 'Devis' });
    const qty = within(lineRows()[0]!).getByRole('textbox', { name: 'Quantité 1' });
    await user.clear(qty);
    await user.type(qty, '7');
    await user.click(screen.getByRole('button', { name: 'Annuler les modifications' }));
    expect(within(lineRows()[0]!).getByRole('textbox', { name: 'Quantité 1' })).toHaveValue('2');
  });

  it('discard also puts the saved date back in the place of a mistyped date', async () => {
    const { user } = renderForm(path());
    await screen.findByRole('heading', { level: 1, name: 'Devis' });
    const exp = () => screen.getByRole('textbox', { name: 'Expiration' });
    await user.clear(exp());
    await user.type(exp(), '20/12/2026');
    await user.tab();
    await user.clear(exp());
    await user.type(exp(), '31/11/2026');
    await user.click(screen.getByRole('button', { name: 'Annuler les modifications' }));
    expect(exp()).toHaveValue('16/12/2026');
    expect(screen.queryByText('Date invalide (jj/mm/aaaa)')).toBeNull();
  });

  it('new quote: Client is required; pick one by typing; add a line; save creates and opens the record', async () => {
    const { user, calls, router } = renderForm('/a/ventes/devis/new', []);
    expect(await screen.findByRole('heading', { level: 1, name: 'Nouveau devis' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Enregistrer' }));
    expect(await screen.findByText('Ce champ est obligatoire.')).toBeInTheDocument();
    const client = screen.getByRole('combobox', { name: 'Client' });
    expect(client).toHaveAttribute('aria-invalid', 'true');
    await user.type(client, 'Ourika');
    await user.keyboard('{ArrowDown}');
    expect(await screen.findByRole('option', { name: 'Tapis Ourika' })).toBeInTheDocument();
    await user.keyboard('{Enter}');
    expect(client).toHaveValue('Tapis Ourika');
    await user.click(screen.getByRole('button', { name: 'Ajouter un produit' }));
    await user.type(within(lineRows()[0]!).getByRole('textbox', { name: 'Description 1' }), 'Pose sur place');
    await user.type(within(lineRows()[0]!).getByRole('textbox', { name: 'Prix unitaire 1' }), '1 200');
    await user.click(screen.getByRole('button', { name: 'Enregistrer' }));
    await waitFor(() => expect(calls('quotes.create')).toHaveLength(1));
    expect(calls('quotes.create')[0]!.input).toMatchObject({ customerId: DEMO_CUSTOMERS[3]!.id, lines: [{ description: 'Pose sur place', qty: 1, unitPriceCentimes: 120000, vatRateBp: 2000 }] });
    await waitFor(() => expect(router.state.location.pathname).toMatch(/^\/a\/ventes\/devis\/0{8}-/));
    // the /new heading can still be mounted for one render after the navigation: wait for a stable one
    await waitFor(() => expect(screen.getByRole('heading', { level: 1, name: 'Devis' })).toBeInTheDocument());
  });
});

describe('form: leaving with unsaved changes', () => {
  it('asks; "Rester" keeps the page and the change; "Ignorer" leaves', async () => {
    const { user, router } = renderForm(path());
    await screen.findByRole('heading', { level: 1, name: 'Devis' });
    const qty = within(lineRows()[0]!).getByRole('textbox', { name: 'Quantité 1' });
    await user.clear(qty);
    await user.type(qty, '5');
    await user.click(screen.getByRole('link', { name: 'Devis et commandes' }));
    const dialog = await screen.findByRole('dialog', { name: 'Modifications non enregistrées' });
    await user.click(within(dialog).getByRole('button', { name: 'Rester sur la page' }));
    expect(router.state.location.pathname).toBe(path());
    expect(within(lineRows()[0]!).getByRole('textbox', { name: 'Quantité 1' })).toHaveValue('5');
    await user.click(screen.getByRole('link', { name: 'Devis et commandes' }));
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Ne pas enregistrer' }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/a/ventes/devis'));
  });

  it('"Enregistrer" saves then leaves', async () => {
    const { user, router, calls } = renderForm(path());
    await screen.findByRole('heading', { level: 1, name: 'Devis' });
    const qty = within(lineRows()[0]!).getByRole('textbox', { name: 'Quantité 1' });
    await user.clear(qty);
    await user.type(qty, '4');
    await act(() => router.navigate('/'));
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Enregistrer' }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/'));
    expect(calls('quotes.update')).toHaveLength(1);
  });

  it('"Enregistrer" on a new record saves it once, then goes where the user was going', async () => {
    const { user, router, calls } = renderForm('/a/ventes/devis/new', []);
    await user.type(await screen.findByRole('combobox', { name: 'Client' }), 'Ourika');
    await user.click(await screen.findByRole('option', { name: 'Tapis Ourika' }));
    await user.click(screen.getByRole('button', { name: 'Ajouter un produit' }));
    await user.type(within(lineRows()[0]!).getByRole('textbox', { name: 'Description 1' }), 'Pose sur place');
    await user.type(within(lineRows()[0]!).getByRole('textbox', { name: 'Prix unitaire 1' }), '1 200');
    await act(() => router.navigate('/'));
    await user.click(within(await screen.findByRole('dialog')).getAllByRole('button').find((b) => /^(Enregistrer|Créer)/.test(b.textContent!))!);
    await waitFor(() => expect(calls('quotes.create')).toHaveLength(1));
    await waitFor(() => expect(router.state.location.pathname).toBe('/'));
  });

  it.each(['Enregistrer', 'Ne pas enregistrer'])('"%s" pressed twice at once answers once and leaves', async (name) => {
    const { user, router, calls } = renderForm(path());
    await screen.findByRole('heading', { level: 1, name: 'Devis' });
    const qty = within(lineRows()[0]!).getByRole('textbox', { name: 'Quantité 1' });
    await user.clear(qty);
    await user.type(qty, '4');
    await act(() => router.navigate('/'));
    const button = within(await screen.findByRole('dialog')).getByRole('button', { name });
    act(() => {
      button.click();
      button.click();
    });
    await waitFor(() => expect(router.state.location.pathname).toBe('/'));
    expect(calls('quotes.update')).toHaveLength(name === 'Enregistrer' ? 1 : 0);
  });

  it('"Enregistrer" with a mistyped date stays on the page, the text still there, and saves nothing', async () => {
    const { user, router, calls } = renderForm(path());
    await screen.findByRole('heading', { level: 1, name: 'Devis' });
    const exp = screen.getByRole('textbox', { name: 'Expiration' });
    await user.clear(exp);
    await user.type(exp, '20/12/2026');
    await user.tab();
    await user.clear(exp);
    await user.type(exp, '31/11/2026');
    await act(() => router.navigate('/'));
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Enregistrer' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(router.state.location.pathname).toBe(path());
    expect(screen.getByRole('textbox', { name: 'Expiration' })).toHaveValue('31/11/2026');
    expect(screen.getByText('Date invalide (jj/mm/aaaa)')).toBeInTheDocument();
    expect(calls('quotes.update')).toHaveLength(0);
  });

  it('no question when nothing changed', async () => {
    const { user, router } = renderForm(path());
    await screen.findByRole('heading', { level: 1, name: 'Devis' });
    await user.click(screen.getByRole('link', { name: 'Devis et commandes' }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/a/ventes/devis'));
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('A2: beforeunload guard prevents reload only while dirty', async () => {
    const { user } = renderForm(path());
    await screen.findByRole('heading', { level: 1, name: 'Devis' });
    const fire = () => {
      const ev = new Event('beforeunload', { cancelable: true }) as BeforeUnloadEvent;
      window.dispatchEvent(ev);
      return ev;
    };
    expect(fire().defaultPrevented).toBe(false);
    const qty = within(lineRows()[0]!).getByRole('textbox', { name: 'Quantité 1' });
    await user.clear(qty);
    await user.type(qty, '5');
    const dirtyEv = fire();
    expect(dirtyEv.defaultPrevented).toBe(true);
    await user.click(screen.getByRole('button', { name: /Annuler/i }));
    await waitFor(() => expect(within(lineRows()[0]!).getByRole('textbox', { name: 'Quantité 1' })).not.toHaveValue('5'));
    expect(fire().defaultPrevented).toBe(false);
  });
});

describe('form: actions', () => {
  it('draft -> gear "Marquer le devis comme Envoyé" (quotes.send): numbered by the server, step moves', async () => {
    const { user, calls } = renderForm(path());
    await screen.findByRole('heading', { level: 1, name: 'Devis' });
    // not in the button row any more (V-03-devis), in the gear menu (V-03-gear)
    expect(screen.queryByRole('button', { name: /Marquer/ })).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Actions' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Marquer le devis comme Envoyé' }));
    await waitFor(() => expect(calls('quotes.send')).toHaveLength(1));
    expect(await screen.findByRole('heading', { level: 1, name: 'DV-2026-1001' })).toBeInTheDocument();
    expect(screen.getByText('Envoyé', { selector: '.o-statusbar__step' })).toHaveAttribute('aria-current', 'step');
  });

  it('replica build: the draft row is as catalogued (stubs inert)', async () => {
    vi.stubEnv('VITE_REPLICA', '1');
    try {
      const { user, calls } = renderForm(path());
      await screen.findByRole('heading', { level: 1, name: 'Devis' });
      const bar = document.querySelector('.o-statusbar__buttons') as HTMLElement;
      expect(within(bar).getAllByRole('button').map((b) => b.textContent)).toEqual(['Envoyer par e-mail', 'Envoyer la facture pro forma', 'Confirmer', 'Aperçu', 'Annuler']);
      // flow gap #2: « Envoyer par e-mail » is live on a quote: it opens the real send dialog (the inert composer
      // preview stays on the order form, preview.test.tsx); nothing is sent or marked without the click on Envoyer
      await user.click(within(bar).getByRole('button', { name: 'Envoyer par e-mail' }));
      const dialog = await screen.findByRole('dialog', { name: 'Envoyer le devis par e-mail' });
      expect(screen.queryByRole('dialog', { name: 'Mosaid' })).toBeNull();
      await user.keyboard('{Escape}');
      expect(dialog).not.toBeInTheDocument();
      expect(screen.queryByRole('dialog')).toBeNull();
      expect(calls('quotes.send')).toHaveLength(0);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  describe('Confirmer (quotes.confirm) and Annuler (quotes.cancel)', () => {
    it('draft -> Confirmer: one quotes.confirm call (no send + accept), numbered, Bon de commande', async () => {
      const { user, calls } = renderForm(path());
      await screen.findByRole('heading', { level: 1, name: 'Devis' });
      const bar = document.querySelector('.o-statusbar__buttons') as HTMLElement;
      expect(within(bar).getAllByRole('button').map((b) => b.textContent)).toEqual(['Envoyer par e-mail', 'Envoyer la facture pro forma', 'Confirmer', 'Aperçu']);
      await user.click(within(bar).getByRole('button', { name: 'Confirmer' }));
      await waitFor(() => expect(calls('quotes.confirm')).toHaveLength(1));
      expect(await screen.findByText('Commande client', { selector: '.o-statusbar__step' })).toHaveAttribute('aria-current', 'step');
      expect(await screen.findByRole('heading', { level: 1, name: 'DV-2026-1001' })).toBeInTheDocument();
      expect([...calls('quotes.send'), ...calls('quotes.accept')]).toHaveLength(0);
    });

    it('Confirmer answered 409 already_decided: the quote is reloaded and shown as it now is, no error', async () => {
      const { user, server } = renderForm(path());
      await screen.findByRole('heading', { level: 1, name: 'Devis' });
      server.quotes.set(QUOTE.id, demoQuote('accepted')); // confirmed elsewhere meanwhile
      await user.click(screen.getByRole('button', { name: 'Confirmer' }));
      expect(await screen.findByText('Commande client', { selector: '.o-statusbar__step' })).toHaveAttribute('aria-current', 'step');
      expect(screen.queryByRole('alert')).toBeNull();
    });

    it('sent -> Annuler asks in a dialog, then quotes.cancel', async () => {
      const { user, calls, server } = renderForm(path(), [demoQuote('sent')]);
      await screen.findByRole('heading', { level: 1, name: 'DV-2026-1042' });
      await user.click(screen.getByRole('button', { name: 'Actions' }));
      await user.click(screen.getByRole('menuitem', { name: 'Annuler' }));
      const dialog = await screen.findByRole('dialog', { name: 'Annuler le devis' });
      expect(calls('quotes.cancel')).toHaveLength(0);
      await user.click(within(dialog).getByRole('button', { name: 'Annuler le devis' }));
      await waitFor(() => expect(calls('quotes.cancel')).toHaveLength(1));
      expect(server.cancelled.has(QUOTE.id)).toBe(true);
      expect(calls('quotes.refuse')).toHaveLength(0);
      expect(await screen.findByText('Annulé', { selector: '.o-statusbar__step' })).toHaveAttribute('aria-current', 'step');
    });
  });

  it('sent -> Confirmer (quotes.confirm) -> Bon de commande', async () => {
    const { user } = renderForm(path(), [demoQuote('sent')]);
    await screen.findByRole('heading', { level: 1, name: 'DV-2026-1042' });
    await user.click(screen.getByRole('button', { name: 'Confirmer' }));
    expect(await screen.findByText('Commande client', { selector: '.o-statusbar__step' })).toHaveAttribute('aria-current', 'step');
  });

  // V9: the PDF moved from Aperçu (now the preview page) to the gear's Imprimer, as in the reference
  describe('Imprimer (server PDF, gear) and popup blockers (W10c-7)', () => {
    const print = async (user: ReturnType<typeof userEvent.setup>) => {
      await user.click(screen.getByRole('button', { name: 'Actions' }));
      await user.click(screen.getByRole('menuitem', { name: 'Imprimer' }));
    };
    const fileId = '00000000-0000-4000-8000-00000000f11e';
    const pdfRoute = (status = 200) => ({ [`POST /v1/documents/quote/${QUOTE.id}/pdf`]: status === 200 ? { status, body: { fileId, bytes: 1200 } } : { status, body: { code: 'internal' } } });

    it('opens the tab inside the click, before the PDF request, then gives it the file address', async () => {
      const tab = { opener: {} as unknown, location: { href: '' }, close: vi.fn() };
      const pdfPost = `POST /v1/documents/quote/${QUOTE.id}/pdf`;
      let postsWhenOpened = -1;
      const { user, calls } = renderForm(path(), [demoQuote('sent')], pdfRoute());
      const open = vi.spyOn(window, 'open').mockImplementation(() => {
        postsWhenOpened = calls(pdfPost).length;
        return tab as unknown as Window;
      });
      await screen.findByRole('heading', { level: 1, name: 'DV-2026-1042' });
      await print(user);
      expect(open).toHaveBeenCalledTimes(1);
      expect(open).toHaveBeenCalledWith('', '_blank');
      // the tab existed before the request left: nothing for a popup blocker to eat
      expect(postsWhenOpened).toBe(0);
      await waitFor(() => expect(tab.location.href).toBe(`/v1/files/${fileId}`));
      expect(calls(pdfPost)).toHaveLength(1);
      expect(tab.opener).toBeNull();
      expect(tab.close).not.toHaveBeenCalled();
    });

    it('the request fails: the empty tab is closed and the error shown', async () => {
      const tab = { opener: null, location: { href: '' }, close: vi.fn() };
      vi.spyOn(window, 'open').mockImplementation(() => tab as unknown as Window);
      const { user } = renderForm(path(), [demoQuote('sent')], pdfRoute(500));
      await screen.findByRole('heading', { level: 1, name: 'DV-2026-1042' });
      await print(user);
      await waitFor(() => expect(tab.close).toHaveBeenCalled());
      expect(await screen.findByRole('alert')).toBeInTheDocument();
      expect(tab.location.href).toBe('');
    });

    it('a blocked tab (null) still opens the file once the answer is there', async () => {
      const open = vi.spyOn(window, 'open').mockImplementation(() => null);
      const { user } = renderForm(path(), [demoQuote('sent')], pdfRoute());
      await screen.findByRole('heading', { level: 1, name: 'DV-2026-1042' });
      await print(user);
      await waitFor(() => expect(open).toHaveBeenLastCalledWith(`/v1/files/${fileId}`, '_blank', 'noopener'));
    });
  });

  it('any other failure of an action is shown (not reloaded away)', async () => {
    const { user, server, calls } = renderForm(path(), [demoQuote('sent')]);
    await screen.findByRole('heading', { level: 1, name: 'DV-2026-1042' });
    server.quotes.delete(QUOTE.id); // gone meanwhile: quotes.confirm answers 404
    await user.click(screen.getByRole('button', { name: 'Confirmer' }));
    await waitFor(() => expect(calls('quotes.confirm')).toHaveLength(1));
    expect(await screen.findByRole('alert')).toBeInTheDocument();
  });
});

describe('form: record pager and keyboard', () => {
  it('a row opened from the list has "N / M" and next goes to the next row', async () => {
    const seed = demoQuotes().map(({ activityState: _list, ...r }) => ({ ...r, pricesIncludeVat: false, projectId: null, orderId: null, orderDisplayNumber: null, cancelledAt: null, lines: [] }));
    const { user, router } = renderForm('/a/ventes/devis', seed);
    await screen.findByText('1-80 / 95');
    const rows = screen.getAllByRole('row').filter((r) => r.classList.contains('o-list__row'));
    await user.click(rows[0]!);
    expect(await screen.findByText('1 / 80')).toBeInTheDocument();
    const first = router.state.location.pathname;
    await user.click(screen.getByRole('button', { name: 'Suivant' }));
    await waitFor(() => expect(router.state.location.pathname).not.toBe(first));
    expect(screen.getByText('2 / 80')).toBeInTheDocument();
  });

  it('many2one: Esc closes the list without choosing', async () => {
    const { user } = renderForm('/a/ventes/devis/new', []);
    const client = await screen.findByRole('combobox', { name: 'Client' });
    await user.type(client, 'Safi');
    expect(await screen.findByRole('listbox')).toBeInTheDocument();
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('listbox')).toBeNull();
    expect(client).toHaveValue('');
  });
});

describe('form: "Marquer comme refusé" (W10c-6) and permissions', () => {
  const gearItems = async (user: ReturnType<typeof userEvent.setup>) => {
    await user.click(screen.getByRole('button', { name: 'Actions' }));
    return screen.getAllByRole('menuitem').map((m) => m.textContent);
  };

  it('sent quote: gear "Marquer comme refusé" -> quotes.refuse, step Refusé, no Confirmer, no order', async () => {
    const { user, calls, server } = renderForm(path(), [demoQuote('sent')]);
    await screen.findByRole('heading', { level: 1, name: 'DV-2026-1042' });
    expect(await gearItems(user)).toContain('Marquer comme refusé');
    await user.click(screen.getByRole('menuitem', { name: 'Marquer comme refusé' }));
    await waitFor(() => expect(calls('quotes.refuse')).toHaveLength(1));
    expect(await screen.findByText('Refusé', { selector: '.o-statusbar__step' })).toHaveAttribute('aria-current', 'step');
    expect(screen.queryByRole('button', { name: 'Confirmer' })).toBeNull();
    expect([...calls('quotes.confirm'), ...calls('quotes.accept'), ...calls('quotes.cancel')]).toHaveLength(0);
    expect(server.quotes.get(QUOTE.id)?.orderId).toBeNull();
  });

  it('draft quote: no "Marquer comme refusé" (sent quotes only)', async () => {
    const { user } = renderForm(path());
    await screen.findByRole('heading', { level: 1, name: 'Devis' });
    const items = await gearItems(user);
    expect(items).toContain('Marquer le devis comme Envoyé');
    expect(items).not.toContain('Marquer comme refusé');
  });

  it('copies only quoted lines with their own units and discounts and never changes the VAT basis', () => {
    const source = { ...QUOTE, projectId: QUOTE.id, lines: [{ ...QUOTE.lines[0]!, qty: '2.125', quoteLineId: QUOTE.id,
      priceRuleId: QUOTE.id, listPriceCentimes: 4000, discountBp: 500, unitPriceCentimes: 3800 }] };
    expect(draftFromSale(source, true, 'event')).toBeNull();
    expect(draftFromSale({ ...source, pricesIncludeVat: true }, true, 'event')?.expectedPricesIncludeVat).toBe(true);
    expect(draftFromSale(source, false, 'event')).toEqual({
      customerId: QUOTE.customerId, clientEventId: 'event', projectId: null, validUntil: null, expectedPricesIncludeVat: false,
      lines: [{ itemId: source.lines[0]!.itemId, unitId: source.lines[0]!.unitId, description: 'Table en noyer',
        qty: 2.125, vatRateBp: 2000, listPriceCentimes: 4000, discountBp: 500, unitPriceCentimes: 3800, priceSource: 'manual' }],
    });
  });

  it('shares only the internal quote path and opens a separate draft after confirmation', async () => {
    const { user, server, calls, router } = renderForm(path() + '?lang=fr#lines', [demoQuote('sent')]);
    await screen.findByRole('heading', { level: 1, name: 'DV-2026-1042' });
    expect(await gearItems(user)).not.toContain('Supprimer');
    await user.click(screen.getByRole('menuitem', { name: 'Partager' }));
    expect(await screen.findByLabelText('Lien interne')).toHaveValue(window.location.origin + path());
    await user.keyboard('{Escape}');
    await gearItems(user);
    await user.click(screen.getByRole('menuitem', { name: 'Dupliquer' }));
    expect(calls('quotes.create')).toHaveLength(0);
    await user.click(await screen.findByRole('button', { name: 'Nouveau devis' }));
    await waitFor(() => expect(router.state.location.pathname).not.toBe(path()));
    const copy = server.quotes.get(router.state.location.pathname.split('/').at(-1)!);
    expect(copy).toMatchObject({ status: 'draft', customerId: QUOTE.customerId, number: null, ttcCentimes: QUOTE.ttcCentimes });
    expect(calls('quotes.create')).toHaveLength(1);
    expect(server.quotes.get(QUOTE.id)?.status).toBe('sent');
  });

  it('removing a draft needs explicit confirmation and leaves it in cancelled quotes', async () => {
    const { user, server, calls } = renderForm(path());
    await screen.findByRole('heading', { level: 1, name: 'Devis' });
    for (const confirm of [false, true]) {
      await gearItems(user);
      await user.click(screen.getByRole('menuitem', { name: 'Supprimer' }));
      const dialog = await screen.findByRole('dialog', { name: 'Supprimer le brouillon ?' });
      expect(dialog).toHaveTextContent(QUOTE.customerName);
      expect(calls('quotes.cancel')).toHaveLength(0);
      await user.click(within(dialog).getByRole('button', { name: confirm ? 'Supprimer' : 'Retour' }));
    }
    await waitFor(() => expect(server.quotes.get(QUOTE.id)?.status).toBe('cancelled'));
    expect(calls('quotes.cancel').map(c => c.input)).toEqual([{ quoteId: QUOTE.id, draftOnly: true }]);
    await screen.findByText('Annulé', { selector: '.o-statusbar__step' });
    expect(await gearItems(user)).not.toContain('Supprimer');
  });

  it('does not copy or remove a quote while its unsaved lines differ', async () => {
    const { user } = renderForm(path());
    const qty = await screen.findByRole('textbox', { name: 'Quantité 1' });
    await user.clear(qty);
    await user.type(qty, '9');
    await gearItems(user);
    for (const name of ['Dupliquer', 'Supprimer']) expect(screen.getByRole('menuitem', { name })).toBeDisabled();
  });

  it('without sales.manage: no Confirmer, no Annuler, no refuse or send in the gear', async () => {
    renderForm(path(), [demoQuote('sent')], {}, ['sales.view']);
    await screen.findByRole('heading', { level: 1, name: 'DV-2026-1042' });
    const bar = document.querySelector('.o-statusbar__buttons') as HTMLElement;
    expect(within(bar).getAllByRole('button').map((b) => b.textContent)).toEqual(['Aperçu']);
    // the gear keeps Imprimer only (a PDF needs sales.view, nothing more)
    expect(await gearItems(userEvent.setup())).toEqual(['Imprimer']);
  });

  it('409 already_decided on a quote that became an order: reloaded in its Bon de commande state, with a line saying so', async () => {
    const { user, server, calls } = renderForm(path(), [demoQuote('sent')]);
    await screen.findByRole('heading', { level: 1, name: 'DV-2026-1042' });
    server.quotes.set(QUOTE.id, demoQuote('accepted')); // confirmed elsewhere meanwhile
    await user.click(screen.getByRole('button', { name: 'Confirmer' }));
    expect(await screen.findByText('Commande client', { selector: '.o-statusbar__step' })).toHaveAttribute('aria-current', 'step');
    expect(await screen.findByText('Ce devis a déjà été confirmé : commande client BC-2026-0087.')).toBeInTheDocument();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(calls('quotes.get').length).toBeGreaterThanOrEqual(2);
  });
});

describe('form: many2one as the reference (W10c-7)', () => {
  it('a new record opens with Client focused (teal underline), its list closed until a click; caret drawn', async () => {
    const { user } = renderForm('/a/ventes/devis/new');
    const client = await screen.findByRole('combobox', { name: 'Client' });
    await waitFor(() => expect(client).toHaveFocus());
    expect(client).toHaveAttribute('aria-expanded', 'false');
    expect(client.parentElement!.querySelector('.o-m2o__caret')).not.toBeNull();
    await user.click(client);
    expect(client).toHaveAttribute('aria-expanded', 'true');
  });

  it('a saved record does not steal the focus', async () => {
    renderForm(path());
    await screen.findByRole('heading', { level: 1, name: 'Devis' });
    expect(document.activeElement?.getAttribute('role')).not.toBe('combobox');
  });
});

describe('form: actions that need a saved record', () => {
  it('unsaved changes: the menu says in words why the action is closed (a phone shows no title), nothing once clean', async () => {
    const { user } = renderForm(path());
    await screen.findByRole('heading', { level: 1, name: 'Devis' });
    const why = 'Enregistrez ou annulez vos modifications pour utiliser cette action.';
    await user.click(screen.getByRole('button', { name: 'Actions' }));
    expect(await screen.findByRole('menuitem', { name: 'Dupliquer' })).toBeEnabled();
    expect(screen.queryByText(why)).toBeNull();
    await user.keyboard('{Escape}');
    await user.type(within(lineRows()[0]!).getByRole('textbox', { name: 'Quantité 1' }), '4');
    await user.click(screen.getByRole('button', { name: 'Actions' }));
    const closed = await screen.findByRole('menuitem', { name: 'Dupliquer' });
    expect(closed).toBeDisabled();
    expect(closed).toHaveAccessibleDescription(why);
    expect(screen.getByText(why)).toBeVisible();
    // the keyboard and a screen reader meet the reason first, then only what can be used
    expect(screen.getByText(why)).toHaveFocus();
    const open = screen.getAllByRole('menuitem').filter((x) => !x.matches(':disabled, [aria-disabled="true"]'));
    await user.keyboard('{ArrowDown}');
    expect(open.length ? open[0] : screen.getByText(why)).toHaveFocus();
  });
});

describe('form: synchronous re-entry guard (BUG-011)', () => {
  it('blocks duplicate Enregistrer calls on two synchronous clicks and still saves before running a dirty action', async () => {
    const { user, calls } = renderForm(path());
    await screen.findByRole('heading', { level: 1, name: 'Devis' });
    const qty = within(lineRows()[0]!).getByRole('textbox', { name: 'Quantité 1' });
    await user.clear(qty);
    await user.type(qty, '4');
    const saveBtn = screen.getByRole('button', { name: 'Enregistrer' });
    fireEvent.click(saveBtn);
    fireEvent.click(saveBtn);
    await waitFor(() => expect(saveBtn).toBeDisabled());
    expect(calls('quotes.update')).toHaveLength(1);

    // Dirty action (`run()` calling `saveCore()`) must still save once without deadlocking on actionBusyRef.
    const qtyAfterSave = within(lineRows()[0]!).getByRole('textbox', { name: 'Quantité 1' });
    await waitFor(() => expect(qtyAfterSave).toBeEnabled());
    await user.clear(qtyAfterSave);
    await user.type(qtyAfterSave, '5');
    fireEvent.click(screen.getByRole('button', { name: 'Aperçu' }));
    await waitFor(() => expect(calls('quotes.update')).toHaveLength(2));
  });
});

describe('form: line inputs have non-empty id and name attributes (BUG-038)', () => {
  it('sets id and name on every editable line input and select element', async () => {
    renderForm(path());
    await screen.findByRole('heading', { level: 1, name: 'Devis' });
    const fields = document.querySelectorAll('.o-lines__row input, .o-lines__row select');
    expect(fields.length).toBeGreaterThan(0);
    for (const el of fields) {
      expect(el.getAttribute('id')?.trim()).toBeTruthy();
      expect(el.getAttribute('name')?.trim()).toBeTruthy();
    }
  });
});

describe('form: phone action bar (B12)', () => {
  it('a draft quote keeps "Confirmer" in the bar, not under "Actions"', async () => {
    vi.stubGlobal('matchMedia', (query: string) => ({ matches: query.includes('48em'), media: query, addEventListener: () => {}, removeEventListener: () => {} }));
    try {
      renderForm(path(), [demoQuote('draft')]);
      const confirm = await screen.findByRole('button', { name: 'Confirmer' });
      expect(confirm.closest('.o-statusbar__buttons')).not.toBeNull();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('keeps the pinned button and one other; the rest are in "Actions" and still work', async () => {
    vi.stubGlobal('matchMedia', (query: string) => ({ matches: query.includes('48em'), media: query, addEventListener: () => {}, removeEventListener: () => {} }));
    try {
      const { user } = renderForm(path(), [demoQuote('sent')]);
      await screen.findByText('Envoyé', { selector: '.o-statusbar__step' });
      const bar = document.querySelector('.o-statusbar__buttons') as HTMLElement;
      expect(within(bar).getAllByRole('button').map((b) => b.textContent)).toEqual(['Envoyer par e-mail', 'Confirmer']);
      await user.click(screen.getByRole('button', { name: 'Actions' }));
      expect(screen.getByRole('menuitem', { name: 'Envoyer la facture pro forma' })).toBeInTheDocument();
      expect(screen.getByRole('menuitem', { name: 'Aperçu' })).toBeInTheDocument();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
