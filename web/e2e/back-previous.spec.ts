// Owner 2026-12-15: "every time I get into a page and want to come back, the back button only takes me to the
// applications page". Retour now goes to the page he was on just before, like the browser's Back (same filters, same
// scroll); with no in-app page behind (deep link, fresh tab) it keeps the old "up" address. Desktop and phone
// (both projects), French and Arabic. Mock data only.
import { OWNER } from '../src/apps/accueil/fixtures';
import { SESSION_PROOF_HEADER } from '../src/onboarding/eligibility';
import { GUIDE_TEST_PROOF, guideServer } from '../src/onboarding/fixtures';
import { demoQuotes, quotesFixture } from '../src/apps/ventes/fixtures';
import { defaultOps, mockApi, signedIn } from './mock-api';
import { expect, test, type Page } from './settled';

test.beforeEach(async ({ page }) => {
  await page.clock.setFixedTime(new Date('2026-11-18T09:00:00Z'));
});

/** The area that scrolls the quote list (the list's own scroller when it has one, else the screen). */
const scroller = (page: Page) => page.locator('main .o-list__scroll, main .o-content').first();

/** The scroll keeper (a lazy chunk) listens: from here a scroll is remembered for Back. */
const historyReady = (page: Page) => expect(page.locator('html')).toHaveAttribute('data-history', 'ready');

async function quotes(page: Page) {
  const list = quotesFixture(demoQuotes(40).map((q) => ({ ...q, status: 'draft' as const })));
  await mockApi(page, { ops: [list, ...defaultOps().filter((entry) => entry.op !== list.op)] });
}

for (const lang of ['fr', 'ar'] as const) {
  test(`${lang}: Retour during the record load preserves the filtered list and its position`, async ({ page }) => {
    await quotes(page);
    const path = `/a/ventes/devis?f=draft&lang=${lang}`;
    await page.goto(path);
    await historyReady(page);
    const row = page.locator('main .o-list__row').filter({ visible: true }).nth(3);
    await expect(row).toBeVisible();
    const top = await scroller(page).evaluate((el) => {
      // At this depth the fourth row is fully visible, under the sticky header of the table as on the taller phone
      // cards (the one-line totals start the rows higher than before).
      el.scrollTop = 200;
      return el.scrollTop;
    });
    expect(top).toBe(200);
    await expect(row).toBeInViewport({ ratio: 1 });

    // Keep the new form pending while the URL already names it. The mounted
    // chevron can still belong to the source list in this interval.
    let release!: () => void;
    const pending = new Promise<void>((resolve) => { release = resolve; });
    await page.route('**/assets/*.js', async (route) => {
      await pending;
      await route.continue();
    });
    try {
      await row.click();
      await expect(page).toHaveURL(/\/a\/ventes\/devis\/[^/?]+$/);
      // The list and document both have an Actions button. The old menu must not
      // accept a click intended for the document while its code is still loading.
      const list = page.locator('main .o-list-view');
      await expect(list).toHaveAttribute('inert', '');
      await expect(list.getByRole('button')).toHaveCount(0);
      await page.locator('a.design-back').click();
    } finally {
      release();
    }
    await expect(page).toHaveURL(path);
    await expect(page.locator('main .o-list-view')).not.toHaveAttribute('inert', '');
    // Nouveau ends the title row now, so the first button of the view may be the pager's disabled one
    await expect(page.locator('main .o-list-view').getByRole('button', { name: /^(Actions|إجراءات)$/ }).or(page.locator('main .o-list-view .o-cp__gear')).first()).toBeEnabled();
    await expect.poll(() => scroller(page).evaluate((el) => el.scrollTop)).toBe(top);
  });

  test(`${lang}: list with a filter, scrolled -> record -> Retour = same list, same filter, same scroll`, async ({ page }) => {
    await quotes(page);
    await page.goto(`/a/ventes/devis?f=draft&lang=${lang}`);
    await expect(page.locator('html')).toHaveAttribute('dir', lang === 'ar' ? 'rtl' : 'ltr');
    const rows = page.locator('tr.o-list__row, .o-list__row');
    await expect(rows.nth(20)).toBeVisible({ timeout: 15_000 }).catch(() => undefined);
    await historyReady(page);
    const area = scroller(page);
    await area.evaluate((el) => (el.scrollTop = Math.min(200, el.scrollHeight - el.clientHeight)));
    const top = await area.evaluate((el) => el.scrollTop);
    expect(top).toBe(200);
    // the row now at the top of the visible list
    const row = page.locator('main .o-list__row').filter({ visible: true }).nth(3);
    await row.click();
    await expect(page).toHaveURL(/\/a\/ventes\/devis\/[^/?]+$/);
    const back = page.locator('a.design-back');
    // the chevron keeps its shape and mirror in Arabic
    await expect(back.locator('svg')).toHaveClass(/mo-mirror/);
    await back.click();
    await expect(page).toHaveURL(/\/a\/ventes\/devis\?f=draft&lang=/);
    await expect.poll(() => scroller(page).evaluate((el) => el.scrollTop)).toBe(top);
  });
}

test('a deep link (nothing behind in the app) keeps the "up" address', async ({ page }) => {
  await quotes(page);
  await page.goto('/a/ventes/devis');
  await page.locator('main .o-list__row').filter({ visible: true }).first().click();
  const record = new URL(page.url()).pathname;
  await page.goto(record); // a new page load: the earlier page belongs to another document
  await page.locator('a.design-back').click();
  await expect(page).toHaveURL(/\/a\/ventes\/devis$/);
});

test('Premiers pas -> a step -> Retour = Premiers pas, where it was scrolled', async ({ page }) => {
  await mockApi(page, {
    permissions: OWNER,
    first: guideServer(),
    routes: {
      ...signedIn,
      'GET /v1/web/session': { status: 200, body: { state: 'signed_in', displayName: 'Samir Démo' }, headers: new Headers({ [SESSION_PROOF_HEADER]: GUIDE_TEST_PROOF }) },
    },
  });
  await page.setViewportSize({ width: 360, height: 640 });
  await page.goto('/premiers-pas');
  await expect(page.locator('.mo-onboarding__step')).toHaveCount(6);
  await historyReady(page);
  const guide = page.locator('main .o-content').first();
  await guide.evaluate((el) => (el.scrollTop = el.scrollHeight));
  const top = await guide.evaluate((el) => el.scrollTop);
  expect(top).toBeGreaterThan(0);
  const step = page.locator('.mo-onboarding__step a[href^="/a/"]').filter({ visible: true }).last();
  await step.click();
  await expect(page).not.toHaveURL(/premiers-pas/);
  await page.locator('a.design-back').click();
  await expect(page).toHaveURL(/\/premiers-pas$/);
  await expect(page.locator('.mo-onboarding__step')).toHaveCount(6);
  await expect.poll(() => page.locator('main .o-content').first().evaluate((el) => el.scrollTop)).toBe(top);
});
