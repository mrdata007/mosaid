// One page top on every phone screen (DESIGN.md 4.2): the title first, same size and edge, what acts on the page after it;
// and the left menu of a laptop shows every app of a full company without scrolling.
import { PERMISSION_CODES } from '../src/apps/permissions';
import { mockApi } from './mock-api';
import { expect, test } from './settled';

const PAGES = ['/a/ventes/devis', '/a/ventes/produits', '/a/contacts/contacts', '/a/achats/bons', '/a/crm/equipes', '/a/calculateur/calculs', '/a/employes/employes', '/a/documents/etiquettes', '/a/comptabilite/comptes-bancaires'];

for (const lang of ['fr', 'ar'] as const) {
  test(`phone: every page title has one size and one edge, and comes first (${lang})`, async ({ page, isMobile }) => {
    test.skip(!isMobile, 'phone page tops');
    test.setTimeout(90_000);
    await mockApi(page, { permissions: [...PERMISSION_CODES] });
    for (const path of PAGES) {
      await page.goto(`${path}?lang=${lang}`);
      const title = page.locator('main h1:visible').first();
      await expect(title, path).toBeVisible();
      await expect(title, path).toHaveCSS('font-size', '20px');
      const width = page.viewportSize()!.width;
      const edge = (b: { x: number; width: number }) => (lang === 'ar' ? width - b.x - b.width : b.x);
      const at = (await title.boundingBox())!;
      expect(Math.round(edge(at)), path).toBe(16);
      const action = page.locator('.o-cp__start > .o-btn--primary:visible');
      if (await action.count()) expect(edge((await action.first().boundingBox())!), path).toBeGreaterThan(edge(at));
      expect(await page.evaluate(() => { const m = document.querySelector('main')!; return m.scrollWidth - m.clientWidth; }), path).toBeLessThanOrEqual(1);
    }
  });
}

test('computer: a 1440 x 900 window shows the whole left menu', async ({ page, isMobile }) => {
  test.skip(isMobile, 'the left menu is for computers');
  await page.setViewportSize({ width: 1440, height: 900 });
  await mockApi(page, { permissions: [...PERMISSION_CODES] });
  await page.goto('/a/ventes/devis?lang=fr');
  const menu = page.locator('.design-destinations');
  await expect(menu.getByRole('link').first()).toBeVisible();
  expect(await menu.evaluate((e) => e.scrollHeight - e.clientHeight)).toBeLessThanOrEqual(1);
});

test('phone: a page the person may not open has the same title place', async ({ page, isMobile }) => {
  test.skip(!isMobile, 'phone page tops');
  await mockApi(page, { permissions: [] });
  await page.goto('/a/achats/bons?lang=fr');
  await expect(page.locator('[data-no-access]')).toBeVisible();
  expect(Math.round((await page.locator('main h1').first().boundingBox())!.x)).toBe(16);
});
