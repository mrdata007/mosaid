import { describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { auditLot, type Bid } from '../src/marches/audit.js';
import { fitPriors, type Observation } from '../src/marches/priors.js';
import { consultationKey, consultationUrls, harvestPv } from '../src/notices/pv.js';
import { PoliteFetcher } from '../src/notices/fetcher.js';
import { CEILINGS } from '../src/notices/config.js';
import { estimateCentimes } from '../src/marches/amounts.js';

const bid = (name: string, amount: number, winner = false): Bid => ({
  competitorName: name,
  status: 'RETENUE',
  beforeHtCentimes: String(amount),
  afterHtCentimes: null,
  establishedInMorocco: true,
  officialWinner: winner,
});

it('follows published result and PDF links, backs off on a 503 and archives the exact bytes across repeated imports', async () => {
  const key = { org: 'q1s', ref: '979488' };
  const { detail } = consultationUrls(key);
  const result = detail.replace('EntrepriseDetailsConsultation', 'ResultatsPublies');
  const pdfUrl = new URL('/extraits/979488.pdf', detail).href;
  const pdf = await readFile(new URL('./marches/fixtures/extrait.pdf', import.meta.url));
  const detailPage = '<a href="' + result + '">Résultats définitifs</a>';
  const summary = '<a href="' + pdfUrl + '">Extrait du PV</a>';
  const times: number[] = [];
  let now = Date.parse('2026-11-18T00:00:00Z'),
    attempts = 0;
  const fetcher = new PoliteFetcher(
    async (url) => {
      if (url === detail) return new Response(detailPage);
      if (url === pdfUrl) return new Response(Uint8Array.from(pdf));
      if (url === result) {
        times.push(now);
        return attempts++ ? new Response(summary) : new Response('', { status: 503 });
      }
      throw new Error('unexpected_url');
    },
    {
      now: () => new Date(now),
      sleep: async (ms) => {
        now += ms;
      },
    },
    { ...CEILINGS, windowStartHour: 0, windowEndHour: 24 },
    'MosaidBot/test',
  );
  fetcher.setRobots({ rules: [] });
  const dir = await mkdtemp(join(tmpdir(), 'mosaid-pv-'));
  try {
    for (let i = 0; i < 2; i++) {
      expect(
        await harvestPv(fetcher, key, dir, async (exhibits) => {
          expect(exhibits).toHaveLength(1);
          expect(exhibits[0]!.raw.equals(pdf)).toBe(true);
          expect(exhibits[0]!.pv.lots[0]!.audit.divergenceFlag).toBe(true);
        }),
      ).toBe(1);
    }
    expect(times[1]! - times[0]!).toBeGreaterThanOrEqual(2 * CEILINGS.minIntervalMs);
    expect(await readdir(dir)).toHaveLength(3);
    expect(await readFile(join(dir, createHash('sha256').update(pdf).digest('hex') + '.pdf'))).toEqual(pdf);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

describe('reference price and market fit', () => {
  it('reads canonical API decimals and French tender estimates as the same integer centimes', () => {
    expect(estimateCentimes('105000.50')).toBe(10_500_050n);
    expect(estimateCentimes('105 000,50 DH HT')).toBe(10_500_050n);
    expect(() => estimateCentimes('105000.50 TTC')).toThrow();
  });
  it('uses the exact rational P when a rounded centime would change rank one', () => {
    const a = auditLot({ lotNo: 1, estimateHtCentimes: '101', bids: [bid('Low', 99, true), bid('High', 101)] });
    expect(a).toMatchObject({
      referenceHtCentimes: '101',
      numeratorCentimes: '402',
      denominator: 4,
      theoreticalWinners: ['Low'],
      divergenceFlag: false,
    });
  });
  it('recognizes ties and handles a missing result and all-above offers', () => {
    expect(auditLot({ lotNo: 1, estimateHtCentimes: '70', bids: [bid('A', 90), bid('B', 90, true)] })).toMatchObject({
      theoreticalWinners: ['A', 'B'],
      divergenceFlag: false,
    });
    expect(auditLot({ lotNo: 1, estimateHtCentimes: '100', bids: [bid('A', 90)] }).divergenceFlag).toBe(null);
    expect(
      auditLot({
        lotNo: 1,
        estimateHtCentimes: '100',
        awardMethod: 'technical_financial',
        bids: [bid('A', 90), bid('B', 94, true)],
      }),
    ).toMatchObject({ rankingApplicable: false, theoreticalWinners: [], divergenceFlag: null });
  });
  it('shrinks one buyer opening towards peers and learns from fifty independent tenders', () => {
    const row = (org: string, ref: string, mean: number, turnout: number, region = 'r'): Observation => ({
      org,
      ref,
      region,
      estimate: '5000000',
      mean,
      second: mean * mean + 0.0001,
      turnout,
      eligible: turnout,
      outliers: 0,
      financial: turnout,
    });
    const peers = Array.from({ length: 50 }, (_, i) => row('peer', 'p' + i, 0.9, 4));
    const cold = fitPriors(peers, 'buyer', 'r', 5000000n);
    const sparse = fitPriors([...peers, row('buyer', '1', 1.1, 9)], 'buyer', 'r', 5000000n);
    const deep = fitPriors(
      [...peers, ...Array.from({ length: 50 }, (_, i) => row('buyer', 'b' + i, 1.1, 9))],
      'buyer',
      'r',
      5000000n,
    );
    expect(cold.compRatioMean).toBeCloseTo(0.9);
    expect(sparse.compRatioMean!).toBeLessThan(0.94);
    expect(sparse.expectedCompetitorsLambda!).toBeLessThan(5);
    expect(deep.compRatioMean!).toBeGreaterThan(1.07);
    expect(deep.expectedCompetitorsLambda!).toBeGreaterThan(8);
    expect(
      fitPriors([...peers, ...Array(50).fill(row('buyer', 'one', 1.1, 9))], 'buyer', 'r', 5000000n).compRatioMean,
    ).toBeCloseTo(sparse.compRatioMean!);
    expect(fitPriors([], 'x', 'y', 1000n).available).toBe(false);
  });
  it('normalizes only a matching unambiguous portal key', () => {
    const key = { org: 'q1s', ref: '979488' };
    const urls = consultationUrls(key);
    expect(consultationKey({ portalUrl: urls.results })).toEqual(key);
    expect(consultationKey({ orgAcronyme: key.org, refConsultation: key.ref })).toEqual(key);
    expect(() => consultationKey({ portalUrl: urls.detail, orgAcronyme: 'other' })).toThrow();
    expect(() => consultationKey({ portalUrl: urls.detail + '&refConsultation=4' })).toThrow();
  });
});
