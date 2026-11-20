// §9.2 Companies list -> one company -> extend its trial with a written reason -> its status changes -> the journal
// shows the line (who, action, reason).
import { expect, test } from '@playwright/test';
import { confirmWithReason, openCompany, staffLogin, state } from './helpers';

const REASON = 'Client rappelé, essai prolongé pour finir la mise en place';

test('2. extend a trial with a reason -> status changes -> journal line', async ({ page }) => {
  const s = state();
  await staffLogin(page, s.staff.admin);
  await openCompany(page, 'Menuiserie Essai Fini');

  const status = page.locator('.o-field', { hasText: 'Statut' }).first();
  await expect(status).toContainText('Lecture seule');

  await page.getByRole('toolbar', { name: "Actions sur l'entreprise" }).getByRole('button', { name: "Prolonger l'essai" }).click();
  const dialog = page.getByRole('dialog', { name: "Prolonger l'essai" });
  await dialog.getByLabel("Nombre de jours (à partir d'aujourd'hui)").fill('45');
  await confirmWithReason(page, "Prolonger l'essai", REASON);

  await expect(page.getByText('Modification enregistrée et notée au journal.')).toBeVisible();
  await expect(status).toContainText('Essai');
  await expect(status).not.toContainText('Lecture seule');
  // the plan history holds the move with its reason
  await expect(page.getByRole('cell', { name: REASON })).toBeVisible();

  await page.getByRole('navigation', { name: "Menu de l'administration" }).getByRole('link', { name: 'Journal', exact: true }).click();
  const line = page.getByRole('row').filter({ hasText: REASON });
  await expect(line).toHaveCount(1);
  await expect(line).toContainText(s.staff.admin.email);
  await expect(line).toContainText(s.companies.ended);
});
