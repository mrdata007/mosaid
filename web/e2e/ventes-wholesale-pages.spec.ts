import { expect, test, type Page } from './settled';
import { creditRepsServer, REP_CUSTOMERS } from '../src/apps/ventes/wholesale/credit-reps.fixtures';
import { quotesCreate, quotesUpdate } from '@erp/contract';
import { TABLE, wholesaleServer } from '../src/apps/ventes/wholesale/fixtures';
import { defaultOps, mockApi } from './mock-api';

const office = ['sales.view', 'sales.manage', 'sale_prices.view', 'partners.view', 'partners.edit', 'payments.view', 'credit.manage', 'pricelists.manage', 'catalog.edit'];

async function open(page: Page, route: string, language = 'fr') {
  await page.goto(`/a/ventes/${route}?lang=${language}`);
  const content = page.locator('[data-bureau="wholesale"] > .o-content');
  await expect(content).toBeVisible();
  await expect(page.locator('html')).toHaveAttribute('lang', language);
  return content;
}

async function fits(page: Page) {
  await page.evaluate(() => document.fonts.ready);
  const overflow = await page.locator('.mo-ws, .mo-ws-panel, .mo-ws-customer, .mo-ws-table').evaluateAll((els) =>
    els.filter((el) => el.scrollWidth > el.clientWidth + 1).map((el) => el.className),
  );
  expect(overflow).toEqual([]);
}

test('delivery zones: add with Enter, edit and toggle without leaving the list', async ({ page, isMobile }) => {
  const credit = creditRepsServer();
  await mockApi(page, { permissions: office, first: credit.entries });
  const body = await open(page, 'zones-livraison');
  const add = body.getByRole('textbox', { name: 'Nouvelle zone' });
  await add.fill('Agdal');
  await add.press('Enter');
  const zone = body.getByRole('textbox', { name: 'Zone 3' });
  await expect(zone).toHaveValue('Agdal');
  await expect(add).toHaveValue('');
  await zone.fill('Agdal nord');
  await fits(page);
  await body.getByRole('button', { name: 'Enregistrer' }).click();
  const active = body.getByRole('checkbox', { name: 'Active Agdal nord' });
  await expect(active).toBeChecked();
  expect(await active.locator('..').evaluate((label) => label.clientHeight)).toBeGreaterThanOrEqual(isMobile ? 48 : 36);
  await active.click();
  await expect(active).not.toBeChecked();
  expect(credit.zones.at(-1)).toMatchObject({ name: 'Agdal nord', active: false, position: 3 });
});

test('credit: reject an invalid threshold, preserve the saved value and submit the correction', async ({ page }) => {
  const credit = creditRepsServer();
  await mockApi(page, { permissions: office, first: credit.entries });
  const body = await open(page, 'alerte-credit');
  const field = body.getByRole('textbox', { name: 'Orange à partir de' });
  await expect(field).toHaveValue('80');
  await field.fill('101');
  await expect(field).toHaveAttribute('aria-invalid', 'true');
  await expect(field).toHaveAccessibleDescription(/1 à 100/);
  await expect(body.getByRole('button', { name: 'Enregistrer' })).toBeDisabled();
  await expect(body.getByText('80 %', { exact: true })).toBeVisible();
  await field.fill('75');
  await field.press('Enter');
  await expect(body.getByText('75 %', { exact: true })).toBeVisible();
  expect(credit.warnPct()).toBe(75);
  await expect(body.getByRole('status')).toHaveText('Enregistré');
  await fits(page);
});

test('scope: own settings stay read-only, inherited access reflects the server response', async ({ page }) => {
  const credit = creditRepsServer();
  await mockApi(page, { permissions: office, first: credit.entries });
  const body = await open(page, 'portee-vendeurs');
  await expect(body.getByRole('combobox')).toHaveCount(2);
  const row = body.locator('tr').filter({ hasText: 'Karim Terrain' });
  await expect(row.locator('td:last-child').getByText('Ses clients', { exact: true })).toBeVisible();
  await body.getByRole('combobox', { name: 'Clients vus Vendeur terrain' }).selectOption('all');
  await expect(row.locator('td:last-child').getByText('Tous les clients', { exact: true })).toBeVisible();
  await expect(row.getByRole('combobox')).toHaveValue('');
  await fits(page);
});

for (const lang of ['fr', 'ar']) {
  // In Arabic a percent is isolated, so that it is drawn "20 %".
  const pct = (value: string) => (lang === 'ar' ? `\u2066${value}\u2069` : value);

  test(`discount limits (${lang}): own rows stay locked and the applied percentage follows saved changes`, async ({ page, isMobile }) => {
    const base = defaultOps({ permissions: office });
    const sales = wholesaleServer({ create: base.find((e) => e.op === quotesCreate)!, update: base.find((e) => e.op === quotesUpdate)! });
    await mockApi(page, { permissions: office, first: sales.entries });
    const body = await open(page, 'limites-remise', lang);
    const roles = body.getByRole('table', { name: lang === 'fr' ? 'Rôles' : 'الأدوار' });
    const people = body.getByRole('table', { name: lang === 'fr' ? 'Personnes' : 'الأشخاص' });
    await expect(roles.getByRole('textbox')).toHaveCount(2);
    await expect(people.getByRole('textbox')).toHaveCount(1);
    await expect(roles.locator('.mo-ws-read')).toContainText('100,00 %');
    const mine = people.locator('tr').filter({ hasText: 'Samir Démo' });
    await expect(mine.getByRole('textbox')).toHaveCount(0);
    await expect(mine.locator('.mo-ws-read')).toContainText(lang === 'fr' ? 'Selon le rôle' : 'حسب الدور');

    const role = roles.getByRole('textbox', { name: lang === 'fr' ? 'Remise max. Ventes' : 'التخفيض الأقصى المبيعات' });
    const row = people.locator('tr').filter({ hasText: 'Nadia Bureau' });
    const applied = row.locator('td:last-child');
    const own = row.getByRole('textbox');
    const save = roles.getByRole('button', { name: lang === 'fr' ? 'Enregistrer' : 'حفظ' });
    await expect(applied).toHaveText(pct('0,00 %'));
    expect(await role.evaluate(el => el.getBoundingClientRect().height)).toBeGreaterThanOrEqual(isMobile ? 48 : 36);
    await role.fill('101');
    await expect(role).toHaveAttribute('aria-invalid', 'true');
    await expect(role).toHaveAccessibleDescription(/0.*100/);
    await expect(save).toBeDisabled();
    await fits(page);
    await role.fill('5,25');
    await expect(save).toBeEnabled();
    await role.press('Enter');
    await expect(applied).toHaveText(pct('5,25 %'));
    await expect(roles.getByRole('status')).toHaveText(lang === 'fr' ? 'Enregistré' : 'تم الحفظ');
    await expect(own).toHaveValue('');
    await own.fill('0');
    await fits(page);
    await row.getByRole('button').click();
    await expect(applied).toHaveText(pct('0,00 %'));
    await expect(own).toHaveValue('0');
    await own.fill('');
    await own.press('Enter');
    await expect(applied).toHaveText(pct('5,25 %'));
    await fits(page);
  });

  test(`discount limits (${lang}): an earlier save cannot clear a newer edit`, async ({ page }) => {
    const base = defaultOps({ permissions: office });
    const sales = wholesaleServer({ create: base.find((e) => e.op === quotesCreate)!, update: base.find((e) => e.op === quotesUpdate)! });
    const seen = await mockApi(page, { permissions: office, first: sales.entries });
    const body = await open(page, 'limites-remise', lang);
    const roles = body.getByRole('table', { name: lang === 'fr' ? 'Rôles' : 'الأدوار' });
    const role = roles.getByRole('textbox', { name: lang === 'fr' ? 'Remise max. Ventes' : 'التخفيض الأقصى المبيعات' });
    const save = roles.getByRole('button', { name: lang === 'fr' ? 'Enregistrer' : 'حفظ' });
    const applied = body.locator('tr').filter({ hasText: 'Nadia Bureau' }).locator('td:last-child');

    // Hold only the first request. The normal fixture still supplies both replies.
    const path = '/v1/op/discount_limits.set';
    let release!: () => void;
    const pending = new Promise<void>((resolve) => { release = resolve; });
    await page.route('**' + path, async (route) => {
      await pending;
      await route.fallback();
    }, { times: 1 });
    await role.fill('5,25');
    const started = page.waitForRequest('**' + path);
    try {
      await role.press('Enter');
      await started;
      await expect(save).toBeDisabled();
      await role.fill('9,75');
    } finally {
      release();
    }

    await expect(applied).toHaveText(pct('5,25 %'));
    await expect(role).toHaveValue('9,75');
    await expect(save).toBeEnabled();
    await expect(roles.getByRole('status')).toHaveCount(0);
    expect(seen.filter((r) => r.path === path)).toHaveLength(1);

    await save.click();
    await expect(applied).toHaveText(pct('9,75 %'));
    await expect(roles.getByRole('status')).toHaveText(lang === 'fr' ? 'Enregistré' : 'تم الحفظ');
    await expect(save).toHaveCount(0);
    expect(seen.filter((r) => r.path === path).map((r) => r.body)).toEqual([
      expect.objectContaining({ maxDiscountBp: 525 }),
      expect.objectContaining({ maxDiscountBp: 975 }),
    ]);
  });

  test(`customer directory (${lang}): search by zone, clear, and start an order`, async ({ page }) => {
    const credit = creditRepsServer();
    const permissions = ['sales.own', 'sale_prices.view', 'chatter.post'];
    const base = defaultOps({ permissions });
    const sales = wholesaleServer({ create: base.find((e) => e.op === quotesCreate)!, update: base.find((e) => e.op === quotesUpdate)! });
    const seen = await mockApi(page, { permissions, first: [...credit.entries, ...sales.entries] });
    const body = await open(page, 'mes-clients', lang);
    const name = REP_CUSTOMERS[0]!.name;
    const customer = body.getByRole('button', { name, exact: true });
    await expect(customer).toBeVisible();
    await expect(customer).toHaveAccessibleDescription(lang === 'ar' ? /^قريب من السقف المبلغ المستحق \u2066?800,00\u00a0DH\u2069?$/ : /^Proche de la limite Montant dû 800,00\u00a0DH$/);
    await expect(customer.locator('.mo-money')).toHaveAttribute('dir', 'ltr');
    await expect(customer.locator('.mo-money')).toHaveText(lang === 'ar' ? /^\u2066?800,00\sDH\u2069?$/ : /^800,00\sDH$/);
    await fits(page);
    const search = body.getByRole('searchbox');
    await search.fill('Maârif');
    await expect(customer).toBeVisible();
    await expect(body.getByRole('button', { name: REP_CUSTOMERS[1]!.name })).toHaveCount(0);
    await search.fill('NOMATCH');
    await body.getByRole('button', { name: lang === 'ar' ? 'مسح البحث' : 'Effacer la recherche' }).click();
    await expect(search).toHaveValue('');
    await customer.click();
    await body.getByRole('button', { name: lang === 'ar' ? 'طلبية جديدة' : 'Nouvelle commande' }).click();
    await body.getByRole('searchbox').fill(TABLE.code);
    await body.getByRole('button', { name: `${TABLE.name} · ${TABLE.code}` }).click();
    await expect(body.getByTestId('rep-price')).toHaveText(lang === 'ar' ? /^\u2066?100,00\sDH\u2069?$/ : '100,00 DH');
    await fits(page);
    await body.getByRole('button', { name: lang === 'ar' ? 'إرسال إلى المكتب' : 'Envoyer au bureau' }).click();
    // The confirmation and loading live regions coexist until the submitted draft reopens.
    await expect(body.getByText(lang === 'ar' ? 'مرسل إلى المكتب' : 'Envoyé au bureau', { exact: true })).toBeVisible();
    await expect(body.getByRole('status')).toHaveText(lang === 'ar' ? 'تم الإرسال إلى المكتب لتأكيده.' : 'Envoyé au bureau : il le confirmera.');
    await expect(body.getByTestId('rep-line')).toHaveCount(1);
    await expect(body.getByRole('button', { name: lang === 'ar' ? 'إرسال إلى المكتب' : 'Envoyer au bureau' })).toHaveCount(0);
    expect(seen.filter((r) => r.path === '/v1/op/rep.quote_submit')).toHaveLength(1);
    expect(seen.filter((r) => /customers\.(list|exposure)|quotes\.(confirm|send)/.test(r.path))).toEqual([]);
  });
}
