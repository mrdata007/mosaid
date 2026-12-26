// Playwright E2E for Mosaid Capture Slice 1B (FR LTR + AR RTL, 390x844 mobile + 1440x900 desktop).
// Saves marketing-ready screenshots to test-results/capture-shots/ for Ali's visual sign-off.
import { expect, test, type Page } from '@playwright/test';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { CAP_IDS } from '../src/apps/capture/fixtures';
import { mockApi } from './mock-api';

const SHOTS_DIR = join(process.cwd(), 'test-results', 'capture-shots');
mkdirSync(SHOTS_DIR, { recursive: true });

const CAP_PERMS = [
  'inbox.submit',
  'inbox.view',
  'inbox.process',
  'expenses.view',
  'expenses.draft',
  'stock.view_movements',
  'users.manage',
  'company.edit',
  'purchases.view',
  'purchases.draft',
];

const ARABIC_INDIC = /[\u0660-\u0669\u06F0-\u06F9]/;

async function assertCleanCopy(page: Page) {
  const text = await page.locator('main').innerText();
  expect(text).not.toMatch(/\bSaid\b/i);
  expect(text).not.toMatch(ARABIC_INDIC);
  // The order is « Commande client / fournisseur », never « bon de commande » (docs/glossary/ui-terms.md)
  const bonDeCommande = text.match(/\bbons? de commande\b/gi);
  expect(bonDeCommande).toBeNull();
}

const VIEWPORTS = [
  { name: 'mobile-390x844', width: 390, height: 844 },
  { name: 'desktop-1440x900', width: 1440, height: 900 },
] as const;

for (const vp of VIEWPORTS) {
  for (const lng of ['fr', 'ar'] as const) {
    test(`Capture upload + review showcase (${lng.toUpperCase()} ${vp.name})`, async ({ page }) => {
      await page.setViewportSize({ width: vp.width, height: vp.height });
      await mockApi(page, {
        permissions: CAP_PERMS,
        capture: { on: true, isOwner: true, canSubmit: true, canProcess: true },
      });

      // 1. Upload screen
      await page.goto(`/a/capture/capturer?lang=${lng}`);
      await expect(
        page.getByText(lng === 'ar' ? 'صوّروا وثائقكم في ثوانٍ' : 'Capturez vos documents en quelques secondes'),
      ).toBeVisible();
      if (lng === 'fr') {
        await expect(page.getByText('Type de document', { exact: true })).toBeVisible();
      } else {
        await expect(page.getByText('ما نوع الوثيقة التي ترسلونها؟', { exact: true })).toBeVisible();
        await expect(page.getByRole('button', { name: /فاتورة \/ وصل تسليم/ })).toBeVisible();
        await expect(page.getByRole('button', { name: /وصل \/ تذكرة/ })).toBeVisible();
        await expect(page.getByRole('button', { name: /ملاحظة بخط اليد/ })).toBeVisible();
        await expect(page.getByRole('button', { name: /صورة مخزون/ })).toBeVisible();
      }
      await expect(page.getByRole('checkbox')).toHaveCount(0);
      await expect(page.locator('html')).toHaveAttribute('dir', lng === 'ar' ? 'rtl' : 'ltr');
      await assertCleanCopy(page);

      const overflowUpload = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
      expect(overflowUpload).toBe(false);
      await page.screenshot({ path: join(SHOTS_DIR, `upload-${lng}-${vp.name}.png`), fullPage: true });

      // 2. Review screen — Receipt with read-only detected details + editable expense fields
      await page.goto(`/a/capture/a-valider?tab=to_validate&item=${CAP_IDS.receiptFuel}&lang=${lng}`);
      await expect(page.getByTestId('receipt-detected-summary')).toBeVisible();
      await expect(page.getByLabel(lng === 'ar' ? 'المجموع مع الضريبة (DH)' : 'Total TTC (DH)')).toBeVisible();
      await expect(page.getByTestId('low-confidence-badge').first()).toBeVisible();
      await assertCleanCopy(page);

      const overflowReceipt = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
      expect(overflowReceipt).toBe(false);
      await page.screenshot({ path: join(SHOTS_DIR, `review-receipt-${lng}-${vp.name}.png`), fullPage: true });

      // 2b. Review screen — Supplier invoice shows real extracted reading from inbox.get
      await page.goto(`/a/capture/a-valider?tab=to_validate&item=${CAP_IDS.invoiceAtlas}&lang=${lng}`);
      await expect(page.getByTestId('invoice-supplier-name')).toContainText('ATLAS MATÉRIAUX SARL');
      await expect(page.getByTestId('invoice-date')).toContainText('17/12/2026');
      await expect(page.getByTestId('invoice-ttc')).toContainText('14 400,00 DH');
      await expect(page.getByTestId('invoice-open-inbox-link')).toBeVisible();
      await assertCleanCopy(page);

      // 3. Review screen — Stock photo range card
      await page.goto(`/a/capture/a-valider?tab=to_validate&item=${CAP_IDS.stockShelf}&lang=${lng}`);
      const range = page.getByTestId('stock-range-0');
      await expect(range).toBeVisible();
      if (lng === 'fr') {
        await expect(range).toContainText('environ 24 cartons (entre 22 et 26)');
      } else {
        await expect(range).toContainText('حوالي 24 صناديق (بين 22 و 26)');
      }
      await assertCleanCopy(page);
      await page.screenshot({ path: join(SHOTS_DIR, `review-stock-${lng}-${vp.name}.png`), fullPage: true });

      // 4. En attente RH tab — unknown item shows one-tap confirm button
      await page.goto(`/a/capture/a-valider?tab=waiting_hr&item=${CAP_IDS.waitingHr}&lang=${lng}`);
      const confirmBtn = page.getByRole('button', {
        name: lng === 'ar' ? 'تأكيد خارج الموارد البشرية وبدء القراءة' : 'Confirmer hors RH et lancer la lecture',
      });
      await expect(confirmBtn).toBeVisible();
      await assertCleanCopy(page);
      await page.screenshot({ path: join(SHOTS_DIR, `waiting-hr-${lng}-${vp.name}.png`), fullPage: true });

      // 5. En attente RH tab — pending item shows calm security-check state (NO bypass button)
      await page.goto(`/a/capture/a-valider?tab=waiting_hr&item=${CAP_IDS.waitingHrPending}&lang=${lng}`);
      await expect(page.getByTestId('hr-pending-state')).toBeVisible();
      await expect(confirmBtn).toHaveCount(0);
      await assertCleanCopy(page);
    });
  }
}

test('Capture interactive flow: toggle in Settings + hidden when OFF', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await mockApi(page, {
    permissions: CAP_PERMS,
    capture: { on: false, isOwner: true, canSubmit: true, canProcess: true },
  });

  await page.goto('/apps');
  await expect(page.getByRole('link', { name: 'Boîte de réception', exact: true })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Capture', exact: true })).toHaveCount(0);

  await page.goto('/a/parametres/general?section=ia');
  const toggle = page.getByRole('checkbox', { name: /Activer Capture pour la société/i });
  await expect(toggle).toBeVisible();
  await expect(toggle).not.toBeChecked();
  await toggle.click();
  await expect(toggle).toBeChecked();
  await page.screenshot({ path: join(SHOTS_DIR, 'settings-capture-fr-desktop-1440x900.png'), fullPage: true });
});

test('Capture interactive flow: confirm hors RH moves item to À valider', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await mockApi(page, {
    permissions: CAP_PERMS,
    capture: { on: true, isOwner: true, canSubmit: true, canProcess: true },
  });

  await page.goto(`/a/capture/a-valider?tab=waiting_hr&item=${CAP_IDS.waitingHr}`);
  await page.getByRole('button', { name: 'Confirmer hors RH et lancer la lecture' }).click();
  await expect(page.getByRole('tab', { name: /À valider/i })).toHaveAttribute('aria-selected', 'true');
});
