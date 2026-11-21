// W6 in the built app (API answered by fixtures): keyboard order and visible focus, and gate 3 baselines
// of the home grid and an empty app, at both sizes, left-to-right and right-to-left.
import { expect, test, type Page } from '@playwright/test';
import { mockApi } from './mock-api';

test.beforeEach(async ({ page }) => {
  await mockApi(page);
});

async function ready(page: Page, path: string) {
  await page.goto(path);
  await expect(page.locator('#app')).toHaveAttribute('data-permissions', '5');
  await page.evaluate(() => document.fonts.ready);
}

test('keyboard: Tab goes navbar first, then the grid; every stop shows a focus ring', async ({ page, isMobile }) => {
  test.skip(isMobile, 'keyboard on the desktop frame');
  await ready(page, '/');
  const stops: { name: string; ring: string }[] = [];
  for (let i = 0; i < 6; i++) {
    await page.keyboard.press('Tab');
    stops.push(
      await page.evaluate(() => {
        const el = document.activeElement as HTMLElement;
        return { name: el.getAttribute('aria-label') ?? el.textContent?.trim() ?? '', ring: getComputedStyle(el).boxShadow };
      }),
    );
  }
  // navbar (Home, Search, Activités, User), then home quick-search, then first KPI card (Tâches du jour)
  expect(stops.map((s) => s.name)).toEqual(["Menu d'accueil", 'Rechercher une fiche', 'Activités', 'Menu utilisateur', 'Un numéro (DV-2026-0211) ou un nom…Ctrl K', 'Tâches du jourÀ jourRien en retard']);
  for (const s of stops) expect(s.ring).not.toBe('none');
});

test('keyboard: a navbar menu opens with Enter, Esc closes it back on its button', async ({ page, isMobile }) => {
  test.skip(isMobile, 'keyboard on the desktop frame');
  await ready(page, '/a/ventes/commandes');
  const button = page.getByRole('button', { name: 'Commandes' });
  await button.focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('menu')).toBeVisible();
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Escape');
  await expect(page.getByRole('menu')).toHaveCount(0);
  await expect(button).toBeFocused();
});

for (const rtl of [false, true]) {
  const q = rtl ? '?rtl=1' : '';
  const tag = rtl ? '-rtl' : '';

  test(`baseline: home grid${tag}`, async ({ page }) => {
    await ready(page, `/${q}`);
    await expect(page).toHaveScreenshot(`home${tag}.png`);
  });

  test(`baseline: empty app${tag}`, async ({ page }) => {
    await ready(page, `/a/ventes/commandes${q}`);
    await expect(page).toHaveScreenshot(`empty-app${tag}.png`);
  });
}

test('phone: the app sections are in one menu button', async ({ page, isMobile }) => {
  test.skip(!isMobile, 'phone frame only');
  await ready(page, '/a/ventes/commandes');
  await expect(page.getByRole('button', { name: 'Commandes' })).toBeHidden();
  await page.getByRole('button', { name: "Menus de l'application" }).click();
  await expect(page.getByRole('menuitem', { name: 'Devis' })).toBeVisible();
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow).toBeLessThanOrEqual(0);
});
