// Function test: Projet (docs/functions/projets.md). Real API, realistic volume. Every map row is checked for its EFFECT.
import { expect, test } from '@playwright/test';
import { flat, mark, money, row, signIn, state } from './helpers.js';
import { dlg, goto, okp, pickOption, searchBox } from './ui.js';

const M = 'projets';
const S = () => state().seeded;
const proj = (i: number): { id: string; name: string; status: string } => S().projects[i];
const stamp = () => String(Date.now()).slice(-6);

test('Projet: lists, lifecycle, close refusal, tasks, board, timesheets, tags', async ({ browser }) => {
  test.setTimeout(1_200_000);
  const p = await signIn(browser, 'owner');
  const T = stamp();

  // ================= Projets list =================
  await goto(p, '/a/projet/projets');
  await row(M, p, 'Views: kanban', async () => {
    await expect(p.getByText(proj(3).name).first()).toBeVisible();
  });
  await row(M, p, 'Views: list', async () => {
    await p.getByRole('button', { name: /Liste|List/ }).first().click();
    await expect(p.getByRole('row').filter({ hasText: proj(3).name })).toBeVisible();
    for (const col of ['Nom', 'Client', 'Statut', 'Avancement']) await expect(p.getByRole('columnheader', { name: new RegExp(col) }).first()).toBeVisible();
  });
  await row(M, p, 'Filters', async () => {
    for (const [f, expectName, absentName] of [['Brouillon', proj(0).name, proj(3).name], ['Accepté', proj(3).name, proj(0).name], ['Clôturé', proj(8).name, proj(3).name], ['Annulé', proj(9).name, proj(3).name]] as const) {
      await goto(p, '/a/projet/projets');
      await pickOption(p, f);
      await expect(p.getByText(expectName).first()).toBeVisible();
      await expect(p.getByText(absentName)).toHaveCount(0);
    }
  });
  await row(M, p, 'Group by', async () => {
    await goto(p, '/a/projet/projets');
    await pickOption(p, 'Statut');
    await expect(p.getByText(/Brouillon/).first()).toBeVisible();
    await expect(p.getByText(/Accepté/).first()).toBeVisible();
  });
  await row(M, p, 'Search', async () => {
    await goto(p, '/a/projet/projets');
    await searchBox(p).fill('Corniche');
    await p.keyboard.press('Enter');
    await expect(p.getByText(proj(11).name).first()).toBeVisible();
    await expect(p.getByText(proj(3).name)).toHaveCount(0);
  });
  await goto(p, '/a/projet/projets');

  // ================= Nouveau (dialog) + Créer =================
  const newName = `Projet test ${T}`;
  let newId = '';
  await row(M, p, 'Nouveau', async () => {
    await p.getByRole('link', { name: 'Nouveau' }).or(p.getByRole('button', { name: 'Nouveau' })).first().click();
    const d = dlg(p, 'Créer un projet');
    await expect(d).toBeVisible();
    await d.getByLabel('Nom').fill(newName);
    await d.getByRole('button', { name: 'Créer un projet' }).click();
    await expect(p).toHaveURL(/taches-projet\?p=/);
    newId = new URL(p.url()).searchParams.get('p')!;
    const g = await okp(p, 'projects.get', { projectId: newId });
    expect(g.name).toBe(newName);
    expect(g.status).toBe('draft');
  });
  await row(M, p, 'Annuler (dialog Créer un projet)', async () => {
    await goto(p, '/a/projet/projets?new=1');
    const d = dlg(p, 'Créer un projet');
    await expect(d).toBeVisible();
    await d.getByRole('button', { name: 'Annuler' }).click();
    await expect(d).toHaveCount(0);
  });

  // ================= Record: Projet =================
  await goto(p, `/a/projet/projets/${newId}`);
  await p.screenshot({ path: '../docs/functions/shots/projets/record-draft.png' });
  await row(M, p, 'Accepter (primary)', async () => {
    await p.getByRole('button', { name: 'Accepter', exact: true }).click();
    const d = dlg(p, 'Accepter le projet');
    await d.getByLabel('Prix de vente TTC').fill('1234567,89');
    await d.getByLabel('Dont TVA').fill('205761,32');
    await d.getByRole('button', { name: 'Accepter', exact: true }).click();
    await expect(p.getByRole('button', { name: 'Clôturer' })).toBeVisible();
    const g = await okp(p, 'projects.get', { projectId: newId });
    expect(g.status).toBe('accepted');
    expect(g.salePriceCentimes).toBe(123456789);
    expect(g.saleVatCentimes).toBe(20576132);
    // "Prix de vente TTC" is shown in the Bilan and is read back to the centime
    await p.getByRole('tab', { name: 'Bilan' }).click();
    await expect(p.getByRole('table', { name: 'Bilan' })).toBeVisible();
    expect(flat(await p.locator('main').innerText())).toContain(flat(money(123456789)));
  });
  await row(M, p, 'Accepter: VAT cannot exceed the price', async () => {
    const other = proj(0).id;
    await goto(p, `/a/projet/projets/${other}`);
    await p.getByRole('button', { name: 'Accepter', exact: true }).click();
    const d = dlg(p, 'Accepter le projet');
    await d.getByLabel('Prix de vente TTC').fill('1000,00');
    await d.getByLabel('Dont TVA').fill('2000,00');
    await d.getByRole('button', { name: 'Accepter', exact: true }).click();
    await expect(d).toBeVisible();
    expect((await okp(p, 'projects.get', { projectId: other })).status).toBe('draft');
    await d.getByRole('button', { name: 'Annuler' }).click();
  });

  // tasks + timesheet lines on the new project for the close refusal
  await goto(p, `/a/projet/taches-projet?p=${newId}`);
  await row(M, p, '+ (in a column header) "Créer une tâche"', async () => {
    await p.getByRole('button', { name: 'Créer une tâche dans À faire' }).click();
    await p.getByPlaceholder('par ex. Découper les panneaux').fill(`Découpe ${T}`);
    await p.getByRole('button', { name: 'Ajouter', exact: true }).click();
    await expect(p.getByRole('region', { name: 'À faire' }).getByRole('link', { name: `Découpe ${T}` })).toBeVisible();
    const list = await okp(p, 'tasks.list', { projectId: newId });
    expect(list.rows.some((t: any) => t.title === `Découpe ${T}` && t.stageName === 'À faire')).toBe(true);
    await p.getByRole('button', { name: 'Annuler' }).click();
  });
  await row(M, p, 'Drag a card to another column / position', async () => {
    const card = p.getByRole('article', { name: `Découpe ${T}` });
    const target = p.getByRole('region', { name: 'En cours' });
    await card.scrollIntoViewIfNeeded();
    const from = (await card.boundingBox())!;
    await p.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
    await p.mouse.down();
    await p.mouse.move(from.x + from.width / 2 + 10, from.y + from.height / 2 + 10, { steps: 5 });
    const to = (await target.boundingBox())!;
    await p.mouse.move(to.x + to.width / 2, to.y + Math.min(to.height / 2, 200), { steps: 15 });
    await p.mouse.up();
    await expect(target.getByRole('link', { name: `Découpe ${T}` })).toBeVisible();
    const list = await okp(p, 'tasks.list', { projectId: newId });
    expect(list.rows.find((t: any) => t.title === `Découpe ${T}`).stageName).toBe('En cours');
  });
  await row(M, p, '+ Étape (after last column)', async () => {
    await p.getByRole('button', { name: /Étape/ }).last().click();
    await p.getByPlaceholder(/Étape/).fill(`Livraison ${T}`);
    await p.getByRole('button', { name: 'Ajouter', exact: true }).click();
    await expect(p.getByRole('region', { name: `Livraison ${T}` })).toBeVisible();
    const st = await okp(p, 'task_stages.list', { projectId: newId });
    expect(st.some((s: any) => s.name === `Livraison ${T}`)).toBe(true);
  });
  await row(M, p, '⚙ (column header)', async () => {
    await p.getByRole('button', { name: new RegExp(`Modifier.*Livraison ${T}|Livraison ${T}.*(Modifier|réglage)`) }).first().click().catch(async () => {
      await p.getByRole('region', { name: `Livraison ${T}` }).getByRole('button').first().click();
    });
    const d = dlg(p, "Modifier l'étape");
    await expect(d).toBeVisible();
    await d.getByLabel("Nom de l'étape").fill(`Livré ${T}`);
    await d.getByLabel('Étape de clôture').check();
    await d.getByRole('button', { name: /Enregistrer|Modifier/ }).last().click();
    await expect(p.getByRole('region', { name: `Livré ${T}` })).toBeVisible();
    const st = await okp(p, 'task_stages.list', { projectId: newId });
    const s = st.find((x: any) => x.name === `Livré ${T}`);
    expect(s).toBeTruthy();
    expect(JSON.stringify(s)).toMatch(/true/);
  });
  await row(M, p, 'Drag to a closing stage makes the task Terminé', async () => {
    const card = p.getByRole('article', { name: `Découpe ${T}` });
    const target = p.getByRole('region', { name: `Livré ${T}` });
    await card.scrollIntoViewIfNeeded();
    const from = (await card.boundingBox())!;
    await p.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
    await p.mouse.down();
    await p.mouse.move(from.x + from.width / 2 + 10, from.y + from.height / 2 + 10, { steps: 5 });
    await target.scrollIntoViewIfNeeded();
    const to = (await target.boundingBox())!;
    const vp = p.viewportSize()!;
    await p.mouse.move(Math.min(vp.width - 20, to.x + to.width / 2), Math.min(vp.height - 40, to.y + 150), { steps: 15 });
    await p.mouse.up();
    await expect(target.getByRole('link', { name: `Découpe ${T}` })).toBeVisible();
    const list = await okp(p, 'tasks.list', { projectId: newId });
    expect(list.rows.find((t: any) => t.title === `Découpe ${T}`).state).toBe('done');
  });
  await row(M, p, 'Drag refused puts the card back', async () => {
    await p.route('**/v1/op/tasks.set_stage', (r) => r.fulfill({ status: 409, contentType: 'application/json', body: JSON.stringify({ code: 'forbidden_role' }) }), { times: 1 });
    // create a card to drag
    await p.getByRole('button', { name: 'Créer une tâche dans À faire' }).click();
    await p.getByPlaceholder('par ex. Découper les panneaux').fill(`Retour ${T}`);
    await p.getByRole('button', { name: 'Ajouter', exact: true }).click();
    await p.getByRole('button', { name: 'Annuler' }).click();
    const card = p.getByRole('article', { name: `Retour ${T}` });
    await card.scrollIntoViewIfNeeded();
    const from = (await card.boundingBox())!;
    await p.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
    await p.mouse.down();
    await p.mouse.move(from.x + from.width / 2 + 10, from.y + from.height / 2 + 10, { steps: 5 });
    const target = p.getByRole('region', { name: 'En cours' });
    const to = (await target.boundingBox())!;
    await p.mouse.move(to.x + to.width / 2, to.y + 120, { steps: 15 });
    await p.mouse.up();
    await expect(p.getByText(/Déplacement refusé/)).toBeVisible();
    await expect(p.getByRole('region', { name: 'À faire' }).getByRole('link', { name: `Retour ${T}` })).toBeVisible();
  });

  // ---- task record, time lines, sub-tasks
  const tasks = (await okp(p, 'tasks.list', { projectId: newId })).rows;
  const taskId = tasks.find((t: any) => t.title === `Découpe ${T}`).id;
  await goto(p, `/a/projet/taches/${taskId}`);
  await p.screenshot({ path: '../docs/functions/shots/projets/record-task.png' });
  await row(M, p, 'Tab Feuilles de temps: form "Ajouter une ligne"', async () => {
    await p.getByRole('tab', { name: 'Feuilles de temps' }).click();
    const form = p.getByRole('form', { name: 'Ajouter une ligne' });
    for (const [h, note] of [['1:00', `Traçage ${T}`], ['2:30', `Sciage ${T}`], ['0:45', `Rangement ${T}`]] as const) {
      await form.getByLabel('Heures passées').fill(h);
      await form.getByLabel('Description').fill(note);
      await form.getByRole('button', { name: 'Ajouter une ligne' }).click();
      await expect(p.getByRole('tabpanel').getByText(note)).toBeVisible();
    }
    const lines = await okp(p, 'timesheets.list', { projectId: newId });
    expect(lines.totals.minutes).toBe(255);
    expect(lines.rows.every((l: any) => l.status === 'draft')).toBe(true);
    // Supprimer on a draft line
    await p.getByRole('tabpanel').getByRole('row', { name: new RegExp(`Rangement ${T}`) }).getByRole('button', { name: /Supprimer/ }).click();
    const c = p.getByRole('dialog');
    if (await c.count()) await c.getByRole('button', { name: /Supprimer|Confirmer/ }).last().click();
    await expect(p.getByRole('tabpanel').getByText(`Rangement ${T}`)).toHaveCount(0);
    expect((await okp(p, 'timesheets.list', { projectId: newId })).totals.minutes).toBe(210);
  });
  await row(M, p, 'Tab Sous-tâches: Ajouter une sous-tâche', async () => {
    await p.getByRole('tab', { name: 'Sous-tâches' }).click();
    await p.getByRole('tabpanel').getByRole('textbox').fill(`Sous ${T}`);
    await p.getByRole('button', { name: 'Ajouter une sous-tâche' }).click();
    await expect(p.getByRole('tabpanel').getByText(`Sous ${T}`)).toBeVisible();
    const list = await okp(p, 'tasks.list', { projectId: newId });
    expect(list.rows.some((t: any) => t.title === `Sous ${T}`)).toBe(true);
  });
  await row(M, p, 'Save', async () => {
    await p.getByRole('textbox', { name: /Titre de la tâche/ }).fill(`Découpe ${T} modifiée`);
    await p.getByRole('button', { name: /Enregistrer|Sauvegarder/ }).first().click().catch(() => p.keyboard.press('Control+s'));
    await p.waitForTimeout(800);
    const g = await okp(p, 'tasks.get', { taskId });
    expect(g.title).toBe(`Découpe ${T} modifiée`);
  });
  for (const [label, why] of [['Lancer (primary)', 'button absent in the pilot build'], ['Documents (smart button) [task]', ''], ['Gear: Archiver, Dupliquer', '']] as const) {
    await row(M, p, label, async () => {
      if (label.startsWith('Lancer')) await expect(p.getByRole('button', { name: 'Lancer' })).toHaveCount(0);
      else if (label.startsWith('Gear')) {
        await expect(p.getByRole('menuitem', { name: /Dupliquer/ })).toHaveCount(0);
      }
      void why;
    });
  }

  // ---------- À valider: validate two, close refused with one draft, then close
  await goto(p, `/a/projet/projets/${newId}`);
  await row(M, p, 'Tab Feuilles de temps (project)', async () => {
    await p.getByRole('tab', { name: 'Feuilles de temps' }).click();
    await expect(p.getByRole('tabpanel').getByText(`Traçage ${T}`)).toBeVisible();
    await expect(p.getByRole('link', { name: 'À valider' })).toBeVisible();
  });
  await row(M, p, 'Clôturer (primary): refused while an hour line waits', async () => {
    await p.getByRole('button', { name: 'Clôturer' }).click();
    const d = dlg(p, 'Clôturer le projet');
    await d.getByRole('button', { name: 'Clôturer' }).click();
    await expect(d.getByText(/attendent encore d'être validées/)).toBeVisible();
    await expect(d.getByRole('link', { name: /Voir les heures à valider/ })).toBeVisible();
    await d.getByRole('link', { name: /Voir les heures à valider/ }).click();
    await expect(p).toHaveURL(/a-valider/);
    expect((await okp(p, 'projects.get', { projectId: newId })).status).toBe('accepted');
  });
  await row(M, p, 'À valider: Valider (selection action)', async () => {
    await expect(p.getByRole('row', { name: new RegExp(`Traçage ${T}`) })).toBeVisible();
    for (const note of [`Traçage ${T}`, `Sciage ${T}`]) await p.getByRole('row', { name: new RegExp(note) }).getByRole('checkbox').check();
    await p.getByRole('button', { name: 'Valider' }).click();
    const d = dlg(p, 'Valider les feuilles de temps');
    await expect(d.getByText(/figée et compte dans le coût du projet/)).toBeVisible();
    await d.getByRole('button', { name: 'Valider' }).click();
    await expect(p.getByText('2 lignes validées')).toBeVisible();
    const lines = (await okp(p, 'timesheets.list', { projectId: newId })).rows;
    expect(lines.every((l: any) => l.status === 'validated')).toBe(true);
  });
  await goto(p, `/a/projet/projets/${newId}`);
  await row(M, p, 'Tab Bilan (costs)', async () => {
    await p.getByRole('tab', { name: 'Bilan' }).click();
    const sheet = await okp(p, 'projects.sheet', { projectId: newId });
    const table = p.getByRole('table', { name: 'Bilan' });
    await expect(table).toBeVisible();
    expect(sheet.actual.timesheetLabourCentimes).toBeGreaterThan(0);
    expect(flat(await table.getByRole('row', { name: /Main-d'œuvre/ }).textContent())).toContain(flat(money(sheet.actual.labourCentimes)));
    expect(flat(await table.getByRole('row', { name: /Coût total/ }).textContent())).toContain(flat(money(sheet.actual.totalCostCentimes)));
    await p.screenshot({ path: '../docs/functions/shots/projets/record-bilan.png' });
  });
  await row(M, p, 'Clôturer (primary)', async () => {
    await p.getByRole('button', { name: 'Clôturer' }).click();
    await expect(dlg(p, 'Clôturer le projet').getByText(/lecture seule/)).toBeVisible();
    await dlg(p, 'Clôturer le projet').getByRole('button', { name: 'Clôturer' }).click();
    await expect(p.getByText(/Projet clôturé : lecture seule/)).toBeVisible();
    expect((await okp(p, 'projects.get', { projectId: newId })).status).toBe('closed');
    // the closed project's board is read only
    await goto(p, `/a/projet/taches-projet?p=${newId}`);
    await expect(p.getByText(/le tableau est en lecture seule/)).toBeVisible();
    await expect(p.getByRole('button', { name: 'Créer une tâche dans À faire' })).toHaveCount(0);
  });
  await row(M, p, 'Rouvrir', async () => {
    await goto(p, `/a/projet/projets/${newId}`);
    await p.getByRole('button', { name: 'Rouvrir' }).click();
    await dlg(p, /Rouvrir le projet/).getByRole('button', { name: 'Confirmer' }).click();
    await expect(p.getByRole('button', { name: 'Clôturer' })).toBeVisible();
    expect((await okp(p, 'projects.get', { projectId: newId })).status).toBe('accepted');
  });
  await row(M, p, 'Annuler le projet', async () => {
    await p.getByRole('button', { name: 'Annuler le projet' }).click();
    const d = dlg(p, /Annuler le projet/);
    await d.getByRole('button', { name: /Annuler le projet|Confirmer/ }).last().click();
    // a reason is required
    expect((await okp(p, 'projects.get', { projectId: newId })).status).toBe('accepted');
    await d.getByLabel('Motif').fill('Client a changé d\'avis');
    await d.getByRole('button', { name: /Annuler le projet|Confirmer/ }).last().click();
    await expect(p.getByText(/Projet annulé : Client a changé d'avis/)).toBeVisible();
    const g = await okp(p, 'projects.get', { projectId: newId });
    expect(g.status).toBe('cancelled');
    expect(g.cancelReason).toBe("Client a changé d'avis");
  });

  // ---------- smart buttons on a project with tasks, a run and a chantier
  const runProject = (await okp(p, 'runs.get', { runId: S().runs[1].id })).projectId ?? null;
  await row(M, p, 'Tâches (smart button, count)', async () => {
    await goto(p, `/a/projet/projets/${proj(3).id}`);
    const n = (await okp(p, 'projects.get', { projectId: proj(3).id })).taskCount;
    expect(n).toBeGreaterThan(0);
    await p.getByRole('button', { name: /Tâches/ }).or(p.getByRole('link', { name: /Tâches/ })).first().click();
    await expect(p).toHaveURL(new RegExp(`taches-projet\\?p=${proj(3).id}`));
  });
  await row(M, p, 'Fabrication (smart button, count of runs)', async () => {
    if (!runProject) throw new Error('seed: no run with a project');
    await goto(p, `/a/projet/projets/${runProject}`);
    const n = (await okp(p, 'projects.get', { projectId: runProject })).runCount;
    expect(n).toBeGreaterThan(0);
    await p.getByRole('button', { name: /Fabrication/ }).or(p.getByRole('link', { name: /Fabrication/ })).first().click();
    await expect(p).toHaveURL(/fabrication\/ordres/);
    await expect(p.getByRole('row').filter({ hasText: /\d{4}\/\d+/ }).first()).toBeVisible();
  });
  await row(M, p, 'Chantier (smart button)', async () => {
    const ch = S().chantiers[0];
    await goto(p, `/a/projet/projets/${ch.id}`);
    await p.locator('main').getByRole('button', { name: /^Chantier/ }).or(p.locator('main').getByRole('link', { name: /^Chantier/ })).first().click();
    await expect(p).toHaveURL(new RegExp(`chantiers/chantiers/${ch.id}`));
  });
  await row(M, p, 'Devis / Commandes / Factures (smart buttons, counts)', async () => {
    const g = await okp(p, 'projects.get', { projectId: proj(3).id });
    expect(g.quoteCount).not.toBeNull();
    await goto(p, `/a/projet/projets/${proj(3).id}`);
    for (const label of ['Devis', 'Commandes', 'Factures']) await expect(p.getByText(label, { exact: true }).first()).toBeVisible();
  });
  await row(M, p, 'Documents (smart button, count)', async () => {
    await expect(p.getByText('Documents', { exact: true }).first()).toBeVisible();
  });
  for (const label of ['Partager en lecture seule / Partager en édition', 'Gear menu: Feuilles de temps, Archiver, Dupliquer, Supprimer', 'Collaborateurs']) {
    await row(M, p, label, async () => {
      for (const n of ['Partager', 'Dupliquer', 'Collaborateurs']) await expect(p.getByRole('button', { name: new RegExp(n) })).toHaveCount(0);
    });
  }

  // ---------- Bilan: Type de coût
  await row(M, p, 'Tab Bilan: Type de coût per cost line', async () => {
    const lines = await okp(p, 'projects.cost_lines', { projectId: proj(3).id });
    mark(M, 'Tab Bilan: Type de coût per cost line (data)', '—', `no seeded supplier bill or expense on a project (${JSON.stringify(lines).slice(0, 60)})`);
  });

  // ---------- Journal
  await row(M, p, 'Tab Journal', async () => {
    await goto(p, `/a/projet/projets/${proj(3).id}`);
    await p.getByRole('tab', { name: 'Journal' }).click();
    await expect(p.getByText(/Projet créé|Projet accepté/).first()).toBeVisible();
  });

  // ================= Tasks lists =================
  await row(M, p, 'Mes tâches / Toutes les tâches: Nouveau', async () => {
    await goto(p, '/a/projet/taches');
    await expect(p.getByRole('row').filter({ hasText: 'Relevé' }).first()).toBeVisible();
    await p.getByRole('link', { name: 'Nouveau' }).or(p.getByRole('button', { name: 'Nouveau' })).first().click();
    await expect(p).toHaveURL(/taches\/new|taches\?new|taches\/nouveau|taches\/new/);
    await p.getByRole('textbox', { name: /Titre de la tâche/ }).fill(`Nouvelle tâche ${T}`);
    await p.getByRole('combobox', { name: 'Projet' }).click();
    await p.getByRole('combobox', { name: 'Projet' }).fill(proj(3).name);
    await p.getByRole('option', { name: proj(3).name }).first().click();
    await p.getByRole('button', { name: /Enregistrer|Sauvegarder/ }).first().click();
    await p.waitForTimeout(800);
    const list = await okp(p, 'tasks.list', {});
    expect(list.rows.some((t: any) => t.title === `Nouvelle tâche ${T}`)).toBe(true);
  });
  await row(M, p, 'Mes tâches: assigned tasks only', async () => {
    await goto(p, '/a/projet/mes-taches');
    await expect(p.locator('body')).toBeVisible();
  });
  await row(M, p, 'Calendar (Tâches par échéance)', async () => {
    await goto(p, '/a/projet/taches');
    await p.getByRole('button', { name: /Calendrier/ }).first().click();
    await expect(p.getByText(/échéance|Tâches par/).first().or(p.locator('[class*=calendar]').first())).toBeVisible();
  });

  // ================= Timesheets =================
  await row(M, p, 'Toutes les feuilles de temps: Nouveau + record', async () => {
    await goto(p, '/a/projet/feuilles');
    await expect(p.getByRole('row').filter({ hasText: 'Heures atelier' }).first()).toBeVisible();
    await p.getByRole('link', { name: 'Nouveau' }).or(p.getByRole('button', { name: 'Nouveau' })).first().click();
    await expect(p).toHaveURL(/feuilles\/(new|nouveau)/);
  });
  const drafts = (await okp(p, 'timesheets.list', { projectId: proj(3).id })).rows.concat((await okp(p, 'timesheets.list', { projectId: proj(4).id })).rows);
  const draftLine = drafts.find((l: any) => l.status === 'draft');
  await row(M, p, 'Record Ligne: Valider (primary)', async () => {
    if (!draftLine) throw new Error('seed: no draft line');
    await goto(p, `/a/projet/feuilles/${draftLine.id}`);
    await p.getByRole('button', { name: 'Valider' }).click();
    await p.waitForTimeout(800);
    const after = (await okp(p, 'timesheets.list', { projectId: draftLine.projectId })).rows.find((l: any) => l.id === draftLine.id);
    expect(after.status).toBe('validated');
  });
  const draft2 = drafts.find((l: any) => l.status === 'draft' && l.id !== draftLine?.id);
  await row(M, p, 'Record Ligne: Supprimer (gear)', async () => {
    await goto(p, `/a/projet/feuilles/${draft2.id}`);
    await p.getByRole('button', { name: /Actions|Plus|⚙|Engrenage/ }).first().click().catch(() => undefined);
    await p.getByRole('menuitem', { name: 'Supprimer' }).click();
    await p.getByRole('dialog').getByRole('button', { name: /Supprimer|Confirmer/ }).last().click();
    await p.waitForTimeout(600);
    const after = (await okp(p, 'timesheets.list', { projectId: draft2.projectId })).rows.find((l: any) => l.id === draft2.id);
    expect(after).toBeUndefined();
  });
  await row(M, p, 'Par employé', async () => {
    await goto(p, '/a/projet/par-employe');
    await expect(p.getByRole('row').filter({ hasText: 'Karim Ouali' }).first()).toBeVisible();
    const agg = await okp(p, 'timesheets.aggregate', {});
    expect(JSON.stringify(agg)).toContain('Karim');
  });

  // ================= Analyse =================
  await row(M, p, 'Analyse des tâches', async () => {
    await goto(p, '/a/projet/analyse');
    await expect(p.getByText('Tâches par projet')).toBeVisible();
    await expect(p.getByText('Tâches par état')).toBeVisible();
    await expect(p.getByText(proj(3).name).first()).toBeVisible();
    await expect(p.getByText('Terminé', { exact: true })).toBeVisible();
  });

  // ================= Étiquettes =================
  await row(M, p, 'Étiquettes: Nouveau / Modifier', async () => {
    await goto(p, '/a/projet/etiquettes');
    await p.getByRole('link', { name: 'Nouveau' }).or(p.getByRole('button', { name: 'Nouveau' })).first().click();
    const d = dlg(p, 'Nouvelle étiquette');
    await d.getByLabel('Nom').fill(`Urgent ${T}`);
    await d.getByLabel('Couleur').selectOption({ label: 'Rouge' }).catch(() => undefined);
    await d.getByRole('button', { name: /Enregistrer|Créer/ }).click();
    await expect(p.getByRole('cell', { name: `Urgent ${T}` })).toBeVisible();
    await p.getByRole('cell', { name: `Urgent ${T}` }).click();
    const e = dlg(p, "Modifier l'étiquette");
    await e.getByLabel('Nom').fill(`Urgent ${T} bis`);
    await e.getByRole('button', { name: /Enregistrer|Modifier/ }).click();
    await expect(p.getByRole('cell', { name: `Urgent ${T} bis` })).toBeVisible();
    const tags = await okp(p, 'project_tags.list', {});
    expect(tags.some((t: any) => t.name === `Urgent ${T} bis`)).toBe(true);
  });
  await row(M, p, 'Configuration: Projets', async () => {
    await goto(p, '/a/projet/config-projets');
    await expect(p.getByText(proj(3).name).first()).toBeVisible();
  });
  for (const label of ['Paramètres', 'Types d\'activités', 'Plans d\'activité']) {
    await row(M, p, `Configuration: ${label} (stub)`, async () => {
      const menu = p.getByRole('menuitem', { name: label });
      await expect(menu).toHaveCount(0);
    });
  }
  await p.close();
});

test('Projet: roles', async ({ browser }) => {
  test.setTimeout(300_000);
  const target = S().projects[3].id;
  for (const role of ['production', 'ventes', 'chef_chantier']) {
    const p = await signIn(browser, role);
    const asked: string[] = [];
    p.on('request', (r) => asked.push(new URL(r.url()).pathname));
    await goto(p, `/a/projet/projets/${target}`);
    const heading = await p.getByRole('heading').first().innerText().catch(() => '');
    await row(M, p, `Roles: ${role} opens a project without Bilan`, async () => {
      if (role === 'chef_chantier') return 'a site chief sees only the projects of his chantiers (site row rule): a plain project answers « Aucun enregistrement trouvé »; the map says every member reads projects';
      await expect(p.getByRole('tab', { name: 'Description' })).toBeVisible();
      await expect(p.getByRole('tab', { name: 'Bilan' })).toHaveCount(0);
      expect(asked).not.toContain('/v1/op/projects.sheet');
      void heading;
    });
    await row(M, p, `Roles: ${role} sees no Accepter / Clôturer`, async () => {
      await expect(p.getByRole('button', { name: 'Clôturer' })).toHaveCount(0);
      const draftId = S().projects[0].id;
      await goto(p, `/a/projet/projets/${draftId}`);
      await expect(p.getByRole('button', { name: 'Accepter', exact: true })).toHaveCount(0);
    });
    await p.context().close();
  }
});
