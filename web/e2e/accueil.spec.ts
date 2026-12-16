// Accueil (owner home, plan 4b Block 4 L3; Ali decision 19; Mosaid only, gate 3 baselines only) in the built app,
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

const tiles = (page: Page) => page.locator('.o-accueil__grid [data-tile]');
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
      await expect(tiles(page)).toHaveCount(9);
      await expect(page.locator('.design-heading time')).toHaveCount(0);
      await settle(page);
      const main = page.locator('.design-work-main');
      const guide = main.locator('.mo-onboarding__card');
      const strip = main.locator('.design-strip');
      const metrics = main.locator('.design-metrics');
      const profile = page.locator('.design-work-side .design-profile');
      const said = page.locator('.design-work-side .design-said');
      await expect(guide).toHaveCount(hidden ? 0 : 1);
      await expect(strip).toHaveCount(overdue ? 1 : 0);
      await expect(said).toBeVisible();
      if (overdue) {
        await expect(strip).toHaveAttribute('data-urgent', '');
        await expect(strip.getByRole('link')).toHaveAttribute('href', '/a/comptabilite/factures?f=overdue');
      }
      const first = hidden ? (overdue ? strip : metrics) : guide;
      await expect(first).toHaveJSProperty('previousElementSibling', null);
      const firstBox = (await first.boundingBox())!;
      const metricsBox = (await metrics.boundingBox())!;
      if (!hidden && overdue) {
        const stripBox = (await strip.boundingBox())!;
        expect(firstBox.y + firstBox.height).toBeLessThan(stripBox.y);
        expect(stripBox.y + stripBox.height).toBeLessThan(metricsBox.y);
      } else if (!hidden || overdue) {
        expect(firstBox.y + firstBox.height).toBeLessThan(metricsBox.y);
      }
      if (isMobile) {
        const workspace = (await page.locator('.design-workspace').boundingBox())!;
        const saidBox = (await said.boundingBox())!;
        const top = hidden && !overdue ? saidBox : firstBox;
        expect(Math.abs(top.y - workspace.y)).toBeLessThan(1);
        expect(top.width).toBeCloseTo(workspace.width, 0);
        if (top === firstBox) expect(firstBox.y + firstBox.height).toBeLessThan(saidBox.y);
      } else {
        const profileBox = (await profile.boundingBox())!;
        expect(Math.abs(firstBox.y - profileBox.y)).toBeLessThan(1);
        expect(firstBox.x + firstBox.width).toBeLessThan(profileBox.x);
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
    await expect(tiles(page)).toHaveCount(9);
    expect(await ids(page)).toEqual(['owed', 'owe', 'cash', 'check', 'tenders', 'reco', 'purchases', 'stock', 'sites']);
    await expect(page.locator('[data-tile="owed"]')).toContainText('7 factures impayées');
    // G5 (lead decision 2026-11-30): the late invoices are said once, by the red strip, not again in the tile
    await expect(page.locator('[data-tile="owed"] [data-line="late"]')).toHaveCount(0);
    await expect(page.locator('.design-strip[data-urgent]')).toContainText('2 factures en retard');
    await expect(page.locator('[data-next-receipts] [data-next="month"]')).toHaveText(/15\s500,00\sDH/);
    await expect(page.locator('[data-tile="tenders"] .o-accueil__chip')).toHaveText(["Aujourd'hui", 'J-3', 'J-12']);
    // Marchés recommandés (marches_reco.digest): the week's picks with score and J-n
    await expect(page.locator('[data-tile="reco"] .o-accueil__ref')).toHaveText(['92 / 100', '70 / 100', '64 / 100']);
    await expect(page.locator('[data-tile="reco"]')).toContainText('2 pièces à renouveler');
    await settle(page);
    // the pointer off the tiles (it clicked the grid tile here): no hover shadow in the baseline
    await page.mouse.move(1, (page.viewportSize()?.height ?? 600) - 1);
    await expect(page).toHaveScreenshot('accueil-owner.png');
  });

  test('ventes: Créances clients and the jobs only; purchases, checks, tenders, stock never asked', async ({ page }) => {
    const seen = await open(page, '/a/accueil/accueil', VENTES_ONLY);
    await expect(tiles(page)).toHaveCount(2);
    expect(await ids(page)).toEqual(['owed', 'sites']);
    await expect(page.getByText('Dettes fournisseurs')).toHaveCount(0);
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
    await expect(tiles(page)).toHaveCount(3);
    expect(await ids(page)).toEqual(['owed', 'purchases', 'sites']);
    const amounts = await page.locator('.o-accueil .mo-money').allTextContents();
    expect(amounts.length).toBeGreaterThan(0);
    expect(amounts.filter((a) => /^0,00\s/.test(a.trim()))).toEqual([]);
    await expect(page.getByText('Dettes fournisseurs')).toHaveCount(0);
  });
});

test.describe('M-AC-03 Marchés recommandés tile', () => {
  test('present with tenders.view and opens Recommandés; absent without (digest never asked)', async ({ page }) => {
    const seen = await open(page, '/a/accueil/accueil', OWNER);
    await page.locator('[data-tile="reco"] a').click();
    await expect(page).toHaveURL(/\/a\/marches\/recommandes$/);
    expect(asked(seen, 'marches_reco.digest')).toBe(true);
    const without = await open(page, '/a/accueil/accueil', OWNER.filter((c) => c !== 'tenders.view'));
    await expect(tiles(page).first()).toBeVisible();
    expect(await ids(page)).not.toContain('reco');
    expect(asked(without, 'marches_reco.digest')).toBe(false);
  });
});

test.describe('M-AC-02 tiles open their list, start page', () => {
  test('Créances clients opens the unpaid customer invoices', async ({ page }) => {
    await open(page, '/a/accueil/accueil', OWNER);
    await page.locator('[data-tile="owed"] a').click();
    await expect(page).toHaveURL(/\/a\/comptabilite\/factures\?f=unpaid$/);
  });

  test('"Ouvrir cette page à la connexion": / lands on Accueil after a reload', async ({ page }) => {
    await open(page, '/a/accueil/accueil', OWNER);
    await page.getByRole('checkbox', { name: 'Ouvrir cette page à la connexion' }).check();
    await page.goto('/');
    await expect(page).toHaveURL(/\/a\/accueil\/accueil$/);
    await expect(tiles(page)).toHaveCount(9);
  });
});

test('the Mosaid IA card has a single mic, asks before starting, and follows the banner on phone', async ({ page, isMobile }) => {
  const seen = await mockApi(page, {
    first: [voiceOn, ...accueilServer(OWNER)],
    permissions: OWNER,
  });
  await page.goto('/a/accueil/accueil?lang=ar');
  await expect(page.getByRole('heading', { name: 'مساعد Mosaid الذكي', exact: true })).toBeVisible();
  const mic = page.getByRole('button', { name: 'تحدّث مع مساعدك الذكي' });
  await expect(mic).toHaveCount(1);
  await expect(mic).toBeVisible();
  await expect(page.locator('.design-profile h2')).toHaveText('Samir Démo');
  if (isMobile) {
    const banner = await page.locator('.design-strip').boundingBox();
    const card = await page.locator('.design-said').boundingBox();
    const metrics = await page.locator('.design-metrics').boundingBox();
    expect(card!.y).toBeGreaterThanOrEqual(banner!.y + banner!.height - 1);
    expect(card!.y + card!.height).toBeLessThanOrEqual(metrics!.y + 1);
  }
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
for (const width of [375, 390, 894] as const)
test.describe(`A1: ${width} px KPI cards with 8-digit amounts (FR and AR)`, () => {
  test.use({ viewport: { width, height: width === 390 ? 844 : 812 } });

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

      for (const [id, fr, ar] of [
        ['owed', 'Créances clients', 'ذمم العملاء المدينة'],
        ['owe', 'Dettes fournisseurs', 'ديون الموردين'],
      ] as const) {
        const title = page.locator(`[data-tile="${id}"] .o-accueil__title`);
        await expect(title).toHaveText(lang === 'ar' ? ar : fr);
        const overflow = await title.evaluate(el => Math.max(el.scrollWidth - el.clientWidth, el.scrollHeight - el.clientHeight));
        expect(overflow, `${lang} ${id} label at ${width}`).toBeLessThanOrEqual(1);
      }

      const expectedInvoices = lang === 'ar' ? '189 فاتورة' : '189 factures';
      await expect(page.locator('[data-tile="owed"]')).toContainText(expectedInvoices);

      const grid = page.locator('.o-accueil__grid.design-metrics');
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
// 8-digit overdue total. A chip in a tile header never sits on the tile's label, and the red strip says its amount
// with the app's money format (narrow no-break space between thousands), also in Arabic.
test.describe('Accueil: header chips never touch the label, the strip amount is grouped', () => {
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

      // every tile: the corner chip (first line) is one line high, inside the tile and off the label (icon + title)
      const checked = await page.locator('.o-accueil__grid [data-tile]').evaluateAll((cells) =>
        cells.map((cell) => {
          const head = cell.querySelector('.o-accueil__head');
          if (!head) return { id: cell.getAttribute('data-tile'), chipOnLabel: false, tooTall: false, outside: false };
          // the label is the icon and the title text (the head row itself spans the whole tile)
          const range = document.createRange();
          range.selectNodeContents(head.querySelector('.o-accueil__title')!);
          const t = range.getBoundingClientRect();
          const i = head.querySelector('.o-accueil__icon')!.getBoundingClientRect();
          const label = { left: Math.min(t.left, i.left), right: Math.max(t.right, i.right), top: Math.min(t.top, i.top), bottom: Math.max(t.bottom, i.bottom) };
          const apartFrom = (r: { left: number; right: number; top: number; bottom: number }, c: DOMRect) => c.right <= r.left + 0.5 || c.left >= r.right - 0.5 || c.bottom <= r.top + 0.5 || c.top >= r.bottom - 0.5;
          const line = cell.querySelector('.o-accueil__line:first-child');
          const chip = line?.getBoundingClientRect();
          const tile = cell.getBoundingClientRect();
          const cs = line ? getComputedStyle(line) : null;
          const corner = cs?.position === 'absolute';
          const lh = cs ? parseFloat(cs.lineHeight) || parseFloat(cs.fontSize) * 1.3 : 0;
          return {
            id: `${cell.getAttribute('data-tile')} chip ${chip ? JSON.stringify([chip.left, chip.right, chip.top, chip.bottom].map(Math.round)) : '-'} title ${JSON.stringify([t.left, t.right, t.top, t.bottom].map(Math.round))} icon ${JSON.stringify([i.left, i.right, i.top, i.bottom].map(Math.round))} label ${JSON.stringify([label.left, label.right, label.top, label.bottom].map(Math.round))}`,
            chipOnLabel: !!chip && corner && !(apartFrom(t, chip) && apartFrom(i, chip)),
            tooTall: !!chip && corner && chip.height > lh + 8,
            outside: !!chip && (chip.left < tile.left - 1 || chip.right > tile.right + 1),
          };
        }),
      );
      for (const c of checked) {
        expect(c.chipOnLabel, `${lang} tile ${c.id}: chip crosses the label`).toBe(false);
        expect(c.tooTall, `${lang} tile ${c.id}: chip wraps onto several lines`).toBe(false);
        expect(c.outside, `${lang} tile ${c.id}: chip leaves the tile`).toBe(false);
      }
      // the Trésorerie note box vs its label box, measured directly
      const cashLabel = (await page.locator('[data-tile="cash"] .o-accueil__title').boundingBox())!;
      const note = (await page.locator('[data-tile="cash"] [data-line="bankMissing"]').boundingBox())!;
      const apart = note.y >= cashLabel.y + cashLabel.height - 1 || note.x >= cashLabel.x + cashLabel.width - 1 || note.x + note.width <= cashLabel.x + 1;
      expect(apart, `${lang} bank note ${JSON.stringify(note)} vs label ${JSON.stringify(cashLabel)}`).toBe(true);

      // the red strip: 23 662 312,45 DH, grouped by narrow no-break spaces, Western digits
      const strip = page.locator('.design-strip[data-urgent]');
      await expect(strip).toBeVisible();
      const text = (await strip.locator('.mo-money').innerText()).trim();
      expect(text).toMatch(/\d{1,3}( \d{3})+,\d{2}[   ]DH/);
      expect(text.replace(/[  ]/g, ' ')).toBe('23 662 312,45 DH');

      const wide = await page.evaluate(() => ({ s: document.documentElement.scrollWidth, c: document.documentElement.clientWidth }));
      expect(wide.s).toBeLessThanOrEqual(wide.c);
    });
  }
});
