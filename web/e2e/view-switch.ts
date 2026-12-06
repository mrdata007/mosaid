// Pick / check a view on desktop (button group) and on phones (one button + menu).
import { expect, type Page } from '@playwright/test';

export async function pickView(page: Page, name: string) {
  const btn = page.getByRole('button', { name, exact: true });
  await btn.or(page.locator('.o-switcher__current')).first().waitFor();
  if (await btn.count()) return btn.click();
  await page.locator('.o-switcher__current').click();
  await page.getByRole('menuitemradio', { name, exact: true }).click();
}

export async function expectViewActive(page: Page, name: string) {
  const btn = page.getByRole('button', { name, exact: true });
  await btn.or(page.locator('.o-switcher__current')).first().waitFor();
  if (await btn.count()) return expect(btn).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('.o-switcher__current')).toContainText(name);
}
