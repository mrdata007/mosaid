// FW2 (UX audit 2026-12-01, messages and Accueil) in the built app at 894 and 375 px, French and Arabic:
// - MOS-UX-007 / 016: a supplier bill whose number is already posted says so (the bill, a link), and Confirmer's 409
//   is its own dialog (never "Réponse inattendue du serveur");
// - MOS-UX-010: Accueil "Trésorerie" = bank (statement) + cash boxes, both shown;
// - MOS-UX-009: the inbox says the reader's state (off on live: "lecture automatique désactivée"), with the next step;
// - MOS-UX-012: the Vérificateur sees the bill's document and HT / TTC on every money column;
// - MOS-UX-005: "Créer « Nom »" in the quote's client field opens the short client card, pre-filled.
// Run with playwright.fw2.config.ts (port 4182, projects w894 / w375). Baselines: this spec's only.
import { billsGet, billsList, mePermissions, textChatStatus } from '@erp/contract';
import { fixture } from '../src/api/transport';
import { demoBills, DUPLICATE_BILLS, duplicateBills } from '../src/apps/comptabilite/fixtures';
import { demoFixtures } from '../src/apps/fixtures';
import { IB, inboxServer, OFFICE } from '../src/apps/inbox/fixtures';
import { CK, VERIF_NOW, verificationServer } from '../src/apps/verification/fixtures';
import { checksGetAny } from '../src/apps/verification/logic';
import { mockApi, signedIn } from './mock-api';
import { expect, test, type Page } from './settled';

const LANGS = [
  { lang: 'fr', q: '' },
  { lang: 'ar', q: 'lang=ar' },
] as const;

const url = (path: string, q: string) => (q ? `${path}${path.includes('?') ? '&' : '?'}${q}` : path);
const NOW = new Date('2026-12-01T10:00:00Z');
const BUYER = ['sales.view', 'sales.manage', 'partners.view', 'partners.edit', 'purchases.view', 'purchases.draft', 'purchases.manage', 'purchases.post', 'purchase_prices.view', 'supplier_payments.view', 'supplier_payments.record', 'payments.view', 'cash.view'];
const CHECKER = ['text.check', 'partners.view', 'sales.view', 'employees.view', 'purchases.view'];
/** A 2 x 2 grey PNG (invented): a bill's scan as the file route would send it. */
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAEUlEQVR4AWNcAAQMQMDEAAUAJvYChG52FJAAAAAASUVORK5CYII=', 'base64');
const SCAN = '00000000-0000-4000-8000-0000000fd001';
const readerFlag = (on: boolean) => fixture(textChatStatus, { available: false, on: false, allowed: false, budgetBlocked: false, inboxReaderAvailable: on });

async function settle(page: Page) {
  await page.waitForLoadState('networkidle');
  await expect(page.locator('.o-state--loading')).toHaveCount(0);
}

/** No sideways scroll (375 px). */
async function fits(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);
}

test.beforeEach(async ({ page }, info) => {
  // the main config (desktop / phone) has no baselines for this spec: it runs in playwright.fw2.config.ts only
  test.skip(!['w894', 'w375'].includes(info.project.name), 'FW2 spec: playwright.fw2.config.ts');
  await page.clock.setFixedTime(NOW);
});

for (const { lang, q } of LANGS) {
  test.describe(`FW2 messages and Accueil (${lang})`, () => {
    test('MOS-UX-007: a duplicate supplier number is said on the draft, and Confirmer has its own dialog', async ({ page }) => {
      const seen = await mockApi(page, { permissions: BUYER, compta: { extraBills: duplicateBills() } });
      await page.goto(url(`/a/comptabilite/factures-fournisseurs/${DUPLICATE_BILLS.draft}`, q));
      const notice = page.getByTestId('bill-duplicate');
      await expect(notice).toContainText('2026/0002');
      await expect(notice.getByRole('link')).toBeVisible();
      await page.locator('.o-statusbar__buttons .o-btn--primary').first().click();
      const dialog = page.getByRole('dialog');
      await expect(dialog.getByTestId('bill-duplicate-detail')).toContainText('2026/0002');
      await expect(page.getByText(/Réponse inattendue|استجابة غير متوقعة/)).toHaveCount(0);
      expect(seen.filter((r) => r.path === '/v1/op/bills.confirm')).toHaveLength(1);
      await fits(page);
      await settle(page);
      await expect(page).toHaveScreenshot(`bill-duplicate-${lang}.png`);
    });

    test('MOS-UX-016: a bill "À compléter" for a duplicate offers no Checker request', async ({ page }) => {
      await mockApi(page, { permissions: BUYER, compta: { extraBills: duplicateBills() } });
      await page.goto(url(`/a/comptabilite/factures-fournisseurs/${DUPLICATE_BILLS.needsCheck}`, q));
      await expect(page.getByTestId('bill-duplicate')).toContainText('2026/0002');
      await expect(page.getByRole('button', { name: /Demander la vérification|طلب التحقق/ })).toHaveCount(0);
      await fits(page);
    });

    test('MOS-UX-010: Accueil Trésorerie = bank + cash boxes, both shown', async ({ page }) => {
      await mockApi(page, { permissions: BUYER, compta: { dashboard: { sales: null, bills: null, cash: { cashCentimes: 20_000, bankCentimes: 15_000_000, bankAsOf: '2026-11-26' } } } });
      await page.goto(url('/a/accueil/accueil', q));
      const tile = page.locator('[data-tile="cash"]');
      await expect(tile).toContainText('150 200,00');
      await expect(tile.locator('[data-line="bankAsOf"]')).toContainText('26/11/2026');
      await expect(tile.locator('[data-line="bank"]')).toContainText('150 000,00');
      await expect(tile.locator('[data-line="cashRegisters"]')).toContainText('200,00');
      await fits(page);
      await settle(page);
      await expect(tile).toHaveScreenshot(`accueil-treasury-${lang}.png`);
    });

    test('MOS-UX-009: reader off, the upload dialog and the unread item say it, with the next step', async ({ page }) => {
      const permissions = [...OFFICE, 'purchases.draft'];
      const inbox = inboxServer({ permissions });
      const ops = [...[1, 2, 3, 4, 5, 6].map(() => readerFlag(false)), fixture(mePermissions, permissions), ...demoFixtures().filter((f) => f.op !== mePermissions), ...inbox.entries];
      await mockApi(page, { ops, routes: { ...signedIn, 'POST /v1/files': inbox.uploadRoute() } });
      await page.route('**/v1/files/*', (r) => (r.request().method() === 'GET' ? r.fulfill({ status: 200, contentType: 'image/png', body: PNG }) : r.fallback()));
      await page.goto(url(`/a/inbox/boite?item=${IB.unread}`, q));
      const banner = page.locator('[data-reader="off"]');
      await expect(banner).toBeVisible();
      await expect(banner.getByRole('link')).toBeVisible();
      await fits(page);
      await settle(page);
      await expect(banner).toHaveScreenshot(`inbox-item-reader-off-${lang}.png`);
      await page.goto(url('/a/inbox/boite', q));
      await page.getByRole('button', { name: /Envoyer des documents|رفع ملفات/ }).first().click();
      const dialog = page.getByRole('dialog');
      await expect(dialog.locator('[data-reader="off"]')).toBeVisible();
      await expect(dialog.getByRole('progressbar')).toHaveCount(0);
      await fits(page);
      await settle(page);
      await expect(page).toHaveScreenshot(`inbox-upload-reader-off-${lang}.png`);
    });

    test('MOS-UX-012: the Vérificateur sees the document and HT / TTC on the bill lines', async ({ page }) => {
      await page.clock.setFixedTime(new Date(VERIF_NOW));
      const v = verificationServer();
      const { detail } = v.checks.get(CK.bill)!;
      const shown = { ...detail, bill: { ...detail.bill!, fileAttached: true } };
      const bill = { ...demoBills()[1]!, id: detail.subjectId, supplierRef: 'QA-1182', photoPath: `file:${SCAN}` };
      const empty = { rows: [], total: 0, groups: [], totals: null };
      const ops = [
        ...[1, 2, 3, 4].flatMap(() => [fixture(checksGetAny, shown), fixture(billsGet, bill as never), fixture(billsList, empty as never)]),
        fixture(mePermissions, CHECKER),
        ...demoFixtures().filter((f) => f.op !== mePermissions),
        ...v.entries,
      ];
      await mockApi(page, { ops });
      await page.route(`**/v1/files/${SCAN}`, (r) => r.fulfill({ status: 200, contentType: 'image/png', body: PNG }));
      await page.goto(url(`/a/verification/attente?c=${CK.bill}`, q));
      const panel = page.getByTestId('bill-document-panel');
      await expect(panel.getByTestId('bill-document')).toBeVisible();
      await expect(page.locator('.o-verif__lines').first()).toContainText(/TTC|شامل الضريبة/);
      await fits(page);
      await settle(page);
      await expect(page).toHaveScreenshot(`verif-bill-document-${lang}.png`);
    });

    test('MOS-UX-005: "Créer « Nom »" in the quote client field opens the short card, pre-filled', async ({ page }) => {
      await mockApi(page, { permissions: BUYER });
      await page.goto(url('/a/ventes/devis/new', q));
      const field = page.getByRole('combobox').first();
      await field.fill('Atlas Audit UX');
      const create = page.locator('.o-m2o__create');
      await expect(create).toContainText('Atlas Audit UX');
      await create.click();
      const card = page.getByTestId('quick-client');
      await expect(card.locator('input').nth(2)).toHaveValue('Atlas Audit UX');
      await fits(page);
      await settle(page);
      await expect(page).toHaveScreenshot(`quote-new-client-${lang}.png`);
    });
  });
}
