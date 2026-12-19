// CW2 Pointage (Mosaid only: M-PT-00, no Odoo reference, gate 3 baselines only) in the built app, every op answered
// by the invented Pointage server. Site day (phone width first): roll call -> new day labourer (face + ID card
// photos, the card never drawn) -> tap him -> sign with the PIN (one event id across the PIN retry). Office day:
// sheets to validate (self-validation refused in words, then another sheet validated), the new workers with the ID
// card on demand, the month list (gross with wages.view only) and the CSV export.
import { expect, test, type Page } from './settled';
import { attendanceSheetSign, mePermissions } from '@erp/contract';
import { failure, fixture, type FixtureEntry } from '../src/api/transport';
import { demoFixtures } from '../src/apps/fixtures';
import { FACE_FILE, ID_FILE, photoUploadRoute, pointageServer, POINTAGE_NOW, PROPOSALS, SHEETS, SITES, TODAY, type PointageOptions } from '../src/apps/pointage/fixtures';
import { mockApi, signedIn, type SeenRequest } from './mock-api';

const CHIEF = ['attendance.draft', 'sites.view'];
const OFFICE = ['attendance.approve', 'employees.view', 'employees.edit', 'sites.view', 'sites.view_all', 'drive.view'];
/** A 2 x 2 grey PNG (invented): every face and the ID card as the file route would send them. */
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAEUlEQVR4AWNcAAQMQMDEAAUAJvYChG52FJAAAAAASUVORK5CYII=', 'base64');

interface Opened {
  seen: SeenRequest[];
  uploads: string[];
}

async function open(page: Page, path: string, permissions: string[], server: PointageOptions = {}, first: FixtureEntry[] = []): Promise<Opened> {
  await page.clock.setFixedTime(new Date(POINTAGE_NOW));
  const ops = [...first, fixture(mePermissions, permissions), ...demoFixtures().filter((f) => f.op !== mePermissions), ...pointageServer(server).entries];
  const seen = await mockApi(page, { ops, routes: { ...signedIn, 'POST /v1/auth/step-up': { status: 200, body: { ok: true } } } });
  const uploads: string[] = [];
  // registered after mockApi: these routes answer first
  await page.route(
    (url) => url.pathname === '/v1/files',
    async (r) => {
      const q = new URL(r.request().url()).search.slice(1);
      uploads.push(q);
      const a = photoUploadRoute({ query: q, bytes: r.request().postDataBuffer()?.length ?? 0 });
      await r.fulfill({ status: a.status, contentType: 'application/json', body: JSON.stringify(a.body) });
    },
  );
  for (const f of [FACE_FILE, ID_FILE]) await page.route(`**/v1/files/${f}`, (r) => r.fulfill({ status: 200, contentType: 'image/png', body: PNG }));
  await page.goto(path);
  return { seen, uploads };
}

async function settle(page: Page) {
  await page.waitForLoadState('networkidle');
  await expect(page.locator('.o-state--loading')).toHaveCount(0);
  await page.evaluate(() => document.fonts.ready);
}

const bodies = (seen: SeenRequest[], op: string) => seen.filter((r) => r.path === `/v1/op/${op}`).map((r) => r.body as Record<string, unknown>);
const face = (page: Page, name: string) => page.locator('li.o-pt-face', { has: page.getByRole('group', { name }) });

test.describe('M-PT-01 / 02 site day', () => {
  test('roll call, a new day labourer with two photos, sign with the PIN', async ({ page }) => {
    const { seen, uploads } = await open(page, '/', CHIEF, {}, [failure(attendanceSheetSign, 401, 'pin_required')]);
    await page.getByRole('link', { name: 'Pointage', exact: true }).click();
    await expect(page).toHaveURL(/\/a\/pointage\/appel/);
    await page.getByRole('combobox', { name: 'Chantier' }).selectOption(SITES.anfa.id);
    await expect(page.getByRole('list', { name: 'Ouvriers' }).getByRole('group')).toHaveCount(5);
    await expect(face(page, 'Brahim Ouali')).toContainText('Sans CNSS');
    await settle(page);
    await expect(page).toHaveScreenshot('pointage-roll.png');

    await face(page, 'Ahmed Benali').getByRole('button', { name: 'Présent' }).click();
    await face(page, 'Ahmed Benali').getByRole('button', { name: "Plus d'heures sup. pour Ahmed Benali" }).click();
    await face(page, 'Brahim Ouali').getByRole('button', { name: '½ journée' }).click();
    await face(page, 'Hamid Tazi').getByRole('button', { name: 'Absent' }).click();
    await face(page, 'Youssef Amrani').getByRole('button', { name: 'Présent' }).click();

    await page.getByRole('button', { name: 'Ajouter un journalier' }).click();
    const dialog = page.getByRole('dialog', { name: 'Ajouter un journalier' });
    await dialog.getByLabel('Nom et prénom').fill('Driss Kabbaj');
    await dialog.getByLabel('N° de CIN (facultatif)').fill('BK556677');
    await dialog.getByLabel('Métier').selectOption('Coffreur');
    await dialog.getByLabel('Photo du visage').setInputFiles({ name: 'visage.png', mimeType: 'image/png', buffer: PNG });
    await dialog.getByLabel('Photo de la carte (CIN)').setInputFiles({ name: 'carte.png', mimeType: 'image/png', buffer: PNG });
    await expect(dialog.getByText('Carte prise')).toBeVisible();
    // only the face's preview is drawn: one picture in the dialog
    await expect(dialog.locator('img')).toHaveCount(1);
    await settle(page);
    await expect(page).toHaveScreenshot('pointage-add-worker.png');
    await dialog.getByRole('button', { name: 'Envoyer au bureau' }).click();
    await expect(dialog).toHaveCount(0);
    expect(uploads.map((q) => new URLSearchParams(q).get('kind'))).toEqual(['drive', 'face']);
    expect(bodies(seen, 'workers.propose')[0]).toMatchObject({ displayName: 'Driss Kabbaj', note: '', idNumber: 'BK556677', idFileId: new URLSearchParams(uploads[0]).get('id') });

    await face(page, 'Driss Kabbaj').getByRole('button', { name: 'Présent' }).click();
    await page.getByRole('button', { name: 'Signer' }).click();
    // D04: workers without an answer are named and asked about first
    await page.getByRole('dialog').getByRole('button', { name: 'Signer quand même' }).click();
    await page.getByLabel(/^Code PIN/).fill('482913');
    await page.getByRole('button', { name: 'Valider', exact: true }).click();
    await expect(page.getByText(/Signée par Samir Démo \(18\/11\/2026 10:00\)/)).toBeVisible();
    const signs = bodies(seen, 'attendance.sheet_sign');
    expect(signs).toHaveLength(2);
    expect(new Set(signs.map((s) => s.clientEventId)).size).toBe(1);
    const saved = bodies(seen, 'attendance.sheet_save');
    expect(saved).toHaveLength(1);
    expect(saved[0]).toMatchObject({ projectId: SITES.anfa.id, workDate: TODAY });
    expect((saved[0]!.days as unknown[]).length).toBe(5);
    await expect(page.getByRole('button', { name: 'Signer' })).toHaveCount(0);
    // the success toast is closed so the baseline does not depend on its 4 s timer
    await page.locator('.o-toast__close').click();
    await settle(page);
    await expect(page).toHaveScreenshot('pointage-signed.png');
  });
});

test.describe('M-PT-10 / 11 / 12 office day', () => {
  test('sheets to validate: my own sheet refused in words, another one validated', async ({ page }) => {
    const { seen } = await open(page, '/a/pointage/a-valider', OFFICE);
    const rows = page.locator('.o-pt-sheets tbody tr');
    await expect(rows).toHaveCount(3);
    await settle(page);
    await expect(page).toHaveScreenshot('pointage-sheets.png');
    await page.locator(`tr[data-sheet="${SHEETS.riadMine}"]`).click();
    await page.getByRole('button', { name: 'Valider' }).click();
    await expect(page.getByRole('alert')).toHaveText("Vous en êtes l'auteur : une autre personne du bureau doit valider.");
    await settle(page);
    await expect(page).toHaveScreenshot('pointage-self-refused.png');
    await page.goBack();
    await page.locator(`tr[data-sheet="${SHEETS.riadToday}"]`).click();
    await page.getByRole('button', { name: 'Valider' }).click();
    await expect(page.locator('.o-pt-badge')).toHaveText('Validée');
    expect(bodies(seen, 'attendance.sheet_validate')).toEqual([{ sheetId: SHEETS.riadMine }, { sheetId: SHEETS.riadToday }]);
  });

  test('new workers: the ID card on demand, accept with the CIN typed from the card', async ({ page }) => {
    const { seen } = await open(page, '/a/pointage/journaliers', OFFICE);
    const omar = page.locator('li.o-pt-proposal', { hasText: 'Omar Nouri' });
    await expect(omar).toContainText('CIN : •••• 4455');
    await expect(omar).not.toContainText('BB334455');
    await settle(page);
    await expect(page).toHaveScreenshot('pointage-workers.png');
    expect(bodies(seen, 'drive_documents.get')).toHaveLength(0);
    await omar.getByRole('button', { name: 'Voir la carte' }).click();
    const cardImg = page.getByRole('img', { name: "Carte d'identité de Omar Nouri" });
    await expect.poll(() => cardImg.evaluate((i: HTMLImageElement) => i.naturalWidth)).toBe(2);
    await page.getByRole('dialog').getByRole('button', { name: 'Fermer' }).last().click();
    await omar.getByRole('button', { name: 'Accepter' }).click();
    const dialog = page.getByRole('dialog', { name: 'Accepter Omar Nouri' });
    await expect(dialog.getByLabel('N° de CIN')).toHaveValue('BB334455');
    await dialog.getByRole('button', { name: 'Accepter' }).click();
    await expect(dialog).toHaveCount(0);
    await expect(page.locator('li.o-pt-proposal')).toHaveCount(1);
  });

  test('refuse a new worker: keep the CIN by default, or delete it for good with a plain warning', async ({ page }) => {
    const { seen } = await open(page, '/a/pointage/journaliers', OFFICE);
    const omar = page.locator('li.o-pt-proposal', { hasText: 'Omar Nouri' });
    await omar.getByRole('button', { name: 'Refuser' }).click();
    const dialog = page.getByRole('dialog', { name: 'Refuser Omar Nouri' });
    await expect(dialog.getByRole('radio', { name: 'Garder la CIN' })).toBeChecked();
    await dialog.getByRole('radio', { name: 'Supprimer la CIN' }).check();
    await dialog.getByLabel('Motif').fill('Faux papiers.');
    await settle(page);
    await expect(page).toHaveScreenshot('pointage-refuse-delete-cin.png');
    await dialog.getByRole('button', { name: 'Refuser' }).click();
    await expect(dialog).toHaveCount(0);
    expect(bodies(seen, 'workers.reject')).toEqual([{ proposalId: PROPOSALS.omar, note: 'Faux papiers.', deleteIdNumber: true, clientEventId: expect.any(String) }]);
  });

  test('month: days per worker, red "Sans n° CNSS", gross with wages.view, CSV export', async ({ page }) => {
    const { seen } = await open(page, '/a/pointage/mois', [...OFFICE, 'wages.view'], { wagesView: true });
    await expect(page.getByRole('columnheader', { name: 'Brut' })).toBeVisible();
    await expect(page.locator('tr', { hasText: 'Brahim Ouali' })).toContainText('Sans n° CNSS');
    await settle(page);
    await expect(page).toHaveScreenshot('pointage-month.png');
    const download = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Exporter (CSV)' }).click();
    expect((await download).suggestedFilename()).toBe('pointage-2026-11.csv');
    expect(bodies(seen, 'attendance.export')).toEqual([{ year: 2026, month: 11 }]);
  });

  test('month without wages.view: no gross column', async ({ page }) => {
    await open(page, '/a/pointage/mois', OFFICE);
    await expect(page.locator('tr', { hasText: 'Ahmed Benali' })).toBeVisible();
    await expect(page.getByRole('columnheader', { name: 'Brut' })).toHaveCount(0);
  });
});
