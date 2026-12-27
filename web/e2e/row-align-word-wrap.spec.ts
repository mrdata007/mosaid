// Two visual bugs Ali saw on the live app (2026-12-18), checked by geometry and text only (no screenshot baseline):
// (1) Calculateur de devis, the lines table: a line's name box sits on the same row as its quantity, unit and price, at
//     every desk width (768 to 1280 px), French and Arabic;
// (2) the Bureau « Accès rapide » tiles and the app tiles under them never cut a word in the middle (« Utilisateur / s »),
//     from 320 to 1920 px, French and Arabic: a label wraps between words only and never spills out of its tile.
// Set ROWFIX_SHOTS=<folder> to also save pictures of both screens there (before / after review).
import { calcGet, calcQuotePreview, mePermissions, type CalcEstimate } from '@erp/contract';
import { fixture } from '../src/api/transport';
import { companyServer, planFixtures } from '../src/apps/fixtures';
import { PERMISSION_CODES } from '../src/apps/permissions';
import { expect, test, type Page } from './settled';
import { mockApi, signedIn } from './mock-api';

const SHOTS = process.env.ROWFIX_SHOTS;

const ID = '00000000-0000-4000-8000-0000000ca2c1';
const SEC = '00000000-0000-4000-8000-0000000ca2c2';
const L = (n: number) => `00000000-0000-4000-8000-0000000ca2d${n}`;

const line = (o: Record<string, unknown>) => ({
  id: L(1), sectionId: SEC, position: 1, kind: 'material', costCategory: 'material', label: 'Fourniture', unit: 'u', itemId: null, itemName: null,
  libraryRowId: null, libraryRowCode: null, rateId: null, rateKey: null, libraryKey: null, inputs: {}, inputLabels: {}, refValues: {},
  qtyTyped: '1', qtyFormula: null, qtyOrigin: 'template', wasteBp: 0, step: null, publishes: null, publishesBasis: 'net', percentBase: null,
  qtyNet: '1', qty: '1', state: 'active', errorCode: null, errorDetail: null, costMissing: false,
  unitCostCentimes: 1040, costBasis: 1, costSource: null, costSourceAt: null, costSourceRef: null, percentBp: null, rateBp: null,
  costCentimes: 1040, priceCentimes: 1300, manufactured: false, ...o,
});

// the picture: « Fourniture » (u) and « Main-d'œuvre » (h), both « Modèle » and « Prix manquant », the first one manufactured
const ESTIMATE = {
  id: ID, rootId: ID, version: 1, revision: 2, title: 'Portail coulissant', customerId: null, customerName: null, templateKey: 'atelier', templateVersion: 1,
  picture: 'atelier', origin: 'calculateur', state: 'draft', status: 'draft', frozen: false, frozenAt: null, quoteId: null, quoteStatus: null, quoteNumber: null,
  openQuotes: 0, openQuoteIds: [], quoteOutOfDate: false, pricingMode: 'margin', discountBp: 0, priceRounding: 0, vatRateBp: 2000, customerMode: 'by_section',
  customerLabel: null, customerUnit: null, customerQtyFrom: null, keyUnit: null, rateKeys: [], variables: [], groups: [],
  sections: [{ id: SEC, groupId: null, position: 1, title: 'Fabrication', mode: 'lines', priceNo: null, unit: null, qty: null, customerMode: 'detail', customerUnit: null,
    customerQtyFrom: null, vatRateBp: null, rateBp: null, unitCostCentimes: null, costCentimes: 1040, unitPriceCentimes: null, priceCentimes: 1300 }],
  lines: [
    line({ unitCostCentimes: null, costCentimes: null, priceCentimes: null, costMissing: true, manufactured: true }),
    line({ id: L(2), position: 2, kind: 'labour', costCategory: 'labour', label: 'Main-d\'œuvre', unit: 'h', unitCostCentimes: null, costCentimes: null, priceCentimes: null, costMissing: true }),
    line({ id: L(3), position: 3, label: 'Tube carré 40 × 40 galvanisé', unit: 'm', qtyOrigin: 'typed', costSource: 'typed', qtyTyped: '12', qty: '12', qtyNet: '12', costCentimes: 12_480, priceCentimes: 15_600 }),
  ],
  published: {}, linesToFix: 0, costsMissing: 2, canPrice: true, canSell: true, priceAsked: false, rateBp: 2000, targetHtCentimes: null, costCentimes: 12_480, priceCentimes: 15_600,
  minMarginBp: 1500, minJobPriceCentimes: null, quoteHtCentimes: null,
} as unknown as CalcEstimate;

const PREVIEW = {
  lines: [], count: 0, costCentimes: 0, basePriceCentimes: 0, htCentimes: 0, vatCentimes: 0, ttcCentimes: 0, exact: false, targetHtCentimes: null,
  marginBp: 2000, markupBp: 2500, belowMinimumMargin: false, belowMinimumPrice: false, blockers: ['costs_missing'], checks: [],
};

const CODES = ['calc.use', 'calc.save', 'calc.price', 'calc.templates', 'costs.view', 'sales.manage'];

async function shot(page: Page, name: string) {
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}.png`, fullPage: false });
}

/** Characters where a line of text starts inside a word (the char before the break is neither a space nor a hyphen). */
async function midWordBreaks(page: Page, selector: string): Promise<string[]> {
  return page.locator(selector).evaluateAll((els) => {
    const out: string[] = [];
    for (const el of els) {
      const r = el.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) continue;
      const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
      const chars: { ch: string; top: number }[] = [];
      for (let n = walker.nextNode(); n; n = walker.nextNode()) {
        const text = n.textContent ?? '';
        for (let i = 0; i < text.length; i++) {
          const range = document.createRange();
          range.setStart(n, i);
          range.setEnd(n, i + 1);
          const rects = range.getClientRects();
          if (rects.length === 0) continue;
          chars.push({ ch: text[i]!, top: Math.round(rects[0]!.top) });
        }
      }
      for (let i = 1; i < chars.length; i++) {
        const prev = chars[i - 1]!;
        const cur = chars[i]!;
        if (Math.abs(cur.top - prev.top) > 2 && !/\s/.test(cur.ch) && !/[\s\-‐]/.test(prev.ch)) {
          out.push(`« ${(el.textContent ?? '').trim()} » cut after « ${chars.slice(0, i).map(c => c.ch).join('').trim()} »`);
          break;
        }
      }
      if (el.scrollWidth > el.clientWidth + 1) out.push(`« ${(el.textContent ?? '').trim()} » spills out (${el.scrollWidth} > ${el.clientWidth})`);
    }
    return out;
  });
}

// Under 64rem of table the name has its own row, so it is read whole (UI round 11, M1); the figures stay on one level.
test.describe('calculator lines: quantity, unit and price on one level, the name whole', () => {
  test.skip(({ isMobile }) => isMobile, 'the desk table; the phone shows one card per line');
  for (const lang of ['fr', 'ar'] as const) {
    for (const width of [768, 830, 900, 1024, 1100, 1180, 1280, 1440, 1920]) {
      test(`${lang} · ${width} px`, async ({ page }) => {
        await page.setViewportSize({ width, height: 900 });
        await mockApi(page, {
          routes: signedIn,
          ops: [fixture(mePermissions, CODES), ...companyServer(), ...planFixtures(), fixture(calcGet, ESTIMATE), fixture(calcQuotePreview, PREVIEW)],
        });
        await page.goto(`/a/calculateur/calculs?id=${ID}${lang === 'ar' ? '&lang=ar' : ''}`);
        await expect(page.locator('.o-state--loading')).toHaveCount(0);
        const rows = page.locator('.o-calc-line[role="row"]:not(.o-calc-line--head)');
        await expect(rows).toHaveCount(3);
        await page.evaluate(() => document.fonts.ready);
        if (width === 830 || width === 1100) {
          await rows.first().scrollIntoViewIfNeeded();
          await shot(page, `calc-${lang}-${width}`);
        }
        const report = await rows.evaluateAll((list) => list.map((row) => {
          const mid = (sel: string) => {
            const el = row.querySelector<HTMLElement>(sel);
            if (!el) return null;
            const r = el.getBoundingClientRect();
            return Math.round((r.top + r.height / 2) * 10) / 10;
          };
          const name = row.querySelector<HTMLInputElement>('.o-calc-line__label > input')!;
          return {
            cut: name.scrollWidth - name.clientWidth,
            narrow: row.closest('.o-calc-lines')!.clientWidth < 64 * parseFloat(getComputedStyle(document.documentElement).fontSize),
            name: mid('.o-calc-line__label > input'),
            qty: mid('.o-calc-line__qty input'),
            unit: mid('.o-calc-line__qty .o-calc-unit'),
            price: mid('.o-calc-line__cost input'),
          };
        }));
        for (const r of report) {
          expect(r.name, JSON.stringify(r)).not.toBeNull();
          expect(r.cut, JSON.stringify(r)).toBeLessThanOrEqual(1);
          if (r.narrow) expect(r.name!, JSON.stringify(r)).toBeLessThan(r.qty!);
          else expect(Math.abs(r.qty! - r.name!), `qty vs name ${JSON.stringify(r)}`).toBeLessThanOrEqual(2);
          for (const k of ['unit', 'price'] as const) {
            expect(r[k], `${k} ${JSON.stringify(r)}`).not.toBeNull();
            expect(Math.abs(r[k]! - r.qty!), `${k} vs qty ${JSON.stringify(r)}`).toBeLessThanOrEqual(2);
          }
        }
        // the page never scrolls sideways
        const dims = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, cw: document.documentElement.clientWidth }));
        expect(dims.sw).toBeLessThanOrEqual(dims.cw);
      });
    }
  }
});

test.describe('tiles never cut a word in the middle', () => {
  for (const lang of ['fr', 'ar'] as const) {
    for (const width of [320, 375, 768, 1024, 1180, 1280, 1440, 1600, 1920]) {
      test(`Accès rapide and app tiles · ${lang} · ${width} px`, async ({ page, isMobile }) => {
        test.skip(isMobile && width > 390, 'the phone project runs the phone widths (touch, mobile viewport)');
        await page.setViewportSize({ width, height: 900 });
        await mockApi(page, { permissions: [...PERMISSION_CODES] });
        await page.goto(`/apps?lang=${lang}`);
        const tiles = page.locator('.mo-launch a');
        await expect(tiles.first()).toBeVisible();
        expect(await tiles.count()).toBeGreaterThanOrEqual(4);
        await page.evaluate(() => document.fonts.ready);
        if (width === 375 || width === 1280) await shot(page, `tiles-${lang}-${width}`);
        expect(await midWordBreaks(page, '.mo-launch a > span')).toEqual([]);
        expect(await midWordBreaks(page, '.o-apps .o-app__caption')).toEqual([]);
        // the band stays inside the page
        const dims = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, cw: document.documentElement.clientWidth }));
        expect(dims.sw).toBeLessThanOrEqual(dims.cw);
        const band = await page.locator('.mo-launch').evaluate((el) => {
          const b = el.getBoundingClientRect();
          return Array.from(el.querySelectorAll('a')).every((a) => { const r = a.getBoundingClientRect(); return r.left >= b.left - 0.5 && r.right <= b.right + 0.5; });
        });
        expect(band).toBe(true);
        if (width === 1280 || width === 375) {
          await page.emulateMedia({ colorScheme: 'dark' });
          await shot(page, `tiles-${lang}-${width}-dark`);
          expect(await midWordBreaks(page, '.mo-launch a > span')).toEqual([]);
        }
      });
    }
  }
});
