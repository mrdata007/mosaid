// The styled <select> list (styles/dropdowns.css): its keys stay in the list, a filter keeps its width whatever
// is chosen, the keyboard focus is visible, and a phone keeps its own list.
import { expect, test, type Page } from './settled';
import { fullForm } from './full-form';
import { financeAlertsList } from '@erp/contract';
import { fixture } from '../src/api/transport';
import { FORM_QUOTES, mockApi } from './mock-api';

async function activityDialog(page: Page, isMobile: boolean) {
  await mockApi(page);
  await page.goto(`/a/ventes/devis/${FORM_QUOTES.accepted}`);
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  await fullForm(page, isMobile);
  await page.locator('.o-chatter__topbar').getByRole('button', { name: 'Activités', exact: true }).click();
  return page.getByRole('dialog', { name: 'Planifier une activité' });
}

test('Escape closes the open list, not the dialog; Tab leaves the list; a second Escape closes the dialog', async ({ page, isMobile }) => {
  test.skip(isMobile, 'a phone has its own list');
  const dialog = await activityDialog(page, isMobile);
  const summary = dialog.getByRole('textbox', { name: 'Résumé' });
  await summary.fill('Relancer le client');
  const select = dialog.locator('select').first();
  await select.focus();
  await page.keyboard.press('ArrowDown');
  await expect(dialog.locator('select:open')).toHaveCount(1);
  await page.keyboard.press('Escape');
  await expect(dialog.locator('select:open')).toHaveCount(0);
  await expect(summary).toHaveValue('Relancer le client');
  await expect(select).toBeFocused();
  await expect(select).toHaveCSS('outline-style', 'solid');

  await page.keyboard.press('ArrowDown');
  await expect(dialog.locator('select:open')).toHaveCount(1);
  await page.keyboard.press('Tab');
  await expect(dialog.locator('select:open')).toHaveCount(0);
  await expect(dialog).toBeVisible();

  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
});

test('a phone keeps its own list', async ({ page, isMobile }) => {
  test.skip(!isMobile, 'mouse: the styled list');
  const dialog = await activityDialog(page, isMobile);
  await expect(dialog.locator('select').first()).toHaveCSS('appearance', 'none');
});

test('a filter of a bar keeps its size when the choice changes', async ({ page, isMobile }) => {
  test.skip(isMobile, 'on a phone the filter fills the line');
  await mockApi(page, { permissions: ['sales.view', 'payments.view', 'company.edit'], first: [fixture(financeAlertsList, { rows: [], total: 0, overflow: [] })] });
  await page.goto('/a/comptabilite/alertes-finance');
  const select = page.getByRole('combobox', { name: 'Règle' });
  await expect(select).toBeVisible();
  const sizes = await select.evaluate((el: HTMLSelectElement) => Array.from(el.options, (o) => {
    el.value = o.value;
    const box = el.getBoundingClientRect();
    return `${box.width} x ${box.height}`; // a long choice does not wrap either
  }));
  expect(sizes.length).toBeGreaterThan(1);
  expect(new Set(sizes).size).toBe(1);
});
