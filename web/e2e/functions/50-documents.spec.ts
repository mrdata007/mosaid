// Documents (docs/functions/documents.md): drive, inspector, papers, workspaces, tags, bin, settings.
import { readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { asRole, expirePin } from './helpers';
import { skip, step } from './rec';

const M = 'documents';
const ready = async (p: Page) => { await p.waitForLoadState('networkidle'); await expect(p.locator('.o-state--loading')).toHaveCount(0); };
/** Selects a card; the list refreshes right after an upload, so the click is repeated until the card is pressed. */
const pick = (p: Page, name: RegExp) => expect(async () => { const c = p.getByRole('button', { name }).first(); await c.click(); await expect(c).toHaveAttribute('aria-pressed', 'true', { timeout: 1500 }); }).toPass({ timeout: 15000 });
const PNG = join(tmpdir(), 'mosaid-ft-face.png');
const PDF = join(tmpdir(), 'mosaid-ft-doc.pdf');
const TXT = join(tmpdir(), 'mosaid-ft-note.txt');
const TXT2 = join(tmpdir(), 'mosaid-ft-note2.txt');
writeFileSync(PDF, '%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 200]>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF');
writeFileSync(TXT, 'Premier fichier de test fonction — version 1');
writeFileSync(TXT2, 'Deuxième contenu — version 2');
test.describe.configure({ mode: 'serial' });

test('Documents drive: panel, upload, inspector', async ({ browser }) => {
  test.setTimeout(400_000);
  const { page } = await asRole(browser, 'owner');
  await page.goto('/a/documents/documents');
  await ready(page);
  await step(M, 'Documents — drive layout (panel, views, meter)', page, async () => {
    await expect(page.getByText('Espace de travail').first()).toBeVisible();
    await expect(page.getByText('Tous', { exact: true }).first()).toBeVisible();
    await expect(page.getByText('Corbeille', { exact: true }).first()).toBeVisible();
    await expect(page.getByText('Lié', { exact: true }).first()).toBeVisible();
    await expect(page.getByText('Non lié', { exact: true }).first()).toBeVisible();
    await expect(page.getByText(/Stockage/)).toBeVisible();
    await expect(page.getByText('Aucun document sélectionné')).toBeVisible();
    await page.getByRole('button', { name: 'Liste' }).click();
    await page.getByRole('button', { name: 'Kanban' }).click();
  });
  await step(M, 'Ajouter un fichier (primary)', page, async () => {
    // pick a workspace where the owner can write (first child of the tree)
    await page.getByRole('button', { name: 'Société', exact: true }).click();
    await page.locator('input[type=file]').first().setInputFiles([PDF, PNG, TXT]);
    await expect(page.getByText('Document ajouté').first()).toBeVisible({ timeout: 20000 });
    await expect(page.getByText('mosaid-ft-note.txt').first()).toBeVisible();
    await expect(page.getByText('mosaid-ft-doc.pdf').first()).toBeVisible();
    await expect(page.getByText('mosaid-ft-face.png').first()).toBeVisible();
  });
  await step(M, 'Inspector: Nom du document (rename)', page, async () => {
    await pick(page, /mosaid-ft-note\.txt/);
    const name = page.getByLabel('Nom du document');
    await expect(name).toHaveValue('mosaid-ft-note.txt');
    await name.fill('Note chantier renommée.txt');
    await name.press('Enter');
    await expect(page.getByText('Note chantier renommée.txt').first()).toBeVisible();
  });
  await step(M, 'Télécharger', page, async () => {
    const dl = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Télécharger', exact: true }).first().click();
    const d = await dl;
    expect(readFileSync((await d.path())!, 'utf8')).toBe('Premier fichier de test fonction — version 1');
  });
  await step(M, 'Aperçu', page, async () => {
    expect(await page.getByRole('button', { name: 'Aperçu' }).count(), 'a .txt file has no Aperçu').toBe(0);
    await pick(page, /mosaid-ft-doc\.pdf/);
    const pop = page.context().waitForEvent('page');
    await page.getByRole('button', { name: 'Aperçu' }).or(page.getByRole('link', { name: 'Aperçu' })).first().click();
    const p2 = await pop;
    await p2.waitForLoadState();
    expect(p2.url()).toMatch(/files|blob|v1/);
    await p2.close();
    await pick(page, /Note chantier renommée\.txt/);
  });
  await step(M, 'Nouvelle version', page, async () => {
    await page.locator('input[type=file]').last().setInputFiles(TXT2);
    await expect(page.getByText('Nouvelle version enregistrée')).toBeVisible();
    await expect(page.getByText('v2').first()).toBeVisible();
    const dl = page.waitForEvent('download');
    await page.getByRole('button', { name: /Télécharger la version 1/ }).click();
    const d = await dl;
    expect(readFileSync((await d.path())!, 'utf8')).toBe('Premier fichier de test fonction — version 1');
  });
  await step(M, 'Section « Versions »: Restaurer la vn', page, async () => {
    await page.getByRole('button', { name: /Restaurer la v1/ }).click();
    await expect(page.getByText('Version restaurée (nouvelle version)')).toBeVisible();
    await expect(page.getByText('(copie de la v1)')).toBeVisible();
  });
  await step(M, 'Verrouiller / Déverrouiller', page, async () => {
    await page.getByRole('button', { name: 'Verrouiller', exact: true }).click();
    await expect(page.getByText('Verrouillé', { exact: true }).first()).toBeVisible();
    await expect(page.getByRole('button', { name: 'Nouvelle version' })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Corbeille', exact: true }).first()).toBeVisible();
    await page.getByRole('button', { name: 'Déverrouiller' }).click();
    await expect(page.getByRole('button', { name: 'Verrouiller', exact: true })).toBeVisible();
  });
  await step(M, 'Section « Pièce »: Enregistrer', page, async () => {
    const sel = page.getByLabel('Type de pièce');
    await sel.selectOption({ index: 1 });
    await page.getByLabel('Émise le').fill('01/01/2026');
    await page.getByLabel('Expire le').fill('15/12/2026');
    await page.getByRole('button', { name: 'Enregistrer', exact: true }).last().click();
    await expect(page.getByText('Expire bientôt').first()).toBeVisible();
    await page.goto('/a/documents/pieces');
    await ready(page);
    await expect(page.getByText('Note chantier renommée.txt')).toBeVisible();
    await expect(page.getByText('Expire bientôt').first()).toBeVisible();
  });
  await step(M, 'Journal', page, async () => {
    await page.goto('/a/documents/documents');
    await ready(page);
    await pick(page, /Note chantier renommée\.txt/);
    for (const e of ['Ajouté', 'Nouvelle version', 'Version restaurée', 'Renommé', 'Verrouillé', 'Déverrouillé', 'Détails modifiés']) await expect(page.getByText(e, { exact: true }).first()).toBeVisible();
  });
  await step(M, 'Corbeille (inspector) + Restaurer', page, async () => {
    await page.getByRole('button', { name: 'Corbeille', exact: true }).first().click();
    const dlg = page.getByRole('dialog');
    await expect(dlg).toContainText('Déplacer vers la corbeille');
    await expect(dlg).toContainText("Pour l'instant, la corbeille ne libère pas d'espace de stockage.");
    await dlg.getByRole('button', { name: 'Déplacer vers la corbeille' }).click();
    await expect(page.getByText('Document mis à la corbeille')).toBeVisible();
    await page.getByText('Corbeille', { exact: true }).first().click();
    await page.getByText('Note chantier renommée.txt').first().click();
    await expect(page.getByText('Dans la corbeille')).toBeVisible();
    await page.getByRole('button', { name: 'Restaurer', exact: true }).click();
    await expect(page.getByText('Document restauré')).toBeVisible();
  });
  await page.close();
});

test('Workspaces, tags, settings, rights', async ({ browser }) => {
  test.setTimeout(400_000);
  const { page } = await asRole(browser, 'owner');
  await page.goto('/a/documents/espaces');
  await ready(page);
  await step(M, 'Espaces de travail: list + Nouveau', page, async () => {
    await expect(page.getByRole('columnheader', { name: 'Espace de travail' })).toBeVisible();
    await page.getByRole('link', { name: 'Nouveau' }).click();
    await expect(page).toHaveURL(/espaces\/new/);
    await page.getByLabel('Nom', { exact: true }).fill('Chantier Anfa — plans');
    await page.getByRole('tab', { name: 'Étiquettes' }).click();
    await page.getByRole('button', { name: 'Ajouter une ligne' }).click();
    await page.getByRole('button', { name: 'Enregistrer', exact: true }).click();
    await expect(page).toHaveURL(/espaces\/[0-9a-f-]{36}/);
    await expect(page.getByLabel('Nom', { exact: true })).toHaveValue('Chantier Anfa — plans');
  });
  await step(M, 'Espace › Droits d\'accès tab', page, async () => {
    await page.getByRole('tab', { name: "Droits d'accès" }).click();
    await expect(page.getByText(/Aucune règle/).first()).toBeVisible();
    await page.getByRole('tab', { name: 'Description' }).click();
  });
  await step(M, 'Documents (smart button, count)', page, async () => {
    await page.getByRole('button', { name: /Documents/ }).or(page.getByRole('link', { name: /Documents/ })).first().click();
    await expect(page).toHaveURL(/ws=/);
  });
  await step(M, 'Gear › Archiver / Désarchiver', page, async () => {
    await page.goBack();
    await ready(page);
    await page.getByRole('button', { name: /^Actions/ }).first().click();
    await page.getByRole('menuitem', { name: 'Archiver' }).click();
    await expect(page.getByRole('dialog')).toContainText('Archiver cet espace de travail ?');
    await page.getByRole('dialog').getByRole('button', { name: /Confirmer|Archiver/ }).last().click();
    await page.waitForLoadState('networkidle');
    await page.goto('/a/documents/espaces');
    await ready(page);
    await expect(page.getByText('Chantier Anfa — plans')).toHaveCount(0);
  });
  await page.goto('/a/documents/etiquettes');
  await ready(page);
  await step(M, 'Configuration › Étiquettes', page, async () => {
    await expect(page.getByText("Aucune catégorie d'étiquettes").or(page.locator('tbody tr').first())).toBeVisible();
    await page.getByRole('button', { name: 'Nouveau' }).or(page.getByRole('link', { name: 'Nouveau' })).first().click();
    const dlg = page.getByRole('dialog');
    await expect(dlg).toContainText("Nouvelle catégorie d'étiquettes");
    await dlg.getByLabel('Catégorie').fill('Phase');
    await dlg.getByPlaceholder('Nouvelle étiquette…').fill('Gros œuvre');
    await dlg.getByPlaceholder('Nouvelle étiquette…').press('Enter');
    await dlg.getByRole('button', { name: 'Enregistrer' }).click();
    await expect(page.getByText('Phase').first()).toBeVisible();
    await expect(page.getByText('Gros œuvre').first()).toBeVisible();
  });
  await page.goto('/a/documents/parametres');
  await ready(page);
  await step(M, 'Configuration › Paramètres (retention, PIN)', page, async () => {
    const f = page.getByLabel('Délai de suppression (jours)');
    await f.fill('3');
    await f.blur();
    await expect(page.getByText('Rien n\'a été modifié : saisissez un nombre entier de jours, de 7 à 3650.')).toBeVisible();
    await expirePin();
    await f.fill('45');
    await f.blur();
    const pin = page.getByLabel(/PIN/).last();
    await expect(pin).toBeVisible();
    await pin.fill('482913');
    await page.keyboard.press('Enter');
    await page.waitForLoadState('networkidle');
    await page.reload();
    await ready(page);
    await expect(page.getByLabel('Délai de suppression (jours)')).toHaveValue('45');
  });
  await page.close();
  const w = await asRole(browser, 'ventes');
  await w.page.goto('/a/documents/espaces');
  await step(M, 'Rights: drive.manage screens', w.page, async () => {
    await expect(w.page.getByRole('link', { name: 'Nouveau' })).toHaveCount(0);
  });
  await w.ctx.close();
  for (const s of ['Actions', 'Partages et e-mails', 'Modèles de feuille de calcul']) skip(M, s, 'replica build only — not in live');
});
