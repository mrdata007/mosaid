// W5 Documents in the built app (every op answered by the invented Drive server): the tile and the Drive screen
// (panel, cards, meter = drive.usage), the W5 flow upload -> tag -> move -> new version -> restore version ->
// bin -> restore, the download link (asked on click only, never to draw a card), the ventes role without RH and
// without a folder whose rule leaves it out, Pièces de la société, Espaces de travail list and form.
import { expect, test, type Page } from './settled';
import { CANCELLED_DOCS, DOCS, FOLDERS, ROLES, TAGS } from '../src/apps/documents/fixtures';
import { mockApi } from './mock-api';
import { pickView } from './view-switch';

const OWNER = ['drive.view', 'drive.upload', 'drive.manage', 'employees.view', 'audit.view', 'sales.view'];
const VENTES = ['sales.view', 'partners.view', 'drive.view', 'drive.upload'];

async function settle(page: Page) {
  await page.waitForLoadState('networkidle');
  await expect(page.locator('.o-state--loading')).toHaveCount(0);
  await page.evaluate(() => document.fonts.ready);
}

const pdf = (name: string, size = 1500) => ({ name, mimeType: 'application/pdf', buffer: Buffer.alloc(size, 37) });
const inspector = (page: Page) => page.getByRole('complementary', { name: 'Infos et étiquettes' });
const panel = (page: Page) => page.getByRole('navigation', { name: 'Espace de travail' });

test.describe('DO-01 / DO-02 Documents', () => {
  test('the tile opens the kanban: folders, cards with the type icon, the meter from drive.usage; no file fetched', async ({ page }) => {
    const seen = await mockApi(page, { permissions: OWNER });
    await page.goto('/');
    await page.getByRole('link', { name: 'Documents', exact: true }).click();
    await expect(page).toHaveURL(/\/a\/documents\/documents$/);
    await expect(panel(page).getByRole('button', { name: /^RH/ })).toBeVisible();
    await expect(page.getByRole('button', { name: /Attestation fiscale 2026/ })).toBeVisible();
    await expect(page.getByTestId('drive-usage')).toHaveText('120 Mo sur 1 Go');
    await settle(page);
    await expect(page).toHaveScreenshot('documents-kanban.png');
    expect(seen.filter((r) => r.method === 'GET' && r.path.startsWith('/v1/files'))).toHaveLength(0);
    await pickView(page, 'Liste');
    await expect(page.getByRole('row', { name: /Budget 2027\.xlsx/ })).toBeVisible();
    await settle(page);
    await expect(page).toHaveScreenshot('documents-list.png');
  });

  test('the W5 flow: upload -> tag -> move -> new version -> restore version -> bin -> restore', async ({ page }) => {
    const seen = await mockApi(page, { permissions: OWNER });
    await page.goto(`/a/documents/documents?ws=${FOLDERS.societe}`);
    await expect(page.getByRole('button', { name: /Attestation fiscale 2026/ })).toBeVisible();
    await page.getByLabel('Ajouter un fichier', { exact: true }).setInputFiles(pdf('Registre de commerce.pdf'));
    await expect(inspector(page).getByLabel('Nom du document')).toHaveValue('Registre de commerce.pdf');
    const upload = seen.find((r) => r.method === 'POST' && r.path === '/v1/files')!;
    const q = new URLSearchParams((upload.body as { query: string }).query);
    expect(q.get('kind')).toBe('drive');
    const create = seen.filter((r) => r.path === '/v1/op/drive_documents.create').map((r) => r.body as { clientEventId: string; fileId: string });
    expect(create).toHaveLength(1);
    expect(create[0]!.fileId).toBe(q.get('id'));
    expect(create[0]!.clientEventId).toMatch(/^[0-9a-f-]{36}$/);

    // tag
    await inspector(page).getByRole('combobox', { name: 'Ajouter des étiquettes…' }).selectOption(TAGS.validated);
    await expect(inspector(page).getByText('Validé', { exact: true })).toBeVisible();
    // move to Achats: the card leaves Société
    await inspector(page).getByRole('combobox', { name: 'Espace de travail' }).selectOption(FOLDERS.achats);
    await expect(page.getByRole('button', { name: /Registre de commerce/ })).toHaveCount(0);
    // new version
    await inspector(page).getByLabel('Nouvelle version').setInputFiles(pdf('Registre v2.pdf', 3000));
    await expect(inspector(page).getByRole('button', { name: 'Restaurer la v1' })).toBeVisible();
    // restore version 1 = version 3 (a new version)
    await inspector(page).getByRole('button', { name: 'Restaurer la v1' }).click();
    await expect(inspector(page).getByText('(copie de la v1)')).toBeVisible();
    expect(seen.filter((r) => r.path === '/v1/op/drive_versions.restore').map((r) => r.body)).toEqual([expect.objectContaining({ versionNo: 1, clientEventId: expect.stringMatching(/^[0-9a-f-]{36}$/) })]);
    await expect(inspector(page).getByRole('region', { name: 'Journal' })).toContainText('Version restaurée');
    // download: the file route of the current version, asked on the click only (the save itself is the browser's)
    await page.evaluate(() => {
      const w = window as unknown as { clicked: string[] };
      w.clicked = [];
      HTMLAnchorElement.prototype.click = function (this: HTMLAnchorElement) {
        w.clicked.push(`${new URL(this.href).pathname} ${this.download}`);
      };
    });
    await inspector(page).getByRole('button', { name: 'Télécharger', exact: true }).click();
    expect(await page.evaluate(() => (window as unknown as { clicked: string[] }).clicked)).toEqual([expect.stringMatching(/^\/v1\/files\/[0-9a-f-]{36} Registre de commerce\.pdf$/)]);
    // bin, asked first
    await inspector(page).getByRole('button', { name: 'Corbeille' }).click();
    const dialog = page.getByRole('dialog', { name: 'Déplacer vers la corbeille' });
    await expect(dialog).toContainText('ne libère pas');
    await dialog.getByRole('button', { name: 'Déplacer vers la corbeille' }).click();
    await expect(dialog).toHaveCount(0);
    // Corbeille: the document is there; Restaurer brings it back
    await panel(page).getByRole('button', { name: /^Corbeille/ }).click();
    await page.getByRole('button', { name: /Registre de commerce/ }).click();
    await inspector(page).getByRole('button', { name: 'Restaurer', exact: true }).click();
    await expect(page.getByRole('button', { name: /Registre de commerce/ })).toHaveCount(0);
    await panel(page).getByRole('button', { name: /^Achats/ }).click();
    await expect(page.getByRole('button', { name: /Registre de commerce/ })).toBeVisible();
    const ops = seen.filter((r) => r.path.startsWith('/v1/op/drive_documents.')).map((r) => r.path.replace('/v1/op/drive_documents.', ''));
    for (const op of ['create', 'set_tags', 'move', 'new_version', 'trash', 'restore']) expect(ops).toContain(op);
  });

  test('ordinary Drive folder: classifies an identity paper before the first upload', async ({ page }) => {
    const seen = await mockApi(page, { permissions: OWNER });
    await page.goto(`/a/documents/documents?ws=${FOLDERS.societe}`);
    const ordinaryUpload = page.getByRole('button', { name: 'Ajouter un fichier', exact: true })
      .and(page.getByText('Ajouter un fichier', { exact: true }));
    await expect(ordinaryUpload).toBeEnabled();
    await page.getByRole('button', { name: 'Options d’ajout de fichier' }).click();
    await page.getByRole('menuitem', { name: 'Ajouter une pièce d’identité' }).click();
    const dialog = page.getByRole('dialog', { name: 'Ajouter une pièce d’identité' });
    const upload = dialog.getByRole('button', { name: 'Ajouter un fichier' });
    await expect(upload).toBeDisabled();
    expect(seen.filter((r) => r.path === '/v1/op/drive_documents.create')).toHaveLength(0);
    await dialog.getByRole('combobox', { name: 'Type de pièce d’identité' }).selectOption('passeport');
    const chooser = page.waitForEvent('filechooser');
    await upload.click();
    await (await chooser).setFiles(pdf('Pièce fictive.pdf'));
    await expect(inspector(page).getByLabel('Nom du document')).toHaveValue('Pièce fictive.pdf');
    expect(seen.filter((r) => r.path === '/v1/op/drive_documents.create').map((r) => r.body)).toEqual([
      expect.objectContaining({ folderId: FOLDERS.societe, name: 'Pièce fictive.pdf', docType: 'passeport' }),
    ]);
  });

  test('over 25 MB: refused in the page, nothing sent', async ({ page }) => {
    const seen = await mockApi(page, { permissions: OWNER });
    await page.goto(`/a/documents/documents?ws=${FOLDERS.societe}`);
    await expect(page.getByRole('button', { name: /Attestation fiscale 2026/ })).toBeVisible();
    await page.getByLabel('Ajouter un fichier', { exact: true }).setInputFiles(pdf('Plans scannés.pdf', 25 * 1024 * 1024 + 1));
    await expect(page.getByText(/dépasse 25 Mo/)).toBeVisible();
    expect(seen.filter((r) => r.path === '/v1/files')).toHaveLength(0);
  });

  test('the ventes role: no RH, no Direction (its rule leaves ventes out); a deep link to an RH paper shows nothing', async ({ page }) => {
    await mockApi(page, { permissions: VENTES, drive: { permissions: VENTES, isOwner: false, roleId: ROLES.ventes } });
    await page.goto('/a/documents/documents');
    await expect(page.getByRole('button', { name: /Devis signé client Démo/ })).toBeVisible();
    await expect(panel(page).getByRole('button', { name: /^RH/ })).toHaveCount(0);
    await expect(panel(page).getByRole('button', { name: /^Direction/ })).toHaveCount(0);
    await expect(page.getByRole('button', { name: /Contrat employé Démo/ })).toHaveCount(0);
    await expect(page.getByRole('button', { name: /Budget 2027/ })).toHaveCount(0);
    await page.goto(`/a/documents/documents?doc=${DOCS.contrat}`);
    await expect(page).not.toHaveURL(/doc=/);
    await expect(inspector(page)).toContainText('Aucun document sélectionné');
    await expect(page.locator('.o-navbar').getByText('Configuration')).toHaveCount(0);
  });
});

test.describe('0107 cancelled records (Ali: kept, shown, deleted only by choice)', () => {
  test('"Annulé" on the card and in the inspector; Supprimer définitivement warns, then the document is gone', async ({ page }) => {
    const seen = await mockApi(page, { permissions: OWNER, drive: { withCancelled: true } });
    await page.goto(`/a/documents/documents?ws=${FOLDERS.ventes}`);
    const card = page.getByRole('button', { name: /Bon de commande annulé/ });
    await expect(card.getByText('Annulé', { exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: /Bon de commande en cours/ }).getByText('Annulé', { exact: true })).toHaveCount(0);
    await card.click();
    await expect(inspector(page)).toHaveAttribute('data-doc', CANCELLED_DOCS.cancelledOrder);
    await expect(inspector(page).getByText('Annulé', { exact: true })).toBeVisible();
    // An order is born confirmed: kept, no delete. A draft invoice cancelled (never posted) may go.
    await expect(inspector(page).getByRole('button', { name: 'Supprimer définitivement' })).toHaveCount(0);
    const draft = page.getByRole('button', { name: /Facture brouillon annulée/ });
    await draft.click();
    await expect(inspector(page)).toHaveAttribute('data-doc', CANCELLED_DOCS.cancelledDraft);
    await inspector(page).getByRole('button', { name: 'Supprimer définitivement' }).click();
    const dialog = page.getByRole('dialog', { name: 'Supprimer définitivement' });
    await expect(dialog.getByText('Le document sera supprimé définitivement : impossible de le récupérer.')).toBeVisible();
    await dialog.getByRole('button', { name: 'Supprimer définitivement' }).click();
    await expect(draft).toHaveCount(0);
    const sent = seen.filter((r) => r.path === '/v1/op/drive_documents.delete_permanently');
    expect(sent.map((r) => r.body)).toEqual([{ id: CANCELLED_DOCS.cancelledDraft, confirmPermanent: true, clientEventId: expect.any(String) }]);
  });
});

test.describe('M-DO-31, DO-10 / DO-11', () => {
  test('Pièces de la société: red / orange from the server', async ({ page }) => {
    await mockApi(page, { permissions: OWNER });
    await page.goto('/a/documents/pieces');
    await expect(page.getByRole('row', { name: /Attestation CNSS 2025.*Expiré/ })).toBeVisible();
    await expect(page.getByRole('row', { name: /Attestation fiscale 2026.*Expire bientôt/ })).toBeVisible();
  });

  test('Espaces de travail: full paths; the form with Étiquettes, Droits d\'accès, Description', async ({ page }) => {
    const seen = await mockApi(page, { permissions: OWNER });
    await page.goto('/a/documents/espaces');
    await expect(page.getByRole('row', { name: /Projets \/ Chantier Démo/ })).toBeVisible();
    await settle(page);
    await expect(page).toHaveScreenshot('espaces-list.png');
    await page.getByRole('row', { name: /Société/ }).click();
    await expect(page.getByRole('tab', { name: 'Étiquettes' })).toBeVisible();
    await expect(page.getByText('Attestation fiscale, CNSS')).toBeVisible();
    await settle(page);
    await expect(page).toHaveScreenshot('espace-form.png');
    await page.getByRole('tab', { name: "Droits d'accès" }).click();
    await page.getByRole('combobox', { name: 'Ajouter' }).nth(1).selectOption(ROLES.rh);
    await page.getByRole('button', { name: 'Enregistrer' }).click();
    await expect.poll(() => seen.filter((r) => r.path === '/v1/op/drive_folders.set_access').map((r) => r.body)).toEqual([{ folderId: FOLDERS.societe, rules: [{ roleId: ROLES.rh, level: 'read' }] }]);
  });
});

test('#122: the Drive workspace panel mirrors its padding in Arabic', async ({ page }) => {
  await mockApi(page, { permissions: OWNER });

  async function readPadding(lang: 'fr' | 'ar') {
    await page.goto(`/a/documents/documents?ws=${FOLDERS.societe}&lang=${lang}`);
    await expect(page.locator('html')).toHaveAttribute('lang', lang);
    await expect(page.locator('html')).toHaveAttribute('dir', lang === 'fr' ? 'ltr' : 'rtl');
    const workspace = page.getByRole('navigation', { name: lang === 'fr' ? 'Espace de travail' : 'مساحة العمل' });
    await expect(workspace.locator('button[data-level][aria-current]')).toBeVisible();
    await expect(page.getByRole('button', { name: /Attestation fiscale 2026/ })).toBeVisible();
    // Equal inline padding alone cannot detect a caret stuck on the wrong side in RTL.
    const caret = workspace.locator('.o-docs__caret').first();
    await expect(caret).toBeVisible();
    const caretOnLeft = await caret.evaluate((el) => el.getBoundingClientRect().left < el.nextElementSibling!.getBoundingClientRect().left);
    expect(caretOnLeft).toBe(lang === 'fr');
    return workspace.evaluate((el) => {
      const css = getComputedStyle(el);
      const row = el.querySelector('.o-docs__ws');
      const rowCss = row ? getComputedStyle(row) : null;
      const caretRow = el.querySelector('.o-docs__ws-line .o-docs__caret + .o-docs__ws');
      const caretRowCss = caretRow ? getComputedStyle(caretRow) : null;
      return {
        panel: { start: css.paddingInlineStart, end: css.paddingInlineEnd },
        row: rowCss ? { start: rowCss.paddingInlineStart, end: rowCss.paddingInlineEnd } : null,
        caretRow: caretRowCss ? { start: caretRowCss.paddingInlineStart, end: caretRowCss.paddingInlineEnd } : null,
      };
    });
  }

  const french = await readPadding('fr');
  const arabic = await readPadding('ar');
  const padding = { start: '8px', end: '8px' };
  expect(french).toEqual({ panel: padding, row: padding, caretRow: padding });
  expect(arabic).toEqual(french);
});

for (const [lang, title, prompt, expand, collapse] of [
  ['fr', 'Espace de travail', 'Choisir un espace', 'Plus d’espaces et de filtres', 'Réduire les espaces et les filtres'],
  ['ar', 'مساحة العمل', 'اختيار مساحة', 'المزيد من المساحات وخيارات التصفية', 'طيّ المساحات وخيارات التصفية'],
] as const) {
  test(`Documents: one chooser prompt and reachable workspaces in ${lang}`, async ({ page, isMobile }) => {
    await mockApi(page, { permissions: OWNER });
    await page.goto(`/a/documents/documents?lang=${lang}`);
    const nav = page.getByRole('navigation', { name: title });
    const picker = page.getByRole('combobox', { name: prompt });
    await expect(picker).toBeVisible();
    await expect(picker.locator('option:checked')).toHaveText(prompt);
    await expect(page.getByText(prompt, { exact: true })).toHaveCount(1);
    await expect(nav.getByRole('button', { name: expand })).toHaveCount(isMobile ? 1 : 0);
    if (isMobile) {
      const more = nav.getByRole('button', { name: expand });
      await expect(more).toHaveAttribute('aria-expanded', 'false');
      const body = nav.locator('.o-docs__panel-body');
      await expect.poll(() => body.evaluate(el => el.scrollWidth - el.clientWidth)).toBe(0);
      await more.press('Enter');
      const less = nav.getByRole('button', { name: collapse });
      await expect(less).toHaveAttribute('aria-expanded', 'true');
      await expect(nav.getByRole('checkbox')).toHaveCount(2);
      await expect(nav.getByRole('meter')).toBeVisible();
      expect(await body.evaluate(el => el.scrollWidth <= el.clientWidth && el.scrollHeight <= el.clientHeight)).toBe(true);
      await less.press('Space');
      await expect(more).toHaveAttribute('aria-expanded', 'false');
    }
    await picker.selectOption(FOLDERS.achats);
    await expect(page).toHaveURL(new RegExp('ws=' + FOLDERS.achats));
    await expect(nav.locator('[data-level][aria-current]')).toBeVisible();
    await expect(page.getByRole('button', { name: /Notes fournisseur.txt/ })).toBeVisible();
  });
}
