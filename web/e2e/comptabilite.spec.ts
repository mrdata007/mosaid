// W3 Comptabilité in the built app (every op answered by the invented fixtures): the home cards (null section =
// no card), the customer invoices with their payment pills and filters, payments (status with PIN, allocate,
// release), vendor bills without a file ("sans pièce", Checker, attach once), suppliers, Paramètres (owner).
import { expect, test, type Page } from './settled';
import { paymentsSetStatus } from '@erp/contract';
import { failure } from '../src/api/transport';
import { demoDashboard, FORM_BILLS, ledgerInvoiceId, paymentId } from '../src/apps/comptabilite/fixtures';
import { mockApi, signedIn } from './mock-api';

const ACCOUNTANT = ['sales.view', 'sales.manage', 'sales.post', 'partners.view', 'partners.edit', 'payments.view', 'payments.record', 'purchases.view', 'purchases.draft', 'purchases.manage', 'purchases.post', 'supplier_payments.view', 'supplier_payments.record', 'cash.view'];

async function settle(page: Page) {
  await page.waitForLoadState('networkidle');
  await expect(page.locator('.o-state--loading')).toHaveCount(0);
  await page.evaluate(() => document.fonts.ready);
}

test.describe('C-01 Tableau de bord', () => {
  test('the tile opens the cards; each count leads to the list with its filter', async ({ page }) => {
    await mockApi(page, { permissions: ACCOUNTANT });
    await page.goto('/');
    await page.getByRole('link', { name: 'Comptabilité', exact: true }).click();
    await expect(page).toHaveURL(/\/a\/comptabilite\/tableau-de-bord$/);
    const sales = page.getByRole('article', { name: 'Factures clients' });
    await expect(sales.locator('[data-stat="unpaid"]')).toContainText('7 factures non payées');
    await expect(sales.locator('[data-stat="unpaid"]')).toContainText('45 175,50');
    await expect(page.getByRole('article', { name: 'Espèces' })).toContainText('12 500,75');
    await settle(page);
    await expect(page).toHaveScreenshot('dashboard.png');
    await sales.getByRole('link', { name: '2 factures en retard' }).click();
    await expect(page).toHaveURL(/\/a\/comptabilite\/factures\?f=overdue$/);
  });

  test('a section the person may not see has no card (never a 0)', async ({ page }) => {
    await mockApi(page, { permissions: ACCOUNTANT, compta: { dashboard: demoDashboard(['bills']) } });
    await page.goto('/a/comptabilite/tableau-de-bord');
    await expect(page.getByRole('article', { name: 'Factures fournisseurs' })).toBeVisible();
    await expect(page.getByRole('article')).toHaveCount(1);
    await expect(page.getByRole('article', { name: 'Factures fournisseurs' }).locator('[data-stat]')).toHaveCount(1);
  });
});

test.describe('Clients: factures, paiements (C-10, C-11, C-15)', () => {
  test('one payment status picker includes the extra states and retains the selected one', async ({ page }) => {
    await mockApi(page, { permissions: ACCOUNTANT, invoicing: { paymentsView: true } });
    await page.goto('/a/comptabilite/paiements?lang=fr');
    await page.setViewportSize({ width: 390, height: 844 });
    const statuses = page.locator('main .o-status-tabs');
    const picker = statuses.getByRole('combobox');
    await expect(picker.locator('option')).toHaveCount(7);
    await expect(statuses.getByRole('button')).toHaveCount(0);
    await picker.selectOption('cleared');
    await expect(picker).toHaveValue('cleared');
    await page.setViewportSize({ width: 1280, height: 800 });
    await expect(statuses.locator('[data-tab="cleared"]')).toHaveAttribute('aria-pressed', 'true');
    await expect(statuses.locator('.o-tab-more')).toHaveCount(1);
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(picker).toHaveValue('cleared');
  });

  test('Factures clients: Paiement pills, "il y a N jours", the Retard filter', async ({ page }) => {
    await mockApi(page, { permissions: ACCOUNTANT, invoicing: { paymentsView: true } });
    await page.goto('/a/comptabilite/factures');
    const late = page.getByRole('row', { name: /FA-2026-0005/ });
    await expect(late.getByText('Non payée')).toBeVisible();
    await expect(late.getByText('il y a 29 jours')).toBeVisible();
    await settle(page);
    await expect(page).toHaveScreenshot('factures-clients.png');
    await page.goto('/a/comptabilite/factures?f=overdue');
    await expect(page.getByRole('row', { name: /FA-2026-0005/ })).toBeVisible();
    await expect(page.getByRole('row', { name: /FA-2026-0003/ })).toHaveCount(0);
  });

  test('a cheque is cleared with the PIN: one event id, the payment shows Comptabilisé', async ({ page }) => {
    const seen = await mockApi(page, {
      permissions: ACCOUNTANT,
      routes: { ...signedIn, 'POST /v1/auth/step-up': { status: 200, body: { ok: true } } },
      first: [failure(paymentsSetStatus, 401, 'pin_required')],
    });
    // the fixture server's today is 2026-11-18 and the dialog proposes the page's today: pin the page clock
    await page.clock.setFixedTime(new Date('2026-11-18T12:00:00Z'));
    await page.goto(`/a/comptabilite/paiements/${paymentId(10)}`);
    await page.getByRole('button', { name: 'Marquer comme encaissé' }).click();
    const dialog = page.getByRole('dialog', { name: 'Paiement encaissé' });
    await dialog.getByRole('button', { name: 'Marquer comme encaissé' }).click();
    await page.getByLabel(/^Code PIN/).fill('482913');
    await page.getByRole('button', { name: 'Valider' }).click();
    await expect(page.locator('.o-statusbar__step[aria-current="step"]')).toHaveText('Encaissé');
    const sent = seen.filter((r) => r.path === '/v1/op/payments.set_status').map((r) => r.body as { clientEventId: string });
    expect(sent).toHaveLength(2);
    expect(new Set(sent.map((x) => x.clientEventId)).size).toBe(1);
  });

  test('Enregistrer un paiement on an invoice, then Annuler le lettrage: owed again', async ({ page }) => {
    await mockApi(page, { permissions: ACCOUNTANT, invoicing: { paymentsView: true } });
    // the dialog proposes today's date: a fixed day keeps the baseline
    await page.clock.setFixedTime(new Date('2026-11-18T12:00:00Z'));
    await page.goto(`/a/comptabilite/factures/${ledgerInvoiceId(4)}`);
    await page.getByRole('button', { name: 'Enregistrer un paiement' }).click();
    const dialog = page.getByRole('dialog', { name: 'Enregistrer un paiement' });
    await expect(dialog.getByLabel('Montant (DH)')).toHaveValue('4800,00');
    await settle(page);
    await expect(page).toHaveScreenshot('enregistrer-paiement.png');
    const evidence = dialog.getByText('Retenue de TVA ou justificatif espèces', { exact: true });
    await evidence.click();
    await expect(dialog.getByLabel('Référence de l’attestation RAS')).toBeEditable();
    await evidence.click();
    await dialog.getByRole('button', { name: 'Enregistrer le paiement' }).click();
    await expect(page.locator('.o-ribbon')).toContainText(/pay/i);
    await expect(page.getByRole('button', { name: 'Enregistrer un paiement' })).toHaveCount(0);
    await page.getByRole('button', { name: 'Actions' }).click();
    await page.getByRole('menuitem', { name: 'Annuler le lettrage' }).click();
    await page.getByRole('dialog', { name: 'Annuler le lettrage' }).getByRole('button', { name: 'Annuler le lettrage' }).click();
    await expect(page.getByRole('button', { name: 'Enregistrer un paiement' })).toBeVisible();
  });

  // Live test 2026-12-22: 31/11/2026 was stored as today. Here in a real browser: the message under the date box must not
  // push the pressed button from under the pointer or the finger either (the press would not count).
  test('a mistyped date: the payment waits and the cursor goes to the date; corrected, it goes with that date', async ({ page, isMobile }) => {
    const seen = await mockApi(page, { permissions: ACCOUNTANT, invoicing: { paymentsView: true } });
    const sent = () => seen.filter((r) => r.path === '/v1/op/payments.record').map((r) => (r.body as { paidOn: string }).paidOn);
    await page.goto(`/a/comptabilite/factures/${ledgerInvoiceId(4)}`);
    await page.getByRole('button', { name: 'Enregistrer un paiement' }).click();
    const dialog = page.getByRole('dialog', { name: 'Enregistrer un paiement' });
    const day = dialog.getByLabel('Date de paiement');
    const save = dialog.getByRole('button', { name: 'Enregistrer le paiement' });
    const press = () => (isMobile ? save.tap() : save.click());
    await day.fill('31/11/2026');
    await press();
    await expect(day).toBeFocused();
    await expect(day).toHaveValue('31/11/2026');
    await expect(dialog.getByRole('alert')).toHaveText('Date invalide (jj/mm/aaaa)');
    expect(sent()).toEqual([]);
    await day.fill('30/11/2026');
    await press();
    await expect.poll(sent).toEqual(['2026-11-30']);
  });

  test('Paiements list and a payment allocated to an open invoice', async ({ page }) => {
    await mockApi(page, { permissions: ACCOUNTANT, invoicing: { paymentsView: true } });
    await page.goto('/a/comptabilite/paiements');
    await expect(page.getByRole('row', { name: /2026\/0007/ })).toBeVisible();
    await settle(page);
    await expect(page).toHaveScreenshot('paiements.png');
    await page.getByRole('row', { name: /2026\/0007/ }).getByText('Virement').click();
    await page.getByRole('button', { name: 'Affecter' }).click();
    const dialog = page.getByRole('dialog', { name: 'Affecter le paiement' });
    await dialog.getByRole('radio', { name: /FA-2026-0005/ }).check();
    await dialog.getByRole('button', { name: 'Affecter' }).click();
    await expect(page.getByRole('button', { name: 'Affecter' })).toHaveCount(0);
    await expect(page.locator('.o-lines')).toContainText('FA-2026-0005');
  });
});

test.describe('Fournisseurs: factures sans pièce, fournisseurs (C-18, C-20, C-21)', () => {
  test('Factures fournisseurs list with the Sans pièce pill', async ({ page }) => {
    await mockApi(page, { permissions: ACCOUNTANT });
    await page.goto('/a/comptabilite/factures-fournisseurs');
    await expect(page.getByRole('row', { name: /F-221/ }).getByText('Sans pièce')).toBeVisible();
    await settle(page);
    await expect(page).toHaveScreenshot('factures-fournisseurs.png');
  });

  // Live test 2026-12-22: 31/11/2026, due 30/02/2027, was stored as the 15/12/2026 typed before and no due date.
  test('a new bill with mistyped dates waits, the cursor goes to each in turn; corrected, it goes with those dates', async ({ page, isMobile }) => {
    const seen = await mockApi(page, { permissions: ACCOUNTANT });
    const sent = () => seen.filter((r) => r.path === '/v1/op/bills.propose').map((r) => (r.body as { header: { invoiceDate: string; dueDate: string } }).header);
    await page.goto('/a/comptabilite/factures-fournisseurs/new');
    await page.getByRole('combobox', { name: 'Fournisseur' }).fill('Bois');
    await page.getByRole('option', { name: 'Bois du Moyen Atlas' }).click();
    const day = page.getByRole('textbox', { name: 'Date de facturation' });
    const due = page.getByRole('textbox', { name: "Date d'échéance" });
    const save = page.getByRole('button', { name: 'Enregistrer', exact: true }).first();
    const press = () => (isMobile ? save.tap() : save.click());
    await day.fill('15/12/2026');
    await day.press('Tab');
    await day.fill('31/11/2026');
    await due.fill('30/02/2027');
    await press();
    await expect(day).toBeFocused();
    await day.fill('30/11/2026');
    await press();
    await expect(due).toBeFocused();
    expect(sent()).toEqual([]);
    await due.fill('28/02/2027');
    await press();
    await expect.poll(() => sent().map((h) => [h.invoiceDate, h.dueDate])).toEqual([['2026-11-30', '2027-02-28']]);
  });

  test('a bill without a file: banner, Checker request, then the file attached once', async ({ page }) => {
    const seen = await mockApi(page, { permissions: ACCOUNTANT });
    await page.goto(`/a/comptabilite/factures-fournisseurs/${FORM_BILLS.sansPiece}`);
    await expect(page.getByText(/Sans pièce \(saisie à la main\)/)).toBeVisible();
    await settle(page);
    await expect(page).toHaveScreenshot('facture-sans-piece.png');
    await page.getByRole('button', { name: 'Demander la vérification' }).click();
    await expect(page.getByText(/en attente du Vérificateur/)).toBeVisible();
    await page.getByRole('button', { name: 'Joindre la pièce' }).click();
    const dialog = page.getByRole('dialog', { name: 'Joindre la pièce' });
    await dialog.getByLabel('Fichier').setInputFiles({ name: 'facture.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4 demo') });
    await dialog.getByRole('button', { name: 'Joindre' }).click();
    await expect(page.getByRole('button', { name: 'Joindre la pièce' })).toHaveCount(0);
    const upload = seen.find((r) => r.path === '/v1/files');
    expect(upload?.webHeader).toBe('1');
    const attach = seen.find((r) => r.path === '/v1/op/bills.attach_file')?.body as { fileId: string };
    expect(new URLSearchParams((upload!.body as { query: string }).query).get('id')).toBe(attach.fileId);
  });

  test("the owner's own approval is flagged on the bill", async ({ page }) => {
    await mockApi(page, { permissions: ACCOUNTANT });
    await page.goto(`/a/comptabilite/factures-fournisseurs/${FORM_BILLS.selfApproved}`);
    await expect(page.getByText('Auto-approuvée · sans pièce scannée (Samir Démo).')).toBeVisible();
  });

  test('Fournisseurs kanban and a supplier form', async ({ page }) => {
    await mockApi(page, { permissions: ACCOUNTANT });
    await page.goto('/a/comptabilite/fournisseurs');
    await expect(page.getByText('Bois du Moyen Atlas')).toBeVisible();
    await settle(page);
    await expect(page).toHaveScreenshot('fournisseurs.png');
    await page.getByText('Bois du Moyen Atlas').click();
    await expect(page.getByRole('link', { name: /Factures\s*2/ })).toBeVisible();
  });
});

test.describe('Configuration (C-60, C-67)', () => {
  test('Paramètres: the owner sets the number format (PIN op); VAT rates read only', async ({ page }) => {
    const seen = await mockApi(page, { permissions: [...ACCOUNTANT, 'company.edit'] });
    await page.goto('/a/comptabilite/parametres');
    await expect(page.getByRole('radio', { name: 'FA-2026-0001' })).toBeChecked();
    await settle(page);
    await expect(page).toHaveScreenshot('parametres.png');
    await page.getByText("Plus d'options").click();
    const format = page.getByRole('textbox', { name: 'Format du numéro de facture' });
    await expect(format).toHaveValue('{kind_prefix}-{year}-{number:0000}');
    await format.fill('{kind_prefix}/{year}/{number:00000}');
    await page.getByRole('button', { name: 'Enregistrer' }).click();
    await expect.poll(() => seen.filter((r) => r.path === '/v1/op/company.set_invoice_number_format').length).toBe(1);
    // saved: the new format joins the ready examples, chosen
    await expect(page.getByRole('radio', { name: 'FA/2026/00001' })).toBeChecked();
  });

  // 0727 (GA-01 phase 1): the owner question, sent alone with its own op (PIN), the answer reads back.
  test('Paramètres: the owner answers "récupère la TVA sur ses achats ?" Non, the answer reads back', async ({ page }) => {
    const seen = await mockApi(page, { permissions: [...ACCOUNTANT, 'company.edit'] });
    await page.goto('/a/comptabilite/parametres');
    const group = page.getByRole('radiogroup', { name: 'Votre société récupère-t-elle la TVA sur ses achats ?' });
    await expect(group.getByRole('radio', { name: 'Oui : stock et coûts hors taxes' })).toBeChecked();
    await expect(page.getByText("Modifiable jusqu'au premier mouvement de stock", { exact: false })).toBeVisible();
    await group.getByRole('radio', { name: 'Non : stock et coûts TTC' }).check();
    await page.getByRole('button', { name: 'Enregistrer' }).click();
    await expect.poll(() => seen.filter((r) => r.path === '/v1/op/company.set_cost_basis').map((r) => (r.body as { basis: string }).basis)).toEqual(['ttc']);
    expect(seen.filter((r) => r.path === '/v1/op/company.set_invoice_number_format')).toHaveLength(0);
    await expect(group.getByRole('radio', { name: 'Non : stock et coûts TTC' })).toBeChecked();
  });

  test('Taxes lists the VAT rates', async ({ page }) => {
    await mockApi(page, { permissions: ACCOUNTANT });
    await page.goto('/a/comptabilite/taxes');
    await expect(page.getByRole('row').nth(1)).toContainText('%');
  });
});

test('a phone payment row keeps the partner, amount and status together', async ({ page, isMobile }) => {
  test.skip(!isMobile, 'phone layout');
  await mockApi(page, { permissions: ACCOUNTANT, invoicing: { paymentsView: true } });
  await page.goto('/a/comptabilite/paiements');
  const row = page.locator('.o-list__row').first();
  const partner = row.locator('[data-col="partner"]');
  await expect(partner).toBeVisible();
  await expect(partner).toHaveText(/\S/);
  for (const cell of [partner, row.locator('[data-col="amount"]'), row.locator('[data-col="status"]')]) {
    const bounds = await cell.boundingBox();
    expect(bounds).not.toBeNull();
    expect(bounds!.x).toBeGreaterThanOrEqual(0);
    expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(page.viewportSize()!.width);
  }
});
