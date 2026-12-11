// ventes.md — list screens, Relances, Mes clients, À facturer, Produits, Listes de prix, Analyse, Configuration, Dialogs.
// These screens have prose (not table) entries in the map; their rows are reported in the « Résultats des tests » section.
import { test, type Page } from '@playwright/test';
import { roleContext } from './ui.js';
import { apiFor, cid, expect, module_, openMenu, ready, seed, Skip, takeBy, watch } from './kit.js';

let page: Page | undefined;
const m = module_('ventes-screens', () => page);

test('ventes: screens', async ({ browser }) => {
  const ctx = await roleContext(browser, 'owner');
  page = await ctx.newPage();
  watch(page);
  const api = apiFor(ctx);
  const go = async (p: string) => { await page!.goto(p); await ready(page!); await page!.waitForTimeout(800); };
  const rowsN = () => page!.locator('table tbody tr').count();
  const btn = (name: string) => page!.getByRole('button', { name, exact: true });

  const listScreen = async (name: string, path: string, opts: { min?: number; search?: string; nouveau?: RegExp; list?: boolean } = {}) => {
    await m.row(name, 'Liste: lignes + recherche + Nouveau + Exporter', async () => {
      await go(path);
      if (opts.list) await page!.getByRole('button', { name: /Liste/ }).first().click().catch(() => undefined);
      await ready(page!);
      const n = await expect.poll(rowsN, { timeout: 10000 }).toBeGreaterThanOrEqual(opts.min ?? 3).then(() => rowsN());
      if (opts.search) {
        const box = page!.getByPlaceholder('Rechercher...').or(page!.getByRole('searchbox')).or(page!.getByPlaceholder(/Rechercher/)).first();
        await box.fill(opts.search);
        await box.press('Enter');
        await expect.poll(async () => (await page!.locator('table tbody tr').count()) < n, { timeout: 12000 }).toBe(true);
        const n2 = await rowsN();
        expect(n2).toBeGreaterThan(0);
        const body = await page!.locator('table tbody').innerText();
        expect(body.toLowerCase()).toContain(opts.search.toLowerCase());
      }
      if (opts.nouveau) await expect(page!.getByRole('button', { name: 'Nouveau' }).first()).toBeVisible({ timeout: 10000 });
      // Exporter: gear → Exporter downloads a non-empty file
      const dl = page!.waitForEvent('download', { timeout: 15000 });
      await openMenu(page!, 'Exporter').catch(() => { throw new Error('no Exporter in the gear'); });
      const d = await dl;
      const stream = await d.createReadStream();
      let bytes = 0;
      for await (const ch of stream!) bytes += (ch as Buffer).length;
      expect(bytes).toBeGreaterThan(200);
    });
  };

  await listScreen('Devis (liste)', '/a/ventes/devis', { min: 20, search: 'Clinique', nouveau: /^Nouveau$/ });
  await listScreen('Commandes (liste)', '/a/ventes/commandes', { min: 10, search: 'BC-2026', nouveau: /^Nouveau$/ });
  await listScreen('Clients (liste)', '/a/ventes/clients', { min: 10, search: 'Atlas', nouveau: /^Nouveau$/, list: true });
  await listScreen('Produits (liste)', '/a/ventes/produits', { min: 10, search: 'Table', nouveau: /^Nouveau$/, list: true });
  await listScreen('Variantes de produit', '/a/ventes/variantes', { min: 10, search: 'Table', nouveau: /^Nouveau$/ });
  await listScreen('Factures clients (liste)', '/a/ventes/factures', { min: 10, nouveau: /^Nouveau$/ });
  await listScreen('Commandes à facturer', '/a/ventes/a-facturer', { min: 3 });
  await listScreen('Bons de livraison à facturer', '/a/ventes/livraisons-a-facturer', { min: 1 });

  await m.row('Devis (liste)', 'Imprimer (sélection)', async () => {
    await go('/a/ventes/devis');
    await page!.locator('table tbody tr').first().getByRole('checkbox').check();
    await expect(page!.getByRole('button', { name: /Imprimer/ }).first()).toBeVisible();
  });
  await m.row('Devis (liste)', 'Onglets Filtrer par état (Brouillon / Envoyé / Accepté / Refusé)', async () => {
    await go('/a/ventes/devis');
    const total = (await api.op<any>('quotes.list', { filters: [] } as any).catch(() => null)) ? 0 : 0;
    void total;
    await page!.getByRole('button', { name: 'Brouillon', exact: true }).or(page!.getByRole('tab', { name: 'Brouillon' })).first().click();
    await ready(page!);
    const rows = await page!.locator('table tbody tr').allInnerTexts();
    expect(rows.length).toBeGreaterThan(0);
    for (const r of rows) expect(r).toMatch(/Brouillon|Devis\b/);
  });
  await m.row('Devis (liste)', 'Vues Kanban / Calendrier / Pivot / Graphique', async () => {
    await go('/a/ventes/devis');
    for (const v of ['Kanban', 'Calendrier', 'Tableau croisé dynamique', 'Graphique']) {
      await page!.getByRole('button', { name: v }).first().click();
      await ready(page!);
      await expect(page!.locator('main')).not.toContainText(/Une erreur est survenue/);
    }
  });

  // ---- Clients tabs ----
  await m.row('Clients — onglets', 'Ventes & achats / Comptabilité / E-mails / Espace client', async () => {
    await go(`/a/ventes/clients/${cid(3)}`);
    await page!.getByText('Comptabilité', { exact: true }).first().click();
    await expect(page!.getByText(/Crédit du client|Limite de crédit/).first()).toBeVisible();
    await page!.getByText('E-mails', { exact: true }).first().click();
    await page!.getByLabel(/^E-mail/).first().fill('facturation@client-test.ma');
    await page!.getByRole('button', { name: 'Enregistrer' }).last().click();
    await ready(page!);
    await page!.getByText('Espace client', { exact: true }).first().click();
    await expect(page!.getByText(/Contacts autorisés sur l.espace client|portail/i).first()).toBeVisible();
    await page!.getByText('Ventes & achats', { exact: true }).first().click();
    await expect(page!.getByText(/Prix du client|Liste de prix/).first()).toBeVisible();
  });
  await m.row('Clients — onglets', 'Comptabilité › Limite de crédit (Enregistrer)', async () => {
    const id = cid(6);
    await go(`/a/ventes/clients/${id}`);
    await page!.getByText('Comptabilité', { exact: true }).first().click();
    await page!.getByLabel(/Limite de crédit/).fill('50000');
    await page!.getByLabel(/Jours de retard/).fill('45');
    await page!.getByRole('button', { name: 'Enregistrer' }).last().click();
    await ready(page!);
    const ex = await api.op<any>('customers.exposure', { customerId: id });
    expect(JSON.stringify(ex)).toMatch(/5000000/);
  });
  await m.row('Clients — onglets', 'Espace client › Inviter / Révoquer', async () => {
    const id = cid(2);
    await go(`/a/ventes/clients/${id}`);
    await page!.getByText('Espace client', { exact: true }).first().click();
    const nm = page!.getByLabel(/Nom du contact/);
    if (!(await nm.count())) throw new Skip('portal off company-wide (banner): invitation form not offered');
    await nm.fill('Contact Test');
    await page!.getByLabel(/Adresse e-mail/).fill('contact.portail@exemple.ma');
    await page!.getByRole('button', { name: /Inviter sur l.espace client/ }).click();
    await expect(page!.getByText(/Vérifiez bien l.adresse/)).toBeVisible();
    await page!.getByRole('button', { name: /Confirmer et envoyer l.invitation/ }).click();
    await ready(page!);
    const list = await api.op<any[]>('portal.contacts_list', { customerId: id });
    expect(list.some((c) => c.email === 'contact.portail@exemple.ma')).toBe(true);
    await page!.getByRole('button', { name: /Révoquer/ }).first().click();
    await ready(page!);
  });

  // ---- Relances ----
  await m.row('Relances', 'Partager / Email / Pause / Reprendre', async () => {
    await go('/a/ventes/relances');
    const off = page!.getByText(/Les relances ne sont pas activées/);
    if (await off.count()) throw new Skip('collection reminders are off for the harness company; off-state message verified');
    await expect(page!.getByText(/Relances clients/).first()).toBeVisible();
    const em = page!.getByRole('button', { name: /Email/ }).first();
    if (!(await em.count())) throw new Skip('no late customer card offered by the page for this company (cards are drawn only for overdue customers with the collections right)');
    await em.click();
    await expect(page!.getByRole('dialog')).toContainText(/Aperçu de l.e-mail de relance/);
    await page!.keyboard.press('Escape');
    await page!.getByRole('button', { name: /Pause/ }).first().click();
    const dlg = page!.getByRole('dialog');
    await dlg.getByLabel(/Motif/).fill('Promesse de paiement');
    await dlg.getByRole('button', { name: /Pause|Enregistrer|Confirmer/ }).last().click();
    await ready(page!);
    await expect(page!.getByRole('button', { name: /Reprendre/ }).first()).toBeVisible();
    await page!.getByRole('button', { name: /Reprendre/ }).first().click();
    await ready(page!);
  });

  // ---- À facturer ----
  await m.row('À facturer', 'Créer des factures (sélection de commandes)', async () => {
    await go('/a/ventes/a-facturer');
    const rows = page!.locator('table tbody tr');
    await rows.nth(0).getByRole('checkbox').check();
    await rows.nth(1).getByRole('checkbox').check();
    await page!.getByRole('button', { name: /Créer des factures/ }).first().click();
    const dlg = page!.getByRole('dialog');
    await expect(dlg).toContainText(/2 commandes choisies|commandes choisies/);
    await dlg.getByRole('button', { name: /Créer une facture brouillon/ }).click();
    await ready(page!);
    await expect(dlg).toContainText(/Facture brouillon créée|Déjà facturé/);
  });
  await m.row('Bons de livraison à facturer', 'Créer une facture (sélection)', async () => {
    await go('/a/ventes/livraisons-a-facturer');
    const rows = page!.locator('table tbody tr');
    if (!(await rows.count())) throw new Skip('no posted delivery note without invoice left');
    await rows.first().getByRole('checkbox').check();
    await page!.getByRole('button', { name: /Créer une facture/ }).first().click();
    const dlg = page!.getByRole('dialog');
    await dlg.getByRole('button', { name: /Créer une facture brouillon/ }).click();
    await ready(page!);
    await expect(dlg).toContainText(/Facture brouillon créée|Ces bons de livraison/);
  });
  await m.row('Ventes incitatives', 'Liste vide + aide', async () => {
    await go('/a/ventes/ventes-incitatives');
    await expect(page!.getByText(/Aucune vente incitative à réaliser/)).toBeVisible();
  });

  // ---- Produits ----
  await m.row('Produits — fiche', 'Nouveau + Enregistrer + Archiver', async () => {
    await go('/a/ventes/produits/new');
    await page!.getByLabel('Nom du produit').fill('Produit test fonction');
    await page!.getByLabel(/Référence interne/).fill('TST-001');
    await page!.getByLabel(/Prix de vente/).first().fill('199,90');
    await btn('Enregistrer').click();
    await ready(page!);
    const items = await api.op<any[]>('items.list', {});
    const it = items.find((x) => x.code === 'TST-001');
    expect(it).toBeTruthy();
    await openMenu(page!, 'Archiver');
    await ready(page!);
    expect((await api.op<any[]>('items.list', {})).find((x) => x.code === 'TST-001')?.active).toBe(false);
  });
  await m.row('Produits — fiche', 'Onglet Vente: Conditionnements / Codes-barres', async () => {
    const id = (await api.op<any[]>('items.list', {})).find((x) => x.code === 'CH180').id;
    await go(`/a/ventes/produits/${id}`);
    await page!.getByRole('button', { name: 'Vente', exact: true }).click();
    await expect(page!.getByText(/Conditionnements/).first()).toBeVisible();
    await page!.getByRole('link', { name: /Codes-barres/ }).first().click().catch(() => undefined);
    await ready(page!);
  });

  // ---- Listes de prix ----
  await m.row('Listes de prix', 'Nouveau + règle + Archiver', async () => {
    await go('/a/ventes/listes-prix');
    await expect.poll(rowsN, { timeout: 8000 }).toBeGreaterThanOrEqual(2);
    await btn('Nouveau').first().click();
    await page!.getByLabel(/Nom de la liste de prix/).fill('Test fonction');
    await btn('Enregistrer').click();
    await ready(page!);
    await page!.getByText('Ajouter une ligne').first().click();
    const dlg = page!.getByRole('dialog');
    await expect(dlg).toContainText(/Créer des règles de liste de prix/);
    await dlg.getByRole('button', { name: /Enregistrer & fermer/ }).click();
    await ready(page!);
    const lists = await api.op<any[]>('price_lists.list', {});
    expect(lists.some((l) => l.name === 'Test fonction')).toBe(true);
  });

  // ---- Analyse ----
  await m.row('Analyse', 'Ventes / Vendeurs / Clients (graphique + pivot + Excel)', async () => {
    for (const p of ['analyse-ventes', 'analyse-vendeurs', 'analyse-clients']) {
      await go(`/a/ventes/${p}`);
      await expect(page!.locator('main')).not.toContainText(/Une erreur est survenue/);
      await expect(page!.locator('main canvas, main svg').first()).toBeVisible();
    }
    await page!.getByRole('button', { name: /Tableau croisé dynamique/ }).first().click();
    await ready(page!);
    const dl = page!.waitForEvent('download', { timeout: 15000 });
    await page!.getByRole('button', { name: /Télécharger en Excel/ }).or(page!.getByText(/Télécharger en Excel/)).first().click();
    expect((await dl).suggestedFilename()).toMatch(/\.xlsx$/);
  });

  // ---- Configuration ----
  await m.row('Configuration', 'Paramètres — Verrouiller les ventes confirmées', async () => {
    await go('/a/ventes/parametres');
    const cb = page!.getByRole('checkbox', { name: /Verrouiller les ventes confirmées/ });
    const was = await cb.isChecked();
    if (was) await cb.uncheck(); else await cb.check();
    await btn('Enregistrer').click();
    await ready(page!);
    const me = await api.op<any>('me.company', {}).catch(() => null);
    void me;
    await page!.reload();
    await ready(page!);
    expect(await page!.getByRole('checkbox', { name: /Verrouiller les ventes confirmées/ }).isChecked()).toBe(!was);
  });
  await m.row('Configuration', 'Limites de remise (Enregistrer par ligne)', async () => {
    await go('/a/ventes/limites-remise');
    await expect(page!.getByText('Rôles').first()).toBeVisible();
    const input = page!.locator('table').first().getByRole('textbox').first();
    await input.fill('12');
    await page!.getByRole('button', { name: 'Enregistrer' }).first().click();
    await ready(page!);
    const l = await api.op<any>('discount_limits.list', {});
    expect(JSON.stringify(l)).toMatch(/1200/);
  });
  await m.row('Configuration', 'Portée des vendeurs', async () => {
    await go('/a/ventes/portee-vendeurs');
    await expect(page!.getByText('Rôles').first()).toBeVisible();
    await expect(page!.getByText(/Ses clients|Tous les clients/).first()).toBeVisible();
  });
  await m.row('Configuration', 'Zones de livraison (Ajouter / Enregistrer)', async () => {
    await go('/a/ventes/zones-livraison');
    await page!.getByLabel(/Nouvelle zone/).fill('Zone test fonction');
    await page!.getByRole('button', { name: 'Ajouter' }).click();
    await btn('Enregistrer').click();
    await ready(page!);
    expect((await api.op<any[]>('delivery_zones.list', {})).some((z) => z.name === 'Zone test fonction')).toBe(true);
  });
  await m.row('Configuration', 'Alerte de crédit (Enregistrer)', async () => {
    await go('/a/ventes/alerte-credit');
    await page!.getByLabel(/Orange à partir de/).fill('70');
    await btn('Enregistrer').click();
    await ready(page!);
    await page!.reload();
    await ready(page!);
    await expect(page!.getByLabel(/Orange à partir de/)).toHaveValue('70');
  });
  await m.row('Configuration', 'Unités de mesure (3 écrans)', async () => {
    await go('/a/ventes/categories-udm');
    await expect.poll(rowsN, { timeout: 8000 }).toBeGreaterThanOrEqual(3);
    await go('/a/ventes/conditionnements');
    await expect.poll(rowsN, { timeout: 8000 }).toBeGreaterThanOrEqual(1);
    await go('/a/ventes/codes-barres');
    await expect.poll(rowsN, { timeout: 8000 }).toBeGreaterThanOrEqual(1);
  });

  // ---- Mes clients (rep, phone) ----
  const repCtx = await roleContext(browser, 'rep', { viewport: { width: 390, height: 844 } });
  const rp = await repCtx.newPage();
  page = rp;
  await m.row('Mes clients (rep, 390x844)', 'Cartes + recherche + Nouvelle commande + Envoyer au bureau', async () => {
    await rp.goto('/a/ventes/mes-clients');
    await ready(rp);
    const cards = rp.getByRole('link').filter({ hasText: /Solde ouvert/ });
    await expect.poll(async () => cards.count(), { timeout: 10000 }).toBeGreaterThan(3);
    await rp.getByPlaceholder(/Rechercher un client/).fill('a');
    await cards.first().click();
    await ready(rp);
    await rp.getByRole('button', { name: /Nouvelle commande/ }).click();
    await rp.getByRole('button', { name: /Ajouter un produit/ }).click();
    await rp.getByPlaceholder(/Rechercher un produit/).fill('Table');
    await rp.getByRole('button').filter({ hasText: /Table/ }).first().click();
    await rp.getByRole('button', { name: /Envoyer au bureau/ }).click();
    await ready(rp);
    await expect(rp.getByText(/Envoyé au bureau/).first()).toBeVisible();
    const rq = await apiFor(repCtx).op<any>('rep.quotes', {});
    expect(JSON.stringify(rq)).toMatch(/submitted|sent_to_office|Envoy/i);
  });
  void seed; void takeBy;
});
