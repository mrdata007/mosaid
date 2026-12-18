// The app's one "i" (views/info/InfoHint, Ali 2026-12-17): a field's hint opens from the "i" after its label, in French
// and Arabic, on a 375 px phone and on the desktop, and the pop-up stays fully inside the window.
// INFO_SHOT_DIR=<folder> also saves screenshots of a form and a settings page with hints (review only, no baseline).
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { mePermissions } from '@erp/contract';
import { expect, test, type Page } from './settled';
import { fixture } from '../src/api/transport';
import { OWNER } from '../src/apps/accueil/fixtures';
import { chatterServer } from '../src/apps/chatter-fixtures';
import { demoFixtures } from '../src/apps/fixtures';
import { adminServer } from '../src/apps/parametres/fixtures';
import { demoProducts, productsServer } from '../src/apps/ventes/produits.fixtures';
import { defaultOps, formServer, mockApi, withoutItems } from './mock-api';

const FIRST = demoProducts()[0]!;
const SHOT_DIR = process.env.INFO_SHOT_DIR ?? '';

function productOps() {
  return [
    ...demoFixtures().filter((f) => f.op !== mePermissions),
    fixture(mePermissions, ['sales.view', 'catalog.edit', 'costs.view', 'stock_value.view']),
    ...withoutItems(formServer().entries),
    ...productsServer().entries,
    ...chatterServer().entries,
  ];
}

function settingsOps() {
  const extra = adminServer().entries;
  const seen = new Set(extra.map((e) => e.op.name));
  const perms = [...new Set([...OWNER, 'sales.view', 'sales.manage', 'users.manage', 'company.edit'])];
  return [...extra, ...defaultOps({ permissions: perms }).filter((e) => !seen.has(e.op.name))];
}

async function settle(page: Page) {
  await page.waitForLoadState('networkidle');
  await expect(page.locator('.o-state--loading')).toHaveCount(0);
  await page.evaluate(() => document.fonts.ready);
}

async function phoneSize(page: Page, isMobile: boolean) {
  if (isMobile) await page.setViewportSize({ width: 375, height: 812 });
}

async function insideWindow(page: Page, selector: string) {
  const box = await page.locator(selector).boundingBox();
  const view = page.viewportSize()!;
  expect(box).not.toBeNull();
  expect(box!.x).toBeGreaterThanOrEqual(0);
  expect(box!.y).toBeGreaterThanOrEqual(0);
  expect(box!.x + box!.width).toBeLessThanOrEqual(view.width);
  expect(box!.y + box!.height).toBeLessThanOrEqual(view.height);
}

for (const lang of ['fr', 'ar'] as const) {
  test(`a field's hint opens from its "i" and stays inside the window (${lang})`, async ({ page, isMobile }) => {
    await phoneSize(page, isMobile);
    await mockApi(page, { ops: productOps() });
    await page.goto(`/a/ventes/produits/${FIRST.id}${lang === 'ar' ? '?lang=ar' : ''}`);
    await settle(page);
    await expect(page.locator('html')).toHaveAttribute('dir', lang === 'ar' ? 'rtl' : 'ltr');
    const field = page.locator('[data-field="invoicePolicy"]');
    // the hint is no longer written under the field
    await expect(field.locator('.o-field__hint')).toHaveCount(0);
    const button = field.locator('.o-info__btn');
    await button.scrollIntoViewIfNeeded();
    await expect(button).toHaveAttribute('aria-expanded', 'false');
    if (lang === 'fr') await expect(button).toHaveAccessibleName('Information : Politique de facturation');
    // a small circle that does not make the label's row taller, with a tap area of at least 44 px on a phone
    const size = await button.evaluate((el) => {
      const r = el.getBoundingClientRect();
      const tap = getComputedStyle(el, '::before');
      return { w: r.width, h: r.height, tapW: parseFloat(tap.width), tapH: parseFloat(tap.height) };
    });
    expect(size.w).toBeLessThan(30);
    expect(size.h).toBeLessThan(30);
    if (isMobile) expect(Math.min(size.tapW, size.tapH)).toBeGreaterThanOrEqual(44);
    await button.click();
    const panel = field.locator('.o-info__panel');
    await expect(panel).toBeVisible();
    await expect(button).toHaveAttribute('aria-expanded', 'true');
    await insideWindow(page, '[data-field="invoicePolicy"] .o-info__panel');
    // the pop-up opens above the label: the field it explains stays in view, not covered
    const select = await field.locator('select').boundingBox();
    const pop = await panel.boundingBox();
    expect(pop!.y + pop!.height).toBeLessThanOrEqual(select!.y);
    // a tap outside closes it; the keyboard opens it again and Escape closes it, the focus staying on the "i"
    await page.locator('h1, .o-form-title, body').first().click({ position: { x: 2, y: 2 } });
    await expect(panel).toBeHidden();
    await button.focus();
    await page.keyboard.press('Enter');
    await expect(panel).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(panel).toBeHidden();
    await expect(button).toBeFocused();
  });
}

// review screenshots only (INFO_SHOT_DIR set): a form and a settings page, FR and AR, closed then open
for (const lang of ['fr', 'ar'] as const) {
  test(`screenshots for review (${lang})`, async ({ page, isMobile }, info) => {
    test.skip(!SHOT_DIR, 'INFO_SHOT_DIR not set');
    mkdirSync(SHOT_DIR, { recursive: true });
    await phoneSize(page, isMobile);
    const q = lang === 'ar' ? '?lang=ar' : '';
    const name = (s: string) => join(SHOT_DIR, `${s}-${lang}-${info.project.name}.png`);
    await mockApi(page, { ops: productOps() });
    await page.goto(`/a/ventes/produits/${FIRST.id}${q}`);
    await settle(page);
    await page.screenshot({ path: name('product-form') });
    const i = page.locator('[data-field="invoicePolicy"] .o-info__btn');
    if (await i.count()) {
      await i.scrollIntoViewIfNeeded();
      await i.click();
      await page.screenshot({ path: name('product-form-open') });
    }
    await mockApi(page, { ops: settingsOps() });
    await page.goto(`/a/ventes/parametres${q}`);
    await settle(page);
    await page.screenshot({ path: name('settings-ventes') });
    const s = page.locator('.o-settings__box .o-info__btn').first();
    if (await s.count()) {
      await s.scrollIntoViewIfNeeded();
      await s.click();
      await page.screenshot({ path: name('settings-ventes-open') });
    }
  });
}
