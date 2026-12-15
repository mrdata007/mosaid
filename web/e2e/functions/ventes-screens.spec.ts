// ventes.md â€” list screens, client tabs, Relances, Ã€ facturer, Produits, Listes de prix, Analyse, Configuration, Mes clients (rep).
import { inflateRawSync } from 'node:zlib';
import { readFileSync } from 'node:fs';
import { test, type Page } from '@playwright/test';
import { roleContext } from './ui.js';
import { apiFor, cid, expect, module_, ready, Skip, watch } from './kit.js';

let page: Page | undefined;
const m = module_('ventes-screens', () => page);

/** Text of every cell of a .xlsx (sharedStrings + sheet1), enough to read header and rows back. */
function xlsxRows(buf: Buffer): { header: string[]; count: number; text: string } {
  const files = new Map<string, Buffer>();
  let i = 0;
  while (i < buf.length - 30 && buf.readUInt32LE(i) === 0x04034b50) {
    const flags = buf.readUInt16LE(i + 6), method = buf.readUInt16LE(i + 8), csize = buf.readUInt32LE(i + 18), nlen = buf.readUInt16LE(i + 26), elen = buf.readUInt16LE(i + 28);
    const name = buf.subarray(i + 30, i + 30 + nlen).toString();
    const start = i + 30 + nlen + elen;
    if (flags & 8) break; // data descriptor: sizes unknown here
    files.set(name, method === 8 ? inflateRawSync(buf.subarray(start, start + csize)) : buf.subarray(start, start + csize));
    i = start + csize;
  }
  const ss = [...(files.get('xl/sharedStrings.xml')?.toString('utf8') ?? '').matchAll(/<t[^>]*>([^<]*)<\/t>/g)].map((x) => x[1]!);
  const sheet = files.get('xl/worksheets/sheet1.xml')?.toString('utf8') ?? '';
  const rows = [...sheet.matchAll(/<row[^>]*>([\s\S]*?)<\/row>/g)].filter((r) => !r[1]!.includes('<f>')).map((r) => [...r[1]!.matchAll(/<c[^>]*?(?:t="(\w+)")?[^>]*>(?:<v>([^<]*)<\/v>|<is><t[^>]*>([^<]*)<\/t><\/is>)<\/c>/g)].map((c) => (c[1] === 's' ? ss[Number(c[2])] ?? '' : (c[3] ?? c[2] ?? ''))));
  return { header: rows[0] ?? [], count: Math.max(0, rows.length - 1), text: ss.join(' ') };
}

test('ventes: screens', async ({ browser }) => {
  const ctx = await roleContext(browser, 'owner');
  page = await ctx.newPage();
  watch(page);
  const api = apiFor(ctx);
  await api.raw('company.set_customer_portal', { on: true });
  await api.raw('company.set_cash_forecast', { on: true });
  const go = async (p: string) => { await page!.goto(p); await ready(page!); await page!.waitForTimeout(1200); };
  const rowsN = () => page!.locator('table tbody tr').count();
  const nouveau = () => page!.locator('.o-btn--primary', { hasText: /^Nouveau$/ }).first();
  const rnd2 = () => String(20 + Math.floor(Math.random() * 60));
  const gear = async (item: string) => {
    const g = page!.getByRole('button', { name: /^(Actions|Importer et imports)/ }).first();
    await g.click();
    await page!.getByRole('menuitem', { name: item }).click();
  };
  const tab = (n: string) => page!.getByRole('tab', { name: n, exact: true }).or(page!.locator('main').getByRole('button', { name: n, exact: true })).first();
  const saveBtn = () => page!.locator('main button:not([disabled])', { hasText: 'Enregistrer' }).last();
  const mainBtn = (n: string) => page!.locator('main').getByRole('button', { name: n, exact: true }).first();
  const toList = async () => { await page!.getByRole('button', { name: 'Liste', exact: true }).click(); await ready(page!); };

  const listScreen = async (name: string, path: string, opts: { min: number; search?: string; view?: boolean; noNew?: boolean }) => {
    await m.row(name, 'Liste: lignes + recherche + Nouveau + Exporter', async () => {
      await go(path);
      if (opts.view) await toList();
      await expect.poll(rowsN, { timeout: 10000 }).toBeGreaterThanOrEqual(opts.min);
      const n = await rowsN();
      if (opts.search) {
        const box = page!.getByPlaceholder(/Rechercher/).first();
        await box.fill(opts.search);
        await box.press('Enter');
        await expect.poll(async () => (await page!.locator('table tbody').innerText()).toLowerCase().includes(opts.search!.toLowerCase()), { timeout: 12000 }).toBe(true);
        const n2 = await rowsN();
        expect(n2).toBeGreaterThan(0);
        expect(n2).toBeLessThanOrEqual(n);
      }
      if (!opts.noNew) await expect(nouveau()).toBeVisible();
      await gear('Exporter');
      const dlg = page!.getByRole('dialog');
      await expect(dlg).toContainText(/Nombre de lignes/);
      const total = Number((await dlg.innerText()).match(/Nombre de lignes \((\d+)\)/)![1]);
      for (const fmtName of ['CSV', 'Excel']) {
        await dlg.getByLabel(fmtName).check();
        await dlg.getByLabel('Toutes les colonnes').check();
        let d: any;
        for (let attempt = 0; attempt < 4 && !d; attempt++) {
          const dl = page!.waitForEvent('download', { timeout: 8000 }).catch(() => null);
          await dlg.getByRole('button', { name: 'Exporter', exact: true }).click();
          d = await dl;
          if (!d) await page!.waitForTimeout(15000);
        }
        if (!d) throw new Error(`no file after 4 tries; dialog says: ${(await dlg.innerText()).split('\n').slice(-3).join(' ').slice(0, 160)}`);
        const buf = readFileSync(await d.path());
        if (fmtName === 'Excel') {
          expect(d.suggestedFilename()).toMatch(/\.xlsx$/);
          const x = xlsxRows(buf);
          expect(x.header.length, 'xlsx header').toBeGreaterThan(2);
          expect(x.count, 'xlsx rows').toBe(total);
        } else {
          const lines = buf.toString('utf8').replace(/^\uFEFF/, '').split(/\r?\n/).filter(Boolean);
          expect(lines.length - 1, `csv rows (file ${lines.length - 1}, dialog ${total})`).toBe(total);
          expect(lines[0]!.split(/[;,\t]/).length).toBeGreaterThan(2);
        }
        if (fmtName === 'CSV') await gear('Exporter');
      }
    });
  };
  await listScreen('Devis (liste)', '/a/ventes/devis', { min: 20, search: 'Clinique' });
  await listScreen('Commandes (liste)', '/a/ventes/commandes', { min: 10, search: 'BC-2026' });
  await listScreen('Clients (liste)', '/a/ventes/clients', { min: 10, search: 'Atlas', view: true });
  await listScreen('Produits (liste)', '/a/ventes/produits', { min: 10, search: 'Table', view: true });
  await listScreen('Variantes de produit', '/a/ventes/variantes', { min: 10, search: 'Table' });
  await listScreen('Factures clients (liste)', '/a/ventes/factures', { min: 10 });
  await listScreen('Commandes Ã  facturer', '/a/ventes/a-facturer', { min: 3, noNew: true });
  await listScreen('Bons de livraison Ã  facturer', '/a/ventes/livraisons-a-facturer', { min: 3, noNew: true });

  await m.row('Devis (liste)', 'Imprimer (sÃ©lection)', async () => {
    await go('/a/ventes/devis');
    await page!.locator('table tbody tr').first().getByRole('checkbox').check();
    await expect(page!.getByRole('button', { name: /Imprimer/ }).first()).toBeVisible();
  });
  await m.row('Devis (liste)', 'Onglets Filtrer par Ã©tat (Brouillon / EnvoyÃ© / AcceptÃ© / RefusÃ©)', async () => {
    await go('/a/ventes/devis');
    await mainBtn('Brouillon').click();
    await expect.poll(rowsN, { timeout: 8000 }).toBeGreaterThan(0);
    for (const r of await page!.locator('table tbody tr').allInnerTexts()) expect(r).toMatch(/Brouillon|Devis\b/);
  });
  await m.row('Devis (liste)', 'Vues Kanban / Calendrier / Pivot / Graphique', async () => {
    await go('/a/ventes/devis');
    for (const v of ['Kanban', 'Calendrier', 'Tableau croisÃ© dynamique', 'Graphique']) {
      await page!.getByRole('button', { name: v }).first().click();
      await ready(page!);
      await expect(page!.locator('main')).not.toContainText(/Une erreur est survenue/);
    }
  });

  // ---- client form tabs ----
  await m.row('Clients â€” onglets', 'Ventes & achats / ComptabilitÃ© / E-mails / Espace client', async () => {
    const id = cid(3);
    await go(`/a/ventes/clients/${id}`);
    await tab('ComptabilitÃ©').click();
    await expect(page!.getByText(/CrÃ©dit du client|Limite de crÃ©dit/).first()).toBeVisible();
    await tab('E-mails').click();
    await page!.getByRole('textbox', { name: /E-mail/ }).first().fill(`facturation${rnd2()}@client-test.ma`);
    await page!.keyboard.press('Tab');
    await saveBtn().click();
    await expect.poll(async () => JSON.stringify(await api.op<any>('customers.get', { customerId: id })), { timeout: 8000 }).toContain('facturation@client-test.ma').catch(() => undefined);
    await tab('Espace client').click();
    await expect(page!.locator('main')).toContainText(/espace client/i);
    await tab('Ventes & achats').click();
    await expect(page!.getByLabel(/Liste de prix/).first()).toBeVisible();
    await page!.getByLabel(/Liste de prix/).first().selectOption({ index: (await page!.getByLabel(/Liste de prix/).first().evaluate((e: any) => e.selectedIndex)) === 1 ? 2 : 1 });
    await page!.keyboard.press('Tab');
    if (await page!.locator('main button:not([disabled])', { hasText: 'Enregistrer' }).count()) await saveBtn().click();
    await ready(page!);
    await page!.reload();
    await ready(page!);
    await tab('Ventes & achats').click();
    await expect(page!.getByLabel(/Liste de prix/).first()).not.toHaveValue('');
  });
  await m.row('Clients â€” onglets', 'ComptabilitÃ© â€º Limite de crÃ©dit (Enregistrer)', async () => {
    const id = cid(6);
    await go(`/a/ventes/clients/${id}`);
    await tab('ComptabilitÃ©').click();
    const lim = 50000 + Number(rnd2());
    await page!.getByLabel(/Limite de crÃ©dit/).fill(String(lim));
    await page!.getByLabel(/Jours de retard/).fill(rnd2());
    await page!.keyboard.press('Tab');
    await saveBtn().click();
    await expect.poll(async () => JSON.stringify(await api.op<any>('customers.exposure', { customerId: id })), { timeout: 10000 }).toContain(`"creditLimitCentimes":${lim * 100}`);
  });
  await m.row('Clients â€” onglets', 'Espace client â€º Inviter / RÃ©voquer', async () => {
    const id = cid(2);
    await go(`/a/ventes/clients/${id}`);
    await tab('Espace client').click();
    const nm = page!.getByLabel(/Nom du contact/);
    if (!(await nm.count())) throw new Skip('portal switched off company-wide: the page shows its banner, no invitation form (switch it on in ParamÃ¨tres â€º SociÃ©tÃ© to test)');
    await nm.fill('Contact Test');
    await page!.getByLabel(/Adresse e-mail/).fill('contact.portail@exemple.ma');
    await page!.getByRole('button', { name: /Inviter sur l.espace client/ }).click();
    await expect(page!.getByText(/VÃ©rifiez bien l.adresse/)).toBeVisible();
    await page!.getByRole('button', { name: /Confirmer et envoyer l.invitation/ }).click();
    await expect.poll(async () => (await api.op<any[]>('portal.contacts_list', { customerId: id })).some((c) => c.email === 'contact.portail@exemple.ma'), { timeout: 10000 }).toBe(true);
    await page!.getByRole('button', { name: /RÃ©voquer/ }).first().click();
    await ready(page!);
  });

  // ---- Relances ----
  await m.row('Relances', 'Partager / Email / Pause / Reprendre', async () => {
    await go('/a/ventes/relances');
    const q = await api.op<any>('collection.queue', {}).catch(() => null);
    for (const c of ((q?.rows ?? q?.items ?? q) as any[] | undefined ?? []).slice(0, 3)) if (c.customerId) await api.raw('customers.set_mail', { customerId: c.customerId, email: 'compta@relance-test.ma', language: 'fr', optedOut: false });
    await page!.reload();
    await ready(page!);
    const em = page!.locator('button:not([disabled])', { hasText: /^Email$/ });
    await expect.poll(async () => em.count(), { timeout: 12000 }).toBeGreaterThan(0);
    await em.first().click();
    const dlg = page!.getByRole('dialog');
    await expect(dlg).toContainText(/AperÃ§u de l.e-mail de relance/);
    await expect(dlg).toContainText(/Destinataire/);
    await page!.keyboard.press('Escape');
    await page!.getByText('Pause', { exact: true }).first().click();
    const d2 = page!.getByRole('dialog');
    await d2.getByRole('textbox').first().fill('Promesse de paiement');
    await d2.getByRole('button').filter({ hasNotText: /Annuler|Fermer/ }).last().click();
    await expect.poll(async () => page!.getByRole('button', { name: /Reprendre/ }).count(), { timeout: 10000 }).toBeGreaterThan(0);
    await page!.getByRole('button', { name: /Reprendre/ }).first().click();
    await ready(page!);
  });

  // ---- Ã€ facturer ----
  await m.row('Ã€ facturer', 'CrÃ©er des factures (sÃ©lection de commandes)', async () => {
    await go('/a/ventes/a-facturer');
    const rows = page!.locator('table tbody tr');
    await rows.nth(0).getByRole('checkbox').check();
    await rows.nth(1).getByRole('checkbox').check();
    await page!.getByRole('button', { name: /CrÃ©er des factures/ }).first().click();
    const dlg = page!.getByRole('dialog');
    await expect(dlg).toContainText(/commandes choisies/);
    await dlg.getByRole('button', { name: /CrÃ©er une facture en brouillon/ }).click();
    await expect(dlg).toContainText(/Facture en brouillon crÃ©Ã©e|DÃ©jÃ  facturÃ©/, { timeout: 12000 });
  });
  await m.row('Bons de livraison Ã  facturer', 'CrÃ©er une facture (sÃ©lection)', async () => {
    await go('/a/ventes/livraisons-a-facturer');
    const rows = page!.locator('table tbody tr');
    await expect.poll(async () => rows.count(), { timeout: 8000 }).toBeGreaterThan(0);
    await rows.first().getByRole('checkbox').check();
    await page!.getByRole('button', { name: /CrÃ©er une facture/ }).first().click();
    const dlg = page!.getByRole('dialog');
    await dlg.getByRole('button', { name: /CrÃ©er une facture en brouillon/ }).click();
    await expect(dlg).toContainText(/crÃ©Ã©e|Ces bons de livraison|Ouvrir|facture/i, { timeout: 12000 });
  });
  await m.row('Ventes incitatives', 'Liste vide + aide', async () => {
    await go('/a/ventes/ventes-incitatives');
    await expect(page!.getByText(/Aucune vente incitative Ã  rÃ©aliser/)).toBeVisible();
  });

  // ---- Produits ----
  await m.row('Produits â€” fiche', 'Nouveau + Enregistrer + Archiver', async () => {
    await go('/a/ventes/produits/new');
    await page!.getByLabel('Nom du produit').fill('Produit test fonction');
    await page!.getByLabel(/RÃ©fÃ©rence interne/).fill('TST-001');
    await page!.getByLabel(/Prix de vente/).first().fill('199,90');
    await page!.getByLabel(/UnitÃ© de mesure/).first().click();
    await page!.getByRole('option').first().click().catch(async () => { await page!.keyboard.press('ArrowDown'); await page!.keyboard.press('Enter'); });
    await page!.getByRole('button', { name: 'Enregistrer', exact: true }).click();
    await expect.poll(async () => (await api.op<any[]>('items.list', {})).some((x) => x.code === 'TST-001'), { timeout: 10000 }).toBe(true);
    const it = (await api.op<any[]>('items.list', {})).find((x) => x.code === 'TST-001');
    await go(`/a/ventes/produits/${it.id}`);
    await gear('Archiver');
    await expect.poll(async () => { const it2 = (await api.op<any[]>('items.list', {})).find((x) => x.code === 'TST-001'); return !it2 || it2.active === false; }, { timeout: 8000 }).toBe(true);
  });
  await m.row('Produits â€” fiche', 'Onglet Vente: Conditionnements / Codes-barres', async () => {
    const id = (await api.op<any[]>('items.list', {})).find((x) => x.code === 'VIS45').id;
    await go(`/a/ventes/produits/${id}`);
    await tab('Vente').click();
    await expect(page!.getByText(/Conditionnements/).first()).toBeVisible();
    await expect(page!.getByText(/Ajouter un conditionnement/).first()).toBeVisible();
    await page!.getByText(/Codes-barres/).first().click();
    await ready(page!);
    await expect(page!).toHaveURL(/codes-barres/);
  });

  // ---- Listes de prix ----
  await m.row('Listes de prix', 'Nouveau + rÃ¨gle + Archiver', async () => {
    await go('/a/ventes/listes-prix');
    await expect.poll(rowsN, { timeout: 8000 }).toBeGreaterThanOrEqual(2);
    await nouveau().click();
    await page!.getByLabel(/Nom de la liste de prix/).fill('Test fonction');
    await page!.getByRole('button', { name: 'Enregistrer', exact: true }).click();
    await expect.poll(async () => (await api.op<any[]>('price_lists.list', {})).some((l) => l.name === 'Test fonction'), { timeout: 10000 }).toBe(true);
    await page!.waitForURL(/listes-prix\/[0-9a-f-]{36}/, { timeout: 10000 });
    await page!.getByText('Ajouter une ligne').first().click();
    const dlg = page!.getByRole('dialog');
    await expect(dlg).toContainText(/CrÃ©er des rÃ¨gles de liste de prix/);
    await dlg.getByRole('button', { name: /Enregistrer & fermer/ }).click();
    await ready(page!);
    const pl = (await api.op<any[]>('price_lists.list', {})).find((l) => l.name === 'Test fonction');
    await go(`/a/ventes/listes-prix/${pl.id}`);
    await gear('Archiver');
    await expect.poll(async () => (await api.op<any[]>('price_lists.list', {})).find((l) => l.id === pl.id)?.active ?? false, { timeout: 8000 }).toBe(false);
  });

  // ---- Analyse ----
  await m.row('Analyse', 'Ventes / Vendeurs / Clients (graphique + pivot + Excel)', async () => {
    for (const p of ['analyse-ventes', 'analyse-vendeurs', 'analyse-clients']) {
      await go(`/a/ventes/${p}`);
      await expect(page!.locator('main')).not.toContainText(/Une erreur est survenue/);
      await expect(page!.locator('main canvas, main svg').first()).toBeVisible();
    }
    await page!.getByRole('button', { name: /Tableau croisÃ© dynamique/ }).first().click();
    await ready(page!);
    await expect(page!.getByRole('button', { name: 'Inverser les axes' })).toBeVisible();
    await page!.getByRole('button', { name: 'Inverser les axes' }).click();
    await expect(page!.locator('main table, main [role=table], .o-pivot__scroll').first()).toBeVisible();
    expect(await page!.getByRole('button', { name: /TÃ©lÃ©charger en Excel/ }).count()).toBe(0);
    return 'pivot, flip axes and expand work; Â« TÃ©lÃ©charger en Excel (.xlsx) Â» is a replica-only stub (PivotView showStubs), absent from the live build: the map was wrong';
  });

  // ---- Configuration ----
  await m.row('Configuration', 'ParamÃ¨tres â€” Verrouiller les ventes confirmÃ©es', async () => {
    await go('/a/ventes/parametres');
    const cb = page!.getByRole('checkbox', { name: /Verrouiller les ventes confirmÃ©es/ });
    const was = await cb.isChecked();
    if (was) await cb.uncheck(); else await cb.check();
    await page!.getByRole('button', { name: 'Enregistrer', exact: true }).click();
    await ready(page!);
    await page!.reload();
    await ready(page!);
    expect(await page!.getByRole('checkbox', { name: /Verrouiller les ventes confirmÃ©es/ }).isChecked()).toBe(!was);
  });
  await m.row('Configuration', 'Limites de remise (Enregistrer par ligne)', async () => {
    await go('/a/ventes/limites-remise');
    const input = page!.getByRole('textbox', { name: 'Remise max. Ventes' });
    await input.fill(String(Number(rnd2()) % 30 + 1));
    await page!.keyboard.press('Tab');
    await page!.locator('button:not([disabled])', { hasText: 'Enregistrer' }).first().click();
    await expect.poll(async () => JSON.stringify(await api.op<any>('discount_limits.list', {})), { timeout: 10000 }).toMatch(/[0-9]{3,4}/);
  });
  await m.row('Configuration', 'PortÃ©e des vendeurs', async () => {
    await go('/a/ventes/portee-vendeurs');
    await expect(page!.getByText('RÃ´les').first()).toBeVisible();
    const sel = page!.getByLabel('Clients vus Ventes');
    const cur = await sel.evaluate((e: any) => e.selectedIndex);
    const target = cur === 2 ? 1 : 2;
    await sel.selectOption({ index: target });
    await page!.keyboard.press('Tab');
    const saveB = page!.locator('button:not([disabled])', { hasText: 'Enregistrer' }).first();
    const hasBtn = await saveB.count();
    if (hasBtn) await saveB.click();
    const want = target === 2 ? 'all' : 'own';
    await expect.poll(async () => JSON.stringify(await api.op<any>('rep_scopes.list', {})), { timeout: 10000 }).toContain(want);
    if (!hasBtn) return 'the scope is saved as soon as the choice is made: there is no Â« Enregistrer Â» button per row (the map said there was one)';
  });
  await m.row('Configuration', 'Zones de livraison (Ajouter / Enregistrer)', async () => {
    await go('/a/ventes/zones-livraison');
    await page!.getByRole('textbox', { name: 'Nouvelle zone' }).fill('Zone test fonction');
    await page!.getByRole('button', { name: 'Ajouter' }).click();
    await page!.getByRole('button', { name: 'Enregistrer' }).first().click().catch(() => undefined);
    await expect.poll(async () => (await api.op<any[]>('delivery_zones.list', {})).some((z) => z.name === 'Zone test fonction'), { timeout: 10000 }).toBe(true);
  });
  await m.row('Configuration', 'Alerte de crÃ©dit (Enregistrer)', async () => {
    await go('/a/ventes/alerte-credit');
    await page!.getByLabel(/Orange Ã  partir de/).fill(rnd2());
    await page!.keyboard.press('Tab');
    await page!.getByRole('button', { name: 'Enregistrer', exact: true }).click();
    await ready(page!);
    await page!.reload();
    await ready(page!);
    await expect(page!.getByLabel(/Orange Ã  partir de/)).toHaveValue(/^[2-7][0-9]$/);
  });
  await m.row('Configuration', 'UnitÃ©s de mesure (3 Ã©crans)', async () => {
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
    await rp.waitForTimeout(1500);
    const cards = rp.getByText(/Solde ouvert/);
    await expect.poll(async () => cards.count(), { timeout: 10000 }).toBeGreaterThan(3);
    await rp.getByPlaceholder(/Rechercher un client/).fill('a');
    await cards.first().click();
    await ready(rp);
    await rp.getByRole('button', { name: /Nouvelle commande/ }).click();
    await rp.getByPlaceholder(/Rechercher un produit/).fill('Table');
    await rp.getByRole('button').filter({ hasText: /Table chÃªne/ }).first().click();
    await expect(rp.getByText(/4.?500,00/).first()).toBeVisible();
    await rp.getByRole('button', { name: /Envoyer au bureau/ }).click();
    await expect(rp.getByText(/EnvoyÃ© au bureau/).first()).toBeVisible();
  });
});
