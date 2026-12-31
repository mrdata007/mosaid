// Learned habits against the REAL API (1638): the third receipt of a shop comes with the category and the cash box of the two
// before, says so, and counts only once confirmed; a shop never seen is asked everything. Phone, French and Arabic.
import { mkdirSync } from 'node:fs';
import { expect, test } from '@playwright/test';

const PIN = '482913';
const CONTROL = `http://127.0.0.1:${process.env.MOSAID_E2E_CONTROL_PORT ?? 8081}`;
const SHOTS = 'test-results/expense-habit-shots';

test('real API learned habits: a known shop is filled in as the last times, a new one is not', async ({ browser, request }) => {
  test.setTimeout(90_000);
  mkdirSync(SHOTS, { recursive: true });
  const setup = await request.post(`${CONTROL}/habit/setup`);
  expect(setup.ok(), await setup.text()).toBe(true);
  const s = (await setup.json()) as Record<'owner' | 'known' | 'again' | 'unknown', string>;
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2 });
  const page = await ctx.newPage();
  await page.goto(`/enrol#c=${s.owner}`);
  await page.getByLabel(/^Code PIN/).fill(PIN);
  await page.getByLabel(/encore une fois/).fill(PIN);
  await page.getByRole('button', { name: 'Enregistrer le code PIN' }).click();
  await expect(page.locator('#app')).toHaveAttribute('data-permissions', /^[1-9][0-9]*$/);

  // a shop never seen: nothing is chosen
  await page.goto(`/a/finance/depenses?id=${s.unknown}`);
  await page.getByRole('button', { name: 'Confirmer', exact: true }).click();
  await expect(page.getByLabel('Payée avec')).toHaveValue('');
  await expect(page.getByLabel('Catégorie')).toHaveValue('');
  await expect(page.getByText(/dernières fois/)).toHaveCount(0);

  await page.goto(`/a/finance/depenses?id=${s.known}`);
  await page.getByRole('button', { name: 'Confirmer', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByLabel('Payée avec')).toHaveValue('cash');
  await expect(dialog.getByLabel('Catégorie').locator('option:checked')).toHaveText('Carburant');
  await expect(dialog.getByText(/Comme les 2 dernières fois chez .?Station Afriquia/)).toHaveCount(2);
  await dialog.getByLabel('Catégorie').scrollIntoViewIfNeeded();
  await page.screenshot({ path: `${SHOTS}/known-fr-phone.png` });

  // confirmed as proposed: it is in the list of the confirmed ones, with that category
  await dialog.getByRole('button', { name: 'Confirmer la dépense' }).click();
  await expect(page.getByText('Dépense confirmée.')).toBeVisible();
  await expect(page.getByTestId(`expense-${s.known}`)).toContainText('Carburant');
  await expect(page.getByTestId(`expense-${s.known}`)).toContainText('Payée par la caisse');

  await page.goto(`/a/finance/depenses?id=${s.again}&lang=ar`);
  await page.getByRole('button', { name: 'تأكيد', exact: true }).click();
  await expect(page.getByRole('dialog').getByText(/كما في آخر 3 مرات عند/)).toHaveCount(2);
  await page.getByRole('dialog').getByLabel('الفئة').scrollIntoViewIfNeeded();
  await page.screenshot({ path: `${SHOTS}/known-ar-phone.png` });
  await ctx.close();
});
