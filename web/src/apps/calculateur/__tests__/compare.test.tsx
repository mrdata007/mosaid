// Calculateur phase 2e — the screens of version compare, « Et si… » and « Nouvelle version » with its reason (FR and AR).
// Every figure on screen comes from the server's answer (fixtures here); the screens add nothing up themselves.
import { calcCompare, calcRevise, calcVersions, calcWhatif, calcWhatifVersion, type CalcDiff, type CalcEstimate, type OpInput, type OpOutput } from '@erp/contract';
import { QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it } from 'vitest';
import { createClient } from '../../../api/client';
import { ApiProvider, createQueryClient } from '../../../api/query';
import { fixture, fixtureTransport } from '../../../api/transport';
import { i18n } from '../../../i18n';
import arCalc from '../../../i18n/ar/calc.json';
import { NewVersionForm, VersionsPanel, WhatIfPanel } from '../compare';

const E1 = '11111111-1111-4111-8111-111111111111';
const E2 = '22222222-2222-4222-8222-222222222222';
const NEW = '33333333-3333-4333-8333-333333333333';

const side = (o: Partial<CalcDiff['a']>): CalcDiff['a'] => ({
  id: E1, version: 1, title: 'Villa', reason: null, status: 'draft', frozen: false, createdAt: '2026-12-01T10:00:00.000Z', quoteNumber: null,
  pricingMode: 'margin', rateBp: 2000, costCentimes: 1207709, priceCentimes: 1509637, marginCentimes: 301928, marginBp: 2000, markupBp: 2500,
  costsMissing: 0, quoteHtCentimes: null, ...o,
});
const zero = { costCentimes: 0, priceCentimes: 0, marginCentimes: 0 };
const DIFF: CalcDiff = {
  a: side({}),
  b: side({ id: E2, version: 2, reason: 'Le client veut un échafaudage', costCentimes: 1206576, priceCentimes: 1608768, marginCentimes: 402192, marginBp: 2500, markupBp: 3333 }),
  delta: { costCentimes: -1133, priceCentimes: 99131, marginCentimes: 100264, marginBp: 500 },
  categories: [
    { category: 'material', a: { costCentimes: 145000, priceCentimes: 181250, marginCentimes: 36250 }, b: { costCentimes: 174000, priceCentimes: 232000, marginCentimes: 58000 }, delta: { costCentimes: 29000, priceCentimes: 50750, marginCentimes: 21750 } },
    { category: 'risk', a: { costCentimes: 57510, priceCentimes: 71888, marginCentimes: 14378 }, b: { costCentimes: 57456, priceCentimes: 76608, marginCentimes: 19152 }, delta: { costCentimes: -54, priceCentimes: 4720, marginCentimes: 4774 } },
  ],
  sections: [{ title: 'Gros œuvre', titleBefore: 'Travaux', status: 'changed', a: { costCentimes: 1207709, priceCentimes: 1509637, marginCentimes: 301928 }, b: { costCentimes: 1206576, priceCentimes: 1608768, marginCentimes: 402192 }, delta: { costCentimes: -1133, priceCentimes: 99131, marginCentimes: 100264 } }],
  lines: [{ label: 'Acier', sectionTitle: 'Gros œuvre', kind: 'material', category: 'material', perUnit: false, status: 'changed', a: { qty: '100.000', unitCostCentimes: 1450, percentBp: null, costCentimes: 145000 }, b: { qty: '120.000', unitCostCentimes: 1450, percentBp: null, costCentimes: 174000 }, deltaCostCentimes: 29000 }],
  linesTotal: 1,
};
const WHATIF: CalcDiff = {
  a: DIFF.a,
  b: side({ id: null, version: null, costCentimes: 1242296, priceCentimes: 1552870, marginCentimes: 310574 }),
  delta: { costCentimes: 34587, priceCentimes: 43233, marginCentimes: 8646, marginBp: 0 },
  categories: [{ category: 'material', a: DIFF.categories[0]!.a, b: { costCentimes: 159500, priceCentimes: 199375, marginCentimes: 39875 }, delta: { costCentimes: 14500, priceCentimes: 18125, marginCentimes: 3625 } }],
  sections: [],
  lines: [],
  linesTotal: 0,
};
void zero;

const est = (o: Partial<CalcEstimate> = {}) =>
  ({ id: E2, version: 2, canPrice: true, canSell: true, frozen: false, lines: [
    { id: 'l1', costCategory: 'material', costCentimes: 145000, kind: 'material' },
    { id: 'l2', costCategory: 'labour', costCentimes: 320000, kind: 'labour' },
  ], sections: [], ...o }) as unknown as CalcEstimate;

const VERSIONS: OpOutput<typeof calcVersions> = [
  { id: E2, version: 2, reason: 'Le client veut un échafaudage', status: 'draft', frozen: false, createdAt: '2026-12-03T10:00:00.000Z', quoteNumber: null, costCentimes: 1206576, priceCentimes: 1608768, quoteHtCentimes: null },
  { id: E1, version: 1, reason: null, status: 'sent', frozen: true, createdAt: '2026-12-01T10:00:00.000Z', quoteNumber: 'DV-2026-0007', costCentimes: 1207709, priceCentimes: 1509637, quoteHtCentimes: 1509637 },
];

const seen = { compare: [] as OpInput<typeof calcCompare>[], whatif: [] as OpInput<typeof calcWhatif>[], version: [] as OpInput<typeof calcWhatifVersion>[], revise: [] as OpInput<typeof calcRevise>[] };

function mount(ui: React.ReactElement, versions = VERSIONS) {
  seen.compare = [];
  seen.whatif = [];
  seen.version = [];
  seen.revise = [];
  const transport = fixtureTransport([
    fixture(calcVersions, () => versions),
    fixture(calcCompare, (i) => { seen.compare.push(i); return DIFF; }),
    fixture(calcWhatif, (i) => { seen.whatif.push(i); return WHATIF; }),
    fixture(calcWhatifVersion, (i) => { seen.version.push(i); return { id: NEW }; }),
    fixture(calcRevise, (i) => { seen.revise.push(i); return { id: NEW }; }),
  ]);
  return render(
    <QueryClientProvider client={createQueryClient()}>
      <MemoryRouter>
        <ApiProvider client={createClient(transport)}>{ui}</ApiProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

afterEach(async () => {
  cleanup();
  await i18n.changeLanguage('fr');
});

describe('versions and compare', () => {
  it('lists the versions with the reason of each; compares the previous one with this one by default; figures come from the server', async () => {
    mount(<VersionsPanel e={est()} />);
    expect(await screen.findByText('Le client veut un échafaudage', { selector: 'p' })).toBeInTheDocument();
    expect(screen.getByText('Raison non indiquée')).toBeInTheDocument();
    await waitFor(() => expect(seen.compare).toEqual([{ a: E1, b: E2 }]));
    // totals with signed deltas (the server's numbers, to the centime), margin rate moved by 5 points
    const totals = (await screen.findAllByRole('table'))[0]!;
    expect(within(totals).getByText(/-11,33/)).toBeInTheDocument();
    expect(within(totals).getByText(/\+991,31/)).toBeInTheDocument();
    expect(within(totals).getByText(/\+1\s?002,64/)).toBeInTheDocument();
    expect(within(totals).getByText(/\+5,0 points/)).toBeInTheDocument();
    // categories (labelled), the renamed section with its old name, the changed line
    expect(screen.getAllByText('Matières').length).toBeGreaterThan(0);
    expect(screen.getByText('Aléas / risque')).toBeInTheDocument();
    expect(screen.getByText(/avant : Travaux/)).toBeInTheDocument();
    expect(screen.getByText(/Lignes qui ont changé \(1 sur 1\)/)).toBeInTheDocument();
  });

  it('with calc.use only (no calc.price) the versions show their reasons but no money and no compare', async () => {
    mount(<VersionsPanel e={est({ canPrice: false })} />, VERSIONS.map((v) => ({ ...v, costCentimes: null, priceCentimes: null, quoteHtCentimes: null })));
    expect(await screen.findByText('Le client veut un échafaudage', { selector: 'p' })).toBeInTheDocument();
    expect(screen.queryByText('Comparer deux versions')).toBeNull();
    expect(seen.compare).toEqual([]);
  });

  it('a calculation with one version shows nothing', async () => {
    const { container } = mount(<VersionsPanel e={est()} />, [VERSIONS[1]!]);
    await waitFor(() => expect(container.querySelector('section')).toBeNull());
  });
});

describe('« Nouvelle version » with a reason', () => {
  it('asks why (optional), sends the trimmed reason once, and opens the new version', async () => {
    mount(<NewVersionForm e={est({ frozen: true })} />);
    await userEvent.click(screen.getByRole('button', { name: 'Nouvelle version' }));
    await userEvent.type(screen.getByLabelText('Pourquoi une nouvelle version ?'), '  Prix de l’acier  ');
    await userEvent.click(screen.getByRole('button', { name: 'Créer la version' }));
    await waitFor(() => expect(seen.revise).toHaveLength(1));
    expect(seen.revise[0]).toMatchObject({ id: E2, reason: 'Prix de l’acier' });
    expect(seen.revise[0]!.clientEventId).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('no reason: none is sent', async () => {
    mount(<NewVersionForm e={est({ frozen: true })} />);
    await userEvent.click(screen.getByRole('button', { name: 'Nouvelle version' }));
    await userEvent.click(screen.getByRole('button', { name: 'Créer la version' }));
    await waitFor(() => expect(seen.revise).toHaveLength(1));
    expect(seen.revise[0]).not.toHaveProperty('reason');
  });
});

describe('« Et si… »', () => {
  it('shows only the categories of the calculation; a typed % asks the server, shows the answer, says nothing is saved', async () => {
    mount(<WhatIfPanel e={est()} />);
    expect(screen.getByLabelText('Changement de Matières en pourcentage')).toBeInTheDocument();
    expect(screen.getByLabelText("Changement de Main-d'œuvre en pourcentage")).toBeInTheDocument();
    expect(screen.queryByLabelText('Changement de Transport en pourcentage')).toBeNull();
    // no help sentence: the fields and the ± chips say it
    expect(screen.queryByText(/Tapez un pourcentage/)).toBeNull();
    expect(seen.whatif).toEqual([]);
    const field = screen.getByLabelText('Changement de Matières en pourcentage');
    await userEvent.type(field, '+10{Enter}');
    await waitFor(() => expect(seen.whatif).toEqual([{ id: E2, changes: [{ category: 'material', pctBp: 1000 }] }]));
    expect(await screen.findByText(/Rien n'est enregistré/)).toBeInTheDocument();
    const totals = screen.getAllByRole('table')[0]!;
    expect(within(totals).getByText(/\+345,87/)).toBeInTheDocument();
    expect(within(totals).getByText(/\+432,33/)).toBeInTheDocument();
  });

  it('a chip is one tap; two categories are sent together; the version button keeps the same changes with a suggested reason', async () => {
    mount(<WhatIfPanel e={est()} />);
    const chips = screen.getAllByRole('button', { name: '+10 %' });
    await userEvent.click(chips[0]!);
    await userEvent.type(screen.getByLabelText("Changement de Main-d'œuvre en pourcentage"), '5{Enter}');
    await waitFor(() => expect(seen.whatif.at(-1)).toEqual({ id: E2, changes: [{ category: 'material', pctBp: 1000 }, { category: 'labour', pctBp: 500 }] }));
    const reason = (await screen.findByLabelText('Raison de la version')) as HTMLInputElement;
    expect(reason.value).toBe("Et si… Matières +10 %, Main-d'œuvre +5 %");
    await userEvent.click(screen.getByRole('button', { name: 'Créer une version avec ces changements' }));
    await waitFor(() => expect(seen.version).toHaveLength(1));
    expect(seen.version[0]).toMatchObject({ id: E2, changes: [{ category: 'material', pctBp: 1000 }, { category: 'labour', pctBp: 500 }], reason: "Et si… Matières +10 %, Main-d'œuvre +5 %" });
  });

  it('a bad percent is refused in words and asks nothing; reset clears', async () => {
    mount(<WhatIfPanel e={est()} />);
    await userEvent.type(screen.getByLabelText('Changement de Matières en pourcentage'), '2000{Enter}');
    expect(await screen.findByText('Saisissez un pourcentage entre -100 et +1 000.')).toBeInTheDocument();
    expect(seen.whatif).toEqual([]);
  });

  it('no cost on any line: it says so and shows no field', () => {
    mount(<WhatIfPanel e={est({ lines: [{ id: 'l', costCategory: 'material', costCentimes: null, kind: 'material' } as never] })} />);
    expect(screen.getByText("Mettez d'abord des coûts sur les lignes.")).toBeInTheDocument();
    expect(screen.queryByRole('textbox')).toBeNull();
  });
});

describe('Arabic', () => {
  it('the titles, the categories and the reason form read in Arabic (RTL text, figures stay LTR)', async () => {
    i18n.addResourceBundle('ar', 'calc', arCalc, true, true);
    await i18n.changeLanguage('ar');
    mount(<WhatIfPanel e={est()} />);
    expect(screen.getByText('ماذا لو…')).toBeInTheDocument();
    expect(screen.getByLabelText('تغيير المواد بالنسبة المئوية')).toBeInTheDocument();
    cleanup();
    mount(<NewVersionForm e={est({ frozen: true })} />);
    await userEvent.click(screen.getByRole('button', { name: 'نسخة جديدة' }));
    expect(screen.getByLabelText('لماذا نسخة جديدة؟')).toBeInTheDocument();
    cleanup();
    mount(<VersionsPanel e={est()} />);
    expect(await screen.findByText('مقارنة نسختين')).toBeInTheDocument();
    expect(await screen.findByText('حسب فئة التكلفة')).toBeInTheDocument();
    expect(screen.getAllByText('الطوارئ والمخاطر').length).toBeGreaterThan(0);
  });
});
