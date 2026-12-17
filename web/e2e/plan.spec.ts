// Plan 4b Brief W in the built app (plan.status and the refusals answered by invented fixtures): the
// owner's trial home with the indigo trial bar; an expired (read-only) company: the order PDF still opens, a new
// customer is refused with the plain sentence; a blocked company: the lock page, /abonnement, sign-out.
import { aiCreditsStatus, customersCreate } from '@erp/contract';
import { expect, test } from '@playwright/test';
import { failure, fixture } from '../src/api/transport';
import { demoPlan } from '../src/apps/fixtures';
import { FORM_ORDERS } from '../src/apps/ventes/commandes.fixtures';
import { INVOICES, OFFERS, creditFixture, withOffers } from '../src/plan/__tests__/offers.fixtures';
import { mockApi, signedIn } from './mock-api';

const READ_ONLY = 'Essai terminé. Vous pouvez consulter et imprimer vos documents, mais vous ne pouvez plus rien ajouter.';

test('trial home: the indigo bar above the navbar with the days left and the offers link', async ({ page }) => {
  await mockApi(page, { plan: [withOffers(demoPlan({ daysLeft: 12 }))], first: [fixture(aiCreditsStatus, creditFixture())] });
  await page.goto('/');
  const strip = page.locator('.o-plan-strip');
  await expect(strip).toHaveText(/Essai gratuit : il vous reste 12 jours\./);
  await expect(strip).toHaveAttribute('data-tone', 'trial');
  const [s, n] = await Promise.all([strip.boundingBox(), page.locator('.o-navbar').boundingBox()]);
  // the site's announcement bar: inset from the top edge by the page gap, 32 px high, above the navbar
  expect(s!.y).toBeGreaterThan(0);
  expect(s!.y).toBeLessThanOrEqual(24);
  expect(s!.height).toBeLessThanOrEqual(40);
  expect(n!.y).toBeGreaterThanOrEqual(s!.y + s!.height - 1);
  await strip.getByRole('link', { name: 'Voir les offres' }).click();
  await expect(page).toHaveURL(/\/abonnement$/);
  await expect(page.locator('.o-offer')).toHaveCount(3);
  // The catalogue is HT per month. The payment accordion and invoices keep the exact server TTC.
  await expect(page.locator('.o-offer__name')).toHaveText(['Basic', 'Pro', 'Marchés']);
  await expect(page.locator('.o-offer').first()).toContainText('HT/mois');
  await expect(page.locator('.o-offer__price').first()).not.toContainText('par trimestre');
  await page.getByRole('button', { name: '6 mois', exact: true }).click();
  await expect(page.locator('.o-offer').first()).toContainText('6 mois payés d’avance par virement');
  await expect(page.locator('.o-offers__terms')).toContainText('TVA de 20 %');
  await expect(page.locator('.o-offer__current')).toHaveCount(0);
  await expect(page.getByRole('progressbar', { name: 'Crédits IA utilisés' })).toHaveAttribute('aria-valuenow', '0');
  await page.getByRole('button', { name: /Annuel.*2 mois offerts/ }).click();
  await expect(page.locator('.o-offer__ht').first()).toContainText(/2\s990\sDH.*HT\/an/);
  await expect(page.locator('.o-offers')).not.toContainText('Prix sur demande');
  // hidden for the day (12 > 7), stays hidden after a reload
  await page.goto('/');
  await page.getByRole('button', { name: "Masquer pour aujourd'hui" }).click();
  await expect(strip).toHaveCount(0);
  await page.reload();
  await expect(page.locator('.o-navbar')).toBeVisible();
  await expect(strip).toHaveCount(0);
});

test('direct subscription visit keeps the current plan badge and the invoice date accessible', async ({ page }, info) => {
  const phone = info.project.name === 'phone';
  await page.setViewportSize(phone ? { width: 390, height: 844 } : { width: 1280, height: 800 });
  await page.emulateMedia({ colorScheme: phone ? 'dark' : 'light' });
  const plan = withOffers(demoPlan({ state: 'active' }), { tier: 'marches', invoices: INVOICES, offers: { ...OFFERS, setupDue: false } });
  const seen = await mockApi(page, { plan: [plan], first: [fixture(aiCreditsStatus, creditFixture('marches'))] });
  await page.goto('/abonnement?lang=' + (phone ? 'ar' : 'fr'));
  const root = page.locator('main.o-offers');
  await expect(page.locator('html')).toHaveAttribute('dir', phone ? 'rtl' : 'ltr');
  await expect(root.locator('.o-offer__current')).toHaveCount(1);
  await expect(root.locator('[data-card="marches"] .o-offer__current')).toBeVisible();
  await expect(root.locator('.o-offer').first()).not.toHaveCSS('box-shadow', 'none');
  const invoice = root.locator('.o-invoices__row');
  await expect(invoice).toContainText('FAC-2026-0007');
  await expect(invoice).toContainText('01/12/2026');
  expect(seen.filter((request) => request.path.includes('/plan/invoices/'))).toHaveLength(0);
  const contacts = root.locator('.o-offer__button');
  if (await contacts.count()) {
    await expect(contacts).toHaveCount(3);
    const colors = await contacts.evaluateAll((links) => links.map((link) => getComputedStyle(link).backgroundColor));
    expect(new Set(colors).size).toBe(1);
    expect(colors[0]).not.toBe('rgba(0, 0, 0, 0)');
  }
  for (const action of await root.locator('a,button').all()) {
    await action.scrollIntoViewIfNeeded();
    await expect(action).toBeInViewport();
    const size = await action.boundingBox();
    expect(Math.min(size!.width, size!.height)).toBeGreaterThanOrEqual(phone ? 48 : 44);
  }
  expect(await root.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0);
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
