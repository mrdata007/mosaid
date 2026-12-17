import { expect, test } from './settled';
import { mockApi } from './mock-api';

for (const lang of ['fr', 'ar']) {
  for (const app of ['ventes', 'achats', 'inconnu']) {
    test(`missing page (${lang}, ${app}): offers one permitted way forward`, async ({ page, isMobile }) => {
      await mockApi(page, { permissions: ['sales.view'] });
      await page.goto(`/a/${app}/introuvable?lang=${lang}`);
      const card = page.getByRole('region', { name: lang === 'fr' ? 'Page introuvable' : 'الصفحة غير موجودة' });
      await expect(card.getByRole('heading', { level: 1 })).toBeVisible();
      await expect(page.locator('html')).toHaveAttribute('dir', lang === 'fr' ? 'ltr' : 'rtl');
      const home = card.getByRole('link', { name: lang === 'fr' ? "Retour à l'accueil" : 'العودة إلى الرئيسية' });
      await expect(home).toHaveAttribute('href', '/');

      const known = app === 'ventes';
      await expect(card.getByRole('link')).toHaveCount(known ? 2 : 1);
      const primary = card.locator('a.o-btn--primary');
      await expect(primary).toHaveCount(1);
      await expect(primary).toHaveAttribute('href', known ? '/a/ventes/devis' : '/');
      await page.evaluate(() => document.fonts.ready);
      for (const link of await card.getByRole('link').all()) {
        await expect(link).toBeInViewport({ ratio: 1 });
        const { width, height, lines } = await link.evaluate((el) => {
          const box = el.getBoundingClientRect();
          const range = document.createRange();
          range.selectNodeContents(el.firstChild!);
          return { width: box.width, height: box.height, lines: new Set([...range.getClientRects()].map((r) => Math.round(r.top))).size };
        });
        expect(Math.min(width, height)).toBeGreaterThanOrEqual(isMobile ? 48 : 44);
        expect(lines).toBe(1);
      }
      expect(await card.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);

      if (known) {
        await primary.focus();
        await primary.press('Enter');
        await expect(page).toHaveURL(/\/a\/ventes\/devis(?:[?#]|$)/);
        await expect(card).toHaveCount(0);
      }
    });
  }
}
