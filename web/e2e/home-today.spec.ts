import { ACCUEIL_NOW, AGING_AT30, AGING_AT7, accueilServer, OWNER } from '../src/apps/accueil/fixtures';
import { expect, test } from './settled';
import { defaultOps, mockApi } from './mock-api';

const permissions = [...OWNER, 'sales.manage', 'stock.post', 'inbox.submit', 'attendance.draft', 'calc.use'];
const partnerName = 'Résidences Atlas et Aménagement du Littoral SARL';
const aging = {
  at7: [{ ...AGING_AT7[0]!, partnerName, notDueCentimes: 0, totalOpenCentimes: 12_600_000_000, d1To30Centimes: 12_600_000_000 }],
  at30: [{ ...AGING_AT30[0]!, partnerName, notDueCentimes: 0, totalOpenCentimes: 12_600_000_000, d1To30Centimes: 12_600_000_000 }],
};

for (const lang of ['fr', 'ar'] as const) {
  for (const theme of ['light', 'dark'] as const) {
    test('Upcoming receipts, pending orders and direct creation · ' + lang + ' · ' + theme, async ({ page }) => {
      await page.emulateMedia({ colorScheme: theme });
      await page.clock.setFixedTime(new Date(ACCUEIL_NOW));
      const mine = accueilServer(permissions, { aging });
      const ops = [...mine, ...defaultOps({ permissions }).filter(f => !mine.some(m => m.op.name === f.op.name))];
      await mockApi(page, { ops });
      await page.goto(`/a/accueil/accueil?lang=${lang}`);
      const home = page.locator('.o-homepage');
      const today = home.locator('.o-home__today');
      // option A: "Encaissements" in the money row (30 days); the 7-day figure is in its "i"
      const next = home.locator('.o-home__money [data-tile="next"]');
      const week = next.locator('[data-next="week"]');
      await expect(week).toContainText(/126\s*000\s*000,00/);
      await expect(page.locator('html')).toHaveAttribute('dir', lang === 'ar' ? 'rtl' : 'ltr');
      await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
      await page.evaluate(() => document.fonts.ready);
      await expect(page.locator('[data-tile="purchases"]')).toBeAttached();
      const metrics = (await home.locator('.o-home__money').boundingBox())!;
      expect((await today.boundingBox())!.y).toBeGreaterThanOrEqual(metrics.y + metrics.height);
      await next.locator('.o-home-hint .o-info__btn').click();
      await expect(week).toBeInViewport({ ratio: 1 });
      expect(await week.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
      await page.keyboard.press('Escape');
      await today.locator('.o-home__tasks').scrollIntoViewIfNeeded();
      await expect(today.locator('a[href="/a/achats/bons?f=to_receive"]')).toBeInViewport({ ratio: 1 });
      await expect(home.locator('.o-home__shortcuts a[href="/a/inventaire/ajustements/new"]')).toBeVisible();
      await home.locator('.o-home__head a[href="/a/ventes/devis/new"]').click();
      await expect(page.locator('.o-field[data-field="customer"]')).toBeVisible();
      expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
    });
  }
}
