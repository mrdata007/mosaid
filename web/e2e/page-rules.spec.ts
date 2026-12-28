// Two rules a screen reader of pictures found broken: Messages stands where every other page stands (DESIGN rule 6),
// and a box holding a name of the other writing direction reads it from its beginning.
import { mockApi } from './mock-api';
import { expect, test } from './settled';

const title = (lang: string) => `?lang=${lang}`;

for (const lang of ['fr', 'ar']) {
  test(`Messages: the title is where the other titles are (${lang})`, async ({ page, isMobile }) => {
    test.skip(isMobile, 'computer margins');
    await mockApi(page);
    const at = async (path: string): Promise<[number, number]> => {
      await page.goto(path + title(lang));
      const h = page.locator('h1:visible').first();
      await expect(h).toBeVisible();
      const b = (await h.boundingBox())!;
      return [Math.round(lang === 'ar' ? page.viewportSize()!.width - b.x - b.width : b.x), Math.round(b.y)];
    };
    const [x, y] = await at('/a/ventes/factures');
    const [mx, my] = await at('/a/messages/discussions');
    expect(mx).toBe(x);
    expect(Math.abs(my - y)).toBeLessThanOrEqual(6);
  });
}

test('a Latin name typed in an Arabic page reads from its beginning', async ({ page, isMobile }) => {
  test.skip(isMobile, 'computer screens');
  await mockApi(page);
  await page.goto('/a/ventes/factures?lang=ar');
  await page.getByRole('button', { name: /جديد/ }).or(page.getByRole('link', { name: /جديد/ })).first().click();
  const box = page.getByRole('dialog').getByRole('textbox', { name: /البيان/ }).first();
  const bidi = () => box.evaluate((e) => getComputedStyle(e).unicodeBidi);
  await expect(box).toBeVisible();
  await box.fill('Plaque de plâtre hydrofuge 13 mm');
  expect(await bidi()).toBe('plaintext');
});

test('a cell set left to right (a date, a code) stands under its Arabic heading', async ({ page, isMobile }) => {
  test.skip(isMobile, 'computer screens');
  await mockApi(page);
  await page.goto('/a/ventes/factures?lang=ar');
  await expect(page.locator('.o-list').first()).toBeVisible();
  const off = await page.evaluate(() => {
    const table = document.createElement('table');
    table.className = 'o-list';
    table.innerHTML = '<thead><tr><th>تاريخ انتهاء الصلاحية</th></tr></thead><tbody><tr><td dir="ltr">1/2</td></tr></tbody>';
    document.querySelector('main')!.append(table);
    const edge = (selector: string) => {
      const range = document.createRange();
      range.selectNodeContents(table.querySelector(selector)!);
      return range.getBoundingClientRect().right;
    };
    return Math.abs(edge('th') - edge('td'));
  });
  expect(off).toBeLessThanOrEqual(2);
});
