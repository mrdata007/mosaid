import { expect, test } from '@playwright/test';
import { mockApi } from './mock-api';

for (const [language, direction, userMenu, help] of [
  ['fr', 'ltr', 'Menu utilisateur', 'Aide et contact'],
  ['ar', 'rtl', 'قائمة المستخدم', 'المساعدة والتواصل'],
] as const) {
  test(`support contact opens inside the viewport in ${language}`, async ({ page }, info) => {
    if (info.project.name === 'phone') await page.setViewportSize({ width: 375, height: 812 });
    await mockApi(page, { routes: {
      'GET /v1/web/session': { status: 200, body: { state: 'signed_in', displayName: 'Samir Démo' } },
      'GET /v1/public/support': { status: 200, body: { email: 'support@example.test', phone: null, whatsapp: null, hours: null } },
    } });
    await page.goto('/?lang=' + language);
    await expect(page.locator('html')).toHaveAttribute('dir', direction);
    await page.getByRole('button', { name: userMenu }).click();
    await page.getByRole('menuitem', { name: help }).click();
    const panel = page.getByRole('dialog', { name: help });
    await expect(panel.getByRole('link', { name: 'support@example.test' })).toHaveAttribute('href', 'mailto:support@example.test');
    await expect(panel.locator('a[href^="tel:"], a[href^="https://wa.me/"]')).toHaveCount(0);
    expect(await panel.evaluate((el) => {
      const { left, right } = el.getBoundingClientRect();
      return left >= 0 && right <= window.innerWidth && el.scrollWidth <= el.clientWidth;
    })).toBe(true);
    await page.keyboard.press('Escape');
    await expect(panel).toBeHidden();
  });
}
