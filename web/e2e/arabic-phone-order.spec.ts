// F20 (midscene test, 2026-12-22): in Arabic a phone number inside a sentence was written backwards, among them Mosaid's WhatsApp number on the
// dead-link page. jsdom has no text layout, so the built app is asked where each digit stands. No screenshot.
import { mockApi, signedIn } from './mock-api';
import { expect, test, type Locator } from './settled';

const TOKEN = 'Tz3kQ8vN1xWb6HcJd0RaYe5UgMfPsLoI7ZqVnXhC2uA';
const PEEK = 'POST /v1/web/activate/peek';

/** Do the "+" and the digits of `number` stand from left to right (line by line when the sentence wraps inside it)? */
const readsLeftToRight = (text: Locator, number: string) => text.evaluate((el, wanted) => {
  const walk = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  for (let node = walk.nextNode(); node; node = walk.nextNode()) {
    const start = (node.textContent ?? '').indexOf(wanted);
    if (start < 0) continue;
    const at = [...wanted].flatMap((c, i) => {
      if (c === ' ') return [];
      const range = document.createRange();
      range.setStart(node, start + i);
      range.setEnd(node, start + i + 1);
      const box = range.getBoundingClientRect();
      return [{ x: box.left, y: box.top }];
    });
    return at.every((p, i) => i === 0 || (Math.abs(p.y - at[i - 1]!.y) < 4 ? p.x > at[i - 1]!.x : p.y > at[i - 1]!.y));
  }
  return null; // the number is not in this text
}, number);

test("the dead-link page: Mosaid's WhatsApp number", async ({ page }) => {
  await mockApi(page, { routes: { ...signedIn, [PEEK]: { status: 200, body: { live: false, company: null } } } });
  await page.goto(`/activer?lang=ar#t=${TOKEN}`);
  const help = page.locator('.mo-auth__hint');
  await expect(help).toContainText('واتساب');
  expect(await readsLeftToRight(help, '+212 6 60 90 41 66')).toBe(true);
  // the measure sees the fault: without the marks the same sentence is drawn backwards
  await help.evaluate((el) => { el.textContent = (el.textContent ?? '').replace(/[\u2066\u2069]/g, ''); });
  expect(await readsLeftToRight(help, '+212 6 60 90 41 66')).toBe(false);
});

test('the activation page: the example under the field, and the refusal that repeats it', async ({ page }) => {
  await mockApi(page, { routes: { ...signedIn, [PEEK]: { status: 200, body: { live: true, company: 'Atelier Exemple' } } } });
  await page.goto(`/activer?lang=ar#t=${TOKEN}`);
  expect(await readsLeftToRight(page.locator('.mo-auth__hint'), '06 12 34 56 78')).toBe(true);
  await page.getByLabel('رقم هاتفكم').fill('12');
  await page.getByRole('button', { name: 'متابعة', exact: true }).click();
  expect(await readsLeftToRight(page.getByRole('alert'), '06 12 34 56 78')).toBe(true);
});

test('a contact with a wrong phone: both examples of the sentence', async ({ page }) => {
  await mockApi(page);
  await page.goto('/a/contacts/contacts/new?lang=ar');
  await page.locator('.o-field[data-field="phone"] input').fill('12');
  await page.getByRole('button', { name: 'حفظ', exact: true }).first().click();
  const error = page.locator('.o-field[data-field="phone"] .o-field__error');
  await expect(error).toBeVisible();
  for (const number of ['06 12 34 56 78', '+212 6 12 34 56 78']) expect(await readsLeftToRight(error, number), number).toBe(true);
});
