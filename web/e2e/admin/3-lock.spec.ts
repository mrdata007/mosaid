// §9.3 Lock a company (admin only, a written reason) -> its user's app (a second browser context, the customer app
// on its own host) shows the blocked screen -> lift the lock -> the app is back. Data untouched.
import { expect, test } from '@playwright/test';
import { confirmWithReason, customerFromLink, openCompany, staffLogin, state } from './helpers';

const PIN = '582941';

test('3. lock a company -> the customer app shows the blocked screen -> unlock', async ({ page, browser }) => {
  const s = state();
  // the company's owner works in the customer app
  const customer = await customerFromLink(browser, s.codes.lock, PIN);
  await expect(customer.page.getByRole('heading', { name: 'Votre essai est terminé. Vos données sont conservées.' })).toHaveCount(0);

  await staffLogin(page, s.staff.admin);
  await openCompany(page, 'Atelier Verrou E2E');
  const toolbar = page.getByRole('toolbar', { name: "Actions sur l'entreprise" });
  const status = page.locator('.o-field', { hasText: 'Statut' }).first();
  await toolbar.getByRole('button', { name: 'Suspendre' }).click();
  await expect(page.getByRole('dialog', { name: "Suspendre l'entreprise" })).toContainText('Les données restent intactes.');
  await confirmWithReason(page, "Suspendre l'entreprise", 'Impayé depuis deux mois, relances restées sans réponse', { password: s.staff.admin.password, pin: '604173' });
  await expect(status).toContainText('Suspendue');
  await expect(toolbar.getByRole('button', { name: 'Suspendre' })).toHaveCount(0);

  // The setup guide remains available during a lock. Open the signed-in home to check the protected shell.
  await customer.page.goto('/a/accueil/accueil');
  await expect(customer.page.getByRole('heading', { name: 'Votre essai est terminé. Vos données sont conservées.' })).toBeVisible();
  await expect(customer.page.locator('#app')).toHaveCount(0);

  // lift the lock (admin): active plan, the app opens again
  await toolbar.getByRole('button', { name: 'Lever la suspension' }).click();
  await confirmWithReason(page, 'Lever la suspension (abonnement actif)', 'Paiement reçu ce matin, accès rendu au client');
  await expect(status).toContainText('Active');

  await customer.page.reload();
  await expect(customer.page.locator('#app')).toHaveAttribute('data-permissions', /^[1-9][0-9]*$/);
  await expect(customer.page.getByRole('heading', { name: 'Votre essai est terminé. Vos données sont conservées.' })).toHaveCount(0);
  await customer.context.close();
});
