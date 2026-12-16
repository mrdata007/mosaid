// W8 Projets in the built app (every op answered by the invented Projets server): the tile and the project cards,
// the board of one project with a drag between stages (the server places the card, the columns are read again; a
// refused drag puts the card back and says why), quick create, a timesheet line logged on a task (h:mm -> minutes)
// and validated in "À valider", the close refused while hours wait (decision 13) and allowed after, and the role run
// (owner sees the Bilan, admin sees no Bilan and sends no projects.sheet, ventes has no Journal). Gate 3 baselines
// of the main screens (desktop).
import { expect, test, type Page } from './settled';
import { mePermissions, tasksSetStage } from '@erp/contract';
import { failure, fixture, type FixtureEntry } from '../src/api/transport';
import { chatterServer } from '../src/apps/chatter-fixtures';
import { companyServer, planFixtures } from '../src/apps/fixtures';
import { projId, projetsServer, ROLE_CODES, stageId, taskId, type ProjetsOptions } from '../src/apps/projets/fixtures';
import { dragCardAfter, waitForBoardOp } from './drag-board';
import { mockApi, signedIn, type SeenRequest } from './mock-api';

type Role = keyof typeof ROLE_CODES;
const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Casablanca' }).format(new Date());

function projets(page: Page, o: { role?: Role; first?: FixtureEntry[]; server?: ProjetsOptions } = {}): Promise<SeenRequest[]> {
  const codes = ROLE_CODES[o.role ?? 'owner'];
  return mockApi(page, {
    routes: signedIn,
    ops: [...(o.first ?? []), fixture(mePermissions, [...codes]), ...companyServer(), ...planFixtures(), ...projetsServer({ codes, today: today(), ...o.server }).entries, ...chatterServer().entries],
  });
}

async function settle(page: Page) {
  await page.waitForLoadState('networkidle');
  await expect(page.locator('.o-state--loading')).toHaveCount(0);
  await page.evaluate(() => document.fonts.ready);
}

const isDesktop = () => test.info().project.name === 'desktop';
const ops = (seen: SeenRequest[], name: string) => seen.filter((r) => r.path === `/v1/op/${name}`);

test.describe('PR-01 Projets', () => {
  for (const lang of ['fr', 'ar'] as const) {
    test(`Record controls have usable targets and remove a tag by its displayed name (${lang})`, async ({ page, isMobile }) => {
      await projets(page);
      await page.goto(`/a/projet/projets/${projId(1)}?lang=${lang}`);
      const remove = page.getByRole('button', { name: lang === 'fr' ? 'Retirer Cuisine' : 'إزالة Cuisine' });
      await expect(remove).toBeVisible();
      await settle(page);
      const minimum = isMobile ? 48 : 44;
      for (const selector of ['.o-form-crumbs__parent', '.o-tag__remove', '.o-m2o__open', '.o-smart', '.o-chatter__tools .o-chatter__tool']) {
        const controls = page.locator(selector + ':visible');
        await expect(controls.first()).toBeVisible();
        for (const control of await controls.all()) {
          const box = (await control.boundingBox())!;
          expect(Math.min(box.width, box.height), selector).toBeGreaterThanOrEqual(minimum);
        }
      }
      await page.keyboard.press('Tab');
      await remove.focus();
      await expect(remove).toHaveCSS('outline-style', 'solid');
      await remove.press('Enter');
      await expect(remove).toHaveCount(0);
      await expect(page.locator('.o-tags__add option', { hasText: 'Cuisine' })).toHaveCount(1);
      expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
    });
  }

  test('one project status picker preserves the selection across layouts', async ({ page }) => {
    await projets(page);
    await page.goto('/a/projet/projets?lang=fr');
    await page.setViewportSize({ width: 390, height: 844 });
    const statuses = page.getByRole('navigation', { name: 'Filtres des projets' });
    const picker = statuses.getByRole('combobox');
    await expect(statuses.getByRole('button')).toHaveCount(0);
    await expect(picker.locator('option')).toHaveCount(6);
    await picker.selectOption('closed');
    await expect(picker).toHaveValue('closed');
    await expect(page.getByText('Escalier métal')).toBeVisible();
    await expect(page.getByText('Cuisine villa Anfa')).toHaveCount(0);
    await page.setViewportSize({ width: 1280, height: 800 });
    await expect(picker).toHaveCount(0);
    await expect(statuses.getByRole('button', { name: 'Clôturé', pressed: true })).toBeVisible();
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(picker).toHaveValue('closed');
  });

  test('explains read access before a salesperson can start creating a project', async ({ page }) => {
    const seen = await projets(page, { role: 'ventes' });
    for (const query of ['', '?g=status', '?new=1']) {
      await page.goto('/a/projet/projets' + query);
      await expect(page.getByText(/Vous pouvez consulter les projets/)).toBeVisible();
      await expect(page.getByRole('link', { name: 'Nouveau', exact: true })).toHaveCount(0);
      await expect(page.getByRole('dialog')).toHaveCount(0);
    }
    expect(ops(seen, 'projects.create')).toHaveLength(0);
  });

  test('the tile opens the project cards; a card opens its board', async ({ page }) => {
    await projets(page);
    await page.goto('/');
    await page.getByRole('link', { name: 'Projet', exact: true }).click();
    await expect(page).toHaveURL(/\/a\/projet\/projets$/);
    await expect(page.getByText('Cuisine villa Anfa')).toBeVisible();
    await settle(page);
    if (isDesktop()) await expect(page).toHaveScreenshot('projets-kanban.png');
    await page.getByText('Cuisine villa Anfa').click();
    await expect(page).toHaveURL(new RegExp(`/a/projet/taches-projet\\?p=${projId(1)}$`));
    await expect(page.getByRole('region', { name: 'À faire' }).getByRole('link', { name: 'Montage caissons' })).toBeVisible();
  });

  test('Nouveau opens "Créer un projet"; the new project opens on its board', async ({ page }) => {
    const seen = await projets(page);
    await page.goto('/a/projet/projets');
    await page.getByRole('link', { name: 'Nouveau' }).click();
    const dialog = page.getByRole('dialog', { name: 'Créer un projet' });
    await dialog.getByLabel('Nom').fill('Bibliothèque salon');
    await dialog.getByRole('button', { name: 'Créer un projet' }).click();
    await expect(page).toHaveURL(/\/a\/projet\/taches-projet\?p=/);
    await expect(page.getByRole('region', { name: 'En cours' })).toBeVisible();
    const sent = ops(seen, 'projects.create')[0]!.body as { name: string; clientEventId: string };
    expect(sent.name).toBe('Bibliothèque salon');
    expect(sent.clientEventId).toMatch(/^[0-9a-f-]{36}$/);
  });
});

test.describe('PR-T05 board of one project', () => {
  test('drag between stages: tasks.set_stage, then the columns read again; quick create', async ({ page }) => {
    const seen = await projets(page);
    await page.goto(`/a/projet/taches-projet?p=${projId(1)}`);
    const todo = page.getByRole('region', { name: 'À faire' });
    const doing = page.getByRole('region', { name: 'En cours' });
    await expect(todo.getByRole('link', { name: 'Montage caissons' })).toBeVisible();
    await expect(doing.getByRole('link', { name: 'Découpe des panneaux' })).toBeVisible();
    if (isDesktop()) {
      await settle(page);
      await expect(page).toHaveScreenshot('board.png');
    }
    const [drop] = await Promise.all([
      waitForBoardOp(page, 'tasks.set_stage'),
      waitForBoardOp(page, 'tasks.list', stageId(1)),
      waitForBoardOp(page, 'tasks.list', stageId(2)),
      dragCardAfter(page, todo.getByRole('article', { name: 'Montage caissons' }), doing.getByRole('article', { name: 'Découpe des panneaux' }), taskId(2)),
    ]);
    expect(drop.request().postDataJSON()).toEqual({ taskId: taskId(3), stageId: stageId(2), afterTaskId: taskId(2) });
    await expect(page.locator('.o-dragboard')).not.toHaveAttribute('aria-busy', 'true');
    await expect(todo.getByRole('link')).toHaveText(['Pose plan de travail', 'Percer les charnières']);
    await expect(doing.getByRole('link')).toHaveText(['Découpe des panneaux', 'Montage caissons']);
    // quick create in a column
    await page.getByRole('button', { name: 'Créer une tâche dans À faire' }).click();
    await page.getByPlaceholder('par ex. Découper les panneaux').fill('Vernir les portes');
    await page.getByRole('button', { name: 'Ajouter', exact: true }).click();
    await expect(todo.getByRole('link', { name: 'Vernir les portes' })).toBeVisible();
    expect(ops(seen, 'tasks.create')[0]!.body).toMatchObject({ projectId: projId(1), stageId: stageId(1), title: 'Vernir les portes' });
  });

  test('a refused drag puts the card back and says why', async ({ page }) => {
    await projets(page, { first: [failure(tasksSetStage, 409, 'project_closed')] });
    await page.goto(`/a/projet/taches-projet?p=${projId(1)}`);
    const todo = page.getByRole('region', { name: 'À faire' });
    const doing = page.getByRole('region', { name: 'En cours' });
    await expect(todo.getByRole('link', { name: 'Pose plan de travail' })).toBeVisible();
    await dragCardAfter(page, todo.getByRole('article', { name: 'Pose plan de travail' }), doing.getByRole('article', { name: 'Découpe des panneaux' }), taskId(2));
    await expect(page.getByRole('alert').filter({ hasText: 'Ce projet est clôturé ou annulé' })).toBeVisible();
    await expect(todo.getByRole('link', { name: 'Pose plan de travail' })).toBeVisible();
    await expect(doing.getByRole('link', { name: 'Pose plan de travail' })).toHaveCount(0);
  });
});

test.describe('Feuilles de temps and the close', () => {
  test('refusing a close with draft hours links to À valider', async ({ page }) => {
    await projets(page);
    await page.goto(`/a/projet/projets/${projId(1)}`);
    await page.getByRole('button', { name: 'Clôturer' }).click();
    const dialog = page.getByRole('dialog', { name: 'Clôturer le projet' });
    await dialog.getByRole('button', { name: 'Clôturer' }).click();
    await expect(dialog.getByText(/des heures attendent encore d'être validées/)).toBeVisible();
    await dialog.getByRole('link', { name: 'Voir les heures à valider' }).click();
    await expect(page).toHaveURL(/\/a\/projet\/a-valider\?f=draft&q=project/);
    await expect(page.getByRole('row', { name: /Hamid Tazi/ }).getByText('Coût horaire non renseigné')).toBeVisible();
    await settle(page);
    const review = page.getByRole('row', { name: /Hamid Tazi/ }).getByRole('button', { name: 'Examiner' });
    await expect(review).toBeVisible();
    expect(await review.evaluate(button => {
      const cell = button.closest('td')!.getBoundingClientRect();
      const action = button.getBoundingClientRect();
      return action.left >= cell.left - 1 && action.right <= cell.right + 1;
    })).toBe(true);
    if (isDesktop()) await expect(page).toHaveScreenshot('a-valider.png');
  });

  test('log 1:30 on a task, validate all drafts, then close the project', async ({ page }) => {
    // Three page loads plus logging, validation and closure share this budget on the Windows runner.
    test.setTimeout(60_000);
    const seen = await projets(page);
    await page.goto(`/a/projet/taches/${taskId(3)}`);
    await page.getByRole('tab', { name: 'Feuilles de temps' }).click();
    const form = page.getByRole('form', { name: 'Ajouter une ligne' });
    await form.getByLabel('Heures passées').fill('1:30');
    await form.getByLabel('Description').fill('Assemblage');
    await form.getByRole('button', { name: 'Ajouter une ligne' }).click();
    await expect(page.getByRole('tabpanel').getByText('Assemblage')).toBeVisible();
    expect(ops(seen, 'timesheets.log')[0]!.body).toMatchObject({ minutes: 90, taskId: taskId(3), workDate: today() });
    // every draft validated at once
    await page.goto('/a/projet/a-valider');
    await page.getByRole('checkbox', { name: 'Tout sélectionner sur la page' }).check();
    await page.getByRole('button', { name: 'Valider' }).click();
    await page.getByRole('dialog', { name: 'Valider les feuilles de temps' }).getByRole('button', { name: 'Valider' }).click();
    await expect(page.getByText('4 lignes validées')).toBeVisible();
    // the close passes now
    await page.goto(`/a/projet/projets/${projId(1)}`);
    await page.getByRole('button', { name: 'Clôturer' }).click();
    await page.getByRole('dialog', { name: 'Clôturer le projet' }).getByRole('button', { name: 'Clôturer' }).click();
    await expect(page.getByText('Projet clôturé : lecture seule.')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Rouvrir' })).toBeVisible();
  });
});

test.describe('roles', () => {
  test('owner: Bilan; admin: no Bilan tab and no projects.sheet request; ventes: no Journal', async ({ page }) => {
    let seen = await projets(page);
    await page.goto(`/a/projet/projets/${projId(1)}`);
    await page.getByRole('tab', { name: 'Bilan' }).click();
    await expect(page.getByRole('table', { name: 'Bilan' }).getByRole('row', { name: /Coût total/ })).toBeVisible();
    await settle(page);
    if (isDesktop()) await expect(page).toHaveScreenshot('bilan.png');
    expect(ops(seen, 'projects.sheet')).toHaveLength(1);

    await page.unrouteAll({ behavior: 'ignoreErrors' });
    seen = await projets(page, { role: 'admin' });
    await page.goto(`/a/projet/projets/${projId(1)}`);
    await expect(page.getByRole('tab', { name: 'Journal' })).toBeVisible();
    await expect(page.getByRole('tab', { name: 'Bilan' })).toHaveCount(0);
    await settle(page);
    expect(ops(seen, 'projects.sheet')).toHaveLength(0);

    await page.unrouteAll({ behavior: 'ignoreErrors' });
    seen = await projets(page, { role: 'ventes' });
    await page.goto(`/a/projet/projets/${projId(1)}`);
    await expect(page.getByRole('tab', { name: 'Description' })).toBeVisible();
    await expect(page.getByRole('tab', { name: 'Journal' })).toHaveCount(0);
    await settle(page);
    expect(ops(seen, 'projects.journal')).toHaveLength(0);
    expect(ops(seen, 'projects.sheet')).toHaveLength(0);
  });
});
