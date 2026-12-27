// CRM in the built app (every op answered by the invented CRM server, which keeps the database rules, and the sales
// server of the quote forms): the tile opens the pipeline board, a drag between stages (opportunities.set_stage, the
// columns read again), quick create, the form (Perdu with a reason, Restaurer), "Nouveau devis" landing on the quote
// form in Ventes with the card's customer, the list view and a filter.
import { expect, test, type Page } from '@playwright/test';
import { CRM_ROLE_CODES, crmServer, crmStageId, oppId } from '../src/apps/crm/fixtures';
import { demoQuote } from '../src/apps/ventes/fixtures';
import { dragCardAfter, waitForBoardOp } from './drag-board';
import { formAction, formServer, mockApi, signedIn, type SeenRequest } from './mock-api';
import { pickView } from './view-switch';

function crm(page: Page): Promise<SeenRequest[]> {
  const codes = [...CRM_ROLE_CODES.owner];
  const sales = formServer();
  let n = 0;
  const server = crmServer({
    codes,
    customers: () => sales.customers.customers,
    createQuote: ({ customerId, customerName }) => {
      const id = `00000000-0000-4000-8155-${String(++n).padStart(12, '0')}`;
      sales.quotes.set(id, { ...demoQuote('draft', id), customerId, customerName, lines: [], htCentimes: 0, vatCentimes: 0, ttcCentimes: 0 });
      return id;
    },
  });
  // permissions: the demo me.permissions is dropped (one answer, every time the app reads it again)
  return mockApi(page, { routes: signedIn, sales, permissions: codes, first: server.entries });
}

const ops = (seen: SeenRequest[], name: string) => seen.filter((r) => r.path === `/v1/op/${name}`);
/** A button of the form's statusbar start ("Gagné" is also a stage). */
const action = (page: Page, name: string) => page.locator('.o-statusbar__buttons').getByRole('button', { name, exact: true });

test.describe('CR-01 pipeline', () => {
  test('a keyboard lift can be cancelled without moving the opportunity', async ({ page }) => {
    const seen = await crm(page);
    await page.goto('/a/crm/pipeline');
    const item = page.locator('.o-dragboard__item').filter({ hasText: 'Cuisine sur mesure' });
    await item.focus();
    await page.keyboard.press('Space');
    await expect(page.locator('.o-dragboard__overlay')).toBeVisible();
    // dnd-kit's keyboard sensor listens for keys one timer turn after the lift, while the overlay can already be on
    // screen: a key sent in between is lost. A timer asked for now runs after that one (no person is that fast).
    await page.evaluate(() => new Promise((done) => setTimeout(done)));
    await page.keyboard.press('Escape');
    await expect(page.locator('.o-dragboard__overlay')).toHaveCount(0);
    expect(ops(seen, 'opportunities.set_stage')).toHaveLength(0);
  });

  test('swiping a card scrolls the phone board and holding it starts a drag', async ({ page, isMobile }) => {
    test.skip(!isMobile, 'Touch gesture on a phone');
    const seen = await crm(page);
    await page.goto('/a/crm/pipeline');
    const card = page.getByRole('article', { name: 'Cuisine sur mesure' });
    const board = page.locator('.o-dragboard');
    const overlay = page.locator('.o-dragboard__overlay');
    await expect(card).toBeVisible();
    // Drive an actual touch sequence. A mouse drag is immediate even with a phone viewport.
    const session = await page.context().newCDPSession(page);
    const point = async () => {
      await card.scrollIntoViewIfNeeded();
      const box = (await card.boundingBox())!;
      return { x: box.x + box.width * 0.8, y: box.y + box.height / 2 };
    };
    const start = await point();
    await session.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [start] });
    for (const dx of [30, 80, 140, 210]) {
      await session.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ ...start, x: start.x - dx }] });
    }
    await expect(overlay).toHaveCount(0);
    await session.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await expect.poll(() => board.evaluate((el) => el.scrollLeft)).toBeGreaterThan(100);
    await page.reload();
    await expect(card).toBeVisible();
    await session.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [await point()] });
    await expect(overlay).toBeVisible();
    await session.send('Input.dispatchTouchEvent', { type: 'touchCancel', touchPoints: [] });
    await expect(overlay).toHaveCount(0);
    expect(ops(seen, 'opportunities.set_stage')).toHaveLength(0);
  });

  test('the tile opens the board; a card dragged to the next stage is placed by the server', async ({ page, isMobile }) => {
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await crm(page);
    await page.goto('/');
    await page.getByRole('link', { name: 'CRM', exact: true }).click();
    await expect(page).toHaveURL(/\/a\/crm\/pipeline$/);
    const nouveau = page.getByRole('region', { name: 'Nouveau' });
    const qualifie = page.getByRole('region', { name: 'Qualifié' });
    await expect(nouveau.getByRole('link', { name: 'Cuisine sur mesure' })).toBeVisible();
    await expect(qualifie.getByRole('link', { name: 'Portes intérieures' })).toBeVisible();
    await expect(qualifie).toHaveCSS('transition-duration', isMobile ? '0s' : '0.12s');
    const [drop] = await Promise.all([
      waitForBoardOp(page, 'opportunities.set_stage'),
      waitForBoardOp(page, 'opportunities.list', crmStageId(1)),
      waitForBoardOp(page, 'opportunities.list', crmStageId(2)),
      dragCardAfter(page, nouveau.getByRole('article', { name: 'Cuisine sur mesure' }), qualifie.getByRole('article', { name: 'Portes intérieures' }), oppId(3)),
    ]);
    expect(drop.request().postDataJSON()).toEqual({ opportunityId: oppId(1), stageId: crmStageId(2), afterId: oppId(3) });
    await expect(page.locator('.o-dragboard')).not.toHaveAttribute('aria-busy', 'true');
    await expect(nouveau.getByRole('link')).toHaveCount(0);
    await expect(qualifie.getByRole('link')).toHaveText(['Portes intérieures', 'Cuisine sur mesure']);
  });

  test('quick create at the top of a column', async ({ page }) => {
    const seen = await crm(page);
    await page.goto('/a/crm/pipeline');
    const nouveau = page.getByRole('region', { name: 'Nouveau' });
    await expect(nouveau.getByRole('link', { name: 'Cuisine sur mesure' })).toBeVisible();
    await page.getByRole('button', { name: 'Créer une opportunité dans Nouveau' }).click();
    const form = page.getByRole('form', { name: 'Créer une opportunité' });
    await form.getByLabel('Opportunité').fill('Salle de bain');
    await form.getByLabel('Société').fill('Hôtel Démo');
    await form.getByLabel('Montant estimé').fill('12000');
    await form.getByRole('button', { name: 'Ajouter' }).click();
    await expect(nouveau.getByRole('link', { name: 'Salle de bain' })).toBeVisible();
    const sent = ops(seen, 'opportunities.create')[0]!.body as { clientEventId: string; stageId: string; expectedRevenueCentimes: number };
    expect(sent).toMatchObject({ stageId: crmStageId(1), name: 'Salle de bain', expectedRevenueCentimes: 1_200_000 });
    expect(sent.clientEventId).toMatch(/^[0-9a-f-]{36}$/);
  });
});

test.describe('CR-10 opportunity form', () => {
  test('open a card, mark it lost with a reason, restore it', async ({ page, isMobile }) => {
    const seen = await crm(page);
    await page.goto('/a/crm/pipeline');
    await page.getByRole('region', { name: 'Nouveau' }).getByRole('link', { name: 'Cuisine sur mesure' }).click();
    await expect(page).toHaveURL(new RegExp(`/a/crm/pipeline/${oppId(1)}$`));
    // B12: on a phone "Perdue" is under "Actions"
    if (isMobile) await formAction(page, isMobile, 'Perdue');
    else await action(page, 'Perdue').click();
    const dialog = page.getByRole('dialog', { name: 'Marquer comme perdue' });
    await dialog.getByRole('button', { name: 'Marquer comme perdue' }).click();
    await expect(dialog.getByText('Choisissez un motif de la perte.')).toBeVisible();
    expect(ops(seen, 'opportunities.mark_lost')).toHaveLength(0);
    await dialog.getByLabel('Motif de la perte').selectOption({ label: 'Trop cher' });
    await dialog.getByLabel('Note').fill('Devis concurrent');
    await dialog.getByRole('button', { name: 'Marquer comme perdue' }).click();
    await expect(page.getByText('Perdue : Trop cher')).toBeVisible();
    await action(page, 'Rouvrir').click();
    await expect(action(page, 'Gagnée')).toBeVisible();
    await expect(page.getByText('Perdue : Trop cher')).toHaveCount(0);
    expect(ops(seen, 'opportunities.reopen')).toHaveLength(1);
  });

  test('Nouveau devis lands on the quote form with the card\'s customer', async ({ page }) => {
    const seen = await crm(page);
    await page.goto(`/a/crm/pipeline/${oppId(3)}`);
    await action(page, 'Nouveau devis').click();
    await expect(page).toHaveURL(/\/a\/ventes\/devis\/00000000-0000-4000-8155-/);
    await expect(page.getByText('Atelier Atlas').first()).toBeVisible();
    expect((ops(seen, 'opportunities.create_quote')[0]!.body as { opportunityId: string }).opportunityId).toBe(oppId(3));
  });
});

test.describe('CR-02 list', () => {
  test('the list view and the Perdu filter', async ({ page }) => {
    const seen = await crm(page);
    await page.goto('/a/crm/pipeline');
    await expect(page.getByRole('region', { name: 'Nouveau' })).toBeVisible();
    await pickView(page, 'Liste');
    await expect(page.getByRole('row').filter({ hasText: 'Cuisine sur mesure' })).toBeVisible();
    await expect(page.getByText('Comptoir magasin')).toHaveCount(0);
    await page.getByRole('button', { name: 'Afficher les options de recherche' }).click();
    await page.getByRole('menuitemcheckbox', { name: 'Perdue' }).click();
    await expect(page.getByRole('row').filter({ hasText: 'Comptoir magasin' })).toBeVisible();
    await expect(page.getByRole('row').filter({ hasText: 'Cuisine sur mesure' })).toHaveCount(0);
    expect((ops(seen, 'opportunities.list').at(-1)!.body as { filters: string[] }).filters).toEqual(expect.arrayContaining(['mine', 'lost']));
  });
});

for (const lang of ['fr', 'ar']) {
  test(`an empty pipeline has one full creation action and no repeated stage prompts in ${lang}`, async ({ page, isMobile }) => {
    const codes = [...CRM_ROLE_CODES.owner];
    const seen = await mockApi(page, { routes: signedIn, permissions: codes, first: crmServer({ codes, empty: true }).entries });
    await page.goto(`/a/crm/pipeline?lang=${lang}`);
    const create = page.getByRole('button', { name: lang === 'ar' ? 'إنشاء فرصة تجارية' : 'Créer une opportunité', exact: true });
    await expect(create).toBeInViewport({ ratio: 1 });
    // one SOLID button: the box's; on a computer the header keeps its « Nouveau », outlined (a phone has none)
    await expect(page.locator('[data-bureau="pipeline"] .o-content .o-btn--primary')).toHaveCount(1);
    const header = page.locator('[data-bureau="pipeline"] .o-cp .o-btn--primary');
    if (isMobile) await expect(header).toHaveCount(0);
    else expect(await header.evaluate((e) => getComputedStyle(e).backgroundColor)).not.toBe(await create.evaluate((e) => getComputedStyle(e).backgroundColor));
    await expect(page.locator('.o-dragboard__column')).toHaveCount(4);
    await expect(page.locator('.o-dragboard__empty')).toHaveCount(0);
    if (isMobile) {
      const board = page.locator('.o-dragboard');
      expect(await board.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
      await expect(board.locator('.o-dragboard__column').last()).toBeInViewport({ ratio: 1 });
    }
    await create.click();
    await expect(page).toHaveURL(/\/a\/crm\/pipeline\/new(?:\?|$)/);
    expect(ops(seen, 'opportunities.create')).toHaveLength(0);
  });

  test(`CRM settings keep both stage arrows reachable and every color selectable in ${lang}`, async ({ page, isMobile }) => {
    await page.setViewportSize(isMobile ? { width: 390, height: 844 } : { width: 1280, height: 800 });
    const seen = await crm(page);
    await page.goto(`/a/crm/etapes?lang=${lang}`);
    const up = page.getByRole('button', { name: lang === 'ar' ? 'تحريك مؤهّل للأعلى' : 'Monter Qualifié' });
    const down = page.getByRole('button', { name: lang === 'ar' ? 'تحريك مؤهّل للأسفل' : 'Descendre Qualifié' });
    for (const move of [up, down]) {
      await expect(move).toBeInViewport({ ratio: 1 });
      const size = await move.boundingBox();
      expect(Math.min(size!.width, size!.height)).toBeGreaterThanOrEqual(isMobile ? 48 : 36);
    }
    await up.click();
    await expect(up).toBeDisabled();
    await expect(down).toBeEnabled();
    await down.click();
    await expect(up).toBeEnabled();
    expect(ops(seen, 'crm_stages.reorder')).toHaveLength(2);

    await page.goto(`/a/crm/etiquettes?lang=${lang}`);
    await page.getByRole('button', { name: 'Bureau', exact: true }).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog.getByRole('radio')).toHaveCount(12);
    const green = dialog.getByRole('radio', { name: lang === 'ar' ? 'أخضر' : 'Vert' });
    await green.check();
    await expect(green).toBeChecked();
    expect(ops(seen, 'crm_tags.save')).toHaveLength(0);
    await dialog.locator('.o-btn--primary').click();
    await expect(dialog).toBeHidden();
    expect(ops(seen, 'crm_tags.save')).toHaveLength(1);
    expect(ops(seen, 'crm_tags.save')[0]!.body).toMatchObject({ name: 'Bureau', color: 10 });
  });

  test(`Save stays clickable beside the quote counter in ${lang}`, async ({ page, isMobile }) => {
    await page.setViewportSize({ width: isMobile ? 375 : 1440, height: isMobile ? 812 : 900 });
    const seen = await crm(page);
    await page.goto(`/a/crm/pipeline/${oppId(1)}?lang=${lang}`);
    await page.locator('.o-sheet__title-input').fill('Cuisine sur mesure Atlas');
    const save = page.locator('.o-form-dirty__btn').first();
    await expect(save).toBeEnabled();
    await save.click();
    await expect.poll(() => ops(seen, 'opportunities.update').length).toBe(1);
    await expect(page.locator('.o-form-dirty')).toBeHidden();
    await expect(page.locator('.o-smart-buttons')).toBeVisible();
  });
}
