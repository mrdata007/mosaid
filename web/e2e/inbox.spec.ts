// Boîte de réception (WhatsApp inbox slice S1, upload path; Mosaid only, no Odoo reference) in the built app, every op
// answered by the invented inbox server: the tile opens the list, "Envoyer des documents" sends a page (POST /v1/files?kind=inbox)
// then inbox.upload, the new item is on top, its form shows the page; an item read as a supplier invoice becomes a
// draft bill with a chosen supplier ("Créer le brouillon" -> "Ouvrir la facture"). A sender sees no amount.
import { expect, test, type Page } from '@playwright/test';
import { mePermissions } from '@erp/contract';
import { fixture } from '../src/api/transport';
import { demoFixtures } from '../src/apps/fixtures';
import { IB, IB_SUPPLIERS, inboxServer, OFFICE, SENDER } from '../src/apps/inbox/fixtures';
import { mockApi, signedIn, type SeenRequest } from './mock-api';

/** A 2 x 2 grey PNG (invented): any page as the file route would send it. */
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAEUlEQVR4AWNcAAQMQMDEAAUAJvYChG52FJAAAAAASUVORK5CYII=', 'base64');

async function open(page: Page, path: string, permissions: string[] = OFFICE): Promise<SeenRequest[]> {
  const inbox = inboxServer({ permissions });
  const ops = [fixture(mePermissions, permissions), ...demoFixtures().filter((f) => f.op !== mePermissions), ...inbox.entries];
  const seen = await mockApi(page, { ops, routes: { ...signedIn, 'POST /v1/files': inbox.uploadRoute() } });
  // registered after mockApi: this route answers first (GET of a page only)
  await page.route('**/v1/files/*', (r) => (r.request().method() === 'GET' ? r.fulfill({ status: 200, contentType: 'image/png', body: PNG }) : r.fallback()));
  await page.goto(path);
  return seen;
}

const opBodies = (seen: SeenRequest[], name: string) => seen.filter((r) => r.path === `/v1/op/${name}`).map((r) => r.body);

test('Inbox categories keep their logical start and end padding in both directions', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await open(page, '/a/inbox/boite?lang=fr');
  for (const lang of ['fr', 'ar']) {
    if (lang === 'ar') await page.goto('/a/inbox/boite?lang=ar');
    await expect(page.locator('html')).toHaveAttribute('dir', lang === 'ar' ? 'rtl' : 'ltr');
    const filters = page.locator('.o-inbox__filter');
    await expect(filters.first()).toBeVisible();
    for (const filter of await filters.all()) {
      await expect(filter).toHaveCSS('padding-inline-start', '16px');
      await expect(filter).toHaveCSS('padding-inline-end', '8px');
      await expect(filter).toHaveCSS(lang === 'fr' ? 'padding-left' : 'padding-right', '16px');
    }
  }
});

test('Inbox categories are touch sized with a visible current choice', async ({ page, isMobile }) => {
  await open(page, '/a/inbox/boite');
  const choices = page.locator(isMobile ? '.o-inbox__choose' : '.o-inbox__filter');
  await expect(choices.first()).toBeVisible();
  for (const choice of await choices.all()) {
    expect((await choice.boundingBox())!.height).toBeGreaterThanOrEqual(isMobile ? 48 : 36);
  }
  if (!isMobile) {
    const current = page.locator('.o-inbox__filter[aria-current]');
    await expect(current).toHaveCount(1);
    const idle = await page.locator('.o-inbox__filter:not([aria-current])').first().evaluate(el => getComputedStyle(el).backgroundColor);
    await expect(current).not.toHaveCSS('background-color', idle);
  }
});

test('the tile opens the inbox; upload a page; the new item opens with its page', async ({ page }) => {
  const seen = await open(page, '/');
  await page.getByRole('link', { name: 'Boîte de réception', exact: true }).click();
  await expect(page).toHaveURL(/\/a\/inbox\/boite$/);
  const rows = page.locator('.o-inbox__list tbody tr');
  await expect(rows).toHaveCount(10);

  await page.getByRole('button', { name: 'Envoyer des documents' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Choisir les fichiers').setInputFiles({ name: 'facture.png', mimeType: 'image/png', buffer: PNG });
  await dialog.getByLabel('Note (facultative)').fill('Facture du gasoil');
  await dialog.getByRole('button', { name: 'Envoyer' }).click();
  await expect(dialog).toBeHidden();
  await expect(rows).toHaveCount(11);
  await expect(rows.first()).toContainText('Reçu');

  // the page first, then the item with its file id and one event id
  const files = seen.filter((r) => r.path === '/v1/files' && r.method === 'POST');
  expect(files).toHaveLength(1);
  const q = new URLSearchParams((files[0]!.body as { query: string }).query);
  expect(q.get('kind')).toBe('inbox');
  const ups = opBodies(seen, 'inbox.upload') as { clientEventId: string; fileIds: string[]; note: string }[];
  expect(ups).toHaveLength(1);
  expect(ups[0]!.fileIds).toEqual([q.get('id')]);
  expect(ups[0]!.note).toBe('Facture du gasoil');
  expect(seen.indexOf(files[0]!)).toBeLessThan(seen.findIndex((r) => r.path === '/v1/op/inbox.upload'));

  await rows.first().click();
  await expect(page).toHaveURL(/item=/);
  await expect(page.getByRole('img', { name: 'Page 1 du document' })).toBeVisible();
  await expect(page.getByText('Facture du gasoil')).toBeVisible();
  await expect(page.locator('.o-statusbar__step[aria-current="step"]')).toHaveText('Reçu');
});

test('a read supplier invoice becomes a draft bill with the chosen supplier', async ({ page }) => {
  const seen = await open(page, `/a/inbox/boite?item=${IB.newSupplier}`);
  await expect(page.getByRole('heading', { name: 'N° 2026/883' })).toBeVisible();
  await expect(page.getByText('Nouveau fournisseur ?')).toBeVisible();
  await page.getByRole('button', { name: 'Créer le brouillon' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Fournisseur').selectOption({ label: 'Bois du Rif' });
  await dialog.getByRole('button', { name: 'Créer le brouillon' }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByRole('button', { name: 'Ouvrir la facture' })).toBeVisible();
  await expect(page.locator('.o-statusbar__step[aria-current="step"]')).toHaveText('Brouillon');
  expect(opBodies(seen, 'inbox.create_draft')).toEqual([{ id: IB.newSupplier, supplierId: IB_SUPPLIERS.rif }]);
});

test('a sender sees "Mes envois", no amount, no action button', async ({ page }) => {
  await open(page, '/a/inbox/boite', SENDER);
  await expect(page.locator('.o-inbox__list tbody tr')).toHaveCount(3);
  await expect(page.getByText('Mes envois').first()).toBeVisible();
  await page.locator(`tr[data-item="${IB.slip}"]`).click();
  await expect(page.getByText(/le contenu lu et les montants sont réservés au bureau/)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Créer le brouillon' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Rejeter' })).toHaveCount(0);
});

test('Supprimer puts an item in the Corbeille, Restaurer brings it back', async ({ page, isMobile }) => {
  const seen = await open(page, `/a/inbox/boite?item=${IB.rejected}`);
  await page.getByRole('button', { name: 'Supprimer' }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByText(/restaurer pendant 30 jours/)).toBeVisible();
  await dialog.getByRole('button', { name: 'Supprimer le document' }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByText('Mis à la corbeille')).toBeVisible();
  const rows = page.locator('.o-inbox__list tbody tr');
  await expect(rows).toHaveCount(9);
  await expect(page.locator(`tr[data-item="${IB.rejected}"]`)).toHaveCount(0);

  if (isMobile) await page.getByRole('combobox', { name: 'Classement' }).selectOption({ label: 'Corbeille' });
  else await page.getByRole('button', { name: 'Corbeille' }).click();
  const row = page.locator(`tr[data-item="${IB.rejected}"]`);
  await expect(row).toContainText('13/11/2026 09:00');
  await expect(row).toContainText('18/11/2026 10:45');
  await expect(row).toContainText('18/12/2026');
  await row.getByRole('button', { name: 'Restaurer' }).click();
  await expect(page.getByText('La corbeille est vide.')).toBeVisible();

  if (isMobile) await page.getByRole('combobox', { name: 'Classement' }).selectOption('all');
  else await page.getByRole('button', { name: 'Tous' }).click();
  await expect(rows).toHaveCount(10);
  expect(opBodies(seen, 'inbox.bin')).toMatchObject([{ id: IB.rejected }]);
  expect(opBodies(seen, 'inbox.restore')).toMatchObject([{ id: IB.rejected }]);
});
