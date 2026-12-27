// Audit S6: Balance âgée des clients / fournisseurs (receivables.aging / payables.aging) and Rapport de taxes
// (vat.summary). The rows are the server's, the amounts shown as they come (no total line: the ops give none), a
// partner opens his record only for a person who may open it, and the action is refused without the op's code.
import { mePermissions, payablesAging, receivablesAging, vatSummary, type OpOutput } from '@erp/contract';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createQueryClient } from '../../../api/query';
import { failure, fixture, fixtureTransport, type FixtureEntry } from '../../../api/transport';
import { SessionGate } from '../../../auth/SessionGate';
import { setLanguage } from '../../../i18n';
import { formatMoney } from '../../../i18n/format';
import { appRoutes } from '../../../router';
import { ShellConfigProvider } from '../../../shell/context';
import { companyServer } from '../../fixtures';
import { COMPTABILITE, visibleMenu } from '../../registry';
import { canShift, filterAndSortAging, overdueCentimes, parseYear, partnerPath, rateText, shiftMonth, sumAging, thisMonth, vatSideCode } from '../rapports';

type Aging = OpOutput<typeof receivablesAging>;
const ID = { atlas: '11111111-1111-4111-8111-111111111111', nameless: '22222222-2222-4222-8222-222222222222', bois: '33333333-3333-4333-8333-333333333333' } as const;
const row = (partnerId: string, partnerName: string | null, total: number): Aging[number] => ({
  partnerId,
  partnerName,
  totalOpenCentimes: total,
  notDueCentimes: 10000,
  d1To30Centimes: 20000,
  d31To60Centimes: 0,
  d61To90Centimes: 0,
  d90PlusCentimes: 4321,
  pendingInstrumentsCentimes: 5000,
  unallocatedCentimes: 0,
  creditCentimes: 0,
});
// a total the columns do not add up to: the web shows it as the server sent it, never its own sum
const CUSTOMERS: Aging = [row(ID.atlas, 'Atlas Négoce', 1234567), row(ID.nameless, null, 999)];
const SUPPLIERS: Aging = [row(ID.bois, 'Bois du Nord', 76543)];
const VAT: OpOutput<typeof vatSummary> = {
  lines: [
    { side: 'collected', source: 'invoice', vatRateBp: 2000, baseHtCentimes: 500000, vatCentimes: 100000 },
    { side: 'deductible', source: 'supplier_invoice', vatRateBp: 550, baseHtCentimes: 20000, vatCentimes: 1100 },
    { side: 'deductible', source: 'new_kind', vatRateBp: 1000, baseHtCentimes: 100, vatCentimes: 10 },
  ],
  settled: [{ side: 'collected', vatCentimes: 80000 }],
};

const ACCOUNTANT = ['sales.view', 'partners.view', 'payments.view', 'supplier_payments.view', 'purchases.view', 'vat.view'];

function renderAt(path: string, opts: { permissions?: string[]; first?: FixtureEntry[]; costBasis?: 'ht' | 'ttc' } = {}) {
  const transport = fixtureTransport(
    [
      ...(opts.first ?? []),
      fixture(mePermissions, opts.permissions ?? ACCOUNTANT),
      ...companyServer({ costBasis: opts.costBasis }),
      fixture(receivablesAging, CUSTOMERS),
      fixture(payablesAging, SUPPLIERS),
      fixture(vatSummary, VAT),
    ],
    { 'GET /v1/web/session': { status: 200, body: { state: 'signed_in', displayName: 'Samir' } } },
  );
  const router = createMemoryRouter(appRoutes(), { initialEntries: [path] });
  render(
    <SessionGate transport={transport} queryClient={createQueryClient()}>
      <ShellConfigProvider>
        <RouterProvider router={router} />
      </ShellConfigProvider>
    </SessionGate>,
  );
  return { router, user: userEvent.setup(), calls: (name: string) => transport.calls.filter((c) => c.name === name) };
}

const money = (c: number) => formatMoney(c).replace(/\s/g, ' ');
const flat = (el: HTMLElement) => (el.textContent ?? '').replace(/\s/g, ' ');

describe('0727 VAT side words', () => {
  it("only the purchase side changes, and only on 'ttc'", () => {
    expect(vatSideCode('deductible', true)).toBe('deductibleTtc');
    expect(vatSideCode('deductible', false)).toBe('deductible');
    expect(vatSideCode('collected', true)).toBe('collected');
  });
});

describe('S6 report rules', () => {
  it('a partner opens his Comptabilité record; rates as percents; months wrap at the year', () => {
    expect(partnerPath('customers', 'a b')).toBe('/a/comptabilite/clients/a%20b');
    expect(partnerPath('suppliers', 'x')).toBe('/a/comptabilite/fournisseurs/x');
    expect(rateText(2000).replace(/\s/g, ' ')).toBe('20 %');
    expect(rateText(550).replace(/\s/g, ' ')).toBe('5,5 %');
    expect(rateText(null)).toBe('Taux non précisé');
    expect(shiftMonth({ year: 2026, month: 1 }, -1)).toEqual({ year: 2025, month: 12 });
    expect(shiftMonth({ year: 2026, month: 12 }, 1)).toEqual({ year: 2027, month: 1 });
    expect(shiftMonth({ year: 2026, month: 5 }, 1)).toEqual({ year: 2026, month: 6 });
    expect(thisMonth(new Date('2024-11-30T23:30:00Z'))).toEqual({ year: 2024, month: 12 });
  });

  it('the month never leaves the years vat.summary takes (2000..2100); a typed year is four digits in them', () => {
    expect(shiftMonth({ year: 2100, month: 12 }, 1)).toEqual({ year: 2100, month: 12 });
    expect(shiftMonth({ year: 2000, month: 1 }, -1)).toEqual({ year: 2000, month: 1 });
    expect(canShift({ year: 2100, month: 12 }, 1)).toBe(false);
    expect(canShift({ year: 2100, month: 11 }, 1)).toBe(true);
    expect(canShift({ year: 2000, month: 1 }, -1)).toBe(false);
    expect(canShift({ year: 2000, month: 2 }, -1)).toBe(true);
    expect(parseYear(' 2025 ')).toBe(2025);
    expect(parseYear('202')).toBeNull();
    expect(parseYear('2101')).toBeNull();
    expect(parseYear('1999')).toBeNull();
    expect(parseYear('20a5')).toBeNull();
  });

  it('the three reports are menu entries of the pilot build, each behind its op code', () => {
    const ids = (granted: string[]) => JSON.stringify(visibleMenu(COMPTABILITE, new Set(granted)));
    expect(ids(['payments.view'])).toContain('"balance-clients"');
    expect(ids(['payments.view'])).not.toContain('"balance-fournisseurs"');
    expect(ids(['supplier_payments.view'])).toContain('"balance-fournisseurs"');
    expect(ids(['vat.view'])).toContain('"rapport-taxes"');
    expect(ids(['sales.view'])).not.toMatch(/balance-clients|rapport-taxes/);
  });
});

describe('S6 / GA-10 Balance âgée des clients', () => {
  it('one row per customer, the amounts as the server sent them, totals row in tfoot; name opens customer and Voir le relevé opens Relevé client', async () => {
    const { calls } = renderAt('/a/comptabilite/balance-clients');
    const link = await screen.findByRole('link', { name: 'Atlas Négoce' });
    expect(link).toHaveAttribute('href', `/a/comptabilite/clients/${ID.atlas}`);
    const statement = screen.getByRole('link', { name: 'Voir le relevé de Atlas Négoce' });
    expect(statement).toHaveTextContent('Voir le relevé');
    expect(statement).toHaveAttribute('href', `/a/comptabilite/releve-client?customer=${ID.atlas}`);
    const table = screen.getByRole('table');
    const rows = within(table).getAllByRole('row');
    expect(rows).toHaveLength(4); // header + two customers + totals row
    // Default sort is overdue DESC: Sans nom (300,00 DH overdue) precedes Atlas Négoce (0,00 DH overdue)
    expect(flat(rows[1]!)).toContain('Sans nom');
    expect(flat(rows[2]!)).toContain(money(1234567));
    expect(flat(rows[2]!)).toContain(money(4321));
    // tfoot totals row sums visible rows in exact integer centimes
    expect(flat(rows[3]!)).toContain('Total');
    expect(flat(rows[3]!)).toContain(money(1234567 + 999));
    expect(flat(rows[3]!)).toContain(money(4321 * 2));
    expect(calls(receivablesAging.name)[0]!.input).toEqual({ asOf: null });
  });

  it('GA-10: search (accent-insensitive), > 60 / > 90 jours filters, sort by overdue amount and by bucket, and live filtered totals', async () => {
    const c1 = { ...row(ID.atlas, 'Établissements Atlas Nord', 50000), d1To30Centimes: 5000, d31To60Centimes: 0, d61To90Centimes: 0, d90PlusCentimes: 0 };
    const c2 = { ...row(ID.nameless, 'Quincaillerie Maghreb', 80000), d1To30Centimes: 0, d31To60Centimes: 10000, d61To90Centimes: 25000, d90PlusCentimes: 0 };
    const c3 = { ...row(ID.bois, 'Société Sud Négoce', 40000), d1To30Centimes: 0, d31To60Centimes: 0, d61To90Centimes: 0, d90PlusCentimes: 30000 };
    // pure helpers
    expect(overdueCentimes(c2)).toBe(35000);
    expect(filterAndSortAging([c1, c2, c3], { query: '', filter: 'all', sort: { field: 'overdue', dir: 'desc' } }).map((r) => r.partnerId)).toEqual([ID.nameless, ID.bois, ID.atlas]);
    expect(filterAndSortAging([c1, c2, c3], { query: 'etablissements', filter: 'all', sort: { field: 'overdue', dir: 'desc' } }).map((r) => r.partnerId)).toEqual([ID.atlas]);
    expect(filterAndSortAging([c1, c2, c3], { query: '', filter: 'gt60', sort: { field: 'd90PlusCentimes', dir: 'desc' } }).map((r) => r.partnerId)).toEqual([ID.bois, ID.nameless]);
    expect(filterAndSortAging([c1, c2, c3], { query: '', filter: 'gt90', sort: { field: 'totalOpenCentimes', dir: 'desc' } }).map((r) => r.partnerId)).toEqual([ID.bois]);
    expect(sumAging([c2, c3]).d61To90Centimes).toBe(25000);
    expect(sumAging([c2, c3]).d90PlusCentimes).toBe(30000);

    // screen interactions
    const { user } = renderAt('/a/comptabilite/balance-clients', { first: [fixture(receivablesAging, [c1, c2, c3])] });
    await screen.findByRole('link', { name: 'Établissements Atlas Nord' });
    // default sort is overdue desc: c2 (35000) -> c3 (30000) -> c1 (5000)
    const bodyNames = () => [...screen.getByRole('table').querySelectorAll('tbody tr td:first-child')].map((td) => td.textContent?.trim());
    expect(bodyNames()).toEqual(['Quincaillerie Maghreb', 'Société Sud Négoce', 'Établissements Atlas Nord']);

    // filter > 60 jours keeps c2 and c3
    await user.click(screen.getByRole('button', { name: '> 60 jours' }));
    expect(bodyNames()).toEqual(['Quincaillerie Maghreb', 'Société Sud Négoce']);
    // sort by > 90 jours bucket puts c3 first
    await user.click(screen.getByRole('button', { name: 'Plus de 90 jours' }));
    expect(bodyNames()).toEqual(['Société Sud Négoce', 'Quincaillerie Maghreb']);
    // filter > 90 jours keeps only c3 and updates totals row
    await user.click(screen.getByRole('button', { name: '> 90 jours' }));
    expect(bodyNames()).toEqual(['Société Sud Négoce']);
    const tfoot = screen.getByRole('table').querySelector('tfoot')!;
    expect(flat(tfoot)).toContain(money(40000));
    // reset to Tous and search without accents
    await user.click(screen.getByRole('button', { name: 'Tous' }));
    await user.type(screen.getByRole('searchbox', { name: 'Rechercher' }), 'etablissements');
    expect(bodyNames()).toEqual(['Établissements Atlas Nord']);
  });

  it('a chosen day is sent as asOf', async () => {
    const { user, calls } = renderAt('/a/comptabilite/balance-clients');
    await screen.findByRole('link', { name: 'Atlas Négoce' });
    const day = screen.getByRole('textbox', { name: 'Au' });
    await user.clear(day);
    await user.type(day, '31/10/2026{Enter}');
    await waitFor(() => expect(calls(receivablesAging.name).map((c) => c.input)).toContainEqual({ asOf: '2026-10-31' }));
  });

  it('a wrong day is refused (nothing sent); a cleared day goes back to today (asOf null)', async () => {
    const { user, calls } = renderAt('/a/comptabilite/balance-clients');
    await screen.findByRole('link', { name: 'Atlas Négoce' });
    const day = screen.getByRole('textbox', { name: 'Au' });
    await user.clear(day);
    await user.type(day, '31/02/2026{Enter}');
    expect(await screen.findByRole('alert')).toBeInTheDocument();
    expect(calls(receivablesAging.name).map((c) => c.input)).toEqual([{ asOf: null }]);
    await user.clear(day);
    await user.type(day, '15/10/2026{Enter}');
    await waitFor(() => expect(calls(receivablesAging.name).map((c) => c.input)).toContainEqual({ asOf: '2026-10-15' }));
    await user.clear(day);
    await user.keyboard('{Enter}');
    await waitFor(() => expect(calls(receivablesAging.name).at(-1)!.input).toEqual({ asOf: null }));
  });

  it('without the customer screen rights the name is plain text', async () => {
    renderAt('/a/comptabilite/balance-clients', { permissions: ['payments.view'] });
    expect(await screen.findByText('Atlas Négoce')).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Atlas Négoce' })).toBeNull();
  });

  it('no open customer receivables at the selected date', async () => {
    renderAt('/a/comptabilite/balance-clients', { first: [fixture(receivablesAging, [])] });
    expect(await screen.findByText('Aucune créance client ouverte à cette date.')).toBeInTheDocument();
  });

  it('without payments.view the screen is refused and the op is never called', async () => {
    const { calls } = renderAt('/a/comptabilite/balance-clients', { permissions: ['sales.view', 'supplier_payments.view'] });
    await waitFor(() => expect(document.querySelector('[data-no-access]')).not.toBeNull());
    expect(calls(receivablesAging.name)).toHaveLength(0);
  });

  it('a server failure shows the error state', async () => {
    renderAt('/a/comptabilite/balance-clients', { first: [failure(receivablesAging, 403, 'forbidden_role')] });
    expect(await screen.findByRole('alert')).toBeInTheDocument();
    expect(screen.queryByRole('table')).toBeNull();
  });
});

describe('S6 Balance âgée des fournisseurs', () => {
  it('labels an empty supplier balance at the selected date', async () => {
    renderAt('/a/comptabilite/balance-fournisseurs', { first: [fixture(payablesAging, [])] });
    expect(await screen.findByText('Aucune dette fournisseur ouverte à cette date.')).toBeInTheDocument();
  });

  it('one row per supplier, linked to the supplier', async () => {
    const { calls } = renderAt('/a/comptabilite/balance-fournisseurs');
    const link = await screen.findByRole('link', { name: 'Bois du Nord' });
    expect(link).toHaveAttribute('href', `/a/comptabilite/fournisseurs/${ID.bois}`);
    expect(flat(screen.getByRole('table'))).toContain(money(76543));
    expect(calls(receivablesAging.name)).toHaveLength(0);
  });
});

describe('S6 Rapport de taxes', () => {
  it('restores the selected tax period from a direct link', async () => {
    const { calls } = renderAt('/a/comptabilite/rapport-taxes?period=2025-04');
    await screen.findByRole('region', { name: 'TVA du mois' });
    expect(calls(vatSummary.name).at(-1)?.input).toEqual({ year: 2025, month: 4 });
  });
  it('Dossier comptable: a mistyped date downloads nothing; corrected, the file is asked for that period', async () => {
    const fetched = vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json({ code: 'export_unavailable' }, { status: 503 }));
    try {
      const { user } = renderAt('/a/comptabilite/rapport-taxes?period=2026-11');
      const to = await screen.findByRole('textbox', { name: 'Au' });
      const download = screen.getByRole('button', { name: 'Télécharger le dossier' });
      await user.clear(to);
      await user.type(to, '31/11/2026');
      await user.click(download);
      expect(to).toHaveFocus();
      expect(fetched).not.toHaveBeenCalled();
      await user.clear(to);
      await user.type(to, '29/11/2026');
      await user.click(download);
      await waitFor(() => expect(fetched).toHaveBeenCalledOnce());
      expect(JSON.parse(String(fetched.mock.calls[0]![1]!.body))).toMatchObject({ from: '2026-11-01', to: '2026-11-29' });
    } finally {
      fetched.mockRestore();
    }
  });
  it("0727: on the 'ht' basis the purchase side reads TVA déductible, no TTC note", async () => {
    renderAt('/a/comptabilite/rapport-taxes');
    const lines = await screen.findByRole('region', { name: 'TVA du mois' });
    expect(within(lines).getAllByText('TVA déductible')).toHaveLength(2);
    expect(screen.queryByText(/Société en base TTC/)).toBeNull();
  });
  it("0727: on the 'ttc' basis the purchase side reads TVA non récupérable (incluse dans les coûts), with a plain note", async () => {
    renderAt('/a/comptabilite/rapport-taxes', { costBasis: 'ttc' });
    const lines = await screen.findByRole('region', { name: 'TVA du mois' });
    await waitFor(() => expect(within(lines).getAllByText('TVA non récupérable (incluse dans les coûts)')).toHaveLength(2));
    expect(within(lines).queryByText('TVA déductible')).toBeNull();
    expect(within(lines).getByText('TVA collectée')).toBeInTheDocument();
    expect(screen.getByText(/Société en base TTC/)).toBeInTheDocument();
  });
  it('the month asked, each line in words, the server amounts, an unknown source as sent; no total', async () => {
    const { user, calls } = renderAt('/a/comptabilite/rapport-taxes');
    const lines = await screen.findByRole('region', { name: 'TVA du mois' });
    expect(within(lines).getByText('Factures clients')).toBeInTheDocument();
    expect(within(lines).getByText('Factures fournisseurs')).toBeInTheDocument();
    expect(within(lines).getByText('new_kind')).toBeInTheDocument();
    expect(within(lines).getAllByRole('row')).toHaveLength(4);
    expect(flat(lines)).toContain(money(100000));
    expect(flat(lines)).toContain('5,5 %');
    const settled = screen.getByRole('region', { name: 'TVA réglée dans le mois' });
    expect(flat(settled)).toContain(money(80000));
    expect(within(settled).getAllByRole('row')).toHaveLength(2);
    const first = calls(vatSummary.name)[0]!.input as { year: number; month: number };
    expect(first).toEqual(thisMonth());
    await user.click(screen.getByRole('button', { name: 'Mois précédent' }));
    await waitFor(() => expect(calls(vatSummary.name).map((c) => c.input)).toContainEqual(shiftMonth(first, -1)));
  });

  it('a typed year is sent on Enter; a wrong one is said and nothing is sent; the next month stops at December 2100', async () => {
    const { user, calls } = renderAt('/a/comptabilite/rapport-taxes');
    await screen.findByRole('region', { name: 'TVA du mois' });
    const year = screen.getByRole('textbox', { name: 'Année' });
    await user.clear(year);
    await user.type(year, '202');
    expect(year).toHaveValue('202');
    await user.keyboard('{Enter}');
    expect(await screen.findByText('Année entre 2000 et 2100, sur 4 chiffres.')).toBeInTheDocument();
    const before = calls(vatSummary.name).length;
    await user.clear(year);
    await user.type(year, '2100{Enter}');
    await waitFor(() => expect(calls(vatSummary.name).length).toBeGreaterThan(before));
    expect((calls(vatSummary.name).at(-1)!.input as { year: number }).year).toBe(2100);
    await user.selectOptions(screen.getByRole('combobox', { name: 'Mois' }), '12');
    await waitFor(() => expect(calls(vatSummary.name).at(-1)!.input).toEqual({ year: 2100, month: 12 }));
    expect(screen.getByRole('button', { name: 'Mois suivant' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Mois précédent' })).toBeEnabled();
  });

  it('without vat.view the screen is refused and vat.summary never called', async () => {
    const { calls } = renderAt('/a/comptabilite/rapport-taxes', { permissions: ['payments.view', 'supplier_payments.view'] });
    await waitFor(() => expect(document.querySelector('[data-no-access]')).not.toBeNull());
    expect(calls(vatSummary.name)).toHaveLength(0);
  });

  it('a month with nothing says so', async () => {
    renderAt('/a/comptabilite/rapport-taxes', { first: [fixture(vatSummary, { lines: [], settled: [] })] });
    expect(await screen.findByText('Aucune TVA ce mois-ci.')).toBeInTheDocument();
    expect(screen.getByText('Aucun règlement avec TVA ce mois-ci.')).toBeInTheDocument();
  });

  it('a line with null vatRateBp shows the unspecified rate label', async () => {
    renderAt('/a/comptabilite/rapport-taxes', {
      first: [
        fixture(vatSummary, {
          lines: [{ side: 'deductible', source: 'supplier_invoice', vatRateBp: null, baseHtCentimes: 22000, vatCentimes: 3000 }],
          settled: [],
        }),
      ],
    });
    const lines = await screen.findByRole('region', { name: 'TVA du mois' });
    expect(within(lines).getByText('Taux non précisé')).toBeInTheDocument();
    expect(flat(lines)).toContain(money(22000));
    expect(flat(lines)).toContain(money(3000));
  });

  it('A2: every data cell of Rapport de taxes carries its column label for stacked phone cards', async () => {
    renderAt('/a/comptabilite/rapport-taxes');
    const lines = await screen.findByRole('region', { name: 'TVA du mois' });
    const firstRowLabels = [...lines.querySelectorAll('tbody tr:first-child td[data-label]')].map((td) => td.getAttribute('data-label'));
    expect(firstRowLabels).toEqual(['Origine', 'Taux', 'Base HT', 'TVA']);
    const settled = screen.getByRole('region', { name: 'TVA réglée dans le mois' });
    const settledLabels = [...settled.querySelectorAll('tbody tr:first-child td[data-label]')].map((td) => td.getAttribute('data-label'));
    expect(settledLabels).toEqual(['TVA']);
  });

  it('D4: shows yellow notes above TVA réglée dans le mois for payments on pre-Mosaid opening invoices and supplier bills (even when settled VAT is empty)', async () => {
    renderAt('/a/comptabilite/rapport-taxes', {
      first: [
        fixture(vatSummary, {
          lines: [],
          settled: [],
          openingSettled: [
            { side: 'collected', count: 2, totalCentimes: 125_000 },
            { side: 'deductible', count: 1, totalCentimes: 80_000 },
          ],
        }),
      ],
    });
    const settled = await screen.findByRole('region', { name: 'TVA réglée dans le mois' });
    const notes = settled.querySelectorAll('.o-rp-opening-note');
    expect(notes).toHaveLength(2);
    expect(flat(notes[0] as HTMLElement)).toBe("1 250,00 DH encaissés ce mois sur des factures d'avant Mosaid : TVA non calculée ici, à vérifier avec votre comptable.");
    expect(flat(notes[1] as HTMLElement)).toBe("800,00 DH réglés ce mois sur des factures fournisseurs d'avant Mosaid : TVA non calculée ici, à vérifier avec votre comptable.");
  });

  it('F5: hides opening note when totalCentimes is negative or zero', async () => {
    renderAt('/a/comptabilite/rapport-taxes', {
      first: [
        fixture(vatSummary, {
          lines: [],
          settled: [],
          openingSettled: [
            { side: 'collected', count: 0, totalCentimes: -50_000 },
            { side: 'deductible', count: 0, totalCentimes: 0 },
          ],
        }),
      ],
    });
    const settled = await screen.findByRole('region', { name: 'TVA réglée dans le mois' });
    expect(settled.querySelectorAll('.o-rp-opening-note')).toHaveLength(0);
  });
});

describe('UX-07(a): Balance âgée Arabic RTL filter chips', () => {
  afterEach(async () => {
    await setLanguage('fr');
  });

  it('labels an empty customer balance in Arabic', async () => {
    await setLanguage('ar');
    renderAt('/a/comptabilite/balance-clients', { first: [fixture(receivablesAging, [])] });
    expect(await screen.findByText('لا توجد أي ذمم زبناء مدينة في هذا التاريخ.')).toBeInTheDocument();
  });

  it('uses explicit Arabic labels أكثر من 60 يوماً and أكثر من 90 يوماً (no mirrored < / >) with Western digits', async () => {
    await setLanguage('ar');
    const c1 = { ...row(ID.atlas, 'شركة الشمال', 50000), d1To30Centimes: 5000, d31To60Centimes: 0, d61To90Centimes: 0, d90PlusCentimes: 0 };
    const c2 = { ...row(ID.nameless, 'مؤسسة المغرب', 80000), d1To30Centimes: 0, d31To60Centimes: 10000, d61To90Centimes: 25000, d90PlusCentimes: 0 };
    const c3 = { ...row(ID.bois, 'شركة الجنوب', 40000), d1To30Centimes: 0, d31To60Centimes: 0, d61To90Centimes: 0, d90PlusCentimes: 30000 };

    const { user } = renderAt('/a/comptabilite/balance-clients', { first: [fixture(receivablesAging, [c1, c2, c3])] });
    await screen.findByRole('link', { name: 'شركة الشمال' });

    const filterGroup = screen.getByRole('group', { name: 'تصفية حسب التأخير' });
    const chips = within(filterGroup).getAllByRole('button').map((b) => b.textContent?.trim());
    expect(chips).toEqual(['الكل', 'متأخر', 'أكثر من 60 يوماً', 'أكثر من 90 يوماً']);
    for (const label of chips) {
      expect(label).not.toMatch(/[<>]/);
      expect(label).not.toMatch(/[٠-٩]/);
    }

    const bodyNames = () => [...screen.getByRole('table').querySelectorAll('tbody tr td:first-child')].map((td) => td.textContent?.trim());
    await user.click(within(filterGroup).getByRole('button', { name: 'أكثر من 60 يوماً' }));
    expect(bodyNames()).toEqual(['مؤسسة المغرب', 'شركة الجنوب']);
    await user.click(within(filterGroup).getByRole('button', { name: 'أكثر من 90 يوماً' }));
    expect(bodyNames()).toEqual(['شركة الجنوب']);
  });
});
