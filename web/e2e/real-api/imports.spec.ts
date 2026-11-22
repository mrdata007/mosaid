// Excel / CSV import against the REAL API (plan 2026-11-19 S3; api/src on PGlite, every migration): the owner
// opens Contacts › Clients, gear › "Importer des enregistrements", sends a 300-line CSV made here (3 lines with
// an unreadable ICE), keeps the suggested columns, tests (rien n'est enregistré), filters the refused lines,
// downloads them, imports with the PIN asked by the server (clock moved past the 60-minute window), finds the 297
// customers in the list, and sends the same file again: nothing is created twice. Then (fix round A) a
// workbook made here like the QA's: a hidden first sheet, a title row above the header, an empty line in the
// middle and a total under the data, read on the right sheet and line and imported cleanly.
import { readFileSync } from 'node:fs';
import { crc32 } from 'node:zlib';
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

/** A plain .xlsx (stored ZIP, inline strings) made here: sheets in order, `hidden` ones hidden. */
function xlsxOf(sheets: { name: string; rows: (string | null)[][]; hidden?: boolean; merge?: string }[]): Buffer {
  const esc = (v: string) => v.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const col = (i: number) => String.fromCharCode(65 + i);
  const sheetXml = (rows: (string | null)[][], merge?: string) =>
    '<?xml version="1.0" encoding="UTF-8"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>' +
    rows
      .map((r, i) => `<row r="${i + 1}">${r.map((v, j) => (v === null || v === '' ? '' : `<c r="${col(j)}${i + 1}" t="inlineStr"><is><t>${esc(v)}</t></is></c>`)).join('')}</row>`)
      .join('') +
    `</sheetData>${merge ? `<mergeCells count="1"><mergeCell ref="${merge}"/></mergeCells>` : ''}</worksheet>`;
  const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
  const parts: [string, string][] = [
    [
      '[Content_Types].xml',
      '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>' +
        sheets.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join('') +
        '</Types>',
    ],
    ['_rels/.rels', `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${REL}/officeDocument" Target="xl/workbook.xml"/></Relationships>`],
    [
      'xl/workbook.xml',
      `<?xml version="1.0" encoding="UTF-8"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="${REL}"><sheets>` +
        sheets.map((x, i) => `<sheet name="${esc(x.name)}" sheetId="${i + 1}"${x.hidden ? ' state="hidden"' : ''} r:id="rId${i + 1}"/>`).join('') +
        '</sheets></workbook>',
    ],
    [
      'xl/_rels/workbook.xml.rels',
      '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
        sheets.map((_, i) => `<Relationship Id="rId${i + 1}" Type="${REL}/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join('') +
        '</Relationships>',
    ],
    ...sheets.map((x, i): [string, string] => [`xl/worksheets/sheet${i + 1}.xml`, sheetXml(x.rows, x.merge)]),
  ];
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const [name, text] of parts) {
    const data = Buffer.from(text, 'utf8');
    const n = Buffer.from(name, 'utf8');
    const crc = crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x21, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(n.length, 26);
    locals.push(local, n, data);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x21, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(n.length, 28);
    central.writeUInt32LE(offset, 42);
    centrals.push(central, n);
    offset += 30 + n.length + data.length;
  }
  const cd = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(parts.length, 8);
  end.writeUInt16LE(parts.length, 10);
  end.writeUInt32LE(cd.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cd, end]);
}

/** The QA-like workbook: hidden "Archive 2019" first, then "Clients" (title, empty row, header, 5 customers with an empty line among them, a total). */
function qaWorkbook(): Buffer {
  return xlsxOf([
    { name: 'Archive 2019', hidden: true, rows: [['Ancien', 'Secret'], ['A', 'B']] },
    {
      name: 'Clients',
      merge: 'A1:C1',
      rows: [
        ['Liste des clients exportés le 20/11/2026'],
        [],
        ['Client', 'N° ICE', 'Ville'],
        ['Classeur Atlas', '800000000000011', 'Fès'],
        ['Classeur Bahia', '800000000000022', 'Rabat'],
        [],
        ['Classeur Cèdre', '', 'Ifrane'],
        ['Classeur Dunes', '', 'Merzouga'],
        ['Classeur Erg', '800000000000055', 'Zagora'],
        [],
        ['Total clients exportés', '', ''],
      ],
    },
  ]);
}

const CLASSEUR_QUERY = { ...COUNT_QUERY, search: { field: 'name', text: 'Classeur' } };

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

  // 4. Move past the 60-minute business PIN window, then restore the API clock before confirming.
  try {
    expect((await fetch(`${CONTROL}/advance?ms=${61 * 60_000}`, { method: 'POST' })).ok).toBe(true);
    await page.getByRole('button', { name: 'Importer les 297 lignes valides' }).click();
    await expect(page.getByRole('heading', { name: 'Confirmez avec votre code PIN' })).toBeVisible({ timeout: 30_000 });
  } finally {
    expect((await fetch(`${CONTROL}/reset`, { method: 'POST' })).ok).toBe(true);
  }
  await page.getByLabel(/^Code PIN/).fill(PIN);
  await page.getByRole('button', { name: 'Valider' }).click();
  await expect(page.getByText('Import terminé : 297 lignes enregistrées.')).toBeVisible({ timeout: 120_000 });

  // the customers are in the list
  await page.getByRole('link', { name: 'Retour à la liste' }).click();
  await expect(page).toHaveURL(/\/a\/contacts\/contacts\?view=list$/);
  expect((await op<{ total: number }>(page, 'customers.list', COUNT_QUERY)).data.total).toBe(297);

  // 5. The same file again: every line already imported, nothing to import (BUG-10: the count says so)
  await openImport(page);
  await sendFile(page);
  await page.getByRole('button', { name: 'Tester' }).click();
  await expect(page.getByRole('button', { name: 'Rien à importer' })).toBeDisabled({ timeout: 90_000 });
  expect((await op<{ total: number }>(page, 'customers.list', COUNT_QUERY)).data.total).toBe(297);

  // "Imports récents": both files, the first done, the second tested
  await page.goto('/a/contacts/contacts?view=list&import=recent');
  await expect(page.getByRole('cell', { name: 'clients-ouverture.csv' })).toHaveCount(2);
  await expect(page.getByRole('cell', { name: 'Terminé' })).toHaveCount(1);
  await expect(page.getByRole('cell', { name: 'Testé' })).toHaveCount(1);
  // 6. Fix round A: the QA-like workbook (hidden first sheet, title row, empty middle line, total)
  await openImport(page);
  await page.getByLabel('Choisir un fichier').setInputFiles({ name: 'clients-classeur.xlsx', mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', buffer: qaWorkbook() });
  await expect(page.getByRole('columnheader', { name: 'Champ Mosaid' })).toBeVisible({ timeout: 60_000 });
  await expect(page.getByRole('combobox', { name: 'Feuille' })).toHaveValue('Clients');
  await expect(page.getByRole('combobox', { name: 'Ligne des titres' })).toHaveValue('3');
  // 0219: another sheet, then back, on the SAME job (no new job, no upload of the day used)
  const jobUrl = page.url();
  const jobsBefore = (await op<unknown[]>(page, 'imports.list', {})).data.length;
  await page.getByRole('combobox', { name: 'Feuille' }).selectOption('Archive 2019');
  await expect(page.getByRole('combobox', { name: 'Feuille' })).toHaveValue('Archive 2019');
  await expect(page.getByText('Ancien', { exact: true })).toBeVisible();
  await page.getByRole('combobox', { name: 'Feuille' }).selectOption('Clients');
  await expect(page.getByRole('combobox', { name: 'Ligne des titres' })).toHaveValue('3');
  expect(page.url()).toBe(jobUrl);
  expect((await op<unknown[]>(page, 'imports.list', {})).data.length).toBe(jobsBefore);
  // a reload keeps the reading (the file itself is gone: the choice is shown, not offered)
  await page.reload();
  await expect(page.getByText('Feuille lue : Clients')).toBeVisible();
  await expect(page.getByText('Titres lus à la ligne 3 du fichier')).toBeVisible();
  await expect(page.getByRole('combobox', { name: 'Champ pour la colonne Client' })).toHaveValue('name');
  await expect(page.getByRole('combobox', { name: 'Champ pour la colonne N° ICE' })).toHaveValue('ice');
  await page.getByRole('button', { name: 'Tester' }).click();
  await expect(page.getByRole('button', { name: 'Importer les 5 lignes valides' })).toBeEnabled({ timeout: 60_000 });
  await expect(page.getByText("Test terminé (rien n'est enregistré)")).toBeVisible();
  await expect(page.getByText(/est obligatoire/)).toHaveCount(0);
  await page.getByRole('button', { name: 'Importer les 5 lignes valides' }).click();
  const pin = page.getByRole('heading', { name: 'Confirmez avec votre code PIN' });
  const done = page.getByText('Import terminé : 5 lignes enregistrées.');
  await expect(pin.or(done)).toBeVisible({ timeout: 60_000 });
  if (await pin.isVisible()) {
    await page.getByLabel(/^Code PIN/).fill(PIN);
    await page.getByRole('button', { name: 'Valider' }).click();
  }
  await expect(done).toBeVisible({ timeout: 60_000 });
  expect((await op<{ total: number }>(page, 'customers.list', CLASSEUR_QUERY)).data.total).toBe(5);

  // "Imports récents" names the kind of import
  await page.goto('/a/contacts/contacts?view=list&import=recent');
  await expect(page.getByRole('columnheader', { name: 'Données' })).toBeVisible();
  await expect(page.getByRole('cell', { name: 'clients-classeur.xlsx' })).toBeVisible();
});

