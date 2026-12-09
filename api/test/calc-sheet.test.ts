// Unit & layout regression tests for the internal Calculateur sheet PDF (api/src/pdf/calc-sheet.ts).
import type { CalcEstimate } from '@erp/contract';
import { describe, expect, it } from 'vitest';
import { renderSheet, type SheetDoc } from '../src/pdf/calc-sheet.js';
import { pdfPages, pdfTextLayer } from './pdf-text.js';

function sampleEstimate(over: Partial<CalcEstimate> = {}): CalcEstimate {
  const secId = '11111111-1111-4111-8111-111111111111';
  const lineId = '22222222-2222-4222-8222-222222222222';
  return {
    id: '00000000-0000-4000-8000-000000000001',
    rootId: '00000000-0000-4000-8000-000000000001',
    version: 1,
    revision: 1,
    title: 'Gros œuvre villa',
    customerId: null,
    customerName: 'Client Test',
    templateKey: 'libre',
    templateVersion: 1,
    picture: null,
    origin: 'scratch',
    state: 'draft',
    status: 'draft',
    frozen: false,
    frozenAt: null,
    quoteId: null,
    quoteStatus: null,
    quoteNumber: null,
    openQuotes: 0,
    openQuoteIds: [],
    quoteOutOfDate: false,
    pricingMode: 'margin',
    discountBp: 0,
    priceRounding: 0,
    vatRateBp: 2000,
    customerMode: 'by_section',
    customerLabel: null,
    customerUnit: null,
    customerQtyFrom: null,
    keyUnit: null,
    rateKeys: [],
    variables: [],
    groups: [],
    sections: [
      {
        id: secId,
        groupId: null,
        position: 1,
        title: 'Maçonnerie',
        mode: 'lines',
        priceNo: '1.1',
        unit: null,
        qty: null,
        qtyTyped: null,
        qtyFormula: null,
        customerMode: 'detail',
        customerLabel: null,
        rateBp: 2000,
        costCentimes: 1000000,
        unitCostCentimes: null,
        priceCentimes: 1250000,
      },
    ],
    lines: [
      {
        id: lineId,
        sectionId: secId,
        position: 1,
        kind: 'item',
        label: 'Béton B25',
        itemId: null,
        supplierId: null,
        unit: 'm3',
        qtyTyped: '10',
        qtyFormula: null,
        qty: '10',
        inputs: {},
        wasteBp: 0,
        percentOf: null,
        percentBp: null,
        unitCostCentimes: 100000,
        unitCostSource: 'typed',
        costCentimes: 1000000,
        rateBp: 2000,
        priceCentimes: 1250000,
        publishAs: null,
        publishNet: false,
        state: 'ok',
        errorCode: null,
        costMissing: false,
      },
    ],
    published: {},
    linesToFix: 0,
    costsMissing: 0,
    canPrice: true,
    canSell: true,
    priceAsked: false,
    rateBp: 2000,
    targetHtCentimes: null,
    costCentimes: 1000000,
    priceCentimes: 1250000,
    minMarginBp: 1500,
    minJobPriceCentimes: null,
    quoteHtCentimes: 1250000,
    ...over,
  } as CalcEstimate;
}

function positionedRuns(buf: Buffer) {
  const decodeWin = (hexes: string[]) => hexes.map((h) => Buffer.from(h, 'hex').toString('latin1')).join('');
  return [...buf.toString('latin1').matchAll(/1 0 0 1 ([\d.]+) ([\d.]+) Tm\n\/F\d+ [\d.]+ Tf\n\[((?:<[0-9a-fA-F]*>\s*-?[\d.]*\s*)+)\] TJ/g)].map(
    (m) => ({
      x: Number(m[1]),
      y: Number(m[2]),
      text: decodeWin([...m[3]!.matchAll(/<([0-9a-fA-F]*)>/g)].map((h) => h[1]!)),
    }),
  );
}

describe('calc-sheet PDF layout', () => {
  it('margin mode renders "Marge sur le prix de vente" on one line without colliding with "Remise: 0 %" (#510)', async () => {
    const doc: SheetDoc = {
      lang: 'fr',
      company: { name: 'BTP Atlas SARL', lines: [] },
      estimate: sampleEstimate({ pricingMode: 'margin', discountBp: 0 }),
      indicators: { htCentimes: 1250000, marginBp: 2000, markupBp: 2500, belowMinimumMargin: false },
      minMarginBp: 1500,
      editedAt: new Date('2026-12-09T10:00:00Z'),
    };
    const buf = await renderSheet(doc);
    expect(pdfPages(buf)).toBe(1);
    const runs = positionedRuns(buf);
    const modeLabel = runs.find((r) => r.text === 'Méthode');
    const modeVal = runs.find((r) => r.text === 'Marge sur le prix de vente');
    const remiseLabel = runs.find((r) => r.text === 'Remise');
    const remiseVal = runs.find((r) => r.text === '0 %');
    expect(modeLabel).toBeDefined();
    expect(modeVal, 'Marge sur le prix de vente should not wrap').toBeDefined();
    expect(remiseLabel).toBeDefined();
    expect(remiseVal).toBeDefined();
    // Same row for Méthode and its value; Remise sits cleanly below with >= 13 pt vertical spacing (PDF y increases upward).
    expect(Math.abs(modeLabel!.y - modeVal!.y)).toBeLessThan(1);
    expect(modeVal!.y - remiseLabel!.y).toBeGreaterThanOrEqual(13);
    expect(modeVal!.y - remiseVal!.y).toBeGreaterThanOrEqual(13);
  });

  it('dynamically advances y when an indicator value wraps onto multiple lines', async () => {
    const doc: SheetDoc = {
      lang: 'fr',
      company: { name: 'BTP Atlas SARL', lines: [] },
      estimate: sampleEstimate({
        pricingMode: 'margin',
        targetHtCentimes: 1200000,
        priceRounding: 100,
        keyUnit: { unit: 'mètre carré habitable livré clés en main', from: 'surface' },
        published: { surface: '100' },
      }),
      indicators: { htCentimes: 1250000, marginBp: 2000, markupBp: 2500, belowMinimumMargin: false },
      minMarginBp: 1500,
      editedAt: new Date('2026-12-09T10:00:00Z'),
    };
    const buf = await renderSheet(doc);
    expect(pdfPages(buf)).toBe(1);
    const runs = positionedRuns(buf);
    const keyLabel = runs.find((r) => r.text === 'Prix par unité clé');
    const tableHead = runs.find((r) => r.text === 'Désignation');
    expect(keyLabel).toBeDefined();
    expect(tableHead).toBeDefined();
    const wrappedKeyRuns = runs.filter((r) => r.y <= keyLabel!.y + 1 && r.y > tableHead!.y && r.x < 300);
    const lowestKeyY = Math.min(...wrappedKeyRuns.map((r) => r.y));
    expect(lowestKeyY - tableHead!.y).toBeGreaterThanOrEqual(10);
  });

  it('Arabic margin mode renders cleanly on one page', async () => {
    const doc: SheetDoc = {
      lang: 'ar',
      company: { name: 'شركة الأطلس', lines: [] },
      estimate: sampleEstimate({ pricingMode: 'margin', discountBp: 0 }),
      indicators: { htCentimes: 1250000, marginBp: 2000, markupBp: 2500, belowMinimumMargin: false },
      minMarginBp: 1500,
      editedAt: new Date('2026-12-09T10:00:00Z'),
    };
    const buf = await renderSheet(doc);
    expect(pdfPages(buf)).toBe(1);
    const text = pdfTextLayer(buf);
    expect(text).toContain('الطريقة');
    expect(text).toContain('الهامش');
    expect(text).toContain('التخفيض');
  });
});
