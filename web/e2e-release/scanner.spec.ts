import { expect, test } from '@playwright/test';
import { local, op, signInFixture } from './browser';
import words from '../src/i18n/ar/views.json' with { type: 'json' };

test.use({ viewport: { width: 375, height: 812 }, isMobile: true, hasTouch: true, permissions: ['camera'],
  launchOptions: { args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'] } });

test('a phone receipt resolves piece, carton and unknown barcodes against the company catalogue in Arabic', async ({ page }) => {
  await signInFixture(page, 'owner');
  const cat = local().cat;
  const piece = '6111000000017', carton = 'R2BOX12', unknown = 'R2UNKNOWN';
  await op(page, 'items.save', { id: cat.wood, packagings: [{ unitId: cat.box, factorToBase: 12 }],
    barcodes: [{ code: piece }, { code: carton, unitId: cat.box }] });
  // Substitute only the physical decoder. Camera stream, page, catalogue lookup and receipt lines are real.
  await page.addInitScript(() => {
    const device = window as unknown as { cameraFrames: string[]; BarcodeDetector: unknown };
    device.cameraFrames = [];
    device.BarcodeDetector = class {
      static async getSupportedFormats() { return ['ean_13', 'code_128']; }
      async detect() { const code = device.cameraFrames.shift(); return code ? [{ rawValue: code }] : []; }
    };
  });
  await page.goto('/a/inventaire/receptions/new?lang=ar');
  await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
  const open = page.getByRole('button', { name: 'مسح رمز شريطي بالكاميرا' });
  await open.click();
  const sheet = page.getByRole('dialog', { name: 'الاستلام بالمسح' });
  await expect.poll(() => sheet.locator('video').evaluate((video: HTMLVideoElement) => video.readyState >= 2)).toBe(true);
  const frames = (...codes: string[]) => page.evaluate(values => (window as unknown as { cameraFrames: string[] }).cameraFrames.push(...values), codes);
  await frames(piece, piece, carton);
  await expect(sheet.getByText(/المجموع الجديد: 13\b/)).toBeVisible();
  await frames(unknown);
  await expect(sheet.getByText(new RegExp(unknown))).toBeVisible();
  await expect(sheet.getByRole('button', { name: words.scan.link })).toBeVisible();
  await sheet.getByRole('button', { name: words.scan.done }).click();
  await expect(page.getByRole('textbox', { name: /الكمية 1/ })).toHaveValue('13');
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375);
  await expect(page.locator('video')).toHaveCount(0);
  // A real permission denial leaves the manual receipt available.
  await page.evaluate(() => { navigator.mediaDevices.getUserMedia = async () => { throw new DOMException('denied', 'NotAllowedError'); }; });
  await open.click();
  await expect(sheet.getByText(words.scan.camera.denied)).toBeVisible();

  // A phone without a native detector needs its lazy reader. Exercise its download failure.
  await page.route('**/assets/zxing-decoder-*.js', route => route.abort('connectionreset'));
  await page.reload();
  await page.evaluate(() => { Reflect.deleteProperty(window, 'BarcodeDetector'); });
  await open.click();
  await expect(sheet.getByRole('alert')).toHaveText(words.scan.camera.readerFailed);
});
