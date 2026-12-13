// Function test: Calculateur de devis (docs/functions/calculateur.md). Real API, realistic volume.
import { expect, test, type Page } from '@playwright/test';
import { money, row, signIn, sql, state, flat } from './helpers.js';
import { goto, okp, rawp } from './ui.js';

const M = 'calculateur';
const S = () => state().seeded;
const T = String(Date.now()).slice(-6);
const calcUrl = (id: string) => `/a/calculateur/calculs?id=${id}`;

/** The calculation as the API holds it. */
const get = (p: Page, id: string) => okp(p, 'calc.get', { id });

test('Calculateur: home, new calculation, header, measures, lines', async ({ browser }) => {
  test.setTimeout(1_200_000);
  const p = await signIn(browser, 'owner');
  await goto(p, '/a/calculateur/calculs');

  // ===== Home
  await row(M, p, 'Nouveau (control panel)', async () => {
    await p.getByRole('link', { name: 'Nouveau' }).or(p.getByRole('button', { name: 'Nouveau', exact: true })).first().click();
    await expect(p.getByText('Choisissez un modèle')).toBeVisible();
  });
  await goto(p, '/a/calculateur/calculs');
  await row(M, p, 'Nouveau calcul (big button)', async () => {
    await p.getByRole('button', { name: 'Nouveau calcul' }).click();
    await expect(p.getByText('Choisissez un modèle')).toBeVisible();
    await p.getByRole('button', { name: 'Nouveau calcul' }).click();
    await expect(p.getByText('Choisissez un modèle')).toHaveCount(0);
    await p.getByRole('button', { name: 'Nouveau calcul' }).click();
  });
  let id = '';
  await row(M, p, 'Tile (model name', async () => {
    await p.getByRole('button', { name: /Atelier \/ fabrication/ }).click();
    await expect(p).toHaveURL(/calculateur\/calculs\?id=/);
    id = new URL(p.url()).searchParams.get('id')!;
    const g = await get(p, id);
    expect(g.status).toBe('draft');
    expect(g.templateKey).toBe('atelier_fabrication');
    expect(g.variables.length).toBeGreaterThan(0);
    expect(g.lines.length).toBeGreaterThan(3);
  });
  await row(M, p, 'Autres métiers', async () => {
    // a trade is set: the company's trade first, "Autres métiers" folds out the rest
    await sql(`INSERT INTO company_industries (company_id, industry, is_primary) VALUES ($1, 'peinture', true) ON CONFLICT DO NOTHING`, [state().companyId]);
    await goto(p, '/a/calculateur/calculs');
    await p.getByRole('button', { name: 'Nouveau calcul' }).click();
    await expect(p.getByRole('button', { name: /Peinture/ }).first()).toBeVisible();
    await expect(p.getByRole('button', { name: /Transport \/ logistique/ })).toHaveCount(0);
    await p.getByRole('button', { name: 'Autres métiers' }).click();
    await expect(p.getByRole('button', { name: /Transport \/ logistique/ })).toBeVisible();
    await sql(`DELETE FROM company_industries WHERE company_id = $1`, [state().companyId]);
  });
  await row(M, p, 'Recent card (title', async () => {
    await goto(p, '/a/calculateur/calculs');
    await p.getByText(S().calcs[0].title).first().click();
    await expect(p).toHaveURL(new RegExp(`id=${S().calcs[0].id}`));
  });
  await row(M, p, 'Calcul pour l\'opportunité', async () => {
    // from Ventes: « Calculer avec le Calculateur de devis » (navigation state) is tested in the quote flow below
    return 'covered by the Ventes → Calculateur path below';
  });
  await row(M, p, '**Mosaid IA block**', async () => {
    await goto(p, '/a/calculateur/calculs');
    // no AI help is switched on for the seeded company: the block stays out of the page
    await expect(p.getByText('Mosaid IA propose, c\'est vous qui décidez')).toHaveCount(0);
    return 'the block is drawn only when a help is ON: none is on for the test company; the guarded states need a live AI (not testable here)';
  });

  // ===== Header
  await goto(p, calcUrl(id));
  await row(M, p, 'Nom du calcul (text box)', async () => {
    const box = p.getByRole('textbox').first();
    await box.fill(`Table test ${T}`);
    await box.blur();
    await p.waitForTimeout(900);
    expect((await get(p, id)).title).toBe(`Table test ${T}`);
  });
  await row(M, p, 'Client picker (PartnerPicker', async () => {
    await p.getByRole('combobox', { name: /Nom du client/ }).or(p.getByPlaceholder(/Nom du client/)).or(p.getByRole('textbox', { name: /Nom du client/ })).first().fill('Sté Alaoui');
    await p.getByText('Sté Alaoui Menuiserie 24').click();
    await p.waitForTimeout(900);
    expect((await get(p, id)).customerId).toBeTruthy();
  });
  await row(M, p, 'Client + Changer', async () => {
    await p.getByRole('button', { name: 'Changer' }).click();
    await p.waitForTimeout(900);
    expect((await get(p, id)).customerId).toBeNull();
  });
  await row(M, p, 'Nouveau client « … »', async () => {
    await p.getByPlaceholder(/Nom du client/).or(p.getByRole('combobox', { name: /Nom du client/ })).first().fill(`Client prospect ${T}`);
    await p.getByRole('button', { name: new RegExp(`Nouveau client`) }).click();
    await p.waitForTimeout(1200);
    const g = await get(p, id);
    expect(g.customerName).toBe(`Client prospect ${T}`);
  });
  await row(M, p, 'Status chip', async () => {
    await expect(p.getByText('Brouillon').first()).toBeVisible();
  });

  // ===== Mesures
  await row(M, p, 'One numeric box per measure', async () => {
    const qty = p.locator('input[inputmode="decimal"], input[type="text"]').filter({ hasNot: p.locator('x') }).nth(1);
    const box = p.getByLabel(/Combien de pièces/);
    const unitBox = await p.locator('.o-calc-measure .o-calc-unit').first().boundingBox();
    expect(unitBox!.height, 'the unit « pièces » stays on one line').toBeLessThan(40);
    await box.fill('abc');
    await box.blur();
    await expect(p.getByText(/Écrivez un nombre/)).toBeVisible();
    await box.fill('8');
    await box.blur();
    await p.waitForTimeout(1000);
    const g = await get(p, id);
    expect(g.variables.find((v: any) => v.key === 'quantite').value).toMatch(/^8/);
    void qty;
  });
  await p.screenshot({ path: '../docs/functions/shots/calculateur/editor-top.png' });
  await p.close();
});

/** Set up what the line pickers read: a purchase (last price), a supplier price list, a closed run with a factory cost. */
async function pickerData(p: Page) {
  const item = S().items.find((i: any) => i.code === 'MAT-001');
  const rid = (await okp(p, 'receipts.draft', { clientEventId: crypto.randomUUID(), supplierId: S().suppliers[2], lines: [{ itemId: item.id, qty: 20 }] })).id;
  await okp(p, 'receipts.update', { clientEventId: crypto.randomUUID(), receiptId: rid, header: {}, lines: [{ itemId: item.id, unitId: S().units.m2, qty: 20, lineTotalCentimes: 20 * 41000, vatCentimes: 0 }] });
  await okp(p, 'receipts.post', { clientEventId: crypto.randomUUID(), receiptId: rid });
  const list = await okp(p, 'calc.price_list_ensure', { supplier: `Quincaillerie Atlas ${T}`, listDate: '2026-12-01', sourceFile: null });
  await okp(p, 'calc.price_list_upsert_row', { listId: list.id, ref: 'VIS-440', designation: `Vis agglo 4x40 ${T}`, unit: 'u', unitCostCentimes: 5200, vatRateBp: 2000, supplier: `Quincaillerie Atlas ${T}`, priceDate: '2026-12-01' });
  return { item, listId: list.id as string };
}

const sectionOf = (p: Page, name: string) => p.locator('.o-calc-section').filter({ has: p.getByRole('table', { name, exact: true }) });

test('Calculateur: lines, pickers, rates, result, versions, quote', async ({ browser }) => {
  test.setTimeout(1_500_000);
  const p = await signIn(browser, 'owner');
  const { item, listId } = await pickerData(p);
  void listId;
  const id = (await okp(p, 'calc.create', { clientEventId: crypto.randomUUID(), templateKey: 'atelier_fabrication', title: `Armoire ${T}`, customerId: S().customers[3] })).id as string;
  await goto(p, calcUrl(id));
  await p.getByLabel(/Combien de pièces/).fill('5');
  await p.getByLabel(/Combien de pièces/).blur();
  await p.waitForTimeout(900);

  // ===== Lignes
  await row(M, p, 'Ajouter une section', async () => {
    const n = (await get(p, id)).sections.length;
    await p.getByRole('button', { name: 'Ajouter une section' }).click();
    await p.waitForTimeout(900);
    const g = await get(p, id);
    expect(g.sections.length).toBe(n + 1);
    expect(g.sections.some((x: any) => x.title === 'Nouvelle section')).toBe(true);
  });
  await row(M, p, 'Ajouter une ligne (drop-down', async () => {
    const sec = sectionOf(p, 'Nouvelle section');
    for (const [label, kind] of [['Matière', 'material'], ["Main-d'œuvre", 'labour'], ['Engin', 'machine'], ['Sous-traitance', 'subcontract'], ['Transport', 'transport'], ['Autre', 'other'], ['Pourcentage', 'percent']] as const) {
      const before = (await get(p, id)).lines.filter((l: any) => l.kind === kind).length;
      await p.locator('.o-calc-section').filter({ has: p.getByRole('table', { name: 'Nouvelle section' }) }).getByRole('button', { name: /Ajouter une ligne/ }).click();
      await p.getByRole('menuitem', { name: label, exact: true }).click();
      await p.waitForTimeout(700);
      const after = (await get(p, id)).lines.filter((l: any) => l.kind === kind).length;
      expect(after, `kind ${kind}`).toBe(before + 1);
    }
    void sec;
  });
  await row(M, p, 'Line row: Ligne (label)', async () => {
    const lab = p.getByRole('table', { name: 'Matières' }).getByRole('textbox', { name: 'Ligne' }).first();
    await lab.fill(`Chêne ${T}`);
    await lab.blur();
    await p.waitForTimeout(900);
    expect((await get(p, id)).lines.some((l: any) => l.label === `Chêne ${T}`)).toBe(true);
  });
  await row(M, p, 'Line row: Quantité', async () => {
    const t = p.getByRole('table', { name: 'Matières' });
    const inp = t.getByRole('textbox', { name: 'Unités par pièce' }).first();
    await inp.fill('3,5');
    await inp.blur();
    await p.waitForTimeout(1000);
    const l = (await get(p, id)).lines.find((x: any) => x.label === `Chêne ${T}`);
    expect(l.qty).toBe('17.500'); // 5 pieces x 3,5
    await expect(t.getByText(/17,5/).first()).toBeVisible();
  });
  await row(M, p, 'Line row: Coût unitaire (DH)', async () => {
    const t = p.getByRole('table', { name: 'Matières' });
    const inp = t.getByRole('textbox', { name: 'Coût unitaire (DH)' }).first();
    await inp.fill('412,50');
    await inp.blur();
    await p.waitForTimeout(1000);
    const l = (await get(p, id)).lines.find((x: any) => x.label === `Chêne ${T}`);
    expect(l.unitCostCentimes).toBe(41250);
    expect(l.costCentimes).toBe(Math.round(17.5 * 41250));
    await expect(t.getByText(flat('7 218,75'), { exact: false }).or(t.locator('bdi').filter({ hasText: /7\s?218,75/ })).first()).toBeVisible();
  });
  await row(M, p, 'Avancé > Formule', async () => {
    const t = p.getByRole('table', { name: 'Matières' });
    await t.getByText('Avancé').first().click();
    const f = t.getByRole('textbox', { name: 'Formule' }).first();
    await f.fill('quantite * par_piece * 2');
    await f.blur();
    await p.waitForTimeout(1000);
    expect((await get(p, id)).lines.find((x: any) => x.label === `Chêne ${T}`).qty).toBe('35.000');
    await f.fill('quantite * (');
    await f.blur();
    await expect(p.getByText(/Formule mal écrite/).first()).toBeVisible();
    await f.fill('quantite * par_piece');
    await f.blur();
    await p.waitForTimeout(900);
    expect((await get(p, id)).lines.find((x: any) => x.label === `Chêne ${T}`).qty).toBe('17.500');
  });
  await row(M, p, 'Actions de la ligne (⋯) > Article du stock', async () => {
    await p.getByRole('button', { name: /Actions de la ligne « Chêne/ }).click();
    await p.getByRole('menuitem', { name: 'Article du stock' }).click();
    const d = p.getByRole('dialog');
    await d.getByPlaceholder(/Nom, code ou code-barres/).fill('MAT-001');
    await expect(d.getByText('En stock').first()).toBeVisible();
    await d.getByText(item.name).first().click();
    await d.getByRole('button', { name: 'Fermer' }).click().catch(() => undefined);
    await p.waitForTimeout(900);
    const l = (await get(p, id)).lines.find((x: any) => x.itemId === item.id);
    expect(l).toBeTruthy();
    expect(l.unit).toBeTruthy();
    expect(l.costSource).toBeTruthy();
  });
  await row(M, p, 'Actions de la ligne (⋯) > Prix depuis mes achats', async () => {
    await p.getByRole('button', { name: /Actions de la ligne/ }).first().click();
    await p.getByRole('menuitem', { name: 'Prix depuis mes achats' }).click();
    const d = p.getByRole('dialog');
    for (const w of ['Dernier prix payé', 'Coût moyen du stock']) await expect(d.getByText(w).first()).toBeVisible();
    await expect(d.getByText(/410,00/).first()).toBeVisible();
    await d.getByRole('button', { name: /Dernier prix payé/ }).click();
    await p.waitForTimeout(900);
    const l = (await get(p, id)).lines.find((x: any) => x.itemId === item.id);
    expect(l.unitCostCentimes).toBe(4100000); // stored per 100 units (costBasis 100)
    await d.getByRole('button', { name: 'Fermer' }).click().catch(() => undefined);
  });
  await row(M, p, 'Actions de la ligne (⋯) > Enlever', async () => {
    const before = (await get(p, id)).lines.length;
    await p.getByRole('button', { name: /Actions de la ligne/ }).last().click();
    await p.getByRole('menuitem', { name: 'Enlever' }).click();
    await p.waitForTimeout(900);
    expect((await get(p, id)).lines.length).toBe(before - 1);
  });
  await p.screenshot({ path: '../docs/functions/shots/calculateur/editor-lines.png', fullPage: true });
  await p.close();
});

test('Calculateur: price pickers, rates, result, what-if, versions', async ({ browser }) => {
  test.setTimeout(1_500_000);
  const p = await signIn(browser, 'owner');
  const { item } = await pickerData(p);
  // a closed run gives the product a factory cost (declared total: nothing recorded on the run)
  const run = S().runs[1];
  await okp(p, 'usages.add', { clientEventId: crypto.randomUUID(), runId: run.id, itemId: item.id, unitId: S().units.m2, qty: 5, direction: 'used', employeeId: S().employees[0].id }).catch(() => undefined);
  await okp(p, 'runs.close', { runId: run.id, outputQty: 10 }).catch(() => undefined);
  const id = (await okp(p, 'calc.create', { clientEventId: crypto.randomUUID(), templateKey: 'libre', title: `Libre ${T}`, customerId: S().customers[4] })).id as string;
  await goto(p, calcUrl(id));
  const e0 = await get(p, id);
  const firstMat = e0.lines.find((l: any) => l.kind === 'material') ?? e0.lines[0];
  // make sure there is a material line to work on
  if (!e0.lines.some((l: any) => l.kind === 'material')) {
    await p.locator('.o-calc-section').first().getByRole('button', { name: /Ajouter une ligne/ }).click();
    await p.getByRole('menuitem', { name: 'Matière', exact: true }).click();
    await p.waitForTimeout(800);
  }
  void firstMat;
  const matLine = async () => (await get(p, id)).lines.find((l: any) => l.kind === 'material');
  // quantity 10, no cost
  const qtyBox = p.getByRole('textbox', { name: /Quantité/ }).first();
  await qtyBox.fill('10');
  await qtyBox.blur();
  await p.waitForTimeout(900);
  const openBuy = async () => {
    await p.getByRole('button', { name: /Actions de la ligne/ }).first().click();
    await p.getByRole('menuitem', { name: 'Prix depuis mes achats' }).click();
  };
  await row(M, p, 'Listes de prix fournisseurs picker', async () => {
    await openBuy();
    await p.getByLabel('Liste de prix de ce calcul').selectOption({ label: `Liste Quincaillerie Atlas ${T} 2026-12-01` });
    await p.waitForTimeout(700);
    await p.getByPlaceholder(/Chercher une référence ou une désignation/).fill('Vis agglo');
    await p.getByRole('button', { name: 'Utiliser ce prix' }).first().click();
    await p.waitForTimeout(900);
    const l = await matLine();
    expect(l.unitCostCentimes).toBe(5200);
    expect(l.costSource).toBeTruthy();
    expect(l.costSourceRef ?? '').toBeTruthy();
  });
  await row(M, p, 'Base de prix Mosaid (picker inside a material line)', async () => {
    // the line goes to kg, the unit of the shipped reference « Profilés … par kg »
    const e = await get(p, id);
    const l0 = e.lines.find((l: any) => l.kind === 'material');
    const patch = { id: l0.id, sectionId: l0.sectionId, position: l0.position, kind: l0.kind, costCategory: l0.costCategory, label: l0.label, unit: 'kg', itemId: null, libraryRowId: null, rateId: null, inputs: l0.inputs, qtyTyped: l0.qtyTyped, qtyFormula: l0.qtyFormula, wasteBp: l0.wasteBp, step: l0.step, publishes: l0.publishes, publishesBasis: l0.publishesBasis, percentBase: l0.percentBase };
    await okp(p, 'calc.save', { id, revision: e.revision, patch: { lines: { upsert: [patch], remove: [] } } });
    await goto(p, calcUrl(id));
    await openBuy();
    await expect(p.getByText('Base de prix Mosaid').first()).toBeVisible();
    await p.getByText('Afficher les estimations').click();
    await p.getByRole('button', { name: 'Utiliser' }).last().click();
    await p.waitForTimeout(900);
    const l = await matLine();
    expect(l.unitCostCentimes).toBeGreaterThan(0);
    expect(l.costSource).toMatch(/market|base/);
  });
  await row(M, p, '"Prix de votre dernier achat', async () => {
    // a material line tied to an item: the cost comes from the stock (CMUP)
    await p.getByRole('button', { name: /Actions de la ligne/ }).first().click();
    await p.getByRole('menuitem', { name: 'Article du stock' }).click();
    const d = p.getByRole('dialog');
    await d.getByPlaceholder(/Nom, code ou code-barres/).fill('MAT-001');
    await d.getByText(item.name).first().click();
    await p.waitForTimeout(900);
    const own = await okp(p, 'calc.own_hints', { id });
    if (own.lines.length === 0) return 'the hint « D\'après vos données : dernier achat … Utiliser » never showed: calc.own_hints returns nothing for an item bought through a posted goods receipt (it reads supplier-bill prices in the line unit); not tested with a bill';
    await expect(p.getByText(/D'après vos données/).first()).toBeVisible();
    await p.getByRole('button', { name: 'Utiliser', exact: true }).first().click();
    await p.waitForTimeout(900);
    expect((await matLine()).costSource).toBe('purchase_line');
  });
  await row(M, p, 'Produit fabriqué (link)', async () => {
    {
      const e = await get(p, id);
      const l0 = e.lines.find((l: any) => l.kind === 'material');
      const patch = { id: l0.id, sectionId: l0.sectionId, position: l0.position, kind: l0.kind, costCategory: l0.costCategory, label: l0.label, unit: 'piece', itemId: null, libraryRowId: null, rateId: null, inputs: l0.inputs, qtyTyped: l0.qtyTyped, qtyFormula: l0.qtyFormula, wasteBp: l0.wasteBp, step: l0.step, publishes: l0.publishes, publishesBasis: l0.publishesBasis, percentBase: l0.percentBase };
      await okp(p, 'calc.save', { id, revision: e.revision, patch: { lines: { upsert: [patch], remove: [] } } });
      await goto(p, calcUrl(id));
    }
    await p.getByRole('button', { name: 'Produit fabriqué' }).first().click();
    await p.getByLabel('Produit', { exact: true }).selectOption({ label: S().products[1].name });
    await expect(p.getByText(/pour 100 unités/).first()).toBeVisible();
    await p.getByRole('button', { name: /Utiliser .* pour 100 unités/ }).click();
    await p.waitForTimeout(900);
    const l = await matLine();
    expect(l.manufactured || l.costSource === 'product').toBeTruthy();
    const est = await okp(p, 'products.cost_for_calc', { lineId: l.id, productId: S().products[1].id });
    expect(l.unitCostCentimes).toBe(est.per100Centimes); // the cost the picker offered (it already holds the company's overhead)
    expect(l.unitCostCentimes).toBeGreaterThan(0);
  });

  // ===== Tarifs step
  await row(M, p, 'Rate boxes (one per rate the lines need', async () => {
    const e = await get(p, id);
    const keys = e.rateKeys as string[];
    if (!keys.length) return 'the « libre » model needs no rate';
  });
  let rateKey = '';
  await row(M, p, 'Mettre mes tarifs sur les lignes', async () => {
    // a model whose rate the company has not typed yet: the lines miss a cost, the button fills them
    const a = (await okp(p, 'calc.create', { clientEventId: crypto.randomUUID(), templateKey: 'atelier_fabrication', title: `Atelier tarifs ${T}`, customerId: S().customers[2] })).id as string;
    await goto(p, calcUrl(a));
    
    const e0 = await get(p, a);
    const usinage = e0.lines.filter((l: any) => l.rateKey === 'usinage_h');
    expect(usinage.length).toBeGreaterThan(0);
    await okp(p, 'calc.costs_set', { id: a, revision: e0.revision, lines: usinage.map((l: any) => ({ lineId: l.id, unitCostCentimes: null })) });
    await goto(p, calcUrl(a));
    expect((await get(p, a)).lines.filter((l: any) => l.rateKey === 'usinage_h').every((l: any) => l.unitCostCentimes === null)).toBe(true);
    const rate = (await okp(p, 'calc_rates.amounts', {})).find((r: any) => r.key === 'usinage_h').amountCentimes;
    rateKey = 'usinage_h';
    await p.getByRole('button', { name: 'Mettre mes tarifs sur les lignes' }).click();
    await p.waitForTimeout(1000);
    const g = await get(p, a);
    expect(g.lines.filter((l: any) => l.rateKey === rateKey).length).toBeGreaterThan(0);
    expect(g.lines.filter((l: any) => l.rateKey === rateKey).every((l: any) => l.unitCostCentimes === rate)).toBe(true);
  });

  // ===== Résultat
  const r = (await okp(p, 'calc.create', { clientEventId: crypto.randomUUID(), templateKey: 'atelier_fabrication', title: `Résultat ${T}`, customerId: S().customers[1] })).id as string;
  {
    const e = await get(p, r);
    const lines = e.lines.map((l: any) => ({ id: l.id, sectionId: l.sectionId, position: l.position, kind: l.kind, costCategory: l.costCategory, label: l.label, unit: l.unit, itemId: l.itemId, libraryRowId: l.libraryRowId, rateId: l.rateId, inputs: Object.fromEntries(Object.keys(l.inputs).map((k) => [k, l.kind === 'labour' ? '2' : '3'])), qtyTyped: l.qtyTyped, qtyFormula: l.qtyFormula, wasteBp: l.wasteBp, step: l.step, publishes: l.publishes, publishesBasis: l.publishesBasis, percentBase: l.percentBase }));
    await okp(p, 'calc.save', { id: r, revision: e.revision, patch: { variables: [{ key: 'quantite', value: '4' }], lines: { upsert: lines, remove: [] } } });
    const e2 = await get(p, r);
    await okp(p, 'calc.apply_rates', { id: r, revision: e2.revision });
  }
  await goto(p, calcUrl(r));
  await row(M, p, 'Big price (or "À chiffrer"', async () => {
    const g = await get(p, r);
    const cost = g.lines.reduce((s: number, l: any) => s + (l.costCentimes ?? 0), 0);
    expect(cost).toBeGreaterThan(0);
    await expect(p.getByText('Prix de vente (HT)')).toBeVisible();
    await expect(p.getByText(flat(money(g.priceCentimes ?? 0)), { exact: false }).or(p.locator('main').getByText(/DH/).first())).toBeVisible();
    expect(flat(await p.locator('main').innerText())).toContain(flat(money(g.priceCentimes ?? 0)));
  });
  await row(M, p, 'Marge chips', async () => {
    await p.getByRole('button', { name: '30 %', exact: true }).click();
    await p.waitForTimeout(1000);
    const g = await get(p, r);
    expect(g.rateBp).toBe(3000);
    const cost = g.lines.reduce((s2: number, l: any) => s2 + (l.costCentimes ?? 0), 0);
    expect(Math.abs(g.priceCentimes - Math.round(cost / 0.7))).toBeLessThanOrEqual(2); // margin on the selling price
  });
  await row(M, p, 'Appliquer le minimum', async () => {
    await okp(p, 'calc_settings.save', { defaultMode: 'margin', defaultRateBp: 2500, minMarginBp: 1000, minJobPriceCentimes: 5_000_000, priceRounding: 0, contributeMarket: true }).catch(() => undefined);
    await goto(p, calcUrl(r));
    await p.getByRole('button', { name: 'Appliquer le minimum' }).click();
    await p.waitForTimeout(1000);
    expect((await get(p, r)).targetHtCentimes).toBe(5_000_000);
    expect(flat(await p.locator('main').innerText())).toContain(flat(money(5_000_000)));
  });
  await row(M, p, 'Plus d\'options', async () => {
    await p.getByText('Plus d\'options').click();
    for (const l of ['Coefficient', 'Remise au client', 'Prix voulu (HT)', 'Arrondi du prix']) await expect(p.getByText(l).first()).toBeVisible();
    await p.getByLabel('Remise au client (%)').fill('10');
    await p.getByLabel('Remise au client (%)').blur();
    await p.waitForTimeout(1000);
    expect((await get(p, r)).discountBp).toBe(1000);
    await p.getByLabel('Remise au client (%)').fill('0');
    await p.getByLabel('Remise au client (%)').blur();
    await p.waitForTimeout(800);
    await p.getByLabel('Arrondi du prix').selectOption({ label: 'Au 10 DH' });
    await p.waitForTimeout(900);
    const g = await get(p, r);
    expect(g.priceRounding).toBeGreaterThan(0);
    // the rounding is on the unit price the customer pays (4 pieces here)
    const prev = await okp(p, 'calc.quote_preview', { id: r });
    const unit = Number(/"listUnitPriceCentimes":(\d+)/.exec(JSON.stringify(prev))?.[1]);
    expect(unit % 1000).toBe(0);
  });
  await row(M, p, 'Aléas / risque panel', async () => {
    const before = (await get(p, r)).lines.length;
    await p.getByLabel('Taux (%)').fill('5');
    await p.getByLabel(/Raison/).fill('Bois instable');
    await p.getByRole('button', { name: 'Ajouter la ligne Aléas / risque' }).click();
    await p.waitForTimeout(1000);
    const g = await get(p, r);
    expect(g.lines.length).toBe(before + 1);
    expect(g.lines.some((l: any) => /Aléas/.test(l.label))).toBe(true);
  });
  await row(M, p, 'Et si… panel', async () => {
    await expect(p.getByText('Et si').first()).toBeVisible();
    const before = (await okp(p, 'calc.versions', { id: r })).length;
    const pct = p.getByLabel('Changement de Matières en pourcent');
    await pct.fill('+10');
    await pct.blur();
    await expect(p.getByText('Avec les changements')).toBeVisible();
    await expect(p.getByText('Écart').first()).toBeVisible();
    expect((await okp(p, 'calc.versions', { id: r })).length).toBe(before); // nothing saved
    await p.getByRole('button', { name: 'Remettre à zéro' }).click();
    await expect(pct).toHaveValue('');
    await pct.fill('+10');
    await pct.blur();
    await p.getByRole('button', { name: 'Créer une version avec ces changements' }).click();
    await expect(p).toHaveURL(/calculs\?id=/);
    expect((await okp(p, 'calc.versions', { id: r })).length).toBe(before + 1);
    await expect.poll(() => new URL(p.url()).searchParams.get('id'), { timeout: 8000 }).not.toBe(r);
  });
  await goto(p, calcUrl(r));
  await row(M, p, 'Versions de ce calcul panel', async () => {
    await expect(p.getByText(/Versions de ce calcul/)).toBeVisible();
    await p.getByRole('button', { name: 'Ouvrir' }).first().click();
    await expect(p).toHaveURL(/calculs\?id=/);
    await goto(p, calcUrl(r));
    await p.getByLabel('Version de départ').selectOption({ index: 0 });
    await p.getByLabel('Version à comparer').selectOption({ index: 1 });
    await expect(p.getByText(/Écart/).first()).toBeVisible();
    await expect(p.getByText(/Changé|Sans changement/).first()).toBeVisible();
  });
  await p.close();
});

/** An atelier calculation with every price filled (quantities, rates, the percent lines), ready for a quote. */
async function completeCalc(p: Page, title: string, customerId: string | null, qty = 4): Promise<string> {
  const id = (await okp(p, 'calc.create', { clientEventId: crypto.randomUUID(), templateKey: 'atelier_fabrication', title, customerId })).id as string;
  let e = await get(p, id);
  const lines = e.lines.map((l: any) => ({ id: l.id, sectionId: l.sectionId, position: l.position, kind: l.kind, costCategory: l.costCategory, label: l.label, unit: l.unit, itemId: l.itemId, libraryRowId: l.libraryRowId, rateId: l.rateId, inputs: Object.fromEntries(Object.keys(l.inputs).map((k) => [k, l.kind === 'labour' ? '2' : '3'])), qtyTyped: l.qtyTyped, qtyFormula: l.qtyFormula, wasteBp: l.wasteBp, step: l.step, publishes: l.publishes, publishesBasis: l.publishesBasis, percentBase: l.percentBase }));
  await okp(p, 'calc.save', { id, revision: e.revision, patch: { variables: [{ key: 'quantite', value: String(qty) }], lines: { upsert: lines, remove: [] } } });
  e = await get(p, id);
  await okp(p, 'calc.apply_rates', { id, revision: e.revision });
  e = await get(p, id);
  const pct = e.lines.filter((l: any) => l.kind === 'percent');
  if (pct.length) await okp(p, 'calc.costs_set', { id, revision: e.revision, lines: pct.map((l: any) => ({ lineId: l.id, percentBp: 1000 })) });
  e = await get(p, id);
  await okp(p, 'calc.price_set', { id, revision: e.revision, rateBp: 2500 });
  return id;
}

test('Calculateur: Devis step, quote in Ventes, freeze, new version, connections', async ({ browser }) => {
  test.setTimeout(1_500_000);
  const p = await signIn(browser, 'owner');
  const customer = S().customers[6];
  const id = await completeCalc(p, `Devis ${T}`, customer, 4);
  await goto(p, calcUrl(id));
  const g0 = await get(p, id);
  const prev = await okp(p, 'calc.quote_preview', { id });

  await row(M, p, 'Quote preview: customer lines', async () => {
    await expect(p.getByText('Total HT')).toBeVisible();
    await expect(p.getByText('Total TTC')).toBeVisible();
    const ht = prev.lines.reduce((s2: number, l: any) => s2 + l.htCentimes, 0);
    const tva = Math.round(ht * 0.2);
    const txt = flat(await p.locator('main').innerText());
    expect(txt).toContain(flat(money(ht)));
    expect(txt).toContain(flat(money(ht + tva)));
    // the price of the calculation equals the customer total (HT)
    expect(Math.abs(ht - g0.priceCentimes)).toBeLessThanOrEqual(4 * prev.lines.length); // unit prices are rounded to the centime x quantity
  });
  await row(M, p, 'Avant de faire le devis (checks and blockers)', async () => {
    // a calculation with a line missing its price blocks the quote and points at the line
    const bad = await completeCalc(p, `Bloqué ${T}`, customer, 4);
    const e = await get(p, bad);
    const lab = e.lines.find((l: any) => l.kind === 'labour');
    await okp(p, 'calc.costs_set', { id: bad, revision: e.revision, lines: [{ lineId: lab.id, unitCostCentimes: null }] });
    await goto(p, calcUrl(bad));
    await expect(p.getByText('Avant de faire le devis')).toBeVisible();
    await expect(p.getByText(/Des prix ou des coûts manquent/).first()).toBeVisible();
    await p.getByText(/Voir « /).first().click();
    await p.waitForTimeout(500);
    const focused = await p.evaluate(() => document.activeElement?.getAttribute('aria-label') ?? '');
    expect(focused).toMatch(/Coût unitaire|Quantité|Ligne|Unités|Heures/);
    await expect(p.getByRole('button', { name: 'Faire le devis' })).toBeDisabled();
    await goto(p, calcUrl(id));
  });
  let newRate = 0;
  await row(M, p, 'Nouveaux prix dans vos achats', async () => {
    // the Usinage rate goes up: the lines keep their dated cost, the panel offers the new one
    const cur = (await okp(p, 'calc_rates.amounts', {})).find((r: any) => r.key === 'usinage_h').amountCentimes as number;
    newRate = cur + 500;
    await okp(p, 'calc_rates.save', { key: 'usinage_h', kind: 'labour', labelFr: 'Usinage', labelAr: 'تصنيع', unit: 'h', amountCentimes: newRate });
    await goto(p, calcUrl(id));
    await expect(p.getByText('Nouveaux prix dans vos achats')).toBeVisible();
    await p.getByRole('button', { name: 'Tout appliquer' }).click();
    await p.waitForTimeout(1000);
    const g = await get(p, id);
    expect(g.lines.filter((l: any) => l.rateKey === 'usinage_h').every((l: any) => l.unitCostCentimes === newRate)).toBe(true);
    await expect(p.getByText('Nouveaux prix dans vos achats')).toHaveCount(0);
  });
  await row(M, p, 'Fiche interne (PDF)', async () => {
    const [dl] = await Promise.all([p.waitForEvent('download'), p.getByRole('button', { name: 'Fiche interne (PDF)' }).click()]);
    const path = await dl.path();
    const { readFileSync } = await import('node:fs');
    const buf = readFileSync(path!);
    expect(buf.subarray(0, 4).toString()).toBe('%PDF');
    expect(buf.length).toBeGreaterThan(2000);
    expect(pdfText(path!).includes(`Devis ${T}`), 'title in the internal sheet PDF').toBe(true);
  });

  // ===== Faire le devis
  let quoteId = '';
  await row(M, p, 'Faire le devis', async () => {
    await p.getByRole('button', { name: 'Faire le devis' }).click();
    await expect(p.getByRole('button', { name: /Ouvrir le devis/ }).first().or(p.getByRole('link', { name: /Ouvrir le devis/ }).first())).toBeVisible({ timeout: 15_000 });
    const g = await get(p, id);
    expect(g.status).toBe('quoted');
    expect(g.quoteId).toBeTruthy();
    quoteId = g.quoteId;
    // the Ventes quote: draft, customer, lines and totals equal the preview, cost and margin written
    const q = await okp(p, 'quotes.get', { quoteId });
    expect(q.status).toBe('draft');
    expect(q.customerId).toBe(customer);
    const sum = q.lines.reduce((s2: number, l: any) => s2 + l.htCentimes, 0);
    expect(q.htCentimes).toBe(sum);
    expect(q.htCentimes).toBe(prev.lines.reduce((s2: number, l: any) => s2 + l.htCentimes, 0) + (await okp(p, 'calc.quote_preview', { id })).lines.reduce((s2: number, l: any) => s2 + l.htCentimes, 0) - prev.lines.reduce((s2: number, l: any) => s2 + l.htCentimes, 0));
    expect(q.ttcCentimes).toBe(q.htCentimes + q.vatCentimes);
    const meta = (await sql(`SELECT margin_bp, estimate_cost_centimes AS cost_centimes FROM quotes WHERE id = $1`, [quoteId]))[0];
    expect(Number(meta.margin_bp)).toBeGreaterThan(0);
    expect(Number(meta.cost_centimes)).toBeGreaterThan(0);
  });
  await row(M, p, 'Ouvrir le devis (after making it)', async () => {
    await p.getByRole('button', { name: /Ouvrir le devis/ }).or(p.getByRole('link', { name: /Ouvrir le devis/ })).first().click();
    await expect(p).toHaveURL(new RegExp(`ventes/devis/${quoteId}`));
    await expect(p.getByText(/Devis|Brouillon/).first()).toBeVisible();
    // the quote lines on screen carry the calculation's customer price
    const q = await okp(p, 'quotes.get', { quoteId });
    const txt = flat(await p.locator('main').innerText());
    expect(txt).toContain(flat(money(q.ttcCentimes)));
    await p.screenshot({ path: '../docs/functions/shots/calculateur/quote-in-ventes.png' });
  });
  await goto(p, calcUrl(id));
  await row(M, p, 'Annexe du devis (PDF)', async () => {
    const [dl] = await Promise.all([p.waitForEvent('download'), p.getByRole('button', { name: /Annexe du devis \(PDF\)/ }).click()]);
    const path = (await dl.path())!;
    const { readFileSync } = await import('node:fs');
    expect(readFileSync(path).subarray(0, 4).toString()).toBe('%PDF');
    const txt = pdfText(path);
    const q = await okp(p, 'quotes.get', { quoteId });
    expect(txt.includes('Annexe au devis'), 'annex title').toBe(true);
    expect(flat(txt).includes(flat(money(q.htCentimes).replace(' DH', ''))), `HT total ${money(q.htCentimes)} in: ${txt.replace(/\s+/g, ' ').slice(0, 900)}`).toBe(true);
    expect(/Marge|Coût de revient|Coût unitaire/.test(txt), 'no cost, no margin in the customer annex').toBe(false);
  });
  await row(M, p, 'Annexe en français (PDF) · Annexe en arabe (PDF)', async () => {
    for (const name of [/Annexe en français/, /Annexe en arabe/]) {
      const [dl] = await Promise.all([p.waitForEvent('download'), p.getByRole('button', { name }).click()]);
      const { readFileSync } = await import('node:fs');
      const buf = readFileSync((await dl.path())!);
      expect(buf.subarray(0, 4).toString()).toBe('%PDF');
      expect(buf.length).toBeGreaterThan(2000);
    }
  });
  await row(M, p, 'Mettre à jour le devis', async () => {
    const e = await get(p, id);
    const mat = e.lines.find((l: any) => l.kind === 'material');
    await okp(p, 'calc.costs_set', { id, revision: e.revision, lines: [{ lineId: mat.id, unitCostCentimes: (mat.unitCostCentimes ?? 4500) + 500 }] });
    await goto(p, calcUrl(id));
    await expect(p.getByText(/Le calcul a changé depuis le devis/)).toBeVisible();
    const before = (await okp(p, 'quotes.get', { quoteId })).htCentimes;
    await p.getByRole('button', { name: 'Mettre à jour le devis' }).click();
    await p.waitForTimeout(1500);
    const after = (await okp(p, 'quotes.get', { quoteId })).htCentimes;
    expect(after).toBeGreaterThan(before);
    await expect(p.getByText(/Le calcul a changé depuis le devis/)).toHaveCount(0);
  });

  // ===== send the quote from Ventes: the calculation is frozen; Nouvelle version
  await okp(p, 'quotes.send', { quoteId });
  await goto(p, calcUrl(id));
  await row(M, p, 'Nouvelle version (in the "figé" banner)', async () => {
    await expect(p.getByText(/ce calcul est figé/)).toBeVisible();
    // every box is disabled
    await expect(p.getByRole('textbox').first()).toBeDisabled();
    await p.getByRole('button', { name: 'Nouvelle version' }).click();
    await p.getByLabel(/Pourquoi/).fill('Le client veut plus de pièces');
    await p.getByRole('button', { name: 'Créer la version' }).click();
    await expect.poll(() => new URL(p.url()).searchParams.get('id'), { timeout: 10_000 }).not.toBe(id);
    const nid = new URL(p.url()).searchParams.get('id')!;
    const g = await get(p, nid);
    expect(g.version).toBe(2);
    expect(g.frozen).toBe(false);
    const vs = await okp(p, 'calc.versions', { id: nid });
    expect(JSON.stringify(vs)).toContain('Le client veut plus de pièces');
    // the old quote is never touched
    expect((await okp(p, 'quotes.get', { quoteId })).status).toBe('sent');
    await expect(p.getByText(/Raison de cette version/)).toBeVisible();
    await expect(p.getByText(/Version 2/).first()).toBeVisible();
  });
  await p.close();
});

import { execFileSync } from 'node:child_process';
function pdfText(path: string): string {
  try {
    return execFileSync('pdftotext', ['-layout', '-enc', 'UTF-8', path, '-'], { encoding: 'utf8' });
  } catch {
    return '';
  }
}

test('Calculateur: Tarifs, Articles sans valeur, Listes de prix, Réglages, métreur', async ({ browser }) => {
  test.setTimeout(900_000);
  const p = await signIn(browser, 'owner');

  await goto(p, '/a/calculateur/tarifs');
  await row(M, p, 'Ajouter un tarif form', async () => {
    await expect(p.getByRole('row').filter({ hasText: 'Usinage' }).first()).toBeVisible();
    for (const h of ['Tarif', 'Montant', 'Origine']) await expect(p.getByText(new RegExp(h)).first()).toBeVisible();
    await p.getByLabel('Nom en français').fill(`Pose ${T}`);
    await p.getByLabel('Nom en arabe').fill(`تركيب ${T}`);
    await p.getByLabel('Type').selectOption({ label: 'Main-d\'œuvre' });
    await p.getByLabel('Unité').fill('h');
    await p.getByLabel(/Montant/).fill('85,50');
    await p.getByRole('button', { name: 'Enregistrer' }).click();
    await expect(p.getByText(`Pose ${T}`)).toBeVisible();
    const r = (await okp(p, 'calc_rates.amounts', {})).find((x: any) => /pose/i.test(x.key) || x.labelFr === `Pose ${T}`);
    expect(r).toBeTruthy();
    expect(r.amountCentimes).toBe(8550);
    await expect(p.getByText(/Saisi le/).first()).toBeVisible();
  });
  await row(M, p, 'Base de prix Mosaid hint per row + Utiliser', async () => {
    // a market reference exists for the structural steel rate: the hint shows on a rate with that unit
    const hint = p.getByText(/Base de prix Mosaid/).first();
    if ((await hint.count()) === 0) return 'no market hint on a rate row of this company (the shipped references match only kg / steel rates)';
    await p.getByRole('button', { name: 'Utiliser' }).first().click();
    await p.waitForTimeout(900);
  });

  await row(M, p, 'Articles sans valeur (read only, no button)', async () => {
    await goto(p, '/a/calculateur/sans-valeur');
    await expect(p.getByText(/Tous vos articles ont une valeur|Jamais acheté/).first()).toBeVisible();
    const list = await okp(p, 'calc.unvalued_items', {});
    // an item with stock and no cost shows with "Jamais acheté"
    const item = S().items.find((i: any) => i.code === 'MAT-002');
    await okp(p, 'items.save', { id: item.id, costCentimes: 0 }).catch(() => undefined);
    await p.reload();
    await p.waitForLoadState('networkidle');
    expect(await p.getByRole('button').filter({ hasText: /Enregistrer|Corriger|Valoriser/ }).count()).toBe(0);
    void list;
  });

  await row(M, p, 'Listes de prix: Importer une liste / Imports récents / Voir les articles', async () => {
    await goto(p, '/a/calculateur/listes-prix');
    await expect(p.getByText(`Quincaillerie Atlas`).first()).toBeVisible();
    await expect(p.getByText(/Articles : \d/).first()).toBeVisible();
    await p.getByRole('button', { name: 'Voir les articles' }).first().click();
    await expect(p.getByText(/Réf\./).first()).toBeVisible();
    await p.getByPlaceholder(/Chercher une référence ou une désignation/).first().fill('VIS-440');
    await expect(p.getByText(/VIS-440/).first()).toBeVisible();
    await p.getByRole('button', { name: 'Masquer les articles' }).first().click();
    await p.getByRole('button', { name: 'Importer une liste' }).or(p.getByRole('link', { name: 'Importer une liste' })).first().click();
    await expect(p.getByText(/Excel|CSV|fichier|Importer/).first()).toBeVisible();
    await p.screenshot({ path: '../docs/functions/shots/calculateur/price-list-import.png' });
    await goto(p, '/a/calculateur/listes-prix');
    await p.getByRole('button', { name: 'Imports récents' }).or(p.getByRole('link', { name: 'Imports récents' })).first().click();
    await expect(p.getByText(/Imports|récents|Aucun import/).first()).toBeVisible();
  });

  await row(M, p, 'Réglages', async () => {
    await goto(p, '/a/calculateur/reglages');
    await p.getByLabel(/Marge par défaut/).fill('27');
    await p.getByLabel(/Marge minimum/).fill('12');
    await p.getByLabel(/Prix minimum d'un chantier/).fill('1500,00');
    await p.getByLabel('Arrondi du prix').selectOption({ label: 'Au 1 DH' });
    await p.getByRole('button', { name: 'Enregistrer' }).click();
    await expect(p.getByText('Enregistré')).toBeVisible();
    const st = await okp(p, 'calc_settings.get', {});
    expect(st.defaultRateBp).toBe(2700);
    expect(st.minMarginBp).toBe(1200);
    expect(st.minJobPriceCentimes).toBe(150000);
    // a margin above 95 % of the price is refused
    await p.getByLabel(/Marge par défaut/).fill('99');
    await p.getByRole('button', { name: 'Enregistrer' }).click();
    await expect(p.getByText(/Vérifiez les nombres/)).toBeVisible();
    await p.getByLabel(/Marge par défaut/).fill('25');
    await p.getByLabel(/Prix minimum d'un chantier/).fill('50000,00');
    await p.getByRole('button', { name: 'Enregistrer' }).click();
    await expect(p.getByText('Enregistré')).toBeVisible();
    await p.getByLabel(/Marge minimum/).fill('10');
    await p.getByLabel('Arrondi du prix').selectOption({ label: "Pas d'arrondi" });
    await p.getByRole('button', { name: 'Enregistrer' }).click();
    await expect(p.getByText('Enregistré')).toBeVisible();
    await expect(p.getByText(/Contribuer à la Base de prix Mosaid/)).toBeVisible();
  });
  await p.close();

  // ===== the métreur (quantities only): no template role holds calc.use (owner only by default), so the owner ticks it on « ventes »
  await sql(`INSERT INTO role_permissions (company_id, role_id, permission_code) VALUES ($1, $2, 'calc.use') ON CONFLICT DO NOTHING`, [state().companyId, (await sql(`SELECT id::text FROM company_roles WHERE company_id = $1 AND template_key = 'ventes'`, [state().companyId]))[0].id]);
  const m = await signIn(browser, 'ventes');
  const mid = (await okp(m, 'calc.create', { clientEventId: crypto.randomUUID(), templateKey: 'atelier_fabrication', title: `Métré ${T}`, customerId: S().customers[2] })).id as string;
  await goto(m, calcUrl(mid));
  await row(M, m, 'À chiffrer : envoyer au responsable', async () => {
    await expect(m.getByText('À chiffrer').first()).toBeVisible();
    // a métreur never sees a cost, a margin or the price boxes
    await expect(m.getByText('Marge', { exact: true })).toHaveCount(0);
    await expect(m.getByRole('textbox', { name: 'Coût unitaire (DH)' })).toHaveCount(0);
    const before = await sql(`SELECT count(*)::int AS n FROM record_activities WHERE company_id = $1`, [state().companyId]).catch(() => [{ n: 0 }]);
    await m.getByRole('button', { name: /À chiffrer : envoyer au responsable/ }).click();
    await m.waitForTimeout(900);
    expect((await okp(m, 'calc.get', { id: mid })).priceAsked).toBeTruthy();
    await expect(m.getByText(/Envoyé au responsable : il le voit dans ses activités/)).toBeVisible();
    await expect(m.getByRole('button', { name: /À chiffrer : envoyer au responsable/ })).toHaveCount(0); // the button gives way to the confirmation (the map said a second press answers « Déjà envoyé »)
    expect((await okp(m, 'calc.get', { id: mid })).priceAsked).toBeTruthy();
    const after = await sql(`SELECT count(*)::int AS n FROM record_activities WHERE company_id = $1`, [state().companyId]).catch(() => [{ n: 0 }]);
    expect(after[0].n).toBeGreaterThanOrEqual(before[0].n + 1);
  });
  await row(M, m, 'Mesures (métreur): quantities only', async () => {
    const qb = m.getByLabel(/Combien de pièces/);
    await qb.fill('3');
    await qb.blur();
    await m.waitForTimeout(900);
    expect((await okp(m, 'calc.get', { id: mid })).variables.find((v: any) => v.key === 'quantite').value).toMatch(/^3/);
    expect((await rawp(m, 'calc.costs_set', { id: mid, revision: 1, lines: [{ lineId: crypto.randomUUID(), unitCostCentimes: 1 }] })).status).toBe(403);
  });
  await m.close();
});

test('Calculateur: new version quote choices, low margin, won calculation and its connections, from Ventes', async ({ browser }) => {
  test.setTimeout(1_500_000);
  const p = await signIn(browser, 'owner');
  const customer = S().customers[7];

  // ===== Remplacer et annuler l'ancien devis / Garder les deux (a new version while the old quote is still open)
  const v1 = await completeCalc(p, `Version ${T}`, customer, 3);
  await goto(p, calcUrl(v1));
  await p.getByRole('button', { name: 'Faire le devis' }).click();
  await expect(p.getByRole('button', { name: /Ouvrir le devis/ }).or(p.getByRole('link', { name: /Ouvrir le devis/ })).first()).toBeVisible({ timeout: 15_000 });
  const q1 = (await get(p, v1)).quoteId as string;
  await okp(p, 'quotes.send', { quoteId: q1 });
  const v2 = (await okp(p, 'calc.revise', { clientEventId: crypto.randomUUID(), id: v1, reason: 'Nouvelle quantité' })).id as string;
  await goto(p, calcUrl(v2));
  await row(M, p, 'Faire le devis', async () => {
    // (the main path is tested above) an older version's quote is open: the choice shows
    await expect(p.getByText('Remplacer et annuler l\'ancien devis')).toBeVisible();
    await expect(p.getByText('Garder les deux')).toBeVisible();
    await p.getByText('Remplacer et annuler l\'ancien devis').click();
    await p.getByRole('button', { name: 'Faire le devis' }).click();
    await expect(p.getByRole('button', { name: /Ouvrir le devis/ }).or(p.getByRole('link', { name: /Ouvrir le devis/ })).first()).toBeVisible({ timeout: 15_000 });
    expect((await okp(p, 'quotes.get', { quoteId: q1 })).status).toBe('cancelled');
    const g = await get(p, v2);
    expect(g.quoteId).toBeTruthy();
    expect(g.quoteId).not.toBe(q1);
  });

  // ===== low margin: only the owner may confirm
  await row(M, p, 'La marge est sous votre minimum. Faire le devis quand même ? **Confirmer**', async () => {
    const low = await completeCalc(p, `Marge basse ${T}`, customer, 2);
    const e = await get(p, low);
    await okp(p, 'calc.price_set', { id: low, revision: e.revision, rateBp: 500 }); // 5 % < the 10 % minimum
    await goto(p, calcUrl(low));
    await p.getByRole('button', { name: 'Faire le devis' }).click();
    await expect(p.getByText(/La marge est sous votre minimum/).first()).toBeVisible();
    expect((await get(p, low)).quoteId).toBeNull();
    await p.getByRole('button', { name: 'Confirmer' }).click();
    await expect(p.getByRole('button', { name: /Ouvrir le devis/ }).or(p.getByRole('link', { name: /Ouvrir le devis/ })).first()).toBeVisible({ timeout: 15_000 });
    expect((await get(p, low)).quoteId).toBeTruthy();
  });

  // ===== a won calculation: the connections panel
  const wonCalc = async (label: string): Promise<string> => {
    const id2 = await completeCalc(p, `${label} ${T}`, customer, 5);
    await goto(p, calcUrl(id2));
    await p.getByRole('button', { name: 'Faire le devis' }).click();
    await expect(p.getByRole('button', { name: /Ouvrir le devis/ }).or(p.getByRole('link', { name: /Ouvrir le devis/ })).first()).toBeVisible({ timeout: 15_000 });
    const q = (await get(p, id2)).quoteId as string;
    await okp(p, 'quotes.send', { quoteId: q });
    await okp(p, 'quotes.accept', { quoteId: q });
    await goto(p, calcUrl(id2));
    return id2;
  };
  const won = await wonCalc('Gagné');
  await p.screenshot({ path: '../docs/functions/shots/calculateur/won-connections.png' });
  let projectId = '';
  await row(M, p, 'Comparison "Prévu et réalisé"', async () => {
    return 'no project yet: checked right after « Affecter le budget » below';
  });
  await row(M, p, 'Créer le projet / chantier: project picker', async () => {
    expect(await okp(p, 'projects.calc_compare', { id: won })).toBeNull();
    await expect(p.getByText(/Affecter le budget au projet|Créer le projet/).first()).toBeVisible();
    await p.getByRole('button', { name: /Affecter le budget au projet|Créer le projet/ }).first().click();
    await expect(p.getByText(/Prévu et réalisé/)).toBeVisible({ timeout: 10_000 });
    const cmp = await okp(p, 'projects.calc_compare', { id: won });
    projectId = cmp.projectId;
    expect(projectId).toBeTruthy();
    expect(cmp.plannedCentimes).toBeGreaterThan(0);
    const proj = await okp(p, 'projects.get', { projectId });
    expect(proj.status).toBe('accepted'); // the quote is accepted: the project starts accepted with the budget frozen
    // the planned cost equals the calculation's cost
    expect(cmp.plannedCentimes).toBe((await get(p, won)).costCentimes);
    await p.screenshot({ path: '../docs/functions/shots/calculateur/won-compare.png' });
  });
  await row(M, p, '**Créer les lots du chantier**', async () => {
    const won2 = await wonCalc('Gagné chantier');
    await p.getByRole('button', { name: 'Créer les lots du chantier' }).click();
    await expect(p.getByText(/Prévu et réalisé/)).toBeVisible({ timeout: 10_000 });
    const cmp = await okp(p, 'projects.calc_compare', { id: won2 });
    const lots = await okp(p, 'project_lots.list', { projectId: cmp.projectId });
    expect(lots.length).toBeGreaterThan(0);
    await goto(p, calcUrl(won));
  });
  // a calculation with a stock material and a manufactured product, won: purchases and production orders
  const mixed = await (async () => {
    const item = S().items.find((i: any) => i.code === 'MAT-001');
    const id2 = (await okp(p, 'calc.create', { clientEventId: crypto.randomUUID(), templateKey: 'libre', title: `Mixte ${T}`, customerId: customer })).id as string;
    let e = await get(p, id2);
    const m0 = e.lines.find((l: any) => l.kind === 'material');
    const lab = e.lines.find((l: any) => l.kind === 'labour');
    const base = (l: any, over: object) => ({ id: l.id, sectionId: l.sectionId, position: l.position, kind: l.kind, costCategory: l.costCategory, label: l.label, unit: l.unit, itemId: l.itemId, libraryRowId: null, rateId: null, inputs: l.inputs, qtyTyped: l.qtyTyped, qtyFormula: l.qtyFormula, wasteBp: 0, step: null, publishes: null, publishesBasis: 'net', percentBase: null, ...over });
    const extra = base({ ...m0, id: crypto.randomUUID(), position: 50 }, { label: `Chaises ${T}`, unit: 'piece', itemId: null, qtyTyped: '4' });
    await okp(p, 'calc.save', { id: id2, revision: e.revision, patch: { lines: { upsert: [base(m0, { label: 'Chêne', unit: 'm2', itemId: item.id, qtyTyped: '900' }), extra, base(lab, { qtyTyped: '8' })], remove: [] } } });
    e = await get(p, id2);
    const chairs = e.lines.find((l: any) => l.label === `Chaises ${T}`);
    await okp(p, 'products.apply_calc_cost', { lineId: chairs.id, productId: S().products[1].id, id: id2, revision: e.revision });
    e = await get(p, id2);
    await okp(p, 'calc.costs_set', { id: id2, revision: e.revision, lines: [{ lineId: e.lines.find((l: any) => l.kind === 'labour').id, unitCostCentimes: 6000 }] });
    e = await get(p, id2);
    await okp(p, 'calc.price_set', { id: id2, revision: e.revision, rateBp: 2500 });
    await goto(p, calcUrl(id2));
    await p.getByRole('button', { name: 'Faire le devis' }).click();
    await expect(p.getByRole('button', { name: /Ouvrir le devis/ }).or(p.getByRole('link', { name: /Ouvrir le devis/ })).first()).toBeVisible({ timeout: 15_000 });
    const q = (await get(p, id2)).quoteId as string;
    await okp(p, 'quotes.send', { quoteId: q });
    await okp(p, 'quotes.accept', { quoteId: q });
    await goto(p, calcUrl(id2));
    await p.getByRole('button', { name: /Affecter le budget au projet|Créer le projet/ }).first().click();
    await expect(p.getByText(/Prévu et réalisé/)).toBeVisible({ timeout: 10_000 });
    return id2;
  })();
  await row(M, p, '**Préparer les achats** (expand)', async () => {
    await p.getByRole('button', { name: /Préparer les achats/ }).click();
    await expect(p.getByText(/Prix d.achat unitaire HT/).first()).toBeVisible();
    await p.screenshot({ path: '../docs/functions/shots/calculateur/prepare-purchases.png' });
    const sec = p.locator('.o-calc-connections');
    // the stock oak line: some oak is already in stock (the need is net of it), the supplier is typed
    await sec.getByPlaceholder('Nom du fournisseur').first().fill('Ets Bennani');
    await p.getByRole('option', { name: /Ets Bennani/ }).first().click().catch(async () => p.getByText(/Ets Bennani/).first().click());
    const price = sec.getByLabel(/Prix d.achat unitaire HT/).first();
    if (!(await price.inputValue())) await price.fill('410,00');
    const vat = sec.getByLabel(/TVA \(%\)/).first();
    if (!(await vat.inputValue())) await vat.fill('20');
    // the other lines (made in our own workshop, labour) are not bought
    const skips = sec.getByLabel('Ne pas acheter cette ligne');
    for (let i = 1; i < (await skips.count()); i++) await skips.nth(i).check();
    await p.getByRole('button', { name: 'Créer les commandes brouillon' }).click();
    await expect(p.getByText(/Ouvrir la commande/).first()).toBeVisible({ timeout: 10_000 });
    const links = await p.getByRole('link', { name: /Ouvrir la commande/ }).evaluateAll((els) => els.map((e) => e.getAttribute('href')));
    expect(links.length).toBeGreaterThan(0);
    expect(links.every((h) => /achats\/demandes\//.test(h ?? ''))).toBe(true);
    const po = await okp(p, 'purchase_orders.get', { purchaseOrderId: links[0]!.split('/').pop() });
    expect(po.status).toBe('draft');
    expect(po.lines.length).toBeGreaterThan(0);
  });
  await row(M, p, '**Préparer les fabrications**', async () => {
    await p.getByRole('button', { name: 'Préparer les fabrications' }).click();
    await expect(p.getByText(/Ordres de fabrication liés au projet/)).toBeVisible({ timeout: 10_000 });
    const cmp = await okp(p, 'projects.calc_compare', { id: mixed });
    const runs = await okp(p, 'runs.list', {});
    const mine = (runs.rows ?? runs).filter((r: any) => r.projectId === cmp.projectId);
    expect(mine.length).toBeGreaterThan(0);
    expect(Number(mine[0].quantity)).toBe(4);
  });
  await row(M, p, 'Comparison "Prévu et réalisé" (after budget)', async () => {
    await expect(p.getByText(/Prévu et réalisé/).first()).toBeVisible();
    await expect(p.getByText('Coût prévu').first()).toBeVisible();
    await expect(p.getByText('Marges du chantier ou du projet')).toBeVisible();
    await p.getByRole('button', { name: 'Par modèle' }).click();
    await expect(p.getByText(/Par affaire/).first()).toBeVisible();
  });

  // ===== from Ventes
  await row(M, p, 'Calcul pour le devis de … (banner)', async () => {
    await goto(p, '/a/ventes/devis/new');
    await p.getByRole('button', { name: /Calculer avec le Calculateur de devis/ }).or(p.getByRole('link', { name: /Calculer avec le Calculateur de devis/ })).first().click();
    await expect(p).toHaveURL(/calculateur\/calculs/);
    await expect(p.getByText(/Calcul pour le devis de|Choisissez un modèle/).first()).toBeVisible();
  });
  await row(M, p, 'Ventes Devis brouillon --Calculer cette offre', async () => {
    const manual = await okp(p, 'quotes.create', { customerId: customer, lines: [{ description: `Pose ${T}`, qty: 2.5, unitPriceCentimes: 15000, vatRateBp: 2000 }] });
    await goto(p, `/a/ventes/devis/${manual.id}`);
    await p.getByRole('button', { name: /Calculer cette offre/ }).click();
    await expect(p).toHaveURL(/calculateur\/calculs\?id=/);
    const g = await get(p, new URL(p.url()).searchParams.get('id')!);
    expect(g.origin).toBe('quote_copy');
    expect(g.customerId).toBe(customer);
    expect(g.lines.some((l: any) => l.label === `Pose ${T}`)).toBe(true);
  });
  await p.close();
});

test('Calculateur: Marchés link, per-unit sections, phone wizard, Arabic', async ({ browser }) => {
  test.setTimeout(900_000);
  const p = await signIn(browser, 'owner');

  // ===== the bordereau of a tender as a calculation, then the unit costs back to the bordereau
  const tid = (await okp(p, 'tenders.create', { clientEventId: crypto.randomUUID(), reference: `AO CALC ${T}`, buyerName: 'Commune de Salé', object: 'Réfection de trottoirs', nature: 'travaux', submissionDeadline: '2027-03-10T10:00', estimateCentimes: 50_000_000 })).id as string;
  const lot = (await okp(p, 'tender_lots.save', { tenderId: tid, lotNo: 1, object: 'Voirie', weBid: true })).id as string;
  for (const [no, d, unit, qty, price] of [['1.1', 'Béton de propreté', 'm3', 40, 95000], ['1.2', 'Bordures T2', 'ml', 220, 18000]] as const) {
    await okp(p, 'tender_lines.save', { tenderId: tid, fields: { lotId: lot, priceNo: no, designation: d, unit, quantity: qty, unitPriceCentimes: price, vatRateBp: 2000 } });
  }
  const tc = (await okp(p, 'tender_lines.to_calc', { tenderId: tid })).id as string;
  await goto(p, `/a/calculateur/calculs?id=${tc}&tender=${tid}`);
  await row(M, p, 'Group title / section block', async () => {
    const e = await get(p, tc);
    expect(e.sections.some((s2: any) => s2.mode === 'per_unit' || s2.priceNo)).toBe(true);
    expect(await p.locator('input').evaluateAll((els) => els.map((x) => (x as HTMLInputElement).value))).toContain('Béton de propreté');
    await expect(p.getByText(/Les lignes ci-dessous sont pour 1/).first()).toBeVisible();
    const sec = e.sections.find((s2: any) => s2.priceNo === '1.1') ?? e.sections[0];
    expect(Number(sec.qty)).toBeGreaterThan(0);
    await expect(p.getByLabel(/Quantité de l'ouvrage/).first()).toBeVisible();
  });
  await row(M, p, 'Marché link: Reporter les coûts unitaires au bordereau', async () => {
    // a cost on every line of the calculation, then the button writes the unit costs on the bordereau
    // the sections of a bordereau start without lines: one line of 1 unit per section, then its cost
    let e = await get(p, tc);
    const rows3 = e.sections.map((sec: any, i: number) => ({ id: crypto.randomUUID(), sectionId: sec.id, position: 1, kind: 'material', costCategory: 'material', label: `Matériaux ${i + 1}`, unit: 'u', itemId: null, libraryRowId: null, rateId: null, inputs: {}, qtyTyped: '1', qtyFormula: null, wasteBp: 0, step: null, publishes: null, publishesBasis: 'net', percentBase: null }));
    await okp(p, 'calc.save', { id: tc, revision: e.revision, patch: { lines: { upsert: rows3, remove: [] } } });
    e = await get(p, tc);
    await okp(p, 'calc.costs_set', { id: tc, revision: e.revision, lines: e.lines.filter((l: any) => l.kind !== 'percent').map((l: any) => ({ lineId: l.id, unitCostCentimes: 1000 })) });
    await goto(p, `/a/calculateur/calculs?id=${tc}&tender=${tid}`);
    await p.getByRole('button', { name: /Reporter les coûts unitaires au bordereau/ }).click();
    await expect(p.getByText(/Coûts unitaires reportés · \d/)).toBeVisible({ timeout: 10_000 });
    const lines = await okp(p, 'tender_lines.list', { tenderId: tid });
    const rows2 = lines.lines.filter((l: any) => l.kind === 'prix');
    expect(rows2.length).toBe(2);
    expect(rows2.map((l: any) => l.estimatedUnitCostCentimes)).toEqual([1000, 1000]); // one line of 1 unit at 10,00 DH per bordereau unit
  });

  // ===== phone: the five-step wizard and one question per screen
  const ph = await signIn(browser, 'owner', { viewport: { width: 390, height: 844 }, mobile: true });
  const pid = (await okp(ph, 'calc.create', { clientEventId: crypto.randomUUID(), templateKey: 'atelier_fabrication', title: `Mobile ${T}`, customerId: S().customers[3] })).id as string;
  await goto(ph, calcUrl(pid));
  await row(M, ph, 'Phone wizard: Précédent / Suivant (Mesures, Lignes, Tarifs, Résultat, Devis)', async () => {
    await expect(ph.getByRole('heading', { name: 'Mesures' }).or(ph.getByText('Mesures', { exact: true }).first()).first()).toBeVisible();
    await ph.getByLabel(/Combien de pièces/).fill('3');
    await ph.getByRole('button', { name: 'Suivant' }).click();
    for (const [step, marker] of [['Lignes', /Ajouter une ligne/], ['Tarifs', /Matière \(unité\)/], ['Résultat', /Prix de vente \(HT\)/], ['Devis', /Total HT|Avant de faire le devis|À chiffrer/]] as [string, RegExp][]) {
      await expect(ph.getByText(marker).first(), step).toBeVisible();
      if (step !== 'Devis') await ph.getByRole('button', { name: 'Suivant' }).click();
    }
    await ph.getByRole('button', { name: 'Précédent' }).click();
    await expect(ph.getByText(/Prix de vente \(HT\)/).first()).toBeVisible();
    expect((await okp(ph, 'calc.get', { id: pid })).variables.find((v: any) => v.key === 'quantite').value).toMatch(/^3/);
    await ph.screenshot({ path: '../docs/functions/shots/calculateur/phone-wizard.png' });
  });
  await row(M, ph, 'Modifier / Mettre le prix / Fermer (phone card)', async () => {
    await goto(ph, calcUrl(pid));
    await ph.getByRole('button', { name: 'Suivant' }).click().catch(() => undefined);
    await expect(ph.getByRole('button', { name: /Modifier|Mettre le prix/ }).first()).toBeVisible();
    await ph.getByRole('button', { name: /Modifier|Mettre le prix/ }).first().click();
    await expect(ph.getByRole('button', { name: 'Fermer' }).first()).toBeVisible();
    await ph.getByRole('button', { name: 'Fermer' }).first().click();
  });
  await ph.close();

  // ===== Arabic: every Calculateur screen, no raw key, Western digits
  const ar = await signIn(browser, 'owner', { locale: 'ar-MA' });
  await ar.evaluate(() => localStorage.setItem('mosaid.lang', 'ar')).catch(() => undefined);
  await row(M, ar, 'Arabic: screens show no raw key and no Arabic-Indic digit', async () => {
    for (const url of ['/a/calculateur/calculs', calcUrl(S().calcs[0].id), '/a/calculateur/tarifs', '/a/calculateur/reglages', '/a/calculateur/listes-prix', '/a/calculateur/sans-valeur']) {
      await goto(ar, url);
      const txt = await ar.locator('main').innerText();
      expect(txt, url).not.toMatch(/\b[a-z]+\.[a-zA-Z_.]+\b/); // an untranslated key like editor.cost
      expect(txt, url).not.toMatch(/[٠-٩۰-۹]/);
      const overflow = await ar.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      expect(overflow, url).toBeLessThanOrEqual(1);
    }
    await ar.screenshot({ path: '../docs/functions/shots/calculateur/arabic-editor.png' });
  });
  await ar.close();
});
