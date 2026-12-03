// W5-4 Web UI tests: BidPriceCard (TENDER_FORM Summary/Lots/Bordereau + NOTICE_FORM),
// Indicatif badge, legal safe band bar, n<3 guardrail, weak sample badge, costs.view wall,
// manual public result dialog, ResultPanel PV + manual buttons, and FR + AR RTL parity.
import {
  companyBidPriceHelpStatus,
  companySetBidPriceHelp,
  mePermissions,
  tenderHistoryAddPublic,
  tendersBidPriceHelp,
  type OpOutput,
} from '@erp/contract';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, describe, expect, it } from 'vitest';
import { createQueryClient } from '../../../api/query';
import { fixture, fixtureTransport, type FixtureEntry } from '../../../api/transport';
import { SessionGate } from '../../../auth/SessionGate';
import '../../../i18n/ns/marches';
import { setLanguage } from '../../../i18n';
import { appRoutes } from '../../../router';
import { ShellConfigProvider, type ViewRenderers } from '../../../shell/context';
import { FormView } from '../../../views/form/FormView';
import { KanbanView } from '../../../views/kanban/KanbanView';
import { ListView } from '../../../views/list/ListView';
import { chatterServer } from '../../chatter-fixtures';
import { companyServer } from '../../fixtures';
import { APPS } from '../../registry';
import { barScale, bidZone, publicResultDraft, publicResultInput, ratioPctText, signedPctText } from '../bid-price-logic';
import { AddPublicResultButton, BidPriceCard, BidPriceHelpSwitch } from '../bid-price';
import { marchesServer, ROLE_CODES, tenderId } from '../fixtures';
import { noticeId, noticesServer } from '../notice-fixtures';

type HelpData = OpOutput<typeof tendersBidPriceHelp>;

const VIEWS: ViewRenderers = {
  list: (p) => <ListView {...p} />,
  kanban: (p) => <KanbanView {...p} />,
  form: (p) => (p.action.form && p.recordId ? <FormView def={p.action.form} recordId={p.recordId} /> : null),
};

const SAMPLE_HELP: HelpData = {
  enabled: true,
  indicative: true,
  band: {
    status: 'ok',
    nature: 'travaux',
    estimateCentimes: 10_000_000,
    lowPct: -20,
    highPct: 20,
    lowCentimes: 8_000_000,
    highCentimes: 12_000_000,
    validFrom: '2023-09-01',
    sourceText: 'Décret n° 2-22-431 du 8 mars 2023, art. 43-44 (travaux : -20 % / +20 %)',
  },
  comparables: {
    n: 3,
    confidence: 'faible',
    hasRange: true,
    messageCode: 'weak_sample',
    clipped: false,
    p25Ratio: 0.88,
    medianRatio: 0.9,
    p75Ratio: 0.92,
    p25Pct: -12,
    medianPct: -10,
    p75Pct: -8,
    p25Centimes: 8_800_000,
    medianCentimes: 9_000_000,
    p75Centimes: 9_200_000,
    lots: [
      {
        id: '00000000-0000-4000-8000-000000000101',
        source: 'pv',
        lotLabel: 'Lot 1 — Voirie',
        reference: 'AO-PV-1',
        buyerName: 'Commune Fictive',
        awardDate: '2026-06-10',
        estimateCentimes: 10_000_000,
        winningCentimes: 9_000_000,
        winningPctOfEstimate: 90,
        deltaPct: -10,
        winnerName: 'Entreprise PV Fictive',
        score: 85,
      },
      {
        id: '00000000-0000-4000-8000-000000000102',
        source: 'public_manual',
        lotLabel: 'Lot 2 — Trottoirs',
        reference: 'AO-PUB-2',
        buyerName: 'Commune Fictive',
        awardDate: '2026-05-01',
        estimateCentimes: 10_000_000,
        winningCentimes: 8_600_000,
        winningPctOfEstimate: 86,
        deltaPct: -14,
        winnerName: null,
        score: 70,
      },
      {
        id: '00000000-0000-4000-8000-000000000103',
        source: 'tender',
        lotLabel: 'Voirie tranche 1',
        reference: 'AO-OWN-3',
        buyerName: 'Commune Fictive',
        awardDate: '2026-04-01',
        estimateCentimes: 10_000_000,
        winningCentimes: 9_400_000,
        winningPctOfEstimate: 94,
        deltaPct: -6,
        winnerName: null,
        score: 70,
      },
    ],
  },
  ourBidCentimes: 9_100_000,
  costFloorCentimes: 9_500_000,
  belowCost: true,
  canSeeCosts: true,
};

function renderWithSession(node: React.ReactElement, entries: FixtureEntry[], role: keyof typeof ROLE_CODES = 'owner') {
  const codes = ROLE_CODES[role];
  const transport = fixtureTransport([fixture(mePermissions, [...codes]), ...companyServer(), ...entries], {
    'GET /v1/web/session': { status: 200, body: { state: 'signed_in', displayName: 'Samir' } },
  });
  const router = createMemoryRouter([{ path: '/', element: node }], { initialEntries: ['/'] });
  render(
    <SessionGate transport={transport} queryClient={createQueryClient()}>
      <ShellConfigProvider apps={APPS} views={VIEWS}>
        <RouterProvider router={router} />
      </ShellConfigProvider>
    </SessionGate>,
  );
  return { user: userEvent.setup(), calls: (name: string) => transport.calls.filter((c) => c.name === name) };
}

function renderAppAt(path: string, overrides: FixtureEntry[], role: keyof typeof ROLE_CODES = 'owner') {
  const codes = ROLE_CODES[role];
  const mp = marchesServer({ codes });
  const ns = noticesServer({ codes, mp });
  const overrideNames = new Set(overrides.map((e) => e.op.name));
  const base = [...ns.entries, ...mp.entries].filter((e) => !overrideNames.has(e.op.name));
  const transport = fixtureTransport(
    [fixture(mePermissions, [...codes]), ...companyServer(), ...base, ...overrides, ...chatterServer().entries],
    {
      'GET /v1/web/session': { status: 200, body: { state: 'signed_in', displayName: 'Samir' } },
    },
  );
  const router = createMemoryRouter(appRoutes(), { initialEntries: [path] });
  render(
    <SessionGate transport={transport} queryClient={createQueryClient()}>
      <ShellConfigProvider apps={APPS} views={VIEWS}>
        <RouterProvider router={router} />
      </ShellConfigProvider>
    </SessionGate>,
  );
  return { user: userEvent.setup(), calls: (name: string) => transport.calls.filter((c) => c.name === name) };
}

afterEach(async () => {
  await setLanguage('fr');
});

describe('W5-4 pure logic', () => {
  it('computes bar scale, bid zone, percentages, and validates manual public results', () => {
    const scale = barScale(SAMPLE_HELP)!;
    expect(scale.pos(8_000_000)).toBeGreaterThan(0);
    expect(scale.pos(8_000_000)).toBeLessThan(scale.pos(10_000_000));
    expect(scale.pos(10_000_000)).toBeLessThan(scale.pos(12_000_000));
    expect(scale.pos(12_000_000)).toBeLessThan(100);

    expect(bidZone(SAMPLE_HELP)).toBe('safe');
    expect(bidZone({ ...SAMPLE_HELP, ourBidCentimes: 7_999_999 })).toBe('too_low');
    expect(bidZone({ ...SAMPLE_HELP, ourBidCentimes: 12_000_001 })).toBe('too_high');
    expect(signedPctText(-20)).toBe('−20 %');
    expect(signedPctText(20)).toBe('+20 %');
    expect(ratioPctText(88.5)).toBe('88,5 %');

    const bad = publicResultInput(publicResultDraft());
    expect(bad.ok).toBe(false);

    const good = publicResultInput({
      ...publicResultDraft(),
      decidedOn: '15/06/2026',
      buyerName: 'Commune Fictive',
      object: 'Voirie lot 1',
      estimate: '100 000',
      winning: '90 000',
      lotNo: '1',
    });
    expect(good).toEqual({
      ok: true,
      input: expect.objectContaining({
        decidedOn: '2026-06-15',
        nature: 'travaux',
        estimateCentimes: 10_000_000,
        winningAmountCentimes: 9_000_000,
        lotNo: 1,
      }),
    });
  });
});

describe('W5-4 BidPriceCard UI', () => {
  it('renders nothing when switch is OFF', async () => {
    renderWithSession(<BidPriceCard tenderId={tenderId(1)} />, [
      fixture(tendersBidPriceHelp, {
        enabled: false,
        indicative: true,
        band: null,
        comparables: null,
        ourBidCentimes: null,
        costFloorCentimes: null,
        belowCost: false,
        canSeeCosts: false,
      }),
    ]);
    await waitFor(() => expect(screen.queryByTestId('bid-price-indicative')).toBeNull());
  });

  it('shows Indicatif, legal band, weak sample badge, past range, comparables list, and Sous votre coût only with costs.view', async () => {
    renderWithSession(<BidPriceCard tenderId={tenderId(1)} />, [fixture(tendersBidPriceHelp, SAMPLE_HELP)]);
    await screen.findByTestId('bid-price-indicative');
    expect(screen.getByTestId('bid-price-indicative')).toHaveTextContent('Indicatif');
    expect(screen.getByTestId('bid-price-past-range')).toBeInTheDocument();
    expect(screen.getByTestId('bid-price-weak-badge')).toHaveTextContent('Faible');
    expect(screen.getByTestId('bid-price-below-cost')).toHaveTextContent('Sous votre coût');
    expect(screen.getByText('3 marchés comparables')).toBeInTheDocument();
    expect(screen.getByText(/Entreprise PV Fictive/)).toBeInTheDocument();
    expect(document.body.textContent ?? '').not.toMatch(/marches:/);
  });

  it('hides cost floor & Sous votre coût without costs.view, and hides range when n < 3', async () => {
    const noCostInsufficient: HelpData = {
      ...SAMPLE_HELP,
      canSeeCosts: false,
      costFloorCentimes: null,
      belowCost: false,
      comparables: {
        ...SAMPLE_HELP.comparables!,
        n: 2,
        confidence: 'insufficient',
        hasRange: false,
        messageCode: 'insufficient_comparables',
        p25Ratio: null,
        medianRatio: null,
        p75Ratio: null,
        p25Pct: null,
        medianPct: null,
        p75Pct: null,
        p25Centimes: null,
        medianCentimes: null,
        p75Centimes: null,
        lots: SAMPLE_HELP.comparables!.lots.slice(0, 2),
      },
    };
    renderWithSession(<BidPriceCard tenderId={tenderId(1)} />, [fixture(tendersBidPriceHelp, noCostInsufficient)], 'checker');
    await screen.findByTestId('bid-price-insufficient');
    expect(screen.getByTestId('bid-price-insufficient')).toHaveTextContent('Pas assez de marchés comparables');
    expect(screen.queryByTestId('bid-price-past-range')).toBeNull();
    expect(screen.queryByTestId('bid-price-below-cost')).toBeNull();
    expect(screen.queryByTestId('bid-price-cost-marker')).toBeNull();
  });

  it('renders cleanly in Arabic RTL with zero raw keys and LTR <bdi> runs for numbers/dates', async () => {
    await setLanguage('ar');
    renderWithSession(<BidPriceCard tenderId={tenderId(1)} />, [fixture(tendersBidPriceHelp, SAMPLE_HELP)]);
    await screen.findByTestId('bid-price-indicative');
    expect(document.documentElement.dir).toBe('rtl');
    expect(screen.getByTestId('bid-price-indicative')).toHaveTextContent('تقديري');
    expect(screen.getByTestId('bid-price-below-cost')).toHaveTextContent('أقل من تكلفتكم');
    expect(document.querySelectorAll('bdi[dir="ltr"]').length).toBeGreaterThan(0);
    expect(document.body.textContent ?? '').not.toMatch(/marches:/);
  });

  it('submits manual public award result via tender_history.add_public and toggles owner switch', async () => {
    const { user, calls } = renderWithSession(
      <>
        <AddPublicResultButton prefill={{ nature: 'travaux', buyerName: 'Commune Fictive', object: 'Voirie lot 1', estimateCentimes: 10_000_000 }} />
        <BidPriceHelpSwitch />
      </>,
      [
        fixture(tenderHistoryAddPublic, { id: '00000000-0000-4000-8000-000000000999' }),
        fixture(companyBidPriceHelpStatus, { on: false, enabled: false, inPlan: true, isOwner: true }),
        fixture(companySetBidPriceHelp, { on: true }),
      ],
    );
    await user.click(await screen.findByRole('button', { name: 'Ajouter un résultat' }));
    await user.type(screen.getByLabelText(/Date d'attribution/i), '15/06/2026');
    await user.type(screen.getByLabelText(/Montant attribué/i), '90 000');
    await user.click(screen.getByRole('button', { name: 'Enregistrer le résultat' }));
    await waitFor(() => expect(calls('tender_history.add_public')).toHaveLength(1));

    await user.click(screen.getByRole('button', { name: 'Activer' }));
    await waitFor(() => expect(calls('company.set_bid_price_help')).toHaveLength(1));
  });

  it('renders BidPriceCard on TENDER_FORM (Summary, Lots, Bordereau) and NOTICE_FORM, plus PV + manual buttons on ResultPanel', async () => {
    const { user } = renderAppAt(`/a/marches/appels-offres/${tenderId(4)}`, [fixture(tendersBidPriceHelp, SAMPLE_HELP)]);
    await screen.findByTestId('bid-price-indicative');

    await user.click(screen.getByRole('tab', { name: /Lots/i }));
    await screen.findByTestId('bid-price-indicative');

    await user.click(screen.getByRole('tab', { name: /Bordereau/i }));
    await screen.findByTestId('bid-price-indicative');

    await user.click(screen.getByRole('tab', { name: /Résultat/i }));
    expect(await screen.findByRole('button', { name: 'Importer un extrait de PV' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Ajouter un résultat' })).toBeInTheDocument();
  });

  it('renders BidPriceCard on NOTICE_FORM', async () => {
    renderAppAt(`/a/marches/avis/${noticeId(1)}`, [fixture(tendersBidPriceHelp, { ...SAMPLE_HELP, ourBidCentimes: null, costFloorCentimes: null, belowCost: false, canSeeCosts: false })]);
    await screen.findByTestId('bid-price-indicative');
  });
});
