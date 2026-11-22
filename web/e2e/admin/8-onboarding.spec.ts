// §9.8 (slice A8) Create a company (admin, a written reason) -> the access sheet shown once -> the new set-up
// employee logs into the customer app with it (first connection: e-mail, own password, PIN) -> signed in.
import { expect, test } from '@playwright/test';
import { APP_URL, confirmWithReason, staffLogin, state } from './helpers';

const OWN = 'cerise montagne violon 7';
const PIN = '640273';

test('8. create company -> access sheet -> the set-up employee logs into the customer app', async ({ page, browser }) => {
  const s = state();
  await staffLogin(page, s.staff.admin);
  await page.getByRole('button', { name: 'Créer une entreprise' }).click();
  const dialog = page.getByRole('dialog', { name: 'Créer une entreprise' });
  await dialog.getByLabel("Nom de l'entreprise").fill('Ferronnerie Nouvelle E2E');
  await dialog.getByLabel('Nom du propriétaire').fill('Youssef Propriétaire');
  await dialog.getByLabel('Téléphone du propriétaire').fill('0661234501');
  await dialog.getByLabel('Nom de la personne qui installe').fill('Salma Installatrice');
  await dialog.getByLabel('Téléphone de la personne qui installe').fill('0661234502');
  await confirmWithReason(page, 'Créer une entreprise', 'Bon de commande signé reçu, numéro du propriétaire vérifié');

  // the sheet, once
  const sheetDialog = page.getByRole('dialog', { name: "Fiche d'accès" });
  const sheet = sheetDialog.getByTestId('access-sheet');
  await expect(sheet).toContainText('Pour Salma Installatrice');
  await expect(sheet).toContainText(APP_URL);
  const login = (await sheet.locator('dt:has-text("Identifiant") + dd').innerText()).trim();
  const password = (await sheet.locator('dd.mo-sheet__password').innerText()).trim();
  expect(login).not.toBe('');
  expect(password.length).toBeGreaterThanOrEqual(8);
  await expect(sheetDialog.getByText('Ce mot de passe ne sera plus affiché.', { exact: false })).toBeVisible();
  await sheetDialog.getByRole('button', { name: "Ouvrir l'entreprise" }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Ferronnerie Nouvelle E2E' })).toBeVisible();
  await expect(page.getByText(password)).toHaveCount(0);
  await expect(page.locator('.o-field', { hasText: 'Statut' }).first()).toContainText('Essai');

  // the set-up employee, on a new computer, with the sheet
  const context = await browser.newContext({ baseURL: APP_URL });
  const app = await context.newPage();
  await app.goto('/');
  await expect(app.getByRole('heading', { name: "Connexion à Mosaid" })).toBeVisible();
  await app.getByLabel('Identifiant').fill(login);
  await app.getByLabel('Mot de passe').fill(password);
  await app.getByRole('button', { name: 'Continuer' }).click();

  await expect(app.getByRole('heading', { name: 'Première connexion' })).toBeVisible();
  await expect(app.getByRole('heading', { name: /Étape 1 sur 3.*votre e-mail/ })).toBeVisible();
  await app.getByLabel('E-mail', { exact: true }).fill('salma.installatrice@exemple.test');
  await app.getByLabel('Le même e-mail, encore une fois').fill('salma.installatrice@exemple.test');
  await app.getByRole('button', { name: 'Continuer' }).click();
  await app.getByLabel('Nouveau mot de passe').fill(OWN);
  await app.getByLabel('Le même mot de passe, encore une fois').fill(OWN);
  await app.getByRole('button', { name: 'Enregistrer le mot de passe' }).click();

  await expect(app.getByRole('heading', { name: 'Choisissez votre code PIN' })).toBeVisible();
  await app.getByLabel(/^Code PIN/).fill(PIN);
  await app.getByLabel(/encore une fois/).fill(PIN);
  const signedIn = app.waitForResponse(async response =>
    new URL(response.url()).pathname === '/v1/web/session' && response.ok() && (await response.json()).state === 'signed_in',
  );
  await app.getByRole('button', { name: 'Enregistrer le code PIN' }).click();
  await expect(app.locator('#app')).toHaveAttribute('data-permissions', /^[1-9][0-9]*$/);
  expect(await (await signedIn).json()).toMatchObject({ state: 'signed_in', displayName: 'Salma Installatrice' });
  await context.close();
});
