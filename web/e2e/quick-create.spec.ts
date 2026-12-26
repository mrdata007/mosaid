import { customersList, itemsSave, unitsList } from '@erp/contract';
import { fixture } from '../src/api/transport';
import { projetsServer, ROLE_CODES } from '../src/apps/projets/fixtures';
import { DEMO_UNITS } from '../src/apps/ventes/fixtures';
import { mockApi } from './mock-api';
import { expect, test, type Locator } from './settled';

// Compare rendered controls, including select elements with long option text.
async function checkFields(dialog: Locator) {
  await expect(dialog).toBeVisible();
  const layout = await dialog.evaluate((root) => {
    const fields = [...root.querySelectorAll('input,select')];
    const [name, choice] = fields.map((el) => el.getBoundingClientRect());
    const body = root.querySelector('.o-dialog__body')!;
    const box = root.getBoundingClientRect();
    return {
      aligned: name!.x === choice!.x && name!.width === choice!.width,
      separated: choice!.top - name!.bottom,
      sizes: fields.map((el) => parseFloat(getComputedStyle(el).fontSize)),
      hit: Math.min(...[...fields, ...root.querySelectorAll('button')].map((el) => el.getBoundingClientRect().height)),
      fits: body.scrollWidth <= body.clientWidth && box.x >= 0 && box.right <= window.innerWidth && box.width <= 520,
    };
  });
  expect(layout.aligned).toBe(true);
  expect(layout.separated).toBeGreaterThanOrEqual(28);
  expect(layout.sizes[0]).toBe(layout.sizes[1]);
  expect(layout.sizes[0]).toBeLessThanOrEqual(18);
  expect(layout.hit).toBeGreaterThanOrEqual(dialog.page().viewportSize()!.width < 768 ? 44 : 36);
  expect(layout.fits).toBe(true);
}

for (const lang of ['fr', 'ar'] as const) {
  const ar = lang === 'ar';
  const name = ar ? 'الاسم' : 'Nom';
  test(`project dialog in ${lang}: validate, cancel and return to an empty form`, async ({ page }) => {
    const codes = ROLE_CODES.owner;
    const { entries } = projetsServer({ codes });
    // Keep the project clients for both the unfiltered and the typed search.
    const first = [...entries, ...entries.filter((entry) => entry.op === customersList)];
    const calls = await mockApi(page, { permissions: [...codes], first });
    const url = `/a/projet/projets?new=1&lang=${lang}`;
    await page.goto(url);
    const dialog = page.getByRole('dialog', { name: ar ? 'إنشاء مشروع' : 'Créer un projet' });
    const input = dialog.getByRole('textbox', { name });
    const select = dialog.getByRole('combobox', { name: ar ? 'الزبون' : 'Client' });
    await expect(input).toBeFocused();
    await checkFields(dialog);
    await select.click();
    await dialog.getByRole('option', { name: 'Client Démo Anfa' }).click();
    await expect(select).toHaveValue('Client Démo Anfa');
    await input.fill('   ');
    await dialog.getByRole('button', { name: ar ? 'إنشاء مشروع' : 'Créer un projet' }).click();
    await expect(input).toBeFocused();
    await expect(input).toHaveAttribute('aria-invalid', 'true');
    await expect(dialog.getByRole('alert')).toBeVisible();
    await input.fill('Atelier');
    await select.fill('Agdal');
    const client = dialog.getByRole('option', { name: 'Client Démo Agdal' });
    await expect(client).toBeVisible();
    // Fetch matches from the server even when the client is beyond the first page.
    expect(calls.filter((c) => c.path.endsWith('/' + customersList.name)).at(-1)?.body).toMatchObject({
      search: { field: 'name', text: 'Agdal' },
    });
    await client.click();
    await expect(select).toHaveValue('Client Démo Agdal');
    await expect(dialog.getByRole('alert')).toHaveCount(0);
    await dialog.getByRole('button', { name: ar ? 'تجاهل' : 'Annuler' }).click();
    await expect(dialog).toHaveCount(0);
    await page.getByRole('link', { name: ar ? 'جديد' : 'Nouveau', exact: true }).click();
    await expect(input).toHaveValue('');
    await expect(select).toHaveValue('');
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    expect(calls.filter((c) => c.path.endsWith('/projects.create'))).toHaveLength(0);
  });

  test(`product dialog in ${lang}: keep the quote, require a unit, return the saved product`, async ({ page }) => {
    const calls = await mockApi(page, {
      permissions: ['sales.view', 'sales.manage', 'catalog.edit'],
      first: [fixture(unitsList, DEMO_UNITS), fixture(itemsSave, { id: '00000000-0000-4000-8000-000000009922' })],
    });
    await page.goto(`/a/ventes/devis/new?lang=${lang}`);
    const picker = page.locator('#product-1');
    const title = ar ? 'إضافة منتج' : 'Créer un produit';
    const open = page.getByRole('option', { name: title });
    const dialog = page.getByRole('dialog', { name: title });
    const input = dialog.getByRole('textbox', { name });
    const unit = dialog.getByRole('combobox', { name: ar ? 'اختر الوحدة' : 'Choisir une unité' });
    const save = dialog.getByRole('button', { name: ar ? 'حفظ' : 'Enregistrer', exact: true });
    await picker.click();
    await open.click();
    await expect(input).toBeFocused();
    await expect(unit).toBeEnabled();
    await checkFields(dialog);
    await expect(save).toBeDisabled();
    await dialog.getByRole('button', { name: ar ? 'إلغاء' : 'Annuler', exact: true }).click();
    await expect(dialog).toHaveCount(0);
    await picker.fill('Panneau');
    await open.click();
    await expect(input).toHaveValue('Panneau');
    await expect(save).toBeDisabled();
    await unit.selectOption(DEMO_UNITS[1]!.id);
    await expect(save).toBeEnabled();
    await save.click();
    await expect(dialog).toHaveCount(0);
    await expect(picker).toHaveValue('Panneau');
    expect(calls.filter((c) => c.path.endsWith('/items.save')).map((c) => c.body)).toEqual([
      { name: 'Panneau', baseUnitId: DEMO_UNITS[1]!.id },
    ]);
    expect(calls.filter((c) => c.path.endsWith('/quotes.create'))).toHaveLength(0);
  });
}

test('a single available unit is selected automatically and closing discards the new item', async ({ page }) => {
  const calls = await mockApi(page, {
    permissions: ['sales.view', 'sales.manage', 'catalog.edit'],
    first: [fixture(unitsList, [DEMO_UNITS[0]!])],
  });
  await page.goto('/a/ventes/devis/new?lang=fr');
  const picker = page.getByRole('combobox', { name: 'Produit 1', exact: true });
  await picker.click();
  await page.getByRole('option', { name: 'Créer un produit' }).click();
  const dialog = page.getByRole('dialog', { name: 'Créer un produit' });
  const unit = dialog.getByRole('combobox', { name: 'Choisir une unité' });
  await expect(unit).toHaveValue(DEMO_UNITS[0]!.id);
  await expect(unit.getByRole('option')).toHaveCount(1);
  const save = dialog.getByRole('button', { name: 'Enregistrer', exact: true });
  await expect(save).toBeDisabled();
  await dialog.getByRole('textbox', { name: 'Nom' }).fill('Lot atelier');
  await expect(save).toBeEnabled();
  await dialog.getByRole('button', { name: 'Fermer' }).click();
  await expect(dialog).toHaveCount(0);
  await expect(picker).toHaveValue('');
  expect(calls.filter((c) => c.path.endsWith('/items.save'))).toHaveLength(0);
});
