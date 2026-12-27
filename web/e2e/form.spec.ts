// W11 in the built app (sales answered by invented fixtures): a new quote end to end, the leave
// guard, and gate 3 baselines of the quote form in each catalogued state.
import { expect, test, type Page } from './settled';
import { FORM_QUOTES, mockApi } from './mock-api';
import { fullForm } from './full-form';

test.beforeEach(async ({ page }) => {
  await mockApi(page);
});

async function ready(page: Page, path: string, title: string) {
  await page.goto(path);
  await expect(page.getByRole('heading', { level: 1, name: title })).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
}

test('new quote from the list: Client, a line, save -> the draft opens with server totals', async ({ page }) => {
  await page.goto('/a/ventes/devis');
  await page.getByRole('link', { name: 'Nouveau' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Nouveau devis' })).toBeVisible();
  await page.getByRole('combobox', { name: 'Client' }).fill('Safi');
  await page.getByRole('option', { name: 'Céramique Safi' }).click();
  await page.getByRole('button', { name: 'Ajouter un produit' }).click();
  await page.getByRole('combobox', { name: 'Produit 1' }).fill('lampe');
  await page.getByRole('option', { name: 'Lampe en cuivre' }).click();
  await page.getByRole('textbox', { name: 'Prix unitaire 1' }).fill('850');
  await page.getByRole('button', { name: 'Enregistrer' }).click();
  // A saved draft has its own URL and says Devis until the server assigns a number.
  await expect(page).toHaveURL(/\/a\/ventes\/devis\/[0-9a-f-]{36}$/);
  await expect(page.getByRole('heading', { level: 1, name: 'Devis' })).toBeVisible();
  await expect(page.locator('.o-totals')).toContainText('1 020,00 DH'.replace(' ', ' '));
});

test('leaving with unsaved changes asks first', async ({ page }) => {
  await ready(page, `/a/ventes/devis/${FORM_QUOTES.draft}`, 'Devis');
  await page.getByRole('textbox', { name: 'Quantité 1' }).fill('3');
  await page.getByRole('link', { name: 'Devis et commandes' }).click();
  await expect(page.getByRole('dialog', { name: 'Modifications non enregistrées' })).toBeVisible();
  await page.getByRole('button', { name: 'Rester sur la page' }).click();
  await expect(page.getByRole('textbox', { name: 'Quantité 1' })).toHaveValue('3');
});

const STATES = [
  ['new', '/a/ventes/devis/new', 'Nouveau devis'],
  ['draft', `/a/ventes/devis/${FORM_QUOTES.draft}`, 'Devis'],
  ['sent', `/a/ventes/devis/${FORM_QUOTES.sent}`, 'DV-2026-1042'],
  ['accepted', `/a/ventes/devis/${FORM_QUOTES.accepted}`, 'DV-2026-1042'],
] as const;

for (const [state, path, title] of STATES) {
  test(`baseline: quote form ${state}`, async ({ page, isMobile }) => {
    await ready(page, path, title);
    // a sent or accepted quote opens on its reading page: the form is behind "Détails et historique"
    if (state === 'sent' || state === 'accepted') await fullForm(page, isMobile);
    // item names arrive with items.list: wait for the first line's product
    if (state === 'draft') await expect(page.getByRole('combobox', { name: 'Produit 1' })).toHaveValue('Table en noyer');
    else if (state !== 'new') await expect(page.locator('.o-lines__row').first()).toContainText('Table en noyer');
    await expect(page).toHaveScreenshot(`quote-${state}.png`);
  });
}

test('baseline: quote form draft, RTL', async ({ page }) => {
  await ready(page, `/a/ventes/devis/${FORM_QUOTES.draft}?rtl=1`, 'Devis');
  await expect(page.getByRole('combobox', { name: 'Produit 1' })).toHaveValue('Table en noyer');
  await expect(page).toHaveScreenshot('quote-draft-rtl.png');
});

test.describe('date field under an en-US browser (W-D4b §5)', () => {
  test.use({ locale: 'en-US', timezoneId: 'America/New_York' });

  test('shows 16/12/2026, takes 20/12/2026 typed, refuses 31/02/2026', async ({ page }) => {
    await ready(page, `/a/ventes/devis/${FORM_QUOTES.draft}`, 'Devis');
    expect(await page.evaluate(() => navigator.language)).toBe('en-US');
    const exp = page.getByRole('textbox', { name: 'Expiration' });
    await expect(exp).toHaveAttribute('type', 'text');
    await expect(exp).toHaveValue('16/12/2026');
    await exp.fill('20/12/2026');
    await exp.press('Tab');
    await expect(exp).toHaveValue('20/12/2026');
    await expect(page.getByRole('button', { name: 'Enregistrer' })).toBeEnabled();
    await exp.fill('31/02/2026');
    await exp.press('Tab');
    await expect(exp).toHaveAttribute('aria-invalid', 'true');
    await expect(page.getByRole('alert')).toContainText('Date invalide (jj/mm/aaaa)');
  });
});

test('send -> "Marquer comme refusé": Refusé, no Confirmer, no order made (W10c-6)', async ({ page }) => {
  const seen = await mockApi(page);
  await ready(page, `/a/ventes/devis/${FORM_QUOTES.draft}`, 'Devis');
  await page.getByRole('button', { name: 'Actions' }).click();
  await page.getByRole('menuitem', { name: 'Marquer le devis comme Envoyé' }).click();
  await expect(page.locator('.o-statusbar__step[aria-current="step"]')).toHaveText('Envoyé');
  await page.getByRole('button', { name: 'Actions' }).click();
  await page.getByRole('menuitem', { name: 'Marquer comme refusé' }).click();
  await expect(page.locator('.o-statusbar__step[aria-current="step"]')).toHaveText('Refusé');
  await expect(page.getByRole('button', { name: 'Confirmer' })).toHaveCount(0);
  const ops = seen.filter((r) => r.path.startsWith('/v1/op/')).map((r) => decodeURIComponent(r.path.slice('/v1/op/'.length)));
  expect(ops).toContain('quotes.refuse');
  expect(ops.filter((o) => o === 'quotes.confirm' || o === 'quotes.accept')).toEqual([]);
});

test('A3: on a 375 px phone fields stack label above input and unfocused inputs have a visible border', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await ready(page, `/a/ventes/devis/${FORM_QUOTES.draft}`, 'Devis');
  const firstField = page.locator('.o-field:has(.o-field__input)').first();
  const labelBox = (await firstField.locator('.o-field__label').boundingBox())!;
  const input = firstField.locator('.o-field__input').first();
  const inputBox = (await input.boundingBox())!;
  // Label stacked above input (single column) and input gets real width
  expect(inputBox.y).toBeGreaterThanOrEqual(labelBox.y + labelBox.height - 1);
  // ...and gets real width, as a share of the page (a fixed 220 px floor was arbitrary: the desktop project, which is
  // not a touch phone, lays the same 375 px page out 14 px narrower than the phone project, 216 px vs 231 px of input).
  // The first field is a many-to-one, so the input shares its row with a ~45 px button: the field takes the page's
  // width less its side padding, the input takes the rest, more than half of the page.
  const pageWidth = await page.evaluate(() => document.documentElement.clientWidth);
  const fieldBox = (await firstField.boundingBox())!;
  expect(fieldBox.width).toBeGreaterThan(pageWidth * 0.65);
  expect(inputBox.width).toBeGreaterThan(pageWidth * 0.5);
  // Visible 1px border when unfocused (light and dark mode)
  for (const theme of ['light', 'dark'] as const) {
    await page.evaluate((t) => document.documentElement.setAttribute('data-theme', t), theme);
    const style = await input.evaluate((el) => {
      const s = getComputedStyle(el);
      return { borderWidth: s.borderTopWidth, borderStyle: s.borderTopStyle, borderColor: s.borderTopColor, bg: s.backgroundColor };
    });
    expect(style.borderWidth, theme).toBe('1px');
    expect(style.borderStyle, theme).toBe('solid');
    expect(style.borderColor, theme).not.toBe('rgba(0, 0, 0, 0)');
    expect(style.borderColor, theme).not.toBe(style.bg);
  }
});

test.describe('status steps on a phone (function test 2026-12-11: « Expiré » was cut off)', () => {
  test.use({ viewport: { width: 390, height: 844 } });

  for (const rtl of [false, true]) {
    test(`the current step is fully in view${rtl ? ', RTL' : ''}`, async ({ page }) => {
      await ready(page, `/a/ventes/devis/${FORM_QUOTES.refused}${rtl ? '?rtl=1' : ''}`, 'DV-2026-1042');
      const steps = page.locator('.o-statusbar__steps');
      const current = steps.locator('[aria-current="step"]');
      await expect(current).toBeVisible();
      const box = await steps.boundingBox();
      const cur = await current.boundingBox();
      expect(box && cur).toBeTruthy();
      expect(cur!.x).toBeGreaterThanOrEqual(box!.x - 1);
      expect(cur!.x + cur!.width).toBeLessThanOrEqual(box!.x + box!.width + 1);
      expect(box!.x + box!.width).toBeLessThanOrEqual(390 + 1);
    });
  }
});
