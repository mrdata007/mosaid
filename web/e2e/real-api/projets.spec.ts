// W8 Projets against the REAL API (api/src on PGlite, every migration incl. 0066): the owner creates a project
// (PR-11 dialog), adds two tasks on its board, drags one across stages (tasks.set_stage, the columns read again)
// and a drag that fails (network cut once) goes back, accepts the project, logs three lines on a task (h:mm),
// validates two in "À valider", reads the Bilan = projects.sheet to the centime, is refused the close while one
// draft waits (decision 13) and closes once it is validated. Role run: admin and production see no Bilan and
// send no projects.sheet; production and ventes have no Journal and send no projects.journal.
import { readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type Browser, type Locator, type Page } from '@playwright/test';

const PIN = '482913';
type Codes = { owner: string; admin: string; production: string; ventes: string };
const codes = () => (JSON.parse(readFileSync(join(tmpdir(), 'mosaid-real-api-e2e.json'), 'utf8')) as { projetCodes: Codes }).projetCodes;
// formatMoney of src/i18n/format.ts (that module loads the i18n JSON, which Node cannot import here)
const n2 = new Intl.NumberFormat('fr-MA', { minimumFractionDigits: 2, maximumFractionDigits: 2, useGrouping: true });
const money = (c: number) => `${n2.formatToParts(c / 100).map((p) => (p.type === 'group' ? ' ' : p.type === 'decimal' ? ',' : p.type === 'minusSign' ? '-' : p.value)).join('')} DH`;
const flat = (s: string | null) => (s ?? '').replace(/\s/g, '');

async function signIn(browser: Browser, code: string): Promise<Page> {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 631 }, deviceScaleFactor: 1.5 });
  const page = await ctx.newPage();
  await page.goto(`/enrol#c=${code}`);
  await page.getByLabel(/^Code PIN/).fill(PIN);
  await page.getByLabel(/encore une fois/).fill(PIN);
  await page.getByRole('button', { name: 'Enregistrer le code PIN' }).click();
  await expect(page.locator('#app')).toHaveAttribute('data-permissions', /^[1-9][0-9]*$/);
  return page;
}

function op<T = unknown>(page: Page, name: string, input: object): Promise<{ status: number; data: T; code?: string }> {
  return page.evaluate(
    async ([n, body]) => {
      const r = await fetch(`/v1/op/${n}`, { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json', 'X-Mosaid-Web': '1' }, body: JSON.stringify(body) });
      const j = (await r.json()) as { data?: unknown; code?: string };
      return { status: r.status, data: j.data as never, code: j.code };
    },
    [name, input] as const,
  );
}

async function drag(page: Page, card: Locator, target: Locator) {
  await card.scrollIntoViewIfNeeded();
  const from = (await card.boundingBox())!;
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(from.x + from.width / 2 + 10, from.y + from.height / 2 + 10, { steps: 5 });
  await expect(page.locator('.o-dragboard__overlay')).toBeVisible();
  await target.scrollIntoViewIfNeeded();
  const to = (await target.boundingBox())!;
  const viewport = page.viewportSize()!;
  const middle = (a: number, size: number, limit: number) => (Math.max(0, a) + Math.min(limit, a + size)) / 2;
  await page.mouse.move(middle(to.x, to.width, viewport.width), middle(to.y, to.height, viewport.height), { steps: 15 });
  await expect(target).toHaveAttribute('data-over', 'true');
  await page.mouse.up();
}

type Sheet = { actual: { materialsCentimes: number; labourCentimes: number; otherCentimes: number; totalCostCentimes: number; timesheetLabourCentimes: number; grossMarginCentimes: number | null } };

test('real API Projets: create -> board, drag (a failed drag goes back) -> accept -> 3 lines -> validate -> Bilan = sheet -> close refused with a draft, passes after; roles', async ({ browser }) => {
  test.setTimeout(240_000);
  const c = codes();
  const owner = await signIn(browser, c.owner);

  // 1. create a project (PR-11): it opens on its board with the three default stages
  await owner.goto('/a/projet/projets');
  await owner.getByRole('link', { name: 'Nouveau' }).click();
  const dialog = owner.getByRole('dialog', { name: 'Créer un projet' });
  await dialog.getByLabel('Nom').fill('Chantier E2E');
  await dialog.getByRole('button', { name: 'Créer un projet' }).click();
  await expect(owner).toHaveURL(/\/a\/projet\/taches-projet\?p=/);
  const projectId = new URL(owner.url()).searchParams.get('p')!;
  const todo = owner.getByRole('region', { name: 'À faire' });
  const doing = owner.getByRole('region', { name: 'En cours' });
  const done = owner.getByRole('region', { name: 'Terminé' });
  await expect(doing).toBeVisible();

  // 2. two tasks by quick create in "À faire"
  for (const title of ['Découpe E2E', 'Pose E2E']) {
    await owner.getByRole('button', { name: 'Créer une tâche dans À faire' }).click();
    await owner.getByPlaceholder('par ex. Découper les panneaux').fill(title);
    await owner.getByRole('button', { name: 'Ajouter', exact: true }).click();
    await expect(todo.getByRole('link', { name: title })).toBeVisible();
    await owner.getByRole('button', { name: 'Annuler' }).click();
  }

  // 3. drag "Découpe" into "En cours": the server places it, the columns are read again
  await drag(owner, todo.getByRole('article', { name: 'Découpe E2E' }), doing);
  await expect(doing.getByRole('link', { name: 'Découpe E2E' })).toBeVisible();
  await expect(todo.getByRole('link', { name: 'Découpe E2E' })).toHaveCount(0);
  const tasks = await op<{ rows: { id: string; title: string; stageName: string; position: number }[] }>(owner, 'tasks.list', { projectId });
  expect(tasks.data.rows.find((t) => t.title === 'Découpe E2E')).toMatchObject({ stageName: 'En cours', position: 1 });
  const taskId = tasks.data.rows.find((t) => t.title === 'Découpe E2E')!.id;

  // 4. a drag whose request fails (network cut once): the card goes back and the page says why
  await owner.route('**/v1/op/tasks.set_stage', (r) => r.abort('internetdisconnected'), { times: 1 });
  await Promise.all([
    owner.waitForEvent('requestfailed', (request) => request.method() === 'POST' && new URL(request.url()).pathname === '/v1/op/tasks.set_stage'),
    drag(owner, todo.getByRole('article', { name: 'Pose E2E' }), done),
  ]);
  await expect(owner.getByRole('alert').filter({ hasText: 'Pas de connexion' })).toBeVisible();
  await expect(todo.getByRole('link', { name: 'Pose E2E' })).toBeVisible();
  await expect(done.getByRole('link', { name: 'Pose E2E' })).toHaveCount(0);

  // 5. accept: TTC price + VAT
  await owner.goto(`/a/projet/projets/${projectId}`);
  await owner.getByRole('button', { name: 'Accepter' }).click();
  const accept = owner.getByRole('dialog', { name: 'Accepter le projet' });
  await accept.getByLabel('Prix de vente TTC').fill('1200,00');
  await accept.getByLabel('Dont TVA').fill('200,00');
  await accept.getByRole('button', { name: 'Accepter' }).click();
  await expect(owner.getByRole('button', { name: 'Clôturer' })).toBeVisible();

  // 6. three lines on the task (h:mm -> minutes), the owner's own employee
  await owner.goto(`/a/projet/taches/${taskId}`);
  await owner.getByRole('tab', { name: 'Feuilles de temps' }).click();
  const form = owner.getByRole('form', { name: 'Ajouter une ligne' });
  for (const [h, note] of [['1:00', 'Traçage'], ['2:30', 'Sciage'], ['0:45', 'Rangement']] as const) {
    await form.getByLabel('Heures passées').fill(h);
    await form.getByLabel('Description').fill(note);
    await form.getByRole('button', { name: 'Ajouter une ligne' }).click();
    await expect(owner.getByRole('tabpanel').getByText(note)).toBeVisible();
  }
  const lines = await op<{ rows: { id: string; note: string; minutes: number; status: string }[]; totals: { minutes: number } }>(owner, 'timesheets.list', { projectId });
  expect(lines.data.totals.minutes).toBe(60 + 150 + 45);

  // 7. validate two of them in "À valider"
  await owner.goto('/a/projet/a-valider');
  for (const note of ['Traçage', 'Sciage']) await owner.getByRole('row', { name: new RegExp(note) }).getByRole('checkbox').check();
  await owner.getByRole('button', { name: 'Valider' }).click();
  await owner.getByRole('dialog', { name: 'Valider les feuilles de temps' }).getByRole('button', { name: 'Valider' }).click();
  await expect(owner.getByText('2 lignes validées')).toBeVisible();

  // 8. the Bilan = projects.sheet to the centime
  await owner.goto(`/a/projet/projets/${projectId}`);
  await owner.getByRole('tab', { name: 'Bilan' }).click();
  const table = owner.getByRole('table', { name: 'Bilan' });
  await expect(table).toBeVisible();
  const sheet = (await op<Sheet>(owner, 'projects.sheet', { projectId })).data;
  expect(sheet.actual.timesheetLabourCentimes).toBe(Math.round((210 * 6000) / 60));
  expect(flat(await table.getByRole('row', { name: /Main-d'œuvre/ }).textContent())).toContain(flat(money(sheet.actual.labourCentimes)));
  expect(flat(await table.getByRole('row', { name: /Coût total/ }).textContent())).toContain(flat(money(sheet.actual.totalCostCentimes)));
  expect(flat(await table.getByRole('row', { name: /Matières/ }).textContent())).toContain(flat(money(sheet.actual.materialsCentimes)));
  if (sheet.actual.grossMarginCentimes !== null) expect(flat(await owner.locator('[data-row="margin"]').textContent())).toContain(flat(money(sheet.actual.grossMarginCentimes)));

  // 9. the close is refused while one draft waits, with the way to "À valider"
  await owner.getByRole('button', { name: 'Clôturer' }).click();
  const close = owner.getByRole('dialog', { name: 'Clôturer le projet' });
  await close.getByRole('button', { name: 'Clôturer' }).click();
  await expect(close.getByText(/des heures attendent encore d'être validées/)).toBeVisible();
  await close.getByRole('button', { name: 'Annuler' }).click();
  const draft = lines.data.rows.find((l) => l.note === 'Rangement')!;
  expect((await op(owner, 'timesheets.validate', { lineIds: [draft.id] })).status).toBe(200);
  await owner.reload();
  await owner.getByRole('button', { name: 'Clôturer' }).click();
  await owner.getByRole('dialog', { name: 'Clôturer le projet' }).getByRole('button', { name: 'Clôturer' }).click();
  await expect(owner.getByText('Projet clôturé : lecture seule.')).toBeVisible();

  // 10. roles: admin and production never ask for the sheet; ventes never asks for the journal
  for (const role of ['admin', 'production', 'ventes'] as const) {
    const p = await signIn(browser, c[role]);
    const asked: string[] = [];
    p.on('request', (r) => asked.push(new URL(r.url()).pathname));
    await p.goto(`/a/projet/projets/${projectId}`);
    await expect(p.getByRole('heading', { name: 'Chantier E2E' })).toBeVisible();
    await expect(p.getByRole('tab', { name: 'Description' })).toBeVisible();
    await p.waitForLoadState('networkidle');
    await expect(p.getByRole('tab', { name: 'Bilan' })).toHaveCount(0);
    expect(asked).not.toContain('/v1/op/projects.sheet');
    // the Journal needs projects.manage: admin has it, production and ventes do not (no tab, no request)
    if (role === 'admin') await expect(p.getByRole('tab', { name: 'Journal' })).toBeVisible();
    else {
      await expect(p.getByRole('tab', { name: 'Journal' })).toHaveCount(0);
      expect(asked).not.toContain('/v1/op/projects.journal');
    }
    await p.context().close();
  }
});
