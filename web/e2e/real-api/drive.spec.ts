// W5 Drive against the REAL API (api/src on PGlite, files encrypted on a temp disk with a throw-away master key):
// the owner uploads a PDF in Société (POST /v1/files?kind=drive, then drive_documents.create), moves it, sends a
// new version, restores version 1, downloads it (bytes back, inline + CSP sandbox), bins and restores it; the meter
// equals drive.usage; a paper in RH is invisible to the ventes role (no folder, get = null, file = 404); what the
// Checker sees of RH is written down (decision 10: the server fix is pending, the web never hides it by itself).
import { readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type Browser, type Page } from '@playwright/test';

const PIN = '482913';
// the meter's words (logic.ts formatBytes; that module loads the i18n JSON, which Node cannot import here)
const n1 = new Intl.NumberFormat('fr-MA', { maximumFractionDigits: 1 });
const n2 = new Intl.NumberFormat('fr-MA', { maximumFractionDigits: 2 });
const formatBytes = (n: number) => (n < 1024 ? `${n} o` : n < 1024 ** 2 ? `${n1.format(n / 1024)} Ko` : n < 1024 ** 3 ? `${n1.format(n / 1024 ** 2)} Mo` : `${n2.format(n / 1024 ** 3)} Go`);
type Codes = { owner: string; ventes: string; checker: string };
const codes = () => (JSON.parse(readFileSync(join(tmpdir(), 'mosaid-real-api-e2e.json'), 'utf8')) as { driveCodes: Codes }).driveCodes;

/** A small real PDF (the server reads the type from the first bytes). */
const pdf = (name: string, text: string) => ({ name, mimeType: 'application/pdf', buffer: Buffer.from(`%PDF-1.4\n1 0 obj << /Type /Catalog >> endobj\n% ${text}\ntrailer << /Root 1 0 R >>\n%%EOF\n`, 'latin1') });

async function signIn(browser: Browser, code: string): Promise<Page> {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 631 }, deviceScaleFactor: 1.5 });
  const page = await ctx.newPage();
  await page.goto(`/enrol#c=${code}`);
  await page.getByLabel(/^Code PIN/).fill(PIN);
  await page.getByLabel(/encore une fois/).fill(PIN);
  await page.getByRole('button', { name: 'Enregistrer le code PIN' }).click();
  await expect(page.locator('#app')).toHaveAttribute('data-permissions', /^[1-9][0-9]*$/);
  return page;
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

const fileGet = (page: Page, fileId: string) =>
  page.evaluate(async (id) => {
    const r = await fetch(`/v1/files/${id}`, { credentials: 'same-origin', headers: { 'X-Mosaid-Web': '1' } });
    return { status: r.status, type: r.headers.get('content-type'), csp: r.headers.get('content-security-policy'), disposition: r.headers.get('content-disposition'), text: r.status === 200 ? await r.text() : '' };
  }, fileId);

const inspector = (page: Page) => page.getByRole('complementary', { name: 'Infos et étiquettes' });
const panel = (page: Page) => page.getByRole('navigation', { name: 'Espace de travail' });
type Doc = { id: string; name: string; fileId: string; folderName: string | null; currentVersion: number };

test('real API Drive: upload -> move -> new version -> restore version -> download -> bin -> restore; RH hidden from ventes', async ({ browser }) => {
  const c = codes();
  const owner = await signIn(browser, c.owner);

  // 1. upload in Société through the page (file picker), the new document selected
  await owner.goto('/a/documents/documents');
  await panel(owner).getByRole('button', { name: /^Société/ }).click();
  await owner.getByLabel('Ajouter un fichier', { exact: true }).setInputFiles(pdf('Registre e2e.pdf', 'version one'));
  await expect(inspector(owner).getByLabel('Nom du document')).toHaveValue('Registre e2e.pdf');
  const listed = await op<{ rows: Doc[] }>(owner, 'drive_documents.list', { search: { field: 'name', text: 'Registre e2e' } });
  expect(listed.data.rows).toHaveLength(1);
  const doc = listed.data.rows[0]!;
  expect(doc.folderName).toBe('Société');
  const v1File = doc.fileId;

  // 2. the meter equals drive.usage
  const usage = await op<{ bytesUsed: number; quotaBytes: number }>(owner, 'drive.usage', {});
  await expect(owner.getByTestId('drive-usage')).toHaveText(`${formatBytes(usage.data.bytesUsed)} sur ${formatBytes(usage.data.quotaBytes)}`);

  // 3. move to Achats
  await inspector(owner).getByRole('combobox', { name: 'Espace de travail' }).selectOption({ label: 'Achats' });
  await expect(owner.getByRole('button', { name: /Registre e2e/ })).toHaveCount(0);

  // 4. new version, then restore version 1 (= version 3, the old file)
  const newVersion = inspector(owner).getByLabel('Nouvelle version');
  await expect(newVersion).toBeEnabled();
  await newVersion.setInputFiles(pdf('Registre e2e v2.pdf', 'version two'));
  await expect(inspector(owner).getByRole('button', { name: 'Restaurer la v1' })).toBeVisible();
  await inspector(owner).getByRole('button', { name: 'Restaurer la v1' }).click();
  await expect(inspector(owner).getByText('(copie de la v1)')).toBeVisible();
  const after = await op<Doc>(owner, 'drive_documents.get', { id: doc.id });
  expect(after.data.currentVersion).toBe(3);
  expect(after.data.folderName).toBe('Achats');
  const versions = await op<{ versionNo: number; fileId: string; restoredFrom: number | null }[]>(owner, 'drive_versions.list', { documentId: doc.id });
  expect(versions.data.map((v) => [v.versionNo, v.restoredFrom])).toEqual([
    [3, 1],
    [2, null],
    [1, null],
  ]);

  // 5. download: the bytes come back decrypted, shown inline inside a CSP sandbox (PDF)
  const got = await fileGet(owner, after.data.fileId);
  expect(got.status).toBe(200);
  expect(got.type).toBe('application/pdf');
  expect(got.text).toContain('version one');
  expect(got.csp ?? '').toContain('sandbox');
  test.info().annotations.push({ type: 'download', description: `v3 file = v1 file: ${after.data.fileId === v1File}; disposition ${got.disposition}` });

  // 6. bin (asked first), then restore from the Corbeille
  await inspector(owner).getByRole('button', { name: 'Corbeille' }).click();
  await owner.getByRole('dialog', { name: 'Déplacer vers la corbeille' }).getByRole('button', { name: 'Déplacer vers la corbeille' }).click();
  await panel(owner).getByRole('button', { name: /^Corbeille/ }).click();
  await owner.getByRole('button', { name: /Registre e2e/ }).click();
  await inspector(owner).getByRole('button', { name: 'Restaurer', exact: true }).click();
  await expect(owner.getByRole('button', { name: /Registre e2e/ })).toHaveCount(0);
  expect((await op<Doc & { trashedAt: string | null }>(owner, 'drive_documents.get', { id: doc.id })).data.trashedAt).toBeNull();

  // 7. a paper in RH (owner)
  await panel(owner).getByRole('button', { name: /^RH/ }).click();
  await owner.getByLabel('Ajouter un fichier', { exact: true }).setInputFiles(pdf('Contrat e2e.pdf', 'rh paper'));
  await expect(inspector(owner).getByLabel('Nom du document')).toHaveValue('Contrat e2e.pdf');
  const rh = (await op<{ rows: Doc[] }>(owner, 'drive_documents.list', { search: { field: 'name', text: 'Contrat e2e' } })).data.rows[0]!;

  // 8. the ventes role: no RH folder, the paper is not visible, its file is a 404
  const ventes = await signIn(browser, c.ventes);
  await ventes.goto('/a/documents/documents');
  await expect(panel(ventes).getByRole('button', { name: /^Société/ })).toBeVisible();
  await expect(panel(ventes).getByRole('button', { name: /^RH/ })).toHaveCount(0);
  await expect(ventes.getByRole('button', { name: /Contrat e2e/ })).toHaveCount(0);
  expect((await op(ventes, 'drive_documents.get', { id: rh.id })).data).toBeNull();
  expect((await fileGet(ventes, rh.fileId)).status).toBe(404);
  await ventes.goto(`/a/documents/documents?doc=${rh.id}`);
  await expect(ventes).not.toHaveURL(/doc=/);

  // 9. decision 10 (Checker kept out of RH): written down as the server answers, never faked in the web
  const checker = await signIn(browser, c.checker);
  const folders = await op<{ name: string; systemKey: string | null }[]>(checker, 'drive_folders.list', {});
  const seesRh = folders.data.some((f) => f.systemKey === 'rh');
  const rhGet = await op(checker, 'drive_documents.get', { id: rh.id });
  test.info().annotations.push({ type: 'decision 10', description: seesRh ? `server still lets the Checker see RH (folder listed; paper ${rhGet.data ? 'visible' : 'hidden'}): server fix pending` : 'Checker does not see RH' });
});
