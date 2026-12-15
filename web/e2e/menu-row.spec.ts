// Owner 2026-12-15 (Marchés publics, ~1300 px): the app's 11 menu entries wrapped onto a second line and the back
// chevron and « Applications » sat between the two lines. Now one row: back, Applications and the first entry share one
// line, what does not fit is in « Plus », the current screen's entry stays in the row; the menu works with the keyboard.
// Desktop project only (up to 64rem the row is the « Menu » button). Mock data only.
import { mePermissions } from '@erp/contract';
import { fixture } from '../src/api/transport';
import { companyServer, planFixtures } from '../src/apps/fixtures';
import { marchesServer, ROLE_CODES } from '../src/apps/marches/fixtures';
import { recoServer } from '../src/apps/marches/reco-fixtures';
import { chatterServer } from '../src/apps/chatter-fixtures';
import { mockApi, signedIn } from './mock-api';
import { expect, test, type Page } from './settled';

async function marches(page: Page, path: string) {
  const codes = ROLE_CODES.owner;
  await mockApi(page, {
    routes: { ...signedIn },
    ops: [fixture(mePermissions, [...codes]), ...companyServer(), ...planFixtures(), ...marchesServer({ codes }).entries, ...recoServer({ codes }).entries, ...chatterServer().entries],
  });
  await page.goto(path);
  await expect(page.locator('.design-path .o-navbar__sections')).toBeVisible();
}

/** The vertical centre of an element, to compare rows. */
const middle = async (page: Page, selector: string) =>
  page.locator(selector).first().evaluate((el) => {
    const r = el.getBoundingClientRect();
    return Math.round(r.top + r.height / 2);
  });

for (const width of [1100, 1300, 1600]) {
  for (const lang of ['fr', 'ar'] as const) {
    test(`${width} px, ${lang}: one row, overflow in « Plus », the current entry kept`, async ({ page, isMobile }) => {
      test.skip(isMobile, 'the row exists from 64rem');
      await page.setViewportSize({ width, height: 800 });
      await marches(page, `/a/marches/analyse?lang=${lang}`);
      const row = page.locator('.design-path');
      const shown = row.locator('.o-navbar__sections > li[data-section]:not([hidden])');
      await expect(shown.first()).toBeVisible();
      // the row has measured itself (its measuring code is a lazy chunk)
      await expect(row.locator('.o-navbar__sections')).not.toHaveAttribute('data-fitting');
      // one line: the chevron, « Applications » and every entry left in the row share one middle
      const back = await middle(page, '.design-path .design-back');
      expect(Math.abs((await middle(page, '.design-path .design-home')) - back)).toBeLessThanOrEqual(2);
      for (const top of await shown.evaluateAll((els) => els.map((el) => Math.round(el.getBoundingClientRect().top + el.getBoundingClientRect().height / 2)))) {
        expect(Math.abs(top - back)).toBeLessThanOrEqual(2);
      }
      // nothing past the row's end
      const fits = () => row.evaluate((nav) => {
        const end = nav.getBoundingClientRect();
        return [...nav.querySelectorAll('.o-navbar__sections > li:not([hidden]):not([data-idle])')].every((li) => {
          const r = li.getBoundingClientRect();
          return r.left >= end.left - 1 && r.right <= end.right + 1;
        });
      });
      await expect.poll(fits).toBe(true);
      // the current screen's entry is in the row, marked
      await expect(row.locator('a[aria-current="page"]')).toBeVisible();
      const hiddenCount = await row.locator('.o-navbar__sections > li[data-section][hidden]').count();
      const more = row.locator('.o-navbar__more button');
      if (hiddenCount === 0) {
        await expect(row.locator('.o-navbar__more')).toHaveAttribute('data-idle', '');
        return;
      }
      // « Plus » holds exactly the entries left out, and works with the keyboard
      await more.focus();
      await page.keyboard.press('Enter');
      const items = page.locator('.o-navbar__more [role="menuitem"]');
      await expect(items.first()).toBeFocused();
      expect(await items.count()).toBeGreaterThanOrEqual(hiddenCount);
      await page.keyboard.press('ArrowDown');
      await expect(items.nth(Math.min(1, (await items.count()) - 1))).toBeFocused();
      await page.keyboard.press('Escape');
      await expect(more).toBeFocused();
    });
  }
}

test('an app with few entries draws them all and no « Plus »', async ({ page, isMobile }) => {
  test.skip(isMobile, 'the row exists from 64rem');
  await page.setViewportSize({ width: 1300, height: 800 });
  await mockApi(page);
  await page.goto('/a/ventes/devis');
  const row = page.locator('.design-path');
  await expect(row.locator('.o-navbar__sections > li[data-section]').first()).toBeVisible();
  await expect(row.locator('.o-navbar__sections > li[data-section][hidden]')).toHaveCount(0);
  await expect(row.locator('.o-navbar__more')).toHaveAttribute('data-idle', '');
});
