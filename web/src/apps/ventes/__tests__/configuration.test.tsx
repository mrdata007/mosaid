// V8: Ventes › Configuration — Unités de mesure on units.list / units.save (page cut in the web, one row per
// unit), the stub lists V-21 … V-25 (replica build only, never a row, never a request), and the Facturation
// boxes of Paramètres (read-only from me.company / vat.rates: their setters are missing ops).
import { mePermissions } from '@erp/contract';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { describe, expect, it, vi } from 'vitest';
import { createQueryClient } from '../../../api/query';
import { fixture, fixtureTransport } from '../../../api/transport';
import { SessionGate } from '../../../auth/SessionGate';
import { currentLanguage, i18n, setLanguage } from '../../../i18n';
import { appRoutes } from '../../../router';
import { ShellConfigProvider, type ViewRenderers } from '../../../shell/context';
import { FormView } from '../../../views/form/FormView';
import { ListView } from '../../../views/list/ListView';
import { localPage } from '../../../views/list/types';
import { SettingsPage } from '../../../views/settings/SettingsPage';
import { companyServer } from '../../fixtures';
import { VENTES, visibleMenu } from '../../registry';
import { UNITE_FORM, unitSaveInput, type Unit } from '../configuration';
import { unitsServer } from '../configuration.fixtures';
import { salesServer } from '../fixtures';
import { vatRatesText } from '../parametres';
import { invoicesList, ordersList, quotesList, unitsList, unitsSave } from '@erp/contract';

const VIEWS: ViewRenderers = {
  list: (p) => <ListView {...p} />,
  form: (p) => (p.action.form && p.recordId ? <FormView def={p.action.form} recordId={p.recordId} /> : null),
  settings: (p) => (p.action.settings ? <SettingsPage def={p.action.settings} /> : null),
};

const UNITS: Unit[] = [
  { id: '00000000-0000-4000-8000-000000000801', code: 'm²', icon: null },
  { id: '00000000-0000-4000-8000-000000000800', code: 'Unité', icon: null },
  { id: '00000000-0000-4000-8000-000000000802', code: 'kg', icon: null },
];
const MANAGER = ['sales.view', 'sales.manage'];
const ADMIN = [...MANAGER, 'catalog.edit'];

function emptyPage() {
  return { rows: [], total: 0, groups: [], totals: null };
}

function renderAt(
  path: string,
  opts: {
    permissions?: string[];
    company?: { pricesIncludeVat?: boolean; invoicingLive?: boolean };
    hasDocuments?: boolean;
  } = {},
) {
  const units = unitsServer(UNITS);
  const sales = salesServer().entries.filter((e) => e.op !== unitsList && e.op !== unitsSave);
  const docTotal = opts.hasDocuments ? 1 : 0;
  const docFixtures = [
    fixture(quotesList, () => ({ ...emptyPage(), total: docTotal })),
    fixture(ordersList, () => ({ ...emptyPage(), total: 0 })),
    fixture(invoicesList, () => ({ ...emptyPage(), total: 0 })),
  ];
  const transport = fixtureTransport(
    [fixture(mePermissions, opts.permissions ?? ADMIN), ...companyServer(opts.company), ...units.entries, ...docFixtures, ...sales],
    {
      'GET /v1/web/session': { status: 200, body: { state: 'signed_in', displayName: 'Samir' } },
    },
  );
  const router = createMemoryRouter(appRoutes(), { initialEntries: [path] });
  render(
    <SessionGate transport={transport} queryClient={createQueryClient()}>
      <ShellConfigProvider views={VIEWS}>
        <RouterProvider router={router} />
      </ShellConfigProvider>
    </SessionGate>,
  );
  const calls = (name?: string) => transport.calls.filter((c) => (name ? c.name === name : !c.name.startsWith('GET ') && !['me.permissions', 'me.company', 'plan.status', 'activities.my_summary', 'notices.mine', 'terms.pending', 'voice_chat.status', 'text_chat.status'].includes(c.name)));
  return { router, user: userEvent.setup(), units: units.units, calls };
}

const cells = () => [...document.querySelectorAll('.o-list__row td[data-col="code"]')].map((td) => td.textContent);

describe('values', () => {
  const q = { filters: [], groupBy: null, search: null, sort: { field: 'code', dir: 'asc' as const }, offset: 0, limit: 80 };
  const fields = { search: { code: (u: Unit) => u.code }, sort: { code: (u: Unit) => u.code } };

  it('localPage: contains-search without case, sort both ways (French order), offset / limit, total = matches', () => {
    expect(localPage(UNITS, q, fields).rows.map((u) => u.code)).toEqual(['kg', 'm²', 'Unité']);
    expect(localPage(UNITS, { ...q, sort: { field: 'code', dir: 'desc' } }, fields).rows.map((u) => u.code)).toEqual(['Unité', 'm²', 'kg']);
    expect(localPage(UNITS, { ...q, search: { field: 'code', text: 'UNI' } }, fields)).toEqual({ rows: [UNITS[1]], total: 1 });
    expect(localPage(UNITS, { ...q, offset: 1, limit: 1 }, fields)).toEqual({ rows: [UNITS[0]], total: 3 });
    // an unknown search field filters nothing (the URL may carry anything)
    expect(localPage(UNITS, { ...q, search: { field: 'nope', text: 'x' } }, fields).total).toBe(3);
  });

  it('unitSaveInput: create sends the code; edit sends the id, and the code only when it changed', () => {
    expect(unitSaveInput({ code: ' kg ' }, null)).toEqual({ code: 'kg' });
    expect(unitSaveInput({ code: 'kg' }, UNITS[2]!)).toEqual({ id: UNITS[2]!.id });
    expect(unitSaveInput({ code: 'Kilogramme ' }, UNITS[2]!)).toEqual({ id: UNITS[2]!.id, code: 'Kilogramme' });
  });

  it('a standard unit shown in Arabic is never saved over the stored code', async () => {
    const unit = UNITS[1]!;
    const initial = currentLanguage();
    try {
      await setLanguage('ar');
      const shown = String(UNITE_FORM.titleField!.get({ code: unit.code }, unit));
      expect(shown).not.toBe(unit.code);
      expect(unitSaveInput({ code: shown }, unit)).toEqual({ id: unit.id });
      expect(unitSaveInput({ code: 'Pièce' }, unit)).toEqual({ id: unit.id, code: 'Pièce' });
    } finally {
      await setLanguage(initial);
    }
  });

  it('isolates percentages within the Arabic rate list and preserves company labels', async () => {
    const initial = currentLanguage();
    try {
      await setLanguage('ar');
      expect(vatRatesText([
        { rateBp: 0, label: 'Exonéré', active: true },
        { rateBp: 1000, label: 'Réduit', active: true },
        { rateBp: 1400, label: null, active: true },
        { rateBp: 2000, label: null, active: true },
      ])).toBe('\u206620\u00a0%\u2069، \u206614\u00a0%\u2069 (غير معمول بها في 2026)، Réduit (\u206610\u00a0%\u2069)، معفى (\u20660\u00a0%\u2069)');
      expect(vatRatesText([
        { rateBp: 2000, label: '20 %', active: true },
        { rateBp: 0, label: 'Exonéré (0 %)', active: true },
      ])).toBe('\u206620\u00a0%\u2069، معفى (\u20660\u00a0%\u2069)');
    } finally {
      await setLanguage(initial);
    }
  });

  it('keeps the actual rate when a company label contains a different whole or decimal percentage', () => {
    const zero = (label: string) => vatRatesText([{ rateBp: 0, label, active: true }]);
    expect(zero('Remise 20 %')).toBe('Remise 20\u00a0% (0\u00a0%)');
    expect(zero('Remise 10,0 %')).toBe('Remise 10,0\u00a0% (0\u00a0%)');
    expect(zero('Remise 10.0%')).toBe('Remise 10.0% (0\u00a0%)');
    expect(zero('Exonération 0\u00a0%')).toBe('Exonération 0\u00a0%');
    expect(vatRatesText([{ rateBp: 1000, label: 'TVA 10%', active: true }])).toBe('TVA 10%');
  });

  it('uses Western digits in company labels for both languages without changing the original label', async () => {
    const initial = currentLanguage();
    const custom = { rateBp: 1000, label: 'قطاع \u0662', active: true };
    try {
      await setLanguage('fr');
      expect(vatRatesText([custom])).toBe('\u2068قطاع 2\u2069 (10\u00a0%)');
      await setLanguage('ar');
      expect(vatRatesText([custom])).toBe('قطاع 2 (\u206610\u00a0%\u2069)');
      expect(vatRatesText([{ rateBp: 0, label: 'Remise 20 %', active: true }])).toBe('\u2068Remise 20\u00a0%\u2069 (\u20660\u00a0%\u2069)');
      expect(vatRatesText([{ rateBp: 1000, label: 'نسبة \u06f1\u06f0\u066a', active: true }])).toBe('\u2068نسبة 10\u066a\u2069');
      expect(custom.label).toBe('قطاع \u0662');
    } finally {
      await setLanguage(initial);
    }
  });

  it('vatRatesText: active rates only, highest first, the label with its rate', () => {
    expect(
      vatRatesText([
        { rateBp: 1400, label: null, active: true },
        { rateBp: 0, label: 'Exonéré', active: true },
        { rateBp: 2000, label: null, active: true },
        { rateBp: 550, label: null, active: true },
        { rateBp: 700, label: null, active: false },
      ]),
    ).toBe('20\u00a0%, 14\u00a0% (plus en vigueur en 2026), 5,5\u00a0% (plus en vigueur en 2026), Exonéré (0\u00a0%)');
    expect(vatRatesText([{ rateBp: 700, label: null, active: false }])).toBe('Aucun taux actif');
  });
});

describe('Unités de mesure (V-28 on units.list)', () => {
  it('one row per unit, sorted by name, with no placeholder rows or extra requests on sort', async () => {
    const { user, calls } = renderAt('/a/ventes/categories-udm');
    expect(await screen.findByText('1-3 / 3')).toBeInTheDocument();
    expect(cells()).toEqual(['kg', 'm²', 'Unité']);
    expect(document.querySelectorAll('.o-list__blank')).toHaveLength(0);
    expect(document.querySelector('.o-breadcrumbs [aria-current="page"]')).toHaveTextContent('Unités de mesure');
    // pilot build: no stub "Catégorie" column, no view switcher
    expect(screen.queryByRole('columnheader', { name: 'Catégorie' })).toBeNull();
    expect(document.querySelector('.o-switcher')).toBeNull();
    // the flexible column (Catégorie) is a hidden stub: the last shown column takes the rest, no fixed width
    const cols = [...document.querySelectorAll('.o-list colgroup col')] as HTMLElement[];
    expect(cols.map((c) => c.style.width)).toEqual(['', '', '']);
    expect(calls('units.list').map((c) => c.input)).toEqual([{}]);
    await user.click(screen.getByRole('button', { name: 'Unité de mesure' }));
    await waitFor(() => expect(cells()).toEqual(['Unité', 'm²', 'kg']));
    expect(calls('units.list')).toHaveLength(1);
  });

  it('search in the URL filters in the page (q=code:…)', async () => {
    renderAt('/a/ventes/categories-udm?q=code:m');
    await waitFor(() => expect(cells()).toEqual(['m²']));
    expect(screen.getByText('1 / 1')).toBeInTheDocument();
    expect(document.querySelectorAll('.o-list__blank')).toHaveLength(0);
  });

  it('Nouveau (catalog.edit) -> units.save { code } -> the new unit opens, and the list has it', async () => {
    const { user, calls, router, units } = renderAt('/a/ventes/categories-udm');
    await screen.findByText('1-3 / 3');
    await user.click(screen.getByRole('link', { name: 'Nouveau' }));
    expect(router.state.location.pathname).toBe('/a/ventes/categories-udm/new');
    // required
    await user.click(screen.getByRole('button', { name: 'Enregistrer' }));
    expect(calls('units.save')).toHaveLength(0);
    await user.type(screen.getByRole('textbox', { name: 'Nom de l’unité' }), ' Litre ');
    await user.click(screen.getByRole('button', { name: 'Enregistrer' }));
    await waitFor(() => expect(calls('units.save').map((c) => c.input)).toEqual([{ code: 'Litre' }]));
    const created = [...units.values()].find((u) => u.code === 'Litre')!;
    await waitFor(() => expect(router.state.location.pathname).toBe(`/a/ventes/categories-udm/${created.id}`));
    await router.navigate('/a/ventes/categories-udm');
    await waitFor(() => expect(cells()).toEqual(['kg', 'Litre', 'm²', 'Unité']));
  });

  it('rename: units.save { id, code }; a code already used shows the error and keeps the draft', async () => {
    const { user, calls } = renderAt(`/a/ventes/categories-udm/${UNITS[2]!.id}`);
    const input = await screen.findByRole('textbox', { name: 'Nom de l’unité' });
    expect(screen.getByText('Nom de l’unité', { selector: '.o-sheet__title-label' })).toBeInTheDocument();
    expect(input).toHaveValue('kg');
    await user.clear(input);
    await user.type(input, 'm²');
    await user.click(screen.getByRole('button', { name: 'Enregistrer' }));
    expect(await screen.findByRole('alert')).toBeInTheDocument();
    const again = screen.getByRole('textbox', { name: 'Nom de l’unité' });
    expect(again).toHaveValue('m²');
    await user.clear(again);
    await user.type(again, 'Kilogramme');
    await user.click(screen.getByRole('button', { name: 'Enregistrer' }));
    await waitFor(() => expect(calls('units.save').map((c) => c.input)).toEqual([{ id: UNITS[2]!.id, code: 'm²' }, { id: UNITS[2]!.id, code: 'Kilogramme' }]));
    expect(await screen.findByText('Enregistré')).toBeInTheDocument();
  });

  it('without catalog.edit: no Nouveau, the unit is read-only', async () => {
    renderAt('/a/ventes/categories-udm', { permissions: MANAGER });
    await screen.findByText('1-3 / 3');
    expect(screen.queryByRole('link', { name: 'Nouveau' })).toBeNull();
    const { calls } = renderAt(`/a/ventes/categories-udm/${UNITS[0]!.id}`, { permissions: MANAGER });
    expect(await screen.findAllByText('m²')).not.toHaveLength(0);
    expect(screen.queryByRole('textbox', { name: 'Nom de l’unité' })).toBeNull();
    expect(calls('units.save')).toHaveLength(0);
  });

  it('an unknown id is "not found"', async () => {
    renderAt('/a/ventes/categories-udm/00000000-0000-4000-8000-000000000999');
    expect(await screen.findByText(i18n.t('errors.notFound'))).toBeInTheDocument();
    expect(screen.queryByRole('textbox')).toBeNull();
  });
});

describe('stub lists V-21 … V-25 (no table in the database)', () => {
  const STUBS = ['config-equipes', 'modes-expedition', 'etiquettes', 'attributs', 'categories-produits'];

  it('pilot build: not in the menu; opened by URL = "not built", no request', async () => {
    const menu = JSON.stringify(visibleMenu(VENTES, new Set(MANAGER)));
    for (const id of STUBS) expect(menu).not.toContain(`"action":"${id}"`);
    expect(menu).toContain('"action":"categories-udm"');
    expect(menu).toContain('"action":"parametres"');
    const { calls } = renderAt('/a/ventes/etiquettes');
    expect(await screen.findByText('Cet écran arrive bientôt.')).toBeInTheDocument();
    expect(calls().map((c) => c.name)).toEqual([]);
  });

  it('replica build: the reference header, 4 blank rows, no data, no request, no view switcher', async () => {
    vi.stubEnv('VITE_REPLICA', '1');
    try {
      const { calls } = renderAt('/a/ventes/modes-expedition');
      expect(await screen.findByRole('columnheader', { name: 'Mode de livraison' })).toBeInTheDocument();
      expect(screen.getByRole('columnheader', { name: 'Fournisseur' })).toBeInTheDocument();
      expect(document.querySelectorAll('.o-list__blank')).toHaveLength(4);
      expect(document.querySelectorAll('.o-list__row')).toHaveLength(0);
      expect(document.querySelector('.o-switcher')).toBeNull();
      expect(document.querySelector('.o-pager')).toBeNull();
      expect(within(document.querySelector('.o-cp')!).getByRole('button', { name: 'Nouveau' })).toHaveAttribute('aria-disabled', 'true');
      expect(calls().map((c) => c.name)).toEqual([]);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('replica build: units list gains the stub "Catégorie" column, still one row per unit', async () => {
    vi.stubEnv('VITE_REPLICA', '1');
    try {
      renderAt('/a/ventes/categories-udm');
      expect(await screen.findByRole('columnheader', { name: 'Catégorie' })).toBeInTheDocument();
      expect(cells()).toEqual(['kg', 'm²', 'Unité']);
      // measured width on the reference, Catégorie takes the rest
      const cols = [...document.querySelectorAll('.o-list colgroup col')] as HTMLElement[];
      expect(cols.map((c) => c.style.width)).toEqual(['', '441px', '', '']);
      expect(document.querySelectorAll('.o-list__blank')).toHaveLength(1);
    } finally {
      vi.unstubAllEnvs();
    }
  });
});

describe('Paramètres › Facturation (V8)', () => {
  it('Prix TTC is editable via company.set_prices_include_vat without dialog when no documents exist; Facturation en service stays read-only; TVA lists vat.rates', async () => {
    const { user, calls } = renderAt('/a/ventes/parametres', { permissions: [...MANAGER, 'company.edit'], company: { pricesIncludeVat: true }, hasDocuments: false });
    const ttc = await screen.findByRole('checkbox', { name: 'Prix TTC' });
    expect(ttc).toBeChecked();
    expect(ttc).not.toBeDisabled();
    const live = screen.getByRole('checkbox', { name: 'Facturation en service' });
    expect(live).not.toBeChecked();
    expect(live).toBeDisabled();
    expect(screen.getAllByText('Lecture seule')).toHaveLength(1);
    expect(live).toHaveAccessibleDescription(/Lecture seule/);
    expect(screen.getByText('Taux de TVA')).toBeInTheDocument();
    expect(screen.getByText('20 %, 14 % (plus en vigueur en 2026), Exonéré (0 %)')).toBeInTheDocument();
    expect(screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent)).toEqual(['Devis et commandes', 'Facturation']);
    await user.click(ttc);
    expect(ttc).not.toBeChecked();
    await waitFor(() => expect(calls('quotes.list')).toHaveLength(1));
    await waitFor(() => expect(calls('orders.list')).toHaveLength(1));
    await waitFor(() => expect(calls('invoices.list')).toHaveLength(1));
    await user.click(screen.getByRole('button', { name: 'Enregistrer' }));
    expect(screen.queryByTestId('settings-confirm')).toBeNull();
    expect(calls('company.set_lock_confirmed_orders')).toHaveLength(0);
    await waitFor(() => expect(calls('company.set_prices_include_vat').map((c) => c.input)).toEqual([{ on: false }]));
  });

  it('asks confirmation (no PIN) before flipping HT <-> TTC when the company already has documents (FR)', async () => {
    const { user, calls } = renderAt('/a/ventes/parametres', { permissions: [...MANAGER, 'company.edit'], company: { pricesIncludeVat: false }, hasDocuments: true });
    const ttc = await screen.findByRole('checkbox', { name: 'Prix TTC' });
    await user.click(ttc);
    await user.click(screen.getByRole('button', { name: 'Enregistrer' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText('Changer le mode de prix HT / TTC')).toBeInTheDocument();
    expect(calls('company.set_prices_include_vat')).toHaveLength(0);
    // Safe answer cancels without calling the API.
    await user.click(within(dialog).getByRole('button', { name: 'Retour' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(calls('company.set_prices_include_vat')).toHaveLength(0);
    // Confirming sends the change directly (no PIN prompt).
    await user.click(screen.getByRole('button', { name: 'Enregistrer' }));
    const dialog2 = await screen.findByRole('dialog');
    await user.click(within(dialog2).getByRole('button', { name: 'Oui, changer le mode' }));
    await waitFor(() => expect(calls('company.set_prices_include_vat').map((c) => c.input)).toEqual([{ on: true }]));
  });

  it('renders the HT <-> TTC confirmation dialog in Arabic', async () => {
    await setLanguage('ar');
    try {
      const { user, calls } = renderAt('/a/ventes/parametres', { permissions: [...MANAGER, 'company.edit'], company: { pricesIncludeVat: true }, hasDocuments: true });
      const ttc = await screen.findByRole('checkbox', { name: 'الأثمان مع الضريبة' });
      await user.click(ttc);
      await user.click(screen.getByRole('button', { name: 'حفظ' }));
      const dialog = await screen.findByRole('dialog');
      expect(within(dialog).getByText('تغيير طريقة إدخال الأثمان (HT / TTC)')).toBeInTheDocument();
      expect(calls('company.set_prices_include_vat')).toHaveLength(0);
      await user.click(within(dialog).getByRole('button', { name: 'نعم، غيّر الطريقة' }));
      await waitFor(() => expect(calls('company.set_prices_include_vat').map((c) => c.input)).toEqual([{ on: false }]));
    } finally {
      await setLanguage('fr');
    }
  });

  it('FW1 (MOS-UX-018): while invoicing is off, Facturation en service leads to the switch in Comptabilité; once on, no link', async () => {
    renderAt('/a/ventes/parametres', { permissions: [...MANAGER, 'company.edit'] });
    const link = await screen.findByRole('link', { name: 'Activer la facturation dans Comptabilité › Paramètres' });
    expect(link).toHaveAttribute('href', '/a/comptabilite/parametres');
    document.body.innerHTML = '';
    renderAt('/a/ventes/parametres', { permissions: [...MANAGER, 'company.edit'], company: { invoicingLive: true } });
    expect(await screen.findByRole('checkbox', { name: 'Facturation en service' })).toBeChecked();
    expect(screen.queryByRole('link', { name: 'Activer la facturation dans Comptabilité › Paramètres' })).toBeNull();
  });
});
