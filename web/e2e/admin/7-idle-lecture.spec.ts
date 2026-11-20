// §9.7 An idle session ends (the database's 12 hours: the test ages the session instead of waiting) -> the next
// screen is the login page saying so. Role "lecture" sees no write button and gets 403 by a direct call.
import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { CONTROL, openCompany, pageFetch, staffLogin, state } from './helpers';

test('7a. idle session -> back to the login page', async ({ page }) => {
  const s = state();
  await staffLogin(page, s.staff.idle);
  await expect(page.getByRole('cell', { name: 'Menuiserie Essai Fini' })).toBeVisible();

  const aged = await fetch(`${CONTROL}/age-staff?email=${encodeURIComponent(s.staff.idle.email)}`, { method: 'POST' });
  expect(aged.status).toBe(200);

  await page.getByRole('navigation', { name: "Menu de l'administration" }).getByRole('link', { name: 'Journal', exact: true }).click();
  await expect(page.getByText('Votre session a expiré. Reconnectez-vous.')).toBeVisible();
  await expect(page.getByLabel('Adresse e-mail')).toBeVisible();
  await expect(page.getByRole('navigation', { name: "Menu de l'administration" })).toHaveCount(0);
  expect(await pageFetch(page, 'GET', '/admin/v1/session')).toEqual({ status: 401, text: '{"code":"no_session"}' });

  // a new login works
  await page.getByLabel('Adresse e-mail').fill(s.staff.idle.email);
  await page.getByLabel('Mot de passe').fill(s.staff.idle.password);
  await page.getByRole('button', { name: 'Se connecter' }).click();
  await expect(page.getByRole('navigation', { name: "Menu de l'administration" })).toBeVisible();
});

test('7b. role lecture: no write button, 403 by a direct call', async ({ page }) => {
  const s = state();
  await staffLogin(page, s.staff.lecture);
  await expect(page.locator('.mo-adm-readonly')).toHaveText('Lecture seule');
  await expect(page.getByRole('button', { name: 'Créer une entreprise' })).toHaveCount(0);

  await openCompany(page, 'IA Gamma E2E');
  await expect(page.getByRole('toolbar', { name: "Actions sur l'entreprise" })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Afficher' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Nouvelle fiche' })).toHaveCount(0);

  await page.getByRole('navigation', { name: "Menu de l'administration" }).getByRole('link', { name: 'Demandes de démo', exact: true }).click();
  await expect(page.getByRole('row').filter({ hasText: 'formule@exemple.test' })).toBeVisible();
  await expect(page.getByRole('button', { name: /Changer le suivi/ })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Exporter (CSV)' })).toHaveCount(0);

  // the server refuses anyway: same request as the page would send, from the lecture session
  const reason = 'essai direct sans bouton, doit être refusé';
  const writes: [string, object][] = [
    [`/admin/v1/companies/${s.companies.ai}/plan`, { state: 'trial', trialDays: 30 }],
    [`/admin/v1/companies/${s.companies.ai}/ai-budget`, { limitMicroUsd: 1_000_000 }],
    ['/admin/v1/demo-requests/export', { since: null }],
  ];
  for (const [path, body] of writes) {
    const r = await pageFetch(page, 'POST', path, { ...body, reason, clientEventId: randomUUID() });
    expect(r, path).toEqual({ status: 403, text: '{"code":"forbidden_role"}' });
  }
});
