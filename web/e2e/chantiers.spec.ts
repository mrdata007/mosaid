// CW1 Chantiers in the built app (every op answered by the invented Chantiers server): the tile and the site cards,
// the create dialog, the form with its tabs (Lots progress, Stock du chantier with Utilisé behind the PIN: one event
// id across the PIN retry), the chief's phone request (text, quantity, a photo from the camera input) and his phone
// page, the office's Transférer behind the PIN. Gate 3 baselines (M-CW ids) on desktop and phone.
import { expect, test, type Page } from './settled';
import { mePermissions, siteRequestsToTransfer, siteStockUse } from '@erp/contract';
import { failure, fixture, type Answer, type FixtureEntry } from '../src/api/transport';
import { chantiersServer, lotId, moveId, ROLE_CODES, reqId, siteId, type ChantiersOptions } from '../src/apps/chantiers/fixtures';
import { chatterServer } from '../src/apps/chatter-fixtures';
import { companyServer, planFixtures } from '../src/apps/fixtures';
import { mockApi, signedIn, type SeenRequest } from './mock-api';

type Role = keyof typeof ROLE_CODES;

/** POST /v1/files for the request photos (kind material): the mock passes the query and the size. */
function materialUpload(body: unknown): Answer {
  const q = new URLSearchParams((body as { query?: string }).query ?? '');
  if (q.get('kind') !== 'material' || !q.get('id')) return { status: 400, body: { code: 'invalid_input' } };
  return { status: 200, body: { id: q.get('id'), mime: 'image/png', bytes: (body as { bytes?: number }).bytes ?? 0 } };
}

function chantiers(page: Page, o: { role?: Role; first?: FixtureEntry[]; server?: ChantiersOptions } = {}): Promise<SeenRequest[]> {
  const codes = ROLE_CODES[o.role ?? 'owner'];
  const own = [...(o.first ?? []), fixture(mePermissions, [...codes]), ...companyServer(), ...planFixtures(), ...chantiersServer({ codes, ...o.server }).entries];
  return mockApi(page, {
    routes: { ...signedIn, 'POST /v1/files': materialUpload, 'POST /v1/auth/step-up': { status: 200, body: { ok: true } } },
    // S3: the project's chatter under the site form (the ops this server does not answer itself)
    ops: [...own, ...chatterServer({ items: [] }).entries.filter((e) => !own.some((x) => x.op === e.op))],
  });
}

async function settle(page: Page) {
  await page.waitForLoadState('networkidle');
  await expect(page.locator('.o-state--loading')).toHaveCount(0);
  await page.evaluate(() => document.fonts.ready);
}

const isDesktop = () => test.info().project.name === 'desktop';
const ops = (seen: SeenRequest[], name: string) => seen.filter((r) => r.path === `/v1/op/${name}`);
// a 1 x 1 PNG (the camera's picture stand-in)
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==', 'base64');

test.describe('M-CW-01 Chantiers', () => {
  test('the tile opens the site cards; a card opens the site form', async ({ page }) => {
    const seen = await chantiers(page);
    await page.goto('/');
    await page.getByRole('link', { name: 'Chantiers', exact: true }).click();
    await expect(page).toHaveURL(/\/a\/chantiers\/chantiers$/);
    await expect(page.getByText('Villa Bouskoura')).toBeVisible();
    await settle(page);
    await expect(page).toHaveScreenshot('M-CW-01-kanban.png');
    await page.getByText('Villa Bouskoura').click();
    await expect(page).toHaveURL(new RegExp(`/a/chantiers/chantiers/${siteId(1)}$`));
    await expect(page.getByRole('heading', { name: 'Villa Bouskoura' })).toBeVisible();
    await settle(page);
    await expect(page).toHaveScreenshot('M-CW-10-form.png');

    if (!isDesktop()) {
      await page.setViewportSize({ width: 375, height: 844 });
      const tabs = page.locator('[data-form="chantiers.form"]').getByRole('tab');
      const labels = await tabs.evaluateAll((elements) => elements.map((tab) => {
        const range = document.createRange();
        range.selectNodeContents(tab);
        const text = range.getBoundingClientRect();
        const button = tab.getBoundingClientRect();
        return {
          label: tab.textContent?.trim(),
          singleLine: range.getClientRects().length === 1,
          insideButton: text.left >= button.left && text.right <= button.right
            && text.top >= button.top && text.bottom <= button.bottom,
          insideViewport: text.left >= 0 && text.right <= document.documentElement.clientWidth,
          left: text.left, right: text.right, top: text.top, bottom: text.bottom,
        };
      }));
      expect(labels.map((tab) => tab.label)).toEqual(expect.arrayContaining(['Avancement financier', 'Équipe', 'Stock du chantier']));
      for (const [index, tab] of labels.entries()) {
        expect(tab, tab.label).toMatchObject({ singleLine: true, insideButton: true, insideViewport: true });
        for (const other of labels.slice(index + 1)) {
          expect(tab.right <= other.left || other.right <= tab.left || tab.bottom <= other.top || other.bottom <= tab.top,
            `${tab.label} / ${other.label}`).toBe(true);
        }
      }
    }

    await page.getByRole('tab', { name: 'Avancement financier' }).click();
    const costs = page.getByRole('table', { name: 'Coûts par lot' });
    await expect(costs).toBeVisible();
    if (!isDesktop()) {
      expect(await costs.evaluate((table) => {
        const bounds = table.getBoundingClientRect();
        return bounds.left >= 0 && bounds.right <= document.documentElement.clientWidth;
      })).toBe(true);
    }
    const amount = (lot: string) => costs.getByRole('row')
      .filter({ has: page.getByRole('rowheader', { name: lot, exact: true }) }).getByRole('cell').last();
    await expect(amount('Gros œuvre')).toHaveText(/^300,00\sDH$/);
    await expect(amount('Non affecté')).toHaveText(/^-20,00\sDH$/);
    await expect(amount('Coût total du chantier')).toHaveText(/^280,00\sDH$/);

    const assignable = page.getByRole('list', { name: 'Coûts à affecter' });
    await assignable.getByRole('button', { name: 'Affecter un lot à Planche bois' }).click();
    const editor = page.getByRole('dialog', { name: 'Affecter un lot' });
    const lot = editor.getByRole('combobox', { name: 'Lot' });
    await expect(lot).toHaveValue(lotId(2));
    await lot.selectOption(lotId(3));
    await editor.getByRole('button', { name: 'Enregistrer' }).click();
    await expect(editor).toHaveCount(0);
    await expect(amount('Gros œuvre')).toHaveText(/^0,00\sDH$/);
    await expect(amount('Électricité')).toHaveText(/^300,00\sDH$/);
    expect(ops(seen, 'chantiers.assign_lot').map((request) => request.body)).toEqual([
      { projectId: siteId(1), source: 'stock_movement', sourceId: moveId(91), lotId: lotId(3) },
    ]);
    await expect(amount('Non affecté')).toHaveText(/^-20,00\sDH$/);
    await expect(amount('Coût total du chantier')).toHaveText(/^280,00\sDH$/);
  });

  test('the Arabic lot picker clears a cost assignment and refreshes within the phone width', async ({ page }) => {
    const seen = await chantiers(page);
    if (!isDesktop()) await page.setViewportSize({ width: 375, height: 844 });
    await page.goto(`/a/chantiers/chantiers/${siteId(1)}?lang=ar`);
    await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
    const finance = page.getByRole('tab', { name: 'التقدّم المالي' });
    await finance.click();
    const assignable = page.getByRole('list', { name: 'التكاليف اللي يمكن توزيعها' });
    const assign = assignable.getByRole('button', { name: 'عيّن حصّة لـ Planche bois' });
    await assign.click();
    const editor = page.getByRole('dialog', { name: 'عيّن حصّة' });
    const lot = editor.getByRole('combobox', { name: 'الحصّة' });
    const save = editor.getByRole('button', { name: 'حفظ', exact: true });
    await expect(lot).toHaveValue(lotId(2));
    if (!isDesktop()) {
      for (const control of [finance, assign, editor, lot, save]) {
        expect(await control.evaluate((el) => {
          const { left, right } = el.getBoundingClientRect();
          return left >= 0 && right <= document.documentElement.clientWidth;
        })).toBe(true);
      }
    }
    const reads = ops(seen, 'chantiers.costs_by_lot').length;
    await lot.selectOption({ label: 'بلا حصّة محدّدة' });
    await save.click();
    await expect(editor).toHaveCount(0);
    const row = assignable.getByRole('listitem').filter({ has: page.getByRole('button', { name: 'عيّن حصّة لـ Planche bois' }) });
    await expect(row.getByText('بلا حصّة محدّدة', { exact: true })).toBeVisible();
    expect(ops(seen, 'chantiers.costs_by_lot').length).toBeGreaterThan(reads);
    expect(ops(seen, 'chantiers.assign_lot').map((request) => request.body)).toEqual([
      { projectId: siteId(1), source: 'stock_movement', sourceId: moveId(91), lotId: null },
    ]);
  });

  test('M-CW-11 Nouveau chantier: chantiers.create, then the new form', async ({ page }) => {
    const seen = await chantiers(page);
    await page.goto('/a/chantiers/chantiers?new=1');
    const dialog = page.getByRole('dialog', { name: 'Nouveau chantier' });
    await expect(dialog).toBeVisible();
    await settle(page);
    if (isDesktop()) await expect(page).toHaveScreenshot('M-CW-11-create.png');
    await dialog.getByLabel('Nom du chantier').fill('Villa Dar Bouazza');
    await dialog.getByLabel('Ville').fill('Dar Bouazza');
    await dialog.getByRole('button', { name: 'Créer le chantier' }).click();
    await expect(page.getByRole('heading', { name: 'Villa Dar Bouazza' })).toBeVisible();
    const sent = ops(seen, 'chantiers.create')[0]!.body as { siteMode: string; lots: string[]; clientEventId: string };
    expect(sent.siteMode).toBe('direct');
    expect(sent.lots).toHaveLength(9);
    expect(sent.clientEventId).toMatch(/^[0-9a-f-]{36}$/);
  });
});

test.describe('M-CW-10 site form tabs', () => {
  test('Lots: the progress bars; Stock du chantier: Utilisé behind the PIN, one event id across the retry', async ({ page }) => {
    const seen = await chantiers(page, { first: [failure(siteStockUse, 401, 'pin_required')] });
    await page.goto(`/a/chantiers/chantiers/${siteId(2)}`);
    await page.getByRole('tab', { name: 'Lots' }).click();
    await expect(page.getByRole('table', { name: 'Lots' }).getByText('Gros œuvre')).toBeVisible();
    await settle(page);
    if (isDesktop()) await expect(page).toHaveScreenshot('M-CW-10-lots.png');
    await page.getByRole('tab', { name: 'Stock du chantier' }).click();
    const table = page.getByRole('table', { name: 'Stock du chantier' });
    await expect(table.getByText('Fer à béton HA12')).toBeVisible();
    await settle(page);
    await expect(page).toHaveScreenshot('M-CW-10-store.png');
    await table.getByRole('button', { name: 'Utilisé Fer à béton HA12' }).click();
    const dialog = page.getByRole('dialog', { name: /Utilisé/ });
    await dialog.getByLabel('Quantité utilisée').fill('12');
    await dialog.getByRole('button', { name: 'Utilisé' }).click();
    await page.getByLabel(/^Code PIN/).fill('482913');
    await page.getByRole('button', { name: 'Valider', exact: true }).click();
    await expect(dialog).toHaveCount(0);
    const uses = ops(seen, 'site_stock.use').map((r) => r.body as { clientEventId: string; qtyBase: number });
    expect(uses).toHaveLength(2);
    expect(new Set(uses.map((u) => u.clientEventId)).size).toBe(1);
    expect(uses[1]!.qtyBase).toBe(12);
    await expect(table.getByRole('row', { name: /Fer à béton HA12/ })).toContainText('108');
  });
});

test.describe('M-CW-22 / M-CW-30 the site chief on his phone', () => {
  test('his page opens on his only site; Demander: a few words, a quantity, a photo; the request opens', async ({ page }) => {
    const seen = await chantiers(page, { role: 'chef' });
    await page.goto('/a/chantiers/terrain');
    await expect(page.getByRole('heading', { name: 'Villa Bouskoura' })).toBeVisible();
    await settle(page);
    await expect(page).toHaveScreenshot('M-CW-30-terrain.png');
    await page.getByRole('button', { name: 'Demander' }).click();
    await expect(page).toHaveURL(new RegExp(`/a/chantiers/demande\\?p=${siteId(1)}$`));
    await page.getByPlaceholder('par ex. ciment 50 kg').fill('Treillis soudé');
    await page.getByRole('button', { name: 'Plus' }).click();
    await page.getByRole('button', { name: 'Plus' }).click();
    await settle(page);
    await expect(page).toHaveScreenshot('M-CW-22-request.png');
    await page.locator('.o-cw-photo__input').setInputFiles({ name: 'photo.png', mimeType: 'image/png', buffer: PNG });
    await expect(page.getByRole('button', { name: 'Enlever la photo' })).toBeVisible();
    await page.getByRole('button', { name: 'Envoyer' }).click();
    await expect(page).toHaveURL(/\/a\/chantiers\/demandes\/[0-9a-f-]{36}$/);
    const sent = ops(seen, 'site_requests.draft')[0]!.body as { lines: { text: string; qty: number; photoPath: string | null }[] };
    expect(sent.lines).toHaveLength(1);
    expect(sent.lines[0]).toMatchObject({ text: 'Treillis soudé', qty: 3 });
    expect(sent.lines[0]!.photoPath).toMatch(/^file:[0-9a-f-]{36}$/);
    expect(seen.some((r) => r.path === '/v1/files' && (r.body as { query: string }).query.includes('kind=material'))).toBe(true);
  });
});

test.describe('M-CW-20 / M-CW-21 the office answers a request', () => {
  test('the list of requests; Transférer from the depot behind the PIN', async ({ page }) => {
    const seen = await chantiers(page, { first: [failure(siteRequestsToTransfer, 401, 'pin_required')] });
    await page.goto('/a/chantiers/demandes');
    await expect(page.getByText('DM-2026-0001')).toBeVisible();
    await settle(page);
    if (isDesktop()) await expect(page).toHaveScreenshot('M-CW-20-requests.png');
    await page.goto(`/a/chantiers/demandes/${reqId(1)}`);
    await expect(page.getByRole('heading', { name: 'DM-2026-0001' })).toBeVisible();
    await settle(page);
    await expect(page).toHaveScreenshot('M-CW-21-request-form.png');
    await page.getByRole('button', { name: 'Transférer' }).click();
    const dialog = page.getByRole('dialog', { name: "Transférer de l'entrepôt au chantier" });
    await dialog.getByRole('combobox', { name: 'Article Treillis soudé' }).selectOption({ label: 'Fer à béton HA12' });
    // B2: a free-text line (no item, no unit) has no unit to trust: the office types the quantity
    await dialog.getByRole('textbox', { name: 'Quantité (unité de base) Treillis soudé' }).fill('5');
    await dialog.getByRole('button', { name: 'Transférer' }).click();
    await page.getByLabel(/^Code PIN/).fill('482913');
    await page.getByRole('button', { name: 'Valider', exact: true }).click();
    await expect(dialog).toHaveCount(0);
    const sent = ops(seen, 'site_requests.to_transfer').map((r) => r.body as { clientEventId: string });
    expect(sent).toHaveLength(2);
    expect(new Set(sent.map((s) => s.clientEventId)).size).toBe(1);
    await expect(page.locator('.o-statusbar__step[aria-current="step"]')).toHaveText('Transférée');
  });
});
