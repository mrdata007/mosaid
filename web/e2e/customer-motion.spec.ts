import { expect, test, type Page } from '@playwright/test';
import { demoQuotes, quotesFixture } from '../src/apps/ventes/fixtures';
import { defaultOps, FORM_QUOTES, mockApi } from './mock-api';
import { pickView } from './view-switch';

test.use({ reducedMotion: 'no-preference' });

/** Record actual browser animation starts, including short entrances that finish between assertions. */
async function observeScreens(page: Page) {
  await page.addInitScript(() => {
    document.addEventListener('animationstart', (event) => {
      if (event.animationName === 'mo-screen-enter' && event.target instanceof HTMLElement) {
        performance.mark('screen-enter', { detail: event.target.className });
      }
    });
  });
  return () => page.evaluate(() => performance.getEntriesByName('screen-enter', 'mark').map(entry => (entry as PerformanceMark).detail as string));
}

test('sales screens enter once on navigation and keep the list filters on return', async ({ page, isMobile }) => {
  test.skip(isMobile, 'desktop entrances');
  const screens = await observeScreens(page);
  const draft = { ...demoQuotes(1)[0]!, id: FORM_QUOTES.draft, status: 'draft' as const };
  const list = quotesFixture([draft]);
  await mockApi(page, { ops: [list, ...defaultOps().filter(entry => entry.op !== list.op)] });
  await page.goto('/a/ventes/devis?f=draft');
  await expect.poll(screens).toEqual(['o-list-view']);

  await page.getByRole('button', { name: 'Total', exact: true }).click();
  await expect(page).toHaveURL(/sort=total/);
  const search = page.locator('.o-searchview__input');
  await search.fill('Atlas');
  await expect(search).toBeFocused();
  await search.fill('');
  await pickView(page, 'Kanban');
  await expect(page.locator('.o-kanban__card').first()).toBeVisible();
  await expect.poll(async () => (await screens()).at(-1)).toBe('o-view o-kanban-view');
  await pickView(page, 'Liste');
  await page.locator('.o-list__row').first().click();
  // The document reader puts secondary actions in the menu and links back to Devis.
  await page.getByRole('button', { name: 'Actions', exact: true }).click();
  const preview = page.getByRole('menuitem', { name: 'Aperçu', exact: true });
  await expect(preview).toBeVisible();
  await preview.click();
  await expect(page.locator('.o-preview-view')).toBeVisible();
  const back = page.getByRole('link', { name: 'Retour', exact: true });
  await back.click();
  await expect(page.locator('.o-desk-paper')).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Détail du devis', exact: true })).toBeVisible();
  await page.getByRole('link', { name: 'Devis', exact: true }).click();
  await expect(page).toHaveURL(/f=draft/);
  await expect(page.locator('.o-list__row')).toHaveCount(1);
  await expect.poll(screens).toEqual([
    'o-list-view', 'o-view o-kanban-view', 'o-list-view', 'o-form-view', 'o-form-view o-preview-view', 'o-form-view', 'o-list-view',
  ]);
});

test('a draft keeps its focus through search, Escape and a background refresh', async ({ page, isMobile }) => {
  test.skip(isMobile, 'desktop keyboard flow');
  const screens = await observeScreens(page);
  await mockApi(page);
  await page.goto('/a/ventes/devis/' + FORM_QUOTES.draft);
  const quantity = page.getByRole('textbox', { name: 'Quantité 1' });
  await quantity.fill('3');
  await page.keyboard.press('Control+k');
  const dialog = page.getByRole('dialog');
  await expect(dialog).toHaveCSS('animation-name', 'mo-panel-enter');
  await expect(dialog.getByRole('searchbox')).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(quantity).toBeFocused();
  const content = page.locator('.o-form-view > .o-content');
  const scrollTop = await content.evaluate(el => { el.scrollTop = 80; return el.scrollTop; });
  expect(scrollTop).toBeGreaterThan(0);
  const refresh = page.waitForResponse(res => res.url().endsWith('/v1/op/quotes.get'));
  await page.evaluate(() => window.dispatchEvent(new Event('visibilitychange')));
  await refresh;
  await expect(quantity).toHaveValue('3');
  await expect(quantity).toBeFocused();
  expect(await content.evaluate(el => el.scrollTop)).toBe(scrollTop);
  await page.getByRole('button', { name: 'Enregistrer' }).click();
  await expect(page.locator('.o-toast')).toHaveCSS('animation-name', 'mo-panel-enter');
  expect(await screens()).toEqual(['o-form-view']);
});

for (const lang of ['fr', 'ar'] as const) {
  test(`the Documents inspector enters from inline-end in ${lang}`, async ({ page, isMobile }) => {
    test.skip(isMobile, 'desktop inspector');
    const screens = await observeScreens(page);
    await mockApi(page, { permissions: ['drive.view', 'drive.upload', 'drive.manage'] });
    await page.goto('/a/documents/documents?lang=' + lang);
    await page.locator('.o-docs__card').first().click();
    const inspector = page.locator('.o-docs__inspector--doc');
    await expect(inspector).toHaveCSS('animation-name', 'mo-inspector-enter');
    await expect(inspector).toHaveCSS('--mo-inspector-offset', lang === 'ar' ? '-8px' : '8px');
    await expect(page.locator('html')).toHaveAttribute('dir', lang === 'ar' ? 'rtl' : 'ltr');
    await page.getByRole('button', { name: lang === 'ar' ? 'لائحة' : 'Liste', exact: true }).click();
    await expect(page.locator('.o-docs')).toHaveAttribute('data-view', 'list');
    await expect.poll(screens).toEqual(['o-docs', 'o-docs']);
  });
}

test('desktop motion follows width, pointer capability and the live reduced-motion setting', async ({ page, isMobile }) => {
  await mockApi(page);
  await page.goto('/apps');
  const tile = page.locator('a.o-app').first();
  await expect(tile).toBeVisible();
  if (isMobile) {
    await expect(tile).toHaveCSS('transition-duration', '0s');
    await page.setViewportSize({ width: 1280, height: 844 });
    await expect(tile).toHaveCSS('transition-duration', '0s');
  } else {
    await page.setViewportSize({ width: 1023, height: 800 });
    await expect(tile).toHaveCSS('transition-duration', '0s');
    await page.setViewportSize({ width: 1024, height: 800 });
    await expect(tile).toHaveCSS('transition-duration', '0.12s, 0.12s');
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await expect(tile).toHaveCSS('transition-duration', '0s');
  }
  await page.locator('.design-search').click();
  await expect(page.getByRole('dialog')).toHaveCSS('animation-name', 'none');
  await expect(page.locator('.o-home')).toHaveCSS('animation-name', 'none');
});

// the PIN sign-in is the split screen since the login redesign: its form half (.mo-auth__pane) takes the card's entry
test('the sign-in form follows the desktop motion preference and the PIN accepts input immediately', async ({ page, isMobile }) => {
  await mockApi(page, { routes: { 'GET /v1/web/session': { status: 200, body: { state: 'signed_out', displayName: 'Samir Démo' } } } });
  await page.goto('/');
  const card = page.locator('.mo-auth__pane');
  await expect(card).toHaveCSS('animation-name', isMobile ? 'none' : 'mo-screen-enter');
  const pin = card.locator('.mo-auth__pin');
  await expect(pin).toBeFocused();
  await pin.pressSequentially('12');
  await expect(pin).toHaveValue('12');
});
