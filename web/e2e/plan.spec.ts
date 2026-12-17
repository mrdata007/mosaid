// Plan 4b Brief W in the built app (plan.status and the refusals answered by invented fixtures): the
// owner's trial home with the gold strip; an expired (read-only) company: the order PDF still opens, a new
// customer is refused with the plain sentence; a blocked company: the lock page, /abonnement, sign-out.
import { customersCreate } from '@erp/contract';
import { expect, test } from '@playwright/test';
import { failure } from '../src/api/transport';
import { demoPlan } from '../src/apps/fixtures';
import { FORM_ORDERS } from '../src/apps/ventes/commandes.fixtures';
import { withOffers } from '../src/plan/__tests__/offers.fixtures';
import { mockApi, signedIn } from './mock-api';

const READ_ONLY = 'Essai terminé. Vous pouvez consulter et imprimer vos documents, mais vous ne pouvez plus rien ajouter.';

test('trial home: the gold strip above the navbar with the days left and the offers link', async ({ page }) => {
  await mockApi(page, { plan: [withOffers(demoPlan({ daysLeft: 12 }))] });
  await page.goto('/');
  const strip = page.locator('.o-plan-strip');
  await expect(strip).toHaveText(/Essai gratuit : il vous reste 12 jours\./);
  await expect(strip).toHaveAttribute('data-tone', 'trial');
  const [s, n] = await Promise.all([strip.boundingBox(), page.locator('.o-navbar').boundingBox()]);
  expect(s!.y).toBe(0);
  expect(n!.y).toBeGreaterThanOrEqual(s!.height - 1);
  await strip.getByRole('link', { name: 'Voir les offres' }).click();
  await expect(page).toHaveURL(/\/abonnement$/);
  await expect(page.locator('.o-offer')).toHaveCount(3);
  // 1455: the grid's names and the TTC price first; no "Prix sur demande"
  await expect(page.locator('.o-offer__name')).toHaveText(['Atelier', 'Pro', 'Marchés']);
  await expect(page.locator('.o-offer').first()).toContainText('TTC pour 6 mois');
  await expect(page.locator('.o-offer__price').first()).not.toContainText('par trimestre');
  await expect(page.locator('.o-offers')).not.toContainText('Prix sur demande');
  // hidden for the day (12 > 7), stays hidden after a reload
  await page.goto('/');
  await page.getByRole('button', { name: "Masquer pour aujourd'hui" }).click();
  await expect(strip).toHaveCount(0);
  await page.reload();
  await expect(page.locator('.o-navbar')).toBeVisible();
  await expect(strip).toHaveCount(0);
});

test('expired (read-only): the red strip; the order PDF still opens; a new customer is refused with the plain sentence', async ({ page }) => {
  const fileId = '00000000-0000-4000-8000-00000000f12e';
  const seen = await mockApi(page, {
    plan: [demoPlan({ access: 'read_only', daysLeft: -2 })],
    first: [failure(customersCreate, 403, 'account_read_only')],
    routes: { ...signedIn, [`POST /v1/documents/order/${FORM_ORDERS.open}/pdf`]: { status: 200, body: { fileId, bytes: 900 } } },
  });
  // the PDF tab (a new page of the same browser context) gets a small PDF
  await page.context().route(`**/v1/files/${fileId}`, (route) => route.fulfill({ status: 200, contentType: 'application/pdf', body: '%PDF-1.4\n%%EOF\n' }));
  await page.goto(`/a/ventes/commandes/${FORM_ORDERS.open}`);
  await expect(page.locator('.o-plan-strip')).toContainText(READ_ONLY);
  // V9: the PDF is the gear's Imprimer (Aperçu is now the in-app preview page)
  await page.getByRole('button', { name: 'Actions' }).click();
  const [tab] = await Promise.all([page.waitForEvent('popup'), page.getByRole('menuitem', { name: 'Imprimer' }).click()]);
  await expect.poll(() => tab.url()).toContain(`/v1/files/${fileId}`);
  await tab.close();
  // Nouveau (a customer): the write is refused by the server; the person reads the sentence, never a code
  await page.goto('/a/ventes/clients/new');
  await page.getByRole('radio', { name: 'Particulier' }).check();
  await page.getByRole('textbox', { name: 'Nom' }).fill('Hassan K.');
  await page.getByRole('button', { name: 'Enregistrer' }).click();
  await expect(page.locator('.o-toast[data-tone="danger"]')).toHaveText(READ_ONLY);
  await expect(page.getByRole('alert')).toContainText(READ_ONLY);
  await expect(page.locator('body')).not.toContainText('account_read_only');
  expect(seen.filter((r) => r.path === '/v1/op/customers.create')).toHaveLength(1);
  // plan.status was read again after the refusal
  expect(seen.filter((r) => r.path === '/v1/op/plan.status').length).toBeGreaterThanOrEqual(2);
});

test('blocked: the lock page instead of the app; /abonnement reachable; sign-out', async ({ page }) => {
  const seen = await mockApi(page, { plan: [demoPlan({ access: 'blocked' })] });
  await page.goto('/a/ventes/devis');
  await expect(page.getByRole('heading', { level: 1, name: 'Votre essai est terminé. Vos données sont conservées.' })).toBeVisible();
  await expect(page.locator('.o-navbar')).toHaveCount(0);
  expect(seen.filter((r) => r.path === '/v1/op/quotes.list')).toHaveLength(0);
  await page.getByRole('link', { name: 'Voir les offres' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Nos offres' })).toBeVisible();
  await page.getByRole('link', { name: 'Retour' }).click();
  await page.getByRole('button', { name: 'Se déconnecter' }).click();
  await expect.poll(() => seen.filter((r) => r.path === '/v1/web/logout').length).toBe(1);
});
