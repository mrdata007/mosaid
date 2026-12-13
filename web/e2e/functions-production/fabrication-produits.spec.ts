// Function test: Fabrication — Produits fabriqués, Produits, Variantes, Rebut, stubs.
import { expect, test } from '@playwright/test';
import { row, signIn, sql } from './helpers.js';
import { dlg, goto, okp, pickOption, searchBox } from './ui.js';
import { S, T } from './ui-fab.js';

const M = 'fabrication';
const shot = (n: string) => `../docs/functions/shots/fabrication/${n}.png`;
// a 1x1 PNG
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
const png = (name: string) => ({ name, mimeType: 'image/png', buffer: PNG });

test('Fabrication: Produits fabriqués, Produits, Variantes, Rebut, stubs', async ({ browser }) => {
  test.setTimeout(900_000);
  const seed = S();
  const p = await signIn(browser, 'owner');

  // ===== Produits fabriqués
  await goto(p, '/a/fabrication/fiches');
  await p.screenshot({ path: shot('fiches-list') });
  await row(M, p, 'Produits fabriqués: list (Nom, Étapes, Article en stock), filter Archivé, search', async () => {
    for (const c of ['Nom', 'Étapes', 'Article en stock']) await expect(p.getByRole('columnheader', { name: new RegExp(c) }).first()).toBeVisible();
    await expect(p.getByRole('row').filter({ hasText: 'Table chêne 180' }).first()).toContainText('4');
    await searchBox(p).fill('Armoire');
    await p.keyboard.press('Enter');
    await expect(p.getByRole('row').filter({ hasText: 'Armoire 2 portes' }).first()).toBeVisible();
    await expect(p.getByRole('row').filter({ hasText: 'Table chêne' })).toHaveCount(0);
    await goto(p, '/a/fabrication/fiches');
    await pickOption(p, 'Archivé');
    await expect(p.getByRole('row').filter({ hasText: 'Table chêne' })).toHaveCount(0);
  });
  let newId = '';
  const name = `Meuble test ${T}`;
  await row(M, p, 'Nouveau → dialog « Nouveau produit fabriqué »', async () => {
    await goto(p, '/a/fabrication/fiches');
    await p.getByRole('link', { name: 'Nouveau' }).or(p.getByRole('button', { name: 'Nouveau' })).first().click();
    const d = dlg(p, 'Nouveau produit fabriqué');
    await expect(d).toBeVisible();
    // no name / no photo: refused
    await d.getByRole('button', { name: 'Créer' }).click();
    await expect(d.getByText(/Indiquez le nom du produit/)).toBeVisible();
    await d.getByLabel('Nom', { exact: true }).fill(name);
    await d.getByRole('button', { name: 'Créer' }).click();
    await expect(d.getByText(/Choisissez la photo du produit/)).toBeVisible();
    await d.locator('input[type=file]').setInputFiles(png('produit.png'));
    await d.getByRole('button', { name: 'Créer' }).click();
    await expect(p).toHaveURL(/fabrication\/fiches\/[0-9a-f-]{36}/);
    newId = new URL(p.url()).pathname.split('/').pop()!;
    const list = await okp(p, 'products.list', {});
    const mine = list.find((x: any) => x.name === name);
    expect(mine).toBeTruthy();
    expect(mine.photoPath).toMatch(/^file:/);
    await p.screenshot({ path: shot('fiche-new') });
  });
  await row(M, p, 'Nouveau: Retour (cancel)', async () => {
    await goto(p, '/a/fabrication/fiches');
    await p.getByRole('link', { name: 'Nouveau' }).or(p.getByRole('button', { name: 'Nouveau' })).first().click();
    const d = dlg(p, 'Nouveau produit fabriqué');
    await d.getByRole('button', { name: 'Retour' }).click();
    await expect(d).toHaveCount(0);
  });
  await row(M, p, 'Record: Article en stock + Actif', async () => {
    await goto(p, `/a/fabrication/fiches/${newId}`);
    // a finished item of its own (one stock item serves one product), so a rerun finds it free
    const itemName = `Meuble fini ${T}`;
    const itemId = (await okp(p, 'items.save', { code: `PF-T${T}`, name: itemName, baseUnitId: seed.units.piece, itemType: 'stockable' })).id;
    await goto(p, `/a/fabrication/fiches/${newId}`);
    const target = { id: itemId };
    await p.getByLabel('Article en stock').first().fill(itemName);
    await p.getByRole('option', { name: itemName }).first().click();
    await p.getByRole('button', { name: /Enregistrer/ }).first().click();
    await p.waitForTimeout(900);
    expect((await okp(p, 'products.get', { productId: newId })).stockItem?.id ?? (await okp(p, 'products.get', { productId: newId })).stockItemId).toBe(target.id);
  });
  await row(M, p, 'Ajouter une étape (dialog, photo)', async () => {
    await goto(p, `/a/fabrication/fiches/${newId}`);
    await p.getByRole('button', { name: 'Ajouter une étape' }).click();
    const d = dlg(p, /Ajouter une étape|Nouvelle étape/);
    await d.getByRole('button', { name: 'Ajouter' }).click();
    await expect(d.getByRole('alert').or(d.getByText(/Indiquez|Choisissez/)).first()).toBeVisible();
    await d.getByLabel('Étape', { exact: true }).fill('Ponçage');
    await d.locator('input[type=file]').setInputFiles(png('etape.png'));
    await d.getByRole('button', { name: 'Ajouter' }).click();
    await expect(p.getByText('Étape ajoutée')).toBeVisible();
    const g = (await okp(p, 'products.list', {})).find((x: any) => x.id === newId);
    expect(g.steps.map((s: any) => s.name)).toEqual(['Ponçage']);
    expect(g.steps[0].photoPath).toMatch(/^file:/);
    await p.getByRole('tab', { name: 'Étapes' }).click();
    await expect(p.getByLabel('Étape 1')).toHaveValue('Ponçage');
  });
  await row(M, p, 'Record: step rename / remove (deactivated, never deleted)', async () => {
    await p.getByLabel('Étape 1').fill('Ponçage fin');
    await p.getByRole('button', { name: /Enregistrer/ }).first().click();
    await p.waitForTimeout(900);
    const g = (await okp(p, 'products.list', {})).find((x: any) => x.id === newId);
    expect(g.steps.find((s: any) => s.active)?.name).toBe('Ponçage fin');
    await goto(p, `/a/fabrication/fiches/${newId}`);
    await p.getByRole('tab', { name: 'Étapes' }).click();
    await p.getByRole('button', { name: /Retirer|Supprimer/ }).first().click();
    await p.getByRole('button', { name: /Enregistrer/ }).first().click();
    await p.waitForTimeout(900);
    const h = (await okp(p, 'products.list', {})).find((x: any) => x.id === newId);
    expect(h.steps.filter((s: any) => s.active)).toHaveLength(0);
    expect(h.steps.length).toBeGreaterThanOrEqual(1); // kept, deactivated
  });
  await row(M, p, 'En cours / Terminés (smart buttons, counts)', async () => {
    const prod = seed.products[0];
    await goto(p, `/a/fabrication/fiches/${prod.id}`);
    // the counts straight from the table (the list op pages and hides nothing here, but the table is the truth)
    const counts = await sql<{ status: string; n: number }>(`SELECT status::text AS status, count(*)::int AS n FROM production_runs WHERE product_id = $1 GROUP BY status`, [prod.id]);
    const open = counts.find((c) => c.status === 'open')?.n ?? 0;
    const closed = counts.find((c) => c.status === 'closed')?.n ?? 0;
    await expect(p.getByRole('link', { name: new RegExp(`En cours\\s*${open}`) })).toBeVisible();
    await expect(p.getByRole('link', { name: new RegExp(`Terminés\\s*${closed}`) })).toBeVisible();
    await p.getByRole('link', { name: /En cours/ }).click();
    await expect(p).toHaveURL(/fabrication\/ordres/);
    await expect(p.getByRole('row').filter({ hasText: 'Table chêne 180' }).first()).toBeVisible();
    await expect(p.getByRole('row').filter({ hasText: 'Chaise hêtre' })).toHaveCount(0);
  });

  // ===== Produits / Variantes (Ventes list reused)
  await row(M, p, 'Produits: list + kanban + Nouveau + record smart buttons', async () => {
    await goto(p, '/a/fabrication/produits');
    await expect(p.getByText('Planche chêne massif 27 mm').first()).toBeVisible();
    await p.getByRole('button', { name: 'Liste' }).click();
    for (const c of ['Nom', 'Prix de vente', 'En stock']) await expect(p.getByRole('columnheader', { name: new RegExp(c) }).first()).toBeVisible();
    await p.getByRole('row').filter({ hasText: 'Planche chêne massif 27 mm' }).first().click();
    await expect(p).toHaveURL(/produits\/[0-9a-f-]{36}/);
    await p.screenshot({ path: shot('produit-record') });
    await p.getByRole('link', { name: /Disponible/ }).click();
    await expect(p).toHaveURL(/inventaire/);
    await goto(p, '/a/fabrication/produits');
    await p.getByRole('link', { name: 'Nouveau' }).or(p.getByRole('button', { name: 'Nouveau' })).first().click();
    await expect(p).toHaveURL(/produits\/new|produits\?new/);
  });
  await row(M, p, 'Produits: Entrée / Sortie smart buttons → Inventaire › Historique', async () => {
    await goto(p, '/a/fabrication/produits');
    await p.getByRole('button', { name: 'Liste' }).click();
    await p.getByRole('row').filter({ hasText: 'Planche chêne massif 27 mm' }).first().click();
    await p.getByRole('link', { name: /Entrée/ }).click();
    await expect(p).toHaveURL(/inventaire/);
  });
  await row(M, p, 'Produits: gear Archiver / Désarchiver', async () => {
    const it = seed.items.find((i: any) => i.code === 'MAT-040');
    await okp(p, 'items.save', { id: it.id, active: true }); // a failed earlier run may have left it archived
    await goto(p, '/a/fabrication/produits');
    await p.getByRole('button', { name: 'Liste' }).click();
    await searchBox(p).fill(it.name);
    await p.keyboard.press('Enter');
    await p.locator('main').getByText(it.name, { exact: true }).first().click();
    await p.locator('main').getByRole('button', { name: /Actions|Engrenage|⚙/ }).first().click();
    await p.getByRole('menuitem', { name: 'Archiver' }).click();
    await p.getByRole('dialog').getByRole('button', { name: /Archiver|Confirmer/ }).last().click().catch(() => undefined);
    await p.waitForTimeout(900);
    const row1 = (await okp(p, 'items.list', {})).find((x: any) => x.id === it.id);
    expect(row1.active).toBe(false);
    await p.locator('main').getByRole('button', { name: /Actions|Engrenage|⚙/ }).first().click();
    await p.getByRole('menuitem', { name: 'Désarchiver' }).click();
    await p.waitForTimeout(900);
    expect((await okp(p, 'items.list', {})).find((x: any) => x.id === it.id).active).toBe(true);
  });
  for (const label of ['Réapprovisionner', 'Prévisions', 'Documents', 'Nomenclature', 'Dupliquer', 'Imprimer les étiquettes']) {
    await row(M, p, `Produits: ${label} (stub)`, async () => {
      await goto(p, '/a/fabrication/produits');
      await p.getByRole('button', { name: 'Liste' }).click();
      await p.getByRole('row').filter({ hasText: 'Planche chêne massif 27 mm' }).first().click();
      await expect(p.getByRole('button', { name: label, exact: true }).or(p.getByRole('menuitem', { name: label, exact: true }))).toHaveCount(0);
      return '— not in live: absent from the live build';
    });
  }
  await row(M, p, 'Variantes de produit: list + Nouveau', async () => {
    await goto(p, '/a/fabrication/variantes');
    await expect(p.getByText('Planche chêne massif 27 mm').first()).toBeVisible();
    for (const c of ['Référence interne', 'Prix de vente', 'En stock']) await expect(p.getByRole('columnheader', { name: new RegExp(c) }).first()).toBeVisible();
    await p.getByRole('link', { name: 'Nouveau' }).or(p.getByRole('button', { name: 'Nouveau' })).first().click();
    await expect(p).toHaveURL(/variantes\/(new|[0-9a-f-]{36})|variantes\?new/);
  });

  // ===== Rebut
  await row(M, p, 'Rebut: list + record form (stock.scrap)', async () => {
    await goto(p, '/a/fabrication/rebut');
    await p.screenshot({ path: shot('rebut') });
    await expect(p.getByText(/mise au rebut|Rebut/).first()).toBeVisible();
    await p.getByRole('link', { name: 'Nouveau' }).or(p.getByRole('button', { name: 'Nouveau' })).first().click();
    await expect(p).toHaveURL(/rebut\/(new|[0-9a-f-]{36})/);
    await p.screenshot({ path: shot('rebut-form') });
    await expect(p.getByText(/Motif/).first()).toBeVisible();
  });

  // ===== stubs of the replica build
  for (const [label, url] of [['Ordres de démontage', '/a/fabrication/deconstruction'], ['Nomenclatures', '/a/fabrication/nomenclatures'], ['Analyse de la production', '/a/fabrication/analyse'], ['Paramètres', '/a/fabrication/parametres']] as const) {
    await row(M, p, `${label}`, async () => {
      await goto(p, '/a/fabrication/ordres');
      await expect(p.getByRole('menuitem', { name: label, exact: true }).or(p.getByRole('link', { name: label, exact: true }))).toHaveCount(0);
      await goto(p, url);
      await expect(p.getByRole('row').filter({ hasText: /Brouillon|Référence|Produit/ })).toHaveCount(0);
      return '— not in live: no menu entry and no screen in the live build (replica-only stub)';
    });
  }
  await p.close();
});
