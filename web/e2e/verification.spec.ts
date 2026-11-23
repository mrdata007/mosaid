// W9 Vérification (Checker, Mosaid only: M-CH-00, no Odoo reference, gate 3 baselines only) in the built app, every
// op answered by the invented Checker server: the tile and the systray counter, the waiting list, approve a bill
// without a file, reject with a reason, the worker identity view (face from the file route, ID photo closed), the
// server's self-approval refusal in French, an unknown subject type, the session history. W10b (M-MP-12): the tender
// bid (file left, lines right, server foot, no cost) approved / rejected, the caution (own request refused; the owner).
import { expect, test, type Page } from './settled';
import { mePermissions } from '@erp/contract';
import { fixture } from '../src/api/transport';
import { demoFixtures } from '../src/apps/fixtures';
import { CK, FACE_FILE, VERIF_NOW, verificationServer, type VerificationOptions } from '../src/apps/verification/fixtures';
import { mockApi, type SeenRequest } from './mock-api';

const CHECKER = ['text.check', 'partners.view', 'sales.view', 'employees.view'];
/** A 2 x 2 grey PNG (invented): the worker's face as the file route would send it. */
const FACE_PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAEUlEQVR4AWNcAAQMQMDEAAUAJvYChG52FJAAAAAASUVORK5CYII=', 'base64');

async function open(page: Page, path: string, server: VerificationOptions = {}): Promise<SeenRequest[]> {
  await page.clock.setFixedTime(new Date(VERIF_NOW));
  const ops = [fixture(mePermissions, CHECKER), ...demoFixtures().filter((f) => f.op !== mePermissions), ...verificationServer(server).entries];
  const seen = await mockApi(page, { ops });
  // registered after mockApi: this route answers first
  await page.route(`**/v1/files/${FACE_FILE}`, (r) => r.fulfill({ status: 200, contentType: 'image/png', body: FACE_PNG }));
  await page.goto(path);
  return seen;
}

async function settle(page: Page) {
  await page.waitForLoadState('networkidle');
  await expect(page.locator('.o-state--loading')).toHaveCount(0);
  await page.evaluate(() => document.fonts.ready);
}

const decides = (seen: SeenRequest[]) => seen.filter((r) => r.path === '/v1/op/checks.decide').map((r) => r.body);
const review = (id: string) => `/a/verification/attente?c=${id}`;

test('identifies the customer in the queue and the open review in both languages', async ({ page }) => {
  for (const lang of ['fr', 'ar']) {
    await open(page, '/a/verification/attente?type=customer&lang=' + lang);
    const row = page.locator('[data-check="' + CK.customer + '"]');
    await expect(row).toContainText('Riad Essaouira');
    const overflow = await row.locator('..').evaluate(tbody => {
      const scroller = tbody.closest('.o-verif__waiting')!;
      return scroller.scrollWidth - scroller.clientWidth;
    });
    expect(overflow).toBeLessThanOrEqual(1);
    await row.click();
    await expect(page.getByRole('heading', { level: 1, name: 'Riad Essaouira' })).toBeVisible();
  }
});

test.describe('M-CH-01 À vérifier', () => {
  test('the tile opens the waiting list, oldest first; the systray counts them', async ({ page }) => {
    await open(page, '/');
    await expect(page.getByRole('link', { name: '12 vérifications en attente' })).toBeVisible();
    await page.getByRole('link', { name: 'Vérification', exact: true }).click();
    await expect(page).toHaveURL(/\/a\/verification\/attente$/);
    const rows = page.locator('.o-verif__list tbody tr');
    await expect(rows).toHaveCount(12);
    await expect(rows.first()).toContainText('Informations légales de la société');
    await expect(page.getByText('12 demandes')).toBeVisible();
    await settle(page);
    await expect(page).toHaveScreenshot('verification-list.png');
    await page.getByRole('combobox', { name: 'Type' }).selectOption('supplier_invoice');
    await expect(rows).toHaveCount(3);
    await expect(page).toHaveURL(/type=supplier_invoice/);
  });
});

test.describe('M-CH-02 bill without a file', () => {
  test('approve: "Sans pièce", the lines, checks.decide approve, Approuvée, then in the history', async ({ page, isMobile }) => {
    const seen = await open(page, review(CK.bill));
    await expect(page.getByRole('heading', { name: 'Quincaillerie Atlas' })).toBeVisible();
    await expect(page.getByText('Sans pièce : aucun scan joint, saisie à la main.')).toBeVisible();
    await expect(page.getByText('Chevilles nylon 8 mm')).toBeVisible();
    await settle(page);
    await expect(page).toHaveScreenshot('verification-bill.png');
    // the Checker reads the bill through checks.get only, never a purchasing op
    expect(seen.some((r) => r.path.startsWith('/v1/op/bills.') || r.path.startsWith('/v1/op/purchase'))).toBe(false);
    await page.getByRole('button', { name: 'Approuver' }).click();
    await expect(page.locator('.o-verif__state')).toContainText('Approuvée');
    expect(decides(seen)).toEqual([{ checkId: CK.bill, approve: true, note: null }]);
    // the history lives in this tab's memory: go there through the menu (no reload)
    if (isMobile) {
      await page.getByRole('button', { name: "Menus de l'application" }).click();
      await page.getByRole('menuitem', { name: 'Historique' }).click();
    } else await page.getByRole('link', { name: 'Historique', exact: true }).click();
    await expect(page.locator('.o-verif__list tbody tr')).toHaveCount(1);
    await expect(page.locator('.o-verif__list tbody tr')).toContainText('Approuvée');
  });

  test('reject with a reason: required, then sent as the note', async ({ page }) => {
    const seen = await open(page, review(CK.bill));
    await page.getByRole('button', { name: 'Refuser' }).click();
    const dialog = page.getByRole('dialog', { name: 'Refuser la vérification' });
    await dialog.getByRole('button', { name: 'Refuser' }).click();
    await expect(dialog.getByRole('alert')).toHaveText('Le motif est obligatoire.');
    await dialog.getByLabel('Motif').fill('La référence ne correspond pas au bon de livraison');
    await settle(page);
    await expect(page).toHaveScreenshot('verification-reject-dialog.png');
    await dialog.getByRole('button', { name: 'Refuser' }).click();
    await expect(page.locator('.o-verif__state')).toContainText('Refusée');
    expect(decides(seen)).toEqual([{ checkId: CK.bill, approve: false, note: 'La référence ne correspond pas au bon de livraison' }]);
  });

  test('own bill, not the owner: the server refuses, said in plain French', async ({ page }) => {
    const seen = await open(page, review(CK.billMine));
    await page.getByRole('button', { name: 'Approuver' }).click();
    await expect(page.getByRole('alert')).toContainText('Refusé par le serveur : vous avez vous-même demandé cette vérification');
    await expect(page.locator('.o-verif__state')).toContainText('En attente');
    expect(decides(seen)).toHaveLength(1);
    await settle(page);
    await expect(page).toHaveScreenshot('verification-self-refused.png');
  });

  test('own bill, the owner: approved and flagged', async ({ page }) => {
    await open(page, review(CK.billMine), { isOwner: true });
    await page.getByRole('button', { name: 'Approuver' }).click();
    await expect(page.getByText('Auto-approuvé · sans pièce scannée (Samir Démo).')).toBeVisible();
  });
});

test.describe('M-CH-03 worker identity', () => {
  test('name, CIN, CNSS asked vs now, the face shown here only, the ID photo closed', async ({ page }) => {
    await open(page, review(CK.worker));
    await expect(page.getByRole('heading', { name: 'Youssef Amrani' })).toBeVisible();
    await expect(page.getByRole('rowheader', { name: 'CIN' })).toBeVisible();
    await expect(page.locator('tr[data-changed]')).toContainText('118374629');
    const face = page.getByRole('img', { name: 'Photo du visage' });
    await expect(face).toBeVisible();
    await expect.poll(() => face.evaluate((i: HTMLImageElement) => i.naturalWidth)).toBe(2);
    await expect(page.getByTestId('id-photo')).toContainText("n'est pas encore ouverte au Vérificateur");
    await expect(page.getByRole('button', { name: 'Approuver' })).toBeDisabled();
    await settle(page);
    await expect(page).toHaveScreenshot('verification-worker.png');
  });
});

test.describe('M-CH-05 unknown subject type', () => {
  test('a type this version does not know: said, nothing to decide, the list still works', async ({ page }) => {
    await open(page, '/a/verification/attente?type=unknown');
    await expect(page.locator('.o-verif__list tbody tr')).toHaveCount(1);
    await page.locator('.o-verif__list tbody tr').first().click();
    await expect(page.locator('.o-state__title', { hasText: 'Type non pris en charge' })).toBeVisible();
    await expect(page.getByText(/\(future_subject\)/)).toBeVisible();
    await expect(page.getByRole('button', { name: 'Approuver' })).toHaveCount(0);
    await settle(page);
    await expect(page).toHaveScreenshot('verification-unknown.png');
  });
});

test.describe('M-MP-12 Marchés checks (W10b)', () => {
  test('tender bid: the file left, the lines and the server foot right, no cost; approve', async ({ page }) => {
    const seen = await open(page, review(CK.tender));
    await expect(page.getByRole('heading', { name: 'AO 14/2026 — Office Démo de Formation' })).toBeVisible();
    const bpu = page.getByRole('table', { name: 'Bordereau des prix' });
    await expect(bpu.getByText('Prise électrique type 7')).toBeVisible();
    await expect(bpu).toContainText(/14,17\sDH/);
    await expect(bpu).toContainText(/85,01\sDH/);
    await expect(page.getByText('Coût estimé')).toHaveCount(0);
    await settle(page);
    await expect(page).toHaveScreenshot('mp-12-tender-check.png');
    await page.getByRole('button', { name: 'Approuver' }).click();
    await expect(page.locator('.o-verif__state')).toContainText('Approuvée');
    expect(decides(seen)).toEqual([{ checkId: CK.tender, approve: true, note: null, expectedRev: 1 }]);
    expect(seen.some((r) => r.path === '/v1/op/tender_lines.list')).toBe(true);
  });

  test('tender bid: reject with a reason', async ({ page }) => {
    const seen = await open(page, review(CK.tender));
    await page.getByRole('button', { name: 'Refuser' }).click();
    const dialog = page.getByRole('dialog', { name: 'Refuser la vérification' });
    await dialog.getByLabel('Motif').fill('Prix 104 absent du bordereau');
    await dialog.getByRole('button', { name: 'Refuser' }).click();
    await expect(page.locator('.o-verif__state')).toContainText('Refusée');
    expect(decides(seen)).toEqual([{ checkId: CK.tender, approve: false, note: 'Prix 104 absent du bordereau', expectedRev: 1 }]);
  });

  test('caution asked by me: bank, reference, amount; the server refuses my own approval; the owner may', async ({ page }) => {
    await open(page, review(CK.guarantee));
    await expect(page.getByRole('heading', { name: 'AO 14/2026 — Banque Démo' })).toBeVisible();
    await expect(page.getByText('CP-2026-0042')).toBeVisible();
    await page.getByRole('button', { name: 'Approuver' }).click();
    await expect(page.getByRole('alert')).toContainText('Refusé par le serveur : vous avez vous-même demandé cette vérification');
    await settle(page);
    await expect(page).toHaveScreenshot('mp-12-caution-check.png');
  });

  test('caution, the owner: approved and flagged', async ({ page }) => {
    await open(page, review(CK.guarantee), { isOwner: true });
    await page.getByRole('button', { name: 'Approuver' }).click();
    await expect(page.getByText(/Auto-approuvé : la personne qui a demandé la vérification/)).toBeVisible();
  });
});
