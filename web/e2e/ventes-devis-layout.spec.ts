// R4 F5 round 2 (#460 #461 #462) in the built app (invented fixtures): the Devis list's selection bar and the
// Arabic preview breadcrumb. No screenshots: bounding boxes only, so no baseline changes.
import { expect, test, type Page } from './settled';
import { FORM_QUOTES, mockApi, signedIn } from './mock-api';
import { expectPager } from './pager';

const FILE = '00000000-0000-4000-8000-00000000f9e2';

async function box(page: Page, selector: string) {
  const b = await page.locator(selector).first().boundingBox();
  if (!b) throw new Error(`${selector} has no box`);
  return b;
}

const apart = (a: { x: number; width: number; y: number; height: number }, b: { x: number; width: number; y: number; height: number }) =>
  a.x + a.width <= b.x + 0.5 || b.x + b.width <= a.x + 0.5 || a.y + a.height <= b.y + 0.5 || b.y + b.height <= a.y + 0.5;

for (const lang of ['fr', 'ar'] as const) {
  test(`Devis: usable filter, search, action and theme targets (${lang})`, async ({ page }, info) => {
    await page.emulateMedia({ colorScheme: 'dark' });
    await mockApi(page);
    await page.goto(`/a/ventes/devis?lang=${lang}`);
    const chips = page.locator('.o-status-tabs__chip');
    await expect(chips.first()).toBeVisible();
    for (const chip of await chips.all()) {
      const rect = await chip.boundingBox();
      const min = info.project.name === 'desktop' ? 36 : 48;
      expect(rect?.height).toBeGreaterThanOrEqual(min);
      expect(rect?.width).toBeGreaterThanOrEqual(min);
    }
    for (const selector of ['.o-cp__gear', '.o-searchview__input']) {
      const rect = await box(page, selector);
      expect(Math.min(rect.width, rect.height)).toBeGreaterThanOrEqual(info.project.name === 'desktop' ? 36 : 44);
    }
    if (info.project.name === 'desktop') {
      // the light / dark choice lives in the user menu
      await page.locator('.design-header .o-navbar__user').click();
      const item = page.locator('.design-header .o-menu__item:has(.o-menu__theme-icon)');
      const rect = await item.boundingBox();
      expect(Math.round(rect!.height)).toBeGreaterThanOrEqual(36);
      await page.keyboard.press('Escape');
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(page.viewportSize()!.width);
  });

  test(`Devis list, one row selected (${lang}): count badge, clear button and pager do not overlap`, async ({ page }) => {
    await mockApi(page);
    await page.goto(`/a/ventes/devis${lang === 'ar' ? '?lang=ar' : ''}`);
    await expectPager(page, '1-80', 95);
    await page.locator('tr.o-list__row').first().getByRole('checkbox').check();
    const count = await box(page, '.o-selection');
    const clear = await box(page, '.o-selection__clear');
    const pager = await box(page, '.o-pager');
    expect(apart(count, pager)).toBe(true);
    expect(apart(clear, pager)).toBe(true);
    const vw = page.viewportSize()?.width ?? 0;
    for (const b of [count, clear, pager]) {
      expect(b.x).toBeGreaterThanOrEqual(-0.5);
      expect(b.x + b.width).toBeLessThanOrEqual(vw + 0.5);
    }
  });
}

test('Devis list: Imprimer for the one selected quote opens the server PDF', async ({ page, context }) => {
  await mockApi(page, { routes: { ...signedIn } });
  const made: string[] = [];
  await context.route(`**/v1/files/${FILE}`, (route) => route.fulfill({ status: 200, contentType: 'application/pdf', body: '%PDF-1.4\n%%EOF\n' }));
  await page.route('**/v1/documents/quote/*/pdf', (route) => {
    made.push(route.request().postData() ?? '');
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ fileId: FILE, bytes: 900 }) });
  });
  await page.goto('/a/ventes/devis');
  await expectPager(page, '1-80', 95);
  await page.locator('tr.o-list__row').first().getByRole('checkbox').check();
  const [tab] = await Promise.all([context.waitForEvent('page'), page.getByRole('region', { name: /sélectionné/ }).getByRole('button', { name: 'Imprimer' }).click()]);
  await tab.waitForURL(`**/v1/files/${FILE}`);
  // one PDF, asked in the session's language (the form's print path)
  expect(made).toHaveLength(1);
  expect(JSON.parse(made[0] ?? '{}')).toEqual({ lang: 'fr' });
});

for (const width of [360, 390]) test(`Arabic quote preview at ${width} px: every breadcrumb label stays inside the viewport`, async ({ page }) => {
  await page.setViewportSize({ width, height: 700 });
  await mockApi(page);
  await page.goto(`/a/ventes/devis/${FORM_QUOTES.sent}/apercu?lang=ar`);
  await expect(page.getByRole('article', { name: /./ }).first()).toBeVisible();
  const vw = page.viewportSize()?.width ?? 0;
  const items = page.locator('.o-breadcrumbs li, .o-breadcrumbs a, .o-breadcrumbs span');
  const n = await items.count();
  expect(n).toBeGreaterThan(0);
  for (let i = 0; i < n; i++) {
    const b = await items.nth(i).boundingBox();
    if (!b) continue;
    expect(b.x).toBeGreaterThanOrEqual(-0.5);
    expect(b.x + b.width).toBeLessThanOrEqual(vw + 0.5);
  }
});
