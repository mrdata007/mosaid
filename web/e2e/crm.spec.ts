// CRM in the built app (every op answered by the invented CRM server, which keeps the database rules, and the sales
// server of the quote forms): the tile opens the pipeline board, a drag between stages (opportunities.set_stage, the
// columns read again), quick create, the form (Perdu with a reason, Restaurer), "Nouveau devis" landing on the quote
// form in Ventes with the card's customer, the list view and a filter.
import { expect, test, type Locator, type Page } from '@playwright/test';
import { CRM_ROLE_CODES, crmServer, crmStageId, oppId } from '../src/apps/crm/fixtures';
import { demoQuote } from '../src/apps/ventes/fixtures';
import { formServer, mockApi, signedIn, type SeenRequest } from './mock-api';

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

/** A pointer drag in small steps (dnd-kit starts after 5 px), dropped on the lower half of `target`. */
async function drag(page: Page, card: Locator, target: Locator) {
  const from = (await card.boundingBox())!;
  const to = (await target.boundingBox())!;
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(from.x + from.width / 2 + 10, from.y + from.height / 2 + 10, { steps: 5 });
  // the phone frame shows only the start of the next column: drop on its visible part, away from the edge (the
  // board scrolls sideways when the pointer nears it)
  const width = page.viewportSize()!.width;
  await page.mouse.move(Math.max(to.x + 24, Math.min(to.x + to.width / 2, width - 80)), to.y + to.height - 10, { steps: 15 });
  await page.mouse.up();
}

test.describe('CR-01 pipeline', () => {
  test('the tile opens the board; a card dragged to the next stage is placed by the server', async ({ page, isMobile }) => {
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    const seen = await crm(page);
    await page.goto('/');
    await page.getByRole('link', { name: 'CRM', exact: true }).click();
    await expect(page).toHaveURL(/\/a\/crm\/pipeline$/);
    const nouveau = page.getByRole('region', { name: 'Nouveau' });
    const qualifie = page.getByRole('region', { name: 'Qualifié' });
    await expect(nouveau.getByRole('link', { name: 'Cuisine sur mesure' })).toBeVisible();
    await expect(qualifie.getByRole('link', { name: 'Portes intérieures' })).toBeVisible();
    await expect(qualifie).toHaveCSS('transition-duration', isMobile ? '0s' : '0.12s');
    await page.waitForLoadState('networkidle');
    const before = ops(seen, 'opportunities.list').length;
    await drag(page, nouveau.getByRole('article', { name: 'Cuisine sur mesure' }), qualifie.getByRole('article', { name: 'Portes intérieures' }));
    await expect(qualifie.getByRole('link', { name: 'Cuisine sur mesure' })).toBeVisible();
    await expect(nouveau.getByRole('link', { name: 'Cuisine sur mesure' })).toHaveCount(0);
    expect(ops(seen, 'opportunities.set_stage')[0]!.body).toEqual({ opportunityId: oppId(1), stageId: crmStageId(2), afterId: oppId(3) });
    await expect.poll(() => ops(seen, 'opportunities.list').length).toBeGreaterThanOrEqual(before + 2);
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
    await form.getByLabel('Revenu attendu').fill('12000');
    await form.getByRole('button', { name: 'Ajouter' }).click();
    await expect(nouveau.getByRole('link', { name: 'Salle de bain' })).toBeVisible();
    const sent = ops(seen, 'opportunities.create')[0]!.body as { clientEventId: string; stageId: string; expectedRevenueCentimes: number };
    expect(sent).toMatchObject({ stageId: crmStageId(1), name: 'Salle de bain', expectedRevenueCentimes: 1_200_000 });
    expect(sent.clientEventId).toMatch(/^[0-9a-f-]{36}$/);
  });
});

test.describe('CR-10 opportunity form', () => {
  test('open a card, mark it lost with a reason, restore it', async ({ page }) => {
    const seen = await crm(page);
    await page.goto('/a/crm/pipeline');
    await page.getByRole('region', { name: 'Nouveau' }).getByRole('link', { name: 'Cuisine sur mesure' }).click();
    await expect(page).toHaveURL(new RegExp(`/a/crm/pipeline/${oppId(1)}$`));
    await action(page, 'Perdu').click();
    const dialog = page.getByRole('dialog', { name: 'Marquer comme perdu' });
    await dialog.getByRole('button', { name: 'Marquer comme perdu' }).click();
    await expect(dialog.getByText('Choisissez un motif de la perte.')).toBeVisible();
    expect(ops(seen, 'opportunities.mark_lost')).toHaveLength(0);
    await dialog.getByLabel('Motif de la perte').selectOption({ label: 'Trop cher' });
    await dialog.getByLabel('Note').fill('Devis concurrent');
    await dialog.getByRole('button', { name: 'Marquer comme perdu' }).click();
    await expect(page.getByText('Perdu : Trop cher')).toBeVisible();
    await action(page, 'Restaurer').click();
    await expect(action(page, 'Gagné')).toBeVisible();
    await expect(page.getByText('Perdu : Trop cher')).toHaveCount(0);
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
    await page.getByRole('button', { name: 'Liste' }).click();
    await expect(page.getByRole('row').filter({ hasText: 'Cuisine sur mesure' })).toBeVisible();
    await expect(page.getByText('Comptoir magasin')).toHaveCount(0);
    await page.getByRole('button', { name: 'Afficher les options de recherche' }).click();
    await page.getByRole('menuitemcheckbox', { name: 'Perdu' }).click();
    await expect(page.getByRole('row').filter({ hasText: 'Comptoir magasin' })).toBeVisible();
    await expect(page.getByRole('row').filter({ hasText: 'Cuisine sur mesure' })).toHaveCount(0);
    expect((ops(seen, 'opportunities.list').at(-1)!.body as { filters: string[] }).filters).toEqual(expect.arrayContaining(['mine', 'lost']));
  });
});

for (const lang of ['fr', 'ar']) {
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
