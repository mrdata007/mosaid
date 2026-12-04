// Camera barcode scan in the built app on a 375 px phone (Ali 2026-12-03). Chrome's fake camera (a test picture,
// --use-fake-device-for-media-stream, permission granted) feeds the real <video>; the code reader is a stand-in
// BarcodeDetector (desktop Chrome has none) that answers the codes the test queues. Invented data only.
// Pictures of the sheet in French and Arabic go to test-results (for a person to look at), never compared.
import { expect, test, type Page } from './settled';
import { mePermissions } from '@erp/contract';
import { fixture } from '../src/api/transport';
import { chatterServer } from '../src/apps/chatter-fixtures';
import { companyServer, planFixtures } from '../src/apps/fixtures';
import { inventaireServer } from '../src/apps/inventaire/fixtures';
import { l3Server } from '../src/apps/inventaire/l3.fixtures';
import { SCAN_CARTON_CODE, SCAN_PIECE_CODE, SCAN_UNKNOWN_CODE, scanCodeServer } from '../src/apps/inventaire/scan.fixtures';
import { mockApi, signedIn } from './mock-api';

const KEEPER = ['stock.view_movements', 'stock.post', 'stock.correct', 'stock_value.view', 'purchases.view', 'purchases.draft', 'purchases.manage', 'purchases.post', 'partners.view', 'catalog.edit'];

test.use({
  viewport: { width: 375, height: 812 },
  permissions: ['camera'],
  launchOptions: { args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'] },
});

async function open(page: Page, path: string) {
  await mockApi(page, {
    routes: signedIn,
    ops: [...scanCodeServer().entries, fixture(mePermissions, KEEPER), ...companyServer(), ...planFixtures(), ...l3Server().entries, ...inventaireServer().entries, ...chatterServer().entries],
  });
  // the stand-in reader: each frame takes the next queued code (window.__scan)
  await page.addInitScript(() => {
    const w = window as unknown as { __scan: string[]; BarcodeDetector: unknown };
    w.__scan = [];
    w.BarcodeDetector = class {
      static async getSupportedFormats() {
        return ['ean_13', 'ean_8', 'upc_a', 'upc_e', 'code_128', 'code_39', 'itf', 'qr_code'];
      }
      async detect() {
        const code = w.__scan.shift();
        return code ? [{ rawValue: code }] : [];
      }
    };
  });
  await page.goto(path);
  await page.waitForLoadState('networkidle');
}
const scan = (page: Page, code: string) => page.evaluate((c) => (window as unknown as { __scan: string[] }).__scan.push(c), code);

test('a receipt scanned on a phone: +1, a carton = +12, an unknown code (French)', async ({ page }, info) => {
  test.skip(info.project.name !== 'phone', 'phone only');
  await open(page, '/a/inventaire/receptions/new');
  await page.getByRole('button', { name: 'Scanner un code-barres avec la caméra' }).click();
  const sheet = page.getByRole('dialog', { name: 'Scanner la réception' });
  await expect(sheet.getByText('Visez le code-barres avec la caméra.')).toBeVisible();
  // the fake camera really plays
  await expect.poll(() => sheet.locator('video').evaluate((v: HTMLVideoElement) => v.readyState >= 2 && v.videoWidth > 0)).toBe(true);
  await scan(page, SCAN_PIECE_CODE);
  await expect(sheet.getByText('Carreau 60x60 gris · nouveau total : 1 Unité')).toBeVisible();
  await scan(page, SCAN_CARTON_CODE);
  await expect(sheet.getByText('Carreau 60x60 gris · nouveau total : 13 Unité')).toBeVisible();
  await page.screenshot({ path: info.outputPath('scanner-375-fr.png') });
  await scan(page, SCAN_UNKNOWN_CODE);
  await expect(sheet.getByText(`Code inconnu : ${SCAN_UNKNOWN_CODE}`)).toBeVisible();
  await expect(sheet.getByRole('button', { name: 'Associer à un article' })).toBeVisible();
  await page.screenshot({ path: info.outputPath('scanner-375-fr-unknown.png') });
  // nothing wider than the phone
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375);
  await sheet.getByRole('button', { name: 'Terminé' }).click();
  await expect(page.getByRole('textbox', { name: 'Quantité 1' })).toHaveValue('13');
  // the camera is off once the sheet is closed
  await expect(page.locator('video')).toHaveCount(0);
});

test('the scanner sheet in Arabic, right to left', async ({ page }, info) => {
  test.skip(info.project.name !== 'phone', 'phone only');
  await open(page, '/a/inventaire/receptions/new?lang=ar');
  await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
  await page.getByRole('button', { name: 'مسح رمز شريطي بالكاميرا' }).click();
  const sheet = page.getByRole('dialog', { name: 'الاستلام بالمسح' });
  await expect(sheet.getByText('وجّه الكاميرا نحو الرمز الشريطي.')).toBeVisible();
  await scan(page, SCAN_PIECE_CODE);
  await expect(sheet.getByText(/المجموع الجديد: 1/)).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375);
  await page.screenshot({ path: info.outputPath('scanner-375-ar.png') });
});
