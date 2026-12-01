// §9.4 AI: the usage table shows the seeded numbers; on the company page, switch a document type on and set a
// monthly budget (each with a written reason); the company page and the usage table follow.
import { expect, test } from '@playwright/test';
import { confirmWithReason, staffLogin, state } from './helpers';

test('4. AI usage numbers, switch a document type on, set a budget', async ({ page }) => {
  const s = state();
  await staffLogin(page, s.staff.admin);
  await page.getByRole('navigation', { name: "Menu de l'administration" }).getByRole('link', { name: 'IA', exact: true }).click();

  // seeded: 2 calls (1 ok, 1 failed), 2 x (1 500 + 300) tokens, 4 + 1 USD, Marchés budget 24 USD -> 20.8 %
  const row = page.getByRole('row').filter({ hasText: 'IA Gamma E2E' });
  await expect(row).toHaveCount(1);
  const cells = row.getByRole('cell');
  await expect(cells.nth(1)).toHaveText('2');
  await expect(cells.nth(2)).toHaveText('1');
  await expect(cells.nth(3)).toHaveText('1');
  await expect(cells.nth(4)).toHaveText(/^3[.\s]?600$/);
  await expect(cells.nth(5)).toHaveText(/^5,00\s?\$(?:US)?$/);
  await expect(cells.nth(6)).toHaveText(/^24,00\s?\$(?:US)?$/);
  await expect(cells.nth(7)).toHaveText(/^20,8\s?%$/);

  // the detail, then the company page (switches and budget are set there)
  await row.getByRole('link', { name: 'IA Gamma E2E' }).click();
  await expect(page.getByRole('cell', { name: 'claude-sonnet-5-5' }).first()).toBeVisible();
  await page.getByRole('link', { name: /Configurer l'IA de l'entreprise/ }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'IA Gamma E2E' })).toBeVisible();

  const toolbar = page.getByRole('toolbar', { name: "Actions sur l'entreprise" });
  await toolbar.getByRole('button', { name: "Configurer la lecture IA" }).click();
  const ai = page.getByRole('dialog', { name: "Configurer la lecture IA d'un type de document" });
  await ai.getByLabel('Type de document', { exact: true }).fill('facture');
  await expect(ai.getByLabel('Lecture IA activée')).toBeChecked();
  // a new document type switched on needs its model and pack version (app.set_ai_doc_switch)
  await ai.getByLabel('Modèle', { exact: true }).fill('claude-haiku-5-5');
  await ai.getByLabel('Version du pack', { exact: true }).fill('2026.11-e2e');
  await confirmWithReason(page, "Configurer la lecture IA d'un type de document", 'Le client veut tester la lecture des factures fournisseurs');
  const sw = page.getByRole('row').filter({ hasText: 'facture' });
  await expect(sw).toContainText('Activé');
  await expect(sw).toContainText('claude-haiku-5-5');
  await expect(sw).toContainText('2026.11-e2e');

  await toolbar.getByRole('button', { name: 'Budget IA' }).click();
  const budget = page.getByRole('dialog', { name: 'Budget IA mensuel' });
  await budget.getByLabel('Budget par mois (USD)').fill('25');
  await confirmWithReason(page, 'Budget IA mensuel', 'Budget relevé à 25 USD, accord du gérant par téléphone');
  await expect(page.locator('.o-field').filter({ has: page.getByText('IA ce mois', { exact: true }) })).toContainText(/5,00\s?\$(?:US)? sur 25,00\s?\$(?:US)?/);

  // the usage table follows the new budget: 5 of 25 = 20 %
  await page.getByRole('navigation', { name: "Menu de l'administration" }).getByRole('link', { name: 'IA', exact: true }).click();
  const after = page.getByRole('row').filter({ hasText: 'IA Gamma E2E' }).getByRole('cell');
  await expect(after.nth(6)).toHaveText(/^25,00\s?\$(?:US)?$/);
  await expect(after.nth(7)).toHaveText(/^20\s?%$/);
});
