// iPhone / iPad Safari zooms into a field under 16 px (office text is 14 px). base.css gives typed fields a 16 px
// floor inside @supports (-webkit-touch-callout: none), i.e. on WebKit for iOS only. This Chrome cannot apply that
// block, so the test checks what it can: the rule ships in the built CSS, its selector takes the typed fields
// (sign-in identifier, list search, a form field) and leaves out the PIN and the checkboxes, and Chrome itself is
// unchanged. Real iPhone behaviour is checked by hand. Invented data only.
import { expect, test, type Page } from '@playwright/test';
import { mockApi } from './mock-api';

async function iosRule(page: Page) {
  return page.evaluate(() => {
    for (const sheet of Array.from(document.styleSheets)) {
      let rules: CSSRuleList;
      try {
        rules = sheet.cssRules;
      } catch {
        continue;
      }
      for (const r of Array.from(rules)) {
        if (r instanceof CSSSupportsRule && r.conditionText.includes('-webkit-touch-callout')) {
          const inner = r.cssRules[0] as CSSStyleRule;
          return { selector: inner.selectorText, size: inner.style.getPropertyValue('font-size') };
        }
      }
    }
    return null;
  });
}

const takes = (page: Page, css: string, selector: string) => page.locator(css).first().evaluate((el, s) => el.matches(s), selector);

test('iOS field floor: shipped, takes the typed fields, leaves the PIN and checkboxes, inert in Chrome', async ({ page }) => {
  await mockApi(page, {
    routes: {
      'GET /v1/web/session': { status: 200, body: { state: 'no_device' } },
      'POST /v1/web/password/reset/available': { status: 200, body: { available: false } },
    },
  });
  await page.goto('/');
  await expect(page.locator('.mo-auth__input').first()).toBeVisible();
  const rule = (await iosRule(page))!;
  expect(rule).not.toBeNull();
  expect(rule.size.replace(/\s/g, '')).toBe('max(16px,1em)');
  expect(await page.evaluate(() => CSS.supports('-webkit-touch-callout', 'none'))).toBe(false);
  expect(await takes(page, '.mo-auth__input', rule.selector)).toBe(true);

  // the PIN keeps its own 20 px
  await page.unroute('**/*');
  await mockApi(page, { routes: { 'GET /v1/web/session': { status: 200, body: { state: 'signed_out', displayName: 'Samir Démo' } } } });
  await page.goto('/');
  await expect(page.locator('.mo-auth__pin')).toBeVisible();
  expect(await takes(page, '.mo-auth__pin', rule.selector)).toBe(false);

  // a list: the search field is taken, a row checkbox is not
  await page.unroute('**/*');
  await mockApi(page, {});
  await page.goto('/a/ventes/devis');
  const search = page.locator('.o-searchview input').first();
  await expect(search).toBeVisible();
  expect(await takes(page, '.o-searchview input', rule.selector)).toBe(true);
  await expect(page.locator('input[type="checkbox"]').first()).toBeAttached();
  expect(await takes(page, 'input[type="checkbox"]', rule.selector)).toBe(false);
});
