// crm.md — pipeline board, card form, activities, analysis, configuration.
import { test, type Page } from '@playwright/test';
import { roleContext } from './ui.js';
import { apiFor, expect, gearItems, module_, openMenu, ready, seed, Skip, watch } from './kit.js';

let page: Page | undefined;
const m = module_('crm', () => page);
const K = 'Ventes — Mes opportunités — Kanban board';
const R = 'Ventes — Mes opportunités — Record Opportunité';
const L = 'Configuration';

test('crm: every function', async ({ browser }) => {
  const ctx = await roleContext(browser, 'owner');
  page = await ctx.newPage();
  watch(page);
  const api = apiFor(ctx);
  const btn = (name: string) => page!.getByRole('button', { name, exact: true });
  const opp = (id: string) => api.op<any>('opportunities.get', { opportunityId: id });
  const list = async (filters: string[]) => (await api.op<any>('opportunities.list', { filters, groupBy: null, search: null, sort: null, page: 1, pageSize: 200 } as any).catch(async () => api.op<any>('opportunities.list', { filters }))) as any;
  const rows = async (filters: string[]) => { const r = await list(filters); return (r.rows ?? r.items ?? r) as any[]; };
  const stages = await api.op<any[]>('crm_stages.list', {});
  const goOpp = async (id: string) => { await page!.goto(`/a/crm/pipeline/${id}`); await ready(page!); };
  const open = async () => (await rows(['open'])).filter((r) => !r.archived);
  const openMine = async () => (await rows(['open', 'mine'])).filter((r) => !r.archived);

  await m.row(K, 'Drag a card to another column', async () => {
    await page!.goto('/a/crm/pipeline');
    await ready(page!);
    const o = (await openMine()).find((r) => r.stageId === stages[0].id)!;
    const card = page!.getByRole('link', { name: o.name }).first();
    await card.scrollIntoViewIfNeeded();
    const target = page!.locator('.o-crm-col__title').getByText(stages[1].name, { exact: true });
    await expect(target).toBeVisible();
    const cb = (await card.boundingBox())!;
    const tb = (await target.boundingBox())!;
    await page!.mouse.move(cb.x + 20, cb.y + 10);
    await page!.mouse.down();
    await page!.mouse.move(tb.x + 40, tb.y + 150, { steps: 12 });
    await page!.mouse.up();
    await ready(page!);
    expect((await opp(o.id)).stageId).toBe(stages[1].id);
  });

  await m.row(K, '+ on a column (Créer une opportunité dans {étape})', async () => {
    await page!.goto('/a/crm/pipeline');
    await ready(page!);
    await page!.getByRole('button', { name: new RegExp(`Créer une opportunité dans ${stages[0].name}`) }).click();
    const box = page!.getByRole('dialog').or(page!.locator('form').filter({ hasText: 'Ajouter' })).first();
    await box.getByLabel(/Opportunité/).fill('Test fonction — pergola');
    await box.getByLabel(/Montant estimé/).fill('12345,67');
    await box.getByRole('button', { name: 'Ajouter', exact: true }).click();
    await ready(page!);
    const created = (await rows(['open'])).find((r) => r.name === 'Test fonction — pergola');
    expect(created).toBeTruthy();
    expect(created.stageId).toBe(stages[0].id);
    expect(created.expectedRevenueCentimes).toBe(1234567);
  });

  await m.row(K, '⚙ on a column header (Paramètres de l\'étape)', async () => {
    await page!.goto('/a/crm/pipeline');
    await ready(page!);
    await page!.getByRole('button', { name: new RegExp(`Paramètres de l.étape ${stages[1].name}`) }).click();
    await expect(page!.getByRole('dialog')).toContainText(/Modifier l.étape/);
    await page!.keyboard.press('Escape');
  });

  await m.row(K, '+ Étape', async () => {
    await page!.goto('/a/crm/pipeline');
    await ready(page!);
    await btn('+ Étape').or(page!.getByRole('button', { name: /Étape/ }).first()).click();
    const dlg = page!.getByRole('dialog');
    await expect(dlg).toContainText(/Nouvelle étape/);
    await dlg.getByLabel(/Nom de l.étape/).fill('Négociation');
    await dlg.getByRole('button', { name: 'Enregistrer', exact: true }).click();
    await ready(page!);
    const st = await api.op<any[]>('crm_stages.list', {});
    expect(st.some((s) => s.name === 'Négociation')).toBe(true);
    await expect(page!.locator('.o-crm-col__title').getByText('Négociation', { exact: true })).toBeVisible();
  });

  await m.row(K, 'Card title', async () => {
    await page!.goto('/a/crm/pipeline');
    await ready(page!);
    const o = (await openMine())[1];
    await page!.getByRole('link', { name: o.name }).first().click();
    await ready(page!);
    await expect(page!).toHaveURL(new RegExp(`/a/crm/pipeline/${o.id}`));
  });

  await m.row(K, 'Nouveau (control panel)', async () => {
    await page!.goto('/a/crm/pipeline');
    await ready(page!);
    await page!.waitForTimeout(1500);
    await page!.getByRole('link', { name: 'Nouveau', exact: true }).click();
    await ready(page!);
    await expect(page!).toHaveURL(/\/a\/crm\/pipeline\/new/);
    await page!.getByLabel('Opportunité').fill('Test fonction — Nouveau');
    await btn('Enregistrer').click();
    await ready(page!);
    expect((await rows(['open'])).some((r) => r.name === 'Test fonction — Nouveau')).toBe(true);
  });

  // ---- record ----
  await m.row(R, 'Nouveau devis', async () => {
    const o = (await open()).find((r) => r.customerId)!;
    await goOpp(o.id);
    const before = (await opp(o.id)).quotes?.length ?? 0;
    await btn('Nouveau devis').click();
    await ready(page!);
    await expect(page!).toHaveURL(/\/a\/ventes\/devis\//);
    expect((await opp(o.id)).quotes.length).toBe(before + 1);
  });

  await m.row(R, 'Créer le client', async () => {
    const o = (await open()).find((r) => !r.customerId)!;
    await goOpp(o.id);
    await btn('Créer le client').click();
    const dlg = page!.getByRole('dialog');
    await expect(dlg).toContainText(/Créer le client/);
    await dlg.getByLabel(/Nom du client/).fill('Client issu du CRM');
    await dlg.getByRole('button', { name: /Créer et relier/ }).click();
    await ready(page!);
    const after = await opp(o.id);
    expect(after.customerId).toBeTruthy();
    expect(after.quotes?.length ?? 0).toBe(0);
  });

  await m.row(R, 'Calculer', async () => {
    const o = (await open())[5];
    await goOpp(o.id);
    await btn('Calculer').click();
    await ready(page!);
    await expect(page!).toHaveURL(/\/a\/calculateur\//);
  });

  let wonId = '';
  await m.row(R, 'Gagnée', async () => {
    const o = (await open())[6];
    await goOpp(o.id);
    await btn('Gagnée').click();
    await ready(page!);
    const a = await opp(o.id);
    expect(a.state).toBe('won');
    wonId = o.id;
    await expect(page!.getByText('Gagnée').first()).toBeVisible();
  });

  let lostId = '';
  await m.row(R, 'Perdue', async () => {
    const o = (await open())[7];
    await goOpp(o.id);
    await btn('Perdue').click();
    const dlg = page!.getByRole('dialog');
    await expect(dlg).toContainText(/Marquer comme perdue/);
    await dlg.getByRole('button', { name: /Marquer comme perdue/ }).click();
    await expect(dlg).toContainText(/Choisissez un motif/);
    await dlg.getByLabel(/Motif de la perte/).selectOption({ index: 1 });
    await dlg.getByLabel(/Note/).fill('Trop cher');
    await dlg.getByRole('button', { name: /Marquer comme perdue/ }).click();
    await ready(page!);
    const a = await opp(o.id);
    expect(a.state).toBe('lost');
    expect(a.lostReasonName).toBeTruthy();
    lostId = o.id;
    await expect(page!.getByText(/Perdue :/)).toBeVisible();
  });

  await m.row(R, 'Rouvrir', async () => {
    if (!wonId) throw new Skip('no won card (Gagnée failed)');
    await goOpp(wonId);
    await btn('Rouvrir').click();
    await ready(page!);
    expect((await opp(wonId)).state).toBe('open');
    if (lostId) {
      await goOpp(lostId);
      await btn('Rouvrir').click();
      await ready(page!);
      expect((await opp(lostId)).state).toBe('open');
    }
  });

  await m.row(R, 'Devis n (smart button)', async () => {
    const o = (await open()).find((r) => r.customerId)!;
    const full = await opp(o.id);
    if (!full.quotes?.length) {
      await api.op('opportunities.create_quote', { clientEventId: crypto.randomUUID(), opportunityId: o.id });
    }
    await goOpp(o.id);
    await page!.getByRole('button', { name: /^Devis\s*\d*/ }).or(page!.getByRole('link', { name: /^Devis\s*\d*/ })).first().click();
    await ready(page!);
    await expect(page!).toHaveURL(/\/a\/ventes\/devis\//);
  });

  await m.row(R, 'Archiver / Désarchiver (gear)', async () => {
    const o = (await open())[9];
    await goOpp(o.id);
    await openMenu(page!, 'Archiver');
    await ready(page!);
    expect((await opp(o.id)).archived).toBe(true);
    await openMenu(page!, 'Désarchiver');
    await ready(page!);
    expect((await opp(o.id)).archived).toBe(false);
  });

  await m.row(R, 'Enregistrer / Annuler les modifications', async () => {
    const o = (await open())[10];
    await goOpp(o.id);
    await page!.getByLabel('Montant estimé').fill('777777');
    await page!.getByLabel('E-mail').first().fill('pas-un-email');
    await btn('Enregistrer').click();
    await expect(page!.getByText(/Adresse e-mail invalide/)).toBeVisible();
    await page!.getByLabel('E-mail').first().fill('ok@exemple.ma');
    await btn('Enregistrer').click();
    await ready(page!);
    expect((await opp(o.id)).expectedRevenueCentimes).toBe(77777700);
    await page!.getByLabel('Montant estimé').fill('1');
    await btn('Annuler les modifications').click();
    await ready(page!);
    await expect(page!.getByLabel('Montant estimé')).not.toHaveValue('1');
  });

  // ---- other screens ----
  const screen = async (section: string, label: string, path: string, textRe: RegExp) =>
    m.row(section, label, async () => {
      await page!.goto(path);
      await ready(page!);
      await expect(page!.locator('main')).toContainText(textRe);
      await expect.poll(async () => page!.locator('table tbody tr, [data-kanban-card], article, [role=row]').count(), { timeout: 12000 }).toBeGreaterThan(0);
    });
  await screen('Ventes — Mes activités', 'Mes activités (list; row opens the card)', '/a/crm/mes-activites', /Opportunité/);
  await m.row('Ventes — Mes devis', 'Mes devis (opens Ventes › Devis, Mes devis)', async () => {
    await page!.goto('/a/crm/mes-devis');
    await ready(page!);
    await expect(page!).toHaveURL(/\/a\/ventes\/devis/);
  });
  await m.row('Ventes — Clients', 'Clients (opens Ventes › Clients)', async () => {
    await page!.goto('/a/crm/clients');
    await ready(page!);
    await expect(page!).toHaveURL(/\/a\/ventes\/clients/);
  });
  await m.row('Ventes — Équipes', 'Équipes (replica only)', async () => { throw new Skip('not in live: replica-only stub'); });
  await screen('Analyse — Prévisions', 'Prévisions', '/a/crm/prevision', /Opportunité|novembre|décembre|2026/);
  await screen('Analyse — Opportunités', 'Opportunités (grouped by Étape)', '/a/crm/analyse', /Opportunité/);

  // ---- configuration ----
  await m.row(L, 'Étapes — Nouveau / Modifier / ↑ ↓', async () => {
    await page!.goto('/a/crm/etapes');
    await ready(page!);
    await btn('Nouveau').first().click();
    let dlg = page!.getByRole('dialog');
    await dlg.getByLabel(/Nom de l.étape/).fill('À rappeler');
    await dlg.getByRole('button', { name: 'Enregistrer', exact: true }).click();
    await ready(page!);
    let st = await api.op<any[]>('crm_stages.list', {});
    expect(st.at(-1).name).toBe('À rappeler');
    await page!.getByRole('button', { name: /Monter À rappeler/ }).click();
    await ready(page!);
    const st2 = await api.op<any[]>('crm_stages.list', {});
    expect(st2.findIndex((s) => s.name === 'À rappeler')).toBe(st2.length - 2);
    await page!.getByRole('button', { name: /Descendre À rappeler/ }).click();
    await ready(page!);
    st = await api.op<any[]>('crm_stages.list', {});
    expect(st.at(-1).name).toBe('À rappeler');
    await page!.getByRole('link', { name: 'À rappeler' }).or(page!.getByText('À rappeler')).first().click();
    dlg = page!.getByRole('dialog');
    await expect(dlg).toContainText(/Modifier l.étape/);
    await dlg.getByLabel(/Étape gagnée/).check();
    await dlg.getByRole('button', { name: 'Enregistrer', exact: true }).click();
    await ready(page!);
    expect((await api.op<any[]>('crm_stages.list', {})).find((s) => s.name === 'À rappeler').isWon).toBe(true);
  });
  await m.row(L, 'Étiquettes — Nouveau / Modifier', async () => {
    await page!.goto('/a/crm/etiquettes');
    await ready(page!);
    await btn('Nouveau').first().click();
    const dlg = page!.getByRole('dialog');
    await dlg.getByLabel(/Nom de l.étiquette/).fill('VIP');
    await dlg.getByRole('button', { name: 'Enregistrer', exact: true }).click();
    await ready(page!);
    expect((await api.op<any[]>('crm_tags.list', {})).some((t) => t.name === 'VIP')).toBe(true);
    await btn('Nouveau').first().click();
    await dlg.getByLabel(/Nom de l.étiquette/).fill('vip');
    await dlg.getByRole('button', { name: 'Enregistrer', exact: true }).click();
    await expect(page!.getByText(/Ce nom existe déjà/)).toBeVisible();
  });
  await m.row(L, 'Motifs de la perte — Nouveau / Modifier', async () => {
    await page!.goto('/a/crm/motifs');
    await ready(page!);
    await btn('Nouveau').first().click();
    const dlg = page!.getByRole('dialog');
    await dlg.getByRole('textbox').first().fill('Hors zone');
    await dlg.getByRole('button', { name: 'Enregistrer', exact: true }).click();
    await ready(page!);
    expect((await api.op<any[]>('crm_lost_reasons.list', {})).some((t) => t.name === 'Hors zone')).toBe(true);
  });
  await m.row(L, 'Paramètres (replica only)', async () => { throw new Skip('not in live: replica-only stub'); });
  void seed; void gearItems;
});
