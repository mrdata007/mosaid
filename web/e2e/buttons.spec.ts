// Buttons are raised and go down when pressed (Boss, 2026-12-31). Rules: DESIGN.md 3.3, code: styles/customer.css.
import { expect, test } from '@playwright/test';
import { FORM_QUOTES, mockApi } from './mock-api';

for (const theme of ['light', 'dark'] as const) {
  test(`a button is raised, goes down under the pointer and comes back, ${theme}`, async ({ page, isMobile }) => {
    test.skip(isMobile, 'a mouse press; the same rule draws the phone');
    await page.addInitScript((t) => localStorage.setItem('mosaid.v1.ui.theme', JSON.stringify(t)), theme);
    await mockApi(page);
    await page.goto(`/a/ventes/devis/${FORM_QUOTES.draft}`);
    const bar = page.locator('.o-statusbar__buttons');
    for (const button of [bar.locator('.o-btn--primary').first(), bar.locator('.o-btn--secondary').first()]) {
      await expect(button).toHaveCSS('box-shadow', /0px 3px 0px 0px/);
      const box = (await button.boundingBox())!;
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      await page.mouse.down();
      await expect(button).toHaveCSS('translate', '0px 2px');
      await expect(button).toHaveCSS('box-shadow', /0px 1px 0px 0px/);
      // let go outside: the press is called off
      await page.mouse.move(2, 2);
      await page.mouse.up();
      await expect(button).toHaveCSS('translate', 'none');
      await expect(button).toHaveCSS('box-shadow', /0px 3px 0px 0px/);
    }
  });
}

test('a press on the very top edge still counts after the button has gone down', async ({ page, isMobile }) => {
  test.skip(isMobile, 'a mouse press');
  await mockApi(page);
  await page.goto(`/a/ventes/devis/${FORM_QUOTES.draft}`);
  const preview = page.getByRole('button', { name: 'Aperçu', exact: true });
  const box = (await preview.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + 0.7);
  await page.mouse.down();
  await expect(preview).toHaveCSS('translate', '0px 2px');
  await page.mouse.up();
  await expect(page.locator('.o-preview-view')).toBeVisible();
});

test('a button that cannot be used lies flat', async ({ page }) => {
  await mockApi(page, { routes: { 'GET /v1/web/session': { status: 200, body: { state: 'no_device' } } } });
  await page.goto('/');
  const submit = page.locator('.mo-auth__submit').first();
  await expect(submit).toBeDisabled();
  await expect(submit).toHaveCSS('box-shadow', 'none');
});
