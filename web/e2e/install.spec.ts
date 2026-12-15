// "Installer Mosaid sur le téléphone" (/installer), the Accueil install card (phones only) and the "use the phone app"
// hint (a computer without a camera on a scan spot), in French and Arabic, in the built app with invented data.
// The phone UA is set by each test (Playwright's phone frame keeps the desktop UA). Baselines: phone project for
// the guide and the card, desktop project for the hint.
import { mePermissions } from '@erp/contract';
import { fixture, type FixtureEntry } from '../src/api/transport';
import { companyServer, planFixtures } from '../src/apps/fixtures';
import { inventaireServer } from '../src/apps/inventaire/fixtures';
import { OWNER } from '../src/apps/accueil/fixtures';
import { defaultOps, mockApi } from './mock-api';
import { expect, test, type Page } from './settled';

const IPHONE_SAFARI = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1';
const ANDROID_CHROME = 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Mobile Safari/537.36';
const STOREKEEPER = ['stock.view_movements', 'stock.post', 'stock_value.view', 'purchases.view', 'catalog.edit'];

const phoneOnly = () => test.info().project.name === 'phone';
const desktopOnly = () => test.info().project.name === 'desktop';

async function settle(page: Page) {
  await page.waitForLoadState('networkidle');
  await expect(page.locator('.o-state--loading')).toHaveCount(0);
  await page.evaluate(() => document.fonts.ready);
}

async function tall(page: Page) {
  // the app scrolls inside its own frame: a tall window shows the whole guide in one picture
  await page.setViewportSize({ width: 390, height: 2900 });
  await settle(page);
}

async function open(page: Page, path: string, permissions: string[] = OWNER) {
  const mine: FixtureEntry[] = [fixture(mePermissions, permissions), ...companyServer({ permissions }), ...planFixtures(), ...inventaireServer({ valueView: true }).entries];
  const names = new Set(mine.map((e) => e.op.name));
  await mockApi(page, { permissions, ops: [...mine, ...defaultOps({ permissions }).filter((e) => !names.has(e.op.name))] });
  await page.goto(path);
  await settle(page);
}

test.describe('install guide, phone', () => {
  test.beforeEach(async ({ page }) => {
    test.skip(!phoneOnly(), 'phone frame only');
    await page.emulateMedia({ reducedMotion: 'reduce' });
  });

  test.describe('iPhone Safari, French', () => {
    test.use({ userAgent: IPHONE_SAFARI });
    test('three steps and the home screen', async ({ page }) => {
      await open(page, '/installer');
      await expect(page.getByRole('heading', { level: 1 })).toHaveText('Installer Mosaid sur le téléphone');
      await expect(page.getByRole('tab', { name: 'iPhone / iPad' })).toHaveAttribute('aria-selected', 'true');
      await expect(page.getByText('Touchez « Sur l’écran d’accueil »')).toBeVisible();
      await expect(page.getByRole('button', { name: 'Installer', exact: true })).toHaveCount(0);
      await tall(page);
      await expect(page).toHaveScreenshot('install-iphone-fr.png', { fullPage: false });
    });
  });

  test.describe('Android Chrome, French', () => {
    test.use({ userAgent: ANDROID_CHROME });
    test('the browser offers its prompt: a big Installer button', async ({ page }) => {
      await page.addInitScript(() => {
        window.addEventListener('DOMContentLoaded', () => {
          setTimeout(() => {
            const e = Object.assign(new Event('beforeinstallprompt', { cancelable: true }), { prompt: () => Promise.resolve(), userChoice: Promise.resolve({ outcome: 'dismissed' }) });
            window.dispatchEvent(e);
          }, 300);
        });
      });
      await open(page, '/installer');
      await expect(page.getByRole('tab', { name: 'Android' })).toHaveAttribute('aria-selected', 'true');
      await expect(page.getByRole('button', { name: 'Installer', exact: true })).toBeVisible();
      await tall(page);
      await expect(page).toHaveScreenshot('install-android-fr.png', { fullPage: false });
    });
  });

  test.describe('iPhone Safari, Arabic', () => {
    test.use({ userAgent: IPHONE_SAFARI });
    test('right to left, same steps', async ({ page }) => {
      await open(page, '/installer?lang=ar');
      await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
      await expect(page.getByRole('heading', { level: 1 })).toHaveText('تثبيت Mosaid على الهاتف');
      await tall(page);
      await expect(page).toHaveScreenshot('install-iphone-ar.png', { fullPage: false });
    });
  });

  test.describe('Android, Arabic', () => {
    test.use({ userAgent: ANDROID_CHROME });
    test('right to left, Android steps', async ({ page }) => {
      await open(page, '/installer?lang=ar');
      await expect(page.getByRole('tab', { name: 'Android' })).toHaveAttribute('aria-selected', 'true');
      await tall(page);
      await expect(page).toHaveScreenshot('install-android-ar.png', { fullPage: false });
    });
  });
});

test.describe('Accueil install card, phone', () => {
  test.beforeEach(() => test.skip(!phoneOnly(), 'phone frame only'));
  test.use({ userAgent: ANDROID_CHROME });

  test('install targets leave room for a thumb on both the guide link and dismiss button', async ({ page }) => {
    await open(page, '/a/accueil/accueil?lang=ar');
    const card = page.locator('[data-install-card]');
    await expect(card).toBeVisible();
    for (const control of [card.getByRole('link'), card.getByRole('button')]) {
      const box = (await control.boundingBox())!;
      expect(Math.min(box.width, box.height)).toBeGreaterThanOrEqual(48);
    }
  });

  test('shown on a phone, closed once and gone after a reload', async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await open(page, '/a/accueil/accueil');
    const card = page.locator('[data-install-card]');
    await expect(card).toBeVisible();
    await expect(card).toHaveScreenshot('install-card-fr.png');
    await card.getByRole('link').click();
    await expect(page).toHaveURL(/\/installer$/);
    await page.goBack();
    await page.getByRole('button', { name: 'Fermer' }).click();
    await expect(card).toHaveCount(0);
    await page.reload();
    await settle(page);
    await expect(page.locator('[data-install-card]')).toHaveCount(0);
  });

  test('not shown when the app runs installed', async ({ page }) => {
    await page.addInitScript(() => {
      const mm = window.matchMedia.bind(window);
      window.matchMedia = (q: string) => (q === '(display-mode: standalone)' ? ({ ...mm('all'), matches: true, media: q } as MediaQueryList) : mm(q));
    });
    await open(page, '/a/accueil/accueil');
    await expect(page.locator('[data-install-card]')).toHaveCount(0);
  });
});

test.describe('phone hint on a computer', () => {
  test.beforeEach(async ({ page }) => {
    test.skip(!desktopOnly(), 'desktop frame only');
    await page.emulateMedia({ reducedMotion: 'reduce' });
    // a computer with no camera: the scan button has nothing to open
    await page.addInitScript(() => {
      Object.defineProperty(navigator, 'mediaDevices', { value: { getUserMedia: () => Promise.reject(new Error('none')), enumerateDevices: () => Promise.resolve([]) }, configurable: true });
    });
  });

  test('install targets give the desktop guide link a full control height', async ({ page }) => {
    await open(page, '/a/inventaire/stock', STOREKEEPER);
    const link = page.locator('[data-phone-hint="unavailable"]').first().getByRole('link');
    await expect(link).toBeVisible();
    expect((await link.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  });

  test('French: the scan spot says to use the phone app, and links to the guide', async ({ page }) => {
    await open(page, '/a/inventaire/stock', STOREKEEPER);
    const hint = page.locator('[data-phone-hint="unavailable"]').first();
    await expect(hint).toBeVisible();
    await expect(hint).toContainText('Cette fonction s’utilise avec l’application Mosaid sur votre téléphone.');
    await expect(hint).toHaveScreenshot('phone-hint-fr.png');
    await hint.getByRole('link', { name: 'Installer sur le téléphone' }).click();
    await expect(page).toHaveURL(/\/installer$/);
  });

  test('Arabic: same hint, right to left', async ({ page }) => {
    await open(page, '/a/inventaire/stock?lang=ar', STOREKEEPER);
    const hint = page.locator('[data-phone-hint="unavailable"]').first();
    await expect(hint).toBeVisible();
    await expect(hint).toContainText('تُستعمل هذه الميزة مع تطبيق Mosaid على هاتفك.');
    await expect(hint).toHaveScreenshot('phone-hint-ar.png');
  });

  test('motion is off under reduced motion', async ({ page }) => {
    await open(page, '/a/inventaire/stock', STOREKEEPER);
    const names = await page.locator('[data-phone-hint] .mo-phone-hint__icon').first().evaluate((el) => [getComputedStyle(el).animationName, getComputedStyle(el.parentElement!).animationName]);
    expect(names).toEqual(['none', 'none']);
  });
});
