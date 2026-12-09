// Arabic RTL e2e verification + screenshot capture for 6 key screens (desktop & phone).
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { OWNER } from '../src/apps/accueil/fixtures';
import { ledgerInvoiceId } from '../src/apps/comptabilite/fixtures';
import { inventaireServer } from '../src/apps/inventaire/fixtures';
import { marchesServer } from '../src/apps/marches/fixtures';
import { adminServer } from '../src/apps/parametres/fixtures';
import { defaultOps, FORM_QUOTES, mockApi } from './mock-api';

const SHOT_DIR = process.env.ARABIC_SHOT_DIR ?? '';
const FULL_PERMS = [
  ...new Set([
    ...OWNER,
    'sales.view',
    'sales.manage',
    'payments.view',
    'vat.view',
    'cash.view',
    'purchases.view',
    'stock.view_movements',
    'stock.post',
    'stock.correct',
    'catalog.edit',
    'tenders.view',
    'tenders.manage',
    'contracts.view',
    'users.manage',
    'company.edit',
    'projects.manage',
    'drive.view',
    'employees.view',
    'crm.view',
    'inbox.view',
    'production.manage',
    'sites.view_all',
  ]),
];

function allOps() {
  const extra = [...inventaireServer().entries, ...marchesServer().entries, ...adminServer().entries];
  const seen = new Set(extra.map((e) => e.op.name));
  return [...extra, ...defaultOps({ permissions: FULL_PERMS }).filter((e) => !seen.has(e.op.name))];
}

async function settle(page: Page) {
  await page.waitForLoadState('networkidle');
  await expect(page.locator('.o-state--loading')).toHaveCount(0);
  await page.evaluate(() => document.fonts.ready);
}

async function shot(page: Page, name: string, project: string) {
  if (!SHOT_DIR) return;
  mkdirSync(SHOT_DIR, { recursive: true });
  await page.screenshot({ path: join(SHOT_DIR, `${name}-${project}.png`), fullPage: false });
}

test('switches to Arabic via UserMenu, sets dir="rtl" and lang="ar", and renders Arabic UI', async ({ page }) => {
  await mockApi(page, { ops: allOps() });
  await page.goto('/apps');
  await settle(page);
  await expect(page.locator('html')).toHaveAttribute('dir', 'ltr');

  await page.locator('.o-navbar__user').click();
  await page.getByRole('menuitem', { name: 'العربية' }).click();

  await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
  await expect(page.locator('html')).toHaveAttribute('lang', 'ar');
  await expect(page.locator('body')).toContainText('المبيعات');
});

const SCREENS: { id: string; path: string; expectText: string }[] = [
  { id: '01-home', path: '/apps?lang=ar', expectText: 'المبيعات' },
  { id: '02-quote', path: `/a/ventes/devis/${FORM_QUOTES.sent}?lang=ar`, expectText: 'عرض أثمان' },
  { id: '03-invoice', path: `/a/comptabilite/factures/${ledgerInvoiceId(4)}?lang=ar`, expectText: 'فاتورة' },
  { id: '04-stock', path: '/a/inventaire/stock?lang=ar', expectText: 'المخزون' },
  { id: '05-tenders', path: '/a/marches/appels-offres?lang=ar', expectText: 'الصفقات' },
  { id: '06-settings', path: '/a/parametres/general?lang=ar', expectText: 'الإعدادات' },
];

for (const s of SCREENS) {
  test(`Arabic RTL screen: ${s.id}`, async ({ page }, testInfo) => {
    await mockApi(page, { ops: allOps() });
    await page.goto(s.path);
    await settle(page);
    await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
    await expect(page.locator('html')).toHaveAttribute('lang', 'ar');
    await expect(page.locator('body')).toContainText(s.expectText);
    await shot(page, s.id, testInfo.project.name);
  });
}
