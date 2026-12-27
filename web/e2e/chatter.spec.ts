// W12 in the built app (chatter ops answered by the invented chatter server): post a note, plan an
// activity and see the systray clock count it, follow / unfollow; gate 3 baselines of the chatter (at rest,
// note composer open, activity dialog). The clock is fixed so "il y a 1 jour" and due dates do not drift.
import { expect, test, type Page } from './settled';
import { FORM_QUOTES, mockApi } from './mock-api';
import { fullForm } from './full-form';

test.beforeEach(async ({ page }) => {
  await page.clock.setFixedTime(new Date('2026-11-17T16:00:00Z'));
  await mockApi(page);
});

async function ready(page: Page, isMobile: boolean) {
  await page.goto(`/a/ventes/devis/${FORM_QUOTES.accepted}`);
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  await fullForm(page, isMobile);
  const bar = page.locator('.o-chatter__topbar');
  await bar.scrollIntoViewIfNeeded();
  await expect(page.getByText('16 novembre 2026')).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
  return bar;
}

test('note: posted as plain text, shown at the top of the thread', async ({ page, isMobile }) => {
  await ready(page, isMobile);
  await page.getByRole('button', { name: 'Note', exact: true }).click();
  const box = page.getByRole('textbox', { name: 'Enregistrer une note interne…' });
  await box.fill('<b>Rappeler</b> le client');
  await page.getByRole('button', { name: 'Publier' }).click();
  await expect(page.locator('.o-chatter__msg').first()).toContainText('<b>Rappeler</b> le client');
  await expect(page.locator('.o-chatter__msg b')).toHaveCount(0);
  await expect(box).toHaveValue('');
});

test('activity: planned for me today -> listed under the record and counted by the systray clock', async ({ page, isMobile }) => {
  await ready(page, isMobile);
  await page.locator('.o-chatter__topbar').getByRole('button', { name: 'Activités', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Planifier une activité' });
  await dialog.getByRole('textbox', { name: "Date d'échéance" }).fill('17/11/2026');
  await dialog.getByRole('textbox', { name: 'Résumé' }).fill('Relancer');
  await dialog.getByRole('button', { name: 'Planifier', exact: true }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByText('Activités planifiées')).toBeVisible();
  // the systray counter comes from activities.my_summary (refetched on navigation)
  await page.reload();
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  await fullForm(page, isMobile);
  if (isMobile) {
    // UX-09: on phone (< 480 px), Activités and its due counter live inside the Profile menu
    await page.locator('.o-navbar').getByRole('button', { name: /^Menu utilisateur/ }).click();
    const item = page.getByRole('menuitem', { name: /Activités/ });
    await expect(item.locator('.o-menu__badge')).toHaveText('1');
    await item.click();
  } else {
    await expect(page.locator('.o-systray-counter')).toHaveText('1');
    await page.locator('.o-navbar').getByRole('button', { name: 'Activités' }).click();
  }
  await expect(page.getByText('1 aujourd\'hui')).toBeVisible();
});

test('follow / unfollow toggles the button and the count', async ({ page, isMobile }) => {
  await ready(page, isMobile);
  const following = page.getByRole('button', { name: 'Abonné', exact: true });
  await following.click();
  await expect(page.getByRole('button', { name: 'Suivre' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Afficher les abonnés' })).toContainText('1');
});

test('baseline: chatter at rest', async ({ page, isMobile }) => {
  test.skip(isMobile, 'desktop frame: the chatter under the sheet');
  const bar = await ready(page, isMobile);
  await bar.evaluate((el) => el.scrollIntoView({ block: 'start' }));
  await expect(page).toHaveScreenshot('chatter.png');
});

test('baseline: note composer open', async ({ page, isMobile }) => {
  test.skip(isMobile, 'desktop frame');
  const bar = await ready(page, isMobile);
  await page.getByRole('button', { name: 'Note', exact: true }).click();
  await page.locator('.o-chatter__textarea').blur();
  await bar.evaluate((el) => el.scrollIntoView({ block: 'start' }));
  await expect(page).toHaveScreenshot('chatter-note.png');
});

test('baseline: Planifier une activité', async ({ page, isMobile }) => {
  await ready(page, isMobile);
  await page.locator('.o-chatter__topbar').getByRole('button', { name: 'Activités', exact: true }).click();
  await expect(page.getByRole('dialog', { name: 'Planifier une activité' })).toBeVisible();
  await expect(page).toHaveScreenshot('chatter-activity-dialog.png');
});
