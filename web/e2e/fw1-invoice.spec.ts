// FW1 (UX audit 2026-12-01, the invoice form) in the built app at 894 and 375 px, French and Arabic:
// - MOS-UX-008 / 013: "Nouvelle facture" says every problem at once, each on its line and field (VAT 20 % by default);
// - MOS-UX-001: Échap with typed lines asks before anything is lost;
// - MOS-UX-004: Confirmer on a draft invoice shows the sheet (number, totals, consequence) before posting;
// - MOS-UX-003: switching official invoicing on asks first, the safe answer by default;
// - MOS-UI-009: the draft-cancel question focuses the safe answer.
// Run with playwright.fw1.config.ts (port 4180, projects w894 / w375). Baselines: this spec's only.
import { expect, test, type Page } from '@playwright/test';
import { DEMO_PERMISSIONS } from '../src/apps/fixtures';
import { FORM_INVOICES } from '../src/apps/ventes/factures.fixtures';
import { mockApi } from './mock-api';

const LANGS = [
  { lang: 'fr', q: '', actions: 'Actions' },
  { lang: 'ar', q: 'lang=ar', actions: 'إجراءات' },
] as const;

const url = (path: string, q: string) => (q ? `${path}${path.includes('?') ? '&' : '?'}${q}` : path);
// a fixed day: the dialog shows today's date
const NOW = new Date('2026-12-01T10:00:00Z');
const PERMS = [...DEMO_PERMISSIONS, 'payments.view', 'partners.view', 'company.edit'];

async function settle(page: Page) {
  await page.waitForLoadState('networkidle');
  await expect(page.locator('.o-state--loading')).toHaveCount(0);
  await page.evaluate(() => document.fonts.ready);
}

/** No sideways scroll (375 px). */
async function fits(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);
}

test.beforeEach(async ({ page }, info) => {
  // the main config (desktop / phone) has no baselines for this spec: it runs in playwright.fw1.config.ts only
  test.skip(!['w894', 'w375'].includes(info.project.name), 'FW1 spec: playwright.fw1.config.ts');
  await page.clock.setFixedTime(NOW);
});

for (const { lang, q, actions } of LANGS) {
  test.describe(`FW1 invoice form (${lang})`, () => {
    test('Nouvelle facture: every problem at once, each under its line and field; VAT 20 % by default', async ({ page }) => {
      await mockApi(page, { permissions: PERMS });
      await page.goto(url('/a/ventes/factures', q));
      await page.locator(':is(.o-cp__start, .o-cp__actions) .o-btn--primary').first().click();
      const dialog = page.getByRole('dialog').first();
      const rows = dialog.locator('.o-new-invoice__line:not(.o-new-invoice__head)');
      await expect(rows.nth(0).locator('select').nth(1)).toHaveValue('2000');
      await rows.nth(0).locator('input[maxlength="300"]').fill('Pose');
      await rows.nth(0).locator('input.o-new-invoice__num').nth(1).fill('100');
      const add = dialog.locator('.o-new-invoice__lines > button.o-link');
      await add.click();
      await add.click();
      await rows.nth(1).locator('input[maxlength="300"]').fill('Transport');
      await rows.nth(1).locator('select').nth(1).selectOption('');
      await rows.nth(2).locator('input[maxlength="300"]').fill('Remise');
      await rows.nth(2).locator('input.o-new-invoice__num').nth(1).fill('-50');
      await dialog.locator('.o-dialog__footer .o-btn--primary').click();
      // the customer, line 2's price and rate, line 3's negative price: all at once, the focus on the first
      await expect(dialog.locator('[aria-invalid="true"]')).toHaveCount(4);
      await expect(dialog.locator('[role="alert"]')).toBeVisible();
      await expect(dialog.locator('input[type="search"]')).toBeFocused();
      await fits(page);
      await settle(page);
      await expect(page).toHaveScreenshot(`new-invoice-problems-${lang}.png`);
    });

    test('Nouvelle facture: Échap with a typed line asks first', async ({ page }) => {
      await mockApi(page, { permissions: PERMS });
      await page.goto(url('/a/ventes/factures', q));
      await page.locator(':is(.o-cp__start, .o-cp__actions) .o-btn--primary').first().click();
      const form = page.getByRole('dialog').first();
      await form.locator('input[maxlength="300"]').first().fill('Pose sur chantier');
      await page.keyboard.press('Escape');
      await expect(page.getByRole('dialog')).toHaveCount(2);
      const ask = page.getByRole('dialog').nth(1);
      await expect(ask.locator('.o-dialog__footer .o-btn--primary')).toBeFocused();
      await fits(page);
      await settle(page);
      await expect(page).toHaveScreenshot(`new-invoice-leave-${lang}.png`);
      // Rester: the line is still there
      await ask.locator('.o-dialog__footer button').nth(2).click();
      await expect(page.getByRole('dialog')).toHaveCount(1);
      await expect(form.locator('input[maxlength="300"]').first()).toHaveValue('Pose sur chantier');
    });

    test('Confirmer on a draft invoice: the sheet with the number, the totals and the consequence', async ({ page }) => {
      const seen = await mockApi(page, { permissions: PERMS, invoicingLive: true });
      await page.goto(url(`/a/ventes/factures/${FORM_INVOICES.draft}`, q));
      await page.locator('.o-statusbar__buttons .o-btn--primary').click();
      const sheet = page.getByTestId('post-confirm');
      await expect(sheet).toContainText('FA-2026-0012');
      await expect(page.getByRole('dialog').locator('.o-dialog__footer .o-btn--primary')).toBeFocused();
      expect(seen.filter((r) => r.path === '/v1/op/invoices.post')).toHaveLength(0);
      await fits(page);
      await settle(page);
      await expect(page).toHaveScreenshot(`post-confirm-${lang}.png`);
    });

    test('Official invoicing: switching it on asks first, the safe answer by default', async ({ page }) => {
      const seen = await mockApi(page, { permissions: PERMS });
      await page.goto(url('/a/comptabilite/parametres', q));
      await page.locator('#setting-invoicingLive').check();
      await page.locator('.o-settings__save').click();
      const sheet = page.getByTestId('settings-confirm');
      await expect(sheet.locator('li')).toHaveCount(4);
      await expect(page.getByRole('dialog').locator('.o-dialog__footer button').first()).toBeFocused();
      expect(seen.filter((r) => r.path === '/v1/op/company.set_invoicing_live')).toHaveLength(0);
      await fits(page);
      await settle(page);
      await expect(page).toHaveScreenshot(`invoicing-live-confirm-${lang}.png`);
    });

    test('Annuler on a draft invoice: the safe answer has the focus, the destructive one reads as a danger', async ({ page }) => {
      await mockApi(page, { permissions: PERMS });
      await page.goto(url(`/a/ventes/factures/${FORM_INVOICES.draft}`, q));
      await page.getByRole('button', { name: actions, exact: true }).click();
      await page.locator('.o-menu__item[data-destructive]').click();
      const dlg = page.getByRole('dialog');
      await expect(dlg.locator('.o-dialog__footer button').first()).toBeFocused();
      await expect(dlg.locator('.o-dialog__footer button').first()).toHaveClass(/o-btn--primary/);
      await expect(dlg.locator('.o-dialog__footer button[data-destructive]')).toHaveClass(/o-btn--secondary/);
      await fits(page);
      await settle(page);
      await expect(page).toHaveScreenshot(`cancel-draft-${lang}.png`);
    });
  });
}
