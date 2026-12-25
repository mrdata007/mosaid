// Accueil (owner home, plan 4b Block 4 L3; Ali decision 19; option A "today first" 2026-12-17) in the built app,
// every op answered by invented fixtures: the owner, a sales person and the Checker see different tiles; a figure
// the server sends as null is never drawn (no 0 in its place); a tile opens its list; "Ouvrir cette page à la
// connexion" makes / land on Accueil after a reload.
import { accountingDashboard, voiceChatStatus } from '@erp/contract';
import { fixture } from '../src/api/transport';
import { expect, test, type Page } from './settled';
import { ACCUEIL_NOW, accueilServer, CHECKER_ONLY, dashboardFor, OWNER, VENTES_ONLY } from '../src/apps/accueil/fixtures';
import { SESSION_PROOF_HEADER } from '../src/onboarding/eligibility';
import { GUIDE_TEST_PROOF, guideServer } from '../src/onboarding/fixtures';
import { defaultOps, mockApi, signedIn, type SeenRequest } from './mock-api';

async function open(page: Page, path: string, permissions: string[]): Promise<SeenRequest[]> {
  await page.clock.setFixedTime(new Date(ACCUEIL_NOW));
  const mine = accueilServer(permissions);
  const names = new Set(mine.map((e) => e.op.name));
  const ops = [...mine, ...defaultOps({ permissions }).filter((e) => !names.has(e.op.name))];
  const seen = await mockApi(page, { ops });
  await page.goto(path);
  return seen;
}

async function settle(page: Page) {
  await page.waitForLoadState('networkidle');
  await expect(page.locator('.o-state--loading')).toHaveCount(0);
  await page.evaluate(() => document.fonts.ready);
}

// option A (2026-12-17): the money row, the waiting cards of Aujourd'hui, then Autres chiffres (calculator figures left out)
const tiles = (page: Page) => page.locator('.o-homepage [data-tile]:not([data-tile^="calc"])');
const ids = async (page: Page) => tiles(page).evaluateAll((els) => els.map((e) => e.getAttribute('data-tile')));
const asked = (seen: SeenRequest[], op: string) => seen.some((r) => r.path === `/v1/op/${op}`);
const voiceOn = fixture(voiceChatStatus, {
  available: true, on: true, isOwner: true, monthSecondsLeft: 1200,
  daySecondsLeft: 300, busy: false, budgetBlocked: false,
});

test.describe('Premiers pas placement', () => {
  const scenarios = [
    { hidden: false, overdue: true },
    { hidden: false, overdue: false },
    { hidden: true, overdue: true },
    { hidden: true, overdue: false },
  ];
  for (const { hidden, overdue } of scenarios) {
    test(`guide ${hidden ? 'hidden' : 'eligible'}, ${overdue ? 'overdue' : 'calm'} Accueil`, async ({ page, isMobile }) => {
      const dashboard = dashboardFor(OWNER);
      if (!overdue && dashboard.sales) dashboard.sales.overdue = { count: 0, centimes: 0 };
      await mockApi(page, {
        permissions: OWNER,
        first: [
          voiceOn,
          fixture(accountingDashboard, dashboard),
          ...accueilServer(OWNER).filter(({ op }) => op !== accountingDashboard),
          ...guideServer({ hidden }),
        ],
        routes: {
          ...signedIn,
          'GET /v1/web/session': {
            status: 200,
            body: { state: 'signed_in', displayName: 'Samir Démo' },
            headers: new Headers({ [SESSION_PROOF_HEADER]: GUIDE_TEST_PROOF }),
          },
        },
      });
      await page.goto('/a/accueil/accueil' + (isMobile ? '?lang=ar' : ''));
      await expect(page.locator('html')).toHaveAttribute('dir', isMobile ? 'rtl' : 'ltr');
      await expect(tiles(page)).toHaveCount(10);
      await settle(page);
      const home = page.locator('.o-homepage');
      const guide = home.locator('.mo-onboarding__card');
      const strip = home.locator('.o-home__today .design-strip');
      const money = home.locator('.o-home__money');
      await expect(guide).toHaveCount(hidden ? 0 : 1);
      await expect(strip).toHaveCount(overdue ? 1 : 0);
      if (overdue) {
        await expect(strip).toHaveAttribute('data-urgent', '');
        await expect(strip.getByRole('link')).toHaveAttribute('href', '/a/comptabilite/factures?f=overdue');
      }
      // the title row, then Premiers pas, then the money row, then Aujourd'hui (the late invoices first)
      const head = (await home.locator('.o-home__head').boundingBox())!;
      const moneyBox = (await money.boundingBox())!;
      const todayBox = (await home.locator('.o-home__today').boundingBox())!;
      expect(head.y + head.height).toBeLessThanOrEqual(moneyBox.y);
      if (!hidden) {
        const guideBox = (await guide.boundingBox())!;
        expect(guideBox.y).toBeGreaterThanOrEqual(head.y + head.height - 1);
        expect(guideBox.y + guideBox.height).toBeLessThan(moneyBox.y);
      }
      expect(moneyBox.y + moneyBox.height).toBeLessThan(todayBox.y);
      if (overdue) {
        const stripBox = (await strip.boundingBox())!;
        const tasks = (await home.locator('.o-home__tasks').boundingBox())!;
        expect(stripBox.y + stripBox.height).toBeLessThan(tasks.y);
      }
      // one column on the phone: the money cards as wide as the page column
      if (isMobile) {
        const homeBox = (await home.boundingBox())!;
        expect(moneyBox.width).toBeCloseTo(homeBox.width, 0);
      }
    });
  }
});

test.describe('M-AC-01 Accueil by right', () => {
  test('owner: the nine tiles, first in the app grid, each figure from the server', async ({ page }) => {
    await open(page, '/', OWNER);
    const first = page.locator('.o-apps > li').first();
    await expect(first).toHaveText('Accueil');
    await first.getByRole('link').click();
    await expect(page).toHaveURL(/\/a\/accueil\/accueil$/);
    await expect(tiles(page)).toHaveCount(10);
    expect(await ids(page)).toEqual(['cash', 'owed', 'owe', 'next', 'check', 'purchases', 'stock', 'tenders', 'sites', 'reco']);
    await expect(page.locator('[data-tile="owed"]')).toContainText('7 factures impayées');
    // G5 (lead decision 2026-11-30): the late invoices are said once, by the red strip, not again in the tile
    await expect(page.locator('[data-tile="owed"] [data-line="late"]')).toHaveCount(0);
    await expect(page.locator('.design-strip[data-urgent]')).toContainText('2 factures en retard');
    await expect(page.locator('[data-tile="next"] [data-next="month"]').first()).toHaveText(/15\s500,00\sDH/);
    await expect(page.locator('[data-tile="tenders"] .o-accueil__chip')).toHaveText(["Aujourd'hui", 'J-3', 'J-12']);
    // Marchés recommandés (marches_reco.digest): the week's picks with score and J-n
    await expect(page.locator('[data-tile="reco"] .o-accueil__ref')).toHaveText(['92 / 100', '70 / 100', '64 / 100']);
    await expect(page.locator('[data-tile="reco"]')).toContainText('2 pièces à renouveler');
    await settle(page);
    // the pointer off the tiles (it clicked the grid tile here): no hover shadow in the baseline
    await page.mouse.move(1, (page.viewportSize()?.height ?? 600) - 1);
    await expect(page).toHaveScreenshot('accueil-owner.png');
  });

  test('ventes: Les clients me doivent and the jobs only; purchases, checks, tenders, stock never asked', async ({ page }) => {
    const seen = await open(page, '/a/accueil/accueil', VENTES_ONLY);
    await expect(tiles(page)).toHaveCount(3);
    expect(await ids(page)).toEqual(['owed', 'next', 'sites']);
    await expect(page.getByText('Je dois payer')).toHaveCount(0);
    await expect(page.getByText('Trésorerie')).toHaveCount(0);
    expect(asked(seen, 'purchase_orders.kpis') || asked(seen, 'checks.waiting') || asked(seen, 'tenders.list') || asked(seen, 'stock.reorder')).toBe(false);
    await settle(page);
    await expect(page).toHaveScreenshot('accueil-ventes.png');
  });

  test('checker: À vérifier and the jobs; the money figures are not even asked', async ({ page }) => {
    const seen = await open(page, '/a/accueil/accueil', CHECKER_ONLY);
    await expect(tiles(page)).toHaveCount(2);
    expect(await ids(page)).toEqual(['check', 'sites']);
    expect(asked(seen, 'accounting.dashboard')).toBe(false);
    await page.locator('[data-tile="check"] a').click();
    await expect(page).toHaveURL(/\/a\/verification\/attente$/);
  });

  test('null never shows 0: bills without supplier_payments.view, no cash.view', async ({ page }) => {
    await open(page, '/a/accueil/accueil', ['purchases.view', 'sales.view', 'payments.view']);
    await expect(tiles(page)).toHaveCount(4);
    expect(await ids(page)).toEqual(['owed', 'next', 'purchases', 'sites']);
    const amounts = await page.locator('.o-accueil .mo-money').allTextContents();
    expect(amounts.length).toBeGreaterThan(0);
    expect(amounts.filter((a) => /^0,00\s/.test(a.trim()))).toEqual([]);
    await expect(page.getByText('Je dois payer')).toHaveCount(0);
  });
});

test.describe('M-AC-03 Marchés recommandés tile', () => {
  test('present with tenders.view and opens Recommandés; absent without (digest never asked)', async ({ page }) => {
    const seen = await open(page, '/a/accueil/accueil', OWNER);
    await page.locator('[data-tile="reco"] a.o-home-card__title').click();
    await expect(page).toHaveURL(/\/a\/marches\/recommandes$/);
    expect(asked(seen, 'marches_reco.digest')).toBe(true);
    const without = await open(page, '/a/accueil/accueil', OWNER.filter((c) => c !== 'tenders.view'));
    await expect(tiles(page).first()).toBeVisible();
    expect(await ids(page)).not.toContain('reco');
    expect(asked(without, 'marches_reco.digest')).toBe(false);
  });
});

test.describe('M-AC-02 tiles open their list, start page', () => {
  test('Les clients me doivent opens the unpaid customer invoices', async ({ page }) => {
    await open(page, '/a/accueil/accueil', OWNER);
    await page.locator('[data-tile="owed"] a.o-home-card__title').click();
    await expect(page).toHaveURL(/\/a\/comptabilite\/factures\?f=unpaid$/);
  });

  test('"Ouvrir cette page à la connexion": / lands on Accueil after a reload', async ({ page }) => {
    await open(page, '/a/accueil/accueil', OWNER);
    await page.getByRole('checkbox', { name: 'Ouvrir cette page à la connexion' }).check();
    await page.goto('/');
    await expect(page).toHaveURL(/\/a\/accueil\/accueil$/);
    await expect(tiles(page)).toHaveCount(10);
  });
});

// option A: no Mosaid IA card any more (the header button and the bubble stay); voice is the "Parler à Mosaid IA" shortcut
test('the Mosaid IA shortcut has a single mic and asks before starting', async ({ page }) => {
  const seen = await mockApi(page, {
    first: [voiceOn, ...accueilServer(OWNER)],
    permissions: OWNER,
  });
  await page.goto('/a/accueil/accueil?lang=ar');
  const mic = page.locator('.o-home__shortcuts').getByRole('button', { name: 'تحدّث مع مساعدك الذكي' });
  await expect(mic).toHaveCount(1);
  await expect(mic).toBeVisible();
  await expect(page.locator('.design-profile')).toHaveCount(0);
  await mic.click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toContainText('مساعدك الذكي');
  await expect(dialog).toContainText('Google');
  await dialog.getByRole('button', { name: 'إلغاء' }).click();
  await expect(dialog).toHaveCount(0);
  expect(seen.some(request => request.path.endsWith('/voice-chat/start'))).toBe(false);
});

test('cash and invoices can be read while the stock request is still pending', async ({ page }) => {
  await mockApi(page, { permissions: OWNER, first: accueilServer(OWNER) });
  let release!: () => void;
  const pending = new Promise<void>((resolve) => { release = resolve; });
  await page.route('**/v1/op/stock.reorder', async (route) => { await pending; await route.fallback(); });
  try {
    await page.goto('/a/accueil/accueil');
    await expect(page.locator('[data-tile="cash"]')).toBeVisible();
    await expect(page.locator('[data-tile="owed"]')).toBeVisible();
    await expect(page.locator('[data-tile="stock"]')).toHaveCount(0);
  } finally {
    release();
  }
  await expect(page.locator('[data-tile="stock"]')).toBeVisible();
});

// G5 (UI review 2026-11-30): Ali's ~894 px window too; the amount shrinks to fit, never an ellipsis
for (const width of [375, 894] as const)
test.describe(`A1: ${width} px KPI cards with 8-digit amounts (FR and AR)`, () => {
  test.use({ viewport: { width, height: 812 } });

  for (const lang of ['fr', 'ar'] as const) {
    test(`23 663 512,45 DH and 189 invoices never overflow their column (${lang}, ${width} px)`, async ({ page }) => {
      const dashboard = dashboardFor(OWNER);
      if (dashboard.sales) {
        dashboard.sales.unpaid = { count: 189, centimes: 2_366_351_245 };
        dashboard.sales.overdue = { count: 188, centimes: 2_300_000_000 };
      }
      await mockApi(page, {
        permissions: OWNER,
        first: [
          fixture(accountingDashboard, dashboard),
          ...accueilServer(OWNER).filter(({ op }) => op !== accountingDashboard),
        ],
      });
      await page.goto(`/a/accueil/accueil?lang=${lang}`);
      await expect(page.locator('html')).toHaveAttribute('dir', lang === 'ar' ? 'rtl' : 'ltr');
      await expect(page.locator('[data-tile="owed"]')).toBeVisible();
      await settle(page);

      const expectedInvoices = lang === 'ar' ? '189 فاتورة' : '189 factures';
      await expect(page.locator('[data-tile="owed"]')).toContainText(expectedInvoices);

      const grid = page.locator('.o-home__money');
      const gridBox = (await grid.boundingBox())!;
      const allTiles = grid.locator('[data-tile]');
      const count = await allTiles.count();
      expect(count).toBeGreaterThanOrEqual(4);

      const boxes: { id: string; x: number; y: number; width: number; height: number }[] = [];
      for (let i = 0; i < count; i++) {
        const tile = allTiles.nth(i);
        const box = (await tile.boundingBox())!;
        const id = (await tile.getAttribute('data-tile')) ?? String(i);
        boxes.push({ id, ...box });
        // No card wider than half the grid or overflowing the grid horizontally
        expect(box.x, `${lang} tile ${id} left`).toBeGreaterThanOrEqual(gridBox.x - 1);
        expect(box.x + box.width, `${lang} tile ${id} right`).toBeLessThanOrEqual(gridBox.x + gridBox.width + 1);
        // The big figure inside the tile must stay completely inside the tile's bounding box
        const big = tile.locator('.o-accueil__big');
        if ((await big.count()) > 0) {
          const bigBox = (await big.boundingBox())!;
          expect(bigBox.x, `${lang} tile ${id} big left`).toBeGreaterThanOrEqual(box.x - 1);
          expect(bigBox.x + bigBox.width, `${lang} tile ${id} big right`).toBeLessThanOrEqual(box.x + box.width + 1);
          const scrollOverflow = await big.evaluate((el) => el.scrollWidth - el.clientWidth);
          expect(scrollOverflow, `${lang} tile ${id} big scrollOverflow`).toBeLessThanOrEqual(1);
          // G5: the whole figure is drawn (no ellipsis) and never below the 14 px minimum
          const fit = big.locator('.o-fit');
          const fitBox = (await fit.boundingBox())!;
          expect(fitBox.x, `${lang} tile ${id} figure left`).toBeGreaterThanOrEqual(bigBox.x - 1);
          expect(fitBox.x + fitBox.width, `${lang} tile ${id} figure right`).toBeLessThanOrEqual(bigBox.x + bigBox.width + 1);
          expect(parseFloat(await fit.evaluate((el) => getComputedStyle(el).fontSize)), `${lang} tile ${id} font`).toBeGreaterThanOrEqual(14);
          expect(await fit.evaluate((el) => getComputedStyle(el).textOverflow), `${lang} tile ${id} ellipsis`).not.toBe('ellipsis');
        }
      }
      // Sibling cards on the same row must not overlap horizontally
      for (let i = 0; i < boxes.length; i++) {
        for (let j = i + 1; j < boxes.length; j++) {
          const a = boxes[i]!;
          const b = boxes[j]!;
          const sameRow = Math.abs(a.y - b.y) < 10;
          if (sameRow) {
            const left = a.x < b.x ? a : b;
            const right = a.x < b.x ? b : a;
            expect(left.x + left.width, `${lang} overlap ${left.id}/${right.id}`).toBeLessThanOrEqual(right.x + 1);
          }
        }
      }
      // Number part stays on a single line (wrap only allowed between number and currency)
      const numLines = await page.locator('[data-tile="owed"] .mo-money__num').evaluate((el) => el.getClientRects().length);
      expect(numLines).toBe(1);
      // No horizontal page overflow at 375 px
      const pageOverflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      expect(pageOverflow).toBeLessThanOrEqual(0);
    });
  }
});

// Ali's 1280 x 631 desktop (Windows 150 %) and a 390 x 844 phone (projects desktop / phone): no bank balance entered and an
// 8-digit overdue total. Nothing in a card sits on the card's label, and the red strip says its amount
// with the app's money format (narrow no-break space between thousands), also in Arabic.
test.describe('Accueil: card parts never touch the label, the strip amount is grouped', () => {
  for (const lang of ['fr', 'ar'] as const) {
    test(`no bank balance + 23 662 312,45 DH overdue (${lang})`, async ({ page }) => {
      const dashboard = dashboardFor(OWNER);
      if (dashboard.sales) dashboard.sales.overdue = { count: 188, centimes: 2_366_231_245 };
      if (dashboard.cash) dashboard.cash = { cashCentimes: 1_250_000, bankCentimes: null, bankAsOf: null };
      await mockApi(page, {
        permissions: OWNER,
        first: [fixture(accountingDashboard, dashboard), ...accueilServer(OWNER).filter(({ op }) => op !== accountingDashboard)],
      });
      await page.goto(`/a/accueil/accueil?lang=${lang}`);
      await expect(page.locator('html')).toHaveAttribute('dir', lang === 'ar' ? 'rtl' : 'ltr');
      await expect(page.locator('[data-tile="cash"]')).toBeVisible();
      await settle(page);

      await expect(page.locator('[data-tile="cash"] [data-line="bankMissing"]')).toHaveCount(1);

      // every card: the title, the figure, the sub-line and the "i" never overlap, and stay inside the card
      const checked = await page.locator('.o-home-card').evaluateAll((cards) =>
        cards.map((card) => {
          const box = card.getBoundingClientRect();
          const parts = ['.o-home-card__title', '.o-home-card__big', '.o-home-card__sub', '.o-home-hint .o-info__btn']
            .map((q) => card.querySelector(q)?.getBoundingClientRect())
            .filter((r): r is DOMRect => Boolean(r) && r!.width > 0);
          const apart = (a: DOMRect, b: DOMRect) => a.right <= b.left + 0.5 || a.left >= b.right - 0.5 || a.bottom <= b.top + 0.5 || a.top >= b.bottom - 0.5;
          let overlap = false;
          for (let i = 0; i < parts.length; i++) for (let j = i + 1; j < parts.length; j++) if (!apart(parts[i]!, parts[j]!)) overlap = true;
          const outside = parts.some((r) => r.left < box.left - 1 || r.right > box.right + 1);
          return { id: card.getAttribute('data-tile'), overlap, outside };
        }),
      );
      for (const c of checked) {
        expect(c.overlap, `${lang} card ${c.id}: parts overlap`).toBe(false);
        expect(c.outside, `${lang} card ${c.id}: a part leaves the card`).toBe(false);
      }
      // the Trésorerie note box vs its label box, measured directly
      const cashLabel = (await page.locator('[data-tile="cash"] .o-home-card__title').boundingBox())!;
      const note = (await page.locator('[data-tile="cash"] [data-line="bankMissing"]').boundingBox())!;
      const apart = note.y >= cashLabel.y + cashLabel.height - 1 || note.x >= cashLabel.x + cashLabel.width - 1 || note.x + note.width <= cashLabel.x + 1;
      expect(apart, `${lang} bank note ${JSON.stringify(note)} vs label ${JSON.stringify(cashLabel)}`).toBe(true);

      // the red strip: 23 662 312,45 DH, grouped by narrow no-break spaces, Western digits
      const strip = page.locator('.design-strip[data-urgent]');
      await expect(strip).toBeVisible();
      const text = (await strip.locator('.mo-money').innerText()).trim();
      expect(text).toMatch(/\d{1,3}( \d{3})+,\d{2}[   ]DH/);
      expect(text.replace(/[\u2066-\u2069]/g, '').replace(/[  ]/g, ' ')).toBe('23 662 312,45 DH');

      const wide = await page.evaluate(() => ({ s: document.documentElement.scrollWidth, c: document.documentElement.clientWidth }));
      expect(wide.s).toBeLessThanOrEqual(wide.c);
    });
  }
});
