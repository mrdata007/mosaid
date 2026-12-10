// §9.9 « Activer un virement » (admin): the success path against the real admin program. The e2e server sets an invented
// RISMA identity (RC / ICE / IF) so the seller-identity gate lets the payment through: the form activates the account, the
// success message names the invoice, and the same company then shows as paid (no second activation is offered as a trial).
import { expect, test } from '@playwright/test';
import { ADMIN_URL, staffLogin, state } from './helpers';

test('9. activate a virement: success message with the invoice number, subscription now paid', async ({ page }) => {
  const s = state();
  await staffLogin(page, s.staff.admin);
  await page.goto(`${ADMIN_URL}/abonnements?open=${s.companies.ai}&act=1`);

  const form = page.getByRole('form', { name: 'Activer un virement' });
  await expect(form).toBeVisible();
  await form.getByLabel('Référence du virement').fill('VIR E2E 9');
  await form.getByRole('button', { name: 'Activer', exact: true }).click();

  await expect(page.getByText(/Virement enregistré : accès payé jusqu'au \d{2}\/\d{2}\/\d{4}\./)).toBeVisible();
  await expect(page.getByText(/Facture [A-Z]+-\d{4}-\d{4}/)).toBeVisible();

  // the company page lists the payment
  await page.goto(`${ADMIN_URL}/entreprises/${s.companies.ai}`);
  await expect(page.getByRole('cell', { name: 'VIR E2E 9' })).toBeVisible();
});
