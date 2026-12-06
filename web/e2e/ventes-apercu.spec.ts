// Plan Block 2 V9 in the built app (invented fixtures): Aperçu on a quote and on an order opens the document
// as the customer would see it, inside the app (no public link); the draft carries "BROUILLON — sans valeur"
// and no number; Imprimer opens the server PDF in a tab opened inside the click; no e-mail can be sent.
// Gate 3 baselines of the preview page (draft quote, order).
import { FORM_INVOICES } from '../src/apps/ventes/factures.fixtures';
import { expect, test, type Page } from './settled';
import { DRAFT_MARK } from '@erp/contract';
import { FORM_ORDERS } from '../src/apps/ventes/commandes.fixtures';
import { FORM_QUOTES, mockApi, signedIn } from './mock-api';

const FILE = '00000000-0000-4000-8000-00000000f9e2';

async function settle(page: Page) {
  await page.waitForLoadState('networkidle');
  await expect(page.locator('.o-state--loading')).toHaveCount(0);
}

test('draft quote: Aperçu -> the preview page shows BROUILLON — sans valeur, no number; back to the form', async ({ page }) => {
  const seen = await mockApi(page);
  await page.goto(`/a/ventes/devis/${FORM_QUOTES.draft}`);
  await expect(page.getByRole('heading', { level: 1, name: 'Nouveau' })).toBeVisible();
  await page.getByRole('button', { name: 'Aperçu' }).click();
  await expect(page).toHaveURL(new RegExp(`/a/ventes/devis/${FORM_QUOTES.draft}/apercu$`));
  const doc = page.getByRole('article', { name: 'Document' });
  await expect(doc.getByRole('note')).toHaveText(DRAFT_MARK);
  await expect(doc.getByRole('heading', { level: 1 })).toHaveText('Devis');
  await expect(doc).not.toContainText('DV-');
  await expect(doc).toContainText('Table en noyer');
  // nothing made on page load (a quote PDF is a new file each time)
  expect(seen.filter((r) => r.path.startsWith('/v1/documents/'))).toHaveLength(0);
  await page.getByRole('link', { name: 'Retour en mode édition' }).click();
  await expect(page).toHaveURL(new RegExp(`/a/ventes/devis/${FORM_QUOTES.draft}$`));
  await expect(page.getByRole('heading', { level: 1, name: 'Nouveau' })).toBeVisible();
});

test('sent quote: number, no mark; Imprimer opens the server PDF in a new tab', async ({ page, context }) => {
  const seen = await mockApi(page, { routes: { ...signedIn, [`POST /v1/documents/quote/${FORM_QUOTES.sent}/pdf`]: { status: 200, body: { fileId: FILE, bytes: 900 } } } });
  await context.route(`**/v1/files/${FILE}`, (route) => route.fulfill({ status: 200, contentType: 'application/pdf', body: '%PDF-1.4\n%%EOF\n' }));
  await page.goto(`/a/ventes/devis/${FORM_QUOTES.sent}/apercu`);
  const doc = page.getByRole('article', { name: 'Document' });
  await expect(doc.getByRole('heading', { level: 1 })).toHaveText('Devis DV-2026-1042');
  await expect(doc.getByRole('note')).toHaveCount(0);
  const [tab] = await Promise.all([context.waitForEvent('page'), page.getByRole('button', { name: 'Imprimer' }).click()]);
  await tab.waitForURL(`**/v1/files/${FILE}`);
  expect(seen.filter((r) => r.path === `/v1/documents/quote/${FORM_QUOTES.sent}/pdf`)).toHaveLength(1);
  // flow gap #2: the quote's e-mail button is live: it opens the real send dialog (never the inert composer) and
  // nothing leaves before the click on Envoyer
  await page.goto(`/a/ventes/devis/${FORM_QUOTES.sent}`);
  await expect(page.getByRole('heading', { level: 1, name: 'DV-2026-1042' })).toBeVisible();
  await page.getByRole('button', { name: 'Envoyer par e-mail' }).click();
  await expect(page.getByRole('dialog', { name: 'Envoyer le devis par e-mail' })).toBeVisible();
  await expect(page.getByRole('dialog', { name: 'Mosaid' })).toHaveCount(0);
  expect(seen.filter((r) => r.path === '/v1/sales/send-document')).toHaveLength(0);
});

test('order: Aperçu -> Bon de commande with its number', async ({ page }) => {
  await mockApi(page);
  await page.goto(`/a/ventes/commandes/${FORM_ORDERS.open}`);
  await expect(page.getByRole('heading', { level: 1, name: 'BC-2026-0087' })).toBeVisible();
  await page.getByRole('button', { name: 'Aperçu' }).click();
  await expect(page).toHaveURL(new RegExp(`/apercu$`));
  await expect(page.getByRole('article', { name: 'Document' }).getByRole('heading', { level: 1 })).toHaveText('Bon de commande BC-2026-0087');
});

test('gate 3: preview of a draft quote and of an order', async ({ page }) => {
  await mockApi(page);
  await page.goto(`/a/ventes/devis/${FORM_QUOTES.draft}/apercu`);
  await settle(page);
  await expect(page.getByRole('article', { name: 'Document' })).toBeVisible();
  await expect(page).toHaveScreenshot('apercu-devis-brouillon.png');
  await page.goto(`/a/ventes/commandes/${FORM_ORDERS.open}/apercu`);
  await settle(page);
  await expect(page.getByRole('article', { name: 'Document' })).toBeVisible();
  await expect(page).toHaveScreenshot('apercu-commande.png');
});

test('invoice preview shows the document in the current tab with download and print', async ({ page }) => {
  await mockApi(page);
  await page.goto(`/a/comptabilite/factures/${FORM_INVOICES.draft}`);
  await page.getByRole('button', { name: 'Aperçu', exact: true }).click();
  const document = page.getByRole('article', { name: 'Document' });
  await expect(document.getByRole('heading', { level: 1 })).toHaveText('Facture client');
  await expect(document.getByRole('note')).toHaveText(DRAFT_MARK);
  await expect(page.getByRole('button', { name: 'Imprimer' })).toBeVisible();
});
