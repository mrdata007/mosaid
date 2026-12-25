// §9.1 Login (e-mail + temporary password, D1-bis) -> the forced password change -> the shell. The session is the
// __Host-mo_adm cookie (HttpOnly, Secure, SameSite=Strict, host-only), invisible to the page.
import { expect, test } from '@playwright/test';
import { ADMIN_URL, goTo, state } from './helpers';

const NEW_PASSWORD = 'olive cartable falaise 42';

test('1. login with the temporary password -> forced change -> shell', async ({ page, context }) => {
  const { first } = state().staff;
  await page.goto(`${ADMIN_URL}/`);
  await expect(page.getByRole('heading', { name: 'Administration Mosaid' })).toBeVisible();

  // a wrong password: the one plain sentence, nothing else
  await page.getByLabel('Adresse e-mail').fill(first.email);
  await page.getByLabel('Mot de passe').fill('pas le bon mot de passe');
  await page.getByRole('button', { name: 'Se connecter' }).click();
  await expect(page.getByText('E-mail ou mot de passe incorrect.')).toBeVisible();
  await expect(page.getByLabel('Mot de passe')).toHaveValue('');

  await page.getByLabel('Mot de passe').fill(first.password);
  await page.getByRole('button', { name: 'Se connecter' }).click();

  // the forced change: nothing else answers before it
  await expect(page.getByRole('heading', { name: 'Choisissez un nouveau mot de passe' })).toBeVisible();
  const blocked = await page.evaluate(async () => {
    const r = await fetch('/admin/v1/companies', { headers: { 'X-Mosaid-Admin': '1' }, credentials: 'same-origin' });
    return { status: r.status, body: (await r.json()) as unknown };
  });
  expect(blocked).toEqual({ status: 403, body: { code: 'password_change_required' } });

  await page.getByLabel('Mot de passe actuel').fill(first.password);
  await page.getByLabel('Nouveau mot de passe', { exact: true }).fill('court');
  await page.getByLabel('Nouveau mot de passe, encore une fois').fill('court');
  await page.getByRole('button', { name: 'Enregistrer' }).click();
  await expect(page.getByText('Le nouveau mot de passe doit contenir au moins 12 caractères.')).toBeVisible();
  await page.getByLabel('Nouveau mot de passe', { exact: true }).fill(NEW_PASSWORD);
  await page.getByLabel('Nouveau mot de passe, encore une fois').fill(NEW_PASSWORD);
  await page.getByRole('button', { name: 'Enregistrer' }).click();

  // the shell: the menus of an admin, the rarer screens behind « Diagnostics » and « Plus », then the companies list
  const nav = page.getByRole('navigation', { name: "Menu de l'administration" });
  await expect(nav).toBeVisible();
  for (const m of ['Aperçu', 'Abonnements', 'Renouvellements', 'Entreprises', 'WhatsApp']) await expect(nav.getByRole('link', { name: m, exact: true })).toBeVisible();
  for (const [group, items] of [
    ['Diagnostics', ['Activité des entreprises', 'Journal des actions', 'Infrastructure']],
    ['Plus', ['Modules', 'Demandes de démo', 'IA', 'Équipe', 'Paiement', 'Santé du système', 'Journal']],
  ] as const) {
    const button = nav.getByRole('button', { name: group, exact: true });
    await button.click();
    await expect(page.getByRole('menuitem')).toHaveText([...items]);
    await button.click();
    await expect(page.getByRole('menuitem')).toHaveCount(0);
  }
  await goTo(page, 'Entreprises');
  await expect(page.getByRole('cell', { name: 'Menuiserie Essai Fini' })).toBeVisible();

  // the cookie: set by the admin program, as in production
  const cookies = await context.cookies(ADMIN_URL);
  const staffCookie = cookies.find((c) => c.name === '__Host-mo_adm');
  expect(staffCookie).toBeDefined();
  expect(staffCookie).toMatchObject({ httpOnly: true, secure: true, sameSite: 'Strict', path: '/', domain: 'localhost' });
  expect(await page.evaluate(() => document.cookie)).toBe('');
  expect(await page.evaluate(() => localStorage.length + sessionStorage.length)).toBe(0);

  // logout -> login page; the new password works, the temporary one no longer does
  await page.getByRole('button', { name: 'Premier Admin' }).click();
  await page.getByRole('menuitem', { name: 'Se déconnecter' }).click();
  await expect(page.getByRole('heading', { name: 'Administration Mosaid' })).toBeVisible();
  await page.getByLabel('Adresse e-mail').fill(first.email);
  await page.getByLabel('Mot de passe').fill(first.password);
  await page.getByRole('button', { name: 'Se connecter' }).click();
  await expect(page.getByText('E-mail ou mot de passe incorrect.')).toBeVisible();
  await page.getByLabel('Mot de passe').fill(NEW_PASSWORD);
  await page.getByRole('button', { name: 'Se connecter' }).click();
  await expect(page.getByRole('navigation', { name: "Menu de l'administration" })).toBeVisible();
});
