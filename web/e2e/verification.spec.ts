// W9 Vérification (Checker, Mosaid only: M-CH-00, no Odoo reference, gate 3 baselines only) in the built app, every
// op answered by the invented Checker server: the tile and the systray counter, the waiting list, approve a bill
// without a file, reject with a reason, the worker identity view (face from the file route, ID photo from the check's
// photo route while the check waits: BTP-010), the
// server's self-approval refusal in French, an unknown subject type, the session history. W10b (M-MP-12): the tender
// bid (file left, lines right, server foot, no cost) approved / rejected, the caution (own request refused; the owner).
import { expect, test, type Page } from './settled';
import { checksDecideMany, mePermissions } from '@erp/contract';
import { failure, fixture } from '../src/api/transport';
import { demoFixtures } from '../src/apps/fixtures';
import { CK, FACE_FILE, VERIF_NOW, verificationServer, type VerificationOptions } from '../src/apps/verification/fixtures';
import { mockApi, signedIn, type SeenRequest } from './mock-api';
import { expectPager } from './pager';

const CHECKER = ['text.check', 'partners.view', 'sales.view', 'employees.view'];
/** A 2 x 2 grey PNG (invented): the worker's face as the file route would send it. */
const FACE_PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAEUlEQVR4AWNcAAQMQMDEAAUAJvYChG52FJAAAAAASUVORK5CYII=', 'base64');

async function open(page: Page, path: string, server: VerificationOptions = {}): Promise<SeenRequest[]> {
  await page.clock.setFixedTime(new Date(VERIF_NOW));
  const ops = [fixture(mePermissions, CHECKER), ...demoFixtures().filter((f) => f.op !== mePermissions), ...verificationServer(server).entries];
  const seen = await mockApi(page, { ops });
  // registered after mockApi: this route answers first
  await page.route(`**/v1/files/${FACE_FILE}`, (r) => r.fulfill({ status: 200, contentType: 'image/png', body: FACE_PNG }));
  // BTP-010: the ID card of a waiting identity check (GET /v1/check-photos/<check>/id, 0101), the same invented PNG
  await page.route(`**/v1/check-photos/${CK.worker}/id`, (r) => r.fulfill({ status: 200, contentType: 'image/png', body: FACE_PNG }));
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
    const cards = page.locator('.o-verif__list tbody [data-check]');
    expect(await cards.evaluateAll(items => items.every(card => {
      const bounds = card.getBoundingClientRect();
      return Array.from(card.querySelectorAll('td')).every(cell => {
        const rect = cell.getBoundingClientRect();
        return !rect.height || (rect.top >= bounds.top - 1 && rect.bottom <= bounds.bottom + 1);
      });
    }))).toBe(true);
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
  test('the tile opens the waiting list, oldest first; the systray counts them', async ({ page, isMobile }) => {
    await open(page, '/');
    await expect(page.getByRole('link', { name: /^12 À vérifier/ })).toBeVisible();
    await page.getByRole('link', { name: 'Vérification', exact: true }).click();
    await expect(page).toHaveURL(/\/a\/verification\/attente$/);
    const rows = page.locator('.o-verif__list tbody tr');
    await expect(rows).toHaveCount(12);
    await expect(rows.first()).toContainText('Informations légales de la société');
    await expectPager(page, '1-12', 12);
    await settle(page);
    await expect(page).toHaveScreenshot('verification-list.png');
    if (isMobile) await page.getByRole('button', { name: 'Filtres', exact: true }).click();
    await page.getByRole('combobox', { name: 'Type' }).selectOption('supplier_invoice');
    if (isMobile) await page.getByRole('button', { name: 'Afficher les résultats' }).click();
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
    await page.getByRole('dialog').getByRole('button', { name: 'Approuver' }).click();
    await expect(page.locator('.o-verif__state')).toContainText('Approuvée');
    expect(decides(seen)).toEqual([{ checkId: CK.bill, approve: true, note: null }]);
    // Both the earlier decision and this one survive a reload.
    if (isMobile) {
      await page.getByRole('button', { name: "Menus de l'application" }).click();
      await page.getByRole('menuitem', { name: 'Historique' }).click();
    } else await page.getByRole('link', { name: 'Historique', exact: true }).click();
    await page.reload();
    await expect(page.locator('.o-verif__list tbody tr')).toHaveCount(2);
    await expect(page.locator('[data-check="' + CK.bill + '"]')).toContainText('Approuvée');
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
    await page.getByRole('dialog').getByRole('button', { name: 'Approuver' }).click();
    await expect(page.getByRole('alert')).toContainText('Action refusée : vous avez vous-même demandé cette vérification');
    await expect(page.locator('.o-verif__state')).toContainText('En attente');
    expect(decides(seen)).toHaveLength(1);
    await settle(page);
    await expect(page).toHaveScreenshot('verification-self-refused.png');
  });

  test('own bill, the owner: approved and flagged', async ({ page }) => {
    await open(page, review(CK.billMine), { isOwner: true });
    await page.getByRole('button', { name: 'Approuver' }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Approuver' }).click();
    await expect(page.getByText('Auto-approuvée · sans pièce scannée (Samir Démo).')).toBeVisible();
  });
});

test.describe('M-CH-03 worker identity', () => {
  test('name, CIN, CNSS asked vs now, the face shown here only, the ID photo through the waiting check', async ({ page }) => {
    await open(page, review(CK.worker));
    await expect(page.getByRole('heading', { name: 'Youssef Amrani' })).toBeVisible();
    await expect(page.getByRole('rowheader', { name: 'CIN' })).toBeVisible();
    await expect(page.locator('tr[data-changed]')).toContainText('118374629');
    const face = page.getByRole('img', { name: 'Photo du visage' });
    await expect(face).toBeVisible();
    await expect.poll(() => face.evaluate((i: HTMLImageElement) => i.naturalWidth)).toBe(2);
    const idPhoto = page.getByRole('img', { name: "Photo de la pièce d'identité" });
    await expect(idPhoto).toHaveAttribute('src', `/v1/check-photos/${CK.worker}/id`);
    await expect.poll(() => idPhoto.evaluate((i: HTMLImageElement) => i.naturalWidth)).toBe(2);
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
    await expect(page.getByRole('heading', { level: 1, name: 'Type non pris en charge' })).toBeVisible();
    await expect(page.getByText(/ne sait pas encore traiter cette demande/)).toBeVisible();
    await expect(page.getByText(/future_subject/)).toHaveCount(0);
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
    await expect(page.getByText(/Coût estimé/)).toHaveCount(0);
    await settle(page);
    await expect(page).toHaveScreenshot('mp-12-tender-check.png');
    await page.getByRole('button', { name: 'Approuver' }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Approuver' }).click();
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
    await page.getByRole('dialog').getByRole('button', { name: 'Approuver' }).click();
    await expect(page.getByRole('alert')).toContainText('Action refusée : vous avez vous-même demandé cette vérification');
    await settle(page);
    await expect(page).toHaveScreenshot('mp-12-caution-check.png');
  });

  test('caution, the owner: approved and flagged', async ({ page }) => {
    await open(page, review(CK.guarantee), { isOwner: true });
    await page.getByRole('button', { name: 'Approuver' }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Approuver' }).click();
    await expect(page.getByText(/Auto-approuvé : la personne qui a demandé la vérification/)).toBeVisible();
  });
});

for (const lang of ['fr', 'ar'] as const) {
  test('L2 · 503 contacts, one PIN, persisted history · ' + lang, async ({ page, isMobile }) => {
    await page.setViewportSize({ width: isMobile ? 375 : 1440, height: isMobile ? 812 : 900 });
    const server = verificationServer({ contactCount: 503 });
    const seen = await mockApi(page, { first: [failure(checksDecideMany, 401, 'pin_required'), ...server.entries],
      permissions: CHECKER, routes: { ...signedIn, 'POST /v1/auth/step-up': { status: 200, body: { ok: true } } } });
    await page.goto('/a/verification/attente?lang=' + lang);
    const rows = page.locator('[data-check]');
    await expect(rows).toHaveCount(50);
    await expect(page.locator('.o-pager__value')).toContainText('503');
    const search = page.getByRole('searchbox');
    await search.fill('L2-0503');
    await expect(rows).toHaveCount(1);
    if (isMobile) {
      const clipped = await rows.first().locator('td:not(.o-verif__check)').evaluateAll(cells =>
        cells.filter(cell => cell.textContent?.trim() && cell.scrollHeight > cell.clientHeight + 1).map(cell => cell.textContent));
      expect(clipped).toEqual([]);
    }
    await search.fill('');
    await expect(rows).toHaveCount(50);
    await page.getByRole('checkbox', { name: lang === 'fr' ? 'Sélectionner cette page' : 'تحديد هذه الصفحة' }).check();
    const approve = page.getByRole('button', { name: lang === 'fr' ? 'Approuver la sélection' : 'الموافقة على المحدد' });
    let releaseSelection!: () => void;
    const selection = new Promise<void>(resolve => { releaseSelection = resolve; });
    await page.route('**/v1/op/checks.bulk_ids', async route => { await selection; await route.fallback(); });
    try {
      await page.getByRole('button', { name: /503/ }).click();
      await expect(approve).toBeDisabled();
    } finally { releaseSelection(); }
    await approve.click();
    await page.getByRole('dialog').getByRole('button', { name: lang === 'fr' ? 'Confirmer' : 'تأكيد' }).click();
    await page.locator('input[type=password]').fill('482913');
    await page.locator('button[type=submit]').click();
    await expect(page.getByText(lang === 'fr' ? '503 approuvées' : 'تمت الموافقة على 503 بطاقات')).toBeVisible();
    const attempts = seen.filter(x => x.path.endsWith('/checks.decide_many')).map(x => x.body as { clientEventId: string; items: unknown[] });
    expect(attempts.map(x => x.items.length)).toEqual([100, 100, 100, 100, 100, 100, 3]);
    expect(new Set(attempts.map(x => x.clientEventId)).size).toBe(6);
    expect(seen.filter(x => x.path === '/v1/auth/step-up')).toHaveLength(1);
    await page.goto('/a/verification/historique?lang=' + lang);
    await page.reload();
    await expect(rows).toHaveCount(50);
    await expect(page.locator('.o-pager__value')).toContainText('503');
    await expect(rows.first()).toContainText(/100|3/);
    expect(await page.locator('body').innerText()).not.toMatch(/[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}/i);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(1);
  });
}

test('L2 · all app links remain reachable with 503 waiting at 1440', async ({ page, isMobile }) => {
  test.skip(isMobile, 'Desktop app rail');
  await page.setViewportSize({ width: 1440, height: 900 });
  await open(page, '/a/verification/attente', { contactCount: 503 });
  const counter = page.locator('.design-review a');
  await expect(counter).toContainText('503');
  const apps = page.locator('.design-destinations');
  const last = apps.getByRole('link').last();
  await last.scrollIntoViewIfNeeded();
  await expect(last).toBeInViewport();
  await expect(counter.getByText('503', { exact: true }).filter({ visible: true })).toHaveCount(1);
  expect((await counter.boundingBox())!.height).toBeLessThanOrEqual(44);
});
