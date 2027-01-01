// Accueil : le tableau de bord du patron.
import { tutorial } from './lib';
import { tour } from './helpers';

tutorial('02', 'accueil', 'Accueil', async (t) => {
  await tour(t, [['/a/accueil/accueil', '1. Accueil : calculs, devis en attente, factures en retard, trésorerie']]);
  await t.step('2. Changer la période du graphique des ventes (3, 6, 12 mois)', async () => {
    for (const n of ['3 mois', '6 mois', '12 mois']) {
      const b = t.page.getByRole('button', { name: n, exact: true });
      if (await b.count()) await t.click(b);
    }
  });
  await t.step('3. Ouvrir la liste des factures en retard depuis la bannière', async () => {
    const l = t.page.getByRole('link', { name: /Relancer les clients|retard/ }).first();
    if (await l.count()) { await t.click(l); await t.pause(1500); }
    else { await t.click(t.page.locator('[data-tile]').first()); await t.pause(1500); }
  });
  await t.step('4. Menu Activités et notifications', async () => {
    await t.goto('/a/accueil/accueil');
    await t.click(t.page.getByRole('button', { name: /Activités/ }));
    await t.pause(1500);
    await t.page.keyboard.press('Escape');
  });
  await t.step('5. Clair / Sombre : le thème se change en un clic', async () => {
    await t.click(t.page.getByRole('button', { name: 'Sombre' }));
    await t.pause(1500);
    await t.click(t.page.getByRole('button', { name: 'Clair' }));
  });
});
