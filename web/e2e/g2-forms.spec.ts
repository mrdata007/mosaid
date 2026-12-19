// G2 "Plain forms" (UI review 2026-11-30) in the built app, every op answered by invented data: the screens that
// looked like raw browser forms now use the app's bar (label above, every box the button height, bottoms in line),
// the French / Arabic file picker (never "Choose File / No file chosen") and dates typed and shown jj/mm/aaaa (never
// the browser's mm/dd/yyyy box), sent ISO. Ali's window is ~894 px wide: the desktop project is drawn at 894 px,
// the phone project at 375 px.
import { expect, test, type Locator, type Page } from './settled';
import { bankStatementsList, checksPage, financeAlertsList, mePermissions, statementAccounts, vatSummary } from '@erp/contract';
import { fixture } from '../src/api/transport';
import { companyServer, demoFixtures } from '../src/apps/fixtures';
import { adminServer } from '../src/apps/parametres/fixtures';
import { VERIF_NOW, verificationServer } from '../src/apps/verification/fixtures';
import { mockApi, signedIn, type SeenRequest } from './mock-api';

const ACCOUNTANT = ['sales.view', 'partners.view', 'payments.view', 'payments.record', 'supplier_payments.view', 'supplier_payments.record', 'purchases.view', 'company.edit'];

test.beforeEach(async ({ page, isMobile }) => {
  await page.setViewportSize(isMobile ? { width: 375, height: 812 } : { width: 894, height: 700 });
});

async function settle(page: Page) {
  await page.waitForLoadState('networkidle');
  await expect(page.locator('.o-state--loading')).toHaveCount(0);
  await page.evaluate(() => document.fonts.ready);
}

/** The bottoms of these boxes / buttons, in CSS px. */
async function bottoms(...items: Locator[]): Promise<number[]> {
  return Promise.all(items.map(async (l) => {
    const b = (await l.boundingBox())!;
    return Math.round(b.y + b.height);
  }));
}

/**
 * The largest gap, in CSS px, between the bottoms of the boxes and buttons that sit on one line of a bar (a nested
 * bar counts with its parent). 0 = every line of the bar is drawn on one bottom line.
 */
async function barGap(bar: Locator): Promise<number> {
  return bar.evaluate((root) => {
    const items = (el: Element): Element[] => [...el.children].flatMap((c) =>
      c.matches('.o-formbar') ? items(c) : c.matches('.o-formbar__actions') ? [...c.querySelectorAll('.o-btn')] : c.matches('.o-field, .o-btn') ? [c] : []);
    const lines = new Map<number, number[]>();
    for (const it of items(root)) {
      const control = it.matches('.o-btn') ? it : it.querySelector('input:not([type="hidden"], [type="file"]), select, .o-btn');
      if (!control) continue;
      const line = Math.round(it.getBoundingClientRect().bottom);
      lines.set(line, [...(lines.get(line) ?? []), control.getBoundingClientRect().bottom]);
    }
    return Math.max(0, ...[...lines.values()].map((b) => Math.round(Math.max(...b) - Math.min(...b))));
  });
}

/** Nothing on the page is a browser date or a visible browser file box, and no English picker text shows. */
async function noBrowserPickers(page: Page) {
  await expect(page.locator('input[type="date"]')).toHaveCount(0);
  for (const input of await page.locator('input[type="file"]').all()) {
    const b = await input.boundingBox();
    expect(b === null || (b.width <= 1 && b.height <= 1)).toBe(true);
  }
  await expect(page.getByText(/Choose File|No file chosen|mm\/dd\/yyyy/)).toHaveCount(0);
}

const opBodies = (seen: SeenRequest[], op: string) => seen.filter((r) => r.path === `/v1/op/${op}`).map((r) => r.body as Record<string, unknown>);

test.describe('Comptabilité bars', () => {
  test.beforeEach(async ({ page }) => {
    // the fixture server's today is 2026-11-18
    await page.clock.setFixedTime(new Date('2026-11-18T12:00:00Z'));
  });

  test('Relevé client: dates typed jj/mm/aaaa are sent ISO; the boxes and PDF / Excel share one bottom line', async ({ page, isMobile }) => {
    const seen = await mockApi(page, { permissions: ACCOUNTANT });
    await page.goto('/a/comptabilite/releve-client');
    const box = page.getByRole('combobox', { name: 'Client' });
    await box.click();
    await box.fill('Atlas');
    await page.getByRole('option', { name: 'Atelier Atlas' }).click();
    await expect(page.getByTestId('statement-closing')).toContainText('10 500,00');
    const from = page.getByRole('textbox', { name: 'Du' });
    await expect(from).toHaveValue('01/01/2026');
    await expect(from).toHaveAttribute('placeholder', 'jj/mm/aaaa');
    await from.fill('01/02/2026');
    await from.press('Enter');
    await expect(page).toHaveURL(/from=2026-02-01/);
    await expect.poll(() => opBodies(seen, 'customers.statement').some((b) => b.from === '2026-02-01')).toBe(true);
    await from.fill('01/01/2026');
    await from.press('Enter');
    await expect(page.getByTestId('statement-closing')).toContainText('10 500,00');
    if (!isMobile) {
      const [a, b, c, pdf] = await bottoms(box, from, page.getByRole('textbox', { name: 'Au' }), page.getByRole('button', { name: 'PDF' }));
      expect(new Set([a, b, c, pdf]).size).toBe(1);
    }
    expect(await barGap(page.locator('.o-formbar').first())).toBe(0);
    await noBrowserPickers(page);
    await settle(page);
    await expect(page).toHaveScreenshot('g2-releve-client.png');
  });

  test('Factures hors délai: Au, the two thresholds and Enregistrer line up', async ({ page, isMobile }) => {
    await mockApi(page, { permissions: ACCOUNTANT });
    await page.goto('/a/comptabilite/factures-hors-delai');
    await expect(page.getByRole('region', { name: 'Plus de 120 jours' })).toContainText('CF-0912');
    await expect(page.getByRole('textbox', { name: 'Au' })).toHaveValue('18/11/2026');
    if (!isMobile) {
      const [a, b, save] = await bottoms(page.getByLabel('Premier seuil (jours)'), page.getByLabel('Second seuil (jours)'), page.getByRole('button', { name: 'Enregistrer' }));
      expect(new Set([a, b, save]).size).toBe(1);
    }
    for (const bar of await page.locator('.o-formbar').all()) expect(await barGap(bar)).toBe(0);
    await noBrowserPickers(page);
    await settle(page);
    await expect(page).toHaveScreenshot('g2-factures-hors-delai.png');
  });

  for (const lang of ['fr', 'ar'] as const) {
    test(`Rapport de TVA (${lang}): month list, year box and the buttons on one bottom line; Dossier comptable dates jj/mm/aaaa`, async ({ page, isMobile }) => {
      await mockApi(page, {
        permissions: [...ACCOUNTANT, 'vat.view'],
        first: [fixture(vatSummary, { lines: [{ side: 'collected', source: 'invoice', vatRateBp: 2000, baseHtCentimes: 1_000_000, vatCentimes: 200_000 }], settled: [] })],
      });
      await page.goto(`/a/comptabilite/rapport-taxes?period=2026-11&lang=${lang}`);
      await expect(page.locator('html')).toHaveAttribute('dir', lang === 'ar' ? 'rtl' : 'ltr');
      const month = page.locator('select.o-field__input').first();
      await expect(month).toHaveValue('11');
      const year = page.locator('.o-formbar [data-size="short"] input').first();
      await expect(year).toHaveValue('2026');
      if (!isMobile) {
        const [m, y] = await bottoms(month, year);
        expect(m).toBe(y);
        const buttons = page.locator('.o-formbar').first().locator('.o-btn');
        for (const b of await buttons.all()) expect((await bottoms(b))[0]).toBe(m);
      }
      for (const bar of await page.locator('.o-formbar').all()) expect(await barGap(bar)).toBe(0);
      // the accountant's file: the month's first and last day, as jj/mm/aaaa
      const card = page.locator('.o-pf-band').last();
      await expect(card.locator('input').first()).toHaveValue('01/11/2026');
      await expect(card.locator('input').nth(1)).toHaveValue('30/11/2026');
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      expect(overflow).toBeLessThanOrEqual(0);
      await noBrowserPickers(page);
      await settle(page);
      await expect(page).toHaveScreenshot(`g2-rapport-taxes-${lang}.png`);
    });
  }

  test('Saisir un relevé: a labelled button opens the entry; dates jj/mm/aaaa; the file picker in French', async ({ page }) => {
    const account = '11111111-1111-4111-8111-111111111111';
    await mockApi(page, {
      permissions: [...ACCOUNTANT, 'bank.view', 'bank.import'],
      first: [fixture(statementAccounts, [{ id: account, label: 'Banque Démo' }]), fixture(bankStatementsList, [])],
    });
    // the file's preview (raw bytes in, the lines out), as the API answers it
    await page.route('**/v1/bank/statements/preview', (r) => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ fileSha256: 'a'.repeat(64), rows: [['2026-11-03', 'Virement Démo', '-1', null]] }) }));
    await page.goto('/a/comptabilite/rapprocher');
    const open = page.getByRole('button', { name: 'Saisir un relevé' });
    await expect(open).toHaveAttribute('aria-expanded', 'false');
    await open.click();
    await expect(open).toHaveAttribute('aria-expanded', 'true');
    await expect(page.getByText('Choisir un fichier')).toBeVisible();
    await expect(page.getByText('Aucun fichier choisi')).toBeVisible();
    await expect(page.getByRole('textbox', { name: 'Du' })).toHaveAttribute('placeholder', 'jj/mm/aaaa');
    await page.getByLabel('Fichier CSV ou Excel', { exact: false }).setInputFiles({ name: 'releve-novembre.csv', mimeType: 'text/csv', buffer: Buffer.from('x') });
    await expect(page.getByText('releve-novembre.csv')).toBeVisible();
    await expect(page.getByText('Aucun fichier choisi')).toHaveCount(0);
    await noBrowserPickers(page);
    await settle(page);
    await expect(page).toHaveScreenshot('g2-saisir-releve.png');
  });

  test('Alertes financières: the filters are the app\'s lists, label above', async ({ page }) => {
    // an empty alert list, as a company with no alert yet (without it the list answer is an error, shown as one)
    await mockApi(page, { permissions: ACCOUNTANT, first: [fixture(financeAlertsList, { rows: [], total: 0, overflow: [] })] });
    await page.goto('/a/comptabilite/alertes-finance');
    const rule = page.getByRole('combobox', { name: 'Règle' });
    const status = page.getByRole('combobox', { name: 'Statut' });
    await expect(rule).toHaveClass(/o-field__input/);
    const [r, s] = await bottoms(rule, status);
    expect(r).toBe(s);
    expect((await rule.boundingBox())!.height).toBeGreaterThanOrEqual(36);
    expect(await barGap(page.locator('.mo-fin-filters'))).toBe(0);
    await settle(page);
    await expect(page).toHaveScreenshot('g2-alertes-financieres.png');
  });
});

test.describe('Paramètres', () => {
  test('Compta Paramètres: the invoice number format is never cut; a reader without company.edit sees it as text', async ({ page }) => {
    await mockApi(page, { permissions: [...ACCOUNTANT, 'company.edit'] });
    await page.goto('/a/comptabilite/parametres');
    const format = page.getByRole('textbox', { name: 'Format du numéro de facture' });
    await page.getByText("Plus d'options").click();
    await expect(format).toHaveValue('{kind_prefix}-{year}-{number:0000}');
    await format.fill('{kind_prefix}/{year}/{number:00000}');
    const cut = await format.evaluate((el: HTMLInputElement) => el.scrollWidth - el.clientWidth);
    expect(cut).toBeLessThanOrEqual(0);
    await format.fill('{kind_prefix}-{year}-{number:0000}');
    await settle(page);
    await expect(page).toHaveScreenshot('g2-compta-parametres.png');
  });

  test('Compta Paramètres read only (no company.edit): no box, the format as text', async ({ page }) => {
    await mockApi(page, { permissions: ACCOUNTANT.filter((c) => c !== 'company.edit') });
    await page.goto('/a/comptabilite/parametres');
    await expect(page.getByText('Format du numéro de facture')).toBeVisible();
    await expect(page.getByRole('textbox', { name: 'Format du numéro de facture' })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Enregistrer' })).toHaveCount(0);
  });

  for (const lang of ['fr', 'ar'] as const) {
    test(`Nouvelle personne (${lang}): the face photo picker speaks the screen's language`, async ({ page }) => {
      const s = adminServer({});
      const demo = demoFixtures().filter((f) => f.op !== mePermissions);
      await mockApi(page, { ops: [fixture(mePermissions, ['users.manage', 'company.edit', 'employees.view']), ...companyServer({ isOwner: true }), ...s.entries, ...demo], routes: { ...signedIn, ...s.routes } });
      await page.goto(`/a/parametres/nouvel-utilisateur?lang=${lang}`);
      const words = lang === 'fr' ? { choose: 'Choisir un fichier', none: 'Aucun fichier choisi' } : { choose: 'اختيار ملف', none: 'لم يتم اختيار أي ملف' };
      await expect(page.getByText(words.choose)).toBeVisible();
      await expect(page.getByText(words.none)).toBeVisible();
      await noBrowserPickers(page);
      await settle(page);
      await expect(page).toHaveScreenshot(`g2-nouvelle-personne-${lang}.png`);
      await page.locator('input[type="file"]').setInputFiles({ name: 'visage.png', mimeType: 'image/png', buffer: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAEUlEQVR4AWNcAAQMQMDEAAUAJvYChG52FJAAAAAASUVORK5CYII=', 'base64') });
      await expect(page.getByText('visage.png')).toBeVisible();
      await expect(page.getByText(words.none)).toHaveCount(0);
    });
  }
});

test.describe('Vérification', () => {
  test('history: the filters are one bar; Du typed jj/mm/aaaa is asked ISO', async ({ page, isMobile }) => {
    await page.clock.setFixedTime(new Date(VERIF_NOW));
    const ops = [fixture(mePermissions, ['text.check', 'partners.view', 'sales.view', 'employees.view']), ...demoFixtures().filter((f) => f.op !== mePermissions), ...verificationServer({}).entries];
    const seen = await mockApi(page, { ops });
    await page.goto('/a/verification/historique');
    await expect(page.getByRole('row').nth(1)).toBeVisible();
    if (isMobile) await page.getByRole('button', { name: 'Filtres' }).click();
    const from = page.getByRole('textbox', { name: 'Du' });
    await expect(from).toHaveAttribute('placeholder', 'jj/mm/aaaa');
    expect(await barGap(page.locator('.o-verif__filters'))).toBe(0);
    await from.fill('01/11/2026');
    await from.press('Enter');
    await expect(page).toHaveURL(/from=2026-11-01/);
    await expect.poll(() => opBodies(seen, checksPage.name).some((b) => b.from === '2026-11-01')).toBe(true);
    await expect(from).toHaveValue('01/11/2026');
    await noBrowserPickers(page);
    if (isMobile) await page.getByRole('button', { name: 'Afficher les résultats' }).click();
    await settle(page);
    await expect(page).toHaveScreenshot('g2-verification-historique.png');
  });
});
