// Live 2026-12-15 (owner): a step opened from Premiers pas left no way back. In the built app, desktop and phone:
// every step link shows « Retour aux premiers pas » on its screen, the bar goes back to the guide, and on return
// the bar is gone; Arabic reads right to left with the same bar. Mock data only.
import { OWNER } from '../src/apps/accueil/fixtures';
import { SESSION_PROOF_HEADER } from '../src/onboarding/eligibility';
import { GUIDE_TEST_PROOF, guideServer } from '../src/onboarding/fixtures';
import { mockApi, signedIn } from './mock-api';
import { expect, test, type Page } from './settled';

async function open(page: Page, lang: 'fr' | 'ar') {
  await mockApi(page, {
    permissions: OWNER,
    first: guideServer(),
    routes: {
      ...signedIn,
      'GET /v1/web/session': { status: 200, body: { state: 'signed_in', displayName: 'Samir Démo' }, headers: new Headers({ [SESSION_PROOF_HEADER]: GUIDE_TEST_PROOF }) },
    },
  });
  await page.goto(`/premiers-pas?lang=${lang}`);
  await expect(page.locator('.mo-onboarding__step')).toHaveCount(6);
}

for (const lang of ['fr', 'ar'] as const) {
  test(`${lang}: every step link of the guide has its way back`, async ({ page }) => {
    await open(page, lang);
    const links = page.locator('.mo-onboarding__actions a[href^="/a/"]');
    const count = await links.count();
    expect(count).toBeGreaterThanOrEqual(4);
    const name = lang === 'ar' ? 'العودة إلى الخطوات الأولى' : 'Retour aux premiers pas';
    for (let i = 0; i < count; i++) {
      const link = links.nth(i);
      const href = (await link.getAttribute('href'))!.split('?')[0]!;
      await link.click();
      await expect(page).toHaveURL(new RegExp(href.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
      const bar = page.getByTestId('guide-return');
      await expect(bar, href).toBeVisible();
      const back = bar.getByRole('link', { name });
      // not under the screen's own buttons nor the Mosaid IA bubble: what a tap on its centre hits is the link
      const hit = await back.evaluate((el) => {
        const r = el.getBoundingClientRect();
        const top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
        return top !== null && (el === top || el.contains(top));
      });
      expect(hit, href).toBe(true);
      await back.click();
      await expect(page).toHaveURL(/\/premiers-pas/);
      await expect(page.getByTestId('guide-return')).toHaveCount(0);
      await expect(page.locator('.mo-onboarding__step')).toHaveCount(6);
    }
  });
}

test('the bar stays while working on the step and goes when he leaves on his own', async ({ page }) => {
  await open(page, 'fr');
  await page.locator('.mo-onboarding__actions a[href^="/a/ventes/devis"]').click();
  await expect(page.getByTestId('guide-return')).toBeVisible();
  // somewhere else on his own: the bar goes, and does not come back on that screen later
  await page.locator('.design-home').click();
  await expect(page).toHaveURL(/\/apps$/);
  await page.goto('/a/ventes/devis');
  await expect(page.locator('main')).toBeVisible();
  await expect(page.getByTestId('guide-return')).toHaveCount(0);
});

test('keyboard: Tab reaches the bar, Enter goes back', async ({ page, isMobile }) => {
  test.skip(isMobile, 'keyboard on the desktop frame');
  await open(page, 'fr');
  await page.locator('.mo-onboarding__actions a[href^="/a/ventes/factures"]').click();
  const back = page.getByTestId('guide-return').getByRole('link', { name: 'Retour aux premiers pas' });
  await expect(back).toBeVisible();
  for (let i = 0; i < 40; i++) {
    await page.keyboard.press('Tab');
    if (await back.evaluate((el) => el === document.activeElement)) break;
  }
  await expect(back).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/\/premiers-pas$/);
});
