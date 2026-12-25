// Ventes: devis -> commande -> livraison -> facture -> paiement, then search, filters and the other lists.
import { tutorial } from './lib';
import { pick, pinIfAsked, save, search, filterTabs, nouveau, tour, createSimple, receiveStock } from './helpers';

tutorial('03', 'ventes', 'Ventes : du devis au paiement', async (t) => {
  const p = t.page;
  await t.step('1. Les clients : créer une fiche « Tuto Client »', async () => {
    await t.goto('/a/ventes/clients');
    await createSimple(t, 'Client', /^Nom/);
  });

  let prod = '';
  await t.step('Préparation : recevoir du stock (pour pouvoir livrer)', async () => { prod = await receiveStock(t); });

  await t.step('2. Créer un devis', async () => {
    await t.goto('/a/ventes/devis');
    await t.click(nouveau(t));
    await pick(t, /Client/);
    await t.click(p.getByRole('button', { name: 'Ajouter un produit' }));
    await pick(t, /Produit 1/, prod);
    await t.type(p.getByLabel('Quantité 1'), '5');
    await t.type(p.getByLabel('Prix unitaire 1'), '1200,00');
  });
  await t.step('3. Enregistrer le devis et lire les totaux HT, TVA, TTC', async () => {
    await t.click(save(t));
    await p.waitForURL(/\/a\/ventes\/devis\/[0-9a-f-]{36}$/, { timeout: 15_000 });
    await t.pause(2000);
  });
  await t.step('4. Aperçu du devis (document à envoyer)', async () => {
    await p.goto(p.url() + '/apercu');
    await p.waitForLoadState('networkidle');
    await t.pause(2500);
    await p.goBack();
    await t.pause(1000);
  });
  await t.step('5. Confirmer le devis : il devient une commande', async () => {
    await t.click(p.getByRole('button', { name: 'Confirmer', exact: true }));
    await t.pause(1800);
    await t.click(p.locator('.o-smart', { hasText: 'Commande' }));
    await p.waitForURL(/\/a\/ventes\/commandes\/[0-9a-f-]{36}$/, { timeout: 15_000 });
  });
  await t.step('6. Créer la livraison de la commande', async () => {
    await t.click(p.getByRole('button', { name: 'Créer une livraison' }));
    const d = p.getByRole('dialog', { name: 'Créer une livraison' });
    await d.waitFor();
    await t.pause(1200);
    await t.click(d.getByRole('button', { name: /Créer/ }));
    await p.waitForURL(/\/a\/inventaire\/livraisons\/[0-9a-f-]{36}$/, { timeout: 15_000 });
  });
  await t.step('7. Valider la livraison (le stock baisse)', async () => {
    await t.click(p.getByRole('button', { name: 'Valider', exact: true }));
    await pinIfAsked(t);
    await p.locator('.o-statusbar__step[aria-current="step"]').filter({ hasText: 'Validé' }).waitFor({ timeout: 15_000 });
  });
  await t.step('8. Créer la facture depuis la livraison', async () => {
    await t.click(p.getByRole('button', { name: 'Créer une facture' }));
    const d = p.getByRole('dialog', { name: /Créer/ });
    await d.waitFor();
    await t.pause(1200);
    await t.click(d.getByRole('button', { name: /Créer une facture brouillon/ }));
    await p.waitForURL(/\/a\/(comptabilite|ventes)\/factures\/[0-9a-f-]{36}$/, { timeout: 15_000 });
  });
  await t.step('9. Date d’échéance puis enregistrer la facture', async () => {
    const due = p.getByLabel(/Date d.échéance/);
    const dt = new Date(Date.now() + 30 * 86_400_000);
    const s = `${String(dt.getDate()).padStart(2, '0')}/${String(dt.getMonth() + 1).padStart(2, '0')}/${dt.getFullYear()}`;
    await t.type(due, s);
    await due.press('Enter');
    await t.click(save(t));
  });
  await t.step('10. Confirmer la facture (comptabilisation)', async () => {
    await t.click(p.getByRole('button', { name: 'Confirmer', exact: true }));
    await pinIfAsked(t);
    const ask = p.getByRole('dialog').getByRole('button', { name: /Demander la vérification/ });
    if (await ask.waitFor({ state: 'visible', timeout: 5000 }).then(() => true, () => false)) {
      await t.note('S4', '10. Confirmer la facture', 'Première facture à ce client : une vérification (second regard) est demandée avant comptabilisation. Normal, mais à expliquer aux utilisateurs.');
      await t.pause(2500);
      await t.click(ask);
    }
    await t.pause(1500);
  });
  await t.step('11. Enregistrer un paiement', async () => {
    await t.click(p.getByRole('button', { name: 'Enregistrer un paiement' }));
    const d = p.getByRole('dialog', { name: 'Enregistrer un paiement' });
    await d.waitFor({ timeout: 8000 });
    await t.type(d.getByLabel('Montant'), '2500,00');
    await t.click(d.getByRole('button', { name: 'Créer un paiement' }));
    await pinIfAsked(t);
    await t.pause(1500);
  });
  await t.step('12. Rechercher un devis et utiliser les filtres', async () => {
    await t.goto('/a/ventes/devis');
    await filterTabs(t, ['Brouillon', 'Envoyé', 'Accepté', 'Tous']);
    await search(t, 'DV');
  });
  await t.step('13. Autres vues : kanban, calendrier, graphique', async () => {
    for (const v of ['Kanban', 'Calendrier', 'Graphique', 'Liste']) {
      const b = p.getByRole('button', { name: v, exact: true });
      if (await b.count()) { await t.click(b); await t.pause(1200); }
    }
  });
  await tour(t, [
    ['/a/ventes/commandes', '14. Les commandes'],
    ['/a/ventes/relances', '15. Les relances clients'],
    ['/a/ventes/produits', '16. Les produits'],
    ['/a/ventes/analyse-ventes', '17. Analyse des ventes'],
  ]);
});
