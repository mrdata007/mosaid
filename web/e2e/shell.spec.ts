// W6 in the built app (API answered by fixtures): keyboard order and visible focus, and gate 3 baselines
// of the home grid and an empty app, at both sizes, left-to-right and right-to-left.
import { noticesMine } from '@erp/contract';
import { fixture } from '../src/api/transport';
import { expect, test, type Page } from './settled';
import { demoQuotes, quotesFixture } from '../src/apps/ventes/fixtures';
import { defaultOps, FORM_QUOTES, mockApi } from './mock-api';

test.beforeEach(async ({ page }) => {
  await page.clock.setFixedTime(new Date('2026-11-18T09:00:00Z'));
  await mockApi(page);
});

async function ready(page: Page, path: string) {
  await page.goto(path);
  await expect(page.locator('#app')).toHaveAttribute('data-permissions', '5');
  await page.evaluate(() => document.fonts.ready);
}

test('keyboard: Tab reaches the toolbar and Applications, with visible focus at every stop', async ({ page, isMobile }) => {
  test.skip(isMobile, 'keyboard on the desktop frame');
  await ready(page, '/');
  const stops: { name: string; ring: string }[] = [];
  for (let i = 0; i < 6; i++) {
    await page.keyboard.press('Tab');
    stops.push(
      await page.evaluate(() => {
        const el = document.activeElement as HTMLElement;
        return { name: el.getAttribute('aria-label') ?? el.textContent?.trim() ?? '', ring: getComputedStyle(el).outlineStyle };
      }),
    );
  }
  expect(stops.map((s) => s.name)).toEqual(['Aller au contenu', 'Rechercher une fiche (Ctrl+K)', 'Activités', 'Menu utilisateur : Samir Démo', "Menu d'accueil : Applications", 'Afficher ou réduire le menu']);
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
    await expect(page.locator('tr.o-list__row').first()).toBeVisible();
    await page.evaluate(() => document.fonts.ready);
    await expect(page).toHaveScreenshot(`empty-app${tag}.png`);
  });
}

test('phone: the app sections are in one menu button', async ({ page, isMobile }) => {
  test.skip(!isMobile, 'phone frame only');
  await ready(page, '/a/ventes/commandes');
  await expect(page.getByRole('button', { name: 'Commandes' })).toBeHidden();
  await page.getByRole('button', { name: "Menus de l'application" }).click();
  await expect(page.getByRole('menuitem', { name: 'Devis et commandes' })).toBeVisible();
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow).toBeLessThanOrEqual(0);
});

test('a deep-linked quote returns to its list and the grid stays reachable', async ({ page }) => {
  await ready(page, '/a/ventes/devis/' + FORM_QUOTES.draft);
  await page.getByRole('link', { name: 'Retour', exact: true }).click();
  await expect(page).toHaveURL(/\/a\/ventes\/devis$/);
  await page.getByRole('link', { name: "Menu d'accueil" }).click();
  await expect(page).toHaveURL(/\/apps$/);
  await page.getByRole('button', { name: 'Retour', exact: true }).click();
  await expect(page).toHaveURL(/\/a\/ventes\/devis$/);
});

test('preview and record Back preserve the quote list filters', async ({ page, isMobile }) => {
  const draft = { ...demoQuotes(1)[0]!, id: FORM_QUOTES.draft, status: 'draft' as const };
  const list = quotesFixture([draft]);
  await mockApi(page, { ops: [list, ...defaultOps().filter(entry => entry.op !== list.op)] });
  await ready(page, '/a/ventes/devis?f=draft');
  await page.locator('tr.o-list__row').first().click();
  const record = '/a/ventes/devis/' + FORM_QUOTES.draft;
  await expect(page).toHaveURL(record);
  // A draft opens in the full form on a computer (Aperçu in its status bar); the phone's reading page keeps
  // secondary actions in the menu and links back to Devis.
  if (isMobile) await page.getByRole('button', { name: 'Actions', exact: true }).click();
  const preview = page.getByRole(isMobile ? 'menuitem' : 'button', { name: 'Aperçu', exact: true });
  await expect(preview).toBeVisible();
  await preview.click();
  await expect(page).toHaveURL(record + '/apercu');
  await expect(page.locator('.o-preview-view')).toBeVisible();
  const back = page.getByRole('link', { name: 'Retour', exact: true });
  await expect(back).toHaveAttribute('href', record);
  await back.click();
  await expect(page).toHaveURL(record);
  await expect(page.getByRole('heading', isMobile ? { name: 'Détail du devis', exact: true } : { level: 1, name: 'Devis', exact: true })).toBeVisible();
  // the full form's parent crumb is read with the "/" drawn after it
  const quotes = page.getByRole('link', { name: isMobile ? 'Devis' : /^Devis et commandes( \/)?$/, exact: true });
  await expect(quotes).toHaveAttribute('href', '/a/ventes/devis?f=draft');
  await quotes.click();
  await expect(page).toHaveURL(/\/a\/ventes\/devis\?f=draft$/);
});

test('phone header popovers fit the viewport in both reading directions', async ({ page, isMobile }) => {
  test.skip(!isMobile, 'phone layout');
  const notice = fixture(noticesMine, [{
    id: '00000000-0000-4000-8000-000000000098', kind: 'new_browser',
    subjectUserId: '00000000-0000-4000-8000-000000000099', subjectName: 'Samir Démo',
    lockMinutes: null, createdAt: '2026-11-18T09:00:00Z', read: true,
  }]);
  await mockApi(page, { ops: [notice, ...defaultOps().filter(entry => entry.op !== noticesMine)] });
  await page.setViewportSize({ width: 375, height: 812 });
  for (const [lang, labels] of Object.entries({
    fr: { notices: 'Alertes des comptes', user: /^Menu utilisateur/, activities: 'Activités', theme: 'Mode sombre' },
    ar: { notices: 'تنبيهات الحسابات', user: /^قائمة المستخدم/, activities: 'الأنشطة', theme: 'الوضع الداكن' },
  })) {
    await ready(page, '/a/ventes/devis?lang=' + lang);
    // UX-09: Alerts stay in the phone top bar and its popover fits the viewport
    await page.getByRole('button', { name: labels.notices, exact: true }).click();
    const menu = page.locator('.design-header .o-activity-menu');
    await expect(menu).toBeVisible();
    const bounds = await menu.boundingBox();
    expect(bounds).not.toBeNull();
    expect(bounds!.x).toBeGreaterThanOrEqual(0);
    expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(375);
    await page.keyboard.press('Escape');

    // UX-09: Theme toggle & Activités live inside the phone Profile menu
    await page.getByRole('button', { name: labels.user }).click();
    const profileMenu = page.locator('.design-header .o-dropdown__menu');
    await expect(profileMenu.getByRole('menuitem', { name: labels.theme })).toBeVisible();
    await profileMenu.getByRole('menuitem', { name: labels.activities }).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();
    const dlgBounds = await dialog.boundingBox();
    expect(dlgBounds).not.toBeNull();
    expect(dlgBounds!.x).toBeGreaterThanOrEqual(0);
    expect(dlgBounds!.x + dlgBounds!.width).toBeLessThanOrEqual(375);
    await page.keyboard.press('Escape');
  }
});

test('the app grid fits a 768 px tablet in French and Arabic', async ({ page, isMobile }) => {
  test.skip(isMobile, 'tablet viewport');
  await page.setViewportSize({ width: 768, height: 1024 });
  for (const lang of ['fr', 'ar']) {
    await ready(page, '/apps?lang=' + lang);
    const tiles = page.locator('.o-apps a.o-app');
    await expect(tiles.first()).toBeVisible();
    expect(await tiles.evaluateAll((items) => items.every((item) => {
      const box = item.getBoundingClientRect();
      return box.left >= 0 && box.right <= innerWidth;
    }))).toBe(true);
  }
});

test('A8: top header shows the active company name (full on desktop, ellipsised with title/aria-label on phone)', async ({ page, isMobile }) => {
  if (isMobile) await page.setViewportSize({ width: 375, height: 812 });
  await ready(page, '/a/ventes/devis');
  const company = page.locator('.design-header .design-company');
  await expect(company).toBeVisible();
  const name = (await company.textContent())?.trim() ?? '';
  expect(name.length).toBeGreaterThan(0);
  await expect(company).toHaveAttribute('title', name);
  await expect(company).toHaveAttribute('aria-label', name);
  const box = (await company.boundingBox())!;
  expect(box.x + box.width).toBeLessThanOrEqual(page.viewportSize()!.width);
});
