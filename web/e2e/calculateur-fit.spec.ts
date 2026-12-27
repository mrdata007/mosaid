// Calculateur de devis, the editor on Ali's real screen (Windows 150 % = 1280 x 631) and on a phone: a line waiting for a
// value shows readable labels (no dark-red fill), the warning speaks the input's own words (never `par_piece`), and the
// page never scrolls sideways with the side panel (Ajouter au devis, Marge, Plus d'options) in view.
// Invented fixtures; bounding boxes and text only, so no screenshot baseline is added or changed.
import { calcGet, calcQuotePreview, mePermissions, type CalcEstimate } from '@erp/contract';
import { fixture } from '../src/api/transport';
import { companyServer, planFixtures } from '../src/apps/fixtures';
import { expect, test, type Page } from './settled';
import { mockApi, signedIn } from './mock-api';

const ID = '00000000-0000-4000-8000-0000000ca1c1';
const SEC = '00000000-0000-4000-8000-0000000ca1c2';
const L = (n: number) => `00000000-0000-4000-8000-0000000ca1d${n}`;

const line = (o: Record<string, unknown>) => ({
  id: L(1), sectionId: SEC, position: 1, kind: 'material', costCategory: 'material', label: 'Tôle pliée', unit: 'kg', itemId: null, itemName: null,
  libraryRowId: null, libraryRowCode: null, rateId: null, rateKey: null, libraryKey: null, inputs: {}, inputLabels: {}, refValues: {},
  qtyTyped: '120', qtyFormula: null, qtyOrigin: 'typed', wasteBp: 0, step: null, publishes: null, publishesBasis: 'net', percentBase: null,
  qtyNet: '120', qty: '120', state: 'active', errorCode: null, errorDetail: null, costMissing: false,
  unitCostCentimes: 1040, costBasis: 1, costSource: 'factory', costSourceAt: null, costSourceRef: null, percentBp: null, rateBp: null,
  costCentimes: 124_800, priceCentimes: 156_000, manufactured: false, ...o,
});

const ESTIMATE = {
  id: ID, rootId: ID, version: 1, revision: 4, title: 'Hangar 20 × 40', customerId: null, customerName: null, templateKey: 'charpente', templateVersion: 1,
  picture: 'charpente', origin: 'calculateur', state: 'draft', status: 'draft', frozen: false, frozenAt: null, quoteId: null, quoteStatus: null, quoteNumber: null,
  openQuotes: 0, openQuoteIds: [], quoteOutOfDate: false, pricingMode: 'margin', discountBp: 0, priceRounding: 0, vatRateBp: 2000, customerMode: 'by_section',
  customerLabel: null, customerUnit: null, customerQtyFrom: null, keyUnit: null, rateKeys: [], variables: [], groups: [],
  sections: [{ id: SEC, groupId: null, position: 1, title: 'Structure', mode: 'lines', priceNo: null, unit: null, qty: null, customerMode: 'detail', customerUnit: null,
    customerQtyFrom: null, vatRateBp: null, rateBp: null, unitCostCentimes: null, costCentimes: 124_800, unitPriceCentimes: null, priceCentimes: 156_000 }],
  lines: [
    line({}),
    // waiting for a value: the formula needs « Unités par pièce » (internal key par_piece)
    line({ id: L(2), position: 2, kind: 'material', label: 'Boulons', unit: 'u', qtyTyped: null, qtyFormula: 'pieces * par_piece', qtyOrigin: 'formula',
      inputs: { par_piece: null }, inputLabels: { par_piece: { fr: 'Unités par pièce', ar: 'وحدات لكل قطعة', unit: 'u' } },
      qty: null, qtyNet: null, state: 'error', errorCode: 'missing_input', errorDetail: 'par_piece', unitCostCentimes: 250, costCentimes: null, priceCentimes: null }),
    line({ id: L(3), position: 3, kind: 'labour', costCategory: 'labour', label: 'Soudure', unit: 'h', qtyTyped: null, qtyFormula: 'pieces * heures_piece', qtyOrigin: 'formula',
      inputs: { heures_piece: null }, inputLabels: { heures_piece: { fr: 'Heures par pièce', ar: 'ساعات لكل قطعة', unit: 'h' } },
      qty: null, qtyNet: null, state: 'error', errorCode: 'missing_input', errorDetail: 'heures_piece', unitCostCentimes: 18_000, costCentimes: null, priceCentimes: null }),
  ],
  published: {}, linesToFix: 2, costsMissing: 0, canPrice: true, canSell: true, priceAsked: false, rateBp: 2000, targetHtCentimes: null, costCentimes: 124_800, priceCentimes: 156_000,
  minMarginBp: 1500, minJobPriceCentimes: null, quoteHtCentimes: null,
} as unknown as CalcEstimate;

const CODES = ['calc.use', 'calc.save', 'calc.price', 'calc.templates', 'costs.view', 'sales.manage'];

// what « Ajouter au devis » will say: long descriptions on purpose (the side panel must wrap them, never grow)
const PREVIEW = {
  lines: [
    { position: 1, description: 'Fourniture et pose de charpente métallique galvanisée, assemblage boulonné compris, 20 × 40 m', qty: '1', unitCode: 'forfait', unitId: null, listUnitPriceCentimes: 1_560_000, discountBp: 0, vatRateBp: 2000, htCentimes: 1_560_000, costCentimes: 1_248_000, sectionId: SEC, lineId: null },
    { position: 2, description: 'Soudure-sur-site-avec-contrôle-qualité-et-rapport-complet', qty: '16', unitCode: 'h', unitId: null, listUnitPriceCentimes: 22_500, discountBp: 500, vatRateBp: 2000, htCentimes: 342_000, costCentimes: 288_000, sectionId: SEC, lineId: null },
  ],
  count: 2, costCentimes: 1_536_000, basePriceCentimes: 1_902_000, htCentimes: 1_902_000, vatCentimes: 380_400, ttcCentimes: 2_282_400, exact: false, targetHtCentimes: null,
  marginBp: 2000, markupBp: 2500, belowMinimumMargin: false, belowMinimumPrice: false, blockers: ['lines_to_fix'],
  checks: [{ code: 'line_to_fix', lineId: L(2), sectionId: SEC }, { code: 'line_to_fix', lineId: L(3), sectionId: SEC }],
};

async function open(page: Page, query = '') {
  await mockApi(page, {
    routes: signedIn,
    ops: [fixture(mePermissions, CODES), ...companyServer(), ...planFixtures(), fixture(calcGet, ESTIMATE), fixture(calcQuotePreview, PREVIEW)],
  });
  await page.goto(`/a/calculateur/calculs?id=${ID}${query}`);
  await expect(page.locator('.o-state--loading')).toHaveCount(0);
}

const WAITING = '.o-calc-line[data-state="error"], .o-calc-lc[data-state="error"]';

/** Desktop shows every step at once; the phone wizard opens on the measures (none here), so the lines are already there. */
async function toLines(page: Page) {
  await expect(page.locator(WAITING).first()).toBeVisible();
}

for (const lang of ['fr', 'ar'] as const) {
  test(`Calculateur editor, a line waiting for a value (${lang}): readable, human words, nothing clipped or sideways`, async ({ page }) => {
    await open(page, lang === 'ar' ? '&lang=ar' : '');
    await toLines(page);

    const target = page.viewportSize()!.width < 768 ? 48 : 36;
    for (const selector of ['input.o-calc-title', '.o-calc-section__head input']) {
      const field = page.locator(selector).first();
      await expect(field).toBeVisible();
      expect((await field.boundingBox())!.height, selector).toBeGreaterThanOrEqual(target);
    }

    // human words, never an internal key
    const lines = page.locator('.o-calc-lines, .o-calc-lcs').first();
    const text = (await lines.innerText()).normalize('NFC');
    expect(text).not.toContain('par_piece');
    expect(text).not.toContain('heures_piece');
    expect(text).not.toMatch(/\b[a-z]+_[a-z_]+\b/);
    const warn = lang === 'ar' ? ['وحدات لكل قطعة', 'ساعات لكل قطعة'] : ['Valeur à saisir : Unités par pièce', 'Valeur à saisir : Heures par pièce'];
    for (const w of warn) expect(text).toContain(w);
    if (lang === 'ar') expect(text).not.toMatch(/[٠-٩]/);

    // the page does not scroll sideways
    const dims = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, cw: document.documentElement.clientWidth, bsw: document.body.scrollWidth }));
    expect(dims.sw).toBeLessThanOrEqual(dims.cw);
    expect(dims.bsw).toBeLessThanOrEqual(dims.cw);

    // the side panel (Ajouter au devis, Marge, Plus d'options): every visible child sits inside the viewport and its own box
    const bad = await page.evaluate(() => {
      const vw = document.documentElement.clientWidth;
      const out: string[] = [];
      const side = document.querySelector('.o-calc-desk__side');
      for (const el of Array.from(document.querySelectorAll<HTMLElement>('.o-calc-desk__side, .o-calc-desk__side *'))) {
        const r = el.getBoundingClientRect();
        if (r.width === 0 || r.height === 0) continue;
        if (r.left < -0.5 || r.right > vw + 0.5) out.push(`${el.tagName}.${el.className} outside viewport ${Math.round(r.left)}..${Math.round(r.right)} of ${vw}`);
        if (side && el !== side) {
          const s = side.getBoundingClientRect();
          if (r.left < s.left - 0.5 || r.right > s.right + 0.5) out.push(`${el.tagName}.${el.className} outside side panel`);
        }
        if (el.scrollWidth > el.clientWidth + 1 && getComputedStyle(el).overflowX !== 'visible' && el.tagName !== 'INPUT') out.push(`${el.tagName}.${el.className} text clipped`);
      }
      return out;
    });
    expect(bad).toEqual([]);
  });
}

// the page stays inside the window from a small laptop to a wide screen (the side panel stacks under 1100 px)
test('Calculateur editor: no sideways scroll from 1000 to 1440 px, side panel inside the window', async ({ page }, info) => {
  test.skip(info.project.name !== 'desktop', 'desktop widths');
  await open(page);
  await toLines(page);
  for (const width of [1440, 1280, 1180, 1100, 1000]) {
    await page.setViewportSize({ width, height: 631 });
    const r = await page.evaluate(() => {
      const side = document.querySelector('.o-calc-desk__side')?.getBoundingClientRect();
      return { sw: document.documentElement.scrollWidth, cw: document.documentElement.clientWidth, right: side?.right ?? 0 };
    });
    expect(r.sw, `scrollWidth at ${width}`).toBeLessThanOrEqual(r.cw);
    expect(r.right, `side panel right edge at ${width}`).toBeLessThanOrEqual(r.cw);
  }
});

// WCAG AA (4.5:1) for every small label on a waiting line, on both themes
for (const theme of ['light', 'dark'] as const) {
  test(`Calculateur editor: a waiting line keeps AA contrast on its small labels (${theme})`, async ({ page }) => {
    await open(page);
    if (theme === 'dark') await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'dark'));
    await toLines(page);
    const worst = await page.locator(WAITING).first().evaluate((el) => {
      const ctx = document.createElement('canvas').getContext('2d')!;
      // any CSS colour (rgb, color-mix, color()) -> [r, g, b, a] through the canvas
      const rgba = (c: string): number[] => {
        ctx.clearRect(0, 0, 1, 1);
        ctx.fillStyle = '#000';
        ctx.fillStyle = c;
        ctx.fillRect(0, 0, 1, 1);
        const d = ctx.getImageData(0, 0, 1, 1).data;
        return [d[0]!, d[1]!, d[2]!, d[3]! / 255];
      };
      const lum = ([r, g, b]: number[]) => {
        const f = (v: number) => { const x = v / 255; return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4; };
        return 0.2126 * f(r!) + 0.7152 * f(g!) + 0.0722 * f(b!);
      };
      const bgOf = (n: Element): number[] => {
        for (let e: Element | null = n; e; e = e.parentElement) {
          const c = rgba(getComputedStyle(e).backgroundColor);
          if (c[3]! > 0.99) return c;
        }
        return [255, 255, 255, 1];
      };
      let min = 21;
      let seen = 0;
      for (const n of Array.from(el.querySelectorAll<HTMLElement>('.o-calc-kind, .o-calc-help, .o-calc-unit, .o-calc-source, .o-calc-note'))) {
        if (!n.innerText.trim()) continue;
        seen += 1;
        const a = lum(rgba(getComputedStyle(n).color));
        const b = lum(bgOf(n));
        min = Math.min(min, (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05));
      }
      return seen > 0 ? min : 0;
    });
    expect(worst).toBeGreaterThanOrEqual(4.5);
  });
}

for (const lang of ['fr', 'ar'] as const) {
  for (const theme of ['light', 'dark'] as const) {
    test('Price and quote action · ' + lang + ' · ' + theme, async ({ page }) => {
      await page.emulateMedia({ colorScheme: theme });
      const estimate = {
        ...ESTIMATE, lines: [ESTIMATE.lines[0]!], linesToFix: 0,
        customerName: 'Résidences Atlas et Aménagement du Littoral SARL',
        priceCentimes: 12_600_000_000, costCentimes: 10_080_000_000,
      };
      const preview = {
        ...PREVIEW, exact: true, count: 1, costCentimes: estimate.costCentimes,
        lines: [{ ...PREVIEW.lines[0]!, htCentimes: estimate.priceCentimes, listUnitPriceCentimes: estimate.priceCentimes }],
        htCentimes: estimate.priceCentimes, basePriceCentimes: estimate.priceCentimes,
        ttcCentimes: 15_120_000_000, vatCentimes: 2_520_000_000, checks: [], blockers: [],
      };
      await mockApi(page, { routes: signedIn, ops: [fixture(mePermissions, CODES),
        ...companyServer(), ...planFixtures(), fixture(calcGet, estimate), fixture(calcQuotePreview, preview)] });
      await page.goto(`/a/calculateur/calculs?id=${ID}&lang=${lang}`);
      const phone = page.viewportSize()!.width < 768;
      const steps = page.locator('.o-calc-steps button');
      // the Résultat step by its name: a model without rates has no « Tarifs » step (no empty screen)
      if (phone) await steps.filter({ hasText: lang === 'ar' ? 'النتيجة' : 'Résultat' }).click();
      const price = page.locator('.o-calc-bigprice__value');
      await expect(price).toContainText(/126\s*000\s*000,00/);
      await expect(page.locator('html')).toHaveAttribute('dir', lang === 'ar' ? 'rtl' : 'ltr');
      await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
      await page.evaluate(() => document.fonts.ready);
      await expect(price).toBeInViewport({ ratio: 1 });
      expect(await price.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
      if (phone) await steps.last().click();
      const action = page.locator('.o-calc-make button');
      await expect(action).toBeEnabled();
      await expect(action).toHaveCount(1);
      await expect(action).toBeInViewport({ ratio: 1 });
      expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
    });
  }
}
