// Excel / CSV import against the REAL API (plan 2026-11-19 S3; api/src on PGlite, every migration): the owner
// opens Contacts › Clients, gear › "Importer des enregistrements", sends a 300-line CSV made here (3 lines with
// an unreadable ICE), keeps the suggested columns, tests (rien n'est enregistré), filters the refused lines,
// downloads them, imports with the PIN asked by the server (clock moved past the 5 minutes), finds the 297
// customers in the list, and sends the same file again: nothing is created twice.
import { readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';

const PIN = '482913';
const STATE = process.env.E2E_STATE_FILE ?? join(tmpdir(), process.env.MOSAID_E2E_STATE ?? 'mosaid-real-api-e2e.json');
const CONTROL = `http://127.0.0.1:${process.env.MOSAID_E2E_CONTROL_PORT ?? process.env.E2E_CONTROL_PORT ?? 8081}`;
const state = () => JSON.parse(readFileSync(STATE, 'utf8')) as { importsCode: string };

test.use({ timezoneId: 'Africa/Casablanca' });

/** customers.list on the invented names (the list's own query). */
const COUNT_QUERY = { filters: [], groupBy: null, search: { field: 'name', text: 'Client Import' }, sort: { field: 'name', dir: 'asc' }, offset: 0, limit: 1, groupKey: null };

/** 300 invented customers, ';' CSV with a BOM as Excel writes it; lines 11, 21 and 31 carry an unreadable ICE. */
function customersCsv(): Buffer {
  const lines = ['Nom;ICE;Ville'];
  for (let i = 0; i < 300; i++) {
    const bad = i === 9 || i === 19 || i === 29;
    lines.push(`Client Import ${String(i + 1).padStart(3, '0')};${bad ? 'ABC' : `7${String(i).padStart(14, '0')}`};${i % 2 ? 'Fès' : 'Rabat'}`);
  }
  return Buffer.from(`﻿${lines.join('\r\n')}\r\n`, 'utf8');
}

function op<T = unknown>(page: Page, name: string, input: object): Promise<{ status: number; data: T }> {
  return page.evaluate(
    async ([n, body]) => {
      const r = await fetch(`/v1/op/${n}`, { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json', 'X-Mosaid-Web': '1' }, body: JSON.stringify(body) });
      const j = (await r.json()) as { data?: unknown };
      return { status: r.status, data: j.data as never };
    },
    [name, input] as const,
  );
}

async function openImport(page: Page) {
  await page.goto('/a/contacts/contacts?view=list');
  await page.getByRole('button', { name: 'Importer et imports récents' }).click();
  await page.getByRole('menuitem', { name: 'Importer des enregistrements' }).click();
  await expect(page).toHaveURL(/[?&]import=[0-9a-f-]{36}$/);
  await expect(page.getByRole('heading', { name: 'Importer : Clients' })).toBeVisible();
}

async function sendFile(page: Page) {
  await page.getByLabel('Choisir un fichier').setInputFiles({ name: 'clients-ouverture.csv', mimeType: 'text/csv', buffer: customersCsv() });
  await expect(page.getByRole('columnheader', { name: 'Champ Mosaid' })).toBeVisible();
}

test('real API import: Clients from a 300-line file — columns, test, refused lines, PIN, import, same file again', async ({ page }) => {
  test.setTimeout(300_000);
  await page.goto(`/enrol#c=${state().importsCode}`);
  await page.getByLabel(/^Code PIN/).fill(PIN);
  await page.getByLabel(/encore une fois/).fill(PIN);
  await page.getByRole('button', { name: 'Enregistrer le code PIN' }).click();
  await expect(page.locator('#app')).toHaveAttribute('data-permissions', /^[1-9][0-9]*$/);

  // 1. Fichier: the model and the limits, then the file
  await openImport(page);
  await expect(page.getByRole('button', { name: 'Télécharger le modèle' })).toBeVisible();
  await expect(page.getByText(/5 Mo au plus, 5 000 lignes au plus/)).toBeVisible();
  await sendFile(page);

  // 2. Colonnes: guessed from the headers, first values shown
  await expect(page.getByRole('combobox', { name: 'Champ pour la colonne Nom' })).toHaveValue('name');
  await expect(page.getByRole('combobox', { name: 'Champ pour la colonne ICE' })).toHaveValue('ice');
  await expect(page.getByRole('combobox', { name: 'Champ pour la colonne Ville' })).toHaveValue('city');
  await expect(page.getByText('Client Import 001 · Client Import 002 · Client Import 003 · Client Import 004 · Client Import 005')).toBeVisible();

  // 3. Test: three chunks of 100, nothing written, 3 refused
  await page.getByRole('button', { name: 'Tester' }).click();
  await expect(page.getByRole('button', { name: 'Importer les 297 lignes valides' })).toBeVisible({ timeout: 90_000 });
  await expect(page.getByRole('progressbar')).toHaveAttribute('aria-valuetext', '300 / 300');
  expect((await op<{ total: number }>(page, 'customers.list', COUNT_QUERY)).data.total).toBe(0);
  await page.getByRole('checkbox', { name: 'Erreurs seulement' }).check();
  const refusedRows = page.locator('.o-import__lines tbody tr');
  await expect(refusedRows).toHaveCount(3);
  await expect(refusedRows.first().locator('td').first()).toHaveText('11');

  // the refused lines as a file (the server's .xlsx)
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Télécharger les lignes refusées' }).click();
  expect((await download).suggestedFilename()).toMatch(/^lignes-refusees-.*\.xlsx$/);

  // 4. Import: the 5 minutes of the PIN have passed (API clock moved): the server asks, the step-up dialog
  await fetch(`${CONTROL}/advance?ms=360000`, { method: 'POST' });
  await page.getByRole('button', { name: 'Importer les 297 lignes valides' }).click();
  await expect(page.getByRole('heading', { name: 'Confirmez avec votre code PIN' })).toBeVisible({ timeout: 30_000 });
  await fetch(`${CONTROL}/reset`, { method: 'POST' });
  await page.getByLabel(/^Code PIN/).fill(PIN);
  await page.getByRole('button', { name: 'Valider' }).click();
  await expect(page.getByText('Import terminé : 297 lignes enregistrées.')).toBeVisible({ timeout: 120_000 });

  // the customers are in the list
  await page.getByRole('link', { name: 'Retour à la liste' }).click();
  await expect(page).toHaveURL(/\/a\/contacts\/contacts\?view=list$/);
  expect((await op<{ total: number }>(page, 'customers.list', COUNT_QUERY)).data.total).toBe(297);

  // 5. The same file again: every line already imported, nothing created twice
  await openImport(page);
  await sendFile(page);
  await page.getByRole('button', { name: 'Tester' }).click();
  await expect(page.getByRole('button', { name: 'Importer les 297 lignes valides' })).toBeVisible({ timeout: 90_000 });
  await page.getByRole('button', { name: 'Importer les 297 lignes valides' }).click();
  await expect(page.getByText(/^Import terminé : 0 ligne/)).toBeVisible({ timeout: 120_000 });
  expect((await op<{ total: number }>(page, 'customers.list', COUNT_QUERY)).data.total).toBe(297);

  // "Imports récents": both files, done
  await page.goto('/a/contacts/contacts?view=list&import=recent');
  await expect(page.getByRole('cell', { name: 'clients-ouverture.csv' })).toHaveCount(2);
  await expect(page.getByRole('cell', { name: 'Terminé' })).toHaveCount(2);
});
