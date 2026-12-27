// G1 (UI review 2026-11-30, lead decision "money is never truncated; columns hide before money does"): four lists
// at Ali's ~894 px window and on a 375 px phone, in French and Arabic (RTL), with invented data: the page never
// scrolls sideways, every amount is drawn whole inside its cell (no ellipsis), names and status labels wrap instead
// of being cut, and the named cases of the review: Lots "Produit", Balance âgée "Effets en cours".
// Fit checks as Accueil's (commit 20d91f72): measured boxes, and the amount's width within 0.56 em per character.
import { payablesAging, receivablesAging } from '@erp/contract';
import { fixture, type FixtureEntry } from '../src/api/transport';
import { PERMISSION_CODES } from '../src/apps/permissions';
import { crmServer } from '../src/apps/crm/fixtures';
import { marchesServer } from '../src/apps/marches/fixtures';
import { INV_ITEMS, inventaireServer } from '../src/apps/inventaire/fixtures';
import { l3Server } from '../src/apps/inventaire/l3.fixtures';
import { CHAR_EM } from '../src/views/list/fit';
import { expect, test, type Page } from './settled';
import { defaultOps, mockApi } from './mock-api';

// Messages (1628) is off until an owner turns it on: the saved pictures show the bar without it (overflow-sweep holds it).
const ALL = PERMISSION_CODES.filter((c) => !c.startsWith('team_chat.'));

/** Balance âgée: 8- and 10-digit amounts in every bucket, one long company name (invented). */
const AGING = (
  [
    ['Coopérative Agricole du Souss', 98_765_432_10, 50_000_000_00, 20_000_000_00, 10_000_000_00, 8_765_432_10, 10_000_000_00, 3_000_000_00, 1_000_000_00, 500_000_00],
    ['Établissements Ben Salah et Fils Import Export', 2_366_351_245, 1_200_000_00, 345_678_90, 98_765_43, 12_345_67, 1_234_567_89, 456_789_01, 23_456_78, 9_876_54],
    ['Atelier Atlas', 12_345_67, 0, 12_345_67, 0, 0, 0, 0, 0, 0],
  ] as const
).map(([partnerName, t, nd, a, b, c, d, pending, unallocated, credit], i) => ({
  partnerId: `00000000-0000-4000-8000-0000000071${String(i).padStart(2, '0')}`,
  partnerName,
  totalOpenCentimes: t,
  notDueCentimes: nd,
  d1To30Centimes: a,
  d31To60Centimes: b,
  d61To90Centimes: c,
  d90PlusCentimes: d,
  pendingInstrumentsCentimes: pending,
  unallocatedCentimes: unallocated,
  creditCentimes: credit,
}));

async function open(page: Page, path: string, lang: 'fr' | 'ar', mine: FixtureEntry[] = []) {
  const names = new Set(mine.map((e) => e.op.name));
  await mockApi(page, { permissions: ALL, ops: [...mine, ...defaultOps({ permissions: ALL }).filter((e) => !names.has(e.op.name))] });
  await page.goto(`${path}${path.includes('?') ? '&' : '?'}lang=${lang}`);
  await expect(page.locator('html')).toHaveAttribute('dir', lang === 'ar' ? 'rtl' : 'ltr');
  await page.waitForLoadState('networkidle');
  await expect(page.locator('.o-state--loading')).toHaveCount(0);
  await page.evaluate(() => document.fonts.ready);
}

/** The page and its scrolling content never scroll sideways. */
async function noSidewaysScroll(page: Page, what: string) {
  const over = await page.evaluate(() => {
    const content = document.querySelector<HTMLElement>('.o-content');
    const boxes = [document.documentElement, ...(content ? [content] : []), ...document.querySelectorAll<HTMLElement>('.o-list__scroll, .o-pf-scroll')];
    return Math.max(...boxes.map((b) => b.scrollWidth - b.clientWidth));
  });
  expect(over, `${what}: sideways overflow (px)`).toBeLessThanOrEqual(1);
}

/** Every amount is whole (digits, comma, two decimals, DH), inside its cell and the screen, no ellipsis, within 0.56 em per character. */
async function moneyWhole(page: Page, what: string, scope = '.o-list') {
  const money = await page.locator(`${scope} .mo-money`).evaluateAll((els) =>
    els.map((el) => {
      const cell = el.closest('td, th') as HTMLElement;
      const a = el.getBoundingClientRect();
      const b = cell.getBoundingClientRect();
      return {
        // an Arabic amount is isolated left to right (U+2066 ... U+2069): not part of what is read
        text: (el.textContent ?? '').replace(/[\u2066-\u2069]/g, '').trim(),
        inCell: a.left >= b.left - 1 && a.right <= b.right + 1,
        onScreen: a.left >= -1 && a.right <= innerWidth + 1,
        ellipsis: getComputedStyle(cell).textOverflow === 'ellipsis' && getComputedStyle(cell).overflow !== 'visible' && cell.scrollWidth > cell.clientWidth + 1,
        width: a.width,
        font: parseFloat(getComputedStyle(el).fontSize),
      };
    }),
  );
  expect(money.length, `${what}: amounts drawn`).toBeGreaterThan(0);
  for (const m of money) {
    expect(m.text, `${what}: ${m.text} whole`).toMatch(/^-?\d{1,3}(\s\d{3})*,\d{2}\sDH$/u);
    expect(m.inCell, `${what}: ${m.text} inside its cell`).toBe(true);
    expect(m.onScreen, `${what}: ${m.text} on screen`).toBe(true);
    expect(m.ellipsis, `${what}: ${m.text} not cut`).toBe(false);
    expect(m.width, `${what}: ${m.text} within ${CHAR_EM} em per character`).toBeLessThanOrEqual(m.text.length * CHAR_EM * m.font + 1);
  }
}

/** Badges and header labels are never cut sideways; a wrapped text shows all its lines. */
async function labelsWhole(page: Page, what: string) {
  const cut = await page.evaluate(() => {
    const out: string[] = [];
    for (const el of document.querySelectorAll<HTMLElement>('.o-list .o-badge, .o-list .o-list__label, .o-list td[data-wrap] > :first-child')) {
      if (el.scrollWidth > el.clientWidth + 1 || el.scrollHeight > el.clientHeight + 1) out.push((el.textContent ?? '').trim());
    }
    return out;
  });
  expect(cut, `${what}: cut labels`).toEqual([]);
}

for (const lang of ['fr', 'ar'] as const) {
  test(`Purchase references, dates and one-line statuses (${lang})`, async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await open(page, '/a/achats/demandes?view=list', lang);
    const table = page.locator('.o-list');
    await expect(table.getByRole('row', { name: /BCF-2026-0041/ })).toBeVisible();
    for (const col of ['number', 'orderDate']) {
      const head = table.locator(`thead [data-col="${col}"]`);
      // only amounts and quantities are at the end: a reference or a date shares the start edge with its heading
      await expect(head).toHaveCSS('text-align', 'start');
      await expect(head.getByRole('button')).toHaveCSS('justify-content', 'start');
      const cell = table.locator(`tbody td[data-col="${col}"]`).filter({ hasText: /[0-9]/ }).first();
      await expect(cell).toHaveCSS('font-variant-numeric', 'tabular-nums');
      await expect(cell).toHaveCSS('text-align', 'start');
      const value = cell.locator(col === 'number' ? 'bdi' : '.o-cell__date');
      await expect(value).toHaveCSS('direction', 'ltr');
      await expect(value).toHaveCSS('unicode-bidi', 'isolate');
    }
    const statuses = table.locator('[data-col="status"] .o-badge');
    await expect(statuses.first()).toBeVisible();
    const wraps = await statuses.evaluateAll(badges => badges.filter(badge => {
      const style = getComputedStyle(badge);
      const padding = parseFloat(style.paddingBlockStart) + parseFloat(style.paddingBlockEnd);
      return badge.clientHeight > parseFloat(style.lineHeight) + padding + 1;
    }).map(b => b.textContent));
    expect(wraps).toEqual([]);
    await noSidewaysScroll(page, lang);
    await moneyWhole(page, lang);
    await labelsWhole(page, lang);
  });
}

const CASES = [
  { name: 'Lots', path: '/a/inventaire/lots', mine: () => [...l3Server().entries, ...inventaireServer().entries], money: false },
  { name: 'Factures clients', path: '/a/comptabilite/factures', mine: () => [], money: true },
  { name: 'Commandes fournisseurs', path: '/a/achats/bons?view=list', mine: () => [], money: true },
  { name: 'Pipeline CRM', path: '/a/crm/pipeline?view=list', mine: () => crmServer().entries, money: true },
] as const;

for (const width of [894, 375] as const) {
  test.describe(`G1 lists at ${width} px`, () => {
    test.use({ viewport: { width, height: 812 } });
    test.beforeEach(({ isMobile }) => test.skip(isMobile !== (width === 375), width === 375 ? 'phone frame only' : 'desktop frame only'));

    for (const lang of ['fr', 'ar'] as const) {
      for (const c of CASES) {
        test(`${c.name}: no sideways scroll, nothing cut (${lang})`, async ({ page }) => {
          await open(page, c.path, lang, c.mine());
          await expect(page.locator('tr.o-list__row').first()).toBeVisible();
          await noSidewaysScroll(page, `${c.name} ${lang}`);
          await labelsWhole(page, `${c.name} ${lang}`);
          if (c.money) await moneyWhole(page, `${c.name} ${lang}`);
          // the record itself is always there (the first column never hides); a phone's cards have no column heads
          await expect(page.locator(width === 375 ? 'tr.o-list__row td[data-col]' : 'thead th[data-col]').first()).toBeVisible();
        });
      }

      test(`Lots "Produit": the whole code and name, wrapped not cut (${lang})`, async ({ page }) => {
        await open(page, '/a/inventaire/lots', lang, [...l3Server().entries, ...inventaireServer().entries]);
        const items = page.locator('td[data-col="item"]');
        await expect(items.first()).toBeVisible();
        const fullNames = INV_ITEMS.map(item => `${item.code} ${item.name}`);
        for (const cell of await items.all()) {
          // A labelled phone card puts the field label before the value. Desktop may put other fields below it.
          const name = cell.locator(width === 375 ? ':scope > .o-list__value' : ':scope > :first-child');
          await expect(name).toBeVisible();
          const text = await name.innerText();
          expect(fullNames).toContain(text);
          if (width !== 375) await expect(cell).toHaveAttribute('title', text);
          const box = await name.evaluate((el) => ({ h: el.scrollHeight - el.clientHeight, w: el.scrollWidth - el.clientWidth }));
          expect(box.h, `${text} no hidden line`).toBeLessThanOrEqual(1);
          expect(box.w, `${text} not cut sideways`).toBeLessThanOrEqual(1);
        }
      });

      test(`Balance âgée: "Effets en cours" and every amount readable, no sideways scroll (${lang})`, async ({ page }) => {
        await open(page, '/a/comptabilite/balance-clients', lang, [fixture(receivablesAging, AGING), fixture(payablesAging, AGING)]);
        const table = page.locator('table.o-rp-aging');
        await expect(table).toBeVisible();
        await noSidewaysScroll(page, `balance ${lang}`);
        await moneyWhole(page, `balance ${lang}`, '.o-rp-aging');
        const pending = lang === 'fr' ? 'Effets en cours' : null;
        // each partner's pending instruments: its amount is on screen, with its label when the table is stacked
        const cells = table.locator('tbody td[data-label]:nth-child(8)');
        await expect(cells).toHaveCount(AGING.length);
        for (const cell of await cells.all()) {
          const box = (await cell.boundingBox())!;
          expect(box.x).toBeGreaterThanOrEqual(0);
          expect(box.x + box.width).toBeLessThanOrEqual(width + 1);
          if (pending) await expect(cell).toHaveAttribute('data-label', pending);
        }
        // the scroll hint is gone: there is nothing to scroll
        await expect(page.locator('.o-pf-aging-help')).toBeHidden();
      });
    }
  });
}

// UI audit 2026-12-01 MOS-UI-001 / 002 (measured on main): at 1280 the Client / Fournisseur / Acheteur header was 0 px
// wide, at 768 also the Numéro / Fournisseur / Produit one, rows 350-701 px tall. The column that names the record keeps
// its floor, no header collapses, a row stays a few lines high, and a name that wraps keeps its full text as title.
const AUDIT = [
  { name: 'Factures clients (Comptabilité)', path: '/a/comptabilite/factures', mine: () => [] as FixtureEntry[] },
  { name: 'Factures fournisseurs', path: '/a/comptabilite/factures-fournisseurs', mine: () => [] as FixtureEntry[] },
  { name: 'Factures clients (Ventes)', path: '/a/ventes/factures', mine: () => [] as FixtureEntry[] },
  { name: 'Commandes fournisseurs', path: '/a/achats/bons?view=list', mine: () => [] as FixtureEntry[] },
  { name: 'Demandes de prix', path: '/a/achats/demandes?view=list', mine: () => [] as FixtureEntry[] },
  { name: 'Historique', path: '/a/inventaire/historique', mine: () => [...l3Server().entries, ...inventaireServer().entries] },
  { name: 'Cautions', path: '/a/marches/cautions?view=list', mine: () => marchesServer().entries },
] as const;

for (const width of [1280, 768] as const) {
  test.describe(`G1 lists at ${width} px (UI audit MOS-UI-001)`, () => {
    test.use({ viewport: { width, height: 800 } });
    test.beforeEach(({ isMobile }) => test.skip(isMobile, 'desktop frame only'));

    for (const lang of ['fr', 'ar'] as const) {
      for (const c of AUDIT) {
        test(`${c.name}: the record's column keeps its floor, no header collapses, rows stay short (${lang})`, async ({ page }) => {
          await open(page, c.path, lang, c.mine());
          await expect(page.locator('tr.o-list__row').first()).toBeVisible();
          await noSidewaysScroll(page, `${c.name} ${lang}`);
          await labelsWhole(page, `${c.name} ${lang}`);
          const heads = await page.locator('table.o-list thead th[data-col]').evaluateAll((els) =>
            els.map((el) => ({ col: el.getAttribute('data-col'), width: el.getBoundingClientRect().width, cut: el.scrollWidth > el.clientWidth + 1 })),
          );
          expect(heads.length, `${c.name}: columns drawn`).toBeGreaterThan(1);
          for (const h of heads) {
            expect(h.width, `${c.name} ${lang}: ${h.col} header width`).toBeGreaterThanOrEqual(40);
            expect(h.cut, `${c.name} ${lang}: ${h.col} header cut`).toBe(false);
          }
          // the first column names the record: at least 6 em, its text whole on at most two lines, the rest in its title
          const first = page.locator('tr.o-list__row > td:nth-child(2)');
          const minFirst = await first.evaluateAll((els) => Math.min(...els.map((el) => el.getBoundingClientRect().width)));
          expect(minFirst, `${c.name} ${lang}: first column width`).toBeGreaterThanOrEqual(6 * 14);
          for (const cell of (await first.all()).slice(0, 5)) {
            const name = cell.locator(':scope > :first-child');
            const box = await name.evaluate((el) => ({ h: el.scrollHeight - el.clientHeight, w: el.scrollWidth - el.clientWidth }));
            expect(box.h, `${c.name} ${lang}: name has no hidden line`).toBeLessThanOrEqual(1);
            expect(box.w, `${c.name} ${lang}: name not cut sideways`).toBeLessThanOrEqual(1);
          }
          // a row stays a few lines high (the audit measured 350-701 px): the name on two lines at most, and what the
          // columns that went say under it
          const tallest = await page.locator('tr.o-list__row').evaluateAll((els) => Math.max(...els.map((el) => el.getBoundingClientRect().height)));
          expect(tallest, `${c.name} ${lang}: tallest row`).toBeLessThanOrEqual(130);
          if ((await page.locator('.o-list .mo-money').count()) > 0) await moneyWhole(page, `${c.name} ${lang}`);
        });
      }
    }
  });
}

test.describe('G1 baselines', () => {
  test('Lots and Balance âgée at 894 px (FR), Bons de commande (AR)', async ({ page, isMobile }) => {
    test.skip(isMobile, 'desktop frame only');
    await page.setViewportSize({ width: 894, height: 760 });
    await open(page, '/a/inventaire/lots', 'fr', [...l3Server().entries, ...inventaireServer().entries]);
    await expect(page.locator('tr.o-list__row').first()).toBeVisible();
    await expect(page).toHaveScreenshot('g1-lots-894.png');
    await open(page, '/a/comptabilite/balance-clients', 'fr', [fixture(receivablesAging, AGING), fixture(payablesAging, AGING)]);
    await expect(page.locator('table.o-rp-aging')).toBeVisible();
    await expect(page).toHaveScreenshot('g1-balance-894.png');
    await open(page, '/a/achats/bons?view=list', 'ar');
    await expect(page.locator('tr.o-list__row').first()).toBeVisible();
    await expect(page).toHaveScreenshot('g1-bons-894-ar.png');
  });

  test('Lots and Bons de commande on a phone (FR)', async ({ page, isMobile }) => {
    test.skip(!isMobile, 'phone frame only');
    await page.setViewportSize({ width: 375, height: 812 });
    await open(page, '/a/inventaire/lots', 'fr', [...l3Server().entries, ...inventaireServer().entries]);
    await expect(page.locator('tr.o-list__row').first()).toBeVisible();
    await expect(page).toHaveScreenshot('g1-lots-375.png');
    await open(page, '/a/achats/bons?view=list', 'fr');
    await expect(page.locator('tr.o-list__row').first()).toBeVisible();
    await expect(page).toHaveScreenshot('g1-bons-375.png');
  });
});
