// §9.5 Demo requests: mark one "contacted" (a written reason, the note shown in the list); export the CSV (admin):
// the download exists, starts with the UTF-8 BOM (French Excel), its header row is right and a formula is neutralised.
import { readFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';
import { confirmWithReason, staffLogin, state } from './helpers';

const BOM = '﻿';
const HEADER = '"Reçue le";"Prénom";"Nom";"Email";"Taille";"Entreprise";"ICE";"Rôle";"Source"';

test('5. demo requests: mark contacted, export the CSV', async ({ page }) => {
  const s = state();
  await staffLogin(page, s.staff.admin);
  await page.getByRole('navigation', { name: "Menu de l'administration" }).getByRole('link', { name: 'Demandes de démo', exact: true }).click();

  const nadia = page.getByRole('row').filter({ hasText: 'nadia.prospect@exemple.test' });
  await expect(nadia).toContainText('Nouvelle');
  await nadia.getByRole('button', { name: 'Changer le suivi de Nadia Prospect' }).click();
  const dialog = page.getByRole('dialog', { name: 'Suivi de la demande de Nadia Prospect' });
  await expect(dialog.getByLabel('Nouveau suivi')).toHaveValue('contacted');
  await confirmWithReason(page, 'Suivi de la demande de Nadia Prospect', 'Appelée ce matin, rendez-vous pris pour une démo');
  await expect(page.getByText('Suivi enregistré et noté au journal.')).toBeVisible();
  await expect(nadia).toContainText('Contactée');
  await expect(nadia).toContainText('Appelée ce matin, rendez-vous pris pour une démo');
  await expect(nadia).toContainText('Admin Essai');

  // export: the file the browser saves
  await page.getByRole('button', { name: 'Exporter (CSV)' }).click();
  await expect(page.getByRole('dialog', { name: 'Exporter les demandes de démo' })).toContainText('loi 09-08');
  const download = page.waitForEvent('download');
  await confirmWithReason(page, 'Exporter les demandes de démo', 'Liste pour la tournée d’appels de la semaine');
  const file = await download;
  expect(file.suggestedFilename()).toMatch(/^demandes-demo-\d{4}-\d{2}-\d{2}\.csv$/);
  const path = await file.path();
  const text = readFileSync(path, 'utf8');
  expect(text.startsWith(BOM)).toBe(true);
  expect(text.startsWith(BOM + BOM)).toBe(false);
  const lines = text.slice(1).split('\r\n');
  expect(lines[0]).toBe(HEADER);
  expect(lines.filter((l) => l !== '')).toHaveLength(3);
  expect(text).toContain('"nadia.prospect@exemple.test"');
  // the formula typed into the public form never reaches a spreadsheet as a formula
  expect(text).toContain(`"'=SOMME(A1)"`);
  await expect(page.getByText('Fichier CSV téléchargé. Export noté au journal.')).toBeVisible();
});
